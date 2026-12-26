import type {
  AgentProxyMode,
  ChatImageAttachment,
  ChatStreamEvent,
  ChatTurnRequest,
  DistilledNoteDraft,
  NoteTheme,
  PinAgentConfig,
  StickyNotePayload,
  TextQuoteAnchor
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

interface HtmlEditRecord {
  filePath: string;
  backupPath?: string;
  undone?: boolean;
}

interface TurnItem {
  role: 'user' | 'assistant';
  questionForTurn?: string;
  retryPayload?: ChatTurnRequest;
  htmlEdit?: HtmlEditRecord;
  ranInReadOnly?: boolean;
  attachedExcerpt?: string;
  attachedImages?: StagedImageItem[];
  text: string;
  thoughts: string;
  steps: TraceStep[];
  elapsedSec?: number;
  streaming?: boolean;
  error?: string;
}

const tabChat = document.getElementById('tabChat') as HTMLButtonElement;
const tabLogs = document.getElementById('tabLogs') as HTMLButtonElement;
const connDot = document.getElementById('connDot') as HTMLSpanElement;
const connText = document.getElementById('connText') as HTMLSpanElement;

const btnPicker = document.getElementById('btnPicker') as HTMLButtonElement;
const btnTopShot = document.getElementById('btnTopShot') as HTMLButtonElement;
const btnNewChat = document.getElementById('btnNewChat') as HTMLButtonElement;
const btnTheme = document.getElementById('btnTheme') as HTMLButtonElement;
const btnSettings = document.getElementById('btnSettings') as HTMLButtonElement;

const chatView = document.getElementById('chatView') as HTMLElement;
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
const trigProxy = document.getElementById('trigProxy') as HTMLButtonElement;
const lblProxy = document.getElementById('lblProxy') as HTMLSpanElement;
const trigRepo = document.getElementById('trigRepo') as HTMLButtonElement;
const lblRepo = document.getElementById('lblRepo') as HTMLSpanElement;
const trigLock = document.getElementById('trigLock') as HTMLButtonElement;
const lblLock = document.getElementById('lblLock') as HTMLSpanElement;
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
let detectedMap = new Map<string, boolean>();

function newDialogId(): string {
  return `dlg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

// Persistent Dialog ID: keeps ONE live CLI worker process alive across all turns in this dialog!
let currentDialogId = newDialogId();
let selectedAgentId = 'agy';
let proxyOverride: AgentProxyMode = 'auto';
let selectedRepoAlias = '';
let readOnlyMode = true;
let hasExplicitReadOnlyPref = false;
let logFilter: 'all' | 'err' | 'tool' = 'all';
let sessionId: string | undefined;
let editingNoteId: string | undefined;
let followupTitle = '';

let targetTabId: number | undefined;
let targetFileUrl = '';
let targetPageTitle = '';
let targetSectionHeading = '';
let targetSurroundingText = '';
let activeAnchor: TextQuoteAnchor | null = null;
/** Fallback anchor automatically inferred from the center of a screenshotted region on the page */
let lastInferredCropAnchor: TextQuoteAnchor | null = null;
let stagedImages: StagedImageItem[] = [];

const MAX_STAGED_IMAGES = 4;

let turns: TurnItem[] = [];
let cliLogs: { cls: string; text: string }[] = [];
let isStreaming = false;
let activeStreamAbort: AbortController | null = null;

const PROXY_LABELS: Record<AgentProxyMode, string> = {
  auto: '智能代理',
  on: '开启代理',
  off: '直连',
  custom: '独立代理'
};

const SEND_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`;
const STOP_ICON = `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`;

async function init(): Promise<void> {
  const stored = await chrome.storage.local.get([
    'uiTheme',
    'lastRepoAlias',
    'userReadOnlyPref'
  ]);
  document.documentElement.dataset.theme = stored.uiTheme === 'dark' ? 'dark' : 'light';
  if (stored.lastRepoAlias) selectedRepoAlias = String(stored.lastRepoAlias);
  if (typeof stored.userReadOnlyPref === 'boolean') {
    readOnlyMode = stored.userReadOnlyPref;
    hasExplicitReadOnlyPref = true;
  }

  await syncActiveTab(true);
  await loadConfigFromBridge();

  const ctxRes = await chrome.runtime.sendMessage({ type: 'ext:getLatestContext' });
  if (ctxRes?.ok && ctxRes.context) {
    applyIncomingContext(ctxRes.context as ActivePageSelectionContext);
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

  renderAll();
}

window.addEventListener('beforeunload', () => {
  chrome.runtime.sendMessage({ type: 'bridge:closeDialog', dialogId: currentDialogId }).catch(() => {});
});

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
  const extVersion = chrome.runtime.getManifest?.()?.version || '0.4.2';
  let serverDiag: any = null;
  try {
    const { baseUrl, headers } = await getBridgeAuthInfo();
    const resp = await fetch(`${baseUrl}/api/diagnostics`, { method: 'GET', headers });
    if (resp.ok) {
      serverDiag = await resp.json();
    }
  } catch {
    // Bridge may be offline — still export full client logs!
  }

  const lines: string[] = [];
  lines.push('==========================================================');
  lines.push(`PinAgent Diagnostic Bundle (ext=v${extVersion})`);
  lines.push(`Generated At : ${new Date().toISOString()}`);
  lines.push('==========================================================');
  lines.push('');
  lines.push('[1] Side Panel Session State');
  lines.push(`  Bridge Online     : ${bridgeOnline}`);
  lines.push(`  Dialog ID         : ${currentDialogId}`);
  lines.push(`  CLI Session ID    : ${sessionId || 'none'}`);
  lines.push(`  Selected Agent    : ${selectedAgentId}`);
  lines.push(`  Proxy Override    : ${proxyOverride}`);
  lines.push(`  Write Mode        : ${readOnlyMode ? 'LOCKED (只读问答)' : 'WRITABLE (可改 HTML)'}`);
  lines.push(`  Bound Repo Alias  : ${selectedRepoAlias || 'none'}`);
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
        `  #${idx + 1} [ASSISTANT] mode=${t.ranInReadOnly ? 'readonly' : 'writable'} textChars=${t.text.length} steps=${t.steps.length} htmlEdited=${Boolean(t.htmlEdit)} err="${t.error || ''}"`
      );
      for (const s of t.steps) {
        lines.push(`      - [${s.kind}] ${s.done ? 'DONE' : 'ACTIVE'}: ${s.label}${s.detail ? ` -> ${s.detail}` : ''}`);
      }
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
  chatView.classList.remove('hidden');
  logView.classList.remove('active');
});

