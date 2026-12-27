import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {
  BUILTIN_TEMPLATES,
  HTML_DIR_WORKSPACE_ALIAS,
  inferContextWindowLimit,
  type AgentProfile,
  type ChatStreamEvent,
  type ChatTurnRequest,
  type ContextUsageSnapshot,
  type DistilledNoteDraft,
  type DistillNoteRequest,
  type PinAgentConfig
} from '@pin-agent/shared';
import {
  getModelCatalogForAgent,
  resolveEffectiveModelAndEffort
} from './model-catalog.js';
import {
  compactPathsInText,
  compactSourceReference
} from './path-compactor.js';
import { recordPinAgentSessionTurn } from './session-history.js';
import {
  SHELL_STDOUT_SENTINEL,
  buildShellWrappedSpawn,
  resolveProxyForAgent,
  type ResolvedProxyExecution
} from './proxy.js';
import {
  ensureSandboxWorkspaceDir,
  ensureScreenshotsDir,
  materializeImageAttachments
} from './config-store.js';
import { extractHtmlDiffLocator } from './html-patcher.js';

export interface BuiltCliInvocation {
  command: string;
  args: string[];
  stdinText?: string;
  cwd?: string;
  persistentKind?: 'agy-stream' | 'claude-stream';
}

export function resolveLocalHtmlPath(htmlFilePath?: string): string | undefined {
  if (!htmlFilePath) return undefined;
  try {
    const pathname = htmlFilePath.startsWith('file://')
      ? decodeURIComponent(new URL(htmlFilePath).pathname)
      : htmlFilePath;
    if (pathname && path.isAbsolute(pathname) && /\.x?html?$/i.test(pathname)) {
      return pathname;
    }
  } catch {
    // ignore
  }
  return undefined;
}

export function resolveHtmlFileDir(htmlFilePath?: string): string | undefined {
  const full = resolveLocalHtmlPath(htmlFilePath);
  if (full) return path.dirname(full);
  if (!htmlFilePath) return undefined;
  try {
    const pathname = htmlFilePath.startsWith('file://')
      ? decodeURIComponent(new URL(htmlFilePath).pathname)
      : htmlFilePath;
    const dir = path.dirname(pathname);
    if (dir && path.isAbsolute(dir)) return dir;
  } catch {
    // ignore
  }
  return undefined;
}

export interface HtmlLocationHint {
  absPath: string;
  totalLines: number;
  approxLine?: number;
}

