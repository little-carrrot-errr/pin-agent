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
  type ChatImageAttachment,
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

export function getScreenshotsDir(): string {
  return path.join(getConfigDir(), 'screenshots');
}

export function getSandboxWorkspaceDir(): string {
  return path.join(getConfigDir(), 'sandbox-cwd');
}

export async function ensureSandboxWorkspaceDir(): Promise<string> {
  await ensureConfigDir();
  const dir = getSandboxWorkspaceDir();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const SCREENSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // Auto-clean screenshots older than 7 days
const MAX_IMAGES_PER_TURN = 6;
const MAX_SINGLE_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB per image

const ALLOWED_IMAGE_MIMES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif'
};

async function pruneOldScreenshots(dir: string): Promise<void> {
  try {
    const entries = await fs.readdir(dir);
    const cutoff = Date.now() - SCREENSHOT_TTL_MS;
    await Promise.all(
      entries.map(async (name) => {
        if (!name.startsWith('shot-')) return;
        const full = path.join(dir, name);
        const st = await fs.stat(full).catch(() => null);
        if (st && st.isFile() && st.mtimeMs < cutoff) {
          await fs.unlink(full).catch(() => {});
        }
      })
    );
  } catch {
    // ignore background cleanup errors
  }
}

export async function ensureScreenshotsDir(): Promise<string> {
  await ensureConfigDir();
  const dir = getScreenshotsDir();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  void pruneOldScreenshots(dir);
  return dir;
}

export async function materializeImageAttachments(
  images?: ChatImageAttachment[]
): Promise<string[]> {
  if (!Array.isArray(images) || images.length === 0) return [];
  if (images.length > MAX_IMAGES_PER_TURN) {
    throw new Error(`单次提问最多支持附带 ${MAX_IMAGES_PER_TURN} 张截图`);
  }

  const dir = await ensureScreenshotsDir();
  const savedPaths: string[] = [];

  for (let i = 0; i < images.length; i++) {
    const item = images[i];
    if (!item || typeof item.dataBase64 !== 'string' || !item.dataBase64.trim()) {
      continue;
    }

    let declaredMime = (item.mimeType || 'image/png').toLowerCase().trim();
    let rawBase64 = item.dataBase64.trim();

    const dataUrlMatch = rawBase64.match(/^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i);
    if (dataUrlMatch) {
      declaredMime = dataUrlMatch[1].toLowerCase();
      rawBase64 = dataUrlMatch[2].trim();
    }

    const ext = ALLOWED_IMAGE_MIMES[declaredMime];
    if (!ext) {
      throw new Error(`不支持的图片格式: ${declaredMime}（仅支持 PNG / JPEG / WebP / GIF）`);
    }

    const buf = Buffer.from(rawBase64, 'base64');
    if (buf.length === 0) {
      throw new Error('截图数据为空');
    }
    if (buf.length > MAX_SINGLE_IMAGE_BYTES) {
      throw new Error(`单张截图大小超过 15MB 限制 (${(buf.length / 1024 / 1024).toFixed(1)}MB)`);
    }

    const rand = crypto.randomBytes(4).toString('hex');
    const filename = `shot-${Date.now()}-${i + 1}-${rand}.${ext}`;
    const absPath = path.join(dir, filename);
    await fs.writeFile(absPath, buf, { mode: 0o600 });
    savedPaths.push(absPath);
  }

  return savedPaths;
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
