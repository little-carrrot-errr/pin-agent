import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  DEFAULT_NO_PROXY,
  type AgentProfile,
  type AgentProxyMode,
  type GlobalProxyConfig,
  type PinAgentConfig
} from '@pin-agent/shared';

const execFileAsync = promisify(execFile);

export const SHELL_STDOUT_SENTINEL = '__PIN_AGENT_STREAM_START__';

const PROXY_ENV_KEYS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy'
] as const;

export interface ResolvedProxyExecution {
  env: NodeJS.ProcessEnv;
  proxyActive: boolean;
  effectiveMode: AgentProxyMode;
  proxyDetail: string;
  /** Non-empty only when global proxy mode is 'shell' and proxy is active */
  shellInitCommand?: string;
}

let cachedShellHookProbe: {
  hook: string;
  checkedAt: number;
  exists: boolean;
  exportedUrl?: string;
} | null = null;

export async function inspectShellProxyHook(
  shellInit: string
): Promise<{ exists: boolean; exportedUrl?: string }> {
  if (process.platform === 'win32' || !shellInit.trim()) {
    return { exists: false };
  }
  const hook = shellInit.trim();
  if (cachedShellHookProbe && cachedShellHookProbe.hook === hook && Date.now() - cachedShellHookProbe.checkedAt < 30_000) {
    return {
      exists: cachedShellHookProbe.exists,
      exportedUrl: cachedShellHookProbe.exportedUrl
    };
  }

  const shellBin = process.env.SHELL || '/bin/zsh';
  const isSimpleIdent = /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(hook);
  const script = isSimpleIdent
    ? `if type ${hook} >/dev/null 2>&1; then ${hook} >/dev/null 2>&1; printf "__PA_HOOK_OK__|%s" "\${HTTP_PROXY:-\${http_proxy:-\${ALL_PROXY:-\${all_proxy:-}}}}"; else printf "__PA_HOOK_NO__|"; fi`
    : `{ ${hook}; } >/dev/null 2>&1; printf "__PA_HOOK_OK__|%s" "\${HTTP_PROXY:-\${http_proxy:-\${ALL_PROXY:-\${all_proxy:-}}}}"`;

  try {
    const { stdout } = await execFileAsync(shellBin, ['-ic', script], { timeout: 4500 });
    const okIdx = stdout.lastIndexOf('__PA_HOOK_OK__|');
    if (okIdx >= 0) {
      const exportedUrl = stdout
        .slice(okIdx + '__PA_HOOK_OK__|'.length)
        .trim()
        .split(/\r?\n/)[0]
        ?.trim();
      cachedShellHookProbe = {
        hook,
        checkedAt: Date.now(),
        exists: true,
        exportedUrl: exportedUrl || undefined
      };
      return { exists: true, exportedUrl: exportedUrl || undefined };
    }
  } catch {
    // ignore shell error
  }

  cachedShellHookProbe = { hook, checkedAt: Date.now(), exists: false };
  return { exists: false };
}

export function parseHostPortFromProxyUrl(proxyUrl: string): { host: string; port: number } | null {
  if (!proxyUrl || !proxyUrl.trim()) return null;
  try {
    const normalized = /^[a-zA-Z0-9+.-]+:\/\//.test(proxyUrl.trim())
      ? proxyUrl.trim()
      : `http://${proxyUrl.trim()}`;
    const u = new URL(normalized);
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    if (!u.hostname || !Number.isFinite(port) || port <= 0) return null;
    return { host: u.hostname, port };
  } catch {
    return null;
  }
}

export function probeTcpPort(
  host: string,
  port: number,
  timeoutMs = 600
): Promise<{ alive: boolean; latencyMs: number; error?: string }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;

    const finish = (alive: boolean, error?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ alive, latencyMs: Date.now() - started, error });
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, `Timeout (${timeoutMs}ms)`));
    socket.once('error', (err) => finish(false, err.message));
    socket.connect(port, host);
  });
}