export async function inspectHtmlTargetLocation(
  htmlFilePath?: string,
  selectedText?: string,
  sectionHeading?: string
): Promise<HtmlLocationHint | undefined> {
  const absPath = resolveLocalHtmlPath(htmlFilePath);
  if (!absPath) return undefined;
  try {
    const raw = await fs.readFile(absPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    let approxLine: number | undefined;

    const candidates = [
      selectedText?.trim().slice(0, 64),
      selectedText?.trim().split(/\s+/).slice(0, 4).join(' '),
      sectionHeading?.trim().slice(0, 48)
    ].filter((s): s is string => Boolean(s && s.length >= 3));

    for (const needle of candidates) {
      const idx = raw.indexOf(needle);
      if (idx >= 0) {
        approxLine = raw.slice(0, idx).split(/\r?\n/).length;
        break;
      }
    }

    return {
      absPath,
      totalLines: lines.length,
      approxLine
    };
  } catch {
    return undefined;
  }
}

async function createPreEditHtmlSnapshot(
  absHtmlPath: string
): Promise<{ backupPath: string; hashBefore: string } | undefined> {
  try {
    const content = await fs.readFile(absHtmlPath);
    const hashBefore = crypto.createHash('sha256').update(content).digest('hex');
    const dir = path.dirname(absHtmlPath);
    const backupDir = path.join(dir, '.pin-backup');
    await fs.mkdir(backupDir, { recursive: true });
    const base = path.basename(absHtmlPath);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(backupDir, `${base}.${stamp}.cli-edit.bak`);
    await fs.writeFile(backupPath, content);

    // Keep latest 20 .cli-edit.bak snapshots per folder so disk never bloats
    void fs
      .readdir(backupDir)
      .then(async (names) => {
        const matching = names
          .filter((n) => n.startsWith(base + '.') && n.endsWith('.cli-edit.bak'))
          .sort();
        if (matching.length > 20) {
          for (const old of matching.slice(0, matching.length - 20)) {
            await fs.unlink(path.join(backupDir, old)).catch(() => {});
          }
        }
      })
      .catch(() => {});

    return { backupPath, hashBefore };
  } catch {
    return undefined;
  }
}

export function resolveCwdForTurn(
  workspacePaths: string[],
  htmlFilePath?: string,
  readOnly = true,
  sandboxDir?: string
): string {
  if (workspacePaths.length > 0) return workspacePaths[0];
  // In read-only mode with NO bound repo, run in an empty sandbox directory so CLI agents
  // never waste 15+ tool calls scanning 5,000-line local .html notes folders!
  if (readOnly && sandboxDir) return sandboxDir;
  const htmlDir = resolveHtmlFileDir(htmlFilePath);
  if (htmlDir) return htmlDir;
  return sandboxDir || os.tmpdir();
}

export function composeContextualPrompt(
  req: ChatTurnRequest,
  opts: {
    readOnly: boolean;
    hasRepo: boolean;
    isFollowupTurnInSameProcess: boolean;
    imagePaths?: string[];
    htmlLocation?: HtmlLocationHint;
  }
): string {
  const ctx = req.htmlContext;
  const imagePaths = opts.imagePaths || [];
  const rawTrimmedPrompt = req.prompt.trim();

  // Pass native CLI slash commands (e.g. `/compact`, `/compact <focus>`, `/clear`) verbatim at index 0
  // without wrapping them in HTML context headers, so `agy` and `claude` expand them natively!
  if (/^\/[a-zA-Z][\w-]*(?:\s+[\s\S]*)?$/.test(rawTrimmedPrompt)) {
    return rawTrimmedPrompt;
  }

  const userQuestion =
    rawTrimmedPrompt ||
    (imagePaths.length > 0 ? '请仔细查看我附带的截图并结合上下文进行解析说明。' : '');

  const conciseRule =
    '【输出与路径精简铁律】：① 回答请直奔主题、简洁明了（先给 1 句话定调结论，再用精炼要点或小表格拆解核心机制，拒绝冗长铺垫与空话）；② 引用代码文件时**严禁输出本机绝对路径或 `file:///...` 链接**，Java/Kotlin 类统一简写为 `包名简写.类名:行号`（如 `gateway.config.WebSocketConfig:142`），其他文件统一用简短相对路径（如 `starter/pom.xml:58-76`）。';

  const roGuard = opts.readOnly
    ? opts.hasRepo
      ? `（侧栏只读考证模式：请检索关联仓库真实源码作答，严禁修改任何文件，也无需读取本地 HTML 页面——用户点击「钉入便签」即可嵌入页面。）\n${conciseRule}`
      : `（侧栏只读对话模式 · 未绑定外部代码仓库：请直接基于下方段落/截图与技术原理精炼作答，切勿扫描或修改本地 HTML 文件。）\n${conciseRule}`
    : opts.htmlLocation
      ? [
          '【✏️ 当前已开启「可改 HTML」模式（允许按需原地修改左侧本地 HTML 文件）】：',
          `- 左侧 HTML 文件路径：${opts.htmlLocation.absPath}（共 ${opts.htmlLocation.totalLines} 行${opts.htmlLocation.approxLine ? `，当前选中位置约在第 ${opts.htmlLocation.approxLine} 行` : ''}）`,
          '- **按需动笔原则**：若用户只是口头提问概念/原理（未要求改页面、画图或种便签），请**直接精炼回答问题，无需调用工具读写数千行的 HTML 文件**；仅当用户明确要求「修改/补充 HTML、画图写进页面、直接插入便签」时，才精准读取目标行号附近（切勿从第 1 行盲扫全书）并使用局部编辑工具原地写入（若写 `.pa-sticky-note` 须含 `hidden` 与 `class="pa-note-ref"`，严禁写入本机绝对路径），改完用 2~3 条极简要点汇总即可。',
          conciseRule
        ].join('\n')
      : conciseRule;

  const followupRoHint =
    opts.readOnly && opts.isFollowupTurnInSameProcess
      ? '（提醒：保持简洁直给；源码引用只写 `包名.类名:行号` 或简短相对路径，严禁输出绝对路径或读取/修改本地 HTML 文件。）'
      : !opts.readOnly && opts.isFollowupTurnInSameProcess && opts.htmlLocation
        ? `（提醒：当前处于「可改 HTML」模式，目标文件：${opts.htmlLocation.absPath}${opts.htmlLocation.approxLine ? `，约第 ${opts.htmlLocation.approxLine} 行` : ''}；源码引用严禁写入本机绝对路径，总结回复请保持极简。）`
        : '';

  const imageSection =
    imagePaths.length > 0
      ? [
          '【附带截图文件（已授权挂载在工作区目录内，请直接调用图片读取工具如 read_file / Read 查看图像内容后再作答）】：',
          ...imagePaths.map((p, idx) => `- 截图 ${idx + 1}: ${p}`)
        ].join('\n')
      : '';

  if (!ctx || (!ctx.selectedText && !ctx.surroundingText)) {
    const simpleParts: string[] = [userQuestion];
    if (imageSection) simpleParts.push(imageSection);
    if (!opts.isFollowupTurnInSameProcess && roGuard) {
      simpleParts.push(roGuard);
    } else if (followupRoHint) {
      simpleParts.push(followupRoHint);
    }
    return simpleParts.filter(Boolean).join('\n\n');
  }

  // Place `userQuestion` on Line 1 so terminal CLI session lists (`agy conversations list`, `claude --resume`)
  // display the actual user question as the conversation title instead of `【阅读上下文...】`!
  const parts: string[] = [];
  parts.push(userQuestion);
  parts.push('\n---');
  parts.push(
    opts.isFollowupTurnInSameProcess
      ? '【新选中的 HTML 页面片段】'
      : '【阅读上下文（来自本地 HTML 知识页）】'
  );
  if (!opts.isFollowupTurnInSameProcess && ctx.pageTitle) {
    parts.push(`- 页面标题：${ctx.pageTitle}`);
  }
  if (ctx.sectionHeading) parts.push(`- 所在章节：${ctx.sectionHeading}`);
  if (ctx.selectedText) parts.push(`- 划词片段：\n"""\n${ctx.selectedText}\n"""`);
  if (!opts.isFollowupTurnInSameProcess && ctx.surroundingText && ctx.surroundingText !== ctx.selectedText) {
    parts.push(`- 所在段落上下文：\n"""\n${ctx.surroundingText}\n"""`);
  }
  if (imageSection) parts.push(`\n${imageSection}`);
  if (!opts.isFollowupTurnInSameProcess && roGuard) {
    parts.push(`\n${roGuard}`);
  } else if (followupRoHint) {
    parts.push(`\n${followupRoHint}`);
  }
  return parts.join('\n');
}

export function supportsPersistentStream(agent: AgentProfile): 'agy-stream' | 'claude-stream' | null {
  if (agent.protocol === 'custom-template') return null;
  const id = agent.id.toLowerCase();
  const cmdBase = agent.command.split(/[\\/]/).pop()?.toLowerCase() || id;
  if (cmdBase === 'agy' || id === 'agy') return 'agy-stream';
  if (cmdBase === 'claude' || id === 'claude' || id === 'cc') return 'claude-stream';
  return null;
}

const AGY_READONLY_SESSION_SETTINGS = JSON.stringify({
  permissions: {
    allow: [
      'read_file(*)',
      'command(git status)',
      'command(git log)',
      'command(git diff)',
      'command(git show)',
      'command(rg)',
      'command(grep)'
    ],
    deny: ['write_file(*)']
  }
});

export function buildPersistentCliInvocation(
  agent: AgentProfile,
  kind: 'agy-stream' | 'claude-stream',
  workspacePaths: string[],
  readOnly: boolean,
  cwd: string,
  resumeSessionId?: string,
  lowEffortFastMode = false,
  resolvedModelEffort?: { modelArg?: string; effortArg?: string }
): BuiltCliInvocation {
  const effectiveModel = resolvedModelEffort?.modelArg || agent.model;
  const effectiveEffort = resolvedModelEffort?.effortArg || agent.effort;

  if (kind === 'agy-stream') {
    const args: string[] = [
      '--no-server',
      '--input-format=stream-json',
      '--output-format=stream-json'
    ];
    if (lowEffortFastMode) {
      // Internal JSON distiller disables slash commands & skills for 5x faster pure JSON output
      args.push(
        '--disable-slash-commands',
        '--model=gemini-helium-low',
        `--settings=${AGY_READONLY_SESSION_SETTINGS}`
      );
    } else {
      if (readOnly) {
        args.push(`--settings=${AGY_READONLY_SESSION_SETTINGS}`);
      } else {
        // User explicitly switched Side Panel to writable mode ("✏️ 可改 HTML") -> grant headless tool execution
        args.push('--dangerously-skip-permissions');
      }
      if (effectiveModel) args.push(`--model=${effectiveModel}`);
    }
    for (const dir of workspacePaths) {
      args.push('--add-dir', dir);
    }
    if (resumeSessionId) args.push(`--resume=${resumeSessionId}`);
    return { command: agent.command, args, cwd, persistentKind: kind };
  }

  // claude-stream
  const args: string[] = [
    '-p',
    '--verbose',
    '--include-partial-messages',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json'
  ];
  if (lowEffortFastMode) {
    args.push('--effort', 'low', '--tools', '');
  } else if (effectiveEffort) {
    args.push('--effort', effectiveEffort);
  }
  args.push('--permission-mode', readOnly ? 'plan' : 'bypassPermissions');
  if (!lowEffortFastMode && effectiveModel) args.push('--model', effectiveModel);
  for (const dir of workspacePaths) {
    args.push('--add-dir', dir);
  }
  if (resumeSessionId) args.push('--resume', resumeSessionId);
  return { command: agent.command, args, cwd, persistentKind: kind };
}

export function buildCliInvocation(
  agent: AgentProfile,
  fullPrompt: string,
  workspacePaths: string[],
  readOnly: boolean,
  sessionId?: string,
  fallbackCwd?: string,
  imagePaths: string[] = [],
  resolvedModelEffort?: { modelArg?: string; effortArg?: string }
): BuiltCliInvocation {
  const primaryCwd = workspacePaths[0] || fallbackCwd || process.cwd();
  const id = agent.id.toLowerCase();
  const cmdBase = agent.command.split(/[\\/]/).pop()?.toLowerCase() || id;
  const effectiveModel = resolvedModelEffort?.modelArg || agent.model;
  const effectiveEffort = resolvedModelEffort?.effortArg || agent.effort;

  if (agent.protocol === 'custom-template' && Array.isArray(agent.argsTemplate) && agent.argsTemplate.length > 0) {
    let usedPromptPlaceholder = false;
    const args = agent.argsTemplate
      .map((token) => {
        if (token.includes('{{prompt}}')) usedPromptPlaceholder = true;
        return token
          .replace(/\{\{prompt\}\}/g, fullPrompt)
          .replace(/\{\{workspace\}\}/g, primaryCwd)
          .replace(/\{\{sessionId\}\}/g, sessionId || '')
          .replace(/\{\{model\}\}/g, effectiveModel || '')
          .replace(/\{\{effort\}\}/g, effectiveEffort || '')
          .replace(/\{\{images\}\}/g, imagePaths.join(' '));
      })
      .filter((t) => t.length > 0);
    return {
      command: agent.command,
      args,
      stdinText: usedPromptPlaceholder ? undefined : fullPrompt,
      cwd: primaryCwd
    };
  }

  // 1. Antigravity CLI (`agy`) one-shot mode (slash commands like `/compact` enabled!)
  if (cmdBase === 'agy' || id === 'agy') {
    const args: string[] = ['--no-server', '--output-format=stream-json'];
    if (!readOnly) args.push('--dangerously-skip-permissions');
    if (effectiveModel) args.push(`--model=${effectiveModel}`);
    for (const dir of workspacePaths) {
      args.push('--add-dir', dir);
    }
    if (sessionId) args.push(`--resume=${sessionId}`);
    args.push(`-p=${fullPrompt}`);
    return { command: agent.command, args, cwd: primaryCwd };
  }

  // 2. Claude Code (`claude` / `cc`) one-shot mode
  if (cmdBase === 'claude' || id === 'claude' || id === 'cc') {
    const args: string[] = [
      '-p',
      '--verbose',
      '--include-partial-messages',
      '--output-format',
      'stream-json'
    ];
    args.push('--permission-mode', readOnly ? 'plan' : 'bypassPermissions');
    if (effectiveModel) args.push('--model', effectiveModel);
    if (effectiveEffort) args.push('--effort', effectiveEffort);
    for (const dir of workspacePaths) {
      args.push('--add-dir', dir);
    }
    if (sessionId) args.push('--resume', sessionId);
    return { command: agent.command, args, stdinText: fullPrompt, cwd: primaryCwd };
  }

  // 3. OpenCode (`opencode`)
  if (cmdBase === 'opencode' || id === 'opencode') {
    const args: string[] = ['run', '--format', 'json'];
    if (effectiveModel) args.push('--model', effectiveModel);
    if (effectiveEffort) args.push('--variant', effectiveEffort);
    if (sessionId) args.push('--session', sessionId);
    for (const img of imagePaths) {
      args.push('-f', img);
    }
    args.push(fullPrompt);
    return { command: agent.command, args, cwd: primaryCwd };
  }

  // 4. Gemini CLI (`gemini`)
  if (cmdBase === 'gemini' || id === 'gemini') {
    const args: string[] = ['-o', 'stream-json', '--approval-mode', readOnly ? 'plan' : 'yolo'];
    if (effectiveModel) args.push('-m', effectiveModel);
    for (const dir of workspacePaths) {
      args.push('--include-directories', dir);
    }
    if (sessionId) args.push('-r', sessionId);
    args.push('-p', fullPrompt);
    return { command: agent.command, args, cwd: primaryCwd };
  }

  // 5. OpenAI Codex (`codex`)
  if (cmdBase === 'codex' || id === 'codex') {
    const imgArgs = imagePaths.flatMap((img) => ['-i', img]);
    const effortArgs = effectiveEffort
      ? ['-c', `model_reasoning_effort="${effectiveEffort}"`]
      : [];
    const args: string[] = sessionId
      ? ['exec', 'resume', sessionId, '--json', ...effortArgs, ...imgArgs, '-']
      : [
          'exec',
          '--json',
          ...(readOnly ? ['--sandbox', 'read-only'] : ['--full-auto']),
          ...effortArgs,
          ...imgArgs,
          '-'
        ];
    if (effectiveModel) args.push('-m', effectiveModel);
    return { command: agent.command, args, stdinText: fullPrompt, cwd: primaryCwd };
  }

  return {
    command: agent.command,
    args: agent.argsTemplate || [],
    stdinText: fullPrompt,
    cwd: primaryCwd
  };
}

export interface StreamParserState {
  emittedIncrementalDelta: boolean;
  fullText: string;
  sessionId?: string;
  agentId?: string;
  modelId?: string;
  isSlashCompact?: boolean;
  latestUsage?: ContextUsageSnapshot;
  compactedCheckpoint?: {
    preTokens?: number;
    postTokens: number;
    durationSec?: number;
  };
  turnDone?: boolean;
  turnStartStepIndex?: number;
  emittedThoughtStepIndices?: Set<number>;
  emittedNarrationStepIndices?: Set<number>;
}

function formatTokenCountK(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function buildContextUsageSnapshot(opts: {
  agentId?: string;
  modelId?: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens?: number;
  explicitWindowLimit?: number;
  compacted?: boolean;
  preCompactTokens?: number;
}): ContextUsageSnapshot {
  const contextTokens = Math.max(0, opts.inputTokens + opts.cacheReadTokens + opts.outputTokens);
  const limit = opts.explicitWindowLimit || inferContextWindowLimit(opts.agentId, opts.modelId);
  const usagePercent = Math.min(
    100,
    Math.max(0, Number(((contextTokens / Math.max(1, limit)) * 100).toFixed(1)))
  );
  return {
    contextTokens,
    inputTokens: opts.inputTokens,
    cacheReadTokens: opts.cacheReadTokens,
    outputTokens: opts.outputTokens,
    thinkingTokens: opts.thinkingTokens,
    contextWindowLimit: limit,
    usagePercent,
    modelId: opts.modelId,
    compacted: opts.compacted,
    preCompactTokens: opts.preCompactTokens
  };
}

export async function emitNewAgyTranscriptUpdates(
  sessionId: string | undefined,
  state: StreamParserState,
  onEvent: (ev: ChatStreamEvent) => void,
  beforeToolStepIndex?: number,
  overrideTranscriptPath?: string
): Promise<void> {
  if (!sessionId && !overrideTranscriptPath) return;
  try {
    const transcriptPath =
      overrideTranscriptPath ||
      path.join(
        os.homedir(),
        '.gemini',
        'antigravity-cli',
        'brain',
        sessionId!,
        '.system_generated',
        'logs',
        'transcript.jsonl'
      );
    const raw = await fs.readFile(transcriptPath, 'utf8');
    if (!state.emittedThoughtStepIndices) {
      state.emittedThoughtStepIndices = new Set<number>();
    }
    if (!state.emittedNarrationStepIndices) {
      state.emittedNarrationStepIndices = new Set<number>();
    }
    const minStep = typeof state.turnStartStepIndex === 'number' ? state.turnStartStepIndex : -1;

    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      const entry = JSON.parse(t);
      const stepIdx = typeof entry.step_index === 'number' ? entry.step_index : -1;
      if (stepIdx <= minStep) continue;
      if (typeof beforeToolStepIndex === 'number' && stepIdx > beforeToolStepIndex) continue;

      // CRITICAL: In `agy` transcript.jsonl, tool execution outputs (`read_file`, `run_command`, `edit_file`)
      // have `source: "MODEL", type: "GENERIC"`. We MUST ONLY inspect `entry.type === "PLANNER_RESPONSE"`
      // so raw file contents / command outputs are NEVER dumped into the chat stream!
      if (entry.type !== 'PLANNER_RESPONSE') continue;

      if (
        typeof entry.thinking === 'string' &&
        entry.thinking.trim() &&
        !state.emittedThoughtStepIndices.has(stepIdx)
      ) {
        state.emittedThoughtStepIndices.add(stepIdx);
        onEvent({
          type: 'thought',
          delta: entry.thinking.trim(),
          stepIndex: stepIdx
        });
      }

      // Only emit intermediate assistant narration from steps that ALSO invoked tools (`tool_calls.length > 0`),
      // because non-tool final response steps already stream `text_delta` incrementally over stdout!
      if (
        typeof beforeToolStepIndex === 'number' &&
        stepIdx < beforeToolStepIndex &&
        Array.isArray(entry.tool_calls) &&
        entry.tool_calls.length > 0 &&
        typeof entry.content === 'string' &&
        entry.content.trim() &&
        !state.emittedNarrationStepIndices.has(stepIdx)
      ) {
        state.emittedNarrationStepIndices.add(stepIdx);
        const chunk = (state.fullText ? '\n\n' : '') + entry.content.trim() + '\n\n';
        state.fullText += chunk;
        onEvent({ type: 'delta', text: chunk });
      }
    }
  } catch {
    // ignore if transcript not flushed yet
  }
}

function summarizeToolParameters(params?: Record<string, any>): string | undefined {
  if (!params || typeof params !== 'object') return undefined;
  const p =
    params.Path ||
    params.file_path ||
    params.path ||
    params.DirectoryPath ||
    params.SearchPath;
  if (typeof p === 'string') {
    const shortPath = p.split(/[\\/]/).slice(-2).join('/');
    if (params.StartLine && params.EndLine) {
      return `${shortPath}:${params.StartLine}-${params.EndLine}`;
    }
    if (params.Query || params.Pattern) {
      return `${shortPath} · "${String(params.Query || params.Pattern).slice(0, 36)}"`;
    }
    return shortPath;
  }
  const q = params.Query || params.query || params.Pattern || params.pattern;
  if (typeof q === 'string') return `"${q.slice(0, 48)}"`;
  const cmd = params.CommandLine || params.command;
  if (typeof cmd === 'string') return cmd.slice(0, 56);
  const firstVal = Object.values(params).find((v) => typeof v === 'string');
  return typeof firstVal === 'string' ? firstVal.slice(0, 48) : undefined;
}

/**
 * Normalizes NDJSON lines from agy, Claude Code, OpenCode, Gemini CLI, Codex, or plain-text CLIs
 * into unified `ChatStreamEvent` events while marking `state.turnDone = true` when a turn finishes.
 */
export function parseCliOutputLine(line: string, state: StreamParserState): ChatStreamEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  if (!trimmed.startsWith('{')) {
    state.fullText += (state.fullText ? '\n' : '') + line;
    return [{ type: 'delta', text: (state.emittedIncrementalDelta ? '\n' : '') + line }];
  }

  let obj: Record<string, any>;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    state.fullText += (state.fullText ? '\n' : '') + line;
    return [{ type: 'delta', text: line + '\n' }];
  }

  const events: ChatStreamEvent[] = [];

  // Capture session/conversation ID across CLIs
  const sid =
    obj.session_id ||
    obj.sessionId ||
    obj.conversation_id ||
    obj.conversationId ||
    obj.thread_id ||
    obj.session?.id ||
    obj.step_update?.conversation_id ||
    obj.result?.conversation_id;
  if (typeof sid === 'string' && sid && sid !== state.sessionId) {
    state.sessionId = sid;
    events.push({ type: 'session', sessionId: sid });
  }

  // 0. Antigravity CLI (`agy --output-format=stream-json`) native events (`init` | `step_update` | `result`)
  if (typeof obj.event === 'string') {
    if (obj.event === 'init') {
      if (typeof obj.init?.model === 'string' && obj.init.model) {
        state.modelId = obj.init.model;
      }
      events.push({ type: 'status', label: 'CLI 会话已就绪，开始处理提问...' });
      return events;
    }

    if (obj.event === 'step_update' && obj.step_update) {
      const su = obj.step_update;
      const stepType = String(su.step_type || su.stepType || '');

      if (stepType === 'user_input' && su.state === 'DONE') {
        if (typeof su.step_index === 'number') {
          state.turnStartStepIndex = su.step_index;
        }
        events.push({
          type: 'status',
          label: state.isSlashCompact
            ? '正在压缩历史上下文并生成摘要检查点 (/compact)...'
            : '已接收上下文，模型正在思考...'
        });
      }

      // Native `/compact` checkpoint step (`step_type === "checkpoint"`)
      if (stepType === 'checkpoint') {
        if (su.state === 'ACTIVE') {
          events.push({
            type: 'status',
            label: '正在浓缩历史长对话并生成压缩检查点 (/compact)...'
          });
        } else if (su.state === 'DONE') {
          const rawIn = Number(su.usage?.input_tokens || 0);
          const rawCache = Number(su.usage?.cache_read_tokens || 0);
          const summaryOut = Number(su.usage?.output_tokens || 400);
          const preTokens =
            rawIn + rawCache > 0
              ? rawIn + rawCache
              : state.latestUsage?.contextTokens || undefined;
          // Post-compaction active window is base system instructions (~12.5K) + newly minted summary
          const estimatedPost = Math.max(
            1_500,
            Math.min(preTokens || 15_000, 12_500 + summaryOut * 2)
          );
          const snap = buildContextUsageSnapshot({
            agentId: state.agentId || 'agy',
            modelId: state.modelId,
            inputTokens: estimatedPost,
            cacheReadTokens: 0,
            outputTokens: summaryOut,
            thinkingTokens: Number(su.usage?.thinking_tokens || 0) || undefined,
            compacted: true,
            preCompactTokens: preTokens
          });
          state.latestUsage = snap;
          state.compactedCheckpoint = {
            preTokens,
            postTokens: snap.contextTokens,
            durationSec: typeof su.duration_seconds === 'number' ? su.duration_seconds : undefined
          };
          events.push({ type: 'usage', usage: snap });
        }
        return events;
      }

      const thinkDelta = su.thinking_delta ?? su.thinkingDelta ?? su.thinking;
      if (typeof thinkDelta === 'string' && thinkDelta) {
        events.push({
          type: 'thought',
          delta: thinkDelta,
          stepIndex: typeof su.step_index === 'number' ? su.step_index : undefined
        });
      }

      const textDelta = su.text_delta ?? su.textDelta;
      if (typeof textDelta === 'string' && textDelta) {
        state.emittedIncrementalDelta = true;
        state.fullText += textDelta;
        events.push({ type: 'delta', text: textDelta });
      }

      if (stepType === 'agent_response' && su.state === 'DONE') {
        if (su.usage?.thinking_tokens) {
          events.push({
            type: 'status',
            label: `推理步完成 (${Number(su.duration_seconds || 0).toFixed(1)}s · 思考 ${su.usage.thinking_tokens} tokens)`
          });
        }
        if (su.usage && typeof su.usage === 'object') {
          const snap = buildContextUsageSnapshot({
            agentId: state.agentId || 'agy',
            modelId: state.modelId,
            inputTokens: Number(su.usage.input_tokens || 0),
            cacheReadTokens: Number(su.usage.cache_read_tokens || 0),
            outputTokens: Number(su.usage.output_tokens || 0),
            thinkingTokens: Number(su.usage.thinking_tokens || 0) || undefined
          });
          if (snap.contextTokens > 0) {
            state.latestUsage = snap;
            events.push({ type: 'usage', usage: snap });
          }
        }
      }

      // Explicit error step handling (`step_type === "error_message"` must NOT be misclassified as a tool call!)
      const rawStepErr =
        su.error_message ??
        su.errorMessage ??
        (stepType === 'error_message' ? su.message ?? su.text ?? su.content : undefined);
      if (stepType === 'error_message') {
        if (typeof rawStepErr === 'string' && rawStepErr.trim()) {
          events.push({ type: 'error', message: rawStepErr.trim() });
        }
        return events;
      }

      // Rich tool call parsing (`tool_name` + `tool_info.parameters` + `tool_info.output`)
      const isActualToolStep =
        stepType === 'tool' || Boolean(su.tool_name || su.tool_info?.name);
      if (isActualToolStep) {
        const realToolName = String(su.tool_name || su.tool_info?.name || 'tool');
        const toolStepIdx = typeof su.step_index === 'number' ? su.step_index : undefined;
        const paramSummary =
          summarizeToolParameters(su.tool_info?.parameters) ||
          (typeof su.target === 'string' ? su.target : undefined);

        if (su.state === 'ACTIVE') {
          events.push({
            type: 'tool',
            name: realToolName,
            state: 'start',
            stepIndex: toolStepIdx,
            summary: paramSummary
          });
        } else if (su.state === 'DONE') {
          events.push({
            type: 'tool',
            name: realToolName,
            state: 'done',
            stepIndex: toolStepIdx,
            summary: paramSummary,
            output: typeof su.tool_info?.output === 'string' ? su.tool_info.output : undefined,
            durationSec: typeof su.duration_seconds === 'number' ? su.duration_seconds : undefined
          });
        } else if (su.state === 'ERROR') {
          const toolErr =
            su.tool_info?.error?.message ||
            su.error_message ||
            '工具调用被拒绝或执行失败';
          const firstLine = String(toolErr).split(/\r?\n/)[0].slice(0, 120);
          events.push({
            type: 'tool',
            name: realToolName,
            state: 'done',
            stepIndex: toolStepIdx,
            summary: paramSummary,
            output: `⚠️ ${firstLine}`,
            durationSec: typeof su.duration_seconds === 'number' ? su.duration_seconds : undefined
          });
        }
      }

      if (typeof rawStepErr === 'string' && rawStepErr && su.state !== 'ERROR') {
        events.push({ type: 'error', message: rawStepErr });
      }
      return events;
    }

    if (obj.event === 'result' && obj.result && typeof obj.result === 'object') {
      state.turnDone = true;
      const r = obj.result;
      if ((r.status === 'ERROR' || r.finished_reason === 'error') && r.error) {
        events.push({ type: 'error', message: String(r.error) });
        return events;
      }
      if (typeof r.response === 'string' && r.response && !state.emittedIncrementalDelta) {
        const trimmedResp = r.response.trim();
        if (trimmedResp && !state.fullText.trim().endsWith(trimmedResp)) {
          const prefix = state.fullText && !state.fullText.endsWith('\n\n') ? '\n\n' : '';
          state.fullText += prefix + r.response;
          events.push({ type: 'delta', text: prefix + r.response });
        }
      }
      if ((state.compactedCheckpoint || state.isSlashCompact) && !state.fullText.trim()) {
        const cp = state.compactedCheckpoint;
        const ratioDesc =
          cp?.preTokens && cp.preTokens > 0
            ? `（活跃上下文已从 **${formatTokenCountK(cp.preTokens)}** 压缩释放至约 **${formatTokenCountK(cp.postTokens)} tokens**）`
            : '';
        const durDesc = cp?.durationSec ? ` · 耗时 ${cp.durationSec.toFixed(1)}s` : '';
        const msg = `⚡ **已完成上下文压缩（\`/compact\`）**${ratioDesc}${durDesc}：历史长对话已浓缩为结构化摘要检查点，关键上下文完整保留，后续追问响应速度已恢复最佳状态。`;
        state.fullText = msg;
        events.push({ type: 'delta', text: msg });
      }
      if (Array.isArray(r.denied_actions) && r.denied_actions.length > 0 && !state.fullText) {
        const names = r.denied_actions
          .map((d: any) => d?.display_name || d?.action || 'tool')
          .join(', ');
        events.push({
          type: 'error',
          message: `当前处于「🔒 只读问答」保护模式，CLI 请求的写文件/命令操作 (${names}) 被自动拦截。如需让 CLI 直接原地修改左侧 HTML 页面，请点击左下角切换为「✏️ 可改 HTML」后重试。`
        });
      }
      return events;
    }
  }

  // 1. Anthropic / Claude Code `stream_event` incremental deltas
  if (obj.type === 'stream_event' && obj.event) {
    const ev = obj.event;
    if (ev.type === 'content_block_delta' && ev.delta) {
      if (ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string') {
        state.emittedIncrementalDelta = true;
        state.fullText += ev.delta.text;
        events.push({ type: 'delta', text: ev.delta.text });
        return events;
      }
      if (ev.delta.type === 'thinking_delta' && typeof ev.delta.thinking === 'string') {
        events.push({ type: 'thought', delta: ev.delta.thinking });
        return events;
      }
    }
    if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
      events.push({
        type: 'tool',
        name: ev.content_block.name || 'tool',
        state: 'start'
      });
      return events;
    }
  }

  // 2. Direct `content_block_delta` / Gemini `message` chunks
  if (obj.type === 'content_block_delta' && obj.delta?.text) {
    state.emittedIncrementalDelta = true;
    state.fullText += obj.delta.text;
    events.push({ type: 'delta', text: obj.delta.text });
    return events;
  }

  if (obj.type === 'message' && obj.role === 'assistant' && typeof obj.content === 'string') {
    if (obj.delta === true || !state.emittedIncrementalDelta) {
      state.emittedIncrementalDelta = true;
      state.fullText += obj.content;
      events.push({ type: 'delta', text: obj.content });
    }
    return events;
  }

  // 3. OpenCode JSON events
  if (obj.type === 'text' && typeof obj.part?.text === 'string') {
    state.emittedIncrementalDelta = true;
    state.fullText += obj.part.text;
    events.push({ type: 'delta', text: obj.part.text });
    return events;
  }
  if ((obj.type === 'tool_use' || obj.type === 'tool_call') && (obj.name || obj.part?.tool)) {
    events.push({
      type: 'tool',
      name: obj.name || obj.part?.tool || 'tool',
      state: 'start',
      summary: summarizeToolParameters(obj.input || obj.part?.state?.input)
    });
    return events;
  }

  // 4. Codex JSON events
  if (obj.type === 'item.completed' && obj.item) {
    if (obj.item.type === 'agent_message' && typeof obj.item.text === 'string') {
      state.emittedIncrementalDelta = true;
      state.fullText += obj.item.text;
      events.push({ type: 'delta', text: obj.item.text });
      return events;
    }
    if (obj.item.type === 'command_execution' && obj.item.command) {
      events.push({
        type: 'tool',
        name: 'command',
        state: 'done',
        summary: obj.item.command
      });
      return events;
    }
  }

  // 5. Complete assistant message block & `/compact` boundary (Claude Code)
  if (obj.type === 'system' && obj.subtype === 'compact_boundary') {
    const preTokens = Number(obj.compact_metadata?.pre_tokens || state.latestUsage?.contextTokens || 0) || undefined;
    const postTokens = Math.min(preTokens || 12_000, 12_000);
    const snap = buildContextUsageSnapshot({
      agentId: state.agentId || 'claude',
      modelId: state.modelId,
      inputTokens: postTokens,
      cacheReadTokens: 0,
      outputTokens: 0,
      compacted: true,
      preCompactTokens: preTokens
    });
    state.latestUsage = snap;
    state.compactedCheckpoint = { preTokens, postTokens };
    events.push({ type: 'usage', usage: snap });
    return events;
  }

  if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
    if (typeof obj.message?.model === 'string' && obj.message.model) {
      state.modelId = obj.message.model;
    }
    if (obj.message?.usage && typeof obj.message.usage === 'object') {
      const u = obj.message.usage;
      const inTok = Number(u.input_tokens || 0) + Number(u.cache_creation_input_tokens || 0);
      const cacheTok = Number(u.cache_read_input_tokens || 0);
      const outTok = Number(u.output_tokens || 0);
      if (inTok + cacheTok + outTok > 0) {
        const snap = buildContextUsageSnapshot({
          agentId: state.agentId || 'claude',
          modelId: state.modelId,
          inputTokens: inTok,
          cacheReadTokens: cacheTok,
          outputTokens: outTok
        });
        state.latestUsage = snap;
        events.push({ type: 'usage', usage: snap });
      }
    }
    for (const block of obj.message.content) {
      if (block.type === 'tool_use') {
        events.push({
          type: 'tool',
          name: block.name || 'tool',
          state: 'start',
          summary: summarizeToolParameters(block.input)
        });
      } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
        events.push({ type: 'thought', delta: block.thinking });
      } else if (block.type === 'text' && typeof block.text === 'string' && !state.emittedIncrementalDelta) {
        state.fullText += block.text;
        events.push({ type: 'delta', text: block.text });
      }
    }
    return events;
  }

  // 6. Final `result` event (Claude Code / Gemini)
  if (obj.type === 'result') {
    state.turnDone = true;
    if (obj.is_error && typeof obj.result === 'string') {
      events.push({ type: 'error', message: obj.result });
      return events;
    }
    const resultText = typeof obj.result === 'string' ? obj.result : obj.response;
    if (typeof resultText === 'string' && resultText.trim() && !state.fullText) {
      state.fullText = resultText;
      events.push({ type: 'delta', text: resultText });
    } else if ((state.compactedCheckpoint || state.isSlashCompact) && !state.fullText.trim()) {
      const cp = state.compactedCheckpoint;
      const ratioDesc =
        cp?.preTokens && cp.preTokens > 0
          ? `（活跃上下文已从 **${formatTokenCountK(cp.preTokens)}** 压缩至约 **${formatTokenCountK(cp.postTokens)} tokens**）`
          : '';
      const msg = `⚡ **已完成上下文压缩（\`/compact\`）**${ratioDesc}：历史对话已浓缩为摘要检查点，后续追问可轻装继续。`;
      state.fullText = msg;
      events.push({ type: 'delta', text: msg });
    }
  }

  return events;
}

