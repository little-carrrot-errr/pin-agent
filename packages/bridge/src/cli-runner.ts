import { spawn } from 'node:child_process';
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
  resolveProxyForAgent
} from './proxy.js';

export interface BuiltCliInvocation {
  command: string;
  args: string[];
  stdinText?: string;
  cwd?: string;
}

export function composeContextualPrompt(req: ChatTurnRequest, readOnly = true): string {
  const ctx = req.htmlContext;
  const roGuard = readOnly
    ? '\n（注意：当前处于只读阅读考证模式，请仅读取/检索源码与回答问题，严禁修改、创建或删除任何本地文件。）\n'
    : '';

  if (!ctx || (!ctx.selectedText && !ctx.surroundingText)) {
    return roGuard ? `${roGuard}\n${req.prompt}` : req.prompt;
  }
  const parts: string[] = [];
  parts.push('【阅读上下文（来自本地 HTML 知识页）】');
  if (ctx.pageTitle) parts.push(`- 页面标题：${ctx.pageTitle}`);
  if (ctx.sectionHeading) parts.push(`- 所在章节：${ctx.sectionHeading}`);
  if (ctx.selectedText) parts.push(`- 划词选中片段：\n"""\n${ctx.selectedText}\n"""`);
  if (ctx.surroundingText && ctx.surroundingText !== ctx.selectedText) {
    parts.push(`- 所在段落上下文：\n"""\n${ctx.surroundingText}\n"""`);
  }
  parts.push(
    `\n请结合当前关联的本地代码仓库（如有）核实真实源码实现细节（尽量给出具体文件名与行号依据），准确回答下面这个问题：${roGuard}`
  );
  parts.push(req.prompt);
  return parts.join('\n');
}

export function buildCliInvocation(
  agent: AgentProfile,
  fullPrompt: string,
  workspacePaths: string[],
  readOnly: boolean,
  sessionId?: string
): BuiltCliInvocation {
  const primaryCwd = workspacePaths[0] || process.cwd();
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
          .replace(/\{\{sessionId\}\}/g, sessionId || '');
      })
      .filter((t) => t.length > 0);
    return {
      command: agent.command,
      args,
      stdinText: usedPromptPlaceholder ? undefined : fullPrompt,
      cwd: primaryCwd
    };
  }

  // 1. Antigravity CLI (`agy`)
  // IMPORTANT:
  // - All flags MUST precede `-p=<prompt>`.
  // - Omit `--mode=auto` because certain accounts warn "--mode auto is not available for this account".
  // - Enforce read-only safety via contextual prompt instruction while keeping native default execution mode.
  if (cmdBase === 'agy' || id === 'agy') {
    const args: string[] = [
      '--output-format=stream-json',
      '--disable-slash-commands'
    ];
    if (agent.model) args.push(`--model=${agent.model}`);
    for (const dir of workspacePaths) {
      args.push('--add-dir', dir);
    }
    if (sessionId) args.push(`--resume=${sessionId}`);
    args.push(`-p=${fullPrompt}`);
    return { command: agent.command, args, cwd: primaryCwd };
  }

  // 2. Claude Code (`claude` / `cc`)
  if (cmdBase === 'claude' || id === 'claude' || id === 'cc') {
    const args: string[] = [
      '-p',
      '--verbose',
      '--include-partial-messages',
      '--output-format',
      'stream-json'
    ];
    if (readOnly) {
      args.push('--permission-mode', 'plan');
    }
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
    const args: string[] = sessionId
      ? ['exec', 'resume', sessionId, '--json', '-']
      : ['exec', '--json', ...(readOnly ? ['--sandbox', 'read-only'] : []), '-'];
    if (agent.model) args.push('-m', agent.model);
    return { command: agent.command, args, stdinText: fullPrompt, cwd: primaryCwd };
  }

  // Generic fallback: pass prompt over stdin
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
}

/**
 * Normalizes NDJSON lines from agy, Claude Code, OpenCode, Gemini CLI, Codex, or plain-text CLIs
 * into unified `ChatStreamEvent` events.
 */
