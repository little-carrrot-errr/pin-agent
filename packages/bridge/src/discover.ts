import fs from 'node:fs/promises';
import https from 'node:https';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentProxyMode, PinAgentConfig } from '@pin-agent/shared';
import { maskProxyCredentials, parseHostPortFromProxyUrl, probeTcpPort } from './proxy.js';

const execFileAsync = promisify(execFile);

const COMMON_LOCAL_PROXY_PORTS = [7890, 7897, 7891, 6152, 6153, 1087, 1080, 10809, 10808];

export interface DiscoveredProxyInfo {
  hasShellProxyOn: boolean;
  shellName: string;
  shellProxyTargetMasked?: string;
  shellProxyReachable?: boolean;
  envHttpProxyMasked?: string;
  activeLocalPorts: { port: number; latencyMs: number }[];
  recommendedMode: 'shell' | 'url' | 'none';
  recommendedHttpProxy: string;
  recommendedShellInit: string;
}

export interface DiscoveredCliDetail {
  id: string;
  name: string;
  command: string;
  installed: boolean;
  resolvedPath?: string;
  configSummary: string;
  usesCustomGateway: boolean;
  recommendedProxyMode: AgentProxyMode;
  reason: string;
}

export interface DiscoveredRepoCandidate {
  alias: string;
  path: string;
}

export interface EnvironmentDiscoveryReport {
  platform: NodeJS.Platform;
  proxy: DiscoveredProxyInfo;
  agents: DiscoveredCliDetail[];
  repoCandidates: DiscoveredRepoCandidate[];
}

async function detectShellProxyOn(): Promise<{
  exists: boolean;
  shellName: string;
  exportedUrl?: string;
}> {
  if (process.platform === 'win32') {
    return { exists: false, shellName: 'cmd' };
  }
  const shellBin = process.env.SHELL || '/bin/zsh';
  const shellName = path.basename(shellBin);
  try {
    const script =
      'if type proxy_on >/dev/null 2>&1; then proxy_on >/dev/null 2>&1; printf "FOUND|%s" "${HTTP_PROXY:-${http_proxy:-${ALL_PROXY:-${all_proxy:-}}}}"; else printf "MISSING|"; fi';
    const { stdout } = await execFileAsync(shellBin, ['-ic', script], { timeout: 4500 });
    const markerIdx = stdout.lastIndexOf('FOUND|');
    if (markerIdx >= 0) {
      const exportedUrl = stdout.slice(markerIdx + 'FOUND|'.length).trim().split(/\r?\n/)[0]?.trim();
      return { exists: true, shellName, exportedUrl: exportedUrl || undefined };
    }
  } catch {
    // ignore shell timeout/errors
  }
  return { exists: false, shellName };
}

async function scanLocalProxyPorts(): Promise<{ port: number; latencyMs: number }[]> {
  const checks = await Promise.all(
    COMMON_LOCAL_PROXY_PORTS.map(async (port) => {
      const res = await probeTcpPort('127.0.0.1', port, 220);
      return res.alive ? { port, latencyMs: res.latencyMs } : null;
    })
  );
  return checks.filter((x): x is { port: number; latencyMs: number } => x !== null);
}

async function readJsonSafe(filePath: string): Promise<any | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function resolveBinary(cmd: string): Promise<string | undefined> {
  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    const { stdout } = await execFileAsync(whichCmd, [cmd], { timeout: 2000 });
    const first = stdout.split(/\r?\n/)[0]?.trim();
    return first || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Performs a real direct (unproxied) TLS/HTTP HEAD reachability probe within `timeoutMs`.
 * Unlike naive hostname string guessing, this accurately distinguishes domestic/intranet gateways
 * (reachable directly in <1.5s) from overseas custom gateways like `api.poe.com` or `openrouter.ai`
 * (which time out or reset over direct connection and therefore REQUIRE proxy!).
 */
function probeDirectEndpointReachable(urlStr: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(wallTimer);
      resolve(ok);
    };
    let req: http.ClientRequest | null = null;
    const wallTimer = setTimeout(() => {
      req?.destroy();
      finish(false);
    }, timeoutMs);

    try {
      const u = new URL(urlStr);
      const isHttps = u.protocol === 'https:';
      const lib = isHttps ? https : http;
      req = lib.request(
        {
          hostname: u.hostname,
          port: u.port || (isHttps ? 443 : 80),
          path: '/',
          method: 'HEAD',
          timeout: timeoutMs,
          agent: false
        },
        (res) => {
          res.resume();
          finish(true);
        }
      );
      req.once('timeout', () => {
        req?.destroy();
        finish(false);
      });
      req.once('error', () => finish(false));
      req.end();
    } catch {
      finish(false);
    }
  });
}

