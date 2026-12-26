import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {
  BUILTIN_TEMPLATES,
  type AgentProfile,
  type ChatStreamEvent,
  type ChatTurnRequest,
  type DistilledNoteDraft,
  type DistillNoteRequest,
  type PinAgentConfig
} from '@pin-agent/shared';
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

export interface BuiltCliInvocation {
  command: string;
  args: string[];
  stdinText?: string;
  cwd?: string;
  persistentKind?: 'agy-stream' | 'claude-stream';
}

export function resolveHtmlFileDir(htmlFilePath?: string): string | undefined {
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
  }
): string {
  const ctx = req.htmlContext;
  const imagePaths = opts.imagePaths || [];
  const userQuestion =
    req.prompt.trim() ||
    (imagePaths.length > 0 ? '请仔细查看我附带的截图并结合上下文进行解析说明。' : '');

  const roGuard = opts.readOnly
    ? opts.hasRepo
      ? '（侧栏只读考证模式：请结合关联代码仓库检索真实源码并给出文件名与行号依据；请直接在对话中输出结论/图表，严禁修改任何文件，也无需自行读取或编辑本地 HTML 页面——用户点击回答下方「钉入便签」即可自动写入 HTML。）'
      : '（侧栏只读对话模式 · 未绑定外部代码仓库：请直接基于下方附带的段落/截图与技术原理在对话中快速作答或绘制图表；切勿自行扫描或修改本地 HTML 文件——用户点击回答下方「钉入便签」即可一键嵌入页面。）'
    : '';

  const followupRoHint =
    opts.readOnly && opts.isFollowupTurnInSameProcess
      ? '（提醒：当前仍为侧栏只读对话模式，请直接在回复中输出内容或时序图，切勿自行读取/修改本地 HTML 文件；用户可通过侧栏「钉入便签」按钮一键嵌入页面。）'
      : '';

  const imageSection =
    imagePaths.length > 0
      ? [
          '【附带截图文件（已授权挂载在工作区目录内，请直接调用图片读取工具如 read_file / Read 查看图像内容后再作答）】：',
          ...imagePaths.map((p, idx) => `- 截图 ${idx + 1}: ${p}`)
        ].join('\n')
      : '';

  if (!ctx || (!ctx.selectedText && !ctx.surroundingText)) {
    const simpleParts: string[] = [];
    if (imageSection) simpleParts.push(imageSection);
    if (!opts.isFollowupTurnInSameProcess && roGuard) {
      simpleParts.push(roGuard);
    } else if (followupRoHint) {
      simpleParts.push(followupRoHint);
    }
    simpleParts.push(userQuestion);
    return simpleParts.filter(Boolean).join('\n\n');
  }

  const parts: string[] = [];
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
  parts.push(`\n问题：${userQuestion}`);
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

export function buildPersistentCliInvocation(
  agent: AgentProfile,
  kind: 'agy-stream' | 'claude-stream',
  workspacePaths: string[],
  readOnly: boolean,
  cwd: string,
  resumeSessionId?: string,
  lowEffortFastMode = false
): BuiltCliInvocation {
  if (kind === 'agy-stream') {
    const args: string[] = [
      '--input-format=stream-json',
      '--output-format=stream-json',
      '--disable-slash-commands'
    ];
    if (lowEffortFastMode) {
      // Gemini Helium (Low) is available on 100% of Antigravity plans and distills JSON 5x faster without burning frontier quota
      args.push('--model=gemini-helium-low');
    } else {
      if (!readOnly) args.push('--mode=accept-edits');
      if (agent.model) args.push(`--model=${agent.model}`);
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
  }
  args.push('--permission-mode', readOnly ? 'plan' : 'acceptEdits');
  if (agent.model) args.push('--model', agent.model);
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
  imagePaths: string[] = []
): BuiltCliInvocation {
  const primaryCwd = workspacePaths[0] || fallbackCwd || process.cwd();
  const id = agent.id.toLowerCase();
  const cmdBase = agent.command.split(/[\\/]/).pop()?.toLowerCase() || id;

  if (agent.protocol === 'custom-template' && Array.isArray(agent.argsTemplate) && agent.argsTemplate.length > 0) {
    let usedPromptPlaceholder = false;
    const args = agent.argsTemplate
      .map((token) => {
        if (token.includes('{{prompt}}')) usedPromptPlaceholder = true;
        return token
          .replace(/\{\{prompt\}\}/g, fullPrompt)
          .replace(/\{\{workspace\}\}/g, primaryCwd)
          .replace(/\{\{sessionId\}\}/g, sessionId || '')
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

  // 1. Antigravity CLI (`agy`) one-shot mode (used for standalone distill/verify when no dialogId)
  if (cmdBase === 'agy' || id === 'agy') {
    const args: string[] = ['--output-format=stream-json', '--disable-slash-commands'];
    if (agent.model) args.push(`--model=${agent.model}`);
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
    if (readOnly) args.push('--permission-mode', 'plan');
    if (agent.model) args.push('--model', agent.model);
    for (const dir of workspacePaths) {
      args.push('--add-dir', dir);
    }
    if (sessionId) args.push('--resume', sessionId);
    return { command: agent.command, args, stdinText: fullPrompt, cwd: primaryCwd };
  }

  // 3. OpenCode (`opencode`)
  if (cmdBase === 'opencode' || id === 'opencode') {
    const args: string[] = ['run', '--format', 'json'];
    if (agent.model) args.push('--model', agent.model);
    if (sessionId) args.push('--session', sessionId);
    for (const img of imagePaths) {
      args.push('-f', img);
    }
    args.push(fullPrompt);
    return { command: agent.command, args, cwd: primaryCwd };
  }

  // 4. Gemini CLI (`gemini`)
  if (cmdBase === 'gemini' || id === 'gemini') {
    const args: string[] = ['-o', 'stream-json', '--approval-mode', readOnly ? 'plan' : 'auto_edit'];
    if (agent.model) args.push('-m', agent.model);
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
    const args: string[] = sessionId
      ? ['exec', 'resume', sessionId, '--json', ...imgArgs, '-']
      : ['exec', '--json', ...(readOnly ? ['--sandbox', 'read-only'] : []), ...imgArgs, '-'];
    if (agent.model) args.push('-m', agent.model);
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
  turnDone?: boolean;
  emittedThoughtStepIndices?: Set<number>;
}

async function emitNewAgyTranscriptThoughts(
  sessionId: string | undefined,
  state: StreamParserState,
  onEvent: (ev: ChatStreamEvent) => void
): Promise<void> {
  if (!sessionId) return;
  try {
    const transcriptPath = path.join(
      os.homedir(),
      '.gemini',
      'antigravity-cli',
      'brain',
      sessionId,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );
    const raw = await fs.readFile(transcriptPath, 'utf8');
    if (!state.emittedThoughtStepIndices) {
      state.emittedThoughtStepIndices = new Set<number>();
    }
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      const entry = JSON.parse(t);
      if (
        typeof entry.step_index === 'number' &&
        typeof entry.thinking === 'string' &&
        entry.thinking.trim() &&
        !state.emittedThoughtStepIndices.has(entry.step_index)
      ) {
        state.emittedThoughtStepIndices.add(entry.step_index);
        onEvent({ type: 'thought', delta: entry.thinking.trim() + '\n' });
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
      events.push({ type: 'status', label: 'CLI 会话已就绪，开始处理提问...' });
      return events;
    }

    if (obj.event === 'step_update' && obj.step_update) {
      const su = obj.step_update;
      const stepType = String(su.step_type || su.stepType || '');

      if (stepType === 'user_input' && su.state === 'DONE') {
        events.push({ type: 'status', label: '已接收上下文，模型正在思考...' });
      }

      const thinkDelta = su.thinking_delta ?? su.thinkingDelta ?? su.thinking;
      if (typeof thinkDelta === 'string' && thinkDelta) {
        events.push({ type: 'thought', delta: thinkDelta });
      }

      const textDelta = su.text_delta ?? su.textDelta;
      if (typeof textDelta === 'string' && textDelta) {
        state.emittedIncrementalDelta = true;
        state.fullText += textDelta;
        events.push({ type: 'delta', text: textDelta });
      } else if (
        stepType === 'agent_response' &&
        su.state === 'DONE' &&
        su.usage?.thinking_tokens
      ) {
        events.push({
          type: 'status',
          label: `推理步完成 (${Number(su.duration_seconds || 0).toFixed(1)}s · 思考 ${su.usage.thinking_tokens} tokens)`
        });
      }

      // Rich tool call parsing (`tool_name` + `tool_info.parameters` + `tool_info.output`)
      if (stepType && stepType !== 'user_input' && stepType !== 'agent_response') {
        const realToolName = String(su.tool_name || su.tool_info?.name || stepType);
        const paramSummary =
          summarizeToolParameters(su.tool_info?.parameters) ||
          (typeof su.target === 'string' ? su.target : undefined);

        if (su.state === 'ACTIVE') {
          events.push({
            type: 'tool',
            name: realToolName,
            state: 'start',
            summary: paramSummary
          });
        } else if (su.state === 'DONE') {
          events.push({
            type: 'tool',
            name: realToolName,
            state: 'done',
            summary: paramSummary,
            output: typeof su.tool_info?.output === 'string' ? su.tool_info.output : undefined,
            durationSec: typeof su.duration_seconds === 'number' ? su.duration_seconds : undefined
          });
        }
      }

      const errMsg = su.error_message ?? su.errorMessage;
      if (typeof errMsg === 'string' && errMsg) {
        events.push({ type: 'error', message: errMsg });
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
      if (typeof r.response === 'string' && r.response && !state.fullText) {
        state.fullText = r.response;
        events.push({ type: 'delta', text: r.response });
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

  // 5. Complete assistant message block (Claude Code)
  if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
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
    if (typeof resultText === 'string' && !state.fullText) {
      state.fullText = resultText;
      events.push({ type: 'delta', text: resultText });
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

export function closePersistentDialogSession(dialogId: string): boolean {
  const sess = persistentSessions.get(dialogId);
  if (!sess) return false;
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
  rl.on('line', (line) => {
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
    }
    for (const ev of parsed) {
      active.onEvent(ev);
    }
    if (sess.kind === 'agy-stream' && sess.sessionId && !active.state.turnDone) {
      void emitNewAgyTranscriptThoughts(sess.sessionId, active.state, active.onEvent);
    }

    if (active.state.turnDone) {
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
  });

  const rlErr = readline.createInterface({ input: child.stderr });
  rlErr.on('line', (errLine) => {
    const trimmed = errLine.trim();
    if (!trimmed) return;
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
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal
): Promise<{ fullText: string; sessionId?: string }> {
  const dialogId = req.dialogId!;
  const proxyExec = await resolveProxyForAgent(config, agent, req.proxyOverride);
  const cwd = resolveCwdForTurn(workspacePaths, req.htmlContext?.filePath, readOnly, sandboxDir);
  const fingerprint = `${agent.id}::${proxyExec.effectiveMode}::${proxyExec.proxyActive}::${allowedDirs.join(',')}::${cwd}::${readOnly}`;

  let sess = persistentSessions.get(dialogId);
  let reusedProcess = false;

  // If existing session has a different agent/repo/proxy config or is busy/dead, recycle it cleanly
  if (sess && (sess.dead || sess.fingerprint !== fingerprint || sess.activeTurn !== null)) {
    closePersistentDialogSession(dialogId);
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
      req.sessionId
    );
    sess = spawnPersistentSession(
      dialogId,
      fingerprint,
      agent,
      kind,
      inv,
      proxyExec,
      req.sessionId
    );
  }

  if (imagePaths.length > 0) {
    onEvent({
      type: 'status',
      label: `已挂载 ${imagePaths.length} 张截图 (${imagePaths.map((p) => path.basename(p)).join(', ')})`
    });
  }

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
      isFollowupTurnInSameProcess: reusedProcess,
      imagePaths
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
      : `[新建常驻进程 PID ${sess.child.pid}] ${sess.commandPreview}`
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

  const workspacePaths = resolveWorkspacePaths(config, req.repoAliases);
  const screenshotsDir = await ensureScreenshotsDir();
  const sandboxDir = await ensureSandboxWorkspaceDir();
  const readOnly = req.readOnly ?? agent.readOnlyDefault ?? true;
  const htmlDir = !readOnly ? resolveHtmlFileDir(req.htmlContext?.filePath) : undefined;
  const allowedDirs = Array.from(
    new Set([...workspacePaths, screenshotsDir, ...(htmlDir ? [htmlDir] : [])])
  );
  const imagePaths = await materializeImageAttachments(req.images);

  // Use persistent live CLI process whenever `dialogId` is present and CLI supports stream-json stdio!
  const persistentKind = req.dialogId ? supportsPersistentStream(agent) : null;
  if (req.dialogId && persistentKind) {
    return runPersistentTurn(
      config,
      agent,
      persistentKind,
      req,
      workspacePaths,
      allowedDirs,
      imagePaths,
      readOnly,
      sandboxDir,
      onEvent,
      signal
    );
  }

  if (imagePaths.length > 0) {
    onEvent({
      type: 'status',
      label: `已挂载 ${imagePaths.length} 张截图 (${imagePaths.map((p) => path.basename(p)).join(', ')})`
    });
  }

  // Fallback one-shot execution (for standalone distill / verify / CLIs without stream-json stdin)
  const fallbackCwd = resolveCwdForTurn(
    workspacePaths,
    req.htmlContext?.filePath,
    readOnly,
    sandboxDir
  );
  const fullPrompt = composeContextualPrompt(
    {
      ...req,
      htmlContext: req.sessionId && !req.htmlContext?.selectedText ? undefined : req.htmlContext
    },
    {
      readOnly,
      hasRepo: workspacePaths.length > 0,
      isFollowupTurnInSameProcess: Boolean(req.sessionId),
      imagePaths
    }
  );
  const invocation = buildCliInvocation(
    agent,
    fullPrompt,
    allowedDirs,
    readOnly,
    req.sessionId,
    fallbackCwd,
    imagePaths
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
      commandPreview: `${invocation.command} ${previewArgs}`
    });

    const state: StreamParserState = {
      emittedIncrementalDelta: false,
      fullText: '',
      sessionId: req.sessionId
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

    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) {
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
      onEvent({ type: 'done', fullText: state.fullText, sessionId: state.sessionId });
      resolve({ fullText: state.fullText, sessionId: state.sessionId });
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
  const fallbackDraft = fallbackMarkdownToNoteDraft(
    req.selectedText,
    req.question,
    req.answerMarkdown
  );

  const tpl =
    config.templates.find((t) => t.id === req.templateId) ||
    config.templates[0] ||
    BUILTIN_TEMPLATES[0];

  const prompt = `${tpl.systemPrompt}

重要补充约束：
- 请仅基于下方已给出的【Agent 考证回答】直接提炼为紧凑的 HTML 便签 JSON，严禁调用任何文件/搜索工具。
- "bodyHtml" 字段绝对不能为空！必须包含结构化要点（<ul><li>、<table class="sn-table"> 或 <pre class="sn-diagram">）。

---
【原文划词片段】：
${req.selectedText.slice(0, 800)}

【用户提问】：
${req.question.slice(0, 500)}

【Agent 考证回答】：
${req.answerMarkdown.slice(0, 8000)}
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

  const parsed = extractJsonDraft(rawOutput);
  if (parsed) {
    // Guarantee bodyHtml is never blank or shorter than meaningful HTML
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

export function extractJsonDraft(raw: string): DistilledNoteDraft | null {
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
        sourceBadge: obj.sourceBadge ? String(obj.sourceBadge) : '',
        leadHtml: obj.leadHtml ? String(obj.leadHtml) : '',
        bodyHtml: body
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
  answerMarkdown: string
): DistilledNoteDraft {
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

  // Auto-extract source file:line citation if present in answer
  const srcMatch = answerMarkdown.match(
    /\b([A-Za-z0-9_./-]+\.(?:java|ts|tsx|js|py|go|rs|cpp|c|xml|yaml|yml|sql|kt)):(\d+(?:-\d+)?)\b/
  );
  const sourceBadge = srcMatch ? `${srcMatch[1]}:${srcMatch[2]}` : '';

  // Auto-extract concise 1-sentence takeaway for .sn-lead
  const lines = answerMarkdown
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

  const htmlParagraphs = simpleMarkdownToHtml(answerMarkdown);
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
      .replace(/`([^`\n]+)`/g, '<code>$1</code>');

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

function resolveWorkspacePaths(config: PinAgentConfig, aliases?: string[]): string[] {
  if (!Array.isArray(aliases) || aliases.length === 0) return [];
  const paths: string[] = [];
  for (const alias of aliases) {
    const found = config.workspaces.find((w) => w.alias === alias);
    if (found?.path) paths.push(found.path);
  }
  return paths;
}
