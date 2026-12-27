import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import {
  renderInlineAnchorHtml,
  renderStickyNoteCardHtml
} from '@pin-agent/html-runtime';
import {
  BRIDGE_VERSION,
  type AgentProxyMode,
  type ChatStreamEvent,
  type ChatTurnRequest,
  type DistillNoteRequest,
  type IdeScheme,
  type PinAgentConfig,
  type SaveNoteToHtmlRequest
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
  resolveHtmlFileDir,
  resolveLocalHtmlPath,
  runAgentChatStream
} from './cli-runner.js';
import { applyDiscoveryToConfig, discoverLocalEnvironment } from './discover.js';
import { pickDirectoryNative, registerWorkspaceDirectory } from './finder-picker.js';
import {
  extractHtmlDiffLocator,
  saveStickyNoteToHtmlFile
} from './html-patcher.js';
import { getModelCatalogForAgent } from './model-catalog.js';
import { resolveSourceBadgeToRepoFile } from './path-compactor.js';
import {
  inspectShellProxyHook,
  maskProxyCredentials,
  parseHostPortFromProxyUrl,
  probeTcpPort
} from './proxy.js';
import {
  inspectLatestSessionContextUsage,
  listHistoricalCliSessions,
  loadHistoricalCliSessionMessages
} from './session-history.js';

export interface BridgeServerHandle {
  server: http.Server;
  host: string;
  port: number;
  token: string;
  close: () => Promise<void>;
}

interface ManagedBackgroundTurn {
  dialogId: string;
  agentId: string;
  sessionId?: string;
  titleHint?: string;
  startedAt: number;
  finished: boolean;
  events: ChatStreamEvent[];
  rawCount: number;
  subscribers: Set<(ev: ChatStreamEvent) => void>;
  abortController: AbortController;
  heartbeatTimer: NodeJS.Timeout;
  cleanupTimer?: NodeJS.Timeout;
}

