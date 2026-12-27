import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentProfile,
  AgentProxyMode,
  CliEffortOption,
  CliModelCatalog,
  CliModelFamilyOption,
  PinAgentConfig
} from '@pin-agent/shared';
import { ensureConfigDir, getConfigDir } from './config-store.js';
import {
  SHELL_STDOUT_SENTINEL,
  buildShellWrappedSpawn,
  resolveProxyForAgent
} from './proxy.js';

const EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

const EFFORT_META: Record<string, { shortLabel: string; label: string }> = {
  none: { shortLabel: 'None', label: 'None (不思考)' },
  low: { shortLabel: 'Low', label: 'Low (极速响应)' },
  medium: { shortLabel: 'Medium', label: 'Medium (均衡推理)' },
  high: { shortLabel: 'High', label: 'High (深度思考)' },
  xhigh: { shortLabel: 'XHigh', label: 'XHigh (超强深挖)' },
  max: { shortLabel: 'Max', label: 'Max (极限算力)' }
};

function normalizeEffortKey(raw: string): string {
  const k = raw.trim().toLowerCase();
  if (k === 'extra') return 'xhigh';
  return k;
}

function buildEffortOption(id: string, resolvedModelId?: string): CliEffortOption {
  const norm = normalizeEffortKey(id);
  const meta = EFFORT_META[norm] || {
    shortLabel: norm.toUpperCase(),
    label: norm.toUpperCase()
  };
  return {
    id: norm,
    shortLabel: meta.shortLabel,
    label: meta.label,
    ...(resolvedModelId ? { resolvedModelId } : {})
  };
}

const AGY_FALLBACK_LINES = [
  'gemini-4-neon-low\tGemini Neon (Low)',
  'gemini-4-neon-medium\tGemini Neon (Medium)',
  'gemini-4-neon-high\tGemini Neon (High)',
  'gemini-4-neon-xhigh\tGemini Neon (XHigh)',
  'gemini-4-carbon-low\tGemini Carbon (Low)',
  'gemini-4-carbon-medium\tGemini Carbon (Medium)',
  'gemini-4-carbon-high\tGemini Carbon (High)',
  'gemini-helium-low\tGemini Helium (Low)',
  'gemini-helium-medium\tGemini Helium (Medium)',
  'gemini-helium-high\tGemini Helium (High)',
  'gemini-helium-xhigh\tGemini Helium (XHigh)',
  'gemini-4-hydrogen-low\tGemini Hydrogen (Low)',
  'gemini-4-hydrogen-medium\tGemini Hydrogen (Medium)',
  'gemini-4-hydrogen-high\tGemini Hydrogen (High)',
  'gemini-4-hydrogen-xhigh\tGemini Hydrogen (XHigh)',
  'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
  'gemini-pro-orchestrator\tOrchestrator (Carbon)',
  'claude-opus-5-5-low\tClaude Opus 5.5 (Low)',
  'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
  'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
  'claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)',
  'claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)',
  'claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)'
];