export function stripProxyEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of PROXY_ENV_KEYS) {
    delete clean[key];
  }
  return clean;
}

export function applyProxyUrlEnv(
  baseEnv: NodeJS.ProcessEnv,
  httpProxy: string,
  socksProxy: string | undefined,
  noProxy: string
): NodeJS.ProcessEnv {
  const env = stripProxyEnv(baseEnv);
  const primary = httpProxy.trim() || (socksProxy ? socksProxy.trim() : '');
  const all = (socksProxy && socksProxy.trim()) || primary;
  if (primary) {
    env.HTTP_PROXY = primary;
    env.HTTPS_PROXY = primary;
    env.http_proxy = primary;
    env.https_proxy = primary;
  }
  if (all) {
    env.ALL_PROXY = all;
    env.all_proxy = all;
  }
  const bypass = (noProxy || DEFAULT_NO_PROXY).trim();
  env.NO_PROXY = bypass;
  env.no_proxy = bypass;
  return env;
}

export async function resolveProxyForAgent(
  config: PinAgentConfig,
  agent: AgentProfile,
  overrideMode?: AgentProxyMode,
  baseEnv: NodeJS.ProcessEnv = process.env
): Promise<ResolvedProxyExecution> {
  const effectiveMode: AgentProxyMode = overrideMode || agent.proxyMode || 'off';
  const mergedBase: NodeJS.ProcessEnv = {
    ...baseEnv,
    ...(agent.env || {})
  };

  if (effectiveMode === 'off') {
    return {
      env: stripProxyEnv(mergedBase),
      proxyActive: false,
      effectiveMode,
      proxyDetail: '直连 (已剥离代理环境变量)'
    };
  }

  if (effectiveMode === 'custom') {
    const customUrl = (agent.customProxyUrl || config.proxy.httpProxy || '').trim();
    if (!customUrl) {
      return {
        env: stripProxyEnv(mergedBase),
        proxyActive: false,
        effectiveMode,
        proxyDetail: '未配置自定义代理 -> 回退直连'
      };
    }
    return {
      env: applyProxyUrlEnv(mergedBase, customUrl, undefined, config.proxy.noProxy),
      proxyActive: true,
      effectiveMode,
      proxyDetail: `独立代理 (${maskProxyCredentials(customUrl)})`
    };
  }

  const proxyCfg: GlobalProxyConfig = config.proxy;

  // Priority 1: Shell pre-hook mode (e.g. `proxy_on` in ~/.zshrc)
  if (proxyCfg.mode === 'shell' && proxyCfg.shellInit?.trim() && process.platform !== 'win32') {
    const hookCmd = proxyCfg.shellInit.trim();
    if (effectiveMode === 'auto') {
      const hookInfo = await inspectShellProxyHook(hookCmd);
      if (!hookInfo.exists) {
        return {
          env: stripProxyEnv(mergedBase),
          proxyActive: false,
          effectiveMode,
          proxyDetail: `智能直连 (当前机器未定义 ${hookCmd})`
        };
      }
      if (hookInfo.exportedUrl) {
        const hp = parseHostPortFromProxyUrl(hookInfo.exportedUrl);
        if (hp) {
          const probe = await probeTcpPort(hp.host, hp.port, Math.max(proxyCfg.probeTimeoutMs || 800, 800));
          if (!probe.alive) {
            return {
              env: stripProxyEnv(mergedBase),
              proxyActive: false,
              effectiveMode,
              proxyDetail: `智能直连 (${hookCmd} 目标 ${hp.host}:${hp.port} 不可达)`
            };
          }
          const env = stripProxyEnv(mergedBase);
          env.NO_PROXY = proxyCfg.noProxy || DEFAULT_NO_PROXY;
          env.no_proxy = env.NO_PROXY;
          return {
            env,
            proxyActive: true,
            effectiveMode,
            proxyDetail: `智能代理 (${hookCmd} -> ${hp.host}:${hp.port}, ${probe.latencyMs}ms)`,
            shellInitCommand: hookCmd
          };
        }
      }
    }

    const env = stripProxyEnv(mergedBase);
    env.NO_PROXY = proxyCfg.noProxy || DEFAULT_NO_PROXY;
    env.no_proxy = env.NO_PROXY;
    return {
      env,
      proxyActive: true,
      effectiveMode,
      proxyDetail: `Shell 代理钩子 (${hookCmd})`,
      shellInitCommand: hookCmd
    };
  }

  // Priority 2: Standard Proxy URL mode
  const candidateUrl = (proxyCfg.httpProxy || proxyCfg.socksProxy || '').trim();
  const target = parseHostPortFromProxyUrl(candidateUrl);

  if (effectiveMode === 'auto') {
    if (target) {
      const probe = await probeTcpPort(target.host, target.port, proxyCfg.probeTimeoutMs || 600);
      if (!probe.alive) {
        return {
          env: stripProxyEnv(mergedBase),
          proxyActive: false,
          effectiveMode,
          proxyDetail: `智能直连 (代理端口 ${target.host}:${target.port} 未启动)`
        };
      }
      return {
        env: applyProxyUrlEnv(mergedBase, proxyCfg.httpProxy, proxyCfg.socksProxy, proxyCfg.noProxy),
        proxyActive: true,
        effectiveMode,
        proxyDetail: `智能代理已启用 (${target.host}:${target.port}, ${probe.latencyMs}ms)`
      };
    }

    return {
      env: stripProxyEnv(mergedBase),
      proxyActive: false,
      effectiveMode,
      proxyDetail: '未配置代理地址 -> 直连'
    };
  }

  // effectiveMode === 'on' in URL mode
  if (!candidateUrl) {
    return {
      env: stripProxyEnv(mergedBase),
      proxyActive: false,
      effectiveMode,
      proxyDetail: '代理开关为开但 URL 为空 -> 回退直连'
    };
  }

  return {
    env: applyProxyUrlEnv(mergedBase, proxyCfg.httpProxy, proxyCfg.socksProxy, proxyCfg.noProxy),
    proxyActive: true,
    effectiveMode,
    proxyDetail: `强制代理 (${maskProxyCredentials(candidateUrl)})`
  };
}