async function discoverGitRepos(): Promise<DiscoveredRepoCandidate[]> {
  const home = os.homedir();
  const searchRoots = [
    path.join(home, 'projects'),
    path.join(home, 'code'),
    path.join(home, 'workspace'),
    path.join(home, 'repos')
  ];
  const found: DiscoveredRepoCandidate[] = [];
  const seen = new Set<string>();

  for (const root of searchRoots) {
    try {
      const entries = await fs.readdir(root, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('.')) continue;
        const full = path.join(root, e.name);
        try {
          await fs.access(path.join(full, '.git'));
          if (!seen.has(full)) {
            seen.add(full);
            found.push({ alias: e.name, path: full });
          }
        } catch {
          // not a git repo
        }
      }
    } catch {
      // root doesn't exist
    }
  }
  return found.slice(0, 20);
}

export async function discoverLocalEnvironment(): Promise<EnvironmentDiscoveryReport> {
  const home = os.homedir();
  const [shellProxy, activeLocalPorts, repoCandidates] = await Promise.all([
    detectShellProxyOn(),
    scanLocalProxyPorts(),
    discoverGitRepos()
  ]);

  const envProxy =
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.HTTPS_PROXY ||
    process.env.ALL_PROXY ||
    '';

  let shellProxyReachable: boolean | undefined;
  if (shellProxy.exportedUrl) {
    const hp = parseHostPortFromProxyUrl(shellProxy.exportedUrl);
    if (hp) {
      const probe = await probeTcpPort(hp.host, hp.port, 900);
      shellProxyReachable = probe.alive;
    }
  }

  let recommendedMode: 'shell' | 'url' | 'none' = 'none';
  let recommendedHttpProxy = '';
  let recommendedShellInit = '';

  if (shellProxy.exists) {
    recommendedMode = 'shell';
    recommendedShellInit = 'proxy_on';
    if (activeLocalPorts[0]) {
      recommendedHttpProxy = `http://127.0.0.1:${activeLocalPorts[0].port}`;
    }
  } else if (envProxy) {
    recommendedMode = 'url';
    recommendedHttpProxy = envProxy;
  } else if (activeLocalPorts[0]) {
    recommendedMode = 'url';
    recommendedHttpProxy = `http://127.0.0.1:${activeLocalPorts[0].port}`;
  }

  const hasAnyProxy = recommendedMode !== 'none';

  // Inspect known CLI agents & their config files
  const [agyPath, claudePath, opencodePath, geminiPath, codexPath] = await Promise.all([
    resolveBinary('agy'),
    resolveBinary('claude'),
    resolveBinary('opencode'),
    resolveBinary('gemini'),
    resolveBinary('codex')
  ]);

  const agySettings = await readJsonSafe(
    path.join(home, '.gemini', 'antigravity-cli', 'settings.json')
  );
  const claudeSettings = await readJsonSafe(path.join(home, '.claude', 'settings.json'));
  const opencodeSettings = await readJsonSafe(
    path.join(home, '.config', 'opencode', 'opencode.json')
  );

  const claudeBaseUrl = (claudeSettings?.env?.ANTHROPIC_BASE_URL as string | undefined)?.trim();
  const claudeProbeTarget = claudeBaseUrl || 'https://api.anthropic.com';
  const [agyDirectOk, claudeDirectOk] = await Promise.all([
    probeDirectEndpointReachable('https://antigravity.google', 1600),
    claudePath ? probeDirectEndpointReachable(claudeProbeTarget, 1600) : Promise.resolve(true)
  ]);

  const preferredActiveProxyMode: AgentProxyMode = shellProxy.exists
    ? 'on'
    : hasAnyProxy
      ? 'auto'
      : 'off';

  let claudeHostLabel = 'api.anthropic.com';
  try {
    if (claudeBaseUrl) claudeHostLabel = new URL(claudeBaseUrl).hostname;
  } catch {
    // ignore malformed URL
  }

  const agents: DiscoveredCliDetail[] = [
    {
      id: 'agy',
      name: 'Antigravity (agy)',
      command: 'agy',
      installed: Boolean(agyPath),
      resolvedPath: agyPath,
      configSummary: agySettings?.model
        ? `~/.gemini/antigravity-cli/settings.json (model: ${agySettings.model})`
        : 'Default settings',
      usesCustomGateway: false,
      recommendedProxyMode: agyDirectOk && !shellProxy.exists ? 'off' : preferredActiveProxyMode,
      reason: !agyDirectOk || shellProxy.exists
        ? 'antigravity.google requires proxy on current network; enabled detected proxy'
        : 'Direct HTTPS probe to antigravity.google succeeded'
    },
    {
      id: 'claude',
      name: 'Claude Code (cc)',
      command: 'claude',
      installed: Boolean(claudePath),
      resolvedPath: claudePath,
      configSummary: claudeBaseUrl
        ? `~/.claude/settings.json (endpoint: ${claudeHostLabel}, directReachable=${claudeDirectOk})`
        : `Official endpoint (${claudeHostLabel}, directReachable=${claudeDirectOk})`,
      usesCustomGateway: Boolean(claudeBaseUrl),
      recommendedProxyMode: claudeDirectOk ? 'off' : preferredActiveProxyMode,
      reason: claudeDirectOk
        ? `Direct HTTPS probe to ${claudeHostLabel} succeeded (<1.6s); using clean direct mode (off)`
        : `Direct HTTPS probe to ${claudeHostLabel} timed out/failed; enabled proxy (${preferredActiveProxyMode})`
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      command: 'opencode',
      installed: Boolean(opencodePath),
      resolvedPath: opencodePath,
      configSummary: opencodeSettings ? '~/.config/opencode/opencode.json found' : 'Default config',
      usesCustomGateway: Boolean(opencodeSettings?.provider),
      recommendedProxyMode: 'off',
      reason: 'Defaults to clean direct connection unless overseas provider requires proxy'
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      command: 'gemini',
      installed: Boolean(geminiPath),
      resolvedPath: geminiPath,
      configSummary: 'Google Gemini CLI',
      usesCustomGateway: false,
      recommendedProxyMode: shellProxy.exists ? 'on' : hasAnyProxy ? 'auto' : 'off',
      reason: hasAnyProxy
        ? 'Google API endpoint; uses detected proxy configuration'
        : 'Direct connection'
    },
    {
      id: 'codex',
      name: 'OpenAI Codex',
      command: 'codex',
      installed: Boolean(codexPath),
      resolvedPath: codexPath,
      configSummary: 'OpenAI Codex CLI',
      usesCustomGateway: false,
      recommendedProxyMode: hasAnyProxy ? 'auto' : 'off',
      reason: hasAnyProxy ? 'Uses auto-probed proxy when available' : 'Direct connection'
    }
  ];

  return {
    platform: process.platform,
    proxy: {
      hasShellProxyOn: shellProxy.exists,
      shellName: shellProxy.shellName,
      shellProxyTargetMasked: shellProxy.exportedUrl
        ? maskProxyCredentials(shellProxy.exportedUrl)
        : undefined,
      shellProxyReachable,
      envHttpProxyMasked: envProxy ? maskProxyCredentials(envProxy) : undefined,
      activeLocalPorts,
      recommendedMode,
      recommendedHttpProxy: recommendedHttpProxy || 'http://127.0.0.1:7890',
      recommendedShellInit: recommendedShellInit || 'proxy_on'
    },
    agents,
    repoCandidates
  };
}

export function applyDiscoveryToConfig(
  baseConfig: PinAgentConfig,
  report: EnvironmentDiscoveryReport
): PinAgentConfig {
  const next = structuredClone(baseConfig);

  if (report.proxy.recommendedMode === 'shell') {
    next.proxy.mode = 'shell';
    next.proxy.shellInit = report.proxy.recommendedShellInit;
  } else if (report.proxy.recommendedMode === 'url') {
    next.proxy.mode = 'url';
    next.proxy.httpProxy = report.proxy.recommendedHttpProxy;
  }

  for (const agent of next.agents) {
    const disc = report.agents.find((a) => a.id === agent.id);
    if (disc) {
      agent.proxyMode = disc.recommendedProxyMode;
    }
  }

  const firstInstalled = report.agents.find((a) => a.installed);
  if (firstInstalled) {
    next.defaultAgentId = firstInstalled.id;
  }

  if (next.workspaces.length === 0 && report.repoCandidates.length > 0) {
    next.workspaces = report.repoCandidates.slice(0, 8).map((r) => ({
      alias: r.alias,
      path: r.path,
      ideScheme: 'vscode'
    }));
  }

  return next;
}