tabLogs.addEventListener('click', () => {
  tabLogs.classList.add('active');
  tabChat.classList.remove('active');
  chatView.classList.add('hidden');
  logView.classList.add('active');
  renderLogs();
});

async function syncActiveTab(autoInject = false): Promise<boolean> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return false;
    targetTabId = tab.id;
    targetFileUrl = tab.url || '';
    targetPageTitle = tab.title || '';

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
    config = res.config as PinAgentConfig;
    detectedMap = new Map(
      (res.detectedAgents || []).map((a: any) => [a.id, Boolean(a.installed)])
    );

    connDot.className = 'conn-dot ok';
    connText.textContent = '已就绪';

    const enabled = config.agents.filter((a) => a.enabled);
    if (!enabled.some((a) => a.id === selectedAgentId)) {
      selectedAgentId = config.defaultAgentId || enabled[0]?.id || 'agy';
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

function resetPersistentDialog(): void {
  const oldId = currentDialogId;
  currentDialogId = newDialogId();
  sessionId = undefined;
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
  syncPillLabels();
}

const LOCK_CLOSED_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
const EDIT_HTML_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;

function syncPillLabels(): void {
  lblAgent.textContent = selectedAgentId;
  lblProxy.textContent = PROXY_LABELS[proxyOverride] || proxyOverride;
  lblRepo.textContent = selectedRepoAlias || '无仓库';
  trigLock.classList.toggle('safe', readOnlyMode);
  trigLock.classList.toggle('writable', !readOnlyMode);
  trigLock.innerHTML = readOnlyMode
    ? `${LOCK_CLOSED_SVG}<span id="lblLock">只读问答</span>`
    : `${EDIT_HTML_SVG}<span id="lblLock">可改 HTML</span>`;
}

// --- Custom Popover Menus ---
function openMenu(anchorBtn: HTMLElement, buildItems: (menu: HTMLDivElement) => void): void {
  if (menuPopover.classList.contains('open') && menuPopover.dataset.owner === anchorBtn.id) {
    closeMenu();
    return;
  }
  menuPopover.innerHTML = '';
  menuPopover.dataset.owner = anchorBtn.id;
  buildItems(menuPopover);
  menuPopover.classList.add('open');

  const r = anchorBtn.getBoundingClientRect();
  const menuH = menuPopover.offsetHeight || 160;
  const top = Math.max(8, r.top - menuH - 6);
  const left = Math.min(window.innerWidth - 200, Math.max(8, r.left));
  menuPopover.style.top = `${top}px`;
  menuPopover.style.left = `${left}px`;
}

function closeMenu(): void {
  menuPopover.classList.remove('open');
  delete menuPopover.dataset.owner;
}

document.addEventListener('click', (e) => {
  const t = e.target as Node;
  if (
    !menuPopover.contains(t) &&
    !trigAgent.contains(t) &&
    !trigProxy.contains(t) &&
    !trigRepo.contains(t)
  ) {
    closeMenu();
  }
});

trigAgent.addEventListener('click', () => {
  openMenu(trigAgent, (menu) => {
    const lbl = document.createElement('div');
    lbl.className = 'menu-label';
    lbl.textContent = '切换本地 CLI Agent (切换将新建常驻会话)';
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
      btn.addEventListener('click', () => {
        if (selectedAgentId !== a.id) {
          selectedAgentId = a.id;
          resetPersistentDialog();
          syncAgentDefaults();
        }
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
        closeMenu();
      });
      menu.appendChild(btn);
    }
  });
});