// ============================================================================
// Persistent Live CLI Session Pool (Keeps ONE CLI process alive per chat dialog!)
// ============================================================================

interface ActiveTurnHandler {
  state: StreamParserState;
  onEvent: (ev: ChatStreamEvent) => void;
  resolve: (res: { fullText: string; sessionId?: string }) => void;
  reject: (err: Error) => void;
}

interface PersistentCliSession {
  dialogId: string;
  fingerprint: string;
  kind: 'agy-stream' | 'claude-stream';
  agentId: string;
  child: ChildProcessWithoutNullStreams;
  proxyExec: ResolvedProxyExecution;
  commandPreview: string;
  sessionId?: string;
  latestUsage?: ContextUsageSnapshot;
  turnCount: number;
  lastSelectedQuote?: string;
  sawShellSentinel: boolean;
  pendingStdinLines: { line: string; cb: (err?: Error | null) => void }[];
  activeTurn: ActiveTurnHandler | null;
  idleTimer: NodeJS.Timeout;
  dead: boolean;
}

const SESSION_IDLE_TTL_MS = 30 * 60 * 1000; // 30 minutes idle keep-alive
const persistentSessions = new Map<string, PersistentCliSession>();
// Remembers `(dialogId -> { agentId, sessionId })` across process restarts / idle timeouts so the same dialog window ALWAYS stays in the same CLI conversation!
const dialogSessionBindings = new Map<string, { agentId: string; sessionId: string }>();

