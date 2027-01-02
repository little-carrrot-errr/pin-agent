export const BRIDGE_VERSION = '0.7.1';

export type GlobalProxyMode = 'url' | 'shell';

export interface GlobalProxyConfig {
  /** 'url' injects HTTP(S)_PROXY/ALL_PROXY directly (cross-platform); 'shell' runs a shell pre-hook such as `proxy_on`. */
  mode: GlobalProxyMode;
  /** HTTP/HTTPS proxy URL, e.g. http://127.0.0.1:7890 */
  httpProxy: string;
  /** Optional SOCKS5 proxy URL, e.g. socks5://127.0.0.1:1080 */
  socksProxy?: string;
  /** Optional shell init snippet for geek workflows, e.g. `proxy_on` */
  shellInit?: string;
  /** Comma-separated bypass hosts so loopback & intranet traffic never break */
  noProxy: string;
  /** Timeout in ms when probing local proxy port in 'auto' mode */
  probeTimeoutMs: number;
}

/**
 * Per-agent proxy strategy:
 * - 'off': Explicitly strip all proxy env vars (pure direct connection)
 * - 'on': Force enable global proxy config
 * - 'auto': Probe local proxy port first; enable only if reachable, otherwise fall back to direct
 * - 'custom': Use agent's own `customProxyUrl`
 */
export type AgentProxyMode = 'off' | 'on' | 'auto' | 'custom';

export type AgentProtocol = 'stream-json' | 'custom-template';

export interface AgentProfile {
  id: string;
  name: string;
  /** Binary name in PATH or absolute path (e.g. 'agy', 'claude', 'opencode', 'gemini', 'codex') */
  command: string;
  enabled: boolean;
  protocol: AgentProtocol;
  proxyMode: AgentProxyMode;
  customProxyUrl?: string;
  /** Default to read-only codebase inspection mode so Q&A never mutates source repos */
  readOnlyDefault: boolean;
  /** Optional default model override */
  model?: string;
  /** Optional default reasoning effort override ('low' | 'medium' | 'high' | 'xhigh' | 'max') */
  effort?: string;
  /** Custom per-agent env vars (e.g. ANTHROPIC_BASE_URL) */
  env?: Record<string, string>;
  /** Custom CLI args template when protocol === 'custom-template'. Placeholders: {{prompt}}, {{workspace}}, {{sessionId}}, {{model}}, {{effort}} */
  argsTemplate?: string[];
}

export type IdeScheme = 'vscode' | 'cursor' | 'idea' | 'antigravity';

/** Special virtual alias meaning "use the directory of the active local HTML file" */
export const HTML_DIR_WORKSPACE_ALIAS = '__html_dir__';

export interface WorkspaceAlias {
  /** Logical repo name stored in HTML (e.g. 'summary-agent-chat') — prevents leaking local private paths */
  alias: string;
  /** Machine-local absolute directory path stored ONLY in ~/.pin-agent/config.json */
  path: string;
  ideScheme?: IdeScheme;
}

export interface CliEffortOption {
  id: string;
  shortLabel: string;
  label: string;
  /** For CLIs like `agy` where thinking strength maps to a specific model variant slug (e.g. `gemini-4-neon-xhigh`) */
  resolvedModelId?: string;
}

export interface CliModelFamilyOption {
  id: string;
  label: string;
  description?: string;
  /** Model flag value when effort is passed via a separate flag or when family has fixed effort */
  modelId?: string;
  defaultEffort?: string;
  efforts: CliEffortOption[];
}

export interface CliModelCatalog {
  agentId: string;
  /** Detected default model label from the user's CLI config (e.g. 'Gemini Carbon (High)' or 'Claude-Opus-4.8') */
  cliDefaultModelLabel?: string;
  cliDefaultFamilyId?: string;
  cliDefaultEffort?: string;
  /** True when CLI takes a separate `--effort` / `-c` / `--variant` flag; false when effort is encoded in `resolvedModelId` */
  supportsSeparateEffortFlag: boolean;
  families: CliModelFamilyOption[];
  fetchedLive: boolean;
  updatedAt: string;
}

export interface CliSessionSummary {
  sessionId: string;
  agentId: string;
  title: string;
  preview: string;
  updatedAt: string;
  stepCount?: number;
  /** Display folder / repo alias label (never leaks private home prefix into HTML) */
  workspaceLabel?: string;
  /** Exact, ancestor/descendant, or unrelated to the active working directory */
  workdirRelation: 'exact' | 'related' | 'other';
  status?: 'active' | 'idle';
}