export function parseAgyModelsOutput(
  rawLines: string[],
  settingsDefaultModel?: string
): {
  families: CliModelFamilyOption[];
  cliDefaultModelLabel?: string;
  cliDefaultFamilyId?: string;
  cliDefaultEffort?: string;
} {
  const familyMap = new Map<
    string,
    {
      id: string;
      label: string;
      modelId?: string;
      effortsMap: Map<string, CliEffortOption>;
      rawItems: { slug: string; display: string; effort?: string }[];
    }
  >();

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('Fetching')) continue;
    const tabMatch = line.match(/^([a-zA-Z0-9._-]+)\s*\t+\s*(.+)$/);
    if (!tabMatch) continue;

    const slug = tabMatch[1].trim();
    const display = tabMatch[2].trim();

    const dispEffortMatch = display.match(
      /^(.+?)\s*\((None|Low|Medium|High|XHigh|Extra|Max)\)\s*$/i
    );
    const slugEffortMatch = slug.match(/^(.*)-(none|low|medium|high|xhigh|extra|max)$/i);

    if (dispEffortMatch && slugEffortMatch) {
      const familyId = slugEffortMatch[1];
      const familyLabel = dispEffortMatch[1].trim();
      const effortKey = normalizeEffortKey(dispEffortMatch[2]);

      let fam = familyMap.get(familyId);
      if (!fam) {
        fam = {
          id: familyId,
          label: familyLabel,
          effortsMap: new Map(),
          rawItems: []
        };
        familyMap.set(familyId, fam);
      }
      fam.effortsMap.set(effortKey, buildEffortOption(effortKey, slug));
      fam.rawItems.push({ slug, display, effort: effortKey });
    } else {
      familyMap.set(slug, {
        id: slug,
        label: display,
        modelId: slug,
        effortsMap: new Map(),
        rawItems: [{ slug, display }]
      });
    }
  }

  const families: CliModelFamilyOption[] = [];
  let cliDefaultFamilyId: string | undefined;
  let cliDefaultEffort: string | undefined;
  const trimmedSetting = settingsDefaultModel?.trim();

  for (const fam of familyMap.values()) {
    const efforts = Array.from(fam.effortsMap.values()).sort(
      (a, b) => EFFORT_ORDER.indexOf(a.id) - EFFORT_ORDER.indexOf(b.id)
    );
    const defaultEffort = efforts.some((e) => e.id === 'high')
      ? 'high'
      : efforts[efforts.length - 1]?.id;

    if (trimmedSetting) {
      const matchedItem = fam.rawItems.find(
        (it) =>
          it.display.toLowerCase() === trimmedSetting.toLowerCase() ||
          it.slug.toLowerCase() === trimmedSetting.toLowerCase()
      );
      if (matchedItem) {
        cliDefaultFamilyId = fam.id;
        cliDefaultEffort = matchedItem.effort;
      } else if (fam.label.toLowerCase() === trimmedSetting.toLowerCase()) {
        cliDefaultFamilyId = fam.id;
        cliDefaultEffort = defaultEffort;
      }
    }

    families.push({
      id: fam.id,
      label: fam.label,
      modelId: fam.modelId,
      defaultEffort,
      efforts
    });
  }

  return {
    families,
    cliDefaultModelLabel: trimmedSetting || undefined,
    cliDefaultFamilyId,
    cliDefaultEffort
  };
}

async function runCliCaptureLines(
  config: PinAgentConfig,
  agent: AgentProfile,
  subArgs: string[],
  proxyOverride?: AgentProxyMode,
  timeoutMs = 9000
): Promise<string[]> {
  const proxyExec = await resolveProxyForAgent(config, agent, proxyOverride);
  const spawnSpec = proxyExec.shellInitCommand
    ? buildShellWrappedSpawn(agent.command, subArgs, proxyExec.shellInitCommand)
    : { file: agent.command, args: subArgs };

  return new Promise((resolve, reject) => {
    const child = spawn(spawnSpec.file, spawnSpec.args, {
      cwd: os.tmpdir(),
      env: proxyExec.env,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`CLI models query timed out (${timeoutMs}ms)`));
    }, timeoutMs);

    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (proxyExec.shellInitCommand) {
        const idx = stdout.indexOf(SHELL_STDOUT_SENTINEL);
        if (idx >= 0) {
          stdout = stdout.slice(idx + SHELL_STDOUT_SENTINEL.length);
        }
      }
      const lines = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length > 0) {
        resolve(lines);
      } else if (code !== 0) {
        reject(new Error(stderr.trim() || `Exit code ${code}`));
      } else {
        resolve([]);
      }
    });
  });
}

async function readJsonSafe(p: string): Promise<any | null> {
  try {
    return JSON.parse(await fs.readFile(p, 'utf8'));
  } catch {
    return null;
  }
}

const memoryCatalogCache = new Map<string, { catalog: CliModelCatalog; expiresAt: number }>();
const inFlightRefresh = new Map<string, Promise<CliModelCatalog>>();
const CACHE_TTL_MS = 30 * 60 * 1000;

function getDiskCachePath(): string {
  return path.join(getConfigDir(), 'models-cache.json');
}

async function loadDiskCachedCatalog(agentId: string): Promise<CliModelCatalog | null> {
  const data = await readJsonSafe(getDiskCachePath());
  return data && data[agentId] ? (data[agentId] as CliModelCatalog) : null;
}