export function closePersistentDialogSession(
  dialogId: string,
  forgetSessionBinding = false
): boolean {
  if (forgetSessionBinding) {
    dialogSessionBindings.delete(dialogId);
  }
  const sess = persistentSessions.get(dialogId);
  if (!sess) return false;
  if (!forgetSessionBinding && sess.sessionId) {
    dialogSessionBindings.set(dialogId, {
      agentId: sess.agentId,
      sessionId: sess.sessionId
    });
  }
  persistentSessions.delete(dialogId);
  clearTimeout(sess.idleTimer);
  sess.dead = true;
  try {
    sess.child.stdin.end();
  } catch {
    // ignore
  }
  try {
    sess.child.kill('SIGTERM');
  } catch {
    // ignore
  }
  return true;
}

export function closeAllPersistentSessions(): void {
  for (const id of Array.from(persistentSessions.keys())) {
    closePersistentDialogSession(id);
  }
}

export function getActivePersistentSessionsInfo(): {
  dialogId: string;
  agentId: string;
  pid?: number;
  sessionId?: string;
  latestUsage?: ContextUsageSnapshot;
  turnCount: number;
}[] {
  return Array.from(persistentSessions.values()).map((s) => ({
    dialogId: s.dialogId,
    agentId: s.agentId,
    pid: s.child.pid,
    sessionId: s.sessionId,
    turnCount: s.turnCount
  }));
}

