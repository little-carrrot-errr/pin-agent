import {
  HTML_DIR_WORKSPACE_ALIAS,
  inferContextWindowLimit,
  type AgentProxyMode,
  type ChatImageAttachment,
  type ChatStreamEvent,
  type ChatTurnRequest,
  type CliEffortOption,
  type CliModelCatalog,
  type CliModelFamilyOption,
  type CliSessionHistoryTurn,
  type CliSessionSummary,
  type ContextUsageSnapshot,
  type DistilledNoteDraft,
  type HtmlModifiedLocator,
  type NoteTheme,
  type PinAgentConfig,
  type StickyNotePayload,
  type TextQuoteAnchor
} from '@pin-agent/shared';
import type { ActivePageSelectionContext, CapturedScreenshotPayload } from './background.js';

interface StagedImageItem {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  width?: number;
  height?: number;
}

interface TraceStep {
  kind: 'status' | 'tool';
  label: string;
  done: boolean;
  detail?: string;
}

type TimelineSegment =
  | {
      id: string;
      kind: 'thought';
      text: string;
      stepIndex?: number;
      durationSec?: number;
      done: boolean;
      open?: boolean;
    }
  | {
      id: string;
      kind: 'tool';
      toolName: string;
      stepIndex?: number;
      summary?: string;
      output?: string;
      durationSec?: number;
      done: boolean;
      open?: boolean;
    }
  | {
      id: string;
      kind: 'text';
      markdown: string;
    };

interface HtmlEditRecord {
  filePath: string;
  backupPath?: string;
  undone?: boolean;
  locator?: HtmlModifiedLocator;
}

interface TurnItem {
  id: string;
  role: 'user' | 'assistant';
  questionForTurn?: string;
  retryPayload?: ChatTurnRequest;
  htmlEdit?: HtmlEditRecord;
  ranInReadOnly?: boolean;
  attachedExcerpt?: string;
  attachedAnchor?: TextQuoteAnchor;
  attachedNoteId?: string;
  attachedSectionHeading?: string;
  attachedFileUrl?: string;
  attachedImages?: StagedImageItem[];
  text: string;
  thoughts: string;
  steps: TraceStep[];
  segments?: TimelineSegment[];
  waitingHint?: string;
  pendingThoughtDurationSec?: number;
  elapsedSec?: number;
  streaming?: boolean;
  error?: string;
}

interface ConversationThread {
  threadId: string;
  dialogId: string;
  agentId: string;
  sessionId?: string;
  contextUsage?: ContextUsageSnapshot;
  title: string;
  workspaceAlias: string;
  editingNoteId?: string;
  followupTitle?: string;
  turns: TurnItem[];
  streaming: boolean;
  updatedAt: number;
}

interface PerAgentModelPref {
  modelOverride: string;
  effortOverride: string;
}

interface PersistedMultiThreadsSnapshot {
  activeThreadId: string;
  selectedAgentId: string;
  proxyOverride: AgentProxyMode;
  selectedRepoAlias: string;
  readOnlyMode: boolean;
  targetFileUrl?: string;
  targetPageTitle?: string;
  targetSectionHeading?: string;
  activeAnchor?: TextQuoteAnchor | null;
  threads: ConversationThread[];
  updatedAt: number;
}

const MULTI_THREADS_STORAGE_KEY = 'pinAgentMultiThreadsState';
const LEGACY_DIALOG_STORAGE_KEY = 'pinAgentActiveDialogState';

const tabChat = document.getElementById('tabChat') as HTMLButtonElement;
const tabThreads = document.getElementById('tabThreads') as HTMLButtonElement;
const threadsStreamBadge = document.getElementById('threadsStreamBadge') as HTMLSpanElement;
const tabLogs = document.getElementById('tabLogs') as HTMLButtonElement;
const connDot = document.getElementById('connDot') as HTMLSpanElement;
const connText = document.getElementById('connText') as HTMLSpanElement;

const btnHistory = document.getElementById('btnHistory') as HTMLButtonElement;
const btnPicker = document.getElementById('btnPicker') as HTMLButtonElement;
const btnTopShot = document.getElementById('btnTopShot') as HTMLButtonElement;
const btnNewChat = document.getElementById('btnNewChat') as HTMLButtonElement;
const btnTheme = document.getElementById('btnTheme') as HTMLButtonElement;
const btnSettings = document.getElementById('btnSettings') as HTMLButtonElement;

const chatStage = document.getElementById('chatStage') as HTMLDivElement;
const chatView = document.getElementById('chatView') as HTMLElement;
const btnScrollBottom = document.getElementById('btnScrollBottom') as HTMLButtonElement;

const threadsView = document.getElementById('threadsView') as HTMLElement;
const threadsSearchInput = document.getElementById('threadsSearchInput') as HTMLInputElement;
const btnThreadsRefresh = document.getElementById('btnThreadsRefresh') as HTMLButtonElement;
const btnScopeCurrentDir = document.getElementById('btnScopeCurrentDir') as HTMLButtonElement;
const btnScopeAllDirs = document.getElementById('btnScopeAllDirs') as HTMLButtonElement;
const btnThreadsNewChat = document.getElementById('btnThreadsNewChat') as HTMLButtonElement;
const threadsScroll = document.getElementById('threadsScroll') as HTMLDivElement;

const logView = document.getElementById('logView') as HTMLElement;
const logStream = document.getElementById('logStream') as HTMLDivElement;
const fltLogAll = document.getElementById('fltLogAll') as HTMLButtonElement;
const fltLogErr = document.getElementById('fltLogErr') as HTMLButtonElement;
const fltLogTool = document.getElementById('fltLogTool') as HTMLButtonElement;
const btnCopyDiag = document.getElementById('btnCopyDiag') as HTMLButtonElement;
const btnDownloadDiag = document.getElementById('btnDownloadDiag') as HTMLButtonElement;
const btnClearLogs = document.getElementById('btnClearLogs') as HTMLButtonElement;
const menuPopover = document.getElementById('menuPopover') as HTMLDivElement;

const composerBox = document.querySelector('.composer') as HTMLDivElement;
const chipsTray = document.getElementById('chipsTray') as HTMLDivElement;
const promptInput = document.getElementById('promptInput') as HTMLTextAreaElement;
const imgFileInput = document.getElementById('imgFileInput') as HTMLInputElement;

const trigAgent = document.getElementById('trigAgent') as HTMLButtonElement;
const lblAgent = document.getElementById('lblAgent') as HTMLSpanElement;
const trigModel = document.getElementById('trigModel') as HTMLButtonElement;
const lblModel = document.getElementById('lblModel') as HTMLSpanElement;
const trigEffort = document.getElementById('trigEffort') as HTMLButtonElement;
const lblEffort = document.getElementById('lblEffort') as HTMLSpanElement;
const trigProxy = document.getElementById('trigProxy') as HTMLButtonElement;
const lblProxy = document.getElementById('lblProxy') as HTMLSpanElement;
const trigRepo = document.getElementById('trigRepo') as HTMLButtonElement;
const lblRepo = document.getElementById('lblRepo') as HTMLSpanElement;
const trigLock = document.getElementById('trigLock') as HTMLButtonElement;
const trigContext = document.getElementById('trigContext') as HTMLButtonElement;
const lblContext = document.getElementById('lblContext') as HTMLSpanElement;
const ctxRingFill = document.getElementById('ctxRingFill') as unknown as SVGCircleElement;
const btnCropShot = document.getElementById('btnCropShot') as HTMLButtonElement;
const btnUploadImg = document.getElementById('btnUploadImg') as HTMLButtonElement;
const btnSend = document.getElementById('btnSend') as HTMLButtonElement;

const imgLightbox = document.getElementById('imgLightbox') as HTMLDivElement;
const imgLightboxPreview = document.getElementById('imgLightboxPreview') as HTMLImageElement;

const sheetMask = document.getElementById('sheetMask') as HTMLDivElement;
const distillStatus = document.getElementById('distillStatus') as HTMLSpanElement;
const btnCloseSheet = document.getElementById('btnCloseSheet') as HTMLButtonElement;
const btnCancelSheet = document.getElementById('btnCancelSheet') as HTMLButtonElement;
const btnConfirmPin = document.getElementById('btnConfirmPin') as HTMLButtonElement;
const draftBadgeTitle = document.getElementById('draftBadgeTitle') as HTMLInputElement;
const draftTheme = document.getElementById('draftTheme') as HTMLSelectElement;
const draftCardTitle = document.getElementById('draftCardTitle') as HTMLInputElement;
const draftSource = document.getElementById('draftSource') as HTMLInputElement;
const draftLead = document.getElementById('draftLead') as HTMLInputElement;
const draftBody = document.getElementById('draftBody') as HTMLTextAreaElement;

let config: PinAgentConfig | null = null;
let bridgeOnline = false;
let serverBridgeVersion = '';
let detectedMap = new Map<string, boolean>();
let modelCatalogByAgent = new Map<string, CliModelCatalog>();
let perAgentModelPrefs: Record<string, PerAgentModelPref> = {};

function newUid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

// ============================================================================
// Concurrent Multi-Conversation Thread Store (Zero stream loss when switching!)
// ============================================================================
const threadsById = new Map<string, ConversationThread>();
const streamAbortsByThreadId = new Map<string, AbortController>();
let activeThreadId = '';

let selectedAgentId = 'agy';
let selectedModelOverride = 'default';
let selectedEffortOverride = 'default';
let proxyOverride: AgentProxyMode = 'auto';
let selectedRepoAlias = '';
let readOnlyMode = true;
let hasExplicitReadOnlyPref = false;
let includeAllDirsInHistory = false;
let activeMainTab: 'chat' | 'threads' | 'logs' = 'chat';
let logFilter: 'all' | 'err' | 'tool' = 'all';

let cachedRemoteSessions: CliSessionSummary[] = [];
let cachedActiveWorkdirLabel = '';
let loadingRemoteSessions = false;

let targetTabId: number | undefined;
let targetFileUrl = '';
let targetPageTitle = '';
let targetSectionHeading = '';
let targetSurroundingText = '';
let activeAnchor: TextQuoteAnchor | null = null;
let lastInferredCropAnchor: TextQuoteAnchor | null = null;
let stagedImages: StagedImageItem[] = [];

const MAX_STAGED_IMAGES = 4;

let cliLogs: { cls: string; text: string }[] = [];
let persistTimer: number | null = null;

// Smart Sticky-Bottom Scroll State
let isPinnedToBottom = true;
let programmaticScrollInFlight = false;

const PROXY_LABELS: Record<AgentProxyMode, string> = {
  auto: '智能代理',
  on: '开启代理',
  off: '直连',
  custom: '独立代理'
};

const ICON_SPARKLES = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4M22 5h-4"/></svg>`;
const ICON_FILE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`;
const ICON_TERMINAL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><polyline points="7 9 10 12 7 15"/><line x1="12" y1="15" x2="16" y2="15"/></svg>`;
const ICON_BRANCH_SEARCH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 6h7M8.5 18h7M6 8.5v7"/></svg>`;
const ICON_EDIT_PEN = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;
const ICON_CHEVRON_RIGHT = `<svg class="tl-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>`;
const LOCATE_PIN_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/></svg>`;
const SEND_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`;
const STOP_ICON = `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>`;
const LOCK_CLOSED_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
const EDIT_HTML_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;

// ============================================================================
// Client-Side Path Compactor (Compacts `/Users/...` & `file:///...` to `pkg.Class:line` live!)
// ============================================================================

function compactDisplaySourceRef(rawInput: string): string {
  let raw = rawInput.trim();
  if (!raw) return '';

  let lineSuffix = '';
  const hashLine = raw.match(/#L(\d+)(?:-L?(\d+))?$/i);
  if (hashLine) {
    lineSuffix = hashLine[2] ? `:${hashLine[1]}-${hashLine[2]}` : `:${hashLine[1]}`;
    raw = raw.slice(0, hashLine.index);
  } else {
    const colonLine = raw.match(/:(\d+(?:-\d+)?)(?::\d+)?$/);
    if (colonLine) {
      lineSuffix = `:${colonLine[1]}`;
      raw = raw.slice(0, colonLine.index);
    }
  }

  if (raw.startsWith('file://')) {
    try {
      raw = decodeURIComponent(new URL(raw).pathname);
    } catch {
      raw = raw.replace(/^file:\/\//i, '');
    }
  }

  let norm = raw.replace(/\\/g, '/').trim();
  norm = norm
    .replace(
      /^\/(?:Users|home)\/[^/]+\/(?:(?:projects|repos|workspace|workspaces|code|src|git|dev|work|Documents|Desktop)\/[^/]+\/)?/i,
      ''
    )
    .replace(/^[a-zA-Z]:\/Users\/[^/]+\/(?:[^/]+\/)?/i, '');

  const jvmMatch = norm.match(
    /(?:^|\/)src\/(?:main|test)\/(?:java|kotlin|scala|groovy)\/(.+)\/([^/]+)\.(java|kt|scala|groovy)$/i
  );
  if (jvmMatch) {
    const pkgParts = jvmMatch[1].split('/').filter(Boolean);
    const className = jvmMatch[2];
    let concise = pkgParts;
    if (pkgParts.length >= 4 && /^(?:com|org|net|cn|io)$/i.test(pkgParts[0])) {
      concise = pkgParts.slice(2);
    }
    if (concise.length > 3) concise = concise.slice(-2);
    return `${concise.length ? concise.join('.') + '.' : ''}${className}${lineSuffix}`;
  }

  const segs = norm.replace(/^\/+/, '').split('/').filter(Boolean);
  if (segs.length > 3) {
    const trimmed = segs[0] === 'packages' || segs[0] === 'apps' ? segs.slice(1) : segs;
    return `${(trimmed.length > 3 ? trimmed.slice(-3) : trimmed).join('/')}${lineSuffix}`;
  }
  return `${segs.join('/')}${lineSuffix}`;
}

function compactDisplayPathsInText(text: string): string {
  if (!text) return text;
  let out = text.replace(/\[([^\]]+)\]\((file:\/\/[^)\s]+)\)/g, (_m, label: string, uri: string) => {
    const compacted = compactDisplaySourceRef(uri);
    if (!/:\d+/.test(compacted)) {
      const lm = label.match(/:(\d+(?:-\d+)?)$/);
      if (lm) return `\`${compacted}:${lm[1]}\``;
    }
    return `\`${compacted}\``;
  });
  out = out.replace(/file:\/\/\/[^\s)`"<>'\]]+/g, (u) => compactDisplaySourceRef(u));
  out = out.replace(
    /(?<![A-Za-z0-9_:/])(\/(?:Users|home|private\/var)\/[^\s)`"<>'\]:]+(?:#L\d+(?:-L?\d+)?|:\d+(?:-\d+)?)?)/g,
    (m) => compactDisplaySourceRef(m)
  );
  return out;
}

// ============================================================================
// Thread Lifecycle Helpers
// ============================================================================

function createBlankThread(opts?: {
  agentId?: string;
  sessionId?: string;
  title?: string;
  workspaceAlias?: string;
  editingNoteId?: string;
  followupTitle?: string;
}): ConversationThread {
  const thread: ConversationThread = {
    threadId: newUid('thr'),
    dialogId: newUid('dlg'),
    agentId: opts?.agentId || selectedAgentId,
    sessionId: opts?.sessionId,
    title: opts?.title || '新对话',
    workspaceAlias: opts?.workspaceAlias !== undefined ? opts.workspaceAlias : selectedRepoAlias,
    editingNoteId: opts?.editingNoteId,
    followupTitle: opts?.followupTitle,
    turns: [],
    streaming: false,
    updatedAt: Date.now()
  };
  threadsById.set(thread.threadId, thread);
  return thread;
}

function getActiveThread(): ConversationThread {
  const hit = threadsById.get(activeThreadId);
  if (hit) return hit;
  const first = threadsById.values().next().value as ConversationThread | undefined;
  if (first) {
    activeThreadId = first.threadId;
    return first;
  }
  const created = createBlankThread();
  activeThreadId = created.threadId;
  return created;
}

function countStreamingThreads(): number {
  let n = 0;
  for (const thr of threadsById.values()) {
    if (thr.streaming) n++;
  }
  return n;
}

function updateStreamingBadgesAndSendButton(): void {
  const cur = getActiveThread();
  btnSend.classList.toggle('stop', cur.streaming);
  btnSend.title = cur.streaming ? '停止当前对话生成' : '发送 (Enter)';
  btnSend.innerHTML = cur.streaming ? STOP_ICON : SEND_ICON;

  const totalStreaming = countStreamingThreads();
  if (totalStreaming > 0) {
    threadsStreamBadge.style.display = 'inline-flex';
    threadsStreamBadge.textContent = `${totalStreaming} ⟳`;
  } else {
    threadsStreamBadge.style.display = 'none';
  }
}

function switchToMainTab(tab: 'chat' | 'threads' | 'logs'): void {
  activeMainTab = tab;
  tabChat.classList.toggle('active', tab === 'chat');
  tabThreads.classList.toggle('active', tab === 'threads');
  tabLogs.classList.toggle('active', tab === 'logs');

  chatStage.classList.toggle('hidden', tab !== 'chat');
  threadsView.classList.toggle('active', tab === 'threads');
  logView.classList.toggle('active', tab === 'logs');

  if (tab === 'chat') {
    syncScrollBottomButtonVisibility();
  } else if (tab === 'threads') {
    renderThreadsListView();
    void fetchRemoteCliSessionsList(false);
  } else if (tab === 'logs') {
    renderLogs();
  }
}

function switchActiveThread(threadId: string, switchToChatView = true): void {
  const target = threadsById.get(threadId);
  if (!target) return;
  activeThreadId = target.threadId;

  if (target.agentId && target.agentId !== selectedAgentId) {
    selectedAgentId = target.agentId;
    loadSavedModelPrefForCurrentAgent();
    void refreshModelCatalogForCurrentAgent(false);
  }
  if (target.workspaceAlias !== undefined && target.workspaceAlias !== '') {
    selectedRepoAlias = target.workspaceAlias;
  }
  if (target.sessionId && !target.contextUsage && bridgeOnline) {
    void hydrateThreadContextUsageIfMissing(target);
  }

  connText.textContent = target.streaming
    ? '流式输出中...'
    : target.sessionId
      ? `续聊 #${target.sessionId.slice(0, 6)}`
      : '已就绪';

  syncPillLabels();
  updateStreamingBadgesAndSendButton();
  schedulePersistDialogState(true);

  if (switchToChatView) {
    switchToMainTab('chat');
  }
  renderFullTimeline(true);
  if (activeMainTab === 'threads') {
    renderThreadsListView();
  }
}

// ============================================================================
// Smart Sticky-Bottom Scroll Controller
// ============================================================================

function computeDistanceFromBottom(): number {
  return Math.max(0, chatView.scrollHeight - chatView.scrollTop - chatView.clientHeight);
}

function syncScrollBottomButtonVisibility(): void {
  const dist = computeDistanceFromBottom();
  btnScrollBottom.classList.toggle('visible', dist > 72);
}

chatView.addEventListener(
  'scroll',
  () => {
    if (programmaticScrollInFlight) return;
    const dist = computeDistanceFromBottom();
    isPinnedToBottom = dist <= 48;
    btnScrollBottom.classList.toggle('visible', dist > 72);
  },
  { passive: true }
);

chatView.addEventListener(
  'wheel',
  (e) => {
    if (e.deltaY < -2) {
      isPinnedToBottom = false;
      syncScrollBottomButtonVisibility();
    }
  },
  { passive: true }
);

btnScrollBottom.addEventListener('click', () => {
  isPinnedToBottom = true;
  btnScrollBottom.classList.remove('visible');
  chatView.scrollTo({ top: chatView.scrollHeight, behavior: 'smooth' });
});

function maybeAutoScrollChat(force = false): void {
  if (activeMainTab !== 'chat') return;
  if (force || isPinnedToBottom) {
    isPinnedToBottom = true;
    programmaticScrollInFlight = true;
    chatView.scrollTop = chatView.scrollHeight;
    btnScrollBottom.classList.remove('visible');
    requestAnimationFrame(() => {
      programmaticScrollInFlight = false;
    });
  } else {
    syncScrollBottomButtonVisibility();
  }
}