export function parseCliOutputLine(line: string, state: StreamParserState): ChatStreamEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  if (!trimmed.startsWith('{')) {
    // Plain text CLI output fallback (ignore noisy shell init banners if any)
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

  // Capture session/conversation ID across CLIs (including nested agy step_update / result objects)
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

  // 0. Antigravity CLI (`agy --output-format=stream-json`) native events (`event: "init" | "step_update" | "result"`)
  if (typeof obj.event === 'string') {
    if (obj.event === 'step_update' && obj.step_update) {
      const su = obj.step_update;
      const thinkDelta = su.thinking_delta ?? su.thinkingDelta ?? su.thinking;
      if (typeof thinkDelta === 'string' && thinkDelta) {
        events.push({ type: 'thought', delta: thinkDelta });
      }
      const textDelta = su.text_delta ?? su.textDelta;
      if (typeof textDelta === 'string' && textDelta) {
        state.emittedIncrementalDelta = true;
        state.fullText += textDelta;
        events.push({ type: 'delta', text: textDelta });
      }
      const stepType = String(su.step_type || su.stepType || '');
      if (
        stepType &&
        stepType !== 'user_input' &&
        stepType !== 'agent_response' &&
        su.state === 'ACTIVE'
      ) {
        const target =
          typeof su.target === 'string'
            ? su.target
            : su.view_file?.path || su.search_directory?.query || su.find_file?.pattern;
        events.push({
          type: 'tool',
          name: stepType,
          summary: typeof target === 'string' ? target : undefined
        });
      }
      const errMsg = su.error_message ?? su.errorMessage;
      if (typeof errMsg === 'string' && errMsg) {
        events.push({ type: 'error', message: errMsg });
      }
      return events;
    }

    if (obj.event === 'result' && obj.result && typeof obj.result === 'object') {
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

  // 1. Anthropic / Claude Code / agy `stream_event` incremental deltas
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
      events.push({ type: 'tool', name: ev.content_block.name || 'tool' });
      return events;
    }
  }

  // 2. Direct `content_block_delta` / `delta` / Gemini `message` chunks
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

  // 3. OpenCode JSON events (`type: "text"` with `part.text`, `type: "tool_use"`)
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
      summary: typeof obj.input?.path === 'string' ? obj.input.path : undefined
    });
    return events;
  }

  // 4. Codex JSON events (`item.completed` with `agent_message`)
  if (obj.type === 'item.completed' && obj.item) {
    if (obj.item.type === 'agent_message' && typeof obj.item.text === 'string') {
      state.emittedIncrementalDelta = true;
      state.fullText += obj.item.text;
      events.push({ type: 'delta', text: obj.item.text });
      return events;
    }
    if (obj.item.type === 'command_execution' && obj.item.command) {
      events.push({ type: 'tool', name: 'command', summary: obj.item.command });
      return events;
    }
  }

  // 5. Complete assistant message block (Claude / agy non-partial stream-json)
  if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
    for (const block of obj.message.content) {
      if (block.type === 'tool_use') {
        const target =
          block.input?.file_path || block.input?.path || block.input?.pattern || block.input?.command;
        events.push({
          type: 'tool',
          name: block.name || 'tool',
          summary: typeof target === 'string' ? target : undefined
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

  // 6. Final `result` event fallback (if CLI only emitted final result without incremental chunks)
  if (obj.type === 'result') {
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
  const readOnly = req.readOnly ?? agent.readOnlyDefault ?? true;
  const fullPrompt = req.sessionId
    ? composeContextualPrompt({ ...req, htmlContext: req.htmlContext?.selectedText ? req.htmlContext : undefined }, readOnly)
    : composeContextualPrompt(req, readOnly);
  const invocation = buildCliInvocation(agent, fullPrompt, workspacePaths, readOnly, req.sessionId);
  const proxyExec = await resolveProxyForAgent(config, agent, req.proxyOverride);

  const spawnSpec = proxyExec.shellInitCommand
    ? buildShellWrappedSpawn(invocation.command, invocation.args, proxyExec.shellInitCommand)
    : { file: invocation.command, args: invocation.args };

  const previewArgs = invocation.args
    .slice(0, 6)
    .map((a) => (a.length > 48 ? `${a.slice(0, 45)}...` : a))
    .join(' ');

  onEvent({
    type: 'meta',
    agentId: agent.id,
    proxyActive: proxyExec.proxyActive,
    proxyDetail: proxyExec.proxyDetail,
    commandPreview: `${invocation.command} ${previewArgs}`
  });

  return new Promise((resolve, reject) => {
    const child = spawn(spawnSpec.file, spawnSpec.args, {
      cwd: invocation.cwd || process.cwd(),
      env: proxyExec.env,
      stdio: ['pipe', 'pipe', 'pipe']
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
      const parsed = parseCliOutputLine(line, state);
      for (const ev of parsed) {
        onEvent(ev);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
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

export async function distillConversationToNote(
  config: PinAgentConfig,
  req: DistillNoteRequest,
  signal?: AbortSignal
): Promise<DistilledNoteDraft> {
  const tpl =
    config.templates.find((t) => t.id === req.templateId) ||
    config.templates[0] ||
    BUILTIN_TEMPLATES[0];

  const prompt = `${tpl.systemPrompt}

---
【原文划词片段】：
${req.selectedText}

【用户提问】：
${req.question}

【Agent 考证回答】：
${req.answerMarkdown}
---
请直接输出合法 JSON 对象（不要加 \`\`\`json 代码围栏）：`;

  let rawOutput = '';
  try {
    const res = await runAgentChatStream(
      config,
      {
        agentId: req.agentId,
        prompt,
        proxyOverride: req.proxyOverride,
        readOnly: true,
        repoAliases: req.repoAliases
      },
      () => {},
      signal
    );
    rawOutput = res.fullText;
  } catch {
    return fallbackMarkdownToNoteDraft(req.selectedText, req.question, req.answerMarkdown);
  }

  const parsed = extractJsonDraft(rawOutput);
  if (parsed) return parsed;
  return fallbackMarkdownToNoteDraft(req.selectedText, req.question, req.answerMarkdown);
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
    if (typeof obj.bodyHtml === 'string' && obj.bodyHtml.trim()) {
      return {
        badgeTitle: String(obj.badgeTitle || obj.cardTitle || 'AI 便签').slice(0, 28),
        cardTitle: String(obj.cardTitle || obj.badgeTitle || 'AI 考证便签'),
        sourceBadge: obj.sourceBadge ? String(obj.sourceBadge) : '',
        leadHtml: obj.leadHtml ? String(obj.leadHtml) : '',
        bodyHtml: String(obj.bodyHtml)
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
  const shortTitle = (question || selectedText).replace(/\s+/g, ' ').trim().slice(0, 16) || '源码便签';
  const htmlParagraphs = simpleMarkdownToHtml(answerMarkdown);
  return {
    badgeTitle: shortTitle,
    cardTitle: question.trim() || `关于「${shortTitle}」的解答`,
    sourceBadge: '',
    leadHtml: '',
    bodyHtml: htmlParagraphs
  };
}

export function simpleMarkdownToHtml(md: string): string {
  const escaped = md
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // Code blocks
  const blocks: string[] = [];
  const withPlaceholders = escaped.replace(/```[\w-]*\n([\s\S]*?)```/g, (_m, code) => {
    const idx = blocks.length;
    blocks.push(`<pre class="sn-diagram"><code>${code.trimEnd()}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });

  const lines = withPlaceholders.split(/\r?\n/);
  const out: string[] = [];
  let inList = false;

  const inlineFmt = (s: string) =>
    s
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      continue;
    }
    if (/^@@CODEBLOCK_\d+@@$/.test(line)) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(line);
      continue;
    }
    const bullet = line.match(/^[-*•]\s+(.+)$/);
    if (bullet) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${inlineFmt(bullet[1])}</li>`);
    } else {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<p>${inlineFmt(line.replace(/^#{1,4}\s+/, ''))}</p>`);
    }
  }
  if (inList) out.push('</ul>');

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