async function saveDiskCachedCatalog(agentId: string, catalog: CliModelCatalog): Promise<void> {
  try {
    await ensureConfigDir();
    const p = getDiskCachePath();
    const existing = (await readJsonSafe(p)) || {};
    existing[agentId] = catalog;
    await fs.writeFile(p, JSON.stringify(existing, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600
    });
  } catch {
    // ignore cache write error
  }
}

function detectCliKind(agent: AgentProfile): 'agy' | 'claude' | 'opencode' | 'gemini' | 'codex' | 'custom' {
  const id = agent.id.toLowerCase();
  const cmdBase = agent.command.split(/[\\/]/).pop()?.toLowerCase() || id;
  if (cmdBase === 'agy' || id === 'agy') return 'agy';
  if (cmdBase === 'claude' || cmdBase === 'cc' || id === 'claude' || id === 'cc') return 'claude';
  if (cmdBase === 'opencode' || id === 'opencode') return 'opencode';
  if (cmdBase === 'gemini' || id === 'gemini') return 'gemini';
  if (cmdBase === 'codex' || id === 'codex') return 'codex';
  return 'custom';
}

export async function getModelCatalogForAgent(
  config: PinAgentConfig,
  agentId: string,
  opts?: { forceRefresh?: boolean; proxyOverride?: AgentProxyMode }
): Promise<CliModelCatalog> {
  const agent = config.agents.find((a) => a.id === agentId);
  if (!agent) {
    throw new Error(`未找到 Agent 配置: ${agentId}`);
  }

  const mem = memoryCatalogCache.get(agentId);
  if (!opts?.forceRefresh && mem && mem.expiresAt > Date.now()) {
    return mem.catalog;
  }

  const kind = detectCliKind(agent);
  const home = os.homedir();

  if (kind === 'agy') {
    const agySettings = await readJsonSafe(
      path.join(home, '.gemini', 'antigravity-cli', 'settings.json')
    );
    const settingsModel =
      agent.model ||
      (typeof agySettings?.model === 'string' ? agySettings.model : undefined);

    if (!opts?.forceRefresh) {
      const disk = await loadDiskCachedCatalog(agentId);
      if (disk && disk.families.length > 0) {
        // Re-apply latest settings.json default in case user changed model in terminal
        if (settingsModel) {
          disk.cliDefaultModelLabel = settingsModel;
        }
        memoryCatalogCache.set(agentId, {
          catalog: disk,
          expiresAt: Date.now() + CACHE_TTL_MS
        });
        // Trigger background live refresh quietly if disk cache is older than 30 min
        if (Date.now() - Date.parse(disk.updatedAt || '0') > CACHE_TTL_MS) {
          void refreshAgyCatalogLive(config, agent, settingsModel, opts?.proxyOverride).catch(
            () => {}
          );
        }
        return disk;
      }
    }

    if (opts?.forceRefresh) {
      return await refreshAgyCatalogLive(config, agent, settingsModel, opts?.proxyOverride);
    }

    // First cold call without disk cache: return instant rich fallback in 0ms & refresh live in background!
    const fallbackParsed = parseAgyModelsOutput(AGY_FALLBACK_LINES, settingsModel);
    const instantCatalog: CliModelCatalog = {
      agentId: agent.id,
      cliDefaultModelLabel: fallbackParsed.cliDefaultModelLabel,
      cliDefaultFamilyId: fallbackParsed.cliDefaultFamilyId,
      cliDefaultEffort: fallbackParsed.cliDefaultEffort,
      supportsSeparateEffortFlag: false,
      families: fallbackParsed.families,
      fetchedLive: false,
      updatedAt: new Date().toISOString()
    };
    void refreshAgyCatalogLive(config, agent, settingsModel, opts?.proxyOverride).catch(() => {});
    return instantCatalog;
  }

  if (kind === 'claude') {
    const claudeSettings = await readJsonSafe(path.join(home, '.claude', 'settings.json'));
    const stdEfforts = ['low', 'medium', 'high', 'max'].map((e) => buildEffortOption(e));
    const discoveredModels: string[] = [];
    const pushUnique = (v?: unknown) => {
      if (typeof v === 'string' && v.trim() && !discoveredModels.includes(v.trim())) {
        discoveredModels.push(v.trim());
      }
    };
    pushUnique(agent.model);
    pushUnique(claudeSettings?.model);
    pushUnique(claudeSettings?.env?.ANTHROPIC_MODEL);
    pushUnique(claudeSettings?.env?.ANTHROPIC_SMALL_FAST_MODEL);
    pushUnique(claudeSettings?.env?.ANTHROPIC_DEFAULT_OPUS_MODEL);
    pushUnique(claudeSettings?.env?.ANTHROPIC_DEFAULT_SONNET_MODEL);
    pushUnique(claudeSettings?.env?.ANTHROPIC_DEFAULT_HAIKU_MODEL);

    const families: CliModelFamilyOption[] = [];
    for (const m of discoveredModels) {
      families.push({
        id: m,
        label: `${m} (本机配置)`,
        modelId: m,
        defaultEffort: 'high',
        efforts: stdEfforts
      });
    }
    for (const preset of [
      { id: 'opus', label: 'Claude Opus (Latest)' },
      { id: 'sonnet', label: 'Claude Sonnet (Latest)' },
      { id: 'haiku', label: 'Claude Haiku (Fast)' },
      { id: 'claude-opus-4-6', label: 'claude-opus-4-6' },
      { id: 'claude-sonnet-4-6', label: 'claude-sonnet-4-6' }
    ]) {
      if (!families.some((f) => f.id.toLowerCase() === preset.id.toLowerCase())) {
        families.push({
          id: preset.id,
          label: preset.label,
          modelId: preset.id,
          defaultEffort: 'high',
          efforts: stdEfforts
        });
      }
    }

    const defaultModel =
      agent.model ||
      claudeSettings?.model ||
      claudeSettings?.env?.ANTHROPIC_MODEL ||
      'sonnet';
    const defaultEffort =
      agent.effort ||
      (typeof claudeSettings?.effortLevel === 'string'
        ? normalizeEffortKey(claudeSettings.effortLevel)
        : undefined);

    const catalog: CliModelCatalog = {
      agentId: agent.id,
      cliDefaultModelLabel: String(defaultModel),
      cliDefaultFamilyId: families.find(
        (f) => f.id.toLowerCase() === String(defaultModel).toLowerCase()
      )?.id,
      cliDefaultEffort: defaultEffort,
      supportsSeparateEffortFlag: true,
      families,
      fetchedLive: true,
      updatedAt: new Date().toISOString()
    };
    memoryCatalogCache.set(agentId, { catalog, expiresAt: Date.now() + 5 * 60 * 1000 });
    return catalog;
  }

  if (kind === 'codex') {
    let codexDefaultModel: string | undefined = agent.model;
    let codexDefaultEffort: string | undefined = agent.effort;
    try {
      const toml = await fs.readFile(path.join(home, '.codex', 'config.toml'), 'utf8');
      const mMatch = toml.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
      const eMatch = toml.match(/^\s*model_reasoning_effort\s*=\s*["']([^"']+)["']/m);
      if (!codexDefaultModel && mMatch) codexDefaultModel = mMatch[1];
      if (!codexDefaultEffort && eMatch) codexDefaultEffort = normalizeEffortKey(eMatch[1]);
    } catch {
      // ignore
    }
    const efforts = ['low', 'medium', 'high', 'xhigh'].map((e) => buildEffortOption(e));
    const modelIds = Array.from(
      new Set([
        ...(codexDefaultModel ? [codexDefaultModel] : []),
        'gpt-5.4',
        'gpt-5.3-codex',
        'o3',
        'o4-mini'
      ])
    );
    const catalog: CliModelCatalog = {
      agentId: agent.id,
      cliDefaultModelLabel: codexDefaultModel,
      cliDefaultFamilyId: codexDefaultModel,
      cliDefaultEffort: codexDefaultEffort || 'medium',
      supportsSeparateEffortFlag: true,
      families: modelIds.map((m) => ({
        id: m,
        label: m,
        modelId: m,
        defaultEffort: 'medium',
        efforts
      })),
      fetchedLive: true,
      updatedAt: new Date().toISOString()
    };
    return catalog;
  }

  if (kind === 'opencode') {
    const efforts = ['low', 'medium', 'high', 'max'].map((e) => buildEffortOption(e));
    let lines: string[] = [];
    if (opts?.forceRefresh) {
      lines = await runCliCaptureLines(config, agent, ['models'], opts.proxyOverride, 6000).catch(
        () => []
      );
    }
    const modelIds =
      lines.length > 0
        ? lines.filter((l) => l.includes('/'))
        : [
            ...(agent.model ? [agent.model] : []),
            'anthropic/claude-sonnet-4-5',
            'anthropic/claude-opus-4-5',
            'openai/gpt-5',
            'google/gemini-2.5-pro'
          ];
    return {
      agentId: agent.id,
      cliDefaultModelLabel: agent.model,
      supportsSeparateEffortFlag: true,
      families: modelIds.slice(0, 30).map((m) => ({
        id: m,
        label: m,
        modelId: m,
        defaultEffort: 'high',
        efforts
      })),
      fetchedLive: lines.length > 0,
      updatedAt: new Date().toISOString()
    };
  }

  if (kind === 'gemini') {
    const gemSettings = await readJsonSafe(path.join(home, '.gemini', 'settings.json'));
    const defModel =
      agent.model || (typeof gemSettings?.model === 'string' ? gemSettings.model : undefined);
    const modelIds = Array.from(
      new Set([
        ...(defModel ? [defModel] : []),
        'gemini-2.5-pro',
        'gemini-2.5-flash',
        'gemini-2.5-flash-lite'
      ])
    );
    return {
      agentId: agent.id,
      cliDefaultModelLabel: defModel || 'gemini-2.5-pro',
      cliDefaultFamilyId: defModel,
      supportsSeparateEffortFlag: false,
      families: modelIds.map((m) => ({
        id: m,
        label: m,
        modelId: m,
        efforts: []
      })),
      fetchedLive: true,
      updatedAt: new Date().toISOString()
    };
  }

  return {
    agentId: agent.id,
    cliDefaultModelLabel: agent.model,
    supportsSeparateEffortFlag: true,
    families: agent.model
      ? [
          {
            id: agent.model,
            label: agent.model,
            modelId: agent.model,
            efforts: ['low', 'medium', 'high'].map((e) => buildEffortOption(e))
          }
        ]
      : [],
    fetchedLive: false,
    updatedAt: new Date().toISOString()
  };
}