trigRepo.addEventListener('click', () => {
  openMenu(trigRepo, (menu) => {
    const lbl = document.createElement('div');
    lbl.className = 'menu-label';
    lbl.textContent = '关联本地源码仓库';
    menu.appendChild(lbl);

    const items = [
      { alias: '', label: '不绑定仓库 (仅当前页面问答)' },
      ...(config?.workspaces || []).map((w) => ({ alias: w.alias, label: w.alias }))
    ];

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
        closeMenu();
      });
      menu.appendChild(btn);
    }

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'menu-item';
    addBtn.style.borderTop = '1px solid var(--border)';
    addBtn.style.marginTop = '3px';
    addBtn.style.color = 'var(--accent)';
    addBtn.textContent = '+ 在设置中心添加代码仓库...';
    addBtn.addEventListener('click', () => {
      closeMenu();
      chrome.runtime.openOptionsPage();
    });
    menu.appendChild(addBtn);
  });
});

trigLock.addEventListener('click', () => {
  readOnlyMode = !readOnlyMode;
  hasExplicitReadOnlyPref = true;
  void chrome.storage.local.set({ userReadOnlyPref: readOnlyMode });
  syncPillLabels();
});

// --- Orca Picker with Self-Healing Content Script Auto-Injection ---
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

  // Keep lossless original bytes if image is already compact and within 2000px
  if (
    Math.max(w, h) <= maxEdge &&
    file.size <= 4 * 1024 * 1024 &&
    /^image\/(png|jpeg|webp|gif)$/i.test(file.type)
  ) {
    return {
      id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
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
    id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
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

// Global Paste Handler: press Cmd+V / Ctrl+V anywhere in Side Panel to paste clipboard screenshots!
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

// Global Drag & Drop Image Handler on Side Panel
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
  resetPersistentDialog();
  turns = [];
  stagedImages = [];
  lastInferredCropAnchor = null;
  editingNoteId = undefined;
  followupTitle = '';
  if (bridgeOnline) connText.textContent = '新对话';
  renderChips();
  renderAll();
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
    resetPersistentDialog();
    editingNoteId = ctx.followup.noteId;
    followupTitle = ctx.followup.noteTitle || ctx.followup.noteId;
    activeAnchor = null;
    if (ctx.followup.agentId) selectedAgentId = ctx.followup.agentId;
    if (ctx.followup.sessionId) {
      sessionId = ctx.followup.sessionId;
      connText.textContent = `续聊 #${ctx.followup.sessionId.slice(0, 6)}`;
    }
    if (ctx.followup.repoAlias) selectedRepoAlias = ctx.followup.repoAlias;
    syncPillLabels();
    renderChips();
    promptInput.focus();
    return;
  }

  if (ctx.anchor?.exact) {
    editingNoteId = undefined;
    followupTitle = '';
    activeAnchor = ctx.anchor;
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

  // 1. Render staged screenshot thumbnails first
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

  // 2. Render text selection / followup chip if present
  if (activeAnchor || editingNoteId) {
    const chip = document.createElement('div');
    chip.className = `ctx-chip ${editingNoteId ? 'followup' : ''}`;
    const label = editingNoteId
      ? `续聊便签: ${followupTitle}`
      : `${targetSectionHeading ? `${targetSectionHeading.slice(0, 14)} · ` : ''}“${activeAnchor?.exact || ''}”`;

    chip.innerHTML = `
      <span class="ctx-chip-text" title="${escapeHtml(activeAnchor?.exact || followupTitle)}">${escapeHtml(label)}</span>
      <button class="ctx-chip-rm" type="button" title="移除引用">×</button>
    `;
    chip.querySelector('.ctx-chip-rm')?.addEventListener('click', () => {
      activeAnchor = null;
      editingNoteId = undefined;
      followupTitle = '';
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
  syncActiveTab(false);
});

// --- Chat Send & Persistent Multi-Turn Streaming ---
promptInput.addEventListener('input', () => {
  promptInput.style.height = 'auto';
  promptInput.style.height = `${Math.min(145, promptInput.scrollHeight)}px`;
});

promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!isStreaming) sendTurn();
  }
});