const COMPLETED_TURN_RETAIN_MS = 15 * 60 * 1000;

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
  let directInFlightStreams = 0;
  const managedTurns = new Map<string, ManagedBackgroundTurn>();

  const countInFlightStreams = (): number => {
    let activeManaged = 0;
    for (const t of managedTurns.values()) {
      if (!t.finished) activeManaged++;
    }
    return directInFlightStreams + activeManaged;
  };

  const cleanupManagedTurn = (dialogId: string) => {
    const existing = managedTurns.get(dialogId);
    if (!existing) return;
    clearInterval(existing.heartbeatTimer);
    if (existing.cleanupTimer) clearTimeout(existing.cleanupTimer);
    managedTurns.delete(dialogId);
  };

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
        version: BRIDGE_VERSION,
        inFlightStreams: countInFlightStreams()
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
        // Note: Do NOT eagerly spawn __distiller__ CLI on Side Panel startup so we never contend with Turn 1 over proxy_on!
        void getModelCatalogForAgent(config, config.defaultAgentId).catch(() => {});
        sendJson(res, 200, {
          ok: true,
          bridgeVersion: BRIDGE_VERSION,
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
          host: '127.0.0.1',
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

      // GET /api/models?agentId=agy&refresh=0|1&proxyOverride=auto
      if (req.method === 'GET' && url.pathname === '/api/models') {
        const config = await loadConfig();
        const agentId = url.searchParams.get('agentId') || config.defaultAgentId;
        const forceRefresh = url.searchParams.get('refresh') === '1';
        const proxyOverride = (url.searchParams.get('proxyOverride') || undefined) as
          | AgentProxyMode
          | undefined;
        const catalog = await getModelCatalogForAgent(config, agentId, {
          forceRefresh,
          proxyOverride
        });
        sendJson(res, 200, { ok: true, catalog });
        return;
      }

      // POST /api/fs/pick-directory (opens native macOS Finder / OS directory picker)
      if (req.method === 'POST' && url.pathname === '/api/fs/pick-directory') {
        req.socket.setTimeout(0);
        const body = await readJsonBody<{
          prompt?: string;
          defaultPath?: string;
          htmlFilePath?: string;
          registerWorkspace?: boolean;
          ideScheme?: IdeScheme;
        }>(req);

        const config = await loadConfig();
        const fallbackDefault =
          body.defaultPath ||
          resolveHtmlFileDir(body.htmlFilePath) ||
          config.workspaces[0]?.path;

        const picked = await pickDirectoryNative({
          prompt: body.prompt,
          defaultPath: fallbackDefault
        });

        if (picked.cancelled || !picked.path) {
          sendJson(res, 200, { ok: true, cancelled: true });
          return;
        }

        if (body.registerWorkspace === false) {
          sendJson(res, 200, { ok: true, cancelled: false, path: picked.path });
          return;
        }

        const reg = registerWorkspaceDirectory(config, picked.path, body.ideScheme);
        await saveConfig(reg.config);
        sendJson(res, 200, {
          ok: true,
          cancelled: false,
          path: picked.path,
          created: reg.created,
          workspace: reg.workspace,
          config: reg.config
        });
        return;
      }

      // GET /api/sessions (lists historical CLI conversations in current working directory for --resume)
      if (req.method === 'GET' && url.pathname === '/api/sessions') {
        const config = await loadConfig();
        const agentId = url.searchParams.get('agentId') || config.defaultAgentId;
        const workspaceAlias = url.searchParams.get('workspaceAlias') || undefined;
        const htmlFilePath = url.searchParams.get('htmlFilePath') || undefined;
        const includeAllDirs = url.searchParams.get('includeAllDirs') === '1';
        const limit = Number(url.searchParams.get('limit') || '35') || 35;

        const listing = await listHistoricalCliSessions(config, {
          agentId,
          workspaceAlias,
          htmlFilePath,
          includeAllDirs,
          limit
        });

        // Mark any session currently streaming in a ManagedBackgroundTurn as 'active'!
        const activeSessionIds = new Set<string>();
        for (const t of managedTurns.values()) {
          if (!t.finished && t.agentId === agentId && t.sessionId) {
            activeSessionIds.add(t.sessionId);
          }
        }
        for (const s of listing.sessions) {
          if (activeSessionIds.has(s.sessionId)) {
            s.status = 'active';
          }
        }

        sendJson(res, 200, { ok: true, ...listing });
        return;
      }

      // GET /api/chat/active (lists all currently running or recently buffered background turns so UI can switch freely without losing streams!)
      if (req.method === 'GET' && url.pathname === '/api/chat/active') {
        const turns = Array.from(managedTurns.values()).map((t) => ({
          dialogId: t.dialogId,
          agentId: t.agentId,
          sessionId: t.sessionId,
          titleHint: t.titleHint,
          startedAt: t.startedAt,
          finished: t.finished
        }));
        sendJson(res, 200, { ok: true, turns });
        return;
      }

      // GET /api/sessions/messages (loads full past Q&A turns + latest context window usage when resuming a CLI conversation)
      if (req.method === 'GET' && url.pathname === '/api/sessions/messages') {
        const config = await loadConfig();
        const agentId = url.searchParams.get('agentId') || config.defaultAgentId;
        const sessionId = url.searchParams.get('sessionId') || '';
        const [turns, latestUsage] = await Promise.all([
          loadHistoricalCliSessionMessages(config, agentId, sessionId),
          inspectLatestSessionContextUsage(config, agentId, sessionId)
        ]);
        sendJson(res, 200, { ok: true, turns, latestUsage });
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

      // POST /api/chat/abort (explicitly stops an in-flight turn when user clicks Stop button)
      if (req.method === 'POST' && url.pathname === '/api/chat/abort') {
        const body = await readJsonBody<{ dialogId?: string }>(req);
        const turn = body.dialogId ? managedTurns.get(body.dialogId) : undefined;
        let aborted = false;
        if (turn && !turn.finished) {
          turn.abortController.abort();
          aborted = true;
        }
        sendJson(res, 200, { ok: true, aborted });
        return;
      }

      // POST /api/chat/close (gracefully terminates a persistent CLI worker when user explicitly clicks New Chat or switches CLI)
      if (req.method === 'POST' && url.pathname === '/api/chat/close') {
        const body = await readJsonBody<{ dialogId?: string }>(req);
        if (body.dialogId) {
          const turn = managedTurns.get(body.dialogId);
          if (turn && !turn.finished) {
            turn.abortController.abort();
          }
          cleanupManagedTurn(body.dialogId);
        }
        const closed = body.dialogId ? closePersistentDialogSession(body.dialogId, true) : false;
        sendJson(res, 200, { ok: true, closed, activeSessions: getActivePersistentSessionsInfo() });
        return;
      }

      // GET /api/chat/attach?dialogId=<id> (re-attaches Side Panel after collapse/reopen and replays buffered + live SSE events!)
      if (req.method === 'GET' && url.pathname === '/api/chat/attach') {
        const dialogId = url.searchParams.get('dialogId') || '';
        const turn = dialogId ? managedTurns.get(dialogId) : undefined;
        if (!turn) {
          sendJson(res, 200, { ok: true, active: false });
          return;
        }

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

        // Replay buffered events captured so far (including while Side Panel was closed!)
        for (const ev of turn.events) {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(ev)}\n\n`);
          }
        }

        if (turn.finished) {
          if (!res.writableEnded) res.end();
          return;
        }

        const subscriber = (ev: ChatStreamEvent) => {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(ev)}\n\n`);
            if (ev.type === 'done') {
              res.end();
            }
          }
        };
        turn.subscribers.add(subscriber);
        res.on('close', () => {
          turn.subscribers.delete(subscriber);
        });
        return;
      }

      // POST /api/chat/stream (SSE — decoupled from HTTP socket close when dialogId is set so collapsing Side Panel never interrupts generation!)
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

        if (body.dialogId) {
          const dialogId = body.dialogId;
          const prevTurn = managedTurns.get(dialogId);
          if (prevTurn) {
            if (!prevTurn.finished) prevTurn.abortController.abort();
            cleanupManagedTurn(dialogId);
          }

          const ac = new AbortController();
          const startedAt = Date.now();
          const managed: ManagedBackgroundTurn = {
            dialogId,
            agentId: body.agentId,
            sessionId: body.sessionId,
            titleHint: body.prompt.trim().slice(0, 60),
            startedAt,
            finished: false,
            events: [],
            rawCount: 0,
            subscribers: new Set(),
            abortController: ac,
            heartbeatTimer: setInterval(() => {}, 2000)
          };

          const broadcast = (ev: ChatStreamEvent) => {
            if (ev.type === 'session' && ev.sessionId) {
              managed.sessionId = ev.sessionId;
            } else if (ev.type === 'done' && ev.sessionId) {
              managed.sessionId = ev.sessionId;
            }
            if (ev.type === 'heartbeat') {
              // Update latest elapsed time without bloating replay buffer
              const lastIdx = managed.events.length - 1;
              if (lastIdx >= 0 && managed.events[lastIdx].type === 'heartbeat') {
                managed.events[lastIdx] = ev;
              } else {
                managed.events.push(ev);
              }
            } else if (ev.type === 'delta') {
              const lastIdx = managed.events.length - 1;
              const prev = lastIdx >= 0 ? managed.events[lastIdx] : null;
              if (prev && prev.type === 'delta') {
                managed.events[lastIdx] = { type: 'delta', text: prev.text + ev.text };
              } else {
                managed.events.push(ev);
              }
            } else if (ev.type === 'raw') {
              managed.rawCount += 1;
              if (managed.rawCount <= 250) {
                managed.events.push(ev);
              }
            } else {
              managed.events.push(ev);
            }

            for (const sub of Array.from(managed.subscribers)) {
              sub(ev);
            }
          };

          clearInterval(managed.heartbeatTimer);
          managed.heartbeatTimer = setInterval(() => {
            broadcast({
              type: 'heartbeat',
              elapsedSec: Math.round((Date.now() - startedAt) / 1000)
            });
          }, 2000);

          const clientSubscriber = (ev: ChatStreamEvent) => {
            if (!res.writableEnded) {
              res.write(`data: ${JSON.stringify(ev)}\n\n`);
            }
          };
          managed.subscribers.add(clientSubscriber);
          res.on('close', () => {
            // Only detach SSE viewer! Background CLI generation continues safely if user collapsed Side Panel!
            managed.subscribers.delete(clientSubscriber);
          });

          managedTurns.set(dialogId, managed);

          let emittedError = false;
          try {
            await runAgentChatStream(
              config,
              body,
              (ev) => {
                if (ev.type === 'error') emittedError = true;
                broadcast(ev);
              },
              ac.signal
            );
          } catch (err: any) {
            if (!emittedError) {
              broadcast({ type: 'error', message: err?.message || String(err) });
            }
          } finally {
            clearInterval(managed.heartbeatTimer);
            managed.finished = true;
            // Ensure a terminal `done` event exists in buffer so late re-attachers finalize cleanly
            if (!managed.events.some((e) => e.type === 'done')) {
              broadcast({ type: 'done', fullText: '' });
            }
            managed.cleanupTimer = setTimeout(
              () => cleanupManagedTurn(dialogId),
              COMPLETED_TURN_RETAIN_MS
            );
            managed.cleanupTimer.unref?.();
            for (const sub of Array.from(managed.subscribers)) {
              managed.subscribers.delete(sub);
            }
            if (!res.writableEnded) res.end();
          }
          return;
        }

        // Legacy stateless stream (when no dialogId is supplied)
        directInFlightStreams += 1;
        const ac = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) ac.abort();
        });

        let emittedError = false;
        const startedAt = Date.now();
        const writeEvent = (ev: ChatStreamEvent) => {
          if (ev?.type === 'error') emittedError = true;
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(ev)}\n\n`);
          }
        };

        const heartbeatTimer = setInterval(() => {
          writeEvent({
            type: 'heartbeat',
            elapsedSec: Math.round((Date.now() - startedAt) / 1000)
          });
        }, 2000);

        try {
          await runAgentChatStream(config, body, writeEvent, ac.signal);
        } catch (err: any) {
          if (!emittedError) {
            writeEvent({ type: 'error', message: err?.message || String(err) });
          }
        } finally {
          directInFlightStreams = Math.max(0, directInFlightStreams - 1);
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
          bridgeVersion: BRIDGE_VERSION,
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.version,
          inFlightStreams: countInFlightStreams(),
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
              effort: a.effort || '',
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

      // POST /api/html/diff-locator (on-demand diff locator for historical direct-edit turns!)
      if (req.method === 'POST' && url.pathname === '/api/html/diff-locator') {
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
        const [beforeHtml, afterHtml] = await Promise.all([
          fs.readFile(resolvedBackup, 'utf8'),
          fs.readFile(absHtml, 'utf8')
        ]);
        const locator = extractHtmlDiffLocator(beforeHtml, afterHtml);
        sendJson(res, 200, { ok: true, locator });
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

      // POST /api/ide/open (click source badge -> resolves relative path OR `pkg.ClassName:line` and jumps straight into local IDE!)
      if (req.method === 'POST' && url.pathname === '/api/ide/open') {
        const body = await readJsonBody<{ repoAlias?: string; source: string }>(req);
        const config = await loadConfig();
        if (config.workspaces.length === 0) {
          sendJson(res, 404, { ok: false, error: '尚未配置关联的本地工作目录 / 代码仓库' });
          return;
        }

        const primaryWs = config.workspaces.find((w) => w.alias === body.repoAlias);
        const candidateWorkspaces = primaryWs
          ? [primaryWs, ...config.workspaces.filter((w) => w.alias !== primaryWs.alias)]
          : config.workspaces;

        let resolvedHit: {
          ws: (typeof config.workspaces)[number];
          absTarget: string;
          line: number;
        } | null = null;

        for (const ws of candidateWorkspaces) {
          const found = await resolveSourceBadgeToRepoFile(ws.path, body.source);
          if (found) {
            resolvedHit = { ws, absTarget: found.absTarget, line: found.line };
            break;
          }
        }

        if (!resolvedHit) {
          sendJson(res, 404, {
            ok: false,
            error: `未在关联工作目录中找到对应源码文件: ${body.source}`
          });
          return;
        }

        const scheme = resolvedHit.ws.ideScheme || 'vscode';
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
            ? ['--line', String(resolvedHit.line), resolvedHit.absTarget]
            : ['-g', `${resolvedHit.absTarget}:${resolvedHit.line}`];

        const child = spawn(bin, args, { detached: true, stdio: 'ignore' });
        child.unref();
        sendJson(res, 200, {
          ok: true,
          opened: `${resolvedHit.absTarget}:${resolvedHit.line}`,
          ide: bin
        });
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
        for (const id of Array.from(managedTurns.keys())) {
          const t = managedTurns.get(id);
          t?.abortController.abort();
          cleanupManagedTurn(id);
        }
        closeAllPersistentSessions();
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}
