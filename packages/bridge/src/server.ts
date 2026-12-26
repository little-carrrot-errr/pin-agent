import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import {
  renderInlineAnchorHtml,
  renderStickyNoteCardHtml
} from '@pin-agent/html-runtime';
import type {
  ChatTurnRequest,
  DistillNoteRequest,
  PinAgentConfig,
  SaveNoteToHtmlRequest
} from '@pin-agent/shared';
import {
  detectInstalledAgents,
  getConfigDir,
  getConfigPath,
  loadConfig,
  loadOrCreateToken,
  saveConfig
} from './config-store.js';
import {
  closeAllPersistentSessions,
  closePersistentDialogSession,
  distillConversationToNote,
  getActivePersistentSessionsInfo,
  prewarmDistillerSession,
  resolveLocalHtmlPath,
  runAgentChatStream
} from './cli-runner.js';
import { applyDiscoveryToConfig, discoverLocalEnvironment } from './discover.js';
import { saveStickyNoteToHtmlFile } from './html-patcher.js';
import {
  inspectShellProxyHook,
  maskProxyCredentials,
  parseHostPortFromProxyUrl,
  probeTcpPort
} from './proxy.js';

export interface BridgeServerHandle {
  server: http.Server;
  host: string;
  port: number;
  token: string;
  close: () => Promise<void>;
}

function isAuthorizedRequest(req: http.IncomingMessage, expectedToken: string): boolean {
  const origin = req.headers.origin;
  const clientHeader = req.headers['x-pin-agent-client'];
  const extIdHeader = String(req.headers['x-pin-agent-extension-id'] || '');
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  // 1. Valid Bearer token (CLI / automated tests / paired client)
  if (bearer && bearer === expectedToken) {
    return true;
  }

  // 2. If browser sent an Origin header, strictly reject any non-extension origin
  //    (blocks 100% of http://, https://, and file:// "Origin: null" web pages!)
  if (typeof origin === 'string' && origin.length > 0) {
    const isExtensionOrigin =
      origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://');
    if (!isExtensionOrigin) {
      return false;
    }
    return clientHeader === 'extension';
  }

  // 3. Chrome MV3 Service Worker privileged fetch (where host_permissions omits Origin on GET):
  //    Normal web pages CANNOT send custom headers without triggering a CORS preflight carrying Origin.
  const isValidExtId = /^[a-p]{32}$/.test(extIdHeader) || /^[0-9a-f-]{36}$/i.test(extIdHeader);
  if (clientHeader === 'extension' && isValidExtId) {
    return true;
  }

  return false;
}

function setCorsHeaders(req: http.IncomingMessage, res: http.ServerResponse): void {
  const origin = req.headers.origin || '';
  if (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Pin-Agent-Client, X-Pin-Agent-Extension-Id'
  );
}

async function readJsonBody<T>(req: http.IncomingMessage, maxBytes = 4 * 1024 * 1024): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Request payload too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return (raw ? JSON.parse(raw) : {}) as T;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

