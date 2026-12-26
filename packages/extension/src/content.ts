import {
  PIN_AGENT_STYLE_ID,
  SELF_CONTAINED_CSS,
  SELF_CONTAINED_JS,
  renderStickyNoteCardHtml
} from '@pin-agent/html-runtime';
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

interface ChatMessageItem {
  role: 'user' | 'assistant';
  questionForTurn?: string;
  text: string;
  thoughts?: string;
  tools?: string[];
  streaming?: boolean;
  error?: string;
}

(function initPinAgentContentScript() {
  if ((window as any).__PIN_AGENT_CONTENT_LOADED__) return;
  (window as any).__PIN_AGENT_CONTENT_LOADED__ = true;

  document.documentElement.dataset.pinAgentExt = 'active';

  // Ensure live page has PinAgent runtime CSS & JS so hot-mounted notes work immediately without reload
  if (!document.getElementById(PIN_AGENT_STYLE_ID)) {
    const style = document.createElement('style');
    style.id = PIN_AGENT_STYLE_ID;
    style.textContent = SELF_CONTAINED_CSS;
    (document.head || document.documentElement).appendChild(style);
  }
  if (!(window as any).__PIN_AGENT_RUNTIME_ACTIVE__) {
    try {
      // Execute self-contained binder in content-script isolated world & register refresh hook
      const fn = new Function(SELF_CONTAINED_JS);
      fn();
    } catch {
      // CSP fallback handled via direct DOM listeners below
    }
  }

  let config: PinAgentConfig | null = null;
  let detectedMap = new Map<string, boolean>();
  let selectedAgentId = 'agy';
  let proxyOverride: AgentProxyMode = 'auto';
  let selectedRepoAlias = '';
  let readOnlyMode = true;
  let sessionId: string | undefined;
  let editingNoteId: string | undefined;

  let pendingRange: Range | null = null;
  let pendingAnchor: TextQuoteAnchor | null = null;
  let pendingSurrounding = '';
  let pendingHeading = '';

  let messages: ChatMessageItem[] = [];
  let activePort: chrome.runtime.Port | null = null;
  let isStreaming = false;
  let draftEditorState: {
    open: boolean;
    loading: boolean;
    draft: DistilledNoteDraft;
    theme: NoteTheme;
  } | null = null;

  const pageStorageKey = `pin-agent:repo:${location.pathname}`;
  try {
    const metaRepo = document
      .querySelector('meta[name="pin-agent:repo"]')
      ?.getAttribute('content');
    selectedRepoAlias = metaRepo || localStorage.getItem(pageStorageKey) || '';
  } catch {
    // ignore storage restriction
  }

  // Create Shadow DOM Host for Selection Pill & Margin Chat Drawer
  const host = document.createElement('div');
  host.id = 'pin-agent-ext-host';
  host.style.all = 'initial';
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif; }
      .sel-pill {
        position: fixed;
        z-index: 2147483640;
        display: none;
        align-items: center;
        gap: 6px;
        background: #0f172a;
        color: #fde68a;
        border: 1px solid #f59e0b;
        border-radius: 999px;
        padding: 6px 13px;
        font-size: 12.5px;
        font-weight: 700;
        cursor: pointer;
        box-shadow: 0 10px 26px rgba(15, 23, 42, 0.35);
        user-select: none;
      }
      .sel-pill:hover { background: #1e293b; transform: translateY(-1px); }

      .drawer {
        position: fixed;
        top: 0;
        right: 0;
        bottom: 0;
        width: 440px;
        max-width: 94vw;
        z-index: 2147483641;
        background: #0f172a;
        color: #f8fafc;
        border-left: 1px solid #334155;
        box-shadow: -14px 0 38px rgba(2, 6, 23, 0.45);
        display: none;
        flex-direction: column;
      }
      .drawer.open { display: flex; }

      .topbar {
        padding: 12px 14px 10px;
        background: #0b1120;
        border-bottom: 1px solid #1e293b;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .topbar-row1 {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .brand {
        font-size: 14.5px;
        font-weight: 800;
        color: #fde68a;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .icon-btns { display: flex; align-items: center; gap: 6px; }
      .icon-btn {
        background: #1e293b;
        color: #cbd5e1;
        border: 1px solid #334155;
        border-radius: 6px;
        padding: 4px 8px;
        font-size: 11.8px;
        font-weight: 600;
        cursor: pointer;
      }
      .icon-btn:hover { background: #334155; color: #fff; }

      .controls {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }
      .ctrl-select, .ctrl-btn {
        background: #1e293b;
        color: #e2e8f0;
        border: 1px solid #334155;
        border-radius: 7px;
        padding: 5px 8px;
        font-size: 11.8px;
        outline: none;
        width: 100%;
      }
      .ctrl-select:focus { border-color: #f59e0b; }
      .status-strip {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        color: #94a3b8;
        padding: 2px 2px 0;
      }
      .status-dot { color: #34d399; font-weight: 600; }

      .ctx-box {
        margin: 10px 12px 0;
        padding: 9px 11px;
        background: rgba(245, 158, 11, 0.12);
        border: 1px solid rgba(245, 158, 11, 0.35);
        border-left: 3px solid #f59e0b;
        border-radius: 8px;
        font-size: 12px;
        color: #fef3c7;
        max-height: 96px;
        overflow-y: auto;
        line-height: 1.45;
      }
      .ctx-label {
        font-size: 10.8px;
        font-weight: 700;
        color: #fbbf24;
        margin-bottom: 3px;
        display: flex;
        justify-content: space-between;
      }

      .chat-list {
        flex: 1;
        overflow-y: auto;
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .empty-hint {
        margin: auto;
        text-align: center;
        color: #64748b;
        font-size: 12.5px;
        line-height: 1.6;
        padding: 20px;
      }
      .msg {
        border-radius: 10px;
        padding: 10px 12px;
        font-size: 13px;
        line-height: 1.6;
        word-break: break-word;
      }
      .msg.user {
        background: #1e293b;
        border: 1px solid #334155;
        color: #f1f5f9;
        align-self: flex-end;
        max-width: 90%;
      }
      .msg.assistant {
        background: #131c31;
        border: 1px solid #263554;
        color: #e2e8f0;
        align-self: stretch;
      }
      .msg-tools {
        font-size: 11px;
        color: #38bdf8;
        background: rgba(14, 165, 233, 0.1);
        border-radius: 5px;
        padding: 4px 7px;
        margin-bottom: 6px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      .msg-text {
        white-space: pre-wrap;
      }
      .msg-text code {
        background: rgba(15, 23, 42, 0.75);
        color: #fde68a;
        padding: 1px 5px;
        border-radius: 4px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.9em;
      }
      .msg-err {
        color: #fca5a5;
        background: rgba(239, 68, 68, 0.14);
        border: 1px solid rgba(239, 68, 68, 0.35);
        padding: 6px 8px;
        border-radius: 6px;
        margin-top: 6px;
        font-size: 12px;
      }
      .msg-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 9px;
        padding-top: 8px;
        border-top: 1px dashed #263554;
      }
      .act-btn {
        background: rgba(245, 158, 11, 0.16);
        color: #fde68a;
        border: 1px solid rgba(245, 158, 11, 0.45);
        border-radius: 6px;
        padding: 4px 9px;
        font-size: 11.6px;
        font-weight: 700;
        cursor: pointer;
      }
      .act-btn:hover { background: #d97706; color: #fff; }
      .act-btn.secondary {
        background: rgba(148, 163, 184, 0.12);
        color: #cbd5e1;
        border-color: #475569;
      }
      .act-btn.secondary:hover { background: #334155; color: #fff; }

      /* Draft Editor Drawer Overlay */
      .draft-panel {
        background: #0b1120;
        border-top: 2px solid #f59e0b;
        padding: 12px;
        display: none;
        flex-direction: column;
        gap: 7px;
        max-height: 56vh;
        overflow-y: auto;
      }
      .draft-panel.open { display: flex; }
      .draft-panel label {
        font-size: 11px;
        font-weight: 700;
        color: #fbbf24;
        display: block;
        margin-bottom: 2px;
      }
      .draft-input, .draft-textarea {
        width: 100%;
        background: #1e293b;
        color: #f8fafc;
        border: 1px solid #334155;
        border-radius: 6px;
        padding: 6px 8px;
        font-size: 12px;
        outline: none;
      }
      .draft-textarea {
        min-height: 92px;
        resize: vertical;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        line-height: 1.45;
      }
      .draft-btns {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 4px;
      }

      .composer {
        padding: 10px 12px 12px;
        background: #0b1120;
        border-top: 1px solid #1e293b;
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .composer textarea {
        width: 100%;
        min-height: 66px;
        max-height: 160px;
        resize: vertical;
        background: #1e293b;
        color: #f8fafc;
        border: 1px solid #334155;
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 13px;
        line-height: 1.5;
        outline: none;
      }
      .composer textarea:focus { border-color: #f59e0b; }
      .composer-bar {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .send-btn {
        background: linear-gradient(180deg, #f59e0b 0%, #d97706 100%);
        color: #fff;
        border: 1px solid #b45309;
        border-radius: 7px;
        padding: 6px 14px;
        font-size: 12.5px;
        font-weight: 700;
        cursor: pointer;
      }
      .send-btn:disabled { opacity: 0.5; cursor: not-allowed; }
      .stop-btn {
        background: #ef4444;
        color: #fff;
        border: none;
        border-radius: 7px;
        padding: 6px 14px;
        font-size: 12.5px;
        font-weight: 700;
        cursor: pointer;
      }
      .toast {
        position: fixed;
        bottom: 22px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147483645;
        background: #0f172a;
        color: #fde68a;
        border: 1px solid #f59e0b;
        border-radius: 999px;
        padding: 7px 16px;
        font-size: 12.5px;
        font-weight: 700;
        box-shadow: 0 10px 25px rgba(0, 0, 0, 0.35);
        display: none;
      }
    </style>

    <button id="selPill" class="sel-pill" type="button">📌 问本地 Agent</button>
    <div id="toast" class="toast"></div>

    <aside id="drawer" class="drawer">
      <div class="topbar">
        <div class="topbar-row1">
          <div class="brand">📌 PinAgent 页边考证</div>
          <div class="icon-btns">
            <button id="btnNewChat" class="icon-btn" title="开启新会话">＋ 新对话</button>
            <button id="btnLock" class="icon-btn" title="切换代码仓只读保护">🔒 只读</button>
            <button id="btnSettings" class="icon-btn" title="打开代理与 CLI 设置页">⚙️</button>
            <button id="btnClose" class="icon-btn" title="收起抽屉">✕</button>
          </div>
        </div>
        <div class="controls">
          <select id="agentSelect" class="ctrl-select" title="选择本地 CLI Agent"></select>
          <select id="proxySelect" class="ctrl-select" title="按需切换当前会话代理策略">
            <option value="auto">🌐 代理: 智能按需 (Auto)</option>
            <option value="on">🌐 代理: 强制开启 (On)</option>
            <option value="off">🌐 代理: 纯净直连 (Off)</option>
            <option value="custom">🌐 代理: 独立代理 URL</option>
          </select>
        </div>
        <div class="controls">
          <select id="repoSelect" class="ctrl-select" style="grid-column: span 2;" title="关联本地源码仓库（仅在 HTML 中存别名，不泄露绝对路径）"></select>
        </div>
        <div class="status-strip">
          <span id="proxyLiveStatus" class="status-dot">就绪</span>
          <span id="sessionBadge">未建立会话</span>
        </div>
      </div>

      <div id="ctxBox" class="ctx-box" style="display:none;">
        <div class="ctx-label">
          <span id="ctxModeLabel">📍 已锚定原文片段</span>
          <span id="ctxClear" style="cursor:pointer;opacity:0.8;">清除</span>
        </div>
        <div id="ctxText"></div>
      </div>

      <div id="chatList" class="chat-list">
        <div class="empty-hint">
          在左侧 HTML 页面<b>划词选中任意句子</b>，<br>即可结合本地源码仓库向 <code>agy / cc / opencode</code> 提问，<br>并将结论一键固化为<b>自包含便签</b>写回本 HTML 文件。
        </div>
      </div>

      <div id="draftPanel" class="draft-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong style="font-size:12.8px;color:#fde68a;">📌 预览并钉入 HTML 便签</strong>
          <select id="draftTheme" class="ctrl-select" style="width:auto;padding:2px 8px;">
            <option value="amber">暖黄胶带便签</option>
            <option value="clean">现代亮暗自适应</option>
            <option value="margin">学术紫边批注</option>
          </select>
        </div>
        <div>
          <label>行内胶囊短标题 (.note-ref)</label>
          <input id="draftBadgeTitle" class="draft-input" />
        </div>
        <div style="display:grid;grid-template-columns:3fr 2fr;gap:6px;">
          <div>
            <label>卡片完整标题</label>
            <input id="draftCardTitle" class="draft-input" />
          </div>
          <div>
            <label>源码依据徽章 (文件:行号)</label>
            <input id="draftSource" class="draft-input" placeholder="如 GatewayDrain.java:405" />
          </div>
        </div>
        <div>
          <label>💡 一句话直觉破题 (.sn-lead，可留空)</label>
          <input id="draftLead" class="draft-input" />
        </div>
        <div>
          <label>便签正文 HTML (支持 &lt;p&gt; &lt;ul&gt; &lt;code&gt; &lt;pre class="sn-diagram"&gt; &lt;table class="sn-table"&gt;)</label>
          <textarea id="draftBody" class="draft-textarea"></textarea>
        </div>
        <div class="draft-btns">
          <button id="btnDraftCancel" class="icon-btn" type="button">取消</button>
          <button id="btnDraftSave" class="send-btn" type="button">💾 写入本地 HTML 文件</button>
        </div>
      </div>

      <div class="composer">
        <textarea id="promptInput" placeholder="输入你的问题（Enter 发送，Shift+Enter 换行）..."></textarea>
        <div class="composer-bar">
          <span style="font-size:11px;color:#64748b;">自动携带划词段落与所选仓库上下文</span>
          <div>
            <button id="btnStop" class="stop-btn" type="button" style="display:none;">⏹ 停止</button>
            <button id="btnSend" class="send-btn" type="button">发送提问 ↵</button>
          </div>
        </div>
      </div>
    </aside>
  `;

  const selPill = shadow.getElementById('selPill') as HTMLButtonElement;
  const toastEl = shadow.getElementById('toast') as HTMLDivElement;
  const drawer = shadow.getElementById('drawer') as HTMLElement;
  const agentSelect = shadow.getElementById('agentSelect') as HTMLSelectElement;
  const proxySelect = shadow.getElementById('proxySelect') as HTMLSelectElement;
  const repoSelect = shadow.getElementById('repoSelect') as HTMLSelectElement;
  const proxyLiveStatus = shadow.getElementById('proxyLiveStatus') as HTMLSpanElement;
  const sessionBadge = shadow.getElementById('sessionBadge') as HTMLSpanElement;
  const btnNewChat = shadow.getElementById('btnNewChat') as HTMLButtonElement;
  const btnLock = shadow.getElementById('btnLock') as HTMLButtonElement;
  const btnSettings = shadow.getElementById('btnSettings') as HTMLButtonElement;
  const btnClose = shadow.getElementById('btnClose') as HTMLButtonElement;

  const ctxBox = shadow.getElementById('ctxBox') as HTMLDivElement;
  const ctxModeLabel = shadow.getElementById('ctxModeLabel') as HTMLSpanElement;
  const ctxText = shadow.getElementById('ctxText') as HTMLDivElement;
  const ctxClear = shadow.getElementById('ctxClear') as HTMLSpanElement;

  const chatList = shadow.getElementById('chatList') as HTMLDivElement;
  const promptInput = shadow.getElementById('promptInput') as HTMLTextAreaElement;
  const btnSend = shadow.getElementById('btnSend') as HTMLButtonElement;
  const btnStop = shadow.getElementById('btnStop') as HTMLButtonElement;

  const draftPanel = shadow.getElementById('draftPanel') as HTMLDivElement;
  const draftTheme = shadow.getElementById('draftTheme') as HTMLSelectElement;
  const draftBadgeTitle = shadow.getElementById('draftBadgeTitle') as HTMLInputElement;
  const draftCardTitle = shadow.getElementById('draftCardTitle') as HTMLInputElement;
  const draftSource = shadow.getElementById('draftSource') as HTMLInputElement;
  const draftLead = shadow.getElementById('draftLead') as HTMLInputElement;
  const draftBody = shadow.getElementById('draftBody') as HTMLTextAreaElement;
  const btnDraftCancel = shadow.getElementById('btnDraftCancel') as HTMLButtonElement;
  const btnDraftSave = shadow.getElementById('btnDraftSave') as HTMLButtonElement;

  function showToast(text: string): void {
    toastEl.textContent = text;
    toastEl.style.display = 'block';
    setTimeout(() => {
      toastEl.style.display = 'none';
    }, 2800);
  }

  async function refreshConfig(): Promise<void> {
    const res = await chrome.runtime.sendMessage({ type: 'bridge:getConfig' });
    if (!res?.ok || !res.config) {
      proxyLiveStatus.textContent = '🔴 Bridge 未连接 (点 ⚙️ 查看)';
      proxyLiveStatus.style.color = '#fca5a5';
      return;
    }
    config = res.config as PinAgentConfig;
    detectedMap = new Map(
      (res.detectedAgents || []).map((a: any) => [a.id, Boolean(a.installed)])
    );

    const enabledAgents = config.agents.filter((a) => a.enabled);
    if (!enabledAgents.some((a) => a.id === selectedAgentId)) {
      selectedAgentId = config.defaultAgentId || enabledAgents[0]?.id || 'agy';
    }

    agentSelect.innerHTML = '';
    for (const a of enabledAgents) {
      const opt = document.createElement('option');
      opt.value = a.id;
      const installed = detectedMap.get(a.id);
      opt.textContent = `${installed ? '🟢' : '⚪'} ${a.name}`;
      if (a.id === selectedAgentId) opt.selected = true;
      agentSelect.appendChild(opt);
    }

    syncAgentDefaultsToControls();

    repoSelect.innerHTML = '';
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = '📁 不绑定代码仓库（仅基于当前 HTML 问答）';
    repoSelect.appendChild(noneOpt);

    for (const ws of config.workspaces) {
      const opt = document.createElement('option');
      opt.value = ws.alias;
      opt.textContent = `📁 仓库: ${ws.alias}`;
      if (ws.alias === selectedRepoAlias) opt.selected = true;
      repoSelect.appendChild(opt);
    }
    const addOpt = document.createElement('option');
    addOpt.value = '__add_workspace__';
    addOpt.textContent = '＋ 在设置页添加本地代码仓库...';
    repoSelect.appendChild(addOpt);

    draftTheme.value = config.defaultTheme || 'amber';
    proxyLiveStatus.textContent = '🟢 Bridge 已就绪';
    proxyLiveStatus.style.color = '#34d399';
  }

  function syncAgentDefaultsToControls(): void {
    if (!config) return;
    const profile = config.agents.find((a) => a.id === selectedAgentId);
    if (!profile) return;
    proxyOverride = profile.proxyMode || 'auto';
    proxySelect.value = proxyOverride;
    readOnlyMode = profile.readOnlyDefault ?? true;
    renderLockButton();
  }

  function renderLockButton(): void {
    btnLock.textContent = readOnlyMode ? '🔒 只读' : '✏️ 可写';
    btnLock.style.color = readOnlyMode ? '#6ee7b7' : '#fde68a';
  }

  agentSelect.addEventListener('change', () => {
    selectedAgentId = agentSelect.value;
    sessionId = undefined;
    sessionBadge.textContent = '切换 Agent -> 新会话';
    syncAgentDefaultsToControls();
  });

  proxySelect.addEventListener('change', () => {
    proxyOverride = proxySelect.value as AgentProxyMode;
  });

  repoSelect.addEventListener('change', () => {
    if (repoSelect.value === '__add_workspace__') {
      repoSelect.value = selectedRepoAlias;
      chrome.runtime.sendMessage({ type: 'ext:openOptions' });
      return;
    }
    selectedRepoAlias = repoSelect.value;
    try {
      localStorage.setItem(pageStorageKey, selectedRepoAlias);
    } catch {
      // ignore
    }
  });

  btnLock.addEventListener('click', () => {
    readOnlyMode = !readOnlyMode;
    renderLockButton();
  });

  btnSettings.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'ext:openOptions' });
  });

  btnClose.addEventListener('click', () => {
    drawer.classList.remove('open');
  });

  btnNewChat.addEventListener('click', () => {
    sessionId = undefined;
    editingNoteId = undefined;
    messages = [];
    draftPanel.classList.remove('open');
    sessionBadge.textContent = '新会话';
    renderMessages();
  });

  ctxClear.addEventListener('click', () => {
    pendingAnchor = null;
    pendingRange = null;
    editingNoteId = undefined;
    ctxBox.style.display = 'none';
  });

  // Selection Detection on HTML Page
  document.addEventListener('mouseup', (e) => {
    if (e. composedPath().includes(host)) return;
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        selPill.style.display = 'none';
        return;
      }
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (text.length < 2 || text.length > 1600) {
        selPill.style.display = 'none';
        return;
      }
      const range = sel.getRangeAt(0);
      const containerEl =
        (range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
          ? (range.commonAncestorContainer as Element)
          : range.commonAncestorContainer.parentElement) || document.body;

      // Skip selection inside existing sticky-note control buttons or floating dock
      if (containerEl.closest('#pin-agent-dock, .sticky-note-head, .pa-sticky-actions')) {
        selPill.style.display = 'none';
        return;
      }

      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const anchor = buildTextQuoteAnchor(range, text);
      const block = containerEl.closest('li, p, .qa-layer, blockquote, td, section, article') || containerEl;
      const heading = findNearestHeading(block);

      pendingRange = range.cloneRange();
      pendingAnchor = anchor;
      pendingSurrounding = (block.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 500);
      pendingHeading = heading;

      const pillTop = Math.max(8, rect.top - 40);
      const pillLeft = Math.min(window.innerWidth - 150, Math.max(8, rect.left + rect.width / 2 - 55));
      selPill.style.top = `${pillTop}px`;
      selPill.style.left = `${pillLeft}px`;
      selPill.style.display = 'inline-flex';
    }, 15);
  });

  document.addEventListener('mousedown', (e) => {
    if (!e.composedPath().includes(host)) {
      selPill.style.display = 'none';
    }
  });

  selPill.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    selPill.style.display = 'none';
    editingNoteId = undefined;
    await openDrawerWithCurrentSelection();
  });

  async function openDrawerWithCurrentSelection(): Promise<void> {
    drawer.classList.add('open');
    await refreshConfig();
    if (pendingAnchor) {
      ctxModeLabel.textContent = '📍 已锚定原文片段（回答后可钉为便签）';
      ctxText.textContent = `“${pendingAnchor.exact.slice(0, 180)}${pendingAnchor.exact.length > 180 ? '…' : ''}”`;
      ctxBox.style.display = 'block';
    }
    promptInput.focus();
  }

  function buildTextQuoteAnchor(range: Range, exactNormalized: string): TextQuoteAnchor {
    const el =
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? (range.commonAncestorContainer as Element)
        : range.commonAncestorContainer.parentElement;
    const scope = el?.closest('li, p, .qa-layer, section, article, body') || document.body;

    let prefix = '';
    let suffix = '';
    try {
      const preRange = document.createRange();
      preRange.selectNodeContents(scope);
      preRange.setEnd(range.startContainer, range.startOffset);
      prefix = preRange.toString().replace(/\s+/g, ' ').slice(-36);

      const postRange = document.createRange();
      postRange.selectNodeContents(scope);
      postRange.setStart(range.endContainer, range.endOffset);
      suffix = postRange.toString().replace(/\s+/g, ' ').slice(0, 36);
    } catch {
      // fallback empty prefix/suffix
    }

    return {
      exact: exactNormalized,
      prefix,
      suffix,
      blockHint: scope.tagName.toLowerCase() + (scope.id ? `#${scope.id}` : '')
    };
  }

  function findNearestHeading(el: Element): string {
    const section = el.closest('section, article, .chapter, .card');
    const h = section?.querySelector('h1, h2, h3, h4');
    return h?.textContent?.replace(/\s+/g, ' ').trim() || '';
  }

  // Send Chat Message via Background SSE Port
  btnSend.addEventListener('click', () => sendTurn());
  promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendTurn();
    }
  });

  btnStop.addEventListener('click', () => {
    activePort?.postMessage({ type: 'abort' });
  });

  function sendTurn(): void {
    const text = promptInput.value.trim();
    if (!text || isStreaming) return;
    promptInput.value = '';

    messages.push({ role: 'user', text });
    const assistantMsg: ChatMessageItem = {
      role: 'assistant',
      questionForTurn: text,
      text: '',
      tools: [],
      streaming: true
    };
    messages.push(assistantMsg);
    isStreaming = true;
    btnSend.style.display = 'none';
    btnStop.style.display = 'inline-block';
    renderMessages();

    const payload: ChatTurnRequest = {
      agentId: selectedAgentId,
      prompt: text,
      proxyOverride,
      readOnly: readOnlyMode,
      repoAliases: selectedRepoAlias ? [selectedRepoAlias] : [],
      sessionId,
      htmlContext: {
        filePath: location.href,
        pageTitle: document.title,
        selectedText: pendingAnchor?.exact,
        surroundingText: pendingSurrounding,
        sectionHeading: pendingHeading
      }
    };

    const port = chrome.runtime.connect({ name: 'pin-agent-chat' });
    activePort = port;

    port.onMessage.addListener((msg) => {
      if (msg?.type === 'event') {
        const ev = msg.event as ChatStreamEvent;
        if (ev.type === 'meta') {
          proxyLiveStatus.textContent = ev.proxyActive
            ? `🟢 ${ev.proxyDetail}`
            : `⚪ ${ev.proxyDetail}`;
          proxyLiveStatus.style.color = ev.proxyActive ? '#34d399' : '#cbd5e1';
        } else if (ev.type === 'session') {
          sessionId = ev.sessionId;
          sessionBadge.textContent = `会话: ${ev.sessionId.slice(0, 8)}…`;
        } else if (ev.type === 'tool') {
          const label = ev.summary ? `${ev.name}(${ev.summary})` : ev.name;
          assistantMsg.tools = [...(assistantMsg.tools || []).slice(-3), label];
          renderMessages();
        } else if (ev.type === 'delta') {
          assistantMsg.text += ev.text;
          renderMessages();
        } else if (ev.type === 'error') {
          assistantMsg.error = ev.message;
          renderMessages();
        } else if (ev.type === 'done') {
          if (ev.sessionId) {
            sessionId = ev.sessionId;
            sessionBadge.textContent = `会话: ${ev.sessionId.slice(0, 8)}…`;
          }
          if (ev.fullText && !assistantMsg.text) {
            assistantMsg.text = ev.fullText;
          }
        }
      } else if (msg?.type === 'stream-closed') {
        assistantMsg.streaming = false;
        isStreaming = false;
        btnSend.style.display = 'inline-block';
        btnStop.style.display = 'none';
        renderMessages();
        port.disconnect();
      }
    });

    port.postMessage({ type: 'start', payload });
  }

  function renderMessages(): void {
    if (messages.length === 0) {
      chatList.innerHTML = `
        <div class="empty-hint">
          在左侧 HTML 页面<b>划词选中任意句子</b>，<br>即可结合本地源码仓库向 <code>agy / cc / opencode</code> 提问，<br>并将结论一键固化为<b>自包含便签</b>写回本 HTML 文件。
        </div>`;
      return;
    }

    chatList.innerHTML = '';
    messages.forEach((m) => {
      const div = document.createElement('div');
      div.className = `msg ${m.role}`;

      if (m.role === 'assistant' && m.tools && m.tools.length > 0) {
        const toolBar = document.createElement('div');
        toolBar.className = 'msg-tools';
        toolBar.textContent = `🔎 考证调用: ${m.tools.join(' → ')}`;
        div.appendChild(toolBar);
      }

      const body = document.createElement('div');
      body.className = 'msg-text';
      body.textContent = m.text || (m.streaming ? '思考考证中...' : '');
      div.appendChild(body);

      if (m.error) {
        const errEl = document.createElement('div');
        errEl.className = 'msg-err';
        errEl.textContent = `⚠️ ${m.error}`;
        div.appendChild(errEl);
      }

      if (m.role === 'assistant' && !m.streaming && m.text.trim()) {
        const actions = document.createElement('div');
        actions.className = 'msg-actions';

        const btnDistill = document.createElement('button');
        btnDistill.type = 'button';
        btnDistill.className = 'act-btn';
        btnDistill.textContent = editingNoteId
          ? '✨ AI 提炼并更新原便签'
          : '✨ AI 提炼为大白话便签';
        btnDistill.addEventListener('click', () =>
          openDistillDraft(m.questionForTurn || '', m.text, true)
        );

        const btnQuickPin = document.createElement('button');
        btnQuickPin.type = 'button';
        btnQuickPin.className = 'act-btn secondary';
        btnQuickPin.textContent = editingNoteId ? '📌 直接原话覆盖便签' : '📌 直接原话转便签';
        btnQuickPin.addEventListener('click', () =>
          openDistillDraft(m.questionForTurn || '', m.text, false)
        );

        actions.appendChild(btnDistill);
        actions.appendChild(btnQuickPin);
        div.appendChild(actions);
      }

      chatList.appendChild(div);
    });
    chatList.scrollTop = chatList.scrollHeight;
  }

  async function openDistillDraft(
    question: string,
    answerMarkdown: string,
    useAiDistill: boolean
  ): Promise<void> {
    if (!editingNoteId && !pendingAnchor) {
      showToast('请先在左侧 HTML 页面划词选中要挂载便签的句子');
      return;
    }

    draftPanel.classList.add('open');
    if (!useAiDistill) {
      const quickTitle = (question || pendingAnchor?.exact || '源码便签').slice(0, 16);
      populateDraftFields({
        badgeTitle: quickTitle,
        cardTitle: question || `关于「${quickTitle}」的考证`,
        sourceBadge: '',
        leadHtml: '',
        bodyHtml: markdownToSimpleNoteHtml(answerMarkdown)
      });
      return;
    }

    draftBadgeTitle.value = '正在按模板提炼高密度源码便签...';
    draftBody.value = '请稍候...';
    btnDraftSave.disabled = true;

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'bridge:distill',
        payload: {
          agentId: selectedAgentId,
          proxyOverride,
          templateId: config?.defaultTemplateId,
          repoAliases: selectedRepoAlias ? [selectedRepoAlias] : [],
          sessionId,
          selectedText: pendingAnchor?.exact || '',
          question,
          answerMarkdown
        }
      });
      if (res?.ok && res.draft) {
        populateDraftFields(res.draft as DistilledNoteDraft);
      } else {
        throw new Error(res?.error || '提炼失败');
      }
    } catch (err: any) {
      showToast(`AI 提炼回退为原话格式 (${err?.message || 'error'})`);
      const quickTitle = (question || pendingAnchor?.exact || '源码便签').slice(0, 16);
      populateDraftFields({
        badgeTitle: quickTitle,
        cardTitle: question || quickTitle,
        sourceBadge: '',
        leadHtml: '',
        bodyHtml: markdownToSimpleNoteHtml(answerMarkdown)
      });
    } finally {
      btnDraftSave.disabled = false;
    }
  }

  function populateDraftFields(draft: DistilledNoteDraft): void {
    draftBadgeTitle.value = draft.badgeTitle || 'AI 便签';
    draftCardTitle.value = draft.cardTitle || draft.badgeTitle || 'AI 便签';
    draftSource.value = draft.sourceBadge || '';
    draftLead.value = draft.leadHtml || '';
    draftBody.value = draft.bodyHtml || '';
  }

  function markdownToSimpleNoteHtml(md: string): string {
    const esc = md.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return esc
      .replace(/```[\w-]*\n([\s\S]*?)```/g, '<pre class="sn-diagram"><code>$1</code></pre>')
      .split(/\n{2,}/)
      .map((p) => {
        const trimmed = p.trim();
        if (!trimmed) return '';
        if (trimmed.startsWith('<pre ')) return trimmed;
        return `<p>${trimmed
          .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
          .replace(/`([^`]+)`/g, '<code>$1</code>')
          .replace(/\n/g, '<br>')}</p>`;
      })
      .filter(Boolean)
      .join('\n');
  }

  btnDraftCancel.addEventListener('click', () => {
    draftPanel.classList.remove('open');
  });

  btnDraftSave.addEventListener('click', async () => {
    if (!location.href.startsWith('file://')) {
      showToast('当前页面不是本地 file:// HTML 文件，无法直接回写磁盘');
      return;
    }

    const now = new Date().toISOString();
    const noteId = editingNoteId || `note-pa-${Date.now().toString(36)}`;
    const theme = (draftTheme.value as NoteTheme) || 'amber';
    const note: StickyNotePayload = {
      id: noteId,
      badgeTitle: draftBadgeTitle.value.trim() || '源码便签',
      cardTitle: draftCardTitle.value.trim() || draftBadgeTitle.value.trim() || '源码便签',
      sourceBadge: draftSource.value.trim() || undefined,
      leadHtml: draftLead.value.trim() || undefined,
      bodyHtml: draftBody.value.trim() || '<p>（空）</p>',
      anchor: pendingAnchor || { exact: '', prefix: '', suffix: '' },
      agentId: selectedAgentId,
      sessionId,
      repoAlias: selectedRepoAlias || undefined,
      theme,
      createdAt: now,
      updatedAt: now
    };

    btnDraftSave.disabled = true;
    btnDraftSave.textContent = '写入中...';

    try {
      const mode = editingNoteId ? 'update' : 'insert';
      const res = await chrome.runtime.sendMessage({
        type: 'bridge:saveHtml',
        payload: {
          filePath: location.href,
          note,
          theme,
          mode
        }
      });

      if (!res?.ok) {
        throw new Error(res?.error || '保存失败');
      }

      hotMountNoteInLiveDom(note, mode);
      draftPanel.classList.remove('open');
      showToast(mode === 'update' ? '✅ 便签已更新并同步写回本地 HTML' : '📌 便签已钉入原文并保存至本地 HTML！');
    } catch (err: any) {
      showToast(`保存失败: ${err?.message || err}`);
    } finally {
      btnDraftSave.disabled = false;
      btnDraftSave.textContent = '💾 写入本地 HTML 文件';
    }
  });

  function hotMountNoteInLiveDom(note: StickyNotePayload, mode: 'insert' | 'update'): void {
    const cardHtml = renderStickyNoteCardHtml(note, note.theme || 'amber');
    const tempWrap = document.createElement('div');
    tempWrap.innerHTML = cardHtml;
    const newCardEl = tempWrap.firstElementChild as HTMLElement;
    newCardEl.hidden = false; // Auto-expand newly saved sticky note right away!

    if (mode === 'update') {
      const existing = document.getElementById(note.id);
      if (existing) existing.replaceWith(newCardEl);
      document.querySelectorAll(`button[data-note="${note.id}"]`).forEach((btn) => {
        btn.innerHTML = `📌 ${note.badgeTitle.replace(/^📌\s*/, '')} <span class="note-arrow">▾</span>`;
        btn.classList.add('is-open');
      });
    } else if (pendingRange) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'note-ref pa-note-ref is-open';
      btn.setAttribute('data-note', note.id);
      btn.setAttribute('aria-expanded', 'true');
      btn.innerHTML = `📌 ${note.badgeTitle.replace(/^📌\s*/, '')} <span class="note-arrow">▾</span>`;

      try {
        const mark = document.createElement('mark');
        mark.className = 'pa-highlight pa-flash';
        mark.setAttribute('data-note', note.id);
        pendingRange.surroundContents(mark);
        mark.insertAdjacentElement('afterend', btn);
      } catch {
        // Range crossed element boundaries: collapse to end and insert 📌 button cleanly
        const endRange = pendingRange.cloneRange();
        endRange.collapse(false);
        endRange.insertNode(btn);
      }

      const hostBlock = btn.closest('li, .qa-layer, p, blockquote, td');
      if (hostBlock && hostBlock.tagName === 'P') {
        hostBlock.insertAdjacentElement('afterend', newCardEl);
      } else if (hostBlock) {
        hostBlock.appendChild(newCardEl);
      } else {
        btn.insertAdjacentElement('afterend', newCardEl);
      }
    }

    if (typeof (window as any).__PIN_AGENT_REFRESH__ === 'function') {
      (window as any).__PIN_AGENT_REFRESH__();
    }
  }

  // Bidirectional Events from Self-Contained Sticky Notes (Follow-up / Delete / Open IDE)
  document.addEventListener('pin-agent:followup', async (e: any) => {
    const detail = e.detail || {};
    editingNoteId = detail.noteId;
    if (detail.agentId) selectedAgentId = detail.agentId;
    if (detail.sessionId) {
      sessionId = detail.sessionId;
      sessionBadge.textContent = `续聊会话: ${detail.sessionId.slice(0, 8)}…`;
    }
    if (detail.repoAlias) selectedRepoAlias = detail.repoAlias;

    drawer.classList.add('open');
    await refreshConfig();

    const noteEl = detail.noteId ? document.getElementById(detail.noteId) : null;
    const titleText = noteEl?.querySelector('.sticky-note-title')?.textContent?.trim() || detail.noteId;
    ctxModeLabel.textContent = `💬 正在续聊已有便签 ${detail.sessionId ? '(已恢复原 CLI 上下文)' : ''}`;
    ctxText.textContent = titleText;
    ctxBox.style.display = 'block';
    promptInput.focus();
  });

  document.addEventListener('pin-agent:delete', async (e: any) => {
    const noteId = e.detail?.noteId;
    if (!noteId) return;
    if (!confirm('确定要从本地 HTML 文件中移除这张便签吗？（会自动保留 .pin-backup 备份）')) {
      return;
    }
    const res = await chrome.runtime.sendMessage({
      type: 'bridge:saveHtml',
      payload: {
        filePath: location.href,
        mode: 'delete',
        note: {
          id: noteId,
          badgeTitle: '',
          cardTitle: '',
          bodyHtml: '',
          anchor: { exact: '', prefix: '', suffix: '' },
          agentId: selectedAgentId,
          createdAt: '',
          updatedAt: ''
        }
      }
    });
    if (res?.ok) {
      document.getElementById(noteId)?.remove();
      document.querySelectorAll(`button[data-note="${noteId}"]`).forEach((b) => b.remove());
      document.querySelectorAll(`mark.pa-highlight[data-note="${noteId}"]`).forEach((m) => {
        m.replaceWith(...Array.from(m.childNodes));
      });
      if (typeof (window as any).__PIN_AGENT_REFRESH__ === 'function') {
        (window as any).__PIN_AGENT_REFRESH__();
      }
      showToast('🗑️ 已从本地 HTML 移除该便签');
    } else {
      showToast(`移除失败: ${res?.error || 'unknown'}`);
    }
  });

  document.addEventListener('pin-agent:open-source', async (e: any) => {
    const { source, repoAlias } = e.detail || {};
    if (!source) return;
    const res = await chrome.runtime.sendMessage({
      type: 'bridge:openIde',
      payload: { source, repoAlias: repoAlias || selectedRepoAlias }
    });
    if (res?.ok) {
      showToast(`🚀 已在 ${res.ide} 打开 ${source}`);
    } else {
      showToast(`打开源码提示: ${res?.error || '请先绑定仓库路径'}`);
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'pin-agent:toggle-drawer') {
      const willOpen = !drawer.classList.contains('open');
      drawer.classList.toggle('open', willOpen);
      if (willOpen) refreshConfig();
      sendResponse({ ok: true });
    }
  });
})();
