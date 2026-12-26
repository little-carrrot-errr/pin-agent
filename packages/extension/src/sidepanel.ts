import type {
  AgentProxyMode,
  ChatStreamEvent,
  ChatTurnRequest,
  DistilledNoteDraft,
  NoteTheme,
  PinAgentConfig,
  StickyNotePayload,
  TextQuoteAnchor
} from '@pin-agent/shared';
import type { ActivePageSelectionContext } from './background.js';

interface TurnItem {
  role: 'user' | 'assistant';
  questionForTurn?: string;
  attachedExcerpt?: string;
  text: string;
  thoughts: string;
  tools: string[];
  streaming?: boolean;
  error?: string;
}

const tabChat = document.getElementById('tabChat') as HTMLButtonElement;
const tabLogs = document.getElementById('tabLogs') as HTMLButtonElement;
const connDot = document.getElementById('connDot') as HTMLSpanElement;
const connText = document.getElementById('connText') as HTMLSpanElement;

const btnPicker = document.getElementById('btnPicker') as HTMLButtonElement;
const btnNewChat = document.getElementById('btnNewChat') as HTMLButtonElement;
const btnTheme = document.getElementById('btnTheme') as HTMLButtonElement;
const btnSettings = document.getElementById('btnSettings') as HTMLButtonElement;

const chatView = document.getElementById('chatView') as HTMLElement;
const logView = document.getElementById('logView') as HTMLElement;
const menuPopover = document.getElementById('menuPopover') as HTMLDivElement;

const chipsTray = document.getElementById('chipsTray') as HTMLDivElement;
const promptInput = document.getElementById('promptInput') as HTMLTextAreaElement;

const trigAgent = document.getElementById('trigAgent') as HTMLButtonElement;
const lblAgent = document.getElementById('lblAgent') as HTMLSpanElement;
const trigProxy = document.getElementById('trigProxy') as HTMLButtonElement;
const lblProxy = document.getElementById('lblProxy') as HTMLSpanElement;
const trigRepo = document.getElementById('trigRepo') as HTMLButtonElement;
const lblRepo = document.getElementById('lblRepo') as HTMLSpanElement;
const trigLock = document.getElementById('trigLock') as HTMLButtonElement;
const lblLock = document.getElementById('lblLock') as HTMLSpanElement;
const btnSend = document.getElementById('btnSend') as HTMLButtonElement;

const sheetMask = document.getElementById('sheetMask') as HTMLDivElement;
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

let selectedAgentId = 'agy';
let proxyOverride: AgentProxyMode = 'auto';
let selectedRepoAlias = '';
let readOnlyMode = true;
let sessionId: string | undefined;
let editingNoteId: string | undefined;
let followupTitle = '';

let targetTabId: number | undefined;
let targetFileUrl = '';
let targetPageTitle = '';
let targetSectionHeading = '';
let targetSurroundingText = '';
let activeAnchor: TextQuoteAnchor | null = null;

let turns: TurnItem[] = [];
let cliLogs: { cls: string; text: string }[] = [];
let isStreaming = false;
let activePort: chrome.runtime.Port | null = null;

const PROXY_LABELS: Record<AgentProxyMode, string> = {
  auto: '智能代理',
  on: '开启代理',
  off: '直连',
  custom: '独立代理'
};