chatView.addEventListener('click', (e) => {
  const target = (e.target as HTMLElement | null)?.closest('.code-copy-btn') as HTMLButtonElement | null;
  if (!target) return;
  const codeEl = target.closest('.code-card')?.querySelector('pre code');
  if (!codeEl) return;
  void navigator.clipboard.writeText(codeEl.textContent || '');
  target.textContent = '已复制';
  setTimeout(() => {
    target.textContent = '复制';
  }, 1300);
});

function ensureTurnSegments(t: TurnItem): TimelineSegment[] {
  if (!t.id) t.id = newUid('turn');
  if (Array.isArray(t.segments) && t.segments.length > 0) {
    return t.segments;
  }
  const segs: TimelineSegment[] = [];
  if (t.thoughts && t.thoughts.trim()) {
    segs.push({
      id: newUid('seg'),
      kind: 'thought',
      text: t.thoughts.trim(),
      done: !t.streaming,
      open: false
    });
  }
  for (const s of t.steps || []) {
    if (s.kind === 'tool') {
      const [namePart, ...rest] = s.label.split(' · ');
      segs.push({
        id: newUid('seg'),
        kind: 'tool',
        toolName: namePart || 'tool',
        summary: rest.join(' · ') || undefined,
        output: s.detail,
        done: s.done,
        open: false
      });
    }
  }
  if (t.text && t.text.trim()) {
    segs.push({
      id: newUid('seg'),
      kind: 'text',
      markdown: t.text
    });
  }
  t.segments = segs;
  return segs;
}

// ============================================================================
// Initialization & Persistence
// ============================================================================

async function init(): Promise<void> {
  const stored = await chrome.storage.local.get([
    'uiTheme',
    'lastRepoAlias',
    'userReadOnlyPref',
    'perAgentModelPrefs',
    MULTI_THREADS_STORAGE_KEY,
    LEGACY_DIALOG_STORAGE_KEY
  ]);
  document.documentElement.dataset.theme = stored.uiTheme === 'dark' ? 'dark' : 'light';
  if (stored.lastRepoAlias) selectedRepoAlias = String(stored.lastRepoAlias);
  if (typeof stored.userReadOnlyPref === 'boolean') {
    readOnlyMode = stored.userReadOnlyPref;
    hasExplicitReadOnlyPref = true;
  }
  if (stored.perAgentModelPrefs && typeof stored.perAgentModelPrefs === 'object') {
    perAgentModelPrefs = stored.perAgentModelPrefs as Record<string, PerAgentModelPref>;
  }

  let savedTimestamp = 0;
  const multiSaved = stored[MULTI_THREADS_STORAGE_KEY] as PersistedMultiThreadsSnapshot | undefined;
  if (multiSaved && Array.isArray(multiSaved.threads) && multiSaved.threads.length > 0) {
    savedTimestamp = multiSaved.updatedAt || 0;
    selectedAgentId = multiSaved.selectedAgentId || selectedAgentId;
    proxyOverride = multiSaved.proxyOverride || proxyOverride;
    if (multiSaved.selectedRepoAlias !== undefined) {
      selectedRepoAlias = multiSaved.selectedRepoAlias;
    }
    if (typeof multiSaved.readOnlyMode === 'boolean') {
      readOnlyMode = multiSaved.readOnlyMode;
      hasExplicitReadOnlyPref = true;
    }
    targetFileUrl = multiSaved.targetFileUrl || '';
    targetPageTitle = multiSaved.targetPageTitle || '';
    targetSectionHeading = multiSaved.targetSectionHeading || '';
    activeAnchor = multiSaved.activeAnchor || null;

    for (const rawThr of multiSaved.threads) {
      rawThr.turns = (rawThr.turns || []).map((t) => {
        if (!t.id) t.id = newUid('turn');
        if (t.role === 'assistant') ensureTurnSegments(t);
        return t;
      });
      threadsById.set(rawThr.threadId, rawThr);
    }
    activeThreadId = threadsById.has(multiSaved.activeThreadId)
      ? multiSaved.activeThreadId
      : multiSaved.threads[0].threadId;
  } else if (stored[LEGACY_DIALOG_STORAGE_KEY]) {
    // Smooth upgrade migration from v0.5 single-dialog storage
    const leg = stored[LEGACY_DIALOG_STORAGE_KEY] as any;
    savedTimestamp = leg.updatedAt || 0;
    selectedAgentId = leg.selectedAgentId || selectedAgentId;
    proxyOverride = leg.proxyOverride || proxyOverride;
    if (leg.selectedRepoAlias !== undefined) selectedRepoAlias = leg.selectedRepoAlias;
    if (typeof leg.readOnlyMode === 'boolean') {
      readOnlyMode = leg.readOnlyMode;
      hasExplicitReadOnlyPref = true;
    }
    activeAnchor = leg.activeAnchor || null;
    const migratedTurns = (Array.isArray(leg.turns) ? leg.turns : []).map((t: TurnItem) => {
      if (!t.id) t.id = newUid('turn');
      if (t.role === 'assistant') ensureTurnSegments(t);
      return t;
    });
    const lastTurn = migratedTurns[migratedTurns.length - 1];
    const thr: ConversationThread = {
      threadId: newUid('thr'),
      dialogId: leg.dialogId || newUid('dlg'),
      agentId: selectedAgentId,
      sessionId: leg.sessionId,
      title: leg.resumedSessionTitle || migratedTurns.find((x: TurnItem) => x.role === 'user')?.text?.slice(0, 48) || '对话',
      workspaceAlias: selectedRepoAlias,
      editingNoteId: leg.editingNoteId,
      followupTitle: leg.followupTitle,
      turns: migratedTurns,
      streaming: Boolean(lastTurn?.role === 'assistant' && lastTurn?.streaming),
      updatedAt: savedTimestamp || Date.now()
    };
    threadsById.set(thr.threadId, thr);
    activeThreadId = thr.threadId;
  } else {
    const initial = createBlankThread();
    activeThreadId = initial.threadId;
  }

  loadSavedModelPrefForCurrentAgent();
  await syncActiveTab(true);
  await loadConfigFromBridge();
  await refreshModelCatalogForCurrentAgent(false);

  const ctxRes = await chrome.runtime.sendMessage({ type: 'ext:getLatestContext' });
  if (ctxRes?.ok && ctxRes.context) {
    const incoming = ctxRes.context as ActivePageSelectionContext;
    if (
      incoming.followup ||
      !savedTimestamp ||
      (incoming.updatedAt && incoming.updatedAt > savedTimestamp)
    ) {
      applyIncomingContext(incoming);
    }
  }

  const queuedShots = await chrome.runtime
    .sendMessage({ type: 'ext:drainPendingScreenshots' })
    .catch(() => null);
  if (Array.isArray(queuedShots?.screenshots)) {
    for (const shot of queuedShots.screenshots as CapturedScreenshotPayload[]) {
      addStagedImage({
        id: shot.id,
        name: shot.name,
        mimeType: shot.mimeType,
        dataUrl: shot.dataUrl,
        width: shot.width,
        height: shot.height
      });
    }
  }

  syncPillLabels();
  updateStreamingBadgesAndSendButton();
  renderFullTimeline(true);

  // Re-attach ALL threads that were streaming in the background while Side Panel was collapsed!
  if (bridgeOnline) {
    void reattachAllActiveBridgeStreams();
    const cur = getActiveThread();
    if (cur.sessionId && !cur.contextUsage) {
      void hydrateThreadContextUsageIfMissing(cur);
    }
  }
}

async function hydrateThreadContextUsageIfMissing(thread: ConversationThread): Promise<void> {
  if (!thread.sessionId || thread.contextUsage) return;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'bridge:getSessionMessages',
      agentId: thread.agentId,
      sessionId: thread.sessionId
    });
    if (res?.ok && res.latestUsage) {
      thread.contextUsage = res.latestUsage as ContextUsageSnapshot;
      if (activeThreadId === thread.threadId) {
        syncPillLabels();
      }
      schedulePersistDialogState(false);
    }
  } catch {
    // ignore
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    void flushDialogStateNow();
  }
});
window.addEventListener('pagehide', () => {
  void flushDialogStateNow();
});

async function compactImageForStorage(img: StagedImageItem): Promise<StagedImageItem> {
  if (!img.dataUrl || img.dataUrl.length <= 65_000) return img;
  try {
    const el = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('decode error'));
      i.src = img.dataUrl;
    });
    const maxThumb = 220;
    const w = el.naturalWidth || el.width || maxThumb;
    const h = el.naturalHeight || el.height || maxThumb;
    const scale = Math.min(1, maxThumb / Math.max(w, h, 1));
    const outW = Math.max(1, Math.round(w * scale));
    const outH = Math.max(1, Math.round(h * scale));
    const c = document.createElement('canvas');
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext('2d');
    if (!ctx) return img;
    ctx.drawImage(el, 0, 0, outW, outH);
    return {
      ...img,
      mimeType: 'image/jpeg',
      dataUrl: c.toDataURL('image/jpeg', 0.76)
    };
  } catch {
    return { ...img, dataUrl: img.dataUrl.slice(0, 65_000) };
  }
}

async function flushDialogStateNow(): Promise<void> {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    const sortedThreads = Array.from(threadsById.values())
      .filter((thr) => thr.threadId === activeThreadId || thr.turns.length > 0 || thr.sessionId || thr.streaming)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 14);

    const compactThreads: ConversationThread[] = await Promise.all(
      sortedThreads.map(async (thr) => ({
        ...thr,
        turns: await Promise.all(
          thr.turns.slice(-36).map(async (t) => ({
            ...t,
            retryPayload: t.retryPayload ? { ...t.retryPayload, images: undefined } : undefined,
            attachedImages: t.attachedImages
              ? await Promise.all(t.attachedImages.map((im) => compactImageForStorage(im)))
              : undefined
          }))
        )
      }))
    );

    const snapshot: PersistedMultiThreadsSnapshot = {
      activeThreadId,
      selectedAgentId,
      proxyOverride,
      selectedRepoAlias,
      readOnlyMode,
      targetFileUrl,
      targetPageTitle,
      targetSectionHeading,
      activeAnchor,
      threads: compactThreads,
      updatedAt: Date.now()
    };
    await chrome.storage.local.set({ [MULTI_THREADS_STORAGE_KEY]: snapshot });
  } catch {
    // ignore
  }
}

function schedulePersistDialogState(immediate = false): void {
  if (immediate) {
    void flushDialogStateNow();
    return;
  }
  if (persistTimer !== null) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    void flushDialogStateNow();
  }, 420);
}

// ============================================================================
// Full-Height CLI Conversation List & Multi-Stream Switcher (`#threadsView`)
// ============================================================================

async function fetchRemoteCliSessionsList(forceSpinner = false): Promise<void> {
  if (!bridgeOnline) return;
  loadingRemoteSessions = true;
  if (forceSpinner && activeMainTab === 'threads') {
    renderThreadsListView();
  }
  try {
    await syncActiveTab(false);
    const res = await chrome.runtime.sendMessage({
      type: 'bridge:listSessions',
      agentId: selectedAgentId,
      workspaceAlias: selectedRepoAlias,
      htmlFilePath: targetFileUrl,
      includeAllDirs: includeAllDirsInHistory
    });
    if (res?.ok) {
      cachedRemoteSessions = Array.isArray(res.sessions)
        ? (res.sessions as CliSessionSummary[])
        : [];
      cachedActiveWorkdirLabel = String(res.activeWorkdirLabel || '');
    }
  } catch {
    // ignore
  } finally {
    loadingRemoteSessions = false;
    if (activeMainTab === 'threads') {
      renderThreadsListView();
    }
  }
}

async function openOrSwitchToCliSession(summary: CliSessionSummary): Promise<void> {
  // 1. Check if this CLI session is ALREADY open in `threadsById` (maybe even streaming live!) -> 0ms instant switch!
  for (const existing of threadsById.values()) {
    if (existing.agentId === summary.agentId && existing.sessionId === summary.sessionId) {
      switchActiveThread(existing.threadId, true);
      promptInput.focus();
      return;
    }
  }

  // 2. Otherwise create a new dedicated ConversationThread for this historical CLI session (NEVER touches or aborts any other streaming thread!)
  const newThr = createBlankThread({
    agentId: summary.agentId,
    sessionId: summary.sessionId,
    title: summary.title,
    workspaceAlias: selectedRepoAlias
  });
  switchActiveThread(newThr.threadId, true);
  connText.textContent = `加载会话 #${summary.sessionId.slice(0, 6)}...`;

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'bridge:getSessionMessages',
      agentId: summary.agentId,
      sessionId: summary.sessionId
    });
    if (res?.latestUsage) {
      newThr.contextUsage = res.latestUsage as ContextUsageSnapshot;
    }
    const historyTurns = Array.isArray(res?.turns)
      ? (res.turns as CliSessionHistoryTurn[])
      : [];

    newThr.turns = historyTurns.map((ht) => {
      const turn: TurnItem = {
        id: newUid('turn'),
        role: ht.role,
        text: compactDisplayPathsInText(ht.text),
        thoughts: ht.thoughts || '',
        attachedExcerpt: ht.attachedExcerpt,
        attachedAnchor: ht.attachedAnchor,
        attachedSectionHeading: ht.attachedSectionHeading,
        attachedFileUrl: ht.attachedFileUrl,
        ranInReadOnly: readOnlyMode,
        steps: []
      };
      if (turn.role === 'assistant') ensureTurnSegments(turn);
      return turn;
    });
  } catch {
    newThr.turns = [];
  }

  connText.textContent = `续聊 #${summary.sessionId.slice(0, 6)}`;
  appendLog('meta', `已打开 [${summary.agentId}] 对话: ${summary.title} (session=${summary.sessionId})`);
  schedulePersistDialogState(true);
  if (activeThreadId === newThr.threadId) {
    renderFullTimeline(true);
    promptInput.focus();
  }
}

function closeOpenThreadTab(threadId: string): void {
  const thr = threadsById.get(threadId);
  if (!thr) return;
  if (thr.streaming) {
    if (!confirm('该对话正在后台流式输出中，确定要停止生成并关闭此标签吗？')) {
      return;
    }
    chrome.runtime
      .sendMessage({ type: 'bridge:abortDialog', dialogId: thr.dialogId })
      .catch(() => {});
    streamAbortsByThreadId.get(threadId)?.abort();
  }
  chrome.runtime
    .sendMessage({ type: 'bridge:closeDialog', dialogId: thr.dialogId })
    .catch(() => {});
  threadsById.delete(threadId);

  if (activeThreadId === threadId) {
    const next = Array.from(threadsById.values()).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (next) {
      switchActiveThread(next.threadId, false);
    } else {
      const blank = createBlankThread();
      switchActiveThread(blank.threadId, false);
    }
  }
  updateStreamingBadgesAndSendButton();
  schedulePersistDialogState(true);
  renderThreadsListView();
}

function renderThreadsListView(): void {
  const kw = threadsSearchInput.value.trim().toLowerCase();
  threadsScroll.innerHTML = '';

  btnScopeCurrentDir.classList.toggle('active', !includeAllDirsInHistory);
  btnScopeAllDirs.classList.toggle('active', includeAllDirsInHistory);

  // 1. Open / Active / Streaming Threads Section
  const openThreads = Array.from(threadsById.values())
    .filter((thr) => thr.turns.length > 0 || thr.streaming || thr.sessionId || thr.threadId === activeThreadId)
    .filter((thr) => {
      if (!kw) return true;
      const lastText = thr.turns[thr.turns.length - 1]?.text || '';
      return (
        thr.title.toLowerCase().includes(kw) ||
        lastText.toLowerCase().includes(kw) ||
        thr.agentId.toLowerCase().includes(kw)
      );
    })
    .sort((a, b) => {
      if (a.streaming !== b.streaming) return a.streaming ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });

  if (openThreads.length > 0) {
    const sec1 = document.createElement('div');
    sec1.style.display = 'flex';
    sec1.style.flexDirection = 'column';
    sec1.style.gap = '6px';

    const title1 = document.createElement('div');
    title1.className = 'threads-sec-title';
    title1.innerHTML = `<span>当前活跃窗口对话 (${openThreads.length})</span><span>点击自由切换 · 后台不断流</span>`;
    sec1.appendChild(title1);

    for (const thr of openThreads) {
      const isCurrent = thr.threadId === activeThreadId;
      const card = document.createElement('div');
      card.className = `thread-item ${isCurrent ? 'current' : ''}`;

      const lastTurn = thr.turns[thr.turns.length - 1];
      const livePreview = thr.streaming
        ? lastTurn?.text?.trim().slice(-70) || '正在后台思考并流式生成回答...'
        : [...thr.turns].reverse().find((x) => x.text.trim())?.text.replace(/\s+/g, ' ').slice(0, 85) ||
          '空白新对话';

      const tags: string[] = [`<span class="thread-tag">&gt;_ ${escapeHtml(thr.agentId)}</span>`];
      if (thr.streaming) {
        tags.push(`<span class="thread-tag streaming"><span class="spinner" style="width:9px;height:9px;border-width:1.4px;"></span> 流式生成中</span>`);
      }
      if (isCurrent) {
        tags.push(`<span class="thread-tag" style="color:var(--accent-ink);">当前查看 ✓</span>`);
      }
      if (thr.workspaceAlias) {
        tags.push(
          `<span class="thread-tag">📁 ${escapeHtml(thr.workspaceAlias === HTML_DIR_WORKSPACE_ALIAS ? 'HTML目录' : thr.workspaceAlias)}</span>`
        );
      }

      card.innerHTML = `
        <div class="thread-item-main">
          <div class="thread-item-head">
            <span class="thread-item-title">${escapeHtml(thr.title || '新对话')}</span>
            <span class="thread-item-time">${escapeHtml(formatRelativeTime(new Date(thr.updatedAt).toISOString()))}</span>
          </div>
          <div class="thread-item-preview">${escapeHtml(livePreview)}</div>
          <div class="thread-item-tags">${tags.join('')}</div>
        </div>
        ${
          openThreads.length > 1 || thr.turns.length > 0
            ? `<button type="button" class="thread-close-btn" title="关闭此会话窗口 (不删除 CLI 磁盘记录)">×</button>`
            : ''
        }
      `;

      card.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement | null)?.closest('.thread-close-btn')) return;
        switchActiveThread(thr.threadId, true);
      });
      card.querySelector('.thread-close-btn')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeOpenThreadTab(thr.threadId);
      });

      sec1.appendChild(card);
    }
    threadsScroll.appendChild(sec1);
  }

  // 2. CLI Disk Historical Conversations Section
  const sec2 = document.createElement('div');
  sec2.style.display = 'flex';
  sec2.style.flexDirection = 'column';
  sec2.style.gap = '6px';

  const openSessionKeys = new Set(
    Array.from(threadsById.values())
      .filter((t) => t.sessionId)
      .map((t) => `${t.agentId}::${t.sessionId}`)
  );

  const filteredRemote = cachedRemoteSessions
    .filter((s) => !openSessionKeys.has(`${s.agentId}::${s.sessionId}`))
    .filter((s) => {
      if (!kw) return true;
      return (
        s.title.toLowerCase().includes(kw) ||
        s.preview.toLowerCase().includes(kw) ||
        (s.workspaceLabel || '').toLowerCase().includes(kw)
      );
    });

  const dirHint = cachedActiveWorkdirLabel ? ` · ${cachedActiveWorkdirLabel}` : '';
  const title2 = document.createElement('div');
  title2.className = 'threads-sec-title';
  title2.innerHTML = `<span>终端 ${escapeHtml(selectedAgentId)} 历史对话 (${filteredRemote.length})${escapeHtml(dirHint)}</span>`;
  sec2.appendChild(title2);

  if (loadingRemoteSessions && cachedRemoteSessions.length === 0) {
    const loadingDiv = document.createElement('div');
    loadingDiv.style.padding = '20px 10px';
    loadingDiv.style.textAlign = 'center';
    loadingDiv.style.color = 'var(--ink-muted)';
    loadingDiv.style.fontSize = '12px';
    loadingDiv.textContent = '正在检索本地 CLI 对话列表...';
    sec2.appendChild(loadingDiv);
  } else if (filteredRemote.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.style.padding = '18px 12px';
    emptyDiv.style.textAlign = 'center';
    emptyDiv.style.color = 'var(--ink-muted)';
    emptyDiv.style.fontSize = '12px';
    emptyDiv.textContent = kw
      ? '没有匹配该搜索词的 CLI 历史对话'
      : '当前工作目录下暂无更多 CLI 历史对话（可点击上方「全部目录」查询全机对话）';
    sec2.appendChild(emptyDiv);
  } else {
    for (const item of filteredRemote) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'thread-item';

      const tags: string[] = [`<span class="thread-tag">&gt;_ ${escapeHtml(item.agentId)}</span>`];
      if (item.status === 'active') {
        tags.push(`<span class="thread-tag streaming">终端运行中</span>`);
      }
      if (item.workspaceLabel) {
        tags.push(`<span class="thread-tag">📁 ${escapeHtml(item.workspaceLabel)}</span>`);
      }
      if (item.stepCount) {
        tags.push(`<span class="thread-tag">${item.stepCount} 步</span>`);
      }

      card.innerHTML = `
        <div class="thread-item-main">
          <div class="thread-item-head">
            <span class="thread-item-title">${escapeHtml(item.title)}</span>
            <span class="thread-item-time">${escapeHtml(formatRelativeTime(item.updatedAt))}</span>
          </div>
          ${
            item.preview && item.preview !== item.title
              ? `<div class="thread-item-preview">${escapeHtml(item.preview)}</div>`
              : ''
          }
          <div class="thread-item-tags">${tags.join('')}</div>
        </div>
      `;
      card.addEventListener('click', () => void openOrSwitchToCliSession(item));
      sec2.appendChild(card);
    }
  }

  threadsScroll.appendChild(sec2);
}

