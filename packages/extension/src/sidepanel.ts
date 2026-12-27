import {
  HTML_DIR_WORKSPACE_ALIAS,
  type AgentProxyMode,
  type ChatImageAttachment,
  type ChatStreamEvent,
  type ChatTurnRequest,
  type CliEffortOption,
  type CliModelCatalog,
  type CliModelFamilyOption,
  type CliSessionHistoryTurn,
  type CliSessionSummary,
  type DistilledNoteDraft,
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

interface PerAgentModelPref {
  modelOverride: string;
  effortOverride: string;
}

interface PersistedDialogSnapshot {
  dialogId: string;
  sessionId?: string;
  resumedSessionTitle?: string;
  selectedAgentId: string;
  proxyOverride: AgentProxyMode;
  selectedRepoAlias: string;
  readOnlyMode: boolean;
  editingNoteId?: string;
  followupTitle?: string;
  targetFileUrl?: string;
  targetPageTitle?: string;
  targetSectionHeading?: string;
  activeAnchor?: TextQuoteAnchor | null;
  turns: TurnItem[];
  updatedAt: number;
}

const DIALOG_STORAGE_KEY = 'pinAgentActiveDialogState';

const tabChat = document.getElementById('tabChat') as HTMLButtonElement;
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

let currentDialogId = newUid('dlg');
let selectedAgentId = 'agy';
let selectedModelOverride = 'default';
let selectedEffortOverride = 'default';
let proxyOverride: AgentProxyMode = 'auto';
let selectedRepoAlias = '';
let readOnlyMode = true;
let hasExplicitReadOnlyPref = false;
let includeAllDirsInHistory = false;
let logFilter: 'all' | 'err' | 'tool' = 'all';
let sessionId: string | undefined;
let resumedSessionTitle = '';
let editingNoteId: string | undefined;
let followupTitle = '';

let targetTabId: number | undefined;
let targetFileUrl = '';
let targetPageTitle = '';
let targetSectionHeading = '';
let targetSurroundingText = '';
let activeAnchor: TextQuoteAnchor | null = null;
let lastInferredCropAnchor: TextQuoteAnchor | null = null;
let stagedImages: StagedImageItem[] = [];

const MAX_STAGED_IMAGES = 4;

let turns: TurnItem[] = [];
let cliLogs: { cls: string; text: string }[] = [];
let isStreaming = false;
let activeStreamAbort: AbortController | null = null;
let persistTimer: number | null = null;

// Smart Sticky-Bottom Scroll State (Never resets or fights user scroll!)
let isPinnedToBottom = true;
let programmaticScrollInFlight = false;

const PROXY_LABELS: Record<AgentProxyMode, string> = {
  auto: '智能代理',
  on: '开启代理',
  off: '直连',
  custom: '独立代理'
};

// Crisp ChatGPT / Antigravity Inline SVGs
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

// Instant detach when user flicks mouse wheel or trackpad upward!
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

// 1-Click Code Block Copy via Event Delegation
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

async function init(): Promise<void> {
  const stored = await chrome.storage.local.get([
    'uiTheme',
    'lastRepoAlias',
    'userReadOnlyPref',
    'perAgentModelPrefs',
    DIALOG_STORAGE_KEY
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

  let restoredStreamingDialogId: string | null = null;
  const savedDialog = stored[DIALOG_STORAGE_KEY] as PersistedDialogSnapshot | undefined;
  if (savedDialog && savedDialog.dialogId && Array.isArray(savedDialog.turns)) {
    currentDialogId = savedDialog.dialogId;
    sessionId = savedDialog.sessionId;
    resumedSessionTitle = savedDialog.resumedSessionTitle || '';
    selectedAgentId = savedDialog.selectedAgentId || selectedAgentId;
    proxyOverride = savedDialog.proxyOverride || proxyOverride;
    if (savedDialog.selectedRepoAlias !== undefined) {
      selectedRepoAlias = savedDialog.selectedRepoAlias;
    }
    if (typeof savedDialog.readOnlyMode === 'boolean') {
      readOnlyMode = savedDialog.readOnlyMode;
      hasExplicitReadOnlyPref = true;
    }
    editingNoteId = savedDialog.editingNoteId;
    followupTitle = savedDialog.followupTitle || '';
    targetFileUrl = savedDialog.targetFileUrl || '';
    targetPageTitle = savedDialog.targetPageTitle || '';
    targetSectionHeading = savedDialog.targetSectionHeading || '';
    activeAnchor = savedDialog.activeAnchor || null;
    turns = savedDialog.turns.map((t) => {
      if (!t.id) t.id = newUid('turn');
      if (t.role === 'assistant') ensureTurnSegments(t);
      return t;
    });

    const lastTurn = turns[turns.length - 1];
    if (lastTurn && lastTurn.role === 'assistant' && lastTurn.streaming) {
      restoredStreamingDialogId = currentDialogId;
    }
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
      !savedDialog?.updatedAt ||
      (incoming.updatedAt && incoming.updatedAt > savedDialog.updatedAt)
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
  renderFullTimeline(true);

  if (restoredStreamingDialogId && bridgeOnline) {
    void reattachBackgroundTurnIfAny(restoredStreamingDialogId);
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
    const recentTurns = turns.slice(-40);
    const compactTurns: TurnItem[] = await Promise.all(
      recentTurns.map(async (t) => ({
        ...t,
        retryPayload: t.retryPayload ? { ...t.retryPayload, images: undefined } : undefined,
        attachedImages: t.attachedImages
          ? await Promise.all(t.attachedImages.map((im) => compactImageForStorage(im)))
          : undefined
      }))
    );

    const snapshot: PersistedDialogSnapshot = {
      dialogId: currentDialogId,
      sessionId,
      resumedSessionTitle: resumedSessionTitle || undefined,
      selectedAgentId,
      proxyOverride,
      selectedRepoAlias,
      readOnlyMode,
      editingNoteId,
      followupTitle: followupTitle || undefined,
      targetFileUrl,
      targetPageTitle,
      targetSectionHeading,
      activeAnchor,
      turns: compactTurns,
      updatedAt: Date.now()
    };
    await chrome.storage.local.set({ [DIALOG_STORAGE_KEY]: snapshot });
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
  }, 400);
}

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
  if (logView.classList.contains('active')) renderLogs();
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
  const extVersion = chrome.runtime.getManifest?.()?.version || '0.5.0';
  let serverDiag: any = null;
  try {
    const { baseUrl, headers } = await getBridgeAuthInfo();
    const resp = await fetch(`${baseUrl}/api/diagnostics`, { method: 'GET', headers });
    if (resp.ok) {
      serverDiag = await resp.json();
    }
  } catch {
    // Bridge may be offline
  }

  const lines: string[] = [];
  lines.push('==========================================================');
  lines.push(`PinAgent Diagnostic Bundle (ext=v${extVersion} / bridge=v${serverBridgeVersion || 'unknown'})`);
  lines.push(`Generated At : ${new Date().toISOString()}`);
  lines.push('==========================================================');
  lines.push('');
  lines.push('[1] Side Panel Session State');
  lines.push(`  Bridge Online     : ${bridgeOnline}`);
  lines.push(`  Dialog ID         : ${currentDialogId}`);
  lines.push(`  CLI Session ID    : ${sessionId || 'none'}`);
  lines.push(`  Selected Agent    : ${selectedAgentId}`);
  lines.push(`  Model Override    : ${selectedModelOverride}`);
  lines.push(`  Effort Override   : ${selectedEffortOverride}`);
  lines.push(`  Proxy Override    : ${proxyOverride}`);
  lines.push(`  Write Mode        : ${readOnlyMode ? 'LOCKED (只读问答)' : 'WRITABLE (可改 HTML)'}`);
  lines.push(`  Bound Workdir     : ${selectedRepoAlias || 'none'}`);
  lines.push(`  Active Page Title : ${targetPageTitle || 'none'}`);
  lines.push(`  Active File Type  : ${targetFileUrl ? (targetFileUrl.startsWith('file://') ? `file://.../${decodeURIComponent(targetFileUrl.split('/').pop() || '')}` : targetFileUrl.slice(0, 80)) : 'none'}`);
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

  lines.push(`[3] Conversation Turns Summary (${turns.length} items)`);
  turns.forEach((t, idx) => {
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

tabChat.addEventListener('click', () => {
  tabChat.classList.add('active');
  tabLogs.classList.remove('active');
  chatStage.classList.remove('hidden');
  logView.classList.remove('active');
  syncScrollBottomButtonVisibility();
});

tabLogs.addEventListener('click', () => {
  tabLogs.classList.add('active');
  tabChat.classList.remove('active');
  chatStage.classList.add('hidden');
  logView.classList.add('active');
  renderLogs();
});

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

    connDot.className = 'conn-dot ok';
    connText.textContent = sessionId ? `续聊 #${sessionId.slice(0, 6)}` : '已就绪';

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

function resetPersistentDialog(nextSessionId?: string, nextResumedTitle = ''): void {
  const oldId = currentDialogId;
  currentDialogId = newUid('dlg');
  sessionId = nextSessionId;
  resumedSessionTitle = nextResumedTitle;
  chrome.runtime.sendMessage({ type: 'bridge:closeDialog', dialogId: oldId }).catch(() => {});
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

  btnHistory.classList.toggle('active', Boolean(sessionId));
  btnHistory.title = sessionId
    ? `当前已关联 CLI 会话 #${sessionId.slice(0, 8)} (${resumedSessionTitle || '点击切换其他历史会话'})`
    : 'Resume 选择当前工作目录的 CLI 历史对话';

  trigLock.classList.toggle('safe', readOnlyMode);
  trigLock.classList.toggle('writable', !readOnlyMode);
  trigLock.innerHTML = readOnlyMode
    ? `${LOCK_CLOSED_SVG}<span id="lblLock">只读问答</span>`
    : `${EDIT_HTML_SVG}<span id="lblLock">可改 HTML</span>`;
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
    !btnHistory.contains(t)
  ) {
    closeMenu();
  }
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
          resetPersistentDialog();
          syncAgentDefaults();
          schedulePersistDialogState(true);
          await refreshModelCatalogForCurrentAgent(false);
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
      await chrome.storage.local.set({ lastRepoAlias: selectedRepoAlias });
      syncPillLabels();
      schedulePersistDialogState(true);
      appendLog('meta', `已通过 Finder 切换工作目录: ${res.workspace.alias}`);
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
        await chrome.storage.local.set({ lastRepoAlias: selectedRepoAlias });
        syncPillLabels();
        schedulePersistDialogState(true);
        closeMenu();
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

async function resumeHistoricalSession(item: CliSessionSummary): Promise<void> {
  if (isStreaming) {
    alert('当前有正在生成的回答，请先等待完成或点击停止后再切换历史会话。');
    return;
  }
  closeMenu();
  resetPersistentDialog(item.sessionId, item.title);
  connText.textContent = `加载会话 #${item.sessionId.slice(0, 6)}...`;

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'bridge:getSessionMessages',
      agentId: selectedAgentId,
      sessionId: item.sessionId
    });
    const historyTurns = Array.isArray(res?.turns)
      ? (res.turns as CliSessionHistoryTurn[])
      : [];

    turns = historyTurns.map((ht) => {
      const turn: TurnItem = {
        id: newUid('turn'),
        role: ht.role,
        text: ht.text,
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
    turns = [];
  }

  connText.textContent = `续聊 #${item.sessionId.slice(0, 6)}`;
  appendLog('meta', `已恢复 [${selectedAgentId}] 历史对话: ${item.title} (session=${item.sessionId})`);
  syncPillLabels();
  schedulePersistDialogState(true);
  renderFullTimeline(true);
  promptInput.focus();
}

function openResumeHistoryMenu(anchorEl: HTMLElement, belowTopbar = true): void {
  openMenu(
    anchorEl,
    (menu) => {
      let cachedSessions: CliSessionSummary[] = [];
      let searchKeyword = '';

      const head = document.createElement('div');
      head.className = 'menu-label';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = `🕘 恢复 ${selectedAgentId} 历史对话`;

      const controls = document.createElement('span');
      controls.style.display = 'inline-flex';
      controls.style.gap = '6px';

      const scopeBtn = document.createElement('button');
      scopeBtn.type = 'button';
      scopeBtn.style.border = '1px solid var(--border)';
      scopeBtn.style.background = 'var(--surface-2)';
      scopeBtn.style.color = 'var(--ink-2)';
      scopeBtn.style.borderRadius = '5px';
      scopeBtn.style.fontSize = '10px';
      scopeBtn.style.padding = '1px 6px';
      scopeBtn.style.cursor = 'pointer';
      const updateScopeLabel = () => {
        scopeBtn.textContent = includeAllDirsInHistory ? '全部目录' : '当前目录优先';
      };
      updateScopeLabel();

      controls.appendChild(scopeBtn);
      head.appendChild(titleSpan);
      head.appendChild(controls);
      menu.appendChild(head);

      const searchInput = document.createElement('input');
      searchInput.type = 'text';
      searchInput.className = 'menu-search';
      searchInput.placeholder = '搜索历史会话标题或提问内容...';
      searchInput.addEventListener('click', (e) => e.stopPropagation());
      menu.appendChild(searchInput);

      if (sessionId) {
        const freshBtn = document.createElement('button');
        freshBtn.type = 'button';
        freshBtn.className = 'menu-item';
        freshBtn.style.color = 'var(--accent)';
        freshBtn.style.fontWeight = '600';
        freshBtn.textContent = '+ 脱离当前续聊，开启全新空白上下文';
        freshBtn.addEventListener('click', () => {
          closeMenu();
          btnNewChat.click();
        });
        menu.appendChild(freshBtn);

        const d = document.createElement('div');
        d.className = 'menu-divider';
        menu.appendChild(d);
      }

      const listBox = document.createElement('div');
      listBox.className = 'session-list';
      listBox.innerHTML =
        '<div style="padding:14px 8px;text-align:center;color:var(--ink-muted);font-size:11.5px;">正在扫描当前工作目录历史会话...</div>';
      menu.appendChild(listBox);

      const renderSessionRows = (workdirLabel?: string) => {
        if (workdirLabel) {
          titleSpan.textContent = `🕘 ${selectedAgentId} 历史对话 (${workdirLabel})`;
        }
        const kw = searchKeyword.trim().toLowerCase();
        const filtered = kw
          ? cachedSessions.filter(
              (s) =>
                s.title.toLowerCase().includes(kw) ||
                s.preview.toLowerCase().includes(kw) ||
                (s.workspaceLabel || '').toLowerCase().includes(kw)
            )
          : cachedSessions;

        listBox.innerHTML = '';
        if (filtered.length === 0) {
          listBox.innerHTML = `<div style="padding:16px 10px;text-align:center;color:var(--ink-muted);font-size:11.5px;">${
            kw
              ? '未找到匹配该关键词的历史会话'
              : '当前工作目录下暂无已保存的 CLI 历史对话（可点击右上角切换「全部目录」或先通过 Finder 选择项目目录）'
          }</div>`;
          return;
        }

        for (const item of filtered) {
          const card = document.createElement('button');
          card.type = 'button';
          const isCurrent = sessionId === item.sessionId;
          card.className = `session-card ${isCurrent ? 'current' : ''}`;

          const badges: string[] = [];
          if (item.workspaceLabel) {
            badges.push(
              `<span class="session-badge">📁 ${escapeHtml(item.workspaceLabel)}</span>`
            );
          }
          if (item.stepCount) {
            badges.push(`<span class="session-badge">${item.stepCount} 步</span>`);
          }
          if (isCurrent) {
            badges.push(`<span class="session-badge" style="color:var(--accent-ink);">当前续聊 ✓</span>`);
          }

          card.innerHTML = `
            <div class="session-card-top">
              <span class="session-card-title">${escapeHtml(item.title)}</span>
              <span class="session-card-time">${escapeHtml(formatRelativeTime(item.updatedAt))}</span>
            </div>
            ${
              item.preview && item.preview !== item.title
                ? `<div class="session-card-sub">${escapeHtml(item.preview)}</div>`
                : ''
            }
            ${badges.length > 0 ? `<div class="session-card-badges">${badges.join('')}</div>` : ''}
          `;
          card.addEventListener('click', () => void resumeHistoricalSession(item));
          listBox.appendChild(card);
        }
      };

      const fetchList = async () => {
        listBox.innerHTML =
          '<div style="padding:14px 8px;text-align:center;color:var(--ink-muted);font-size:11.5px;">正在加载历史对话...</div>';
        await syncActiveTab(false);
        const res = await chrome.runtime
          .sendMessage({
            type: 'bridge:listSessions',
            agentId: selectedAgentId,
            workspaceAlias: selectedRepoAlias,
            htmlFilePath: targetFileUrl,
            includeAllDirs: includeAllDirsInHistory
          })
          .catch(() => null);

        cachedSessions = Array.isArray(res?.sessions) ? (res.sessions as CliSessionSummary[]) : [];
        renderSessionRows(res?.activeWorkdirLabel);
        positionMenuRelativeTo(anchorEl, belowTopbar);
      };

      searchInput.addEventListener('input', () => {
        searchKeyword = searchInput.value;
        renderSessionRows();
      });

      scopeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        includeAllDirsInHistory = !includeAllDirsInHistory;
        updateScopeLabel();
        void fetchList();
      });

      void fetchList();
      setTimeout(() => searchInput.focus(), 20);
    },
    { wide: true, alignTopbar: belowTopbar }
  );
}

btnHistory.addEventListener('click', () => openResumeHistoryMenu(btnHistory, true));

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

btnNewChat.addEventListener('click', () => {
  if (isStreaming) {
    chrome.runtime
      .sendMessage({ type: 'bridge:abortDialog', dialogId: currentDialogId })
      .catch(() => {});
    activeStreamAbort?.abort();
  }
  resetPersistentDialog();
  turns = [];
  stagedImages = [];
  lastInferredCropAnchor = null;
  editingNoteId = undefined;
  followupTitle = '';
  if (bridgeOnline) connText.textContent = '新对话';
  syncPillLabels();
  schedulePersistDialogState(true);
  renderChips();
  renderFullTimeline(true);
  promptInput.focus();
});

// --- Context Sync from Left HTML Page & Right-Click Menu ---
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
    resetPersistentDialog(ctx.followup.sessionId, ctx.followup.noteTitle || ctx.followup.noteId);
    turns = [];
    editingNoteId = ctx.followup.noteId;
    followupTitle = ctx.followup.noteTitle || ctx.followup.noteId;
    activeAnchor = null;
    if (ctx.followup.agentId) {
      selectedAgentId = ctx.followup.agentId;
      loadSavedModelPrefForCurrentAgent();
      void refreshModelCatalogForCurrentAgent(false);
    }
    if (ctx.followup.sessionId) {
      connText.textContent = `续聊 #${ctx.followup.sessionId.slice(0, 6)}`;
    }
    if (ctx.followup.repoAlias) selectedRepoAlias = ctx.followup.repoAlias;
    syncPillLabels();
    schedulePersistDialogState(true);
    renderChips();
    renderFullTimeline(true);
    promptInput.focus();
    return;
  }

  if (ctx.anchor?.exact) {
    editingNoteId = undefined;
    followupTitle = '';
    activeAnchor = ctx.anchor;
    schedulePersistDialogState(false);
    renderChips();
    promptInput.focus();
  }
}

function renderChips(): void {
  chipsTray.innerHTML = '';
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
      editingNoteId = undefined;
      followupTitle = '';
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
    if (!isStreaming) void sendTurn();
  }
});