const SEND_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`;
const STOP_ICON = `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`;

async function init(): Promise<void> {
  const stored = await chrome.storage.local.get(['uiTheme', 'lastRepoAlias']);
  document.documentElement.dataset.theme = stored.uiTheme === 'dark' ? 'dark' : 'light';
  if (stored.lastRepoAlias) selectedRepoAlias = String(stored.lastRepoAlias);

  await syncActiveTab();
  await loadConfigFromBridge();

  const ctxRes = await chrome.runtime.sendMessage({ type: 'ext:getLatestContext' });
  if (ctxRes?.ok && ctxRes.context) {
    applyIncomingContext(ctxRes.context as ActivePageSelectionContext);
  }

  renderAll();
}

function appendLog(cls: string, text: string): void {
  const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  cliLogs.push({ cls, text: `[${ts}] ${text}` });
  if (cliLogs.length > 300) cliLogs.shift();
  if (logView.classList.contains('active')) renderLogs();
}

function renderLogs(): void {
  if (cliLogs.length === 0) {
    logView.innerHTML = '<div class="log-line" style="color:#71717a;">暂无 CLI 执行记录。发送提问后将在此实时显示底层 CLI 进程参数、代理探活结果与流式事件。</div>';
    return;
  }
  logView.innerHTML = '';
  for (const item of cliLogs) {
    const row = document.createElement('div');
    row.className = `log-line ${item.cls}`;
    row.textContent = item.text;
    logView.appendChild(row);
  }
  logView.scrollTop = logView.scrollHeight;
}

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

async function syncActiveTab(): Promise<void> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    targetTabId = tab.id;
    targetFileUrl = tab.url || '';
    targetPageTitle = tab.title || '';

    const info = await chrome.tabs
      .sendMessage(tab.id, { type: 'pin-agent:get-page-info' })
      .catch(() => null);
    if (info?.ok) {
      targetFileUrl = info.fileUrl || targetFileUrl;
      targetPageTitle = info.pageTitle || targetPageTitle;
      if (info.metaRepo && !selectedRepoAlias) {
        selectedRepoAlias = info.metaRepo;
      }
    }
  } catch {
    // ignore
  }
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

function syncAgentDefaults(): void {
  if (!config) return;
  const profile = config.agents.find((a) => a.id === selectedAgentId);
  if (!profile) return;
  proxyOverride = profile.proxyMode || 'auto';
  readOnlyMode = profile.readOnlyDefault !== false;
  syncPillLabels();
}

function syncPillLabels(): void {
  lblAgent.textContent = selectedAgentId;
  lblProxy.textContent = PROXY_LABELS[proxyOverride] || proxyOverride;
  lblRepo.textContent = selectedRepoAlias || '无仓库';
  lblLock.textContent = readOnlyMode ? '只读' : '可写';
  trigLock.classList.toggle('safe', readOnlyMode);
}

// --- Custom Popover Menus (Orca / Linear style) ---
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
    lbl.textContent = '选择本地 CLI Agent';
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
        selectedAgentId = a.id;
        sessionId = undefined;
        syncAgentDefaults();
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
      { id: 'auto', title: '智能按需 (端口在线才启用)' },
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
      { alias: '', label: '不绑定仓库 (仅当前页面)' },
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
  syncPillLabels();
});

// --- Orca Picker & Header Buttons ---
btnPicker.addEventListener('click', async () => {
  await syncActiveTab();
  if (!targetTabId) return;
  const res = await chrome.tabs
    .sendMessage(targetTabId, { type: 'pin-agent:start-picker' })
    .catch(() => null);
  btnPicker.classList.toggle('active', Boolean(res?.active));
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
  turns = [];
  sessionId = undefined;
  editingNoteId = undefined;
  followupTitle = '';
  if (bridgeOnline) connText.textContent = '已就绪';
  renderChips();
  renderAll();
  promptInput.focus();
});

// --- Context Sync from Left HTML Page ---
function applyIncomingContext(ctx: ActivePageSelectionContext): void {
  btnPicker.classList.remove('active');
  targetTabId = ctx.tabId || targetTabId;
  targetFileUrl = ctx.fileUrl || targetFileUrl;
  targetPageTitle = ctx.pageTitle || targetPageTitle;
  targetSectionHeading = ctx.sectionHeading || '';
  targetSurroundingText = ctx.surroundingText || '';

  if (ctx.followup) {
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
  }
}

function renderChips(): void {
  chipsTray.innerHTML = '';
  if (!activeAnchor && !editingNoteId) {
    chipsTray.classList.remove('visible');
    return;
  }
  chipsTray.classList.add('visible');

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

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'sidepanel:contextUpdated' && msg.context) {
    applyIncomingContext(msg.context as ActivePageSelectionContext);
  }
});

chrome.tabs.onActivated.addListener(() => {
  syncActiveTab();
});

// --- Chat Send & Streaming ---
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
    activePort?.postMessage({ type: 'abort' });
  } else {
    sendTurn();
  }
});

async function sendTurn(): Promise<void> {
  const prompt = promptInput.value.trim();
  if (!prompt || isStreaming) return;

  if (!bridgeOnline) {
    await loadConfigFromBridge();
    if (!bridgeOnline) {
      renderAll();
      return;
    }
  }

  await syncActiveTab();
  promptInput.value = '';
  promptInput.style.height = 'auto';

  turns.push({
    role: 'user',
    text: prompt,
    attachedExcerpt: activeAnchor?.exact || (editingNoteId ? followupTitle : undefined),
    thoughts: '',
    tools: []
  });

  const assistant: TurnItem = {
    role: 'assistant',
    questionForTurn: prompt,
    text: '',
    thoughts: '',
    tools: [],
    streaming: true
  };
  turns.push(assistant);
  setStreamingState(true);
  renderAll();

  const payload: ChatTurnRequest = {
    agentId: selectedAgentId,
    prompt,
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

  appendLog('meta', `>>> 启动 ${selectedAgentId} (proxyOverride=${proxyOverride}, repo=${selectedRepoAlias || 'none'})`);

  const port = chrome.runtime.connect({ name: 'pin-agent-chat' });
  activePort = port;

  port.onMessage.addListener((msg) => {
    if (msg?.type === 'event') {
      const ev = msg.event as ChatStreamEvent;
      if (ev.type === 'meta') {
        connDot.className = 'conn-dot ok';
        connText.textContent = ev.proxyActive ? '代理运行' : '直连运行';
        connText.title = ev.proxyDetail;
        appendLog('meta', `CMD: ${ev.commandPreview} | ${ev.proxyDetail}`);
      } else if (ev.type === 'session') {
        sessionId = ev.sessionId;
        appendLog('meta', `Session ID: ${ev.sessionId}`);
      } else if (ev.type === 'thought') {
        assistant.thoughts += ev.delta;
        renderAll();
      } else if (ev.type === 'tool') {
        const label = ev.summary ? `${ev.name} (${ev.summary})` : ev.name;
        assistant.tools.push(label);
        appendLog('tool', `TOOL: ${label}`);
        renderAll();
      } else if (ev.type === 'delta') {
        assistant.text += ev.text;
        renderAll();
      } else if (ev.type === 'error') {
        assistant.error = ev.message;
        appendLog('err', `ERROR: ${ev.message}`);
        renderAll();
      } else if (ev.type === 'done') {
        if (ev.sessionId) sessionId = ev.sessionId;
        if (ev.fullText && !assistant.text) assistant.text = ev.fullText;
        appendLog('meta', `<<< 回合完成 (${assistant.text.length} chars)`);
      }
    } else if (msg?.type === 'stream-closed') {
      assistant.streaming = false;
      setStreamingState(false);
      renderAll();
      port.disconnect();
    }
  });

  port.postMessage({ type: 'start', payload });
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
      <h3>并排阅读与源码考证</h3>
      <p>原生右侧分栏绝不遮挡正文。在左侧划词或点选段落，向本地 CLI 提问并将结论钉回 HTML。</p>
      <div class="quick-pills">
        <button id="qpPick" class="quick-pill" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2"/></svg>
          点选页面段落
        </button>
        <button id="qpSettings" class="quick-pill" type="button">配置仓库与代理</button>
      </div>
    `;
    chatView.appendChild(empty);
    empty.querySelector('#qpPick')?.addEventListener('click', () => btnPicker.click());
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
      const txt = document.createElement('div');
      txt.textContent = t.text;
      u.appendChild(txt);
      chatView.appendChild(u);
      continue;
    }

    const wrap = document.createElement('div');
    wrap.className = 'turn-assistant';

    // Orca-style collapsible tool & reasoning trace
    if (t.tools.length > 0 || t.thoughts || (t.streaming && !t.text)) {
      const details = document.createElement('details');
      details.className = 'trace-box';
      const lastStep =
        t.tools[t.tools.length - 1] || (t.thoughts ? '推理思考中...' : '正在调用本地 CLI...');
      const summaryText = t.streaming
        ? lastStep
        : t.tools.length > 0
          ? `已执行 ${t.tools.length} 步源码检索`
          : '查看思考过程';

      details.innerHTML = `
        <summary>
          ${t.streaming ? '<span class="spinner"></span>' : '<span style="color:var(--emerald)">✓</span>'}
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(summaryText)}</span>
        </summary>
        <div class="trace-items">
          ${t.tools.map((step) => `<div>→ ${escapeHtml(step)}</div>`).join('')}
          ${t.thoughts ? `<div style="opacity:0.85;margin-top:3px;">${escapeHtml(t.thoughts.slice(-400))}</div>` : ''}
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

    if (t.error) {
      const err = document.createElement('div');
      err.className = 'err-box';
      err.textContent = t.error;
      wrap.appendChild(err);
    }

    if (!t.streaming && t.text.trim()) {
      const bar = document.createElement('div');
      bar.className = 'turn-bar';

      const btnDistill = document.createElement('button');
      btnDistill.type = 'button';
      btnDistill.className = 'act-chip primary';
      btnDistill.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>
        <span>${editingNoteId ? '提炼更新便签' : '提炼钉入段落'}</span>
      `;
      btnDistill.addEventListener('click', () =>
        openPinSheet(t.questionForTurn || '', t.text, true)
      );

      const btnQuick = document.createElement('button');
      btnQuick.type = 'button';
      btnQuick.className = 'act-chip';
      btnQuick.textContent = editingNoteId ? '原话覆盖' : '直接钉入';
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

      bar.appendChild(btnDistill);
      bar.appendChild(btnQuick);
      bar.appendChild(btnCopy);
      wrap.appendChild(bar);
    }

    chatView.appendChild(wrap);
  }

  chatView.scrollTop = chatView.scrollHeight;
}