export interface CliSessionHistoryTurn {
  role: 'user' | 'assistant';
  text: string;
  thoughts?: string;
  attachedExcerpt?: string;
  attachedAnchor?: TextQuoteAnchor;
  attachedSectionHeading?: string;
  attachedFileUrl?: string;
  createdAt?: string;
}

export type NoteTheme = 'amber' | 'clean' | 'margin';

export interface DistillTemplate {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
}

export interface TextQuoteAnchor {
  /** Exact selected text fragment */
  exact: string;
  /** Up to 36 chars immediately preceding selection */
  prefix: string;
  /** Up to 36 chars immediately following selection */
  suffix: string;
  /** Optional CSS/ID hint of enclosing block (li, p, section#id, svg, etc.) */
  blockHint?: string;
}

export interface StickyNotePayload {
  id: string;
  /** Short badge text shown inline: e.g. '为啥排除 proto/fluent 能压 Metaspace' */
  badgeTitle: string;
  /** Full header title inside expanded sticky note card */
  cardTitle: string;
  /** Verified codebase source citation, e.g. 'starter/pom.xml:58-76 · ce5100a5a' */
  sourceBadge?: string;
  /** One-sentence takeaway HTML (.sn-lead) */
  leadHtml?: string;
  /** Main sticky note HTML body (lists, tables, pre.sn-diagram, .sn-talk, etc.) */
  bodyHtml: string;
  anchor: TextQuoteAnchor;
  agentId: string;
  /** CLI session/conversation ID for seamless `--resume` follow-up days later */
  sessionId?: string;
  /** Logical repo alias (no absolute path leak!) */
  repoAlias?: string;
  theme?: NoteTheme;
  createdAt: string;
  updatedAt: string;
}

export interface PinAgentConfig {
  version: number;
  port: number;
  host: string;
  defaultAgentId: string;
  defaultTheme: NoteTheme;
  defaultTemplateId: string;
  createBackupOnWrite: boolean;
  proxy: GlobalProxyConfig;
  agents: AgentProfile[];
  workspaces: WorkspaceAlias[];
  templates: DistillTemplate[];
}

export interface ChatImageAttachment {
  /** Display filename or label, e.g. '网页框选截图 1.png' or 'clipboard.png' */
  name?: string;
  /** Allowed image MIME types: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' */
  mimeType: string;
  /** Raw base64 string OR full `data:image/...;base64,...` Data URL */
  dataBase64: string;
  width?: number;
  height?: number;
}

export interface ChatTurnRequest {
  /** Unique chat dialog ID in the Side Panel so Bridge keeps ONE persistent CLI process alive across turns */
  dialogId?: string;
  agentId: string;
  prompt: string;
  /** Attached screenshots / images (pasted via Cmd+V, cropped from the HTML page, or uploaded/dropped) */
  images?: ChatImageAttachment[];
  /** Optional session override: 'off' | 'on' | 'auto' | 'custom' from drawer capsule toggle */
  proxyOverride?: AgentProxyMode;
  /** Optional per-session model family / model ID override selected in Side Panel */
  modelOverride?: string;
  /** Optional per-session reasoning effort override ('low' | 'medium' | 'high' | 'xhigh' | 'max') */
  effortOverride?: string;
  readOnly?: boolean;
  repoAliases?: string[];
  sessionId?: string;
  htmlContext?: {
    filePath?: string;
    pageTitle?: string;
    selectedText?: string;
    surroundingText?: string;
    sectionHeading?: string;
    anchor?: TextQuoteAnchor;
  };
}

export interface ContextUsageSnapshot {
  /** Active prompt + output tokens currently occupying the context window on the latest step */
  contextTokens: number;
  /** Uncached input tokens on the latest step */
  inputTokens: number;
  /** Cached prefix tokens read on the latest step */
  cacheReadTokens: number;
  /** Output tokens generated on the latest step */
  outputTokens: number;
  /** Thinking tokens on the latest step */
  thinkingTokens?: number;
  /** Model's maximum context window size (e.g. 1_000_000 for Gemini, 200_000 for Claude, 272_000 for Codex) */
  contextWindowLimit: number;
  /** 0..100 percentage of context window used */
  usagePercent: number;
  /** Model identifier used to infer contextWindowLimit */
  modelId?: string;
  /** True when this snapshot reflects a newly completed `/compact` checkpoint */
  compacted?: boolean;
  /** Previous context token count right before `/compact` ran */
  preCompactTokens?: number;
}