tabChat.addEventListener('click', () => switchToMainTab('chat'));
tabThreads.addEventListener('click', () => switchToMainTab('threads'));
tabLogs.addEventListener('click', () => switchToMainTab('logs'));
btnHistory.addEventListener('click', () =>
  switchToMainTab(activeMainTab === 'threads' ? 'chat' : 'threads')
);

threadsSearchInput.addEventListener('input', () => renderThreadsListView());
btnThreadsRefresh.addEventListener('click', () => void fetchRemoteCliSessionsList(true));
btnScopeCurrentDir.addEventListener('click', () => {
  includeAllDirsInHistory = false;
  void fetchRemoteCliSessionsList(true);
});
btnScopeAllDirs.addEventListener('click', () => {
  includeAllDirsInHistory = true;
  void fetchRemoteCliSessionsList(true);
});
btnThreadsNewChat.addEventListener('click', () => startFreshConversationThread());

function startFreshConversationThread(): void {
  const cur = getActiveThread();
  // If current thread is already an empty draft, just switch to chat view & focus input!
  if (cur.turns.length === 0 && !cur.sessionId && !cur.streaming) {
    switchToMainTab('chat');
    promptInput.focus();
    return;
  }
  // Create a brand-new conversation thread WITHOUT aborting any background streaming thread!
  const fresh = createBlankThread({
    agentId: selectedAgentId,
    workspaceAlias: selectedRepoAlias
  });
  switchActiveThread(fresh.threadId, true);
  promptInput.focus();
}

btnNewChat.addEventListener('click', () => startFreshConversationThread());

// ============================================================================
// Model, Effort, Proxy & Finder Workdir Menus
// ============================================================================

function loadSavedModelPrefForCurrentAgent(): void {
  const pref = perAgentModelPrefs[selectedAgentId];
  selectedModelOverride = pref?.modelOverride || 'default';
  selectedEffortOverride = pref?.effortOverride || 'default';
}

async function saveModelPrefForCurrentAgent(): Promise<void> {
  perAgentModelPrefs[selectedAgentId] = {
    modelOverride: selectedModelOverride,
    effortOverride: selectedEffortOverride
  };
  await chrome.storage.local.set({ perAgentModelPrefs }).catch(() => {});
}

async function refreshModelCatalogForCurrentAgent(forceRefresh: boolean): Promise<CliModelCatalog | null> {
  if (!bridgeOnline) return null;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'bridge:getModels',
      agentId: selectedAgentId,
      refresh: forceRefresh,
      proxyOverride
    });
    if (res?.ok && res.catalog) {
      const cat = res.catalog as CliModelCatalog;
      modelCatalogByAgent.set(selectedAgentId, cat);
      syncPillLabels();
      return cat;
    }
  } catch {
    // ignore
  }
  return modelCatalogByAgent.get(selectedAgentId) || null;
}

function getActiveModelFamily(catalog?: CliModelCatalog): CliModelFamilyOption | undefined {
  if (!catalog) return undefined;
  const targetId =
    selectedModelOverride !== 'default'
      ? selectedModelOverride
      : catalog.cliDefaultFamilyId || '';
  if (!targetId) return undefined;
  return catalog.families.find(
    (f) => f.id.toLowerCase() === targetId.toLowerCase() || f.modelId === targetId
  );
}

function getSupportedEffortsForSelection(catalog?: CliModelCatalog): CliEffortOption[] {
  if (!catalog) return [];
  if (selectedModelOverride !== 'default') {
    const fam = catalog.families.find(
      (f) => f.id.toLowerCase() === selectedModelOverride.toLowerCase() || f.modelId === selectedModelOverride
    );
    if (fam) return fam.efforts;
    return catalog.supportsSeparateEffortFlag
      ? [
          { id: 'low', shortLabel: 'Low', label: 'Low (极速响应)' },
          { id: 'medium', shortLabel: 'Medium', label: 'Medium (均衡推理)' },
          { id: 'high', shortLabel: 'High', label: 'High (深度思考)' },
          { id: 'max', shortLabel: 'Max', label: 'Max (极限算力)' }
        ]
      : [];
  }

  const defFam = getActiveModelFamily(catalog) || catalog.families[0];
  return defFam?.efforts || [];
}

function shortenModelDisplay(raw: string): string {
  return raw
    .replace(/\s*\(本机配置\)\s*$/g, '')
    .replace(/^Gemini\s+/i, '')
    .replace(/^Claude[- ]/i, '')
    .replace(/^Orchestrator\s*\((.+)\)$/i, 'Orch·$1')
    .replace(/\s*\((?:Latest|Fast|None|Low|Medium|High|XHigh|Extra|Max)\)\s*$/i, '')
    .trim();
}

async function jumpToOriginalHtml(opts: {
  anchor?: TextQuoteAnchor | null;
  noteId?: string;
  elementId?: string;
  expandNote?: boolean;
  sectionHeading?: string;
  fileUrl?: string;
}): Promise<void> {
  const res = await chrome.runtime
    .sendMessage({
      type: 'ext:jumpToHtmlAnchor',
      preferredTabId: targetTabId,
      fileUrl: opts.fileUrl || targetFileUrl,
      anchor: opts.anchor || undefined,
      noteId: opts.noteId,
      elementId: opts.elementId,
      expandNote: opts.expandNote,
      sectionHeading: opts.sectionHeading
    })
    .catch(() => null);
  if (res?.tabId) {
    targetTabId = res.tabId;
  }
}

function appendLog(cls: string, text: string): void {
  const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  cliLogs.push({ cls, text: `[${ts}] ${text}` });
  if (cliLogs.length > 2000) cliLogs.shift();
  if (activeMainTab === 'logs') renderLogs();
}

function renderLogs(): void {
  const filtered = cliLogs.filter((item) => {
    if (logFilter === 'err') return item.cls === 'err' || /ERROR|⚠️|denied/i.test(item.text);
    if (logFilter === 'tool') return item.cls === 'tool';
    return true;
  });

  if (filtered.length === 0) {
    logStream.innerHTML =
      '<div class="log-line" style="color:#71717a;">暂无匹配的 CLI 执行记录。发送提问后将在此完整流式展示底层常驻 CLI 进程的所有事件、工具参数与原始输出，支持一键复制或导出 .log 诊断包。</div>';
    return;
  }
  logStream.innerHTML = '';
  for (const item of filtered) {
    const row = document.createElement('div');
    row.className = `log-line ${item.cls}`;
    row.textContent = item.text;
    logStream.appendChild(row);
  }
  logStream.scrollTop = logStream.scrollHeight;
}

function setLogFilter(next: 'all' | 'err' | 'tool'): void {
  logFilter = next;
  fltLogAll.classList.toggle('active', next === 'all');
  fltLogErr.classList.toggle('active', next === 'err');
  fltLogTool.classList.toggle('active', next === 'tool');
  renderLogs();
}

fltLogAll.addEventListener('click', () => setLogFilter('all'));
fltLogErr.addEventListener('click', () => setLogFilter('err'));
fltLogTool.addEventListener('click', () => setLogFilter('tool'));

btnClearLogs.addEventListener('click', () => {
  cliLogs = [];
  renderLogs();
});

function sanitizePathForReport(raw: string): string {
  return raw.replace(/\/\/([^/@:\s]+):([^/@\s]+)@/g, '//***:***@');
}

async function buildDiagnosticReportText(): Promise<string> {
  const extVersion = chrome.runtime.getManifest?.()?.version || '0.6.0';
  const cur = getActiveThread();
  let serverDiag: any = null;
  try {
    const { baseUrl, headers } = await getBridgeAuthInfo();
    const resp = await fetch(`${baseUrl}/api/diagnostics`, { method: 'GET', headers });
    if (resp.ok) {
      serverDiag = await resp.json();
    }
  } catch {
    // offline
  }

  const lines: string[] = [];
  lines.push('==========================================================');
  lines.push(`PinAgent Diagnostic Bundle (ext=v${extVersion} / bridge=v${serverBridgeVersion || 'unknown'})`);
  lines.push(`Generated At : ${new Date().toISOString()}`);
  lines.push('==========================================================');
  lines.push('');
  lines.push('[1] Side Panel Multi-Thread Session State');
  lines.push(`  Bridge Online     : ${bridgeOnline}`);
  lines.push(`  Open Threads      : ${threadsById.size} (streaming=${countStreamingThreads()})`);
  lines.push(`  Active Dialog ID  : ${cur.dialogId}`);
  lines.push(`  CLI Session ID    : ${cur.sessionId || 'none'}`);
  if (cur.contextUsage) {
    lines.push(
      `  Context Window    : ${cur.contextUsage.contextTokens} / ${cur.contextUsage.contextWindowLimit} tokens (${cur.contextUsage.usagePercent}%, cacheRead=${cur.contextUsage.cacheReadTokens})`
    );
  }
  lines.push(`  Selected Agent    : ${selectedAgentId}`);
  lines.push(`  Model Override    : ${selectedModelOverride}`);
  lines.push(`  Effort Override   : ${selectedEffortOverride}`);
  lines.push(`  Proxy Override    : ${proxyOverride}`);
  lines.push(`  Write Mode        : ${readOnlyMode ? 'LOCKED (只读问答)' : 'WRITABLE (可改 HTML)'}`);
  lines.push(`  Bound Workdir     : ${selectedRepoAlias || 'none'}`);
  lines.push(`  Active Page Title : ${targetPageTitle || 'none'}`);
  lines.push(`  Active Anchor     : ${(activeAnchor?.exact || '').slice(0, 120) || 'none'}`);
  lines.push('');

  if (serverDiag?.ok) {
    lines.push('[2] Local Bridge Server Diagnostics');
    lines.push(`  Bridge Version    : ${serverDiag.bridgeVersion} (${serverDiag.platform}/${serverDiag.arch} ${serverDiag.nodeVersion})`);
    lines.push(`  In-Flight Streams : ${serverDiag.inFlightStreams}`);
    lines.push(`  Active Workers    : ${JSON.stringify(serverDiag.activePersistentSessions || [])}`);
    lines.push(`  Proxy Config      : ${JSON.stringify(serverDiag.sanitizedConfig?.proxy || {})}`);
    lines.push(`  Detected CLIs     : ${JSON.stringify(serverDiag.detectedAgents || [])}`);
    if (Array.isArray(serverDiag.bridgeStderrTail) && serverDiag.bridgeStderrTail.length > 0) {
      lines.push('  Bridge Stderr Tail:');
      for (const l of serverDiag.bridgeStderrTail.slice(-30)) {
        lines.push(`    ${sanitizePathForReport(l)}`);
      }
    }
    lines.push('');
  }

  lines.push(`[3] Active Conversation Turns (${cur.turns.length} items)`);
  cur.turns.forEach((t, idx) => {
    if (t.role === 'user') {
      lines.push(
        `  #${idx + 1} [USER] imgs=${t.attachedImages?.length || 0} quote="${(t.attachedExcerpt || '').slice(0, 50)}" text="${t.text.slice(0, 120)}"`
      );
    } else {
      lines.push(
        `  #${idx + 1} [ASSISTANT] mode=${t.ranInReadOnly ? 'readonly' : 'writable'} textChars=${t.text.length} segs=${t.segments?.length || 0} htmlEdited=${Boolean(t.htmlEdit)} err="${t.error || ''}"`
      );
    }
  });
  lines.push('');

  lines.push(`[4] Raw CLI Event & Stream Logs (${cliLogs.length} lines)`);
  for (const item of cliLogs) {
    lines.push(sanitizePathForReport(item.text));
  }

  return lines.join('\n');
}

async function copyDiagnosticsToClipboard(triggerBtn?: HTMLButtonElement): Promise<void> {
  const prevText = triggerBtn?.textContent || '';
  if (triggerBtn) triggerBtn.textContent = '打包中...';
  try {
    const report = await buildDiagnosticReportText();
    await navigator.clipboard.writeText(report);
    if (triggerBtn) {
      triggerBtn.textContent = '✓ 已复制诊断包';
      setTimeout(() => {
        triggerBtn.textContent = prevText;
      }, 1800);
    }
  } catch (err: any) {
    if (triggerBtn) triggerBtn.textContent = prevText;
    alert(`复制诊断日志失败: ${err?.message || err}`);
  }
}

async function downloadDiagnosticsFile(): Promise<void> {
  const prevText = btnDownloadDiag.textContent || '💾 导出 .log';
  btnDownloadDiag.textContent = '导出中...';
  try {
    const report = await buildDiagnosticReportText();
    const blob = new Blob([report], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pin-agent-diag-${stamp}.log`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    btnDownloadDiag.textContent = '✓ 已下载';
    setTimeout(() => {
      btnDownloadDiag.textContent = prevText;
    }, 1600);
  } catch (err: any) {
    btnDownloadDiag.textContent = prevText;
    alert(`导出日志失败: ${err?.message || err}`);
  }
}

btnCopyDiag.addEventListener('click', () => void copyDiagnosticsToClipboard(btnCopyDiag));
btnDownloadDiag.addEventListener('click', () => void downloadDiagnosticsFile());

async function syncActiveTab(autoInject = false): Promise<boolean> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return false;
    targetTabId = tab.id;
    if (tab.url && !tab.url.startsWith('chrome://') && !tab.url.startsWith('chrome-extension://')) {
      targetFileUrl = tab.url;
      targetPageTitle = tab.title || targetPageTitle;
    }

    if (autoInject) {
      await chrome.runtime
        .sendMessage({ type: 'ext:ensureContentScript', tabId: tab.id })
        .catch(() => null);
    }

    const info = await chrome.tabs
      .sendMessage(tab.id, { type: 'pin-agent:get-page-info' })
      .catch(() => null);
    if (info?.ok) {
      targetFileUrl = info.fileUrl || targetFileUrl;
      targetPageTitle = info.pageTitle || targetPageTitle;
      if (info.metaRepo && !selectedRepoAlias) {
        selectedRepoAlias = info.metaRepo;
      }
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

async function loadConfigFromBridge(): Promise<void> {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'bridge:getConfig' });
    if (!res?.ok || !res.config) throw new Error(res?.error || 'Bridge offline');

    bridgeOnline = true;
    serverBridgeVersion = String(res.bridgeVersion || '');
    config = res.config as PinAgentConfig;
    detectedMap = new Map(
      (res.detectedAgents || []).map((a: any) => [a.id, Boolean(a.installed)])
    );

    const cur = getActiveThread();
    connDot.className = 'conn-dot ok';
    connText.textContent = cur.sessionId ? `续聊 #${cur.sessionId.slice(0, 6)}` : '已就绪';

    const enabled = config.agents.filter((a) => a.enabled);
    if (!enabled.some((a) => a.id === selectedAgentId)) {
      selectedAgentId = config.defaultAgentId || enabled[0]?.id || 'agy';
      loadSavedModelPrefForCurrentAgent();
    }
    syncAgentDefaults();
    draftTheme.value = config.defaultTheme || 'amber';
  } catch (err: any) {
    bridgeOnline = false;
    connDot.className = 'conn-dot err';
    connText.textContent = '未连接';
    appendLog('err', `Bridge 连接失败: ${err?.message || err}`);
  }
  syncPillLabels();
}

function syncAgentDefaults(): void {
  if (!config) return;
  const profile = config.agents.find((a) => a.id === selectedAgentId);
  if (!profile) return;
  proxyOverride = profile.proxyMode || 'auto';
  if (!hasExplicitReadOnlyPref) {
    readOnlyMode = profile.readOnlyDefault !== false;
  }
  loadSavedModelPrefForCurrentAgent();
  syncPillLabels();
}

function syncPillLabels(): void {
  lblAgent.textContent = selectedAgentId;

  const catalog = modelCatalogByAgent.get(selectedAgentId);
  if (selectedModelOverride && selectedModelOverride !== 'default') {
    const fam = catalog?.families.find(
      (f) => f.id.toLowerCase() === selectedModelOverride.toLowerCase() || f.modelId === selectedModelOverride
    );
    lblModel.textContent = shortenModelDisplay(fam?.label || selectedModelOverride);
    trigModel.title = `当前指定模型: ${fam?.label || selectedModelOverride}`;
  } else {
    const defShort = catalog?.cliDefaultModelLabel
      ? `默认(${shortenModelDisplay(catalog.cliDefaultModelLabel)})`
      : '默认模型';
    lblModel.textContent = defShort;
    trigModel.title = catalog?.cliDefaultModelLabel
      ? `跟随终端默认模型: ${catalog.cliDefaultModelLabel}`
      : '跟随终端 CLI 默认模型';
  }

  const supportedEfforts = getSupportedEffortsForSelection(catalog);
  if (catalog && supportedEfforts.length === 0) {
    lblEffort.textContent = '自动强度';
    trigEffort.style.opacity = '0.68';
    trigEffort.title = '当前模型由引擎自动编排思考强度';
  } else {
    trigEffort.style.opacity = '1';
    if (selectedEffortOverride !== 'default') {
      const hit = supportedEfforts.find((e) => e.id === selectedEffortOverride);
      lblEffort.textContent = hit?.shortLabel || selectedEffortOverride.toUpperCase();
      trigEffort.title = `当前思考强度: ${hit?.label || selectedEffortOverride}`;
    } else {
      const defEff = catalog?.cliDefaultEffort;
      lblEffort.textContent = defEff ? `默认(${defEff.toUpperCase()})` : '思考强度';
      trigEffort.title = '选择模型思考强度 (Low / Medium / High / XHigh / Max)';
    }
  }

  lblProxy.textContent = PROXY_LABELS[proxyOverride] || proxyOverride;
  if (selectedRepoAlias === HTML_DIR_WORKSPACE_ALIAS) {
    lblRepo.textContent = 'HTML目录';
    trigRepo.title = '当前工作目录：左侧本地 HTML 文件所在目录';
  } else if (selectedRepoAlias) {
    lblRepo.textContent = selectedRepoAlias;
    trigRepo.title = `当前工作目录别名：${selectedRepoAlias}`;
  } else {
    lblRepo.textContent = '无目录';
    trigRepo.title = '点击选择工作目录或唤起 Finder 添加目录';
  }

  const cur = getActiveThread();
  btnHistory.classList.toggle('active', activeMainTab === 'threads' || Boolean(cur.sessionId));

  trigLock.classList.toggle('safe', readOnlyMode);
  trigLock.classList.toggle('writable', !readOnlyMode);
  trigLock.innerHTML = readOnlyMode
    ? `${LOCK_CLOSED_SVG}<span id="lblLock">只读问答</span>`
    : `${EDIT_HTML_SVG}<span id="lblLock">可改 HTML</span>`;

  syncContextUsagePill(cur);
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${Number.isInteger(m) ? m.toFixed(0) : m.toFixed(1)}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}K`;
  }
  return String(n);
}

function syncContextUsagePill(thread: ConversationThread): void {
  const circumference = 45.24; // 2 * Math.PI * 7.2
  const u = thread.contextUsage;
  trigContext.classList.remove('ctx-ok', 'ctx-warn', 'ctx-crit');

  if (!u || u.contextTokens <= 0) {
    const estLimit = inferContextWindowLimit(
      thread.agentId || selectedAgentId,
      selectedModelOverride !== 'default' ? selectedModelOverride : undefined
    );
    lblContext.textContent = thread.sessionId ? '上下文' : '0%';
    ctxRingFill?.setAttribute('stroke-dashoffset', String(circumference));
    trigContext.classList.add('ctx-ok');
    trigContext.title = `当前会话上下文占用（窗口上限 ${formatCompactTokens(estLimit)} tokens）· 点击查看或执行 /compact 压缩`;
    return;
  }

  const pct = Math.min(100, Math.max(0, u.usagePercent));
  // Show at least a 4% visible arc once tokens > 0 so the ring feels alive
  const visualPct = pct > 0 ? Math.max(4, pct) : 0;
  const offset = circumference * (1 - visualPct / 100);
  ctxRingFill?.setAttribute('stroke-dashoffset', offset.toFixed(2));

  const pctDisplay = pct >= 10 ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`;
  lblContext.textContent = `${formatCompactTokens(u.contextTokens)} · ${pctDisplay}`;

  const isCrit = pct >= 78 || u.contextTokens >= 320_000;
  const isWarn = !isCrit && (pct >= 45 || u.contextTokens >= 145_000);
  trigContext.classList.add(isCrit ? 'ctx-crit' : isWarn ? 'ctx-warn' : 'ctx-ok');

  const cacheHitPct =
    u.inputTokens + u.cacheReadTokens > 0
      ? Math.round((u.cacheReadTokens / (u.inputTokens + u.cacheReadTokens)) * 100)
      : 0;
  trigContext.title =
    `上下文占用: ${u.contextTokens.toLocaleString()} / ${u.contextWindowLimit.toLocaleString()} tokens (${pct.toFixed(1)}%)\n` +
    `前缀缓存命中: ${cacheHitPct}% (${formatCompactTokens(u.cacheReadTokens)} 缓存 · ${formatCompactTokens(u.inputTokens)} 新增)\n` +
    `点击查看详情或一键执行 /compact 压缩上下文`;
}