btnSend.addEventListener('click', () => {
  if (isStreaming) {
    activeStreamAbort?.abort();
  } else {
    sendTurn();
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
      renderAll();
      return;
    }
  }

  await syncActiveTab(false);
  const turnImages = [...stagedImages];
  const prompt = rawPrompt || '请结合附带的截图内容进行解析说明。';

  promptInput.value = '';
  promptInput.style.height = 'auto';
  stagedImages = [];

  turns.push({
    role: 'user',
    text: rawPrompt,
    attachedExcerpt: activeAnchor?.exact || (editingNoteId ? followupTitle : undefined),
    attachedImages: turnImages,
    thoughts: '',
    steps: []
  });

  const assistant: TurnItem = {
    role: 'assistant',
    questionForTurn: prompt,
    ranInReadOnly: readOnlyMode,
    text: '',
    thoughts: '',
    steps: [],
    elapsedSec: 0,
    streaming: true
  };
  turns.push(assistant);
  setStreamingState(true);
  renderAll();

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
    readOnly: readOnlyMode,
    repoAliases: selectedRepoAlias ? [selectedRepoAlias] : [],
    sessionId,
    htmlContext: {
      filePath: targetFileUrl,
      pageTitle: targetPageTitle,
      selectedText: activeAnchor?.exact,
      surroundingText: targetSurroundingText,
      sectionHeading: targetSectionHeading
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
  // Preserve sessionId if captured earlier so CLI resumes the exact conversation!
  const nextPayload: ChatTurnRequest = {
    ...assistant.retryPayload,
    dialogId: currentDialogId,
    sessionId: sessionId || assistant.retryPayload.sessionId
  };
  assistant.retryPayload = nextPayload;
  assistant.steps.push({
    kind: 'status',
    label: '正在重连本地 CLI 恢复生成...',
    done: true
  });
  setStreamingState(true);
  renderAll();
  await executeStreamForAssistantTurn(nextPayload, assistant, false);
}

async function executeStreamForAssistantTurn(
  payload: ChatTurnRequest,
  assistant: TurnItem,
  allowAutoRecover: boolean
): Promise<void> {
  appendLog(
    'meta',
    `>>> 发送提问 [${payload.agentId}] dialog=${payload.dialogId} imgs=${payload.images?.length || 0} repo=${payload.repoAliases?.[0] || 'none'}`
  );

  // Stream SSE directly from Side Panel (chrome-extension:// origin) — immune to MV3 30s Service Worker idle kills!
  const ac = new AbortController();
  activeStreamAbort = ac;
  let receivedDone = false;

  const handleStreamEvent = (ev: ChatStreamEvent) => {
    switch (ev.type) {
      case 'meta': {
        connDot.className = 'conn-dot ok';
        connText.textContent = ev.reusedProcess
          ? `常驻 PID ${ev.pid}`
          : ev.proxyActive
            ? '代理运行'
            : '直连运行';
        connText.title = `${ev.commandPreview} | ${ev.proxyDetail}`;
        appendLog('meta', `${ev.commandPreview} | ${ev.proxyDetail}`);
        break;
      }
      case 'heartbeat': {
        assistant.elapsedSec = ev.elapsedSec;
        renderAll();
        break;
      }
      case 'session': {
        sessionId = ev.sessionId;
        if (assistant.retryPayload) {
          assistant.retryPayload.sessionId = ev.sessionId;
        }
        appendLog('meta', `会话 ID: ${ev.sessionId}`);
        break;
      }
      case 'status': {
        assistant.steps.push({ kind: 'status', label: ev.label, done: true });
        appendLog('meta', `STATUS: ${ev.label}`);
        renderAll();
        break;
      }
      case 'thought': {
        assistant.thoughts += ev.delta;
        appendLog('meta', `THINK: ${ev.delta}`);
        renderAll();
        break;
      }
      case 'tool': {
        const baseLabel = ev.summary ? `${ev.name} · ${ev.summary}` : ev.name;
        if (ev.state === 'done') {
          const extra = [
            ev.output ? ev.output : '',
            typeof ev.durationSec === 'number' ? `${ev.durationSec.toFixed(2)}s` : ''
          ]
            .filter(Boolean)
            .join(' · ');
          const existing = [...assistant.steps]
            .reverse()
            .find((s) => s.kind === 'tool' && !s.done && s.label.startsWith(ev.name));
          if (existing) {
            existing.done = true;
            existing.detail = extra || undefined;
          } else {
            assistant.steps.push({
              kind: 'tool',
              label: baseLabel,
              done: true,
              detail: extra || undefined
            });
          }
          appendLog('tool', `TOOL DONE: ${baseLabel}${extra ? ` -> ${extra}` : ''}`);
        } else {
          assistant.steps.push({ kind: 'tool', label: baseLabel, done: false });
          appendLog('tool', `TOOL CALL: ${baseLabel}`);
        }
        renderAll();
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
        renderAll();
        break;
      }
      case 'delta': {
        assistant.text += ev.text;
        renderAll();
        break;
      }
      case 'error': {
        assistant.error = ev.message;
        appendLog('err', `ERROR: ${ev.message}`);
        renderAll();
        break;
      }
      case 'done': {
        receivedDone = true;
        if (ev.sessionId) sessionId = ev.sessionId;
        if (ev.fullText && !assistant.text) assistant.text = ev.fullText;
        for (const s of assistant.steps) s.done = true;
        appendLog('meta', `<<< 本轮完成 (${assistant.text.length} chars)`);
        break;
      }
    }
  };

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
              handleStreamEvent(JSON.parse(jsonStr) as ChatStreamEvent);
            } catch {
              // ignore malformed chunk
            }
          }
        }
      }
    }
  } catch (err: any) {
    if (!ac.signal.aborted) {
      // Seamless Auto-Recovery: if stream dropped before emitting partial text (e.g. daemon restart / local socket blip),
      // wait up to ~3.5s for Bridge to come online and automatically resume the exact session!
      if (allowAutoRecover && !receivedDone && assistant.text.length === 0) {
        for (const s of assistant.steps) s.done = true;
        assistant.steps.push({
          kind: 'status',
          label: '本地连接闪断，正在自动重连并恢复会话...',
          done: false
        });
        appendLog('meta', `检测到连接闪断 (${err?.message || err})，正在等待 Bridge 恢复后自动续传...`);
        renderAll();
        const online = await waitForBridgeOnline(4, 900);
        if (online && !ac.signal.aborted) {
          const lastStatus = assistant.steps[assistant.steps.length - 1];
          if (lastStatus) lastStatus.done = true;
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
      for (const s of assistant.steps) s.done = true;
      setStreamingState(false);
      renderAll();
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
    renderAll();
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
  btnSend.innerHTML = streaming ? STOP_ICON : SEND_ICON;
}

function renderAll(): void {
  renderChips();
  chatView.innerHTML = '';

  if (!bridgeOnline) {
    const notice = document.createElement('div');
    notice.className = 'offline-notice';
    notice.innerHTML =
      `<strong>本地守护桥未启动</strong><br>在终端运行启动命令后点击重连：` +
      `<code>cd /Users/dongzhe/projects/pin-agent && pnpm start:bridge</code>` +
      `<button id="btnRetry" class="act-chip primary" type="button">重新连接</button>`;
    chatView.appendChild(notice);
    notice.querySelector('#btnRetry')?.addEventListener('click', async () => {
      await loadConfigFromBridge();
      renderAll();
    });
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
      <p>左侧划词、点选节点、框选网页截图或直接 ⌘V 粘贴截图即可提问；同一对话常驻复用同一个 CLI 进程。</p>
      <div class="quick-pills">
        <button id="qpPick" class="quick-pill" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2"/></svg>
          点选页面段落
        </button>
        <button id="qpCrop" class="quick-pill" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/></svg>
          框选网页截图
        </button>
        <button id="qpSettings" class="quick-pill" type="button">配置仓库与代理</button>
      </div>
    `;
    chatView.appendChild(empty);
    empty.querySelector('#qpPick')?.addEventListener('click', () => btnPicker.click());
    empty
      .querySelector('#qpCrop')
      ?.addEventListener('click', () => void triggerPageScreenshotCrop());
    empty.querySelector('#qpSettings')?.addEventListener('click', () =>
      chrome.runtime.openOptionsPage()
    );
    return;
  }

  for (const t of turns) {
    if (t.role === 'user') {
      const u = document.createElement('div');
      u.className = 'turn-user';
      if (t.attachedExcerpt) {
        const q = document.createElement('div');
        q.className = 'turn-user-quote';
        q.textContent = t.attachedExcerpt;
        u.appendChild(q);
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
        u.appendChild(gallery);
      }
      if (t.text) {
        const txt = document.createElement('div');
        txt.textContent = t.text;
        u.appendChild(txt);
      }
      chatView.appendChild(u);
      continue;
    }

    const wrap = document.createElement('div');
    wrap.className = 'turn-assistant';

    // Auto-expanded live execution & thinking trace while streaming!
    if (t.steps.length > 0 || t.thoughts || (t.streaming && !t.text)) {
      const details = document.createElement('details');
      details.className = 'trace-box';
      // Keep expanded automatically while streaming or before final answer text arrives!
      if (t.streaming || !t.text) {
        details.open = true;
      }

      const lastStep =
        t.steps[t.steps.length - 1]?.label ||
        (t.thoughts ? '模型思考中...' : '正在连接常驻 CLI 进程...');
      const elapsedSuffix =
        t.streaming && t.elapsedSec && t.elapsedSec > 0 ? ` (${t.elapsedSec}s)` : '';
      const toolStepsCount = t.steps.filter((s) => s.kind === 'tool').length;
      const summaryText = t.streaming
        ? `${lastStep}${elapsedSuffix}`
        : toolStepsCount > 0
          ? `已执行 ${toolStepsCount} 次工具调用 (${lastStep})`
          : lastStep;

      const rowsHtml = t.steps
        .map((s) => {
          const icon = s.done ? '✓' : '⟳';
          const suffix = s.detail ? ` <span style="opacity:0.72;">→ ${escapeHtml(s.detail)}</span>` : '';
          return `<div>${icon} ${escapeHtml(s.label)}${suffix}</div>`;
        })
        .join('');

      const thoughtHtml = t.thoughts
        ? `<div style="white-space:pre-wrap;border-top:1px dashed var(--border);margin-top:4px;padding-top:4px;opacity:0.9;">💭 ${escapeHtml(t.thoughts)}</div>`
        : '';

      details.innerHTML = `
        <summary>
          ${t.streaming ? '<span class="spinner"></span>' : '<span style="color:var(--emerald)">✓</span>'}
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(summaryText)}</span>
        </summary>
        <div class="trace-items">
          ${rowsHtml || '<div>正在等待 CLI 流式输出...</div>'}
          ${thoughtHtml}
        </div>
      `;
      wrap.appendChild(details);
    }

    if (t.text) {
      const md = document.createElement('div');
      md.className = 'md-body';
      md.innerHTML = renderMarkdown(t.text);
      wrap.appendChild(md);
    }

    if (t.htmlEdit) {
      const banner = document.createElement('div');
      banner.className = 'html-edited-banner';
      if (t.htmlEdit.undone) {
        banner.innerHTML = `<span>⏪ 已撤销本次页面修改并还原原 HTML</span>`;
      } else {
        banner.innerHTML = `
          <span>✅ 已原地写入左侧 HTML 并自动刷新</span>
          <span class="html-edited-actions">
            <button type="button" class="act-chip" data-act="reload">🔄 刷新</button>
            ${t.htmlEdit.backupPath ? '<button type="button" class="act-chip" data-act="undo">⏪ 撤销修改</button>' : ''}
          </span>
        `;
        banner
          .querySelector('[data-act="reload"]')
          ?.addEventListener('click', () => void reloadLeftHtmlTabPreserveScroll());
        banner
          .querySelector('[data-act="undo"]')
          ?.addEventListener('click', () => void undoDirectHtmlEdit(t));
      }
      wrap.appendChild(banner);
    }

    if (t.error) {
      const err = document.createElement('div');
      err.className = 'err-box';
      const msgSpan = document.createElement('span');
      msgSpan.textContent = t.error;
      err.appendChild(msgSpan);

      const actWrap = document.createElement('span');
      actWrap.style.display = 'inline-flex';
      actWrap.style.gap = '5px';

      if (!t.streaming && t.retryPayload) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'err-retry-btn';
        retryBtn.textContent = '↻ 重试本轮';
        retryBtn.addEventListener('click', () => void retryFailedAssistantTurn(t));
        actWrap.appendChild(retryBtn);
      }

      const copyDiagBtn = document.createElement('button');
      copyDiagBtn.type = 'button';
      copyDiagBtn.className = 'err-retry-btn';
      copyDiagBtn.textContent = '📋 复制诊断';
      copyDiagBtn.addEventListener('click', () => void copyDiagnosticsToClipboard(copyDiagBtn));
      actWrap.appendChild(copyDiagBtn);

      err.appendChild(actWrap);
      wrap.appendChild(err);
    }

    if (!t.streaming && t.text.trim()) {
      const bar = document.createElement('div');
      bar.className = 'turn-bar';
      bar.style.flexWrap = 'wrap';

      const btnDistill = document.createElement('button');
      btnDistill.type = 'button';
      btnDistill.className = 'act-chip primary';
      btnDistill.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>
        <span>${editingNoteId ? '提炼更新便签' : '钉入折叠便签'}</span>
      `;
      btnDistill.addEventListener('click', () =>
        openPinSheet(t.questionForTurn || '', t.text, true)
      );

      bar.appendChild(btnDistill);

      // If this turn ran in Read-Only mode on a local file:// HTML page, offer 1-click "✏️ 让 CLI 直接改入 HTML"!
      if (t.ranInReadOnly && targetFileUrl.startsWith('file://') && !t.htmlEdit) {
        const btnWriteHtml = document.createElement('button');
        btnWriteHtml.type = 'button';
        btnWriteHtml.className = 'act-chip';
        btnWriteHtml.title = '自动切换为「可改 HTML」模式，让 CLI 把本轮图表/讲解按原页面排版直接写入 HTML 章节';
        btnWriteHtml.textContent = '✏️ 让 CLI 改入 HTML';
        btnWriteHtml.addEventListener('click', () =>
          void applyAnswerDirectlyIntoHtmlViaCli(t.questionForTurn || '')
        );
        bar.appendChild(btnWriteHtml);
      }

      const btnQuick = document.createElement('button');
      btnQuick.type = 'button';
      btnQuick.className = 'act-chip';
      btnQuick.textContent = editingNoteId ? '原话覆盖' : '直接钉便签';
      btnQuick.addEventListener('click', () =>
        openPinSheet(t.questionForTurn || '', t.text, false)
      );

      const btnCopy = document.createElement('button');
      btnCopy.type = 'button';
      btnCopy.className = 'act-chip';
      btnCopy.textContent = '复制';
      btnCopy.addEventListener('click', () => {
        navigator.clipboard.writeText(t.text);
        btnCopy.textContent = '已复制';
        setTimeout(() => (btnCopy.textContent = '复制'), 1300);
      });

      bar.appendChild(btnQuick);
      bar.appendChild(btnCopy);
      wrap.appendChild(bar);
    }

    chatView.appendChild(wrap);
  }

  chatView.scrollTop = chatView.scrollHeight;
}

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

  // Derive a meaningful short badge title (avoid generic words like "啥玩意，看不懂")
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
  const pinAnchor = activeAnchor || lastInferredCropAnchor;
  if (!editingNoteId && !pinAnchor) {
    alert('请先在左侧页面划词、点选节点或框选网页截图定位一个段落，再钉入便签。');
    return;
  }
  if (!activeAnchor && lastInferredCropAnchor) {
    activeAnchor = lastInferredCropAnchor;
  }

  stopActiveDistill();
  userManuallyEditedDraft = false;
  cachedAiDraft = null;
  showingAiDraft = false;

  // 1. 0ms Instant Complete Pre-Fill: all 5 fields (including full HTML body & tables!) are ready immediately!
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

  // 2. Non-blocking Fast Low-Effort AI Refinement via direct fetch (immune to MV3 30s SW kill!)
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
    const resp = await fetch(`${baseUrl}/api/distill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        agentId: selectedAgentId,
        proxyOverride,
        templateId: config?.defaultTemplateId,
        repoAliases: selectedRepoAlias ? [selectedRepoAlias] : [],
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
    repoAlias: selectedRepoAlias || undefined,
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
  const preClass = forStickyNote ? ' class="sn-diagram"' : '';
  const tokenized = escaped.replace(/```[\w-]*\n([\s\S]*?)```/g, (_m, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre${preClass}><code>${code.trimEnd()}</code></pre>`);
    return `@@CB_${idx}@@`;
  });

  const inline = (s: string) =>
    s
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`\n]+)`/g, '<code>$1</code>');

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

    // Markdown Table support (both in chat bubbles and in sticky note .sn-table!)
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

      const tblCls = forStickyNote ? ' class="sn-table"' : '';
      const thead = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
        .join('')}</tbody>`;
      out.push(`<table${tblCls}>${thead}${tbody}</table>`);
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

init();