export function inferContextWindowLimit(agentId?: string, modelId?: string): number {
  const m = (modelId || '').toLowerCase();
  const a = (agentId || '').toLowerCase();
  if (m.includes('1m')) return 1_000_000;
  if (m.includes('claude') || m.includes('sonnet') || m.includes('opus') || m.includes('haiku')) {
    return 200_000;
  }
  if (
    m.includes('gemini') ||
    m.includes('neon') ||
    m.includes('carbon') ||
    m.includes('helium') ||
    m.includes('hydrogen') ||
    m.includes('argon')
  ) {
    return 1_000_000;
  }
  if (m.includes('gpt-5') || m.includes('codex') || m.startsWith('o3') || m.startsWith('o4')) {
    return 272_000;
  }
  if (a === 'agy' || a === 'gemini') return 1_000_000;
  if (a === 'codex') return 272_000;
  return 200_000;
}

export type ChatStreamEvent =
  | {
      type: 'meta';
      agentId: string;
      pid?: number;
      reusedProcess?: boolean;
      proxyActive: boolean;
      proxyDetail: string;
      commandPreview: string;
      resolvedModel?: string;
      resolvedEffort?: string;
    }
  | { type: 'session'; sessionId: string }
  | { type: 'usage'; usage: ContextUsageSnapshot }
  | { type: 'heartbeat'; elapsedSec: number }
  | { type: 'status'; label: string }
  | { type: 'thought'; delta: string; stepIndex?: number }
  | {
      type: 'tool';
      name: string;
      state?: 'start' | 'done';
      stepIndex?: number;
      summary?: string;
      output?: string;
      durationSec?: number;
    }
  | { type: 'raw'; stream: 'stdout' | 'stderr'; line: string }
  | {
      type: 'html_modified';
      filePath: string;
      backupPath?: string;
      locator?: HtmlModifiedLocator;
    }
  | { type: 'delta'; text: string }
  | { type: 'done'; fullText: string; sessionId?: string }
  | { type: 'error'; message: string };

export interface DistillNoteRequest {
  agentId: string;
  proxyOverride?: AgentProxyMode;
  templateId?: string;
  repoAliases?: string[];
  sessionId?: string;
  selectedText: string;
  question: string;
  answerMarkdown: string;
}

export interface DistilledNoteDraft {
  badgeTitle: string;
  cardTitle: string;
  sourceBadge?: string;
  leadHtml: string;
  bodyHtml: string;
}

export interface HtmlModifiedLocator {
  /** Sticky note ID newly added or modified by CLI (e.g. 'note-pa-acid-saga-tcc') */
  noteId?: string;
  /** Visible DOM element ID newly added or modified by CLI (excluding <style>/<script>/<defs>) */
  elementId?: string;
  /** Visible text quote anchor extracted from the modified HTML slice (supports DOM text & inline <svg>) */
  anchor?: TextQuoteAnchor;
  /** Nearest preceding section heading (`h1..h4`) */
  sectionHeading?: string;
  /** Approximate 1-indexed line number of the modification */
  approxLine?: number;
}

export interface SaveNoteToHtmlRequest {
  filePath: string;
  note: StickyNotePayload;
  theme?: NoteTheme;
  /** If true, updates an existing sticky note with `note.id` in place */
  mode?: 'insert' | 'update' | 'delete';
}

export const DEFAULT_NO_PROXY =
  'localhost,127.0.0.1,::1,.local,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16';