// --- Custom Popover Menus ---
function openMenu(
  anchorBtn: HTMLElement,
  buildItems: (menu: HTMLDivElement) => void,
  opts?: { wide?: boolean; alignTopbar?: boolean }
): void {
  if (menuPopover.classList.contains('open') && menuPopover.dataset.owner === anchorBtn.id) {
    closeMenu();
    return;
  }
  menuPopover.innerHTML = '';
  menuPopover.dataset.owner = anchorBtn.id;
  menuPopover.classList.toggle('wide', Boolean(opts?.wide));
  buildItems(menuPopover);
  menuPopover.classList.add('open');
  positionMenuRelativeTo(anchorBtn, Boolean(opts?.alignTopbar));
}

function positionMenuRelativeTo(anchorBtn: HTMLElement, below = false): void {
  const r = anchorBtn.getBoundingClientRect();
  const menuW = menuPopover.offsetWidth || (menuPopover.classList.contains('wide') ? 310 : 200);
  const menuH = menuPopover.offsetHeight || 200;

  let top: number;
  if (below) {
    top = Math.min(window.innerHeight - menuH - 8, r.bottom + 6);
  } else {
    top = r.top - menuH - 6;
    if (top < 8) {
      top = Math.max(8, window.innerHeight - menuH - 68);
    }
  }
  const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, below ? r.right - menuW : r.left));
  menuPopover.style.top = `${Math.max(8, top)}px`;
  menuPopover.style.left = `${left}px`;
}

function closeMenu(): void {
  menuPopover.classList.remove('open', 'wide');
  delete menuPopover.dataset.owner;
}

document.addEventListener('click', (e) => {
  const t = e.target as Node;
  if (
    !menuPopover.contains(t) &&
    !trigAgent.contains(t) &&
    !trigModel.contains(t) &&
    !trigEffort.contains(t) &&
    !trigProxy.contains(t) &&
    !trigRepo.contains(t) &&
    !trigContext.contains(t)
  ) {
    closeMenu();
  }
});

async function triggerSlashCompact(customFocus?: string): Promise<void> {
  closeMenu();
  const cur = getActiveThread();
  if (cur.streaming) return;
  if (!cur.sessionId && cur.turns.length === 0) {
    alert('当前还是空白新对话，无需压缩上下文。');
    return;
  }
  promptInput.value = customFocus ? `/compact ${customFocus.trim()}` : '/compact';
  await sendTurn();
}

trigContext.addEventListener('click', () => {
  openMenu(
    trigContext,
    (menu) => {
      const cur = getActiveThread();
      const u = cur.contextUsage;
      const estLimit =
        u?.contextWindowLimit ||
        inferContextWindowLimit(
          cur.agentId || selectedAgentId,
          selectedModelOverride !== 'default' ? selectedModelOverride : undefined
        );
      const used = u?.contextTokens || 0;
      const pct = u ? Math.min(100, Math.max(0, u.usagePercent)) : 0;
      const isCrit = pct >= 78 || used >= 320_000;
      const isWarn = !isCrit && (pct >= 45 || used >= 145_000);
      const barCls = isCrit ? 'crit' : isWarn ? 'warn' : '';

      const lbl = document.createElement('div');
      lbl.className = 'menu-label';
      lbl.innerHTML = `<span>上下文窗口监控</span><span>${escapeHtml(cur.agentId)}</span>`;
      menu.appendChild(lbl);

      const box = document.createElement('div');
      box.className = 'ctx-meter-box';

      const cacheHitPct =
        u && u.inputTokens + u.cacheReadTokens > 0
          ? Math.round((u.cacheReadTokens / (u.inputTokens + u.cacheReadTokens)) * 100)
          : 0;

      const subDetail = u
        ? u.compacted
          ? `⚡ 刚完成 /compact 检查点压缩${u.preCompactTokens ? `（原 ${formatCompactTokens(u.preCompactTokens)} → 现 ~${formatCompactTokens(used)}）` : ''}`
          : `前缀缓存命中 ${cacheHitPct}%（${formatCompactTokens(u.cacheReadTokens)} 缓存 · ${formatCompactTokens(u.inputTokens)} 新增 · ${formatCompactTokens(u.outputTokens)} 输出）`
        : cur.sessionId
          ? '发送下一轮提问后将自动同步精确 Token 计数'
          : '尚未开始对话（发送首轮提问后实时统计）';

      const highCtxTip =
        used >= 140_000
          ? `<div class="ctx-meter-tip">💡 当前上下文已达 <strong>${formatCompactTokens(used)}</strong>：冷缓存重启或切换模式时首字预填充较慢（约 15~25s），建议点击下方按钮执行 <code>/compact</code> 浓缩释放。</div>`
          : '';

      box.innerHTML = `
        <div class="ctx-meter-row">
          <span class="ctx-meter-val">${used.toLocaleString()} / ${formatCompactTokens(estLimit)} tokens</span>
          <span class="ctx-meter-pct">${pct.toFixed(1)}%</span>
        </div>
        <div class="ctx-bar-track">
          <div class="ctx-bar-fill ${barCls}" style="width:${u ? Math.max(2, pct) : 0}%"></div>
        </div>
        <div class="ctx-meter-sub">${escapeHtml(subDetail)}</div>
        ${highCtxTip}
      `;
      menu.appendChild(box);

      const div = document.createElement('div');
      div.className = 'menu-divider';
      menu.appendChild(div);

      const compactBtn = document.createElement('button');
      compactBtn.type = 'button';
      compactBtn.className = 'menu-item';
      compactBtn.style.color = 'var(--accent)';
      compactBtn.style.fontWeight = '600';
      const canCompact = Boolean((cur.sessionId || cur.turns.length > 0) && !cur.streaming);
      compactBtn.disabled = !canCompact;
      if (!canCompact) compactBtn.style.opacity = '0.45';
      compactBtn.innerHTML = `<span>⚡ 立即压缩上下文 (/compact)</span>`;
      compactBtn.addEventListener('click', () => void triggerSlashCompact());
      menu.appendChild(compactBtn);

      const customCompactBtn = document.createElement('button');
      customCompactBtn.type = 'button';
      customCompactBtn.className = 'menu-item';
      customCompactBtn.disabled = !canCompact;
      if (!canCompact) customCompactBtn.style.opacity = '0.45';
      customCompactBtn.innerHTML = `<span>✎ 指定保留重点后压缩 (/compact ...)</span>`;
      customCompactBtn.addEventListener('click', () => {
        closeMenu();
        const focus = prompt('可选：输入压缩摘要时需要重点保留的上下文（留空则自动全面总结）：', '');
        if (focus === null) return;
        void triggerSlashCompact(focus);
      });
      menu.appendChild(customCompactBtn);

      const freshBtn = document.createElement('button');
      freshBtn.type = 'button';
      freshBtn.className = 'menu-item';
      freshBtn.style.color = 'var(--ink-2)';
      freshBtn.innerHTML = `<span>➕ 开启全新空白对话 (保留当前会话在列表)</span>`;
      freshBtn.addEventListener('click', () => {
        closeMenu();
        startFreshConversationThread();
      });
      menu.appendChild(freshBtn);
    },
    { wide: true }
  );
});

trigAgent.addEventListener('click', () => {
  openMenu(trigAgent, (menu) => {
    const lbl = document.createElement('div');
    lbl.className = 'menu-label';
    lbl.textContent = '切换本地终端 CLI Agent';
    menu.appendChild(lbl);

    const list = config?.agents.filter((a) => a.enabled) || [
      { id: 'agy', name: 'Antigravity (agy)' },
      { id: 'claude', name: 'Claude Code (cc)' },
      { id: 'opencode', name: 'OpenCode' }
    ];

    for (const a of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-item';
      const installed = detectedMap.get(a.id);
      const dotColor = installed ? '#10b981' : '#a1a1aa';
      btn.innerHTML = `
        <span class="menu-item-left">
          <span style="width:6px;height:6px;border-radius:50%;background:${dotColor};"></span>
          <span>${escapeHtml(a.name)}</span>
        </span>
        <span class="menu-check">${a.id === selectedAgentId ? '✓' : ''}</span>
      `;
      btn.addEventListener('click', async () => {
        if (selectedAgentId !== a.id) {
          selectedAgentId = a.id;
          syncAgentDefaults();
          const cur = getActiveThread();
          // If current dialog window is an untouched blank draft, bind its CLI in place;
          // otherwise ALWAYS open a brand-new conversation window for the switched CLI without interrupting existing threads!
          if (cur.turns.length === 0 && !cur.sessionId && !cur.streaming) {
            cur.agentId = a.id;
            syncPillLabels();
            renderFullTimeline(false);
          } else {
            const nextThr = createBlankThread({
              agentId: a.id,
              workspaceAlias: selectedRepoAlias
            });
            switchActiveThread(nextThr.threadId, true);
          }
          schedulePersistDialogState(true);
          await refreshModelCatalogForCurrentAgent(false);
          if (activeMainTab === 'threads') {
            void fetchRemoteCliSessionsList(true);
          }
        }
        closeMenu();
      });
      menu.appendChild(btn);
    }
  });
});

trigModel.addEventListener('click', async () => {
  if (!modelCatalogByAgent.has(selectedAgentId)) {
    await refreshModelCatalogForCurrentAgent(false);
  }
  openMenu(trigModel, (menu) => {
    const renderModelMenuBody = () => {
      menu.innerHTML = '';
      const catalog = modelCatalogByAgent.get(selectedAgentId);
      const lbl = document.createElement('div');
      lbl.className = 'menu-label';
      lbl.innerHTML = `<span>选择 ${escapeHtml(selectedAgentId)} 模型</span>`;
      menu.appendChild(lbl);

      const defBtn = document.createElement('button');
      defBtn.type = 'button';
      defBtn.className = 'menu-item';
      const defDesc = catalog?.cliDefaultModelLabel
        ? `跟随终端默认 (${catalog.cliDefaultModelLabel})`
        : '跟随终端默认模型';
      defBtn.innerHTML = `
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(defDesc)}</span>
        <span class="menu-check">${selectedModelOverride === 'default' ? '✓' : ''}</span>
      `;
      defBtn.addEventListener('click', () => {
        selectedModelOverride = 'default';
        void saveModelPrefForCurrentAgent();
        syncPillLabels();
        closeMenu();
      });
      menu.appendChild(defBtn);

      if (catalog && catalog.families.length > 0) {
        const div = document.createElement('div');
        div.className = 'menu-divider';
        menu.appendChild(div);

        for (const fam of catalog.families) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'menu-item';
          const isSelected =
            selectedModelOverride.toLowerCase() === fam.id.toLowerCase() ||
            (fam.modelId && selectedModelOverride === fam.modelId);
          const effortHint =
            fam.efforts.length > 0
              ? `<span style="font-size:10px;color:var(--ink-muted);margin-left:4px;">${fam.efforts.map((e) => e.shortLabel[0]).join('/')}</span>`
              : '';
          btn.innerHTML = `
            <span class="menu-item-left" style="overflow:hidden;">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(fam.label)}</span>
              ${effortHint}
            </span>
            <span class="menu-check">${isSelected ? '✓' : ''}</span>
          `;
          btn.addEventListener('click', () => {
            selectedModelOverride = fam.id;
            if (
              selectedEffortOverride !== 'default' &&
              fam.efforts.length > 0 &&
              !fam.efforts.some((e) => e.id === selectedEffortOverride)
            ) {
              selectedEffortOverride = fam.defaultEffort || 'default';
            }
            void saveModelPrefForCurrentAgent();
            syncPillLabels();
            closeMenu();
          });
          menu.appendChild(btn);
        }
      }

      const div2 = document.createElement('div');
      div2.className = 'menu-divider';
      menu.appendChild(div2);

      const customBtn = document.createElement('button');
      customBtn.type = 'button';
      customBtn.className = 'menu-item';
      customBtn.style.color = 'var(--ink-2)';
      customBtn.textContent = '✎ 输入自定义模型 ID...';
      customBtn.addEventListener('click', () => {
        const currentVal = selectedModelOverride === 'default' ? '' : selectedModelOverride;
        const typed = prompt(`输入 ${selectedAgentId} 支持的模型名称 / ID（留空恢复默认）：`, currentVal);
        if (typed === null) return;
        selectedModelOverride = typed.trim() || 'default';
        void saveModelPrefForCurrentAgent();
        syncPillLabels();
        closeMenu();
      });
      menu.appendChild(customBtn);

      const refreshBtn = document.createElement('button');
      refreshBtn.type = 'button';
      refreshBtn.className = 'menu-item';
      refreshBtn.style.color = 'var(--accent)';
      refreshBtn.textContent = '↻ 从本地终端刷新可用模型列表';
      refreshBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        refreshBtn.disabled = true;
        refreshBtn.textContent = '正在调用终端查询模型...';
        await refreshModelCatalogForCurrentAgent(true);
        renderModelMenuBody();
        positionMenuRelativeTo(trigModel, false);
      });
      menu.appendChild(refreshBtn);
    };

    renderModelMenuBody();
  });
});

trigEffort.addEventListener('click', async () => {
  if (!modelCatalogByAgent.has(selectedAgentId)) {
    await refreshModelCatalogForCurrentAgent(false);
  }
  openMenu(trigEffort, (menu) => {
    const catalog = modelCatalogByAgent.get(selectedAgentId);
    const efforts = getSupportedEffortsForSelection(catalog);

    const lbl = document.createElement('div');
    lbl.className = 'menu-label';
    lbl.textContent = '思考强度 (Reasoning Effort)';
    menu.appendChild(lbl);

    if (efforts.length === 0) {
      const info = document.createElement('div');
      info.style.padding = '8px 10px';
      info.style.fontSize = '11.5px';
      info.style.color = 'var(--ink-2)';
      info.textContent = '当前所选模型使用自动/固定推理强度，无需单独设置。';
      menu.appendChild(info);
      return;
    }

    const defBtn = document.createElement('button');
    defBtn.type = 'button';
    defBtn.className = 'menu-item';
    const defHint = catalog?.cliDefaultEffort ? ` (${catalog.cliDefaultEffort.toUpperCase()})` : '';
    defBtn.innerHTML = `
      <span>默认思考强度${escapeHtml(defHint)}</span>
      <span class="menu-check">${selectedEffortOverride === 'default' ? '✓' : ''}</span>
    `;
    defBtn.addEventListener('click', () => {
      selectedEffortOverride = 'default';
      void saveModelPrefForCurrentAgent();
      syncPillLabels();
      closeMenu();
    });
    menu.appendChild(defBtn);

    const div = document.createElement('div');
    div.className = 'menu-divider';
    menu.appendChild(div);

    for (const eff of efforts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-item';
      btn.innerHTML = `
        <span>${escapeHtml(eff.label)}</span>
        <span class="menu-check">${selectedEffortOverride === eff.id ? '✓' : ''}</span>
      `;
      btn.addEventListener('click', () => {
        selectedEffortOverride = eff.id;
        void saveModelPrefForCurrentAgent();
        syncPillLabels();
        closeMenu();
      });
      menu.appendChild(btn);
    }
  });
});

trigProxy.addEventListener('click', () => {
  openMenu(trigProxy, (menu) => {
    const lbl = document.createElement('div');
    lbl.className = 'menu-label';
    lbl.textContent = '当前会话代理策略';
    menu.appendChild(lbl);

    const modes: { id: AgentProxyMode; title: string }[] = [
      { id: 'auto', title: '智能按需 (探活通过才启用)' },
      { id: 'on', title: '强制开启代理' },
      { id: 'off', title: '纯净直连 (剥离代理变量)' },
      { id: 'custom', title: '使用独立代理 URL' }
    ];
    for (const m of modes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-item';
      btn.innerHTML = `
        <span>${m.title}</span>
        <span class="menu-check">${proxyOverride === m.id ? '✓' : ''}</span>
      `;
      btn.addEventListener('click', () => {
        proxyOverride = m.id;
        syncPillLabels();
        schedulePersistDialogState(true);
        closeMenu();
      });
      menu.appendChild(btn);
    }
  });
});

async function triggerFinderDirectoryPick(): Promise<void> {
  closeMenu();
  const prevLabel = lblRepo.textContent;
  lblRepo.textContent = 'Finder...';
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'bridge:pickDirectory',
      payload: {
        htmlFilePath: targetFileUrl || undefined,
        registerWorkspace: true
      }
    });
    if (res?.ok && !res.cancelled && res.workspace) {
      if (res.config) config = res.config as PinAgentConfig;
      selectedRepoAlias = res.workspace.alias;
      getActiveThread().workspaceAlias = selectedRepoAlias;
      await chrome.storage.local.set({ lastRepoAlias: selectedRepoAlias });
      syncPillLabels();
      schedulePersistDialogState(true);
      appendLog('meta', `已通过 Finder 切换工作目录: ${res.workspace.alias}`);
      if (activeMainTab === 'threads') {
        void fetchRemoteCliSessionsList(true);
      }
    } else {
      lblRepo.textContent = prevLabel;
      if (res && !res.ok) {
        alert(`唤起 Finder 选择目录失败: ${res.error || '请确认本地 Bridge 已更新至最新版本'}`);
      }
    }
  } catch (err: any) {
    lblRepo.textContent = prevLabel;
    alert(`唤起 Finder 失败: ${err?.message || err}`);
  }
}