async function refreshAgyCatalogLive(
  config: PinAgentConfig,
  agent: AgentProfile,
  settingsModel?: string,
  proxyOverride?: AgentProxyMode
): Promise<CliModelCatalog> {
  const existingPromise = inFlightRefresh.get(agent.id);
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<CliModelCatalog> => {
    try {
      const lines = await runCliCaptureLines(
        config,
        agent,
        ['models'],
        proxyOverride,
        25_000
      ).catch(() => [] as string[]);
      const diskPrev = lines.length === 0 ? await loadDiskCachedCatalog(agent.id) : null;
      if (lines.length === 0 && diskPrev && diskPrev.families.length > 0) {
        if (settingsModel) diskPrev.cliDefaultModelLabel = settingsModel;
        memoryCatalogCache.set(agent.id, {
          catalog: diskPrev,
          expiresAt: Date.now() + CACHE_TTL_MS
        });
        return diskPrev;
      }

      const parsed = parseAgyModelsOutput(
        lines.length > 0 ? lines : AGY_FALLBACK_LINES,
        settingsModel
      );
      const catalog: CliModelCatalog = {
        agentId: agent.id,
        cliDefaultModelLabel: parsed.cliDefaultModelLabel,
        cliDefaultFamilyId: parsed.cliDefaultFamilyId,
        cliDefaultEffort: parsed.cliDefaultEffort,
        supportsSeparateEffortFlag: false,
        families:
          parsed.families.length > 0
            ? parsed.families
            : parseAgyModelsOutput(AGY_FALLBACK_LINES, settingsModel).families,
        fetchedLive: lines.length > 0,
        updatedAt: new Date().toISOString()
      };
      memoryCatalogCache.set(agent.id, {
        catalog,
        expiresAt: Date.now() + CACHE_TTL_MS
      });
      if (lines.length > 0) {
        await saveDiskCachedCatalog(agent.id, catalog);
      }
      return catalog;
    } finally {
      inFlightRefresh.delete(agent.id);
    }
  })();

  inFlightRefresh.set(agent.id, task);
  return task;
}

