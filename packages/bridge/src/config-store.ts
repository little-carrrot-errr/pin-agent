import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  BUILTIN_AGENTS,
  BUILTIN_TEMPLATES,
  createDefaultConfig,
  type AgentProfile,
  type PinAgentConfig
} from '@pin-agent/shared';
import { applyDiscoveryToConfig, discoverLocalEnvironment } from './discover.js';

const execFileAsync = promisify(execFile);

export function getConfigDir(): string {
  return process.env.PIN_AGENT_HOME || path.join(os.homedir(), '.pin-agent');
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), 'config.json');
}

export function getTokenPath(): string {
  return path.join(getConfigDir(), 'token');
}

export async function ensureConfigDir(): Promise<string> {
  const dir = getConfigDir();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export async function loadOrCreateToken(): Promise<string> {
  await ensureConfigDir();
  const tokenPath = getTokenPath();
  try {
    const existing = (await fs.readFile(tokenPath, 'utf8')).trim();
    if (existing.length >= 24) return existing;
  } catch {
    // Generate fresh token below
  }
  const token = 'pa_' + crypto.randomBytes(24).toString('hex');
  await fs.writeFile(tokenPath, token + '\n', { encoding: 'utf8', mode: 0o600 });
  return token;
}

export async function loadConfig(): Promise<PinAgentConfig> {
  await ensureConfigDir();
  const cfgPath = getConfigPath();
  const defaults = createDefaultConfig();
  try {
    const raw = await fs.readFile(cfgPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PinAgentConfig>;
    const merged: PinAgentConfig = {
      ...defaults,
      ...parsed,
      proxy: {
        ...defaults.proxy,
        ...(parsed.proxy || {})
      },
      agents: mergeAgents(defaults.agents, parsed.agents),
      workspaces: Array.isArray(parsed.workspaces) ? parsed.workspaces : defaults.workspaces,
      templates: Array.isArray(parsed.templates) && parsed.templates.length > 0
        ? parsed.templates
        : structuredClone(BUILTIN_TEMPLATES)
    };
    return merged;
  } catch {
    if (process.env.VITEST || process.env.NODE_ENV === 'test') {
      await saveConfig(defaults);
      return defaults;
    }
    // First boot: automatically discover installed CLIs, shell `proxy_on`, and local git repos!
    try {
      const report = await discoverLocalEnvironment();
      const autoConfigured = applyDiscoveryToConfig(defaults, report);
      await saveConfig(autoConfigured);
      return autoConfigured;
    } catch {
      await saveConfig(defaults);
      return defaults;
    }
  }
}

function mergeAgents(defaults: AgentProfile[], saved?: AgentProfile[]): AgentProfile[] {
  if (!Array.isArray(saved) || saved.length === 0) {
    return structuredClone(BUILTIN_AGENTS);
  }
  const byId = new Map<string, AgentProfile>();
  for (const item of saved) {
    if (item && item.id) byId.set(item.id, item);
  }
  for (const builtin of defaults) {
    if (!byId.has(builtin.id)) {
      byId.set(builtin.id, structuredClone(builtin));
    }
  }
  return Array.from(byId.values());
}

export async function saveConfig(config: PinAgentConfig): Promise<PinAgentConfig> {
  await ensureConfigDir();
  const cfgPath = getConfigPath();
  const tmpPath = `${cfgPath}.tmp.${process.pid}`;
  await fs.writeFile(tmpPath, JSON.stringify(config, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600
  });
  await fs.rename(tmpPath, cfgPath);
  return config;
}

export interface DetectedAgentStatus {
  id: string;
  command: string;
  installed: boolean;
  resolvedPath?: string;
}

export async function detectInstalledAgents(agents: AgentProfile[]): Promise<DetectedAgentStatus[]> {
  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  return Promise.all(
    agents.map(async (agent) => {
      try {
        if (path.isAbsolute(agent.command)) {
          await fs.access(agent.command);
          return { id: agent.id, command: agent.command, installed: true, resolvedPath: agent.command };
        }
        const { stdout } = await execFileAsync(whichCmd, [agent.command], { timeout: 2500 });
        const resolved = stdout.split(/\r?\n/)[0]?.trim();
        return {
          id: agent.id,
          command: agent.command,
          installed: Boolean(resolved),
          resolvedPath: resolved || undefined
        };
      } catch {
        return { id: agent.id, command: agent.command, installed: false };
      }
    })
  );
}