trigRepo.addEventListener('click', () => {
  openMenu(trigRepo, (menu) => {
    const lbl = document.createElement('div');
    lbl.className = 'menu-label';
    lbl.textContent = '选择 CLI 工作目录 / 源码仓库';
    menu.appendChild(lbl);

    const finderBtn = document.createElement('button');
    finderBtn.type = 'button';
    finderBtn.className = 'menu-item';
    finderBtn.style.color = 'var(--accent)';
    finderBtn.style.fontWeight = '600';
    finderBtn.innerHTML = `<span>📂 唤起 Finder 选择工作目录...</span>`;
    finderBtn.addEventListener('click', () => void triggerFinderDirectoryPick());
    menu.appendChild(finderBtn);

    const divTop = document.createElement('div');
    divTop.className = 'menu-divider';
    menu.appendChild(divTop);

    const items: { alias: string; label: string }[] = [
      { alias: '', label: '不绑定目录 (仅当前页面沙箱问答)' }
    ];
    if (targetFileUrl.startsWith('file://')) {
      items.push({
        alias: HTML_DIR_WORKSPACE_ALIAS,
        label: '📄 当前 HTML 文件所在目录'
      });
    }
    for (const w of config?.workspaces || []) {
      items.push({ alias: w.alias, label: `📁 ${w.alias}` });
    }

    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-item';
      btn.innerHTML = `
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(item.label)}</span>
        <span class="menu-check">${selectedRepoAlias === item.alias ? '✓' : ''}</span>
      `;
      btn.addEventListener('click', async () => {
        selectedRepoAlias = item.alias;
        getActiveThread().workspaceAlias = selectedRepoAlias;
        await chrome.storage.local.set({ lastRepoAlias: selectedRepoAlias });
        syncPillLabels();
        schedulePersistDialogState(true);
        closeMenu();
        if (activeMainTab === 'threads') {
          void fetchRemoteCliSessionsList(true);
        }
      });
      menu.appendChild(btn);
    }

    const divBot = document.createElement('div');
    divBot.className = 'menu-divider';
    menu.appendChild(divBot);

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'menu-item';
    addBtn.style.color = 'var(--ink-2)';
    addBtn.textContent = '⚙️ 在设置中心管理目录与 IDE...';
    addBtn.addEventListener('click', () => {
      closeMenu();
      chrome.runtime.openOptionsPage();
    });
    menu.appendChild(addBtn);
  });
});

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)}天前`;
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

trigLock.addEventListener('click', () => {
  readOnlyMode = !readOnlyMode;
  hasExplicitReadOnlyPref = true;
  void chrome.storage.local.set({ userReadOnlyPref: readOnlyMode });
  syncPillLabels();
  schedulePersistDialogState(true);
});

btnPicker.addEventListener('click', async () => {
  await syncActiveTab(true);
  if (!targetTabId) return;

  const ensureRes = await chrome.runtime
    .sendMessage({ type: 'ext:ensureContentScript', tabId: targetTabId })
    .catch(() => null);

  const res = await chrome.tabs
    .sendMessage(targetTabId, { type: 'pin-agent:start-picker' })
    .catch(() => null);

  if (!res?.ok) {
    if (targetFileUrl.startsWith('file://') && ensureRes?.fileAccessAllowed === false) {
      alert(
        '首次标注本地 file:// 页面，请在即将打开的扩展详情页中开启「允许访问文件网址 (Allow access to file URLs)」，然后刷新一次网页即可。'
      );
      chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
    } else {
      alert('请先按 Cmd+R (或 Ctrl+R) 刷新一次左侧网页以激活页面拾取脚本。');
    }
    return;
  }

  btnPicker.classList.toggle('active', Boolean(res?.active));
  if (res?.active) {
    btnTopShot.classList.remove('active');
    btnCropShot.classList.remove('active');
  }
});

async function triggerPageScreenshotCrop(): Promise<void> {
  await syncActiveTab(true);
  if (!targetTabId) return;

  const ensureRes = await chrome.runtime
    .sendMessage({ type: 'ext:ensureContentScript', tabId: targetTabId })
    .catch(() => null);

  const res = await chrome.tabs
    .sendMessage(targetTabId, { type: 'pin-agent:start-screenshot-crop' })
    .catch(() => null);

  if (!res?.ok) {
    if (targetFileUrl.startsWith('file://') && ensureRes?.fileAccessAllowed === false) {
      alert(
        '首次在本地 file:// 页面框选截图，请在扩展详情页开启「允许访问文件网址」，刷新网页即可使用（或直接按 Cmd+V 粘贴系统截图）。'
      );
      chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
    } else {
      alert('当前标签页暂不支持网页内框选蒙层（如 chrome:// 内部页），你可以直接按 Cmd+V / Ctrl+V 粘贴系统剪贴板截图。');
    }
    return;
  }

  const active = Boolean(res?.active);
  btnTopShot.classList.toggle('active', active);
  btnCropShot.classList.toggle('active', active);
  if (active) btnPicker.classList.remove('active');
}

btnTopShot.addEventListener('click', () => void triggerPageScreenshotCrop());
btnCropShot.addEventListener('click', () => void triggerPageScreenshotCrop());

btnUploadImg.addEventListener('click', () => {
  imgFileInput.value = '';
  imgFileInput.click();
});

imgFileInput.addEventListener('change', () => {
  const files = Array.from(imgFileInput.files || []);
  void ingestImageFiles(files);
});

function openImageLightbox(dataUrl: string): void {
  imgLightboxPreview.src = dataUrl;
  imgLightbox.classList.add('open');
}

imgLightbox.addEventListener('click', () => {
  imgLightbox.classList.remove('open');
  imgLightboxPreview.removeAttribute('src');
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && imgLightbox.classList.contains('open')) {
    imgLightbox.classList.remove('open');
    imgLightboxPreview.removeAttribute('src');
  }
});

function addStagedImage(item: StagedImageItem): void {
  if (stagedImages.some((existing) => existing.id === item.id)) return;
  if (stagedImages.length >= MAX_STAGED_IMAGES) {
    stagedImages.shift();
  }
  stagedImages.push(item);
  btnTopShot.classList.remove('active');
  btnCropShot.classList.remove('active');
  renderChips();
  promptInput.focus();
}

async function normalizeImageFileToStaged(file: File, labelFallback?: string): Promise<StagedImageItem | null> {
  if (!file.type.startsWith('image/')) return null;

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read image'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Invalid image data'));
    el.src = rawDataUrl;
  });

  const maxEdge = 2000;
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  if (
    Math.max(w, h) <= maxEdge &&
    file.size <= 4 * 1024 * 1024 &&
    /^image\/(png|jpeg|webp|gif)$/i.test(file.type)
  ) {
    return {
      id: newUid('img'),
      name: file.name || labelFallback || `剪贴板截图 (${w}×${h}).png`,
      mimeType: file.type.toLowerCase(),
      dataUrl: rawDataUrl,
      width: w,
      height: h
    };
  }

  const scale = Math.min(1, maxEdge / Math.max(w, h, 1));
  const outW = Math.max(1, Math.round(w * scale));
  const outH = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, outW, outH);

  const outMime = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  const outDataUrl = canvas.toDataURL(outMime, 0.92);
  return {
    id: newUid('img'),
    name: file.name || labelFallback || `截图 (${outW}×${outH}).png`,
    mimeType: outMime,
    dataUrl: outDataUrl,
    width: outW,
    height: outH
  };
}

async function ingestImageFiles(files: File[], labelFallback?: string): Promise<void> {
  const imgFiles = files.filter((f) => f.type.startsWith('image/'));
  if (imgFiles.length === 0) return;

  for (const file of imgFiles.slice(0, MAX_STAGED_IMAGES)) {
    try {
      const normalized = await normalizeImageFileToStaged(file, labelFallback);
      if (normalized) addStagedImage(normalized);
    } catch (err: any) {
      appendLog('err', `读取图片失败: ${err?.message || err}`);
    }
  }
}

document.addEventListener('paste', (e: ClipboardEvent) => {
  const items = Array.from(e.clipboardData?.items || []);
  const imageFiles: File[] = [];
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      const f = item.getAsFile();
      if (f) imageFiles.push(f);
    }
  }
  if (imageFiles.length === 0) return;

  const hasPlainText = Boolean(e.clipboardData?.getData('text/plain')?.trim());
  if (!hasPlainText) {
    e.preventDefault();
  }
  void ingestImageFiles(imageFiles, '剪贴板截图.png');
});

document.addEventListener('dragover', (e) => {
  if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
    e.preventDefault();
    composerBox?.classList.add('drag-over');
  }
});

document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) {
    composerBox?.classList.remove('drag-over');
  }
});

document.addEventListener('drop', (e) => {
  composerBox?.classList.remove('drag-over');
  const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type.startsWith('image/'));
  if (files.length > 0) {
    e.preventDefault();
    void ingestImageFiles(files);
  }
});

btnTheme.addEventListener('click', async () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  await chrome.storage.local.set({ uiTheme: next });
});

btnSettings.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

// --- Context Sync from Left HTML Page & Sticky-Note Follow-Up ---
function applyIncomingContext(ctx: ActivePageSelectionContext): void {
  btnPicker.classList.remove('active');
  btnTopShot.classList.remove('active');
  btnCropShot.classList.remove('active');
  targetTabId = ctx.tabId || targetTabId;
  targetFileUrl = ctx.fileUrl || targetFileUrl;
  targetPageTitle = ctx.pageTitle || targetPageTitle;
  targetSectionHeading = ctx.sectionHeading || targetSectionHeading;
  if (ctx.surroundingText) targetSurroundingText = ctx.surroundingText;
  if (ctx.inferredAnchor?.exact) {
    lastInferredCropAnchor = ctx.inferredAnchor;
  }

  if (ctx.followup) {
    const fAgent = ctx.followup.agentId || selectedAgentId;
    const fSid = ctx.followup.sessionId || undefined;
    const fRepo = ctx.followup.repoAlias || selectedRepoAlias;
    const fTitle = ctx.followup.noteTitle || ctx.followup.noteId;

    // Reuse or create a dedicated thread for this sticky note follow-up WITHOUT interrupting other threads!
    let targetThr: ConversationThread | undefined;
    if (fSid) {
      for (const thr of threadsById.values()) {
        if (thr.agentId === fAgent && thr.sessionId === fSid) {
          targetThr = thr;
          break;
        }
      }
    }
    if (!targetThr) {
      targetThr = createBlankThread({
        agentId: fAgent,
        sessionId: fSid,
        title: `续聊: ${fTitle}`,
        workspaceAlias: fRepo,
        editingNoteId: ctx.followup.noteId,
        followupTitle: fTitle
      });
    } else {
      targetThr.editingNoteId = ctx.followup.noteId;
      targetThr.followupTitle = fTitle;
    }

    activeAnchor = null;
    switchActiveThread(targetThr.threadId, true);
    renderChips();
    promptInput.focus();
    return;
  }

  if (ctx.anchor?.exact) {
    const cur = getActiveThread();
    cur.editingNoteId = undefined;
    cur.followupTitle = undefined;
    activeAnchor = ctx.anchor;
    if (activeMainTab !== 'chat') {
      switchToMainTab('chat');
    }
    schedulePersistDialogState(false);
    renderChips();
    promptInput.focus();
  }
}

function renderChips(): void {
  chipsTray.innerHTML = '';
  const cur = getActiveThread();
  const editingNoteId = cur.editingNoteId;
  const followupTitle = cur.followupTitle || '';

  if (!activeAnchor && !editingNoteId && stagedImages.length === 0) {
    chipsTray.classList.remove('visible');
    return;
  }
  chipsTray.classList.add('visible');

  for (const img of stagedImages) {
    const card = document.createElement('div');
    card.className = 'img-chip';
    const dimText = img.width && img.height ? ` (${img.width}×${img.height})` : '';
    card.innerHTML = `
      <img src="${img.dataUrl}" alt="${escapeHtml(img.name)}" title="点击放大预览: ${escapeHtml(img.name + dimText)}" />
      <button class="img-chip-rm" type="button" title="移除此截图">×</button>
    `;
    card.querySelector('img')?.addEventListener('click', () => openImageLightbox(img.dataUrl));
    card.querySelector('.img-chip-rm')?.addEventListener('click', () => {
      stagedImages = stagedImages.filter((x) => x.id !== img.id);
      renderChips();
    });
    chipsTray.appendChild(card);
  }

  if (activeAnchor || editingNoteId) {
    const chip = document.createElement('div');
    chip.className = `ctx-chip ${editingNoteId ? 'followup' : ''}`;
    const label = editingNoteId
      ? `续聊便签: ${followupTitle}`
      : `${targetSectionHeading ? `${targetSectionHeading.slice(0, 14)} · ` : ''}“${activeAnchor?.exact || ''}”`;

    chip.innerHTML = `
      <button class="ctx-chip-jump" type="button" title="点击跳转并在左侧原 HTML 高亮定位该位置：${escapeHtml(activeAnchor?.exact || followupTitle)}">
        ${LOCATE_PIN_SVG}
        <span class="ctx-chip-text">${escapeHtml(label)}</span>
      </button>
      <button class="ctx-chip-rm" type="button" title="移除引用">×</button>
    `;
    chip.querySelector('.ctx-chip-jump')?.addEventListener('click', () => {
      void jumpToOriginalHtml({
        anchor: activeAnchor,
        noteId: editingNoteId,
        sectionHeading: targetSectionHeading,
        fileUrl: targetFileUrl
      });
    });
    chip.querySelector('.ctx-chip-rm')?.addEventListener('click', () => {
      activeAnchor = null;
      cur.editingNoteId = undefined;
      cur.followupTitle = undefined;
      schedulePersistDialogState(false);
      renderChips();
    });
    chipsTray.appendChild(chip);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'sidepanel:contextUpdated' && msg.context) {
    applyIncomingContext(msg.context as ActivePageSelectionContext);
    return false;
  }
  if (msg?.type === 'sidepanel:screenshotCaptured' && msg.screenshot) {
    if (msg.context) {
      applyIncomingContext(msg.context as ActivePageSelectionContext);
    }
    const shot = msg.screenshot as CapturedScreenshotPayload;
    addStagedImage({
      id: shot.id,
      name: shot.name,
      mimeType: shot.mimeType,
      dataUrl: shot.dataUrl,
      width: shot.width,
      height: shot.height
    });
    sendResponse({ received: true });
    return false;
  }
  return false;
});

chrome.tabs.onActivated.addListener(() => {
  void syncActiveTab(false).then(() => syncPillLabels());
});

promptInput.addEventListener('input', () => {
  promptInput.style.height = 'auto';
  promptInput.style.height = `${Math.min(150, promptInput.scrollHeight)}px`;
});

promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!getActiveThread().streaming) void sendTurn();
  }
});

btnSend.addEventListener('click', () => {
  const cur = getActiveThread();
  if (cur.streaming) {
    chrome.runtime
      .sendMessage({ type: 'bridge:abortDialog', dialogId: cur.dialogId })
      .catch(() => {});
    streamAbortsByThreadId.get(cur.threadId)?.abort();
  } else {
    void sendTurn();
  }
});

async function getBridgeAuthInfo(): Promise<{ baseUrl: string; headers: Record<string, string> }> {
  const stored = await chrome.storage.local.get(['bridgeUrl', 'bridgeToken']);
  const baseUrl = String(stored.bridgeUrl || 'http://127.0.0.1:17321').replace(/\/+$/, '');
  const token = String(stored.bridgeToken || '').trim();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Pin-Agent-Client': 'extension',
    'X-Pin-Agent-Extension-Id': chrome.runtime.id
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return { baseUrl, headers };
}

async function sendTurn(): Promise<void> {
  let thread = getActiveThread();
  const rawPrompt = promptInput.value.trim();
  if ((!rawPrompt && stagedImages.length === 0) || thread.streaming) return;

  // Invariant: Within the same dialog window, if CLI hasn't changed, ALWAYS stay in the same conversation (`dialogId` + `sessionId`).
  // If user switched to a different CLI while viewing a non-empty dialog window, open a fresh conversation window for the new CLI!
  if ((thread.turns.length > 0 || thread.sessionId) && thread.agentId !== selectedAgentId) {
    thread = createBlankThread({
      agentId: selectedAgentId,
      workspaceAlias: selectedRepoAlias
    });
    activeThreadId = thread.threadId;
  }

  if (activeMainTab !== 'chat') {
    switchToMainTab('chat');
  }

  if (!bridgeOnline) {
    await loadConfigFromBridge();
    if (!bridgeOnline) {
      renderFullTimeline(false);
      return;
    }
  }

  await syncActiveTab(false);
  const isSlashCommand = /^\/[a-zA-Z][\w-]*(?:\s+[\s\S]*)?$/.test(rawPrompt);
  const turnImages = isSlashCommand ? [] : [...stagedImages];
  const effectiveAnchor = isSlashCommand
    ? null
    : activeAnchor || (turnImages.length > 0 ? lastInferredCropAnchor : null);
  const prompt = rawPrompt || '请结合附带的截图内容进行解析说明。';

  promptInput.value = '';
  promptInput.style.height = 'auto';
  if (!isSlashCommand) {
    stagedImages = [];
    // Consume `activeAnchor` once attached to this turn so subsequent follow-up turns
    // stay lightweight and never re-inject stale 900-char quotes 5 times in a row!
    // (`openPinSheet` automatically falls back to `recentUserAnchor` from `thread.turns`.)
    activeAnchor = null;
    lastInferredCropAnchor = null;
  }
  renderChips();

  thread.agentId = selectedAgentId;
  thread.workspaceAlias = selectedRepoAlias;
  thread.updatedAt = Date.now();
  if ((!thread.title || thread.title === '新对话') && !isSlashCommand) {
    thread.title = (rawPrompt || effectiveAnchor?.exact || '截图问答').replace(/\s+/g, ' ').slice(0, 48);
  }

  const userTurn: TurnItem = {
    id: newUid('turn'),
    role: 'user',
    text: rawPrompt,
    attachedExcerpt: isSlashCommand
      ? undefined
      : effectiveAnchor?.exact || (thread.editingNoteId ? thread.followupTitle : undefined),
    attachedAnchor: effectiveAnchor ? { ...effectiveAnchor } : undefined,
    attachedNoteId: isSlashCommand ? undefined : thread.editingNoteId,
    attachedSectionHeading: isSlashCommand ? undefined : targetSectionHeading || undefined,
    attachedFileUrl: isSlashCommand ? undefined : targetFileUrl || undefined,
    attachedImages: turnImages,
    thoughts: '',
    steps: []
  };

  const assistant: TurnItem = {
    id: newUid('turn'),
    role: 'assistant',
    questionForTurn: prompt,
    ranInReadOnly: readOnlyMode,
    text: '',
    thoughts: '',
    steps: [],
    segments: [],
    waitingHint: /^\/compact\b/i.test(rawPrompt) ? '正在压缩上下文 (/compact)' : '思考中',
    elapsedSec: 0,
    streaming: true
  };

  const wasEmpty = thread.turns.length === 0;
  thread.turns.push(userTurn, assistant);
  thread.streaming = true;
  isPinnedToBottom = true;
  updateStreamingBadgesAndSendButton();
  schedulePersistDialogState(true);

  if (wasEmpty) {
    renderFullTimeline(true);
  } else {
    chatView.appendChild(createTurnDomElement(thread, userTurn));
    chatView.appendChild(createTurnDomElement(thread, assistant));
    maybeAutoScrollChat(true);
  }

  const wireImages: ChatImageAttachment[] = turnImages.map((img) => ({
    name: img.name,
    mimeType: img.mimeType,
    dataBase64: img.dataUrl,
    width: img.width,
    height: img.height
  }));

  const payload: ChatTurnRequest = {
    dialogId: thread.dialogId,
    agentId: thread.agentId,
    prompt,
    images: wireImages.length > 0 ? wireImages : undefined,
    proxyOverride,
    modelOverride: selectedModelOverride !== 'default' ? selectedModelOverride : undefined,
    effortOverride: selectedEffortOverride !== 'default' ? selectedEffortOverride : undefined,
    readOnly: readOnlyMode,
    repoAliases: thread.workspaceAlias ? [thread.workspaceAlias] : [],
    sessionId: thread.sessionId,
    htmlContext: isSlashCommand
      ? undefined
      : {
          filePath: targetFileUrl,
          pageTitle: targetPageTitle,
          selectedText: effectiveAnchor?.exact,
          surroundingText: targetSurroundingText,
          sectionHeading: targetSectionHeading,
          anchor: effectiveAnchor || undefined
        }
  };
  assistant.retryPayload = payload;

  void executeStreamForThread(thread, payload, assistant, true);
}

async function waitForBridgeOnline(maxAttempts = 4, delayMs = 900): Promise<boolean> {
  const { baseUrl } = await getBridgeAuthInfo();
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((r) => setTimeout(r, delayMs));
    try {
      const resp = await fetch(`${baseUrl}/api/health`);
      if (resp.ok) {
        bridgeOnline = true;
        return true;
      }
    } catch {
      // keep waiting
    }
  }
  return false;
}

async function retryFailedAssistantTurn(
  thread: ConversationThread,
  assistant: TurnItem
): Promise<void> {
  if (thread.streaming || !assistant.retryPayload) return;
  assistant.error = undefined;
  assistant.streaming = true;
  assistant.elapsedSec = 0;
  assistant.waitingHint = '正在重连本地 CLI...';
  thread.streaming = true;
  const nextPayload: ChatTurnRequest = {
    ...assistant.retryPayload,
    dialogId: thread.dialogId,
    modelOverride: selectedModelOverride !== 'default' ? selectedModelOverride : undefined,
    effortOverride: selectedEffortOverride !== 'default' ? selectedEffortOverride : undefined,
    sessionId: thread.sessionId || assistant.retryPayload.sessionId
  };
  assistant.retryPayload = nextPayload;
  updateStreamingBadgesAndSendButton();
  if (activeThreadId === thread.threadId) {
    patchAssistantTurnExtrasDom(thread, assistant);
  }
  await executeStreamForThread(thread, nextPayload, assistant, false);
}

// ============================================================================
// Surgical Zero-Jump Incremental DOM Renderer (Thread-Isolated!)
// ============================================================================

function describeToolDisplay(
  toolName: string,
  done: boolean,
  summary?: string
): { iconSvg: string; title: string; subtitle?: string } {
  const lower = toolName.toLowerCase();
  const cleanSummary = summary ? compactDisplayPathsInText(summary) : undefined;
  if (/read_file|view_file|read_resource|^read$/.test(lower)) {
    return {
      iconSvg: ICON_FILE,
      title: done ? '已读取文件' : '正在读取文件',
      subtitle: cleanSummary
    };
  }
  if (/run_command|^command$|^bash$|exec/.test(lower)) {
    return {
      iconSvg: ICON_TERMINAL,
      title: done ? '已运行 1 条命令' : '正在运行命令',
      subtitle: cleanSummary
    };
  }
  if (/grep|search|find|glob|list_dir/.test(lower)) {
    return {
      iconSvg: ICON_BRANCH_SEARCH,
      title: done ? '已检索源码' : '正在检索源码',
      subtitle: cleanSummary
    };
  }
  if (/edit|write|replace|patch|sed/.test(lower)) {
    return {
      iconSvg: ICON_EDIT_PEN,
      title: done ? '已更新文件' : '正在更新文件',
      subtitle: cleanSummary
    };
  }
  return {
    iconSvg: ICON_TERMINAL,
    title: done ? `已执行 ${toolName}` : `正在执行 ${toolName}`,
    subtitle: cleanSummary
  };
}

function buildThoughtTriggerInner(seg: Extract<TimelineSegment, { kind: 'thought' }>): string {
  const dur =
    seg.durationSec && seg.durationSec >= 0.8 ? ` ${Math.round(seg.durationSec)}s` : '';
  const label = seg.done ? `已思考${dur}` : `正在思考...`;
  return `
    <span class="tl-step-icon">${ICON_SPARKLES}</span>
    <span class="tl-step-label">${escapeHtml(label)}</span>
    ${ICON_CHEVRON_RIGHT}
  `;
}

function buildToolTriggerInner(seg: Extract<TimelineSegment, { kind: 'tool' }>): string {
  const desc = describeToolDisplay(seg.toolName, seg.done, seg.summary);
  const subHtml = desc.subtitle
    ? `<span class="tl-step-sub">· ${escapeHtml(desc.subtitle)}</span>`
    : '';
  const hasDetail = Boolean(seg.summary || seg.output || seg.durationSec);
  return `
    <span class="tl-step-icon">${desc.iconSvg}</span>
    <span class="tl-step-label">${escapeHtml(desc.title)}${subHtml}</span>
    ${hasDetail ? ICON_CHEVRON_RIGHT : ''}
  `;
}

function buildToolDrawerText(seg: Extract<TimelineSegment, { kind: 'tool' }>): string {
  const parts: string[] = [];
  if (seg.summary) parts.push(`${seg.toolName}: ${compactDisplayPathsInText(seg.summary)}`);
  if (seg.output) parts.push(compactDisplayPathsInText(seg.output));
  if (typeof seg.durationSec === 'number') parts.push(`耗时 ${seg.durationSec.toFixed(2)}s`);
  return parts.join('\n');
}

function upsertSegmentDomNode(
  turnEl: HTMLElement,
  seg: TimelineSegment,
  insertBeforeSegId?: string
): void {
  const timelineEl = turnEl.querySelector('.assistant-timeline') as HTMLElement | null;
  if (!timelineEl) return;

  const waitingEl = turnEl.querySelector('.tl-waiting') as HTMLElement | null;
  if (waitingEl) waitingEl.style.display = 'none';

  const appendOrInsert = (el: HTMLElement) => {
    if (insertBeforeSegId) {
      const refNode = timelineEl.querySelector(`[data-seg-id="${insertBeforeSegId}"]`);
      if (refNode) {
        timelineEl.insertBefore(el, refNode);
        return;
      }
    }
    timelineEl.appendChild(el);
  };

  let segEl = timelineEl.querySelector(`[data-seg-id="${seg.id}"]`) as HTMLElement | null;

  if (seg.kind === 'thought') {
    if (!segEl) {
      segEl = document.createElement('div');
      segEl.className = `tl-step ${seg.open ? 'open' : ''}`;
      segEl.dataset.segId = seg.id;
      segEl.innerHTML = `
        <button type="button" class="tl-step-trigger ${seg.done ? '' : 'running'}"></button>
        <div class="tl-drawer"></div>
      `;
      const btn = segEl.querySelector('.tl-step-trigger') as HTMLButtonElement;
      btn.addEventListener('click', () => {
        seg.open = !seg.open;
        segEl!.classList.toggle('open', Boolean(seg.open));
      });
      appendOrInsert(segEl);
    }
    const btn = segEl.querySelector('.tl-step-trigger') as HTMLButtonElement;
    const drawer = segEl.querySelector('.tl-drawer') as HTMLDivElement;
    btn.classList.toggle('running', !seg.done);
    btn.innerHTML = buildThoughtTriggerInner(seg);
    drawer.textContent = seg.text.trim();
    return;
  }

  if (seg.kind === 'tool') {
    if (!segEl) {
      segEl = document.createElement('div');
      segEl.className = `tl-step ${seg.open ? 'open' : ''}`;
      segEl.dataset.segId = seg.id;
      segEl.innerHTML = `
        <button type="button" class="tl-step-trigger ${seg.done ? '' : 'running'}"></button>
        <div class="tl-drawer mono"></div>
      `;
      const btn = segEl.querySelector('.tl-step-trigger') as HTMLButtonElement;
      btn.addEventListener('click', () => {
        const detailTxt = buildToolDrawerText(seg);
        if (!detailTxt) return;
        seg.open = !seg.open;
        segEl!.classList.toggle('open', Boolean(seg.open));
      });
      timelineEl.appendChild(segEl);
    }
    const btn = segEl.querySelector('.tl-step-trigger') as HTMLButtonElement;
    const drawer = segEl.querySelector('.tl-drawer') as HTMLDivElement;
    btn.classList.toggle('running', !seg.done);
    btn.innerHTML = buildToolTriggerInner(seg);
    drawer.textContent = buildToolDrawerText(seg);
    return;
  }

  if (seg.kind === 'text') {
    if (!segEl) {
      segEl = document.createElement('div');
      segEl.className = 'md-body';
      segEl.dataset.segId = seg.id;
      timelineEl.appendChild(segEl);
    }
    segEl.innerHTML = renderMarkdown(seg.markdown, false);
  }
}

function patchAssistantHeartbeatDom(assistant: TurnItem): void {
  const turnEl = chatView.querySelector(`[data-turn-id="${assistant.id}"]`) as HTMLElement | null;
  if (!turnEl) return;
  const waitingLabel = turnEl.querySelector('.live-waiting-text') as HTMLElement | null;
  if (waitingLabel && (!assistant.segments || assistant.segments.length === 0)) {
    const suffix =
      assistant.elapsedSec && assistant.elapsedSec > 0 ? ` (${assistant.elapsedSec}s)` : '';
    waitingLabel.textContent = `${assistant.waitingHint || '思考中'}...${suffix}`;
  }
}

function patchAssistantTurnExtrasDom(thread: ConversationThread, assistant: TurnItem): void {
  if (activeThreadId !== thread.threadId) return;
  const turnEl = chatView.querySelector(`[data-turn-id="${assistant.id}"]`) as HTMLElement | null;
  if (!turnEl) return;

  const waitingEl = turnEl.querySelector('.tl-waiting') as HTMLElement | null;
  if (waitingEl) {
    const showWaiting = Boolean(
      assistant.streaming && (!assistant.segments || assistant.segments.length === 0) && !assistant.error
    );
    waitingEl.style.display = showWaiting ? 'inline-flex' : 'none';
    patchAssistantHeartbeatDom(assistant);
  }

  const extrasBox = turnEl.querySelector('.assistant-extras') as HTMLElement | null;
  if (!extrasBox) return;
  extrasBox.innerHTML = '';

  if (assistant.htmlEdit) {
    const banner = document.createElement('div');
    banner.className = 'html-edited-banner';
    if (assistant.htmlEdit.undone) {
      banner.innerHTML = `<span>⏪ 已撤销本次页面修改并还原原 HTML</span>`;
    } else {
      const lineHint = assistant.htmlEdit.locator?.approxLine
        ? `（约第 ${assistant.htmlEdit.locator.approxLine} 行）`
        : '';
      banner.innerHTML = `
        <span>✅ 已原地写入左侧 HTML 并自动刷新</span>
        <span class="html-edited-actions">
          <button type="button" class="act-chip primary" data-act="locate" title="平滑滚动并聚光灯高亮定位到本次修改的 HTML 位置${escapeHtml(lineHint)}">📍 定位修改处</button>
          <button type="button" class="act-chip" data-act="reload">🔄 刷新</button>
          ${assistant.htmlEdit.backupPath ? '<button type="button" class="act-chip" data-act="undo">⏪ 撤销修改</button>' : ''}
        </span>
      `;
      banner
        .querySelector('[data-act="locate"]')
        ?.addEventListener('click', () => void locateDirectHtmlEdit(thread, assistant));
      banner
        .querySelector('[data-act="reload"]')
        ?.addEventListener('click', () => void reloadLeftHtmlTabPreserveScroll());
      banner
        .querySelector('[data-act="undo"]')
        ?.addEventListener('click', () => void undoDirectHtmlEdit(thread, assistant));
    }
    extrasBox.appendChild(banner);
  }

  if (assistant.error) {
    const err = document.createElement('div');
    err.className = 'err-box';
    const msgSpan = document.createElement('span');
    msgSpan.textContent = assistant.error;
    err.appendChild(msgSpan);

    const actWrap = document.createElement('span');
    actWrap.style.display = 'inline-flex';
    actWrap.style.gap = '5px';

    if (!assistant.streaming && assistant.retryPayload) {
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'err-retry-btn';
      retryBtn.textContent = '↻ 重试本轮';
      retryBtn.addEventListener('click', () => void retryFailedAssistantTurn(thread, assistant));
      actWrap.appendChild(retryBtn);
    }

    const copyDiagBtn = document.createElement('button');
    copyDiagBtn.type = 'button';
    copyDiagBtn.className = 'err-retry-btn';
    copyDiagBtn.textContent = '📋 复制诊断';
    copyDiagBtn.addEventListener('click', () => void copyDiagnosticsToClipboard(copyDiagBtn));
    actWrap.appendChild(copyDiagBtn);

    err.appendChild(actWrap);
    extrasBox.appendChild(err);
  }

  if (!assistant.streaming && assistant.text.trim()) {
    const bar = document.createElement('div');
    bar.className = 'turn-bar';

    const btnDistill = document.createElement('button');
    btnDistill.type = 'button';
    btnDistill.className = 'act-chip primary';
    btnDistill.innerHTML = `
      ${ICON_SPARKLES}
      <span>${thread.editingNoteId ? '提炼更新便签' : '钉入折叠便签'}</span>
    `;
    btnDistill.addEventListener('click', () =>
      void openPinSheet(assistant.questionForTurn || '', assistant.text, true)
    );
    bar.appendChild(btnDistill);

    if (assistant.ranInReadOnly && targetFileUrl.startsWith('file://') && !assistant.htmlEdit) {
      const btnWriteHtml = document.createElement('button');
      btnWriteHtml.type = 'button';
      btnWriteHtml.className = 'act-chip';
      btnWriteHtml.title = '自动切换为「可改 HTML」模式，让 CLI 把本轮图表/讲解按原页面排版直接写入 HTML 章节';
      btnWriteHtml.textContent = '✏️ 让 CLI 改入 HTML';
      btnWriteHtml.addEventListener('click', () =>
        void applyAnswerDirectlyIntoHtmlViaCli(assistant.questionForTurn || '')
      );
      bar.appendChild(btnWriteHtml);
    }

    const btnQuick = document.createElement('button');
    btnQuick.type = 'button';
    btnQuick.className = 'act-chip';
    btnQuick.textContent = thread.editingNoteId ? '原话覆盖' : '直接钉便签';
    btnQuick.addEventListener('click', () =>
      void openPinSheet(assistant.questionForTurn || '', assistant.text, false)
    );

    const btnCopy = document.createElement('button');
    btnCopy.type = 'button';
    btnCopy.className = 'act-chip';
    btnCopy.textContent = '复制';
    btnCopy.addEventListener('click', () => {
      void navigator.clipboard.writeText(compactDisplayPathsInText(assistant.text));
      btnCopy.textContent = '已复制';
      setTimeout(() => (btnCopy.textContent = '复制'), 1300);
    });

    bar.appendChild(btnQuick);
    bar.appendChild(btnCopy);
    extrasBox.appendChild(bar);
  }
}

function createTurnDomElement(thread: ConversationThread, t: TurnItem): HTMLElement {
  if (!t.id) t.id = newUid('turn');

  if (t.role === 'user') {
    const group = document.createElement('div');
    group.className = 'turn-user-group';
    group.dataset.turnId = t.id;

    if (t.attachedExcerpt) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'user-quote-card';
      card.title = `点击在左侧原 HTML 页面滚动并聚光灯高亮定位：「${t.attachedExcerpt.slice(0, 140)}」`;
      const subText = t.attachedSectionHeading
        ? `${t.attachedSectionHeading} · 点击跳转原 HTML`
        : '原 HTML 引用片段 · 点击跳转定位';
      card.innerHTML = `
        <span class="user-quote-icon">${LOCATE_PIN_SVG}</span>
        <span class="user-quote-meta">
          <span class="user-quote-title">${escapeHtml(t.attachedExcerpt)}</span>
          <span class="user-quote-sub">${escapeHtml(subText)}</span>
        </span>
      `;
      card.addEventListener('click', () => {
        void jumpToOriginalHtml({
          anchor: t.attachedAnchor || { exact: t.attachedExcerpt!, prefix: '', suffix: '' },
          noteId: t.attachedNoteId,
          sectionHeading: t.attachedSectionHeading,
          fileUrl: t.attachedFileUrl || targetFileUrl
        });
      });
      group.appendChild(card);
    }

    if (t.attachedImages && t.attachedImages.length > 0) {
      const gallery = document.createElement('div');
      gallery.className = 'turn-user-imgs';
      for (const img of t.attachedImages) {
        const thumb = document.createElement('img');
        thumb.className = 'turn-user-img';
        thumb.src = img.dataUrl;
        thumb.alt = img.name;
        thumb.title = `点击放大预览: ${img.name}`;
        thumb.addEventListener('click', () => openImageLightbox(img.dataUrl));
        gallery.appendChild(thumb);
      }
      group.appendChild(gallery);
    }

    if (t.text) {
      const bubble = document.createElement('div');
      bubble.className = 'turn-user-bubble';
      bubble.textContent = t.text;
      group.appendChild(bubble);
    }
    return group;
  }

  const wrap = document.createElement('div');
  wrap.className = 'turn-assistant';
  wrap.dataset.turnId = t.id;

  const segs = ensureTurnSegments(t);
  const showWaiting = Boolean(t.streaming && segs.length === 0 && !t.error);

  wrap.innerHTML = `
    <div class="tl-waiting" style="display:${showWaiting ? 'inline-flex' : 'none'};">
      <span class="tl-waiting-dot"></span>
      <span class="live-waiting-text">${escapeHtml(t.waitingHint || '思考中')}...</span>
    </div>
    <div class="assistant-timeline"></div>
    <div class="assistant-extras" style="display:flex;flex-direction:column;gap:8px;"></div>
  `;

  for (const seg of segs) {
    upsertSegmentDomNode(wrap, seg);
  }

  if (t.htmlEdit || t.error || (!t.streaming && t.text.trim())) {
    requestAnimationFrame(() => patchAssistantTurnExtrasDom(thread, t));
  }

  return wrap;
}

function renderFullTimeline(scrollToBottom = false): void {
  renderChips();
  chatView.innerHTML = '';
  const cur = getActiveThread();

  if (!bridgeOnline) {
    const notice = document.createElement('div');
    notice.className = 'offline-notice';
    notice.innerHTML =
      `<strong>本地守护桥未启动</strong><br>在项目目录运行启动或自启服务命令后点击重连：` +
      `<code>node packages/bridge/dist/cli.js service install</code>` +
      `<button id="btnRetry" class="act-chip primary" type="button">重新连接</button>`;
    chatView.appendChild(notice);
    notice.querySelector('#btnRetry')?.addEventListener('click', async () => {
      await loadConfigFromBridge();
      await refreshModelCatalogForCurrentAgent(false);
      renderFullTimeline(false);
    });
  } else {
    const extVer = chrome.runtime.getManifest?.()?.version || '';
    if (serverBridgeVersion && extVer && serverBridgeVersion !== extVer) {
      const cmp = serverBridgeVersion.localeCompare(extVer, undefined, { numeric: true });
      const vb = document.createElement('div');
      vb.className = 'version-banner';
      if (cmp > 0) {
        vb.innerHTML =
          `💡 检测到本地守护桥已升级至 <strong>v${escapeHtml(serverBridgeVersion)}</strong>（当前浏览器缓存的扩展仍为 v${escapeHtml(extVer)}）：` +
          `<button id="btnHotReloadExt" type="button" class="act-chip primary" style="margin-left:6px;padding:2px 9px;font-size:11.5px;">🔄 一键重载扩展至 v${escapeHtml(serverBridgeVersion)}</button>`;
        vb.querySelector('#btnHotReloadExt')?.addEventListener('click', async () => {
          await flushDialogStateNow();
          chrome.runtime.reload();
        });
      } else {
        vb.innerHTML = `💡 检测到守护桥版本较旧 (扩展 v${escapeHtml(extVer)} · 守护桥 v${escapeHtml(serverBridgeVersion)})：请在项目目录运行 <code>node packages/bridge/dist/cli.js service restart</code> 重启守护桥。`;
      }
      chatView.appendChild(vb);
    }
  }

  if (cur.sessionId && cur.title && cur.title !== '新对话') {
    const badge = document.createElement('div');
    badge.className = 'resumed-banner';
    badge.style.cursor = 'pointer';
    badge.title = `当前 CLI 会话 ID: ${cur.sessionId}（点击切换其他 CLI 对话）`;
    badge.textContent = `🕘 当前对话：${cur.title} (#${cur.sessionId.slice(0, 6)})`;
    badge.addEventListener('click', () => switchToMainTab('threads'));
    chatView.appendChild(badge);
  }

  if (cur.turns.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = `
      <div class="empty-mark">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/>
        </svg>
      </div>
      <h3>精炼源码考证 · 多对话并发切换</h3>
      <p>左侧划词、点选节点或框选截图即可提问；点击顶部「对话列表」可随时查询或切换不同 CLI 会话，切换绝不中断后台流式输出。</p>
      <div class="quick-pills">
        <button id="qpResume" class="quick-pill" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>
          查询 CLI 对话列表
        </button>
        <button id="qpFinder" class="quick-pill" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
          Finder 选工作目录
        </button>
        <button id="qpPick" class="quick-pill" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2"/></svg>
          点选页面段落
        </button>
        <button id="qpCrop" class="quick-pill" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/></svg>
          框选网页截图
        </button>
      </div>
    `;
    chatView.appendChild(empty);
    empty.querySelector('#qpResume')?.addEventListener('click', () => switchToMainTab('threads'));
    empty
      .querySelector('#qpFinder')
      ?.addEventListener('click', () => void triggerFinderDirectoryPick());
    empty.querySelector('#qpPick')?.addEventListener('click', () => btnPicker.click());
    empty
      .querySelector('#qpCrop')
      ?.addEventListener('click', () => void triggerPageScreenshotCrop());
    btnScrollBottom.classList.remove('visible');
    return;
  }

  for (const t of cur.turns) {
    const el = createTurnDomElement(cur, t);
    chatView.appendChild(el);
    if (t.role === 'assistant') {
      patchAssistantTurnExtrasDom(cur, t);
    }
  }

  if (scrollToBottom) {
    maybeAutoScrollChat(true);
  } else {
    syncScrollBottomButtonVisibility();
  }
}