function touchIdleTimer(sess: PersistentCliSession): void {
  clearTimeout(sess.idleTimer);
  sess.idleTimer = setTimeout(() => {
    closePersistentDialogSession(sess.dialogId);
  }, SESSION_IDLE_TTL_MS);
  sess.idleTimer.unref?.();
}

function spawnPersistentSession(
  dialogId: string,
  fingerprint: string,
  agent: AgentProfile,
  kind: 'agy-stream' | 'claude-stream',
  invocation: BuiltCliInvocation,
  proxyExec: ResolvedProxyExecution,
  initialSessionId?: string
): PersistentCliSession {
  const spawnSpec = proxyExec.shellInitCommand
    ? buildShellWrappedSpawn(invocation.command, invocation.args, proxyExec.shellInitCommand)
    : { file: invocation.command, args: invocation.args };

  const child = spawn(spawnSpec.file, spawnSpec.args, {
    cwd: invocation.cwd || os.tmpdir(),
    env: proxyExec.env,
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const previewArgs = invocation.args
    .slice(0, 6)
    .map((a) => (a.length > 48 ? `${a.slice(0, 45)}...` : a))
    .join(' ');

  const sess: PersistentCliSession = {
    dialogId,
    fingerprint,
    kind,
    agentId: agent.id,
    child,
    proxyExec,
    commandPreview: `${invocation.command} ${previewArgs}`,
    sessionId: initialSessionId,
    turnCount: 0,
    sawShellSentinel: !proxyExec.shellInitCommand,
    pendingStdinLines: [],
    activeTurn: null,
    idleTimer: setTimeout(() => {}, SESSION_IDLE_TTL_MS),
    dead: false
  };
  touchIdleTimer(sess);

  const rl = readline.createInterface({ input: child.stdout });
  // Strict FIFO queue guarantees async transcript flushes never reorder TOOL CALL vs TOOL DONE!
  let stdoutChain = Promise.resolve();

  rl.on('line', (line) => {
    stdoutChain = stdoutChain
      .then(async () => {
        if (!sess.sawShellSentinel) {
          if (line.includes(SHELL_STDOUT_SENTINEL)) {
            sess.sawShellSentinel = true;
            while (sess.pendingStdinLines.length > 0) {
              const item = sess.pendingStdinLines.shift()!;
              sess.child.stdin.write(item.line, item.cb);
            }
          }
          return;
        }

        const active = sess.activeTurn;
        if (!active) return;

        if (line.trim()) {
          active.onEvent({ type: 'raw', stream: 'stdout', line });
        }

        const parsed = parseCliOutputLine(line, active.state);
        if (active.state.sessionId) {
          sess.sessionId = active.state.sessionId;
          if (!dialogId.startsWith('__distiller__')) {
            dialogSessionBindings.set(dialogId, {
              agentId: agent.id,
              sessionId: active.state.sessionId
            });
          }
        }

        if (sess.kind === 'agy-stream' && sess.sessionId) {
          let currentStepIdx: number | undefined;
          try {
            const rawObj = JSON.parse(line);
            if (typeof rawObj?.step_update?.step_index === 'number') {
              currentStepIdx = rawObj.step_update.step_index;
            }
          } catch {
            // ignore
          }
          if (typeof currentStepIdx === 'number' || active.state.turnDone) {
            await emitNewAgyTranscriptUpdates(
              sess.sessionId,
              active.state,
              active.onEvent,
              currentStepIdx
            );
          }
        }

        for (const ev of parsed) {
          if (ev.type === 'usage') {
            sess.latestUsage = ev.usage;
          }
          active.onEvent(ev);
        }

        if (active.state.turnDone && sess.activeTurn === active) {
          sess.activeTurn = null;
          touchIdleTimer(sess);
          active.onEvent({
            type: 'done',
            fullText: active.state.fullText,
            sessionId: sess.sessionId
          });
          active.resolve({
            fullText: active.state.fullText,
            sessionId: sess.sessionId
          });
        }
      })
      .catch(() => {});
  });

  const rlErr = readline.createInterface({ input: child.stderr });
  rlErr.on('line', (errLine) => {
    const trimmed = errLine.trim();
    if (!trimmed) return;
    // Filter harmless non-PTY interactive zsh startup warnings (e.g. `can't change option: zle`)
    if (!sess.sawShellSentinel && /can't change option:\s*zle/i.test(trimmed)) {
      return;
    }
    const active = sess.activeTurn;
    if (active) {
      active.onEvent({ type: 'raw', stream: 'stderr', line: trimmed });
      if (/^(error:|Error:|AGY_ERROR:)/i.test(trimmed)) {
        active.onEvent({ type: 'error', message: trimmed });
      }
    }
  });

  child.on('error', (err) => {
    sess.dead = true;
    persistentSessions.delete(dialogId);
    clearTimeout(sess.idleTimer);
    const active = sess.activeTurn;
    if (active) {
      sess.activeTurn = null;
      active.onEvent({ type: 'error', message: `启动 CLI 失败 (${agent.command}): ${err.message}` });
      active.reject(err);
    }
  });

  child.on('close', (code) => {
    void stdoutChain.finally(() => {
      sess.dead = true;
      persistentSessions.delete(dialogId);
      clearTimeout(sess.idleTimer);
      const active = sess.activeTurn;
      if (active) {
        sess.activeTurn = null;
        if (code !== 0 && !active.state.fullText) {
          const msg = `CLI 进程退出 (code=${code})`;
          active.onEvent({ type: 'error', message: msg });
          active.reject(new Error(msg));
        } else {
          active.onEvent({
            type: 'done',
            fullText: active.state.fullText,
            sessionId: sess.sessionId
          });
          active.resolve({ fullText: active.state.fullText, sessionId: sess.sessionId });
        }
      }
    });
  });

  persistentSessions.set(dialogId, sess);
  return sess;
}

async function runPersistentTurn(
  config: PinAgentConfig,
  agent: AgentProfile,
  kind: 'agy-stream' | 'claude-stream',
  req: ChatTurnRequest,
  workspacePaths: string[],
  allowedDirs: string[],
  imagePaths: string[],
  readOnly: boolean,
  sandboxDir: string,
  resolvedModelEffort: { modelArg?: string; effortArg?: string },
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal
): Promise<{ fullText: string; sessionId?: string }> {
  const dialogId = req.dialogId!;
  const proxyExec = await resolveProxyForAgent(config, agent, req.proxyOverride);
  const cwd = resolveCwdForTurn(workspacePaths, req.htmlContext?.filePath, readOnly, sandboxDir);
  const fingerprint = [
    agent.id,
    proxyExec.effectiveMode,
    String(proxyExec.proxyActive),
    allowedDirs.join(','),
    cwd,
    String(readOnly),
    resolvedModelEffort.modelArg || '',
    resolvedModelEffort.effortArg || ''
  ].join('::');

  let sess = persistentSessions.get(dialogId);
  let reusedProcess = false;

  // Guarantee same-window conversation continuity as long as CLI (`agent.id`) hasn't changed,
  // even if the subprocess exited, idle-timed-out, or changed model/effort/readOnly/workdir!
  const boundForDialog = dialogSessionBindings.get(dialogId);
  const boundSid =
    boundForDialog && boundForDialog.agentId === agent.id
      ? boundForDialog.sessionId
      : undefined;
  const sessSid = sess && sess.agentId === agent.id ? sess.sessionId : undefined;

  let effectiveResumeSessionId = req.sessionId || sessSid || boundSid;
  const sessionSwitchedExplicitly = Boolean(
    sess && req.sessionId && sess.sessionId && req.sessionId !== sess.sessionId
  );
  if (sessionSwitchedExplicitly) {
    effectiveResumeSessionId = req.sessionId;
  }
  if (effectiveResumeSessionId && !dialogId.startsWith('__distiller__')) {
    dialogSessionBindings.set(dialogId, {
      agentId: agent.id,
      sessionId: effectiveResumeSessionId
    });
  }

  if (
    sess &&
    (sess.dead ||
      sess.agentId !== agent.id ||
      sess.fingerprint !== fingerprint ||
      sess.activeTurn !== null ||
      sessionSwitchedExplicitly)
  ) {
    closePersistentDialogSession(dialogId, false);
    sess = undefined;
  }

  if (sess) {
    reusedProcess = true;
  } else {
    const inv = buildPersistentCliInvocation(
      agent,
      kind,
      allowedDirs,
      readOnly,
      cwd,
      effectiveResumeSessionId,
      false,
      resolvedModelEffort
    );
    sess = spawnPersistentSession(
      dialogId,
      fingerprint,
      agent,
      kind,
      inv,
      proxyExec,
      effectiveResumeSessionId
    );
  }

  if (imagePaths.length > 0) {
    onEvent({
      type: 'status',
      label: `已挂载 ${imagePaths.length} 张截图 (${imagePaths.map((p) => path.basename(p)).join(', ')})`
    });
  }

  const htmlLocation = !readOnly
    ? await inspectHtmlTargetLocation(
        req.htmlContext?.filePath,
        req.htmlContext?.selectedText,
        req.htmlContext?.sectionHeading
      )
    : undefined;

  // Only include selected quote header if it's Turn 1 OR the user selected a DIFFERENT quote on the page!
  const currentQuote = req.htmlContext?.selectedText || '';
  const quoteChanged = Boolean(currentQuote && currentQuote !== sess.lastSelectedQuote);
  if (currentQuote) sess.lastSelectedQuote = currentQuote;

  const promptForThisTurn = composeContextualPrompt(
    {
      ...req,
      htmlContext: !reusedProcess || quoteChanged ? req.htmlContext : undefined
    },
    {
      readOnly,
      hasRepo: workspacePaths.length > 0,
      isFollowupTurnInSameProcess: reusedProcess || Boolean(effectiveResumeSessionId),
      imagePaths,
      htmlLocation
    }
  );

  sess.turnCount += 1;
  touchIdleTimer(sess);

  onEvent({
    type: 'meta',
    agentId: agent.id,
    pid: sess.child.pid,
    reusedProcess,
    proxyActive: sess.proxyExec.proxyActive,
    proxyDetail: sess.proxyExec.proxyDetail,
    commandPreview: reusedProcess
      ? `[复用常驻进程 PID ${sess.child.pid} · 第 ${sess.turnCount} 轮] ${sess.commandPreview}`
      : effectiveResumeSessionId
        ? `[续接同会话 #${effectiveResumeSessionId.slice(0, 8)} · PID ${sess.child.pid}] ${sess.commandPreview}`
        : `[新建常驻进程 PID ${sess.child.pid}] ${sess.commandPreview}`,
    resolvedModel: resolvedModelEffort.modelArg,
    resolvedEffort: resolvedModelEffort.effortArg
  });

  if (sess.sessionId) {
    onEvent({ type: 'session', sessionId: sess.sessionId });
  }

  return new Promise((resolve, reject) => {
    const activeSess = sess!;
    const state: StreamParserState = {
      emittedIncrementalDelta: false,
      fullText: '',
      sessionId: activeSess.sessionId,
      agentId: agent.id,
      modelId: resolvedModelEffort.modelArg || agent.model,
      isSlashCompact: /^\/compact\b/i.test(req.prompt.trim()),
      latestUsage: activeSess.latestUsage,
      turnDone: false
    };

    const onAbort = () => {
      // Aborting mid-turn terminates the subprocess so partial state never corrupts next turn;
      // `activeSess.sessionId` is preserved on the client so next message seamlessly `--resume`s!
      const partialText = state.fullText;
      const savedSid = activeSess.sessionId;
      activeSess.activeTurn = null;
      closePersistentDialogSession(dialogId);
      onEvent({ type: 'done', fullText: partialText, sessionId: savedSid });
      resolve({ fullText: partialText, sessionId: savedSid });
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    activeSess.activeTurn = {
      state,
      onEvent,
      resolve: (r) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(r);
      },
      reject: (e) => {
        signal?.removeEventListener('abort', onAbort);
        reject(e);
      }
    };

    const wirePayload =
      kind === 'agy-stream'
        ? JSON.stringify({
            event: 'user',
            message: { role: 'user', content: promptForThisTurn }
          })
        : JSON.stringify({
            type: 'user',
            message: { role: 'user', content: promptForThisTurn }
          });

    const writeCb = (err?: Error | null) => {
      if (err) {
        signal?.removeEventListener('abort', onAbort);
        activeSess.activeTurn = null;
        closePersistentDialogSession(dialogId);
        onEvent({ type: 'error', message: `写入常驻 CLI stdin 失败: ${err.message}` });
        reject(err);
      }
    };

    if (activeSess.sawShellSentinel) {
      activeSess.child.stdin.write(wirePayload + '\n', writeCb);
    } else {
      activeSess.pendingStdinLines.push({ line: wirePayload + '\n', cb: writeCb });
    }
  });
}

export async function runAgentChatStream(
  config: PinAgentConfig,
  req: ChatTurnRequest,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal
): Promise<{ fullText: string; sessionId?: string }> {
  const agent = config.agents.find((a) => a.id === req.agentId);
  if (!agent) {
    throw new Error(`未找到 Agent 配置: ${req.agentId}`);
  }

  const workspacePaths = resolveWorkspacePaths(
    config,
    req.repoAliases,
    req.htmlContext?.filePath
  );
  const screenshotsDir = await ensureScreenshotsDir();
  const sandboxDir = await ensureSandboxWorkspaceDir();
  const readOnly = req.readOnly ?? agent.readOnlyDefault ?? true;
  const htmlDir = !readOnly ? resolveHtmlFileDir(req.htmlContext?.filePath) : undefined;
  const allowedDirs = Array.from(
    new Set([...workspacePaths, screenshotsDir, ...(htmlDir ? [htmlDir] : [])])
  );
  const imagePaths = await materializeImageAttachments(req.images);

  const catalog = await getModelCatalogForAgent(config, agent.id, {
    proxyOverride: req.proxyOverride
  }).catch(() => null);
  const resolvedModelEffort = resolveEffectiveModelAndEffort(
    catalog,
    agent,
    req.modelOverride,
    req.effortOverride
  );

  const persistTurnHistoryIfEligible = (res: { fullText: string; sessionId?: string }) => {
    if (
      !res.sessionId ||
      !res.fullText.trim() ||
      (req.dialogId && req.dialogId.startsWith('__distiller__'))
    ) {
      return;
    }
    const activeWorkdir = workspacePaths[0] || resolveHtmlFileDir(req.htmlContext?.filePath);
    const activeAlias =
      req.repoAliases?.[0] && req.repoAliases[0] !== HTML_DIR_WORKSPACE_ALIAS
        ? req.repoAliases[0]
        : undefined;
    const nowIso = new Date().toISOString();
    void recordPinAgentSessionTurn({
      agentId: agent.id,
      sessionId: res.sessionId,
      workspacePath: activeWorkdir,
      workspaceAlias: activeAlias,
      userTurn: {
        role: 'user',
        text: req.prompt,
        attachedExcerpt: req.htmlContext?.selectedText,
        attachedAnchor:
          req.htmlContext?.anchor ||
          (req.htmlContext?.selectedText
            ? { exact: req.htmlContext.selectedText, prefix: '', suffix: '' }
            : undefined),
        attachedSectionHeading: req.htmlContext?.sectionHeading,
        attachedFileUrl: req.htmlContext?.filePath,
        createdAt: nowIso
      },
      assistantTurn: {
        role: 'assistant',
        text: compactPathsInText(res.fullText, workspacePaths),
        createdAt: nowIso
      }
    });
  };

  // Snapshot local HTML file BEFORE a writable CLI turn so we can detect live edits & offer 1-click Undo!
  const targetAbsHtml = !readOnly ? resolveLocalHtmlPath(req.htmlContext?.filePath) : undefined;
  const preSnapshot = targetAbsHtml ? await createPreEditHtmlSnapshot(targetAbsHtml) : undefined;

  const checkAndEmitHtmlModified = async () => {
    if (!targetAbsHtml || !preSnapshot) return;
    try {
      const afterBuf = await fs.readFile(targetAbsHtml);
      const hashAfter = crypto.createHash('sha256').update(afterBuf).digest('hex');
      if (hashAfter !== preSnapshot.hashBefore) {
        let locator = undefined;
        try {
          const beforeHtml = await fs.readFile(preSnapshot.backupPath, 'utf8');
          locator = extractHtmlDiffLocator(beforeHtml, afterBuf.toString('utf8'));
        } catch {
          // ignore locator extraction error
        }
        onEvent({
          type: 'html_modified',
          filePath: targetAbsHtml,
          backupPath: preSnapshot.backupPath,
          locator
        });
      } else {
        // Clean up unused pre-edit backup if CLI didn't touch the HTML file
        await fs.unlink(preSnapshot.backupPath).catch(() => {});
      }
    } catch {
      // ignore
    }
  };

  // Use persistent live CLI process whenever `dialogId` is present and CLI supports stream-json stdio!
  const persistentKind = req.dialogId ? supportsPersistentStream(agent) : null;
  if (req.dialogId && persistentKind) {
    let bufferedDone: ChatStreamEvent | null = null;
    const res = await runPersistentTurn(
      config,
      agent,
      persistentKind,
      req,
      workspacePaths,
      allowedDirs,
      imagePaths,
      readOnly,
      sandboxDir,
      resolvedModelEffort,
      (ev) => {
        if (ev.type === 'done') {
          bufferedDone = ev;
        } else {
          onEvent(ev);
        }
      },
      signal
    );
    await checkAndEmitHtmlModified();
    if (bufferedDone) onEvent(bufferedDone);
    persistTurnHistoryIfEligible(res);
    return res;
  }

  if (imagePaths.length > 0) {
    onEvent({
      type: 'status',
      label: `已挂载 ${imagePaths.length} 张截图 (${imagePaths.map((p) => path.basename(p)).join(', ')})`
    });
  }

  const htmlLocation = !readOnly
    ? await inspectHtmlTargetLocation(
        req.htmlContext?.filePath,
        req.htmlContext?.selectedText,
        req.htmlContext?.sectionHeading
      )
    : undefined;

  // Fallback one-shot execution (for standalone distill / verify / CLIs without stream-json stdin like codex, opencode, gemini)
  const oneShotBound =
    req.dialogId && !req.dialogId.startsWith('__distiller__')
      ? dialogSessionBindings.get(req.dialogId)
      : undefined;
  const effectiveOneShotSessionId =
    req.sessionId ||
    (oneShotBound && oneShotBound.agentId === agent.id ? oneShotBound.sessionId : undefined);
  if (effectiveOneShotSessionId && req.dialogId && !req.dialogId.startsWith('__distiller__')) {
    dialogSessionBindings.set(req.dialogId, {
      agentId: agent.id,
      sessionId: effectiveOneShotSessionId
    });
  }

  const fallbackCwd = resolveCwdForTurn(
    workspacePaths,
    req.htmlContext?.filePath,
    readOnly,
    sandboxDir
  );
  const fullPrompt = composeContextualPrompt(
    {
      ...req,
      htmlContext:
        effectiveOneShotSessionId && !req.htmlContext?.selectedText ? undefined : req.htmlContext
    },
    {
      readOnly,
      hasRepo: workspacePaths.length > 0,
      isFollowupTurnInSameProcess: Boolean(effectiveOneShotSessionId),
      imagePaths,
      htmlLocation
    }
  );
  const invocation = buildCliInvocation(
    agent,
    fullPrompt,
    allowedDirs,
    readOnly,
    effectiveOneShotSessionId,
    fallbackCwd,
    imagePaths,
    resolvedModelEffort
  );
  const proxyExec = await resolveProxyForAgent(config, agent, req.proxyOverride);

  const spawnSpec = proxyExec.shellInitCommand
    ? buildShellWrappedSpawn(invocation.command, invocation.args, proxyExec.shellInitCommand)
    : { file: invocation.command, args: invocation.args };

  const previewArgs = invocation.args
    .slice(0, 6)
    .map((a) => (a.length > 48 ? `${a.slice(0, 45)}...` : a))
    .join(' ');

  return new Promise((resolve, reject) => {
    const child = spawn(spawnSpec.file, spawnSpec.args, {
      cwd: invocation.cwd || fallbackCwd,
      env: proxyExec.env,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    onEvent({
      type: 'meta',
      agentId: agent.id,
      pid: child.pid,
      reusedProcess: false,
      proxyActive: proxyExec.proxyActive,
      proxyDetail: proxyExec.proxyDetail,
      commandPreview: `${invocation.command} ${previewArgs}`,
      resolvedModel: resolvedModelEffort.modelArg,
      resolvedEffort: resolvedModelEffort.effortArg
    });

    const state: StreamParserState = {
      emittedIncrementalDelta: false,
      fullText: '',
      sessionId: effectiveOneShotSessionId,
      agentId: agent.id,
      modelId: resolvedModelEffort.modelArg || agent.model,
      isSlashCompact: /^\/compact\b/i.test(req.prompt.trim())
    };
    let stderrBuf = '';

    const onAbort = () => {
      child.kill('SIGTERM');
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    if (invocation.stdinText !== undefined) {
      child.stdin.write(invocation.stdinText);
    }
    child.stdin.end();

    let sawShellSentinel = !proxyExec.shellInitCommand;
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      if (!sawShellSentinel) {
        if (line.includes(SHELL_STDOUT_SENTINEL)) {
          sawShellSentinel = true;
        }
        return;
      }
      if (line.trim()) {
        onEvent({ type: 'raw', stream: 'stdout', line });
      }
      const parsed = parseCliOutputLine(line, state);
      if (state.sessionId && req.dialogId && !req.dialogId.startsWith('__distiller__')) {
        dialogSessionBindings.set(req.dialogId, {
          agentId: agent.id,
          sessionId: state.sessionId
        });
      }
      for (const ev of parsed) {
        onEvent(ev);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const str = chunk.toString('utf8');
      stderrBuf += str;
      for (const l of str.split(/\r?\n/)) {
        if (l.trim()) onEvent({ type: 'raw', stream: 'stderr', line: l.trim() });
      }
    });

    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      onEvent({ type: 'error', message: `启动 CLI 失败 (${agent.command}): ${err.message}` });
      reject(err);
    });

    child.on('close', async (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) {
        await checkAndEmitHtmlModified();
        onEvent({ type: 'done', fullText: state.fullText, sessionId: state.sessionId });
        resolve({ fullText: state.fullText, sessionId: state.sessionId });
        return;
      }
      if (code !== 0 && !state.fullText) {
        const errMsg = stderrBuf.trim() || `CLI 退出码 ${code}`;
        onEvent({ type: 'error', message: errMsg });
        reject(new Error(errMsg));
        return;
      }
      await checkAndEmitHtmlModified();
      onEvent({ type: 'done', fullText: state.fullText, sessionId: state.sessionId });
      const finalRes = { fullText: state.fullText, sessionId: state.sessionId };
      persistTurnHistoryIfEligible(finalRes);
      resolve(finalRes);
    });
  });
}

export async function prewarmDistillerSession(
  config: PinAgentConfig,
  agentId: string,
  proxyOverride?: PinAgentConfig['agents'][number]['proxyMode']
): Promise<void> {
  const agent = config.agents.find((a) => a.id === agentId);
  if (!agent) return;
  const kind = supportsPersistentStream(agent);
  if (!kind) return;

  const dialogId = `__distiller__::${agent.id}`;
  const existing = persistentSessions.get(dialogId);
  if (existing && !existing.dead) return;

  try {
    const proxyExec = await resolveProxyForAgent(config, agent, proxyOverride);
    const sandboxDir = await ensureSandboxWorkspaceDir();
    const fingerprint = `distill::${agent.id}::${proxyExec.effectiveMode}::${proxyExec.proxyActive}`;
    const inv = buildPersistentCliInvocation(
      agent,
      kind,
      [],
      true,
      sandboxDir,
      undefined,
      true
    );
    spawnPersistentSession(dialogId, fingerprint, agent, kind, inv, proxyExec);
  } catch {
    // ignore background prewarm failure
  }
}

export async function distillConversationToNote(
  config: PinAgentConfig,
  req: DistillNoteRequest,
  signal?: AbortSignal
): Promise<DistilledNoteDraft> {
  const workspacePaths = resolveWorkspacePaths(config, req.repoAliases);
  const cleanedAnswerMd = compactPathsInText(req.answerMarkdown, workspacePaths);
  const fallbackDraft = fallbackMarkdownToNoteDraft(
    req.selectedText,
    req.question,
    cleanedAnswerMd,
    workspacePaths
  );

  const tpl =
    config.templates.find((t) => t.id === req.templateId) ||
    config.templates[0] ||
    BUILTIN_TEMPLATES[0];

  const prompt = `${tpl.systemPrompt}

重要补充约束：
- 请仅基于下方已给出的【Agent 考证回答】直接提炼为紧凑的 HTML 便签 JSON，严禁调用任何文件/搜索工具。
- 严禁在 sourceBadge、leadHtml 或 bodyHtml 中输出任何 /Users/... 或 file:///... 绝对路径！统一简化为「包名.类名:行号」或简短相对路径。
- "bodyHtml" 字段绝对不能为空！必须包含精炼结构化要点（<ul><li>、<table class="sn-table"> 或 <pre class="sn-diagram">）。

---
【原文划词片段】：
${req.selectedText.slice(0, 800)}

【用户提问】：
${req.question.slice(0, 500)}

【Agent 考证回答】：
${cleanedAnswerMd.slice(0, 8000)}
---
请立即直接输出合法 JSON 对象（不要加 \`\`\`json 代码围栏）：`;

  const agent = config.agents.find((a) => a.id === req.agentId);
  const kind = agent ? supportsPersistentStream(agent) : null;

  const timeoutAc = new AbortController();
  const timeoutTimer = setTimeout(() => timeoutAc.abort(), 24_000);
  const onParentAbort = () => timeoutAc.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  let rawOutput = '';
  try {
    if (agent && kind) {
      // Fast Path: Reuse (or spawn) the dedicated `--effort=low` warm persistent distiller process!
      const dialogId = `__distiller__::${agent.id}`;
      const proxyExec = await resolveProxyForAgent(config, agent, req.proxyOverride);
      const sandboxDir = await ensureSandboxWorkspaceDir();
      const fingerprint = `distill::${agent.id}::${proxyExec.effectiveMode}::${proxyExec.proxyActive}`;

      let sess = persistentSessions.get(dialogId);
      if (sess && (sess.dead || sess.fingerprint !== fingerprint)) {
        closePersistentDialogSession(dialogId);
        sess = undefined;
      }
      const isSharedBusy = Boolean(sess && sess.activeTurn !== null);
      if (isSharedBusy) {
        sess = undefined;
      }
      const useDialogId = isSharedBusy ? `${dialogId}::${Date.now()}` : dialogId;
      const isTemporary = isSharedBusy;

      if (!sess) {
        const inv = buildPersistentCliInvocation(
          agent,
          kind,
          [],
          true,
          sandboxDir,
          undefined,
          true
        );
        sess = spawnPersistentSession(useDialogId, fingerprint, agent, kind, inv, proxyExec);
      }

      try {
        rawOutput = await new Promise<string>((resolve, reject) => {
          const activeSess = sess!;
          const state: StreamParserState = {
            emittedIncrementalDelta: false,
            fullText: '',
            sessionId: activeSess.sessionId,
            turnDone: false
          };
          const onAbort = () => {
            activeSess.activeTurn = null;
            closePersistentDialogSession(useDialogId);
            reject(new Error('Distill timeout or aborted'));
          };
          timeoutAc.signal.addEventListener('abort', onAbort, { once: true });

          activeSess.activeTurn = {
            state,
            onEvent: () => {},
            resolve: (r) => {
              timeoutAc.signal.removeEventListener('abort', onAbort);
              resolve(r.fullText);
            },
            reject: (e) => {
              timeoutAc.signal.removeEventListener('abort', onAbort);
              reject(e);
            }
          };

          const wire =
            kind === 'agy-stream'
              ? JSON.stringify({ event: 'user', message: { role: 'user', content: prompt } })
              : JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } });

          const writeCb = (err?: Error | null) => {
            if (err) {
              timeoutAc.signal.removeEventListener('abort', onAbort);
              activeSess.activeTurn = null;
              closePersistentDialogSession(useDialogId);
              reject(err);
            }
          };
          if (activeSess.sawShellSentinel) {
            activeSess.child.stdin.write(wire + '\n', writeCb);
          } else {
            activeSess.pendingStdinLines.push({ line: wire + '\n', cb: writeCb });
          }
        });
      } finally {
        // Reset distiller conversation every 6 distillations so context stays tiny & fast
        if (isTemporary || (sess && sess.turnCount >= 6)) {
          closePersistentDialogSession(useDialogId);
        } else if (sess) {
          sess.turnCount += 1;
          touchIdleTimer(sess);
        }
      }
    } else {
      const res = await runAgentChatStream(
        config,
        {
          agentId: req.agentId,
          prompt,
          proxyOverride: req.proxyOverride,
          readOnly: true,
          repoAliases: []
        },
        () => {},
        timeoutAc.signal
      );
      rawOutput = res.fullText;
    }
  } catch {
    return fallbackDraft;
  } finally {
    clearTimeout(timeoutTimer);
    signal?.removeEventListener('abort', onParentAbort);
  }

  const parsed = extractJsonDraft(rawOutput, workspacePaths);
  if (parsed) {
    if (!parsed.bodyHtml || parsed.bodyHtml.replace(/<[^>]+>/g, '').trim().length < 8) {
      parsed.bodyHtml = fallbackDraft.bodyHtml;
    }
    if (!parsed.leadHtml && fallbackDraft.leadHtml) {
      parsed.leadHtml = fallbackDraft.leadHtml;
    }
    if (!parsed.sourceBadge && fallbackDraft.sourceBadge) {
      parsed.sourceBadge = fallbackDraft.sourceBadge;
    }
    return parsed;
  }
  return fallbackDraft;
}