/**
 * Resolves UI-selected `(modelOverride, effortOverride)` into exact CLI flag arguments
 * without ever emitting invalid `--model` + `--effort` combinations!
 */
export function resolveEffectiveModelAndEffort(
  catalog: CliModelCatalog | null,
  agent: AgentProfile,
  modelOverride?: string,
  effortOverride?: string
): { modelArg?: string; effortArg?: string } {
  const rawModel =
    modelOverride && modelOverride !== 'default' ? modelOverride.trim() : agent.model?.trim() || '';
  const rawEffort =
    effortOverride && effortOverride !== 'default'
      ? normalizeEffortKey(effortOverride)
      : agent.effort
        ? normalizeEffortKey(agent.effort)
        : '';

  const kind = detectCliKind(agent);

  // For Antigravity (`agy`), effort is encoded directly into the model variant slug (e.g. `gemini-4-neon-xhigh`).
  // Always resolve an explicit `--model=<slug>` fallback from catalog/settings (e.g. `gemini-4-carbon-high`)
  // even when user leaves Model & Effort on "默认", so `agy` never fails with `plan model not specified` if remote `loadCodeAssist` times out over proxy!
  if (kind === 'agy' || (catalog && !catalog.supportsSeparateEffortFlag)) {
    const families =
      catalog?.families || parseAgyModelsOutput(AGY_FALLBACK_LINES, agent.model).families;

    // 1. User selected a model family (or default family from settings.json / fallback)
    const targetFamilyId = rawModel || catalog?.cliDefaultFamilyId || 'gemini-4-carbon';
    const fam = families.find(
      (f) =>
        f.id.toLowerCase() === targetFamilyId.toLowerCase() ||
        f.label.toLowerCase() === targetFamilyId.toLowerCase() ||
        (f.modelId && f.modelId.toLowerCase() === targetFamilyId.toLowerCase())
    );

    if (fam) {
      if (fam.efforts.length === 0) {
        return { modelArg: fam.modelId || fam.id };
      }
      const wantEffort =
        rawEffort ||
        (!rawModel && catalog?.cliDefaultEffort ? catalog.cliDefaultEffort : '') ||
        fam.defaultEffort ||
        'high';
      const matchedEffort =
        fam.efforts.find((e) => e.id === wantEffort) ||
        fam.efforts.find((e) => e.id === 'high') ||
        fam.efforts[fam.efforts.length - 1];
      return { modelArg: matchedEffort?.resolvedModelId || fam.modelId || fam.id };
    }

    // 2. If rawModel is already an exact variant slug (e.g. `gemini-helium-low`) and rawEffort overrides it
    if (rawModel) {
      for (const f of families) {
        const hit = f.efforts.find(
          (e) => e.resolvedModelId?.toLowerCase() === rawModel.toLowerCase()
        );
        if (hit) {
          if (!rawEffort) return { modelArg: hit.resolvedModelId };
          const switched = f.efforts.find((e) => e.id === rawEffort);
          return { modelArg: switched?.resolvedModelId || hit.resolvedModelId };
        }
      }
      return { modelArg: rawModel };
    }

    return { modelArg: 'gemini-4-carbon-high' };
  }

  if (!rawModel && !rawEffort) {
    return {};
  }

  // For CLIs with separate model & effort flags (`claude`, `codex`, `opencode`, custom)
  let resolvedModel = rawModel || undefined;
  if (rawModel && catalog) {
    const fam = catalog.families.find((f) => f.id === rawModel);
    if (fam?.modelId) resolvedModel = fam.modelId;
  }
  return {
    modelArg: resolvedModel,
    effortArg: rawEffort || undefined
  };
}