function markOpenThoughtsCompleted(
  thread: ConversationThread,
  assistant: TurnItem
): void {
  const isVisible = activeThreadId === thread.threadId;
  const turnEl = isVisible
    ? (chatView.querySelector(`[data-turn-id="${assistant.id}"]`) as HTMLElement | null)
    : null;
  for (const seg of assistant.segments || []) {
    if (seg.kind === 'thought' && !seg.done) {
      seg.done = true;
      if (turnEl) upsertSegmentDomNode(turnEl, seg);
    }
  }
}

function createTurnEventDispatcher(
  thread: ConversationThread,
  assistant: TurnItem
): {
  handleEvent: (ev: ChatStreamEvent) => void;
  wasDone: () => boolean;
} {
  let receivedDone = false;
  if (!assistant.segments) assistant.segments = [];

  const getVisibleTurnEl = (): HTMLElement | null => {
    if (activeThreadId !== thread.threadId) return null;
    return chatView.querySelector(`[data-turn-id="${assistant.id}"]`) as HTMLElement | null;
  };

  const handleEvent = (ev: ChatStreamEvent) => {
    const segs = assistant.segments!;
    const turnEl = getVisibleTurnEl();
    const isVisible = activeThreadId === thread.threadId;
    thread.updatedAt = Date.now();

    switch (ev.type) {
      case 'meta': {
        if (isVisible) {
          connDot.className = 'conn-dot ok';
          connText.textContent = ev.reusedProcess
            ? `常驻 PID ${ev.pid}`
            : ev.proxyActive
              ? '代理运行'
              : '直连运行';
          const modelInfo = [ev.resolvedModel, ev.resolvedEffort].filter(Boolean).join(' · ');
          connText.title = `${ev.commandPreview}${modelInfo ? ` [${modelInfo}]` : ''} | ${ev.proxyDetail}`;
        }
        const modelInfo = [ev.resolvedModel, ev.resolvedEffort].filter(Boolean).join(' · ');
        appendLog(
          'meta',
          `[${thread.dialogId}] ${ev.commandPreview}${modelInfo ? ` [model=${modelInfo}]` : ''} | ${ev.proxyDetail}`
        );
        break;
      }
      case 'heartbeat': {
        assistant.elapsedSec = ev.elapsedSec;
        if (isVisible) patchAssistantHeartbeatDom(assistant);
        break;
      }
      case 'session': {
        thread.sessionId = ev.sessionId;
        if (assistant.retryPayload) {
          assistant.retryPayload.sessionId = ev.sessionId;
        }
        if (isVisible) syncPillLabels();
        schedulePersistDialogState(false);
        appendLog('meta', `[${thread.dialogId}] 会话 ID: ${ev.sessionId}`);
        break;
      }
      case 'usage': {
        thread.contextUsage = ev.usage;
        if (isVisible) syncPillLabels();
        schedulePersistDialogState(false);
        appendLog(
          'meta',
          `[${thread.dialogId}] CONTEXT: ${ev.usage.contextTokens.toLocaleString()} / ${ev.usage.contextWindowLimit.toLocaleString()} tokens (${ev.usage.usagePercent}%${ev.usage.compacted ? ' · COMPACTED' : ''})`
        );
        break;
      }
      case 'status': {
        appendLog('meta', `[${thread.dialogId}] STATUS: ${ev.label}`);
        const durMatch = ev.label.match(/推理步完成\s*\(([\d.]+)s/);
        if (durMatch) {
          const sec = Number(durMatch[1]);
          const lastThought = [...segs].reverse().find((s) => s.kind === 'thought');
          if (lastThought && lastThought.kind === 'thought' && !lastThought.durationSec) {
            lastThought.durationSec = sec;
            lastThought.done = true;
            if (turnEl) upsertSegmentDomNode(turnEl, lastThought);
          } else {
            assistant.pendingThoughtDurationSec = sec;
          }
        } else {
          assistant.waitingHint = ev.label.replace(/\.{3}$/, '');
          if (isVisible) patchAssistantHeartbeatDom(assistant);
        }
        break;
      }
      case 'thought': {
        assistant.thoughts += (assistant.thoughts ? '\n' : '') + ev.delta;
        appendLog('meta', `[${thread.dialogId}] THINK: ${ev.delta}`);

        const lastSeg = segs[segs.length - 1];
        // If `agy` flushes the final step's `thinking` right when the `agent_response` step completes
        // (after `text_delta` already created the trailing prose `text` segment), place the `✨ 已思考` row
        // right ABOVE that trailing `text` segment so reasoning always precedes the answer!
        const trailingTextSeg = lastSeg && lastSeg.kind === 'text' ? lastSeg : undefined;
        const prevBeforeTrailing =
          trailingTextSeg && segs.length >= 2 ? segs[segs.length - 2] : lastSeg;

        if (
          prevBeforeTrailing &&
          prevBeforeTrailing.kind === 'thought' &&
          (ev.stepIndex === undefined ||
            prevBeforeTrailing.stepIndex === undefined ||
            prevBeforeTrailing.stepIndex === ev.stepIndex)
        ) {
          prevBeforeTrailing.text += ev.stepIndex !== undefined ? `\n${ev.delta}` : ev.delta;
          if (ev.stepIndex !== undefined) prevBeforeTrailing.done = true;
          if (assistant.pendingThoughtDurationSec && !prevBeforeTrailing.durationSec) {
            prevBeforeTrailing.durationSec = assistant.pendingThoughtDurationSec;
            assistant.pendingThoughtDurationSec = undefined;
          }
          if (turnEl) upsertSegmentDomNode(turnEl, prevBeforeTrailing);
        } else {
          markOpenThoughtsCompleted(thread, assistant);
          const newSeg: TimelineSegment = {
            id: newUid('seg'),
            kind: 'thought',
            text: ev.delta,
            stepIndex: ev.stepIndex,
            durationSec: assistant.pendingThoughtDurationSec,
            done: ev.stepIndex !== undefined,
            open: false
          };
          assistant.pendingThoughtDurationSec = undefined;
          if (trailingTextSeg) {
            segs.splice(segs.length - 1, 0, newSeg);
            if (turnEl) upsertSegmentDomNode(turnEl, newSeg, trailingTextSeg.id);
          } else {
            segs.push(newSeg);
            if (turnEl) upsertSegmentDomNode(turnEl, newSeg);
          }
        }
        schedulePersistDialogState(false);
        if (isVisible) maybeAutoScrollChat();
        break;
      }
      case 'tool': {
        markOpenThoughtsCompleted(thread, assistant);
        const baseLabel = ev.summary ? `${ev.name} · ${ev.summary}` : ev.name;

        // Match by exact `stepIndex` first so a single tool step can NEVER produce duplicate rows!
        const matchedByStep =
          ev.stepIndex !== undefined
            ? segs.find(
                (s): s is Extract<TimelineSegment, { kind: 'tool' }> =>
                  s.kind === 'tool' && s.stepIndex === ev.stepIndex
              )
            : undefined;

        if (ev.state === 'done') {
          const existingTool =
            matchedByStep ||
            [...segs]
              .reverse()
              .find(
                (s): s is Extract<TimelineSegment, { kind: 'tool' }> =>
                  s.kind === 'tool' &&
                  !s.done &&
                  s.toolName === ev.name &&
                  (!ev.summary || !s.summary || s.summary === ev.summary)
              );
          if (existingTool) {
            existingTool.done = true;
            if (ev.stepIndex !== undefined) existingTool.stepIndex = ev.stepIndex;
            if (ev.summary && !existingTool.summary) existingTool.summary = ev.summary;
            if (ev.output) existingTool.output = ev.output;
            if (typeof ev.durationSec === 'number') existingTool.durationSec = ev.durationSec;
            if (turnEl) upsertSegmentDomNode(turnEl, existingTool);
          } else {
            const doneSeg: TimelineSegment = {
              id: newUid('seg'),
              kind: 'tool',
              toolName: ev.name,
              stepIndex: ev.stepIndex,
              summary: ev.summary,
              output: ev.output,
              durationSec: ev.durationSec,
              done: true,
              open: false
            };
            segs.push(doneSeg);
            if (turnEl) upsertSegmentDomNode(turnEl, doneSeg);
          }
          const extra = [
            ev.output || '',
            typeof ev.durationSec === 'number' ? `${ev.durationSec.toFixed(2)}s` : ''
          ]
            .filter(Boolean)
            .join(' · ');
          appendLog('tool', `[${thread.dialogId}] TOOL DONE: ${baseLabel}${extra ? ` -> ${extra}` : ''}`);
        } else if (matchedByStep) {
          if (ev.summary && !matchedByStep.summary) matchedByStep.summary = ev.summary;
          if (turnEl) upsertSegmentDomNode(turnEl, matchedByStep);
        } else {
          const startSeg: TimelineSegment = {
            id: newUid('seg'),
            kind: 'tool',
            toolName: ev.name,
            stepIndex: ev.stepIndex,
            summary: ev.summary,
            done: false,
            open: false
          };
          segs.push(startSeg);
          if (turnEl) upsertSegmentDomNode(turnEl, startSeg);
          appendLog('tool', `[${thread.dialogId}] TOOL CALL: ${baseLabel}`);
        }
        schedulePersistDialogState(false);
        if (isVisible) maybeAutoScrollChat();
        break;
      }
      case 'raw': {
        appendLog(ev.stream === 'stderr' ? 'err' : '', `[${ev.stream}] ${ev.line}`);
        break;
      }
      case 'html_modified': {
        assistant.htmlEdit = {
          filePath: ev.filePath,
          backupPath: ev.backupPath,
          undone: false,
          locator: ev.locator
        };
        appendLog('meta', `HTML MODIFIED ON DISK: ${ev.filePath} (backup=${ev.backupPath || 'none'})`);
        void reloadLeftHtmlTabPreserveScroll();
        if (isVisible) {
          patchAssistantTurnExtrasDom(thread, assistant);
          maybeAutoScrollChat();
        }
        schedulePersistDialogState(true);
        break;
      }
      case 'delta': {
        markOpenThoughtsCompleted(thread, assistant);
        assistant.text += ev.text;

        const lastSeg = segs[segs.length - 1];
        if (lastSeg && lastSeg.kind === 'text') {
          lastSeg.markdown += ev.text;
          if (turnEl) upsertSegmentDomNode(turnEl, lastSeg);
        } else {
          const trimmedStart = ev.text.replace(/^\n+/, '');
          if (trimmedStart) {
            const textSeg: TimelineSegment = {
              id: newUid('seg'),
              kind: 'text',
              markdown: trimmedStart
            };
            segs.push(textSeg);
            if (turnEl) upsertSegmentDomNode(turnEl, textSeg);
          }
        }
        schedulePersistDialogState(false);
        if (isVisible) {
          maybeAutoScrollChat();
        } else if (activeMainTab === 'threads') {
          renderThreadsListView();
        }
        break;
      }
      case 'error': {
        assistant.error = ev.message;
        appendLog('err', `[${thread.dialogId}] ERROR: ${ev.message}`);
        if (isVisible) {
          patchAssistantTurnExtrasDom(thread, assistant);
          maybeAutoScrollChat();
        }
        schedulePersistDialogState(true);
        break;
      }
      case 'done': {
        receivedDone = true;
        if (ev.sessionId) thread.sessionId = ev.sessionId;
        if (ev.fullText && !assistant.text) {
          assistant.text = ev.fullText;
          const textSeg: TimelineSegment = {
            id: newUid('seg'),
            kind: 'text',
            markdown: ev.fullText
          };
          segs.push(textSeg);
          if (turnEl) upsertSegmentDomNode(turnEl, textSeg);
        }
        for (const s of segs) {
          if ((s.kind === 'thought' || s.kind === 'tool') && !s.done) {
            s.done = true;
            if (turnEl) upsertSegmentDomNode(turnEl, s);
          }
        }
        if (isVisible) syncPillLabels();
        schedulePersistDialogState(true);
        appendLog('meta', `[${thread.dialogId}] <<< 本轮完成 (${assistant.text.length} chars)`);
        break;
      }
    }
  };

  return { handleEvent, wasDone: () => receivedDone };
}

async function consumeSseResponse(
  resp: Response,
  handleEvent: (ev: ChatStreamEvent) => void
): Promise<void> {
  if (!resp.body) return;
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sepIdx: number;
    while ((sepIdx = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      for (const line of frame.split('\n')) {
        if (line.startsWith('data:')) {
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;
          try {
            handleEvent(JSON.parse(jsonStr) as ChatStreamEvent);
          } catch {
            // ignore
          }
        }
      }
    }
  }
}

async function reattachAllActiveBridgeStreams(): Promise<void> {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'bridge:getActiveTurns' });
    const serverTurns = Array.isArray(res?.turns)
      ? (res.turns as {
          dialogId: string;
          agentId: string;
          sessionId?: string;
          titleHint?: string;
          finished: boolean;
        }[])
      : [];
    const serverByDialog = new Map(serverTurns.map((t) => [t.dialogId, t]));

    for (const thr of threadsById.values()) {
      const lastTurn = thr.turns[thr.turns.length - 1];
      const serverInfo = serverByDialog.get(thr.dialogId);
      if (serverInfo?.sessionId && serverInfo.agentId === thr.agentId && !thr.sessionId) {
        thr.sessionId = serverInfo.sessionId;
      }
      if (
        (lastTurn?.role === 'assistant' && lastTurn.streaming) ||
        (serverInfo && !serverInfo.finished)
      ) {
        void reattachBackgroundTurnForThread(thr);
      }
    }
  } catch {
    for (const thr of threadsById.values()) {
      const lastTurn = thr.turns[thr.turns.length - 1];
      if (lastTurn?.role === 'assistant' && lastTurn.streaming) {
        void reattachBackgroundTurnForThread(thr);
      }
    }
  }
}