export function extractJsonDraft(
  raw: string,
  workspacePaths: string[] = []
): DistilledNoteDraft | null {
  const trimmed = raw.trim();
  const fenceStripped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const firstBrace = fenceStripped.indexOf('{');
  const lastBrace = fenceStripped.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) return null;

  try {
    const obj = JSON.parse(fenceStripped.slice(firstBrace, lastBrace + 1));
    if (obj && typeof obj === 'object' && (obj.bodyHtml || obj.badgeTitle || obj.cardTitle)) {
      let body = typeof obj.bodyHtml === 'string' ? obj.bodyHtml.trim() : '';
      // If LLM accidentally put Markdown instead of HTML tags inside bodyHtml, convert it!
      if (body && !/<(p|ul|ol|li|table|pre|div)\b/i.test(body)) {
        body = simpleMarkdownToHtml(body);
      }
      return {
        badgeTitle: String(obj.badgeTitle || obj.cardTitle || 'AI 便签')
          .replace(/^📌\s*/, '')
          .slice(0, 28),
        cardTitle: String(obj.cardTitle || obj.badgeTitle || 'AI 考证便签').replace(/^📌\s*/, ''),
        sourceBadge: obj.sourceBadge
          ? compactSourceReference(String(obj.sourceBadge), workspacePaths)
          : '',
        leadHtml: obj.leadHtml ? compactPathsInText(String(obj.leadHtml), workspacePaths) : '',
        bodyHtml: compactPathsInText(body, workspacePaths)
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function fallbackMarkdownToNoteDraft(
  selectedText: string,
  question: string,
  answerMarkdown: string,
  workspacePaths: string[] = []
): DistilledNoteDraft {
  const cleanedMd = compactPathsInText(answerMarkdown, workspacePaths);
  const cleanQ = question.replace(/\s+/g, ' ').trim();
  const cleanSel = selectedText.replace(/\s+/g, ' ').trim();
  const isVagueQ = /^(啥玩意|看不懂|没看懂|什么意思|解释一下|讲讲|说说)[，,。？?!！\s]*/.test(cleanQ);
  const titleSeed = (!isVagueQ && cleanQ ? cleanQ : cleanSel || cleanQ || '源码便签')
    .replace(/^[L1-3]+\s*一句话定调[：:]\s*/i, '')
    .trim();
  const shortTitle = titleSeed.slice(0, 16) || '源码便签';
  const cardTitle =
    !isVagueQ && cleanQ
      ? cleanQ
      : cleanSel
        ? `拆解：${cleanSel.slice(0, 38)}${cleanSel.length > 38 ? '...' : ''}`
        : `关于「${shortTitle}」的解析`;

  // Auto-extract source file:line or pkg.Class:line citation if present in answer
  const srcMatch =
    cleanedMd.match(
      /\b([A-Za-z0-9_./-]+(?:\.(?:java|ts|tsx|js|py|go|rs|cpp|c|xml|yaml|yml|sql|kt))):(\d+(?:-\d+)?)\b/
    ) ||
    cleanedMd.match(
      /`([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*\.[A-Z][A-Za-z0-9_]*):(\d+(?:-\d+)?)`/
    );
  const sourceBadge = srcMatch
    ? compactSourceReference(`${srcMatch[1]}:${srcMatch[2]}`, workspacePaths)
    : '';

  // Auto-extract concise 1-sentence takeaway for .sn-lead
  const lines = cleanedMd
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('```') && !l.startsWith('|') && !/^[-=]{3,}$/.test(l));
  const quoteLine = lines.find((l) => l.startsWith('>') || /一句话/.test(l));
  const rawLead = (quoteLine || lines[0] || '')
    .replace(/^>\s*/, '')
    .replace(/^#{1,4}\s*/, '')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .slice(0, 180);
  const leadHtml = rawLead
    ? rawLead.startsWith('💡')
      ? rawLead
      : `💡 一句话破题：${rawLead}`
    : '';

  const htmlParagraphs = simpleMarkdownToHtml(cleanedMd);
  return {
    badgeTitle: shortTitle,
    cardTitle,
    sourceBadge,
    leadHtml,
    bodyHtml: htmlParagraphs
  };
}

export function simpleMarkdownToHtml(md: string): string {
  const escaped = md
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const blocks: string[] = [];
  const withPlaceholders = escaped.replace(/```[\w-]*\n([\s\S]*?)```/g, (_m, code) => {
    const idx = blocks.length;
    blocks.push(`<pre class="sn-diagram"><code>${code.trimEnd()}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });

  const inlineFmt = (s: string) =>
    s
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, href) => {
        if (/^https?:\/\//i.test(href)) {
          return `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
        }
        const shortRef = compactSourceReference(href);
        return `<code>${shortRef || label}</code>`;
      });

  const rawLines = withPlaceholders.split(/\r?\n/);
  const out: string[] = [];
  let listTag: 'ul' | 'ol' | null = null;

  const closeList = () => {
    if (listTag) {
      out.push(`</${listTag}>`);
      listTag = null;
    }
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i].trim();
    if (!line || /^---+$/.test(line)) {
      closeList();
      continue;
    }
    if (/^@@CODEBLOCK_\d+@@$/.test(line)) {
      closeList();
      out.push(line);
      continue;
    }

    // Markdown Table block: header row + `| --- |` separator row
    if (
      line.startsWith('|') &&
      i + 1 < rawLines.length &&
      /^\|\s*:?-{2,}/.test(rawLines[i + 1].trim())
    ) {
      closeList();
      const parseCells = (row: string) =>
        row
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => inlineFmt(c.trim()));

      const headers = parseCells(line);
      i += 2; // skip header + separator
      const bodyRows: string[][] = [];
      while (i < rawLines.length && rawLines[i].trim().startsWith('|')) {
        bodyRows.push(parseCells(rawLines[i].trim()));
        i++;
      }
      i--; // step back one since loop increments

      const thead = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
        .join('')}</tbody>`;
      out.push(`<table class="sn-table">${thead}${tbody}</table>`);
      continue;
    }

    // Blockquote (`&gt; ...`) -> `.sn-talk`
    if (line.startsWith('&gt;')) {
      closeList();
      out.push(`<div class="sn-talk">${inlineFmt(line.replace(/^&gt;\s*/, ''))}</div>`);
      continue;
    }

    // Unordered list
    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listTag !== 'ul') {
        closeList();
        out.push('<ul>');
        listTag = 'ul';
      }
      out.push(`<li>${inlineFmt(ulMatch[1])}</li>`);
      continue;
    }

    // Ordered list
    const olMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (listTag !== 'ol') {
        closeList();
        out.push('<ol>');
        listTag = 'ol';
      }
      out.push(`<li>${inlineFmt(olMatch[1])}</li>`);
      continue;
    }

    // Heading -> strong paragraph
    const hMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (hMatch) {
      closeList();
      out.push(`<p><strong>${inlineFmt(hMatch[1])}</strong></p>`);
      continue;
    }

    closeList();
    out.push(`<p>${inlineFmt(line)}</p>`);
  }
  closeList();

  return out
    .join('\n')
    .replace(/@@CODEBLOCK_(\d+)@@/g, (_m, idx) => blocks[Number(idx)] || '');
}

function resolveWorkspacePaths(
  config: PinAgentConfig,
  aliases?: string[],
  htmlFilePath?: string
): string[] {
  if (!Array.isArray(aliases) || aliases.length === 0) return [];
  const paths: string[] = [];
  for (const alias of aliases) {
    if (alias === HTML_DIR_WORKSPACE_ALIAS) {
      const hDir = resolveHtmlFileDir(htmlFilePath);
      if (hDir) paths.push(hDir);
      continue;
    }
    const found = config.workspaces.find((w) => w.alias === alias);
    if (found?.path) paths.push(found.path);
  }
  return paths;
}