export function maskProxyCredentials(urlStr: string): string {
  try {
    const u = new URL(urlStr);
    if (u.password || u.username) {
      u.username = '***';
      u.password = '***';
    }
    return u.toString().replace(/\/$/, '');
  } catch {
    return urlStr;
  }
}

/**
 * Wraps a command safely in interactive zsh/bash when `mode === 'shell'` (e.g. `proxy_on`).
 * - Silences all stdout emitted by `.zshrc` or `proxy_on` itself (`>/dev/null 2>&1`)
 * - Prints `SHELL_STDOUT_SENTINEL` right before `exec` so `cli-runner` ignores any interactive shell banner noise!
 * - Guards single-word function names with `type <fn>` so moving across machines without `proxy_on` never fails!
 */
export function buildShellWrappedSpawn(
  command: string,
  args: string[],
  shellInitCommand: string
): { file: string; args: string[] } {
  const shellBin = process.env.SHELL || '/bin/zsh';
  const trimmedHook = shellInitCommand.trim();
  const safeHook = /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(trimmedHook)
    ? `type ${trimmedHook} >/dev/null 2>&1 && ${trimmedHook} >/dev/null 2>&1 || true`
    : `{ ${trimmedHook}; } >/dev/null 2>&1 || true`;

  const quotedCmd = [command, ...args].map(shellSingleQuote).join(' ');
  const script = `${safeHook}; printf "${SHELL_STDOUT_SENTINEL}\\n"; exec ${quotedCmd}`;
  return {
    file: shellBin,
    args: ['-ic', script]
  };
}

export function shellSingleQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}