async function reattachBackgroundTurnForThread(thread: ConversationThread): Promise<void> {
  let lastTurn = thread.turns[thread.turns.length - 1];
  if (!lastTurn || lastTurn.role !== 'assistant') {
    lastTurn = {
      id: newUid('turn'),
      role: 'assistant',
      text: '',
      thoughts: '',
      steps: [],
      segments: [],
      streaming: true
    };
    thread.turns.push(lastTurn);
  }

  const ac = new AbortController();
  streamAbortsByThreadId.set(thread.threadId, ac);
  thread.streaming = true;
  updateStreamingBadgesAndSendButton();

  try {
    const { baseUrl, headers } = await getBridgeAuthInfo();
    const resp = await fetch(
      `${baseUrl}/api/chat/attach?dialogId=${encodeURIComponent(thread.dialogId)}`,
      {
        method: 'GET',
        headers,
        signal: ac.signal
      }
    );

    const ct = resp.headers.get('content-type') || '';
    if (!resp.ok || ct.includes('application/json')) {
      lastTurn.streaming = false;
      for (const s of lastTurn.segments || []) {
        if (s.kind === 'thought' || s.kind === 'tool') s.done = true;
      }
      return;
    }

    lastTurn.text = '';
    lastTurn.thoughts = '';
    lastTurn.steps = [];
    lastTurn.segments = [];
    lastTurn.error = undefined;
    lastTurn.streaming = true;

    if (activeThreadId === thread.threadId) {
      const turnEl = chatView.querySelector(`[data-turn-id="${lastTurn.id}"]`) as HTMLElement | null;
      const timelineEl = turnEl?.querySelector('.assistant-timeline') as HTMLElement | null;
      if (timelineEl) timelineEl.innerHTML = '';
    }

    const dispatcher = createTurnEventDispatcher(thread, lastTurn);
    appendLog('meta', `已重连后台持续运行的对话流 (dialog=${thread.dialogId})`);
    await consumeSseResponse(resp, dispatcher.handleEvent);
  } catch (err: any) {
    if (!ac.signal.aborted) {
      appendLog('err', `重连后台对话流异常: ${err?.message || err}`);
    }
  } finally {
    streamAbortsByThreadId.delete(thread.threadId);
    thread.streaming = false;
    lastTurn.streaming = false;
    updateStreamingBadgesAndSendButton();
    if (activeThreadId === thread.threadId) {
      patchAssistantTurnExtrasDom(thread, lastTurn);
      maybeAutoScrollChat();
    } else if (activeMainTab === 'threads') {
      renderThreadsListView();
    }
    schedulePersistDialogState(true);
  }
}

async function executeStreamForThread(
  thread: ConversationThread,
  payload: ChatTurnRequest,
  assistant: TurnItem,
  allowAutoRecover: boolean
): Promise<void> {
  appendLog(
    'meta',
    `>>> 发送提问 [${payload.agentId}] dialog=${payload.dialogId} model=${payload.modelOverride || 'default'} effort=${payload.effortOverride || 'default'} imgs=${payload.images?.length || 0} workdir=${payload.repoAliases?.[0] || 'none'}`
  );

  const ac = new AbortController();
  streamAbortsByThreadId.set(thread.threadId, ac);
  thread.streaming = true;
  updateStreamingBadgesAndSendButton();
  const dispatcher = createTurnEventDispatcher(thread, assistant);

  let willAutoRetry = false;
  try {
    const { baseUrl, headers } = await getBridgeAuthInfo();
    const resp = await fetch(`${baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: ac.signal
    });

    if (!resp.ok || !resp.body) {
      const errJson = await resp.json().catch(() => ({}));
      throw new Error(errJson?.error || `Bridge HTTP ${resp.status}`);
    }

    await consumeSseResponse(resp, dispatcher.handleEvent);
  } catch (err: any) {
    if (!ac.signal.aborted) {
      if (allowAutoRecover && !dispatcher.wasDone() && assistant.text.length === 0) {
        assistant.waitingHint = '连接闪断，正在自动重连';
        if (activeThreadId === thread.threadId) patchAssistantHeartbeatDom(assistant);
        appendLog('meta', `检测到连接闪断 (${err?.message || err})，正在等待 Bridge 恢复后自动续传...`);
        const online = await waitForBridgeOnline(4, 900);
        if (online && !ac.signal.aborted) {
          willAutoRetry = true;
          const resumedPayload: ChatTurnRequest = {
            ...payload,
            sessionId: thread.sessionId || payload.sessionId
          };
          assistant.retryPayload = resumedPayload;
          await executeStreamForThread(thread, resumedPayload, assistant, false);
          return;
        }
      }
      assistant.error = `流式连接中断: ${err?.message || String(err)}`;
      appendLog('err', assistant.error);
    } else {
      appendLog('meta', `[${thread.dialogId}] 已手动停止当前生成`);
      // Smart Early-Abort Recovery: If user stopped immediately (e.g. hit Enter with a typo before any output arrived),
      // clean up the empty zombie turn pair and restore the draft back into `#promptInput` for 1s editing!
      if (!assistant.text.trim() && (!assistant.segments || assistant.segments.length === 0)) {
        const aIdx = thread.turns.indexOf(assistant);
        const maybeUser = aIdx > 0 && thread.turns[aIdx - 1]?.role === 'user' ? thread.turns[aIdx - 1] : null;
        if (aIdx >= 0) {
          thread.turns.splice(maybeUser ? aIdx - 1 : aIdx, maybeUser ? 2 : 1);
        }
        if (activeThreadId === thread.threadId) {
          if (maybeUser) {
            chatView.querySelector(`[data-turn-id="${maybeUser.id}"]`)?.remove();
          }
          chatView.querySelector(`[data-turn-id="${assistant.id}"]`)?.remove();
          if (maybeUser?.text && !promptInput.value.trim()) {
            promptInput.value = maybeUser.text;
            promptInput.style.height = 'auto';
            promptInput.style.height = `${Math.min(150, promptInput.scrollHeight)}px`;
            if (maybeUser.attachedAnchor && !activeAnchor) {
              activeAnchor = maybeUser.attachedAnchor;
            }
            if (maybeUser.attachedImages?.length) {
              stagedImages = [...maybeUser.attachedImages, ...stagedImages];
            }
            renderChips();
            promptInput.focus();
            promptInput.setSelectionRange(promptInput.value.length, promptInput.value.length);
          }
          if (thread.turns.length === 0) {
            renderFullTimeline(false);
          }
        }
      }
    }
  } finally {
    if (!willAutoRetry) {
      streamAbortsByThreadId.delete(thread.threadId);
      thread.streaming = false;
      assistant.streaming = false;
      const isVisible = activeThreadId === thread.threadId;
      const turnEl = isVisible
        ? (chatView.querySelector(`[data-turn-id="${assistant.id}"]`) as HTMLElement | null)
        : null;
      for (const s of assistant.segments || []) {
        if ((s.kind === 'thought' || s.kind === 'tool') && !s.done) {
          s.done = true;
          if (turnEl) upsertSegmentDomNode(turnEl, s);
        }
      }
      updateStreamingBadgesAndSendButton();
      if (isVisible) {
        connText.textContent = thread.sessionId
          ? `续聊 #${thread.sessionId.slice(0, 6)}`
          : '已就绪';
        patchAssistantTurnExtrasDom(thread, assistant);
        maybeAutoScrollChat();
      } else if (activeMainTab === 'threads') {
        renderThreadsListView();
      }
      schedulePersistDialogState(true);
    }
  }
}