async function openPinSheet(
  question: string,
  answerMd: string,
  aiDistill: boolean
): Promise<void> {
  if (!editingNoteId && !activeAnchor) {
    alert('请先在左侧页面划词选中句子，或点击右上角靶心图标点选要挂载便签的段落。');
    return;
  }

  sheetMask.classList.add('open');

  if (!aiDistill) {
    const shortTitle = (question || activeAnchor?.exact || '源码便签').slice(0, 15);
    fillDraft({
      badgeTitle: shortTitle,
      cardTitle: question || shortTitle,
      sourceBadge: '',
      leadHtml: '',
      bodyHtml: renderMarkdown(answerMd)
    });
    return;
  }

  draftBadgeTitle.value = '正在提炼便签...';
  draftBody.value = '请稍候...';
  btnConfirmPin.disabled = true;

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'bridge:distill',
      payload: {
        agentId: selectedAgentId,
        proxyOverride,
        templateId: config?.defaultTemplateId,
        repoAliases: selectedRepoAlias ? [selectedRepoAlias] : [],
        sessionId,
        selectedText: activeAnchor?.exact || '',
        question,
        answerMarkdown: answerMd
      }
    });
    if (res?.ok && res.draft) {
      fillDraft(res.draft as DistilledNoteDraft);
    } else {
      throw new Error(res?.error || 'failed');
    }
  } catch {
    const shortTitle = (question || activeAnchor?.exact || '源码便签').slice(0, 15);
    fillDraft({
      badgeTitle: shortTitle,
      cardTitle: question || shortTitle,
      sourceBadge: '',
      leadHtml: '',
      bodyHtml: renderMarkdown(answerMd)
    });
  } finally {
    btnConfirmPin.disabled = false;
  }
}