btnSend.addEventListener('click', () => {
  if (isStreaming) {
    chrome.runtime
      .sendMessage({ type: 'bridge:abortDialog', dialogId: currentDialogId })
      .catch(() => {});
    activeStreamAbort?.abort();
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
  const rawPrompt = promptInput.value.trim();
  if ((!rawPrompt && stagedImages.length === 0) || isStreaming) return;

  if (!bridgeOnline) {
    await loadConfigFromBridge();
    if (!bridgeOnline) {
      renderFullTimeline(false);
      return;
    }
  }

  await syncActiveTab(false);
  const turnImages = [...stagedImages];
  const effectiveAnchor = activeAnchor || (turnImages.length > 0 ? lastInferredCropAnchor : null);
  const prompt = rawPrompt || '请结合附带的截图内容进行解析说明。';

  promptInput.value = '';
  promptInput.style.height = 'auto';
  stagedImages = [];
  renderChips();

  const userTurn: TurnItem = {
    id: newUid('turn'),
    role: 'user',
    text: rawPrompt,
    attachedExcerpt: effectiveAnchor?.exact || (editingNoteId ? followupTitle : undefined),
    attachedAnchor: effectiveAnchor ? { ...effectiveAnchor } : undefined,
    attachedNoteId: editingNoteId,
    attachedSectionHeading: targetSectionHeading || undefined,
    attachedFileUrl: targetFileUrl || undefined,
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
    waitingHint: '思考中',
    elapsedSec: 0,
    streaming: true
  };

  const wasEmpty = turns.length === 0;
  turns.push(userTurn, assistant);
  setStreamingState(true);
  isPinnedToBottom = true;
  schedulePersistDialogState(true);

  if (wasEmpty) {
    renderFullTimeline(true);
  } else {
    // Append ONLY the new user & assistant turn nodes — zero DOM wipe of earlier history!
    chatView.appendChild(createTurnDomElement(userTurn));
    chatView.appendChild(createTurnDomElement(assistant));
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
    dialogId: currentDialogId,
    agentId: selectedAgentId,
    prompt,
    images: wireImages.length > 0 ? wireImages : undefined,
    proxyOverride,
    modelOverride: selectedModelOverride !== 'default' ? selectedModelOverride : undefined,
    effortOverride: selectedEffortOverride !== 'default' ? selectedEffortOverride : undefined,
    readOnly: readOnlyMode,
    repoAliases: selectedRepoAlias ? [selectedRepoAlias] : [],
    sessionId,
    htmlContext: {
      filePath: targetFileUrl,
      pageTitle: targetPageTitle,
      selectedText: effectiveAnchor?.exact,
      surroundingText: targetSurroundingText,
      sectionHeading: targetSectionHeading,
      anchor: effectiveAnchor || undefined
    }
  };
  assistant.retryPayload = payload;

  await executeStreamForAssistantTurn(payload, assistant, true);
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

async function retryFailedAssistantTurn(assistant: TurnItem): Promise<void> {
  if (isStreaming || !assistant.retryPayload) return;
  assistant.error = undefined;
  assistant.streaming = true;
  assistant.elapsedSec = 0;
  assistant.waitingHint = '正在重连本地 CLI...';
  const nextPayload: ChatTurnRequest = {
    ...assistant.retryPayload,
    dialogId: currentDialogId,
    modelOverride: selectedModelOverride !== 'default' ? selectedModelOverride : undefined,
    effortOverride: selectedEffortOverride !== 'default' ? selectedEffortOverride : undefined,
    sessionId: sessionId || assistant.retryPayload.sessionId
  };
  assistant.retryPayload = nextPayload;
  setStreamingState(true);
  patchAssistantTurnExtrasDom(assistant);
  await executeStreamForAssistantTurn(nextPayload, assistant, false);
}

// ============================================================================
// Surgical Zero-Jump Incremental DOM Renderer (ChatGPT Interleaved Timeline)
// ============================================================================

function describeToolDisplay(
  toolName: string,
  done: boolean,
  summary?: string
): { iconSvg: string; title: string; subtitle?: string } {
  const lower = toolName.toLowerCase();
  if (/read_file|view_file|read_resource|^read$/.test(lower)) {
    return {
      iconSvg: ICON_FILE,
      title: done ? '已读取文件' : '正在读取文件',
      subtitle: summary
    };
  }
  if (/run_command|^command$|^bash$|exec/.test(lower)) {
    return {
      iconSvg: ICON_TERMINAL,
      title: done ? '已运行 1 条命令' : '正在运行命令',
      subtitle: summary
    };
  }
  if (/grep|search|find|glob|list_dir/.test(lower)) {
    return {
      iconSvg: ICON_BRANCH_SEARCH,
      title: done ? '已检索源码' : '正在检索源码',
      subtitle: summary
    };
  }
  if (/edit|write|replace|patch|sed/.test(lower)) {
    return {
      iconSvg: ICON_EDIT_PEN,
      title: done ? '已更新文件' : '正在更新文件',
      subtitle: summary
    };
  }
  return {
    iconSvg: ICON_TERMINAL,
    title: done ? `已执行 ${toolName}` : `正在执行 ${toolName}`,
    subtitle: summary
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
  if (seg.summary) parts.push(`${seg.toolName}: ${seg.summary}`);
  if (seg.output) parts.push(seg.output);
  if (typeof seg.durationSec === 'number') parts.push(`耗时 ${seg.durationSec.toFixed(2)}s`);
  return parts.join('\n');
}

function upsertSegmentDomNode(turnEl: HTMLElement, seg: TimelineSegment): void {
  const timelineEl = turnEl.querySelector('.assistant-timeline') as HTMLElement | null;
  if (!timelineEl) return;

  // Hide initial `.tl-waiting` indicator as soon as any real segment arrives!
  const waitingEl = turnEl.querySelector('.tl-waiting') as HTMLElement | null;
  if (waitingEl) waitingEl.style.display = 'none';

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
      timelineEl.appendChild(segEl);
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

function patchAssistantTurnExtrasDom(assistant: TurnItem): void {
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
      banner.innerHTML = `
        <span>✅ 已原地写入左侧 HTML 并自动刷新</span>
        <span class="html-edited-actions">
          <button type="button" class="act-chip" data-act="reload">🔄 刷新</button>
          ${assistant.htmlEdit.backupPath ? '<button type="button" class="act-chip" data-act="undo">⏪ 撤销修改</button>' : ''}
        </span>
      `;
      banner
        .querySelector('[data-act="reload"]')
        ?.addEventListener('click', () => void reloadLeftHtmlTabPreserveScroll());
      banner
        .querySelector('[data-act="undo"]')
        ?.addEventListener('click', () => void undoDirectHtmlEdit(assistant));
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
      retryBtn.addEventListener('click', () => void retryFailedAssistantTurn(assistant));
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
      <span>${editingNoteId ? '提炼更新便签' : '钉入折叠便签'}</span>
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
    btnQuick.textContent = editingNoteId ? '原话覆盖' : '直接钉便签';
    btnQuick.addEventListener('click', () =>
      void openPinSheet(assistant.questionForTurn || '', assistant.text, false)
    );

    const btnCopy = document.createElement('button');
    btnCopy.type = 'button';
    btnCopy.className = 'act-chip';
    btnCopy.textContent = '复制';
    btnCopy.addEventListener('click', () => {
      void navigator.clipboard.writeText(assistant.text);
      btnCopy.textContent = '已复制';
      setTimeout(() => (btnCopy.textContent = '复制'), 1300);
    });

    bar.appendChild(btnQuick);
    bar.appendChild(btnCopy);
    extrasBox.appendChild(bar);
  }
}

function createTurnDomElement(t: TurnItem): HTMLElement {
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

  // Assistant Turn Container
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

  // Attach temporarily so patchAssistantTurnExtrasDom can query inside `wrap` or populate directly
  const populateExtrasInline = () => {
    const extrasBox = wrap.querySelector('.assistant-extras') as HTMLElement;
    if (!extrasBox) return;
    if (t.htmlEdit || t.error || (!t.streaming && t.text.trim())) {
      // Queue after mount or populate right now
      requestAnimationFrame(() => patchAssistantTurnExtrasDom(t));
    }
  };
  populateExtrasInline();

  return wrap;
}

function renderFullTimeline(scrollToBottom = false): void {
  renderChips();
  chatView.innerHTML = '';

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
      const vb = document.createElement('div');
      vb.className = 'version-banner';
      vb.innerHTML = `💡 检测到版本未同步 (扩展 v${escapeHtml(extVer)} · 守护桥 v${escapeHtml(serverBridgeVersion)})：请在终端运行 <code>node packages/bridge/dist/cli.js service restart</code> 并在 <code>chrome://extensions</code> 点击刷新。`;
      chatView.appendChild(vb);
    }
  }

  if (sessionId && resumedSessionTitle) {
    const badge = document.createElement('div');
    badge.className = 'resumed-banner';
    badge.title = `当前共享 CLI 会话 ID: ${sessionId}`;
    badge.textContent = `🕘 已关联历史会话：${resumedSessionTitle} (#${sessionId.slice(0, 6)})`;
    chatView.appendChild(badge);
  }

  if (turns.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = `
      <div class="empty-mark">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/>
        </svg>
      </div>
      <h3>常驻上下文 · 并排源码与截图考证</h3>
      <p>左侧划词、点选节点、框选截图提问，或直接 Resume 当前工作目录的 CLI 历史会话；收起侧边栏对话亦后台持续不断流。</p>
      <div class="quick-pills">
        <button id="qpResume" class="quick-pill" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>
          Resume 历史对话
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
    empty
      .querySelector('#qpResume')
      ?.addEventListener('click', () => openResumeHistoryMenu(btnHistory, true));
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

  for (const t of turns) {
    const el = createTurnDomElement(t);
    chatView.appendChild(el);
    if (t.role === 'assistant') {
      patchAssistantTurnExtrasDom(t);
    }
  }

  if (scrollToBottom) {
    maybeAutoScrollChat(true);
  } else {
    syncScrollBottomButtonVisibility();
  }
}

function markOpenThoughtsCompleted(assistant: TurnItem): void {
  const turnEl = chatView.querySelector(`[data-turn-id="${assistant.id}"]`) as HTMLElement | null;
  for (const seg of assistant.segments || []) {
    if (seg.kind === 'thought' && !seg.done) {
      seg.done = true;
      if (turnEl) upsertSegmentDomNode(turnEl, seg);
    }
  }
}

function createTurnEventDispatcher(assistant: TurnItem): {
  handleEvent: (ev: ChatStreamEvent) => void;
  wasDone: () => boolean;
} {
  let receivedDone = false;
  if (!assistant.segments) assistant.segments = [];

  const getTurnEl = () =>
    chatView.querySelector(`[data-turn-id="${assistant.id}"]`) as HTMLElement | null;

  const handleEvent = (ev: ChatStreamEvent) => {
    const segs = assistant.segments!;
    const turnEl = getTurnEl();

    switch (ev.type) {
      case 'meta': {
        connDot.className = 'conn-dot ok';
        connText.textContent = ev.reusedProcess
          ? `常驻 PID ${ev.pid}`
          : ev.proxyActive
            ? '代理运行'
            : '直连运行';
        const modelInfo = [ev.resolvedModel, ev.resolvedEffort].filter(Boolean).join(' · ');
        connText.title = `${ev.commandPreview}${modelInfo ? ` [${modelInfo}]` : ''} | ${ev.proxyDetail}`;
        appendLog(
          'meta',
          `${ev.commandPreview}${modelInfo ? ` [model=${modelInfo}]` : ''} | ${ev.proxyDetail}`
        );
        break;
      }
      case 'heartbeat': {
        assistant.elapsedSec = ev.elapsedSec;
        // Surgical update of ONLY elapsed timer text — zero DOM rebuild, zero scroll jump!
        patchAssistantHeartbeatDom(assistant);
        break;
      }
      case 'session': {
        sessionId = ev.sessionId;
        if (assistant.retryPayload) {
          assistant.retryPayload.sessionId = ev.sessionId;
        }
        syncPillLabels();
        schedulePersistDialogState(false);
        appendLog('meta', `会话 ID: ${ev.sessionId}`);
        break;
      }
      case 'status': {
        appendLog('meta', `STATUS: ${ev.label}`);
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
          patchAssistantHeartbeatDom(assistant);
        }
        break;
      }
      case 'thought': {
        assistant.thoughts += (assistant.thoughts ? '\n' : '') + ev.delta;
        appendLog('meta', `THINK: ${ev.delta}`);

        const lastSeg = segs[segs.length - 1];
        if (
          lastSeg &&
          lastSeg.kind === 'thought' &&
          (ev.stepIndex === undefined ||
            lastSeg.stepIndex === undefined ||
            lastSeg.stepIndex === ev.stepIndex)
        ) {
          lastSeg.text += ev.stepIndex !== undefined ? `\n${ev.delta}` : ev.delta;
          if (ev.stepIndex !== undefined) lastSeg.done = true;
          if (assistant.pendingThoughtDurationSec && !lastSeg.durationSec) {
            lastSeg.durationSec = assistant.pendingThoughtDurationSec;
            assistant.pendingThoughtDurationSec = undefined;
          }
          if (turnEl) upsertSegmentDomNode(turnEl, lastSeg);
        } else {
          markOpenThoughtsCompleted(assistant);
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
          segs.push(newSeg);
          if (turnEl) upsertSegmentDomNode(turnEl, newSeg);
        }
        schedulePersistDialogState(false);
        maybeAutoScrollChat();
        break;
      }
      case 'tool': {
        markOpenThoughtsCompleted(assistant);
        const baseLabel = ev.summary ? `${ev.name} · ${ev.summary}` : ev.name;

        if (ev.state === 'done') {
          const existingTool = [...segs]
            .reverse()
            .find(
              (s): s is Extract<TimelineSegment, { kind: 'tool' }> =>
                s.kind === 'tool' && !s.done && s.toolName === ev.name
            );
          if (existingTool) {
            existingTool.done = true;
            if (ev.summary && !existingTool.summary) existingTool.summary = ev.summary;
            if (ev.output) existingTool.output = ev.output;
            if (typeof ev.durationSec === 'number') existingTool.durationSec = ev.durationSec;
            if (turnEl) upsertSegmentDomNode(turnEl, existingTool);
          } else {
            const doneSeg: TimelineSegment = {
              id: newUid('seg'),
              kind: 'tool',
              toolName: ev.name,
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
          appendLog('tool', `TOOL DONE: ${baseLabel}${extra ? ` -> ${extra}` : ''}`);
        } else {
          const startSeg: TimelineSegment = {
            id: newUid('seg'),
            kind: 'tool',
            toolName: ev.name,
            summary: ev.summary,
            done: false,
            open: false
          };
          segs.push(startSeg);
          if (turnEl) upsertSegmentDomNode(turnEl, startSeg);
          appendLog('tool', `TOOL CALL: ${baseLabel}`);
        }
        schedulePersistDialogState(false);
        maybeAutoScrollChat();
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
          undone: false
        };
        appendLog('meta', `HTML MODIFIED ON DISK: ${ev.filePath} (backup=${ev.backupPath || 'none'})`);
        void reloadLeftHtmlTabPreserveScroll();
        patchAssistantTurnExtrasDom(assistant);
        schedulePersistDialogState(true);
        maybeAutoScrollChat();
        break;
      }
      case 'delta': {
        markOpenThoughtsCompleted(assistant);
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
        maybeAutoScrollChat();
        break;
      }
      case 'error': {
        assistant.error = ev.message;
        appendLog('err', `ERROR: ${ev.message}`);
        patchAssistantTurnExtrasDom(assistant);
        schedulePersistDialogState(true);
        maybeAutoScrollChat();
        break;
      }
      case 'done': {
        receivedDone = true;
        if (ev.sessionId) sessionId = ev.sessionId;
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
        syncPillLabels();
        schedulePersistDialogState(true);
        appendLog('meta', `<<< 本轮完成 (${assistant.text.length} chars)`);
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
            // ignore malformed chunk
          }
        }
      }
    }
  }
}

async function reattachBackgroundTurnIfAny(dialogId: string): Promise<void> {
  const lastTurn = turns[turns.length - 1];
  if (!lastTurn || lastTurn.role !== 'assistant') return;

  const ac = new AbortController();
  activeStreamAbort = ac;
  setStreamingState(true);

  try {
    const { baseUrl, headers } = await getBridgeAuthInfo();
    const resp = await fetch(
      `${baseUrl}/api/chat/attach?dialogId=${encodeURIComponent(dialogId)}`,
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
      setStreamingState(false);
      patchAssistantTurnExtrasDom(lastTurn);
      schedulePersistDialogState(true);
      return;
    }

    // Clear transient buffers on `lastTurn` and its timeline DOM before clean replay from Bridge
    lastTurn.text = '';
    lastTurn.thoughts = '';
    lastTurn.steps = [];
    lastTurn.segments = [];
    lastTurn.error = undefined;
    lastTurn.streaming = true;
    const turnEl = chatView.querySelector(`[data-turn-id="${lastTurn.id}"]`) as HTMLElement | null;
    const timelineEl = turnEl?.querySelector('.assistant-timeline') as HTMLElement | null;
    if (timelineEl) timelineEl.innerHTML = '';

    const dispatcher = createTurnEventDispatcher(lastTurn);
    appendLog('meta', `已重连后台持续运行的对话流 (dialog=${dialogId})`);
    await consumeSseResponse(resp, dispatcher.handleEvent);
  } catch (err: any) {
    if (!ac.signal.aborted) {
      appendLog('err', `重连后台对话流异常: ${err?.message || err}`);
    }
  } finally {
    activeStreamAbort = null;
    lastTurn.streaming = false;
    setStreamingState(false);
    patchAssistantTurnExtrasDom(lastTurn);
    schedulePersistDialogState(true);
    maybeAutoScrollChat();
  }
}

async function executeStreamForAssistantTurn(
  payload: ChatTurnRequest,
  assistant: TurnItem,
  allowAutoRecover: boolean
): Promise<void> {
  appendLog(
    'meta',
    `>>> 发送提问 [${payload.agentId}] dialog=${payload.dialogId} model=${payload.modelOverride || 'default'} effort=${payload.effortOverride || 'default'} imgs=${payload.images?.length || 0} workdir=${payload.repoAliases?.[0] || 'none'}`
  );

  const ac = new AbortController();
  activeStreamAbort = ac;
  const dispatcher = createTurnEventDispatcher(assistant);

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
        patchAssistantHeartbeatDom(assistant);
        appendLog('meta', `检测到连接闪断 (${err?.message || err})，正在等待 Bridge 恢复后自动续传...`);
        const online = await waitForBridgeOnline(4, 900);
        if (online && !ac.signal.aborted) {
          willAutoRetry = true;
          const resumedPayload: ChatTurnRequest = {
            ...payload,
            sessionId: sessionId || payload.sessionId
          };
          assistant.retryPayload = resumedPayload;
          await executeStreamForAssistantTurn(resumedPayload, assistant, false);
          return;
        }
      }
      assistant.error = `流式连接中断: ${err?.message || String(err)}`;
      appendLog('err', assistant.error);
    } else {
      appendLog('meta', '已手动停止当前生成');
    }
  } finally {
    if (!willAutoRetry) {
      activeStreamAbort = null;
      assistant.streaming = false;
      const turnEl = chatView.querySelector(`[data-turn-id="${assistant.id}"]`) as HTMLElement | null;
      for (const s of assistant.segments || []) {
        if ((s.kind === 'thought' || s.kind === 'tool') && !s.done) {
          s.done = true;
          if (turnEl) upsertSegmentDomNode(turnEl, s);
        }
      }
      setStreamingState(false);
      patchAssistantTurnExtrasDom(assistant);
      schedulePersistDialogState(true);
      maybeAutoScrollChat();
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

async function undoDirectHtmlEdit(turn: TurnItem): Promise<void> {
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
    patchAssistantTurnExtrasDom(turn);
    schedulePersistDialogState(true);
  } catch (err: any) {
    alert(`撤销修改失败: ${err?.message || err}`);
  }
}

async function applyAnswerDirectlyIntoHtmlViaCli(question: string): Promise<void> {
  if (isStreaming) return;
  readOnlyMode = false;
  hasExplicitReadOnlyPref = true;
  await chrome.storage.local.set({ userReadOnlyPref: false });
  syncPillLabels();
  promptInput.value = `请把刚才关于「${question.slice(0, 60)}」的绘图/表格与详细拆解，按照当前本地 HTML 页面原有的排版样式直接原地写入我选中的章节中（不要破坏其余内容）。`;
  await sendTurn();
}

function setStreamingState(streaming: boolean): void {
  isStreaming = streaming;
  btnSend.classList.toggle('stop', streaming);
  btnSend.title = streaming ? '停止生成' : '发送 (Enter)';
  btnSend.innerHTML = streaming ? STOP_ICON : SEND_ICON;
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
  answerMd: string
): DistilledNoteDraft {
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

  const srcMatch = answerMd.match(
    /\b([A-Za-z0-9_./-]+\.(?:java|ts|tsx|js|py|go|rs|cpp|c|xml|yaml|yml|sql|kt)):(\d+(?:-\d+)?)\b/
  );
  const sourceBadge = srcMatch ? `${srcMatch[1]}:${srcMatch[2]}` : '';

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
  const recentUserAnchor = [...turns]
    .reverse()
    .find((t) => t.role === 'user' && t.attachedAnchor?.exact)?.attachedAnchor;
  const pinAnchor = activeAnchor || lastInferredCropAnchor || recentUserAnchor || null;
  if (!editingNoteId && !pinAnchor) {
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
        sessionId,
        selectedText: activeAnchor?.exact || '',
        question,
        answerMarkdown: answerMd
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
  draftSource.value = d.sourceBadge || '';
  draftLead.value = d.leadHtml || '';
  draftBody.value = d.bodyHtml || '';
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

  const now = new Date().toISOString();
  const noteId = editingNoteId || `note-pa-${Date.now().toString(36)}`;
  const theme = (draftTheme.value as NoteTheme) || 'amber';
  const mode = editingNoteId ? 'update' : 'insert';
  const cleanRepoAlias =
    selectedRepoAlias && selectedRepoAlias !== HTML_DIR_WORKSPACE_ALIAS
      ? selectedRepoAlias
      : undefined;

  const note: StickyNotePayload = {
    id: noteId,
    badgeTitle: draftBadgeTitle.value.trim() || '源码便签',
    cardTitle: draftCardTitle.value.trim() || draftBadgeTitle.value.trim() || '源码便签',
    sourceBadge: draftSource.value.trim() || undefined,
    leadHtml: draftLead.value.trim() || undefined,
    bodyHtml: draftBody.value.trim() || '<p></p>',
    anchor: activeAnchor || { exact: '', prefix: '', suffix: '' },
    agentId: selectedAgentId,
    sessionId,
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

function renderMarkdown(md: string, forStickyNote = false): string {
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
        return `<code>${label}</code>`;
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