export const BUILTIN_TEMPLATES: DistillTemplate[] = [
  {
    id: 'codebase-vernacular',
    name: '源码铁证 · 极简高密度便签（推荐）',
    description: '一句话直觉破题 + 包名.类名:行号简短徽章 + 紧凑要点/对比表',
    systemPrompt: `你是一个顶级源码考证与技术写作专家。请把问答结论提炼为一张极简、高密度、大白话的 HTML 便签 JSON。
严格要求：
1. 严禁出现任何本机绝对路径（如 /Users/... 或 file:///...）！源码位置一律简写为「包名简写.类名:行号」（如 "gateway.config.WebSocketConfig:142-168"）或简短相对路径（如 "starter/pom.xml:58-76"），无源码依据则 sourceBadge 留空字符串。
2. 表达精炼克制：总字数精简紧凑，每条 <li> 控制在 1~2 行内直击要害，拒绝空话套话。
3. 输出必须是合法 JSON 对象，字段如下：
   - "badgeTitle": 14字以内的极简短标题（用于行内 📌 胶囊按钮，不要带 emoji）
   - "cardTitle": 便签展开卡片的完整问题标题（不要带 📌 前缀）
   - "sourceBadge": 简短源码位置（包名.类名:行号 或 模块/文件名:行号，严禁绝对路径！）
   - "leadHtml": 一句话直觉破题（支持 <code>、<strong> 标签及 $...$ 行内 LaTeX 公式，以 "💡 一句话破题：" 开头）
   - "bodyHtml": 结构化正文 HTML 片段，仅允许使用 <p>, <ul>, <ol>, <li>, <strong>, <code>, <pre class="sn-diagram">, <table class="sn-table"><thead><tbody><tr><th><td>, <div class="sn-talk"> 标签（数学公式可直接使用 $...$ 或 $$...$$ LaTeX 语法，系统会自动渲染为离线公式）。禁止输出 markdown 代码围栏！`
  },
  {
    id: 'paper-deep-dive',
    name: '论文 / 底层文档精读便签',
    description: '术语直觉翻译 + 前置背景补齐 + 推导步骤与边界条件',
    systemPrompt: `请将问答结论提炼为一张“论文与技术文档精读便签” JSON。
输出严格为 JSON 对象：
- "badgeTitle": 14字以内核心概念短标题
- "cardTitle": 完整追问标题
- "sourceBadge": 章节或参考文献出处（可选）
- "leadHtml": "💡 核心直觉：" 开头的一句话本质解释（可用 <code>/<strong>）
- "bodyHtml": 使用 <p>, <ul>, <li>, <code>, <pre class="sn-diagram"> 拆解背景、推导逻辑与边界条件。不要输出 markdown。`
  },
  {
    id: 'concise-qa',
    name: '极简问答折叠卡片',
    description: '保留原始关键结论与代码片段，精炼折叠',
    systemPrompt: `请将问答精炼为简洁清晰的 HTML 便签 JSON（字段：badgeTitle, cardTitle, sourceBadge, leadHtml, bodyHtml）。保持原汁原味的关键结论与代码引用，bodyHtml 仅用语义化 HTML 标签。`
  }
];

export const BUILTIN_AGENTS: AgentProfile[] = [
  {
    id: 'agy',
    name: 'Antigravity (agy)',
    command: 'agy',
    enabled: true,
    protocol: 'stream-json',
    proxyMode: 'auto',
    readOnlyDefault: true
  },
  {
    id: 'claude',
    name: 'Claude Code (cc)',
    command: 'claude',
    enabled: true,
    protocol: 'stream-json',
    proxyMode: 'off',
    readOnlyDefault: true
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    enabled: true,
    protocol: 'stream-json',
    proxyMode: 'off',
    readOnlyDefault: true
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    command: 'gemini',
    enabled: true,
    protocol: 'stream-json',
    proxyMode: 'auto',
    readOnlyDefault: true
  },
  {
    id: 'codex',
    name: 'OpenAI Codex',
    command: 'codex',
    enabled: true,
    protocol: 'stream-json',
    proxyMode: 'auto',
    readOnlyDefault: true
  }
];

export function createDefaultConfig(): PinAgentConfig {
  return {
    version: 1,
    port: 17321,
    host: '127.0.0.1',
    defaultAgentId: 'agy',
    defaultTheme: 'amber',
    defaultTemplateId: 'codebase-vernacular',
    createBackupOnWrite: true,
    proxy: {
      mode: 'url',
      httpProxy: 'http://127.0.0.1:7890',
      socksProxy: '',
      shellInit: 'proxy_on',
      noProxy: DEFAULT_NO_PROXY,
      probeTimeoutMs: 600
    },
    agents: structuredClone(BUILTIN_AGENTS),
    workspaces: [],
    templates: structuredClone(BUILTIN_TEMPLATES)
  };
}