function fillDraft(d: DistilledNoteDraft): void {
  draftBadgeTitle.value = d.badgeTitle || '源码便签';
  draftCardTitle.value = d.cardTitle || d.badgeTitle || '源码便签';
  draftSource.value = d.sourceBadge || '';
  draftLead.value = d.leadHtml || '';
  draftBody.value = d.bodyHtml || '';
}

const hideSheet = () => sheetMask.classList.remove('open');
btnCloseSheet.addEventListener('click', hideSheet);
btnCancelSheet.addEventListener('click', hideSheet);

btnConfirmPin.addEventListener('click', async () => {
  await syncActiveTab();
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
    const res = await chrome.runtime.sendMessage({
      type: 'bridge:saveHtml',
      payload: {
        filePath: targetFileUrl,
        note,
        theme,
        mode
      }
    });
    if (!res?.ok) throw new Error(res?.error || '保存失败');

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

function renderMarkdown(md: string): string {
  const escaped = escapeHtml(md);
  const codeBlocks: string[] = [];
  const tokenized = escaped.replace(/```[\w-]*\n([\s\S]*?)```/g, (_m, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${code.trimEnd()}</code></pre>`);
    return `@@CB_${idx}@@`;
  });

  const inline = (s: string) =>
    s
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`\n]+)`/g, '<code>$1</code>');

  const out: string[] = [];
  let inUl = false;

  for (const raw of tokenized.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      if (inUl) {
        out.push('</ul>');
        inUl = false;
      }
      continue;
    }
    if (/^@@CB_\d+@@$/.test(line)) {
      if (inUl) {
        out.push('</ul>');
        inUl = false;
      }
      out.push(line);
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.+)$/);
    if (h) {
      if (inUl) {
        out.push('</ul>');
        inUl = false;
      }
      out.push(`<h4>${inline(h[2])}</h4>`);
      continue;
    }
    const li = line.match(/^[-*•]\s+(.+)$/);
    if (li) {
      if (!inUl) {
        out.push('<ul>');
        inUl = true;
      }
      out.push(`<li>${inline(li[1])}</li>`);
      continue;
    }
    if (inUl) {
      out.push('</ul>');
      inUl = false;
    }
    out.push(`<p>${inline(line)}</p>`);
  }
  if (inUl) out.push('</ul>');

  return out.join('\n').replace(/@@CB_(\d+)@@/g, (_m, i) => codeBlocks[Number(i)] || '');
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

init();