async function reloadLeftHtmlTabPreserveScroll(): Promise<void> {
  await syncActiveTab(false);
  if (!targetTabId) return;
  const ack = await chrome.tabs
    .sendMessage(targetTabId, { type: 'pin-agent:reload-preserve-scroll' })
    .catch(() => null);
  if (!ack?.ok) {
    await chrome.tabs.reload(targetTabId).catch(() => {});
  }
}

async function locateDirectHtmlEdit(
  thread: ConversationThread,
  turn: TurnItem
): Promise<void> {
  if (!turn.htmlEdit) return;
  let loc = turn.htmlEdit.locator;

  // Retroactive on-demand diff lookup for turns recorded before v0.6.2 (when `.pin-backup` exists)
  if (!loc && turn.htmlEdit.backupPath) {
    try {
      const { baseUrl, headers } = await getBridgeAuthInfo();
      const resp = await fetch(`${baseUrl}/api/html/diff-locator`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          filePath: turn.htmlEdit.filePath,
          backupPath: turn.htmlEdit.backupPath
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data?.ok && data.locator) {
        loc = data.locator as HtmlModifiedLocator;
        turn.htmlEdit.locator = loc;
        schedulePersistDialogState(false);
      }
    } catch {
      // fall through to text / user-turn anchor heuristics
    }
  }

  // Fallback heuristics: extract `#note-...` or `#id` mentioned in assistant summary or preceding user quote
  const turnIdx = thread.turns.indexOf(turn);
  const prevUser =
    turnIdx > 0 && thread.turns[turnIdx - 1]?.role === 'user'
      ? thread.turns[turnIdx - 1]
      : undefined;
  const noteIdFromText = turn.text.match(/#(note-[A-Za-z0-9_-]+)/)?.[1];
  const elIdFromText = turn.text.match(/`#([A-Za-z][A-Za-z0-9_-]{2,})`/)?.[1];

  await jumpToOriginalHtml({
    fileUrl: turn.htmlEdit.filePath || prevUser?.attachedFileUrl || targetFileUrl,
    noteId: loc?.noteId || noteIdFromText || prevUser?.attachedNoteId,
    elementId: loc?.elementId || (elIdFromText !== noteIdFromText ? elIdFromText : undefined),
    expandNote: true,
    anchor: loc?.anchor || prevUser?.attachedAnchor || undefined,
    sectionHeading: loc?.sectionHeading || prevUser?.attachedSectionHeading
  });
}

async function undoDirectHtmlEdit(
  thread: ConversationThread,
  turn: TurnItem
): Promise<void> {
  if (!turn.htmlEdit?.backupPath || turn.htmlEdit.undone) return;
  try {
    const { baseUrl, headers } = await getBridgeAuthInfo();
    const resp = await fetch(`${baseUrl}/api/html/restore-backup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        filePath: turn.htmlEdit.filePath,
        backupPath: turn.htmlEdit.backupPath
      })
    });
    const res = await resp.json().catch(() => ({}));
    if (!resp.ok || !res?.ok) {
      throw new Error(res?.error || `HTTP ${resp.status}`);
    }
    turn.htmlEdit.undone = true;
    appendLog('meta', `已撤销 HTML 原地修改并恢复备份: ${turn.htmlEdit.backupPath}`);
    await reloadLeftHtmlTabPreserveScroll();
    patchAssistantTurnExtrasDom(thread, turn);
    schedulePersistDialogState(true);
  } catch (err: any) {
    alert(`撤销修改失败: ${err?.message || err}`);
  }
}

async function applyAnswerDirectlyIntoHtmlViaCli(question: string): Promise<void> {
  const cur = getActiveThread();
  if (cur.streaming) return;
  readOnlyMode = false;
  hasExplicitReadOnlyPref = true;
  await chrome.storage.local.set({ userReadOnlyPref: false });
  syncPillLabels();
  promptInput.value = `请把刚才关于「${question.slice(0, 60)}」的绘图/表格与详细拆解，按照当前本地 HTML 页面原有的排版样式直接原地写入我选中的章节中（不要破坏其余内容）。`;
  await sendTurn();
}

// --- Sticky-Note Sheet & Fast AI Distillation ---
let activeDistillAbort: AbortController | null = null;
let activeDistillTimer: number | null = null;
let userManuallyEditedDraft = false;
let cachedInstantDraft: DistilledNoteDraft | null = null;
let cachedAiDraft: DistilledNoteDraft | null = null;
let showingAiDraft = false;

for (const el of [draftBadgeTitle, draftCardTitle, draftSource, draftLead, draftBody]) {
  el.addEventListener('input', () => {
    userManuallyEditedDraft = true;
  });
}

function stopActiveDistill(): void {
  if (activeDistillTimer !== null) {
    clearInterval(activeDistillTimer);
    activeDistillTimer = null;
  }
  if (activeDistillAbort) {
    activeDistillAbort.abort();
    activeDistillAbort = null;
  }
}

function buildInstantNoteDraft(
  selectedText: string,
  question: string,
  rawAnswerMd: string
): DistilledNoteDraft {
  const answerMd = compactDisplayPathsInText(rawAnswerMd);
  const cleanQ = question.replace(/\s+/g, ' ').trim();
  const cleanSel = selectedText.replace(/\s+/g, ' ').trim();

  const isVagueQ = /^(啥玩意|看不懂|没看懂|什么意思|解释一下|讲讲|说说)[，,。？?!！\s]*/.test(cleanQ);
  const titleSeed = (!isVagueQ && cleanQ ? cleanQ : cleanSel || cleanQ || '源码便签')
    .replace(/^[L1-3]+\s*一句话定调[：:]\s*/i, '')
    .trim();
  const shortTitle = titleSeed.slice(0, 15) || '源码便签';
  const cardTitle =
    !isVagueQ && cleanQ
      ? cleanQ
      : cleanSel
        ? `拆解：${cleanSel.slice(0, 38)}${cleanSel.length > 38 ? '...' : ''}`
        : shortTitle;

  const srcMatch =
    answerMd.match(
      /`([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*\.[A-Z][A-Za-z0-9_]*):(\d+(?:-\d+)?)`/
    ) ||
    answerMd.match(
      /\b([A-Za-z0-9_./-]+\.(?:java|ts|tsx|js|py|go|rs|cpp|c|xml|yaml|yml|sql|kt)):(\d+(?:-\d+)?)\b/
    );
  const sourceBadge = srcMatch ? compactDisplaySourceRef(`${srcMatch[1]}:${srcMatch[2]}`) : '';

  const contentLines = answerMd
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('```') && !l.startsWith('|') && !/^---+$/.test(l));
  const summaryLine =
    contentLines.find((l) => l.startsWith('>') || /一句话|核心结论|本质/.test(l)) ||
    contentLines[0] ||
    '';
  const cleanSummary = escapeHtml(summaryLine.replace(/^>\s*/, '').replace(/^#{1,4}\s*/, ''))
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .slice(0, 220);
  const leadHtml = cleanSummary
    ? cleanSummary.startsWith('💡')
      ? cleanSummary
      : `💡 一句话破题：${cleanSummary}`
    : '';

  return {
    badgeTitle: shortTitle,
    cardTitle,
    sourceBadge,
    leadHtml,
    bodyHtml: renderMarkdown(answerMd, true)
  };
}

function renderDistillTogglePill(): void {
  if (!cachedAiDraft || !cachedInstantDraft) return;
  distillStatus.style.display = 'inline-flex';
  distillStatus.innerHTML = showingAiDraft
    ? `<span style="color:var(--emerald)">✓</span> AI 已精炼 · <button type="button" id="btnToggleDraftMode">切换完整原版</button>`
    : `当前为完整原版 · <button type="button" id="btnToggleDraftMode">切回 AI 精炼版</button>`;
  distillStatus.querySelector('#btnToggleDraftMode')?.addEventListener('click', () => {
    showingAiDraft = !showingAiDraft;
    fillDraft(showingAiDraft ? cachedAiDraft! : cachedInstantDraft!);
    userManuallyEditedDraft = false;
    renderDistillTogglePill();
  });
}

async function openPinSheet(
  question: string,
  answerMd: string,
  aiDistill: boolean
): Promise<void> {
  const cur = getActiveThread();
  const recentUserAnchor = [...cur.turns]
    .reverse()
    .find((t) => t.role === 'user' && t.attachedAnchor?.exact)?.attachedAnchor;
  const pinAnchor = activeAnchor || lastInferredCropAnchor || recentUserAnchor || null;
  if (!cur.editingNoteId && !pinAnchor) {
    alert('请先在左侧页面划词、点选节点或框选网页截图定位一个段落，再钉入便签。');
    return;
  }
  if (!activeAnchor && pinAnchor) {
    activeAnchor = pinAnchor;
  }

  stopActiveDistill();
  userManuallyEditedDraft = false;
  cachedAiDraft = null;
  showingAiDraft = false;

  const instantDraft = buildInstantNoteDraft(activeAnchor?.exact || '', question, answerMd);
  cachedInstantDraft = instantDraft;
  fillDraft(instantDraft);
  btnConfirmPin.disabled = false;
  btnConfirmPin.textContent = '保存并钉入段落';
  sheetMask.classList.add('open');

  if (!aiDistill) {
    distillStatus.style.display = 'none';
    return;
  }

  const ac = new AbortController();
  activeDistillAbort = ac;
  const startedAt = Date.now();

  const updateRunningPill = () => {
    const sec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    distillStatus.style.display = 'inline-flex';
    distillStatus.innerHTML = `<span class="spinner"></span> <span>AI 精炼浓缩中 (${sec}s)...</span> <button type="button" id="btnSkipDistill">使用当前完整版</button>`;
    distillStatus.querySelector('#btnSkipDistill')?.addEventListener('click', () => {
      stopActiveDistill();
      distillStatus.style.display = 'none';
    });
  };
  updateRunningPill();
  activeDistillTimer = window.setInterval(updateRunningPill, 1000);

  try {
    const { baseUrl, headers } = await getBridgeAuthInfo();
    const cleanRepoAliases =
      selectedRepoAlias && selectedRepoAlias !== HTML_DIR_WORKSPACE_ALIAS
        ? [selectedRepoAlias]
        : [];
    const resp = await fetch(`${baseUrl}/api/distill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        agentId: selectedAgentId,
        proxyOverride,
        templateId: config?.defaultTemplateId,
        repoAliases: cleanRepoAliases,
        sessionId: cur.sessionId,
        selectedText: activeAnchor?.exact || '',
        question,
        answerMarkdown: compactDisplayPathsInText(answerMd)
      }),
      signal: ac.signal
    });
    const res = await resp.json().catch(() => ({}));
    if (ac.signal.aborted) return;

    if (resp.ok && res?.ok && res.draft) {
      const draft = res.draft as DistilledNoteDraft;
      if (!draft.bodyHtml || draft.bodyHtml.replace(/<[^>]+>/g, '').trim().length < 8) {
        draft.bodyHtml = instantDraft.bodyHtml;
      }
      cachedAiDraft = draft;
      if (!userManuallyEditedDraft) {
        showingAiDraft = true;
        fillDraft(draft);
      }
      renderDistillTogglePill();
    } else {
      distillStatus.style.display = 'none';
    }
  } catch {
    if (!ac.signal.aborted) {
      distillStatus.style.display = 'none';
    }
  } finally {
    if (activeDistillTimer !== null) {
      clearInterval(activeDistillTimer);
      activeDistillTimer = null;
    }
    if (activeDistillAbort === ac) {
      activeDistillAbort = null;
    }
  }
}

function fillDraft(d: DistilledNoteDraft): void {
  draftBadgeTitle.value = d.badgeTitle || '源码便签';
  draftCardTitle.value = d.cardTitle || d.badgeTitle || '源码便签';
  draftSource.value = d.sourceBadge ? compactDisplaySourceRef(d.sourceBadge) : '';
  draftLead.value = d.leadHtml ? compactDisplayPathsInText(d.leadHtml) : '';
  draftBody.value = d.bodyHtml ? compactDisplayPathsInText(d.bodyHtml) : '';
}

const hideSheet = () => {
  stopActiveDistill();
  distillStatus.style.display = 'none';
  sheetMask.classList.remove('open');
};
btnCloseSheet.addEventListener('click', hideSheet);
btnCancelSheet.addEventListener('click', hideSheet);

btnConfirmPin.addEventListener('click', async () => {
  stopActiveDistill();
  await syncActiveTab(true);
  if (!targetFileUrl.startsWith('file://')) {
    alert('当前左侧页面不是本地 file:// HTML 文件，无法直接写回磁盘。');
    return;
  }

  const cur = getActiveThread();
  const now = new Date().toISOString();
  const noteId = cur.editingNoteId || `note-pa-${Date.now().toString(36)}`;
  const theme = (draftTheme.value as NoteTheme) || 'amber';
  const mode = cur.editingNoteId ? 'update' : 'insert';
  const cleanRepoAlias =
    selectedRepoAlias && selectedRepoAlias !== HTML_DIR_WORKSPACE_ALIAS
      ? selectedRepoAlias
      : undefined;

  const rawBadgeSrc = draftSource.value.trim();
  const note: StickyNotePayload = {
    id: noteId,
    badgeTitle: draftBadgeTitle.value.trim() || '源码便签',
    cardTitle: draftCardTitle.value.trim() || draftBadgeTitle.value.trim() || '源码便签',
    sourceBadge: rawBadgeSrc ? compactDisplaySourceRef(rawBadgeSrc) : undefined,
    leadHtml: draftLead.value.trim() ? compactDisplayPathsInText(draftLead.value.trim()) : undefined,
    bodyHtml: compactDisplayPathsInText(draftBody.value.trim() || '<p></p>'),
    anchor: activeAnchor || { exact: '', prefix: '', suffix: '' },
    agentId: cur.agentId,
    sessionId: cur.sessionId,
    repoAlias: cleanRepoAlias,
    theme,
    createdAt: now,
    updatedAt: now
  };

  btnConfirmPin.disabled = true;
  btnConfirmPin.textContent = '写入中...';

  try {
    const { baseUrl, headers } = await getBridgeAuthInfo();
    const saveResp = await fetch(`${baseUrl}/api/html/save`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        filePath: targetFileUrl,
        note,
        theme,
        mode
      })
    });
    const res = await saveResp.json().catch(() => ({}));
    if (!saveResp.ok || !res?.ok) throw new Error(res?.error || '保存失败');

    if (targetTabId) {
      await chrome.tabs
        .sendMessage(targetTabId, {
          type: 'pin-agent:hot-mount-note',
          note,
          mode
        })
        .catch(() => {});
    }
    hideSheet();
  } catch (err: any) {
    alert(`写入失败: ${err?.message || err}`);
  } finally {
    btnConfirmPin.disabled = false;
    btnConfirmPin.textContent = '保存并钉入段落';
  }
});

function renderMarkdown(rawMd: string, forStickyNote = false): string {
  const md = compactDisplayPathsInText(rawMd);
  const escaped = escapeHtml(md);
  const codeBlocks: string[] = [];
  const tokenized = escaped.replace(/```([\w-]*)\n([\s\S]*?)```/g, (_m, lang, code) => {
    const idx = codeBlocks.length;
    if (forStickyNote) {
      codeBlocks.push(`<pre class="sn-diagram"><code>${code.trimEnd()}</code></pre>`);
    } else {
      const langLabel = (lang || 'code').trim();
      codeBlocks.push(
        `<div class="code-card"><div class="code-card-head"><span>${langLabel}</span><button type="button" class="code-copy-btn">复制</button></div><pre><code>${code.trimEnd()}</code></pre></div>`
      );
    }
    return `@@CB_${idx}@@`;
  });

  const inline = (s: string) =>
    s
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, href) => {
        if (/^https?:\/\//i.test(href)) {
          return `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
        }
        return `<code>${compactDisplaySourceRef(href) || label}</code>`;
      });

  const rawLines = tokenized.split(/\r?\n/);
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
    if (/^@@CB_\d+@@$/.test(line)) {
      closeList();
      out.push(line);
      continue;
    }

    if (
      line.startsWith('|') &&
      i + 1 < rawLines.length &&
      /^\|\s*:?-{2,}/.test(rawLines[i + 1].trim())
    ) {
      closeList();
      const parseRow = (r: string) =>
        r
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => inline(c.trim()));

      const headers = parseRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < rawLines.length && rawLines[i].trim().startsWith('|')) {
        rows.push(parseRow(rawLines[i].trim()));
        i++;
      }
      i--;

      const thead = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
        .join('')}</tbody>`;
      if (forStickyNote) {
        out.push(`<table class="sn-table">${thead}${tbody}</table>`);
      } else {
        out.push(`<div class="table-scroll"><table>${thead}${tbody}</table></div>`);
      }
      continue;
    }

    if (line.startsWith('&gt;')) {
      closeList();
      const inner = inline(line.replace(/^&gt;\s*/, ''));
      out.push(forStickyNote ? `<div class="sn-talk">${inner}</div>` : `<blockquote>${inner}</blockquote>`);
      continue;
    }

    const h = line.match(/^(#{1,4})\s+(.+)$/);
    if (h) {
      closeList();
      out.push(forStickyNote ? `<p><strong>${inline(h[2])}</strong></p>` : `<h4>${inline(h[2])}</h4>`);
      continue;
    }

    const ul = line.match(/^[-*•]\s+(.+)$/);
    if (ul) {
      if (listTag !== 'ul') {
        closeList();
        out.push('<ul>');
        listTag = 'ul';
      }
      out.push(`<li>${inline(ul[1])}</li>`);
      continue;
    }

    const ol = line.match(/^\d+[.)]\s+(.+)$/);
    if (ol) {
      if (listTag !== 'ol') {
        closeList();
        out.push('<ol>');
        listTag = 'ol';
      }
      out.push(`<li>${inline(ol[1])}</li>`);
      continue;
    }

    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();

  return out.join('\n').replace(/@@CB_(\d+)@@/g, (_m, i) => codeBlocks[Number(i)] || '');
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

void init();