export async function startBridgeServer(opts?: {
  port?: number;
  host?: string;
}): Promise<BridgeServerHandle> {
  const token = await loadOrCreateToken();
  const initialCfg = await loadConfig();
  const host = opts?.host || initialCfg.host || '127.0.0.1';
  const requestedPort = opts?.port ?? initialCfg.port ?? 17321;
  let inFlightStreams = 0;

  const server = http.createServer(async (req, res) => {
    setCorsHeaders(req, res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${host}`);

    // Public health probe (no sensitive info exposed; reports active stream count for zero-drop restarts)
    if (req.method === 'GET' && url.pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        service: 'pin-agent-bridge',
        version: '0.4.0',
        inFlightStreams
      });
      return;
    }

    if (!isAuthorizedRequest(req, token)) {
      sendJson(res, 403, {
        ok: false,
        error:
          'Forbidden: Requests must originate from the PinAgent browser extension or carry a valid Bearer token.'
      });
      return;
    }

    try {
      // GET /api/config
      if (req.method === 'GET' && url.pathname === '/api/config') {
        const config = await loadConfig();
        const detectedAgents = await detectInstalledAgents(config.agents);
        // Pre-warm lightweight distiller worker as soon as Side Panel connects!
        void prewarmDistillerSession(config, config.defaultAgentId);
        sendJson(res, 200, {
          ok: true,
          configPath: getConfigPath(),
          config,
          detectedAgents
        });
        return;
      }

      // PUT /api/config
      if (req.method === 'PUT' && url.pathname === '/api/config') {
        const incoming = await readJsonBody<Partial<PinAgentConfig>>(req);
        const current = await loadConfig();
        const next: PinAgentConfig = {
          ...current,
          ...incoming,
          host: '127.0.0.1', // Always enforce loopback binding for security
          proxy: {
            ...current.proxy,
            ...(incoming.proxy || {})
          },
          agents: Array.isArray(incoming.agents) ? incoming.agents : current.agents,
          workspaces: Array.isArray(incoming.workspaces) ? incoming.workspaces : current.workspaces,
          templates: Array.isArray(incoming.templates) ? incoming.templates : current.templates
        };
        await saveConfig(next);
        const detectedAgents = await detectInstalledAgents(next.agents);
        sendJson(res, 200, { ok: true, config: next, detectedAgents });
        return;
      }

      // POST /api/discover (auto-detect installed CLIs, shell proxy_on, local proxy ports, and git repos)
      if (req.method === 'POST' && url.pathname === '/api/discover') {
        const body = await readJsonBody<{ apply?: boolean }>(req);
        const report = await discoverLocalEnvironment();
        let config = await loadConfig();
        if (body.apply) {
          config = applyDiscoveryToConfig(config, report);
          await saveConfig(config);
        }
        const detectedAgents = await detectInstalledAgents(config.agents);
        sendJson(res, 200, { ok: true, report, config, detectedAgents });
        return;
      }

      // POST /api/proxy/test
      if (req.method === 'POST' && url.pathname === '/api/proxy/test') {
        const body = await readJsonBody<{
          mode?: 'url' | 'shell';
          shellInit?: string;
          httpProxy?: string;
          socksProxy?: string;
          probeTimeoutMs?: number;
        }>(req);
        const config = await loadConfig();
        const mode = body.mode || config.proxy.mode;
        const shellInit = (body.shellInit ?? config.proxy.shellInit ?? '').trim();

        if (mode === 'shell' && shellInit) {
          const hookInfo = await inspectShellProxyHook(shellInit);
          if (!hookInfo.exists) {
            sendJson(res, 200, {
              ok: true,
              alive: false,
              detail: `当前 Shell 中未找到 ${shellInit} 函数或命令`
            });
            return;
          }
          if (!hookInfo.exportedUrl) {
            sendJson(res, 200, {
              ok: true,
              alive: true,
              detail: `Shell 钩子 ${shellInit} 存在（未解析出显式 HTTP_PROXY URL）`
            });
            return;
          }
          const hp = parseHostPortFromProxyUrl(hookInfo.exportedUrl);
          if (!hp) {
            sendJson(res, 200, {
              ok: true,
              alive: true,
              detail: `Shell 钩子 ${shellInit} 已导出 ${maskProxyCredentials(hookInfo.exportedUrl)}`
            });
            return;
          }
          const probe = await probeTcpPort(hp.host, hp.port, body.probeTimeoutMs || 1000);
          sendJson(res, 200, {
            ok: true,
            alive: probe.alive,
            host: hp.host,
            port: hp.port,
            latencyMs: probe.latencyMs,
            detail: probe.alive
              ? `Shell 钩子 ${shellInit} 连通成功 -> ${maskProxyCredentials(hookInfo.exportedUrl)} (${probe.latencyMs}ms)`
              : `Shell 钩子 ${shellInit} 指向 ${hp.host}:${hp.port} 但端口未响应 (${probe.error || 'offline'})`
          });
          return;
        }

        const proxyUrl = (
          body.httpProxy ??
          body.socksProxy ??
          config.proxy.httpProxy ??
          config.proxy.socksProxy ??
          ''
        ).trim();
        const parsed = parseHostPortFromProxyUrl(proxyUrl);
        if (!parsed) {
          sendJson(res, 200, {
            ok: true,
            alive: false,
            detail: '未填写有效的代理 URL (如 http://127.0.0.1:7890)'
          });
          return;
        }
        const probe = await probeTcpPort(
          parsed.host,
          parsed.port,
          body.probeTimeoutMs || config.proxy.probeTimeoutMs || 800
        );
        sendJson(res, 200, {
          ok: true,
          alive: probe.alive,
          host: parsed.host,
          port: parsed.port,
          latencyMs: probe.latencyMs,
          detail: probe.alive
            ? `代理端口在线 (${parsed.host}:${parsed.port} · ${probe.latencyMs}ms)`
            : `代理端口未响应 (${parsed.host}:${parsed.port} · ${probe.error || 'offline'})`
        });
        return;
      }

      // POST /api/chat/close (gracefully terminates a persistent CLI worker when user clicks New Chat or switches CLI)
      if (req.method === 'POST' && url.pathname === '/api/chat/close') {
        const body = await readJsonBody<{ dialogId?: string }>(req);
        const closed = body.dialogId ? closePersistentDialogSession(body.dialogId) : false;
        sendJson(res, 200, { ok: true, closed, activeSessions: getActivePersistentSessionsInfo() });
        return;
      }

      // POST /api/chat/stream (SSE — up to 36MB body to allow multiple Retina PNG screenshots)
      if (req.method === 'POST' && url.pathname === '/api/chat/stream') {
        const body = await readJsonBody<ChatTurnRequest>(req, 36 * 1024 * 1024);
        const config = await loadConfig();

        req.socket.setTimeout(0);
        req.socket.setNoDelay(true);
        req.socket.setKeepAlive(true, 15_000);

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no'
        });
        res.flushHeaders?.();

        inFlightStreams += 1;
        const ac = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) ac.abort();
        });

        let emittedError = false;
        const startedAt = Date.now();
        const writeEvent = (ev: any) => {
          if (ev?.type === 'error') emittedError = true;
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(ev)}\n\n`);
          }
        };

        // Emit SSE heartbeat every 2s so UI displays live elapsed thinking time and connections never idle-timeout
        const heartbeatTimer = setInterval(() => {
          writeEvent({
            type: 'heartbeat',
            elapsedSec: Math.round((Date.now() - startedAt) / 1000)
          });
        }, 2000);

        try {
          await runAgentChatStream(config, body, writeEvent, ac.signal);
          // Background pre-warm the low-effort distiller worker so clicking "提炼钉入段落" seconds later has 0ms cold-start!
          void prewarmDistillerSession(config, body.agentId, body.proxyOverride);
        } catch (err: any) {
          if (!emittedError) {
            writeEvent({ type: 'error', message: err?.message || String(err) });
          }
        } finally {
          inFlightStreams = Math.max(0, inFlightStreams - 1);
          clearInterval(heartbeatTimer);
          if (!res.writableEnded) res.end();
        }
        return;
      }

      // POST /api/distill
      if (req.method === 'POST' && url.pathname === '/api/distill') {
        req.socket.setTimeout(0);
        const body = await readJsonBody<DistillNoteRequest>(req);
        const config = await loadConfig();
        const ac = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) ac.abort();
        });
        const draft = await distillConversationToNote(config, body, ac.signal);
        sendJson(res, 200, { ok: true, draft });
        return;
      }

      // GET /api/diagnostics (sanitized full bug-report bundle: masked config, active sessions, daemon log tails)
      if (req.method === 'GET' && url.pathname === '/api/diagnostics') {
        const config = await loadConfig();
        const detectedAgents = await detectInstalledAgents(config.agents);
        const logDir = getConfigDir();
        const readTailMasked = async (filename: string, maxLines = 100): Promise<string[]> => {
          try {
            const raw = await fs.readFile(path.join(logDir, filename), 'utf8');
            return raw
              .split(/\r?\n/)
              .filter(Boolean)
              .slice(-maxLines)
              .map((line) => maskProxyCredentials(line));
          } catch {
            return [];
          }
        };

        sendJson(res, 200, {
          ok: true,
          timestamp: new Date().toISOString(),
          bridgeVersion: '0.4.2',
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.version,
          inFlightStreams,
          activePersistentSessions: getActivePersistentSessionsInfo(),
          sanitizedConfig: {
            defaultAgentId: config.defaultAgentId,
            defaultTheme: config.defaultTheme,
            proxy: {
              mode: config.proxy.mode,
              httpProxy: maskProxyCredentials(config.proxy.httpProxy || ''),
              socksProxy: maskProxyCredentials(config.proxy.socksProxy || ''),
              shellInit: config.proxy.shellInit || '',
              noProxy: config.proxy.noProxy
            },
            agents: config.agents.map((a) => ({
              id: a.id,
              command: a.command,
              enabled: a.enabled,
              protocol: a.protocol,
              proxyMode: a.proxyMode,
              readOnlyDefault: a.readOnlyDefault,
              model: a.model || '',
              customEnvKeys: Object.keys(a.env || {})
            })),
            workspaceAliases: config.workspaces.map((w) => ({
              alias: w.alias,
              ideScheme: w.ideScheme || 'vscode'
            }))
          },
          detectedAgents: detectedAgents.map((d) => ({
            id: d.id,
            installed: d.installed
          })),
          bridgeStdoutTail: await readTailMasked('bridge.log', 80),
          bridgeStderrTail: await readTailMasked('bridge.err.log', 80)
        });
        return;
      }

      // POST /api/html/restore-backup (1-click Undo after direct CLI HTML modification)
      if (req.method === 'POST' && url.pathname === '/api/html/restore-backup') {
        const body = await readJsonBody<{ filePath: string; backupPath: string }>(req);
        const absHtml = resolveLocalHtmlPath(body.filePath);
        if (!absHtml || !body.backupPath || !path.isAbsolute(body.backupPath)) {
          sendJson(res, 400, { ok: false, error: '无效的 HTML 或备份路径' });
          return;
        }
        const expectedBackupDir = path.join(path.dirname(absHtml), '.pin-backup');
        const resolvedBackup = path.resolve(body.backupPath);
        if (!resolvedBackup.startsWith(path.resolve(expectedBackupDir) + path.sep)) {
          sendJson(res, 403, { ok: false, error: '备份路径校验未通过' });
          return;
        }
        const backupBuf = await fs.readFile(resolvedBackup);
        const tmpRestore = `${absHtml}.restore.${process.pid}`;
        await fs.writeFile(tmpRestore, backupBuf);
        await fs.rename(tmpRestore, absHtml);
        sendJson(res, 200, { ok: true, restoredPath: absHtml });
        return;
      }

      // POST /api/html/save
      if (req.method === 'POST' && url.pathname === '/api/html/save') {
        const body = await readJsonBody<SaveNoteToHtmlRequest>(req);
        const config = await loadConfig();
        const theme = body.theme || body.note.theme || config.defaultTheme || 'amber';
        const result = await saveStickyNoteToHtmlFile({
          filePath: body.filePath,
          note: { ...body.note, theme },
          mode: body.mode || 'insert',
          theme,
          createBackup: config.createBackupOnWrite
        });

        sendJson(res, 200, {
          ok: true,
          savedPath: result.savedPath,
          backupPath: result.backupPath,
          renderedInlineHtml: renderInlineAnchorHtml(body.note.anchor.exact, body.note),
          renderedCardHtml: renderStickyNoteCardHtml({ ...body.note, theme }, theme)
        });
        return;
      }

      // POST /api/ide/open (click source badge -> jump straight to file:line in local IDE)
      if (req.method === 'POST' && url.pathname === '/api/ide/open') {
        const body = await readJsonBody<{ repoAlias?: string; source: string }>(req);
        const config = await loadConfig();
        const ws =
          config.workspaces.find((w) => w.alias === body.repoAlias) || config.workspaces[0];
        if (!ws) {
          sendJson(res, 404, { ok: false, error: '尚未配置关联的本地代码仓库别名' });
          return;
        }
        const match = body.source.trim().match(/^([^\s:·]+)(?::(\d+))?/);
        if (!match) {
          sendJson(res, 400, { ok: false, error: `无法从徽章解析文件路径: ${body.source}` });
          return;
        }
        const relFile = match[1];
        const line = match[2] ? Number(match[2]) : 1;
        const absTarget = path.resolve(ws.path, relFile);
        if (!absTarget.startsWith(path.resolve(ws.path))) {
          sendJson(res, 403, { ok: false, error: '路径越界拦截' });
          return;
        }
        await fs.access(absTarget);

        const scheme = ws.ideScheme || 'vscode';
        const bin =
          scheme === 'cursor'
            ? 'cursor'
            : scheme === 'idea'
              ? 'idea'
              : scheme === 'antigravity'
                ? 'agy'
                : 'code';
        const args =
          scheme === 'idea'
            ? ['--line', String(line), absTarget]
            : ['-g', `${absTarget}:${line}`];

        const child = spawn(bin, args, { detached: true, stdio: 'ignore' });
        child.unref();
        sendJson(res, 200, { ok: true, opened: `${absTarget}:${line}`, ide: bin });
        return;
      }

      sendJson(res, 404, { ok: false, error: `Unknown route: ${req.method} ${url.pathname}` });
    } catch (err: any) {
      sendJson(res, 500, { ok: false, error: err?.message || String(err) });
    }
  });

  // Disable Node 18/20/22 default 300s requestTimeout so long reasoning SSE turns never get TCP-reset!
  server.timeout = 0;
  server.requestTimeout = 0;
  server.headersTimeout = 120_000;
  server.keepAliveTimeout = 120_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;

  return {
    server,
    host,
    port: actualPort,
    token,
    close: () =>
      new Promise<void>((resolve, reject) => {
        closeAllPersistentSessions();
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}
