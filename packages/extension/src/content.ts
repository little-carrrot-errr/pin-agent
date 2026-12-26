import {
  PIN_AGENT_STYLE_ID,
  SELF_CONTAINED_CSS,
  SELF_CONTAINED_JS,
  renderStickyNoteCardHtml
} from '@pin-agent/html-runtime';
import type { StickyNotePayload, TextQuoteAnchor } from '@pin-agent/shared';

/**
 * Orca-inspired In-Page Bridge (Reload-Safe):
 * - Uses an `AbortController` lifecycle tied to the current `chrome.runtime.id` session.
 * - Whenever the extension is reloaded in `chrome://extensions`, the old content script
 *   detects `!chrome.runtime?.id`, cleanly aborts all old DOM listeners without throwing
 *   `Extension context invalidated`, and allows the freshly auto-injected `content.js` to take over!
 */
(function initPinAgentContentScript() {
  if (document.contentType && !document.contentType.includes('html')) return;

  const currentExtSessionKey = (() => {
    try {
      return chrome?.runtime?.id || '';
    } catch {
      return '';
    }
  })();
  if (!currentExtSessionKey) return;

  // Tear down any previous content-script instance on this page before mounting fresh listeners
  if (typeof (window as any).__PIN_AGENT_TEARDOWN__ === 'function') {
    try {
      (window as any).__PIN_AGENT_TEARDOWN__();
    } catch {
      // ignore
    }
  }

  const lifecycleAbort = new AbortController();
  const { signal } = lifecycleAbort;

  document.getElementById('pin-agent-ext-host')?.remove();
  document.documentElement.dataset.pinAgentExt = 'active';

  if (!document.getElementById(PIN_AGENT_STYLE_ID)) {
    const style = document.createElement('style');
    style.id = PIN_AGENT_STYLE_ID;
    style.textContent = SELF_CONTAINED_CSS;
    (document.head || document.documentElement).appendChild(style);
  }
  if (!(window as any).__PIN_AGENT_RUNTIME_ACTIVE__) {
    try {
      const fn = new Function(SELF_CONTAINED_JS);
      fn();
    } catch {
      // ignore strict CSP
    }
  }

  let pendingRange: Range | null = null;
  let pendingContextPayload: any = null;
  let pickerActive = false;
  let hoveredBlock: HTMLElement | null = null;

  const host = document.createElement('div');
  host.id = 'pin-agent-ext-host';
  host.style.all = 'initial';
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });

  function teardownSelf(): void {
    if (signal.aborted) return;
    lifecycleAbort.abort();
    document.body.style.cursor = '';
    host.remove();
  }
  (window as any).__PIN_AGENT_TEARDOWN__ = teardownSelf;

  function isContextValid(): boolean {
    try {
      if (Boolean(chrome?.runtime?.id)) return true;
    } catch {
      // invalidated
    }
    teardownSelf();
    return false;
  }

  async function safeRuntimeSend(payload: unknown): Promise<any> {
    if (!isContextValid()) return null;
    try {
      return await chrome.runtime.sendMessage(payload);
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      if (msg.includes('Extension context invalidated') || !isContextValid()) {
        teardownSelf();
        return null;
      }
      return null;
    }
  }

  shadow.innerHTML = `
    <style>
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", sans-serif; }
      .popover {
        position: fixed;
        z-index: 2147483640;
        display: none;
        align-items: center;
        gap: 6px;
        background: rgba(24, 24, 27, 0.94);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        color: #fafafa;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 8px;
        padding: 5px 10px 5px 8px;
        font-size: 12px;
        font-weight: 550;
        letter-spacing: -0.01em;
        cursor: pointer;
        box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.28), 0 2px 6px rgba(0, 0, 0, 0.15);
        transition: transform 0.12s ease, background 0.12s ease;
        user-select: none;
      }
      .popover:hover {
        background: #27272a;
        transform: translateY(-1px);
      }
      .popover svg {
        width: 13.5px;
        height: 13.5px;
        color: #fbbf24;
        flex-shrink: 0;
      }
      .picker-frame {
        position: fixed;
        z-index: 2147483638;
        pointer-events: none;
        display: none;
        border: 1.5px solid #6366f1;
        background: rgba(99, 102, 241, 0.06);
        border-radius: 6px;
        transition: all 0.07s ease-out;
      }
      .picker-tag {
        position: absolute;
        top: -21px;
        left: -1px;
        background: #6366f1;
        color: #ffffff;
        font-size: 10.5px;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: 4px 4px 4px 0;
        white-space: nowrap;
      }
      .picker-hud {
        position: fixed;
        top: 14px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147483644;
        display: none;
        align-items: center;
        gap: 10px;
        background: rgba(24, 24, 27, 0.94);
        backdrop-filter: blur(10px);
        color: #fafafa;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 999px;
        padding: 6px 14px;
        font-size: 12px;
        font-weight: 500;
        box-shadow: 0 12px 30px rgba(0, 0, 0, 0.25);
      }
      .picker-hud button {
        background: rgba(255, 255, 255, 0.12);
        color: #fafafa;
        border: none;
        border-radius: 999px;
        padding: 2px 8px;
        font-size: 11px;
        cursor: pointer;
      }
      .toast {
        position: fixed;
        bottom: 24px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147483645;
        background: rgba(24, 24, 27, 0.94);
        backdrop-filter: blur(10px);
        color: #fafafa;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 999px;
        padding: 7px 15px;
        font-size: 12px;
        font-weight: 500;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.24);
        display: none;
      }
    </style>
    <button id="selPopover" class="popover" type="button">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>
      </svg>
      <span>发送至侧栏考证</span>
    </button>
    <div id="pickerFrame" class="picker-frame"><span id="pickerTag" class="picker-tag">点击拾取段落</span></div>
    <div id="pickerHud" class="picker-hud">
      <span>点选页面任意段落或代码块加入对话 (ESC 退出)</span>
      <button id="btnCancelPicker" type="button">取消</button>
    </div>
    <div id="toast" class="toast"></div>
  `;

  const selPopover = shadow.getElementById('selPopover') as HTMLButtonElement;
  const pickerFrame = shadow.getElementById('pickerFrame') as HTMLDivElement;
  const pickerTag = shadow.getElementById('pickerTag') as HTMLSpanElement;
  const pickerHud = shadow.getElementById('pickerHud') as HTMLDivElement;
  const btnCancelPicker = shadow.getElementById('btnCancelPicker') as HTMLButtonElement;
  const toastEl = shadow.getElementById('toast') as HTMLDivElement;

  function showToast(msg: string): void {
    toastEl.textContent = msg;
    toastEl.style.display = 'block';
    setTimeout(() => {
      toastEl.style.display = 'none';
    }, 2500);
  }

  function setPickerMode(enabled: boolean): void {
    pickerActive = enabled;
    pickerHud.style.display = enabled ? 'inline-flex' : 'none';
    if (!enabled) {
      pickerFrame.style.display = 'none';
      hoveredBlock = null;
      document.body.style.cursor = '';
    } else {
      selPopover.style.display = 'none';
      document.body.style.cursor = 'crosshair';
    }
  }

  btnCancelPicker.addEventListener('click', () => setPickerMode(false), { signal });

  document.addEventListener(
    'keydown',
    (e) => {
      if (!isContextValid()) return;
      if (pickerActive && e.key === 'Escape') {
        setPickerMode(false);
      }
    },
    { signal }
  );

  document.addEventListener(
    'mousemove',
    (e) => {
      if (!pickerActive) return;
      if (!isContextValid()) return;
      if (e.composedPath().includes(host)) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const candidate = target.closest(
        'li, p, pre, table, blockquote, .qa-layer, .pillar-best, .pillar-bagu, details, h2, h3'
      ) as HTMLElement | null;
      if (!candidate || candidate.closest('#pin-agent-dock, .pa-sticky-note, .sticky-note')) {
        pickerFrame.style.display = 'none';
        hoveredBlock = null;
        return;
      }
      hoveredBlock = candidate;
      const r = candidate.getBoundingClientRect();
      pickerFrame.style.top = `${r.top - 3}px`;
      pickerFrame.style.left = `${r.left - 4}px`;
      pickerFrame.style.width = `${r.width + 8}px`;
      pickerFrame.style.height = `${r.height + 6}px`;
      pickerTag.textContent = `<${candidate.tagName.toLowerCase()}> 点击拾取`;
      pickerFrame.style.display = 'block';
    },
    { capture: true, signal }
  );

  document.addEventListener(
    'click',
    (e) => {
      if (!pickerActive) return;
      if (!isContextValid()) return;
      if (e.composedPath().includes(host)) return;
      e.preventDefault();
      e.stopPropagation();

      if (hoveredBlock) {
        const rawText = (hoveredBlock.textContent || '').replace(/\s+/g, ' ').trim();
        if (rawText) {
          const range = document.createRange();
          range.selectNodeContents(hoveredBlock);
          pendingRange = range;
          const exact = rawText.slice(0, 600);
          pendingContextPayload = {
            fileUrl: location.href,
            pageTitle: document.title,
            sectionHeading: findNearestHeading(hoveredBlock),
            surroundingText: rawText.slice(0, 900),
            anchor: {
              exact,
              prefix: '',
              suffix: '',
              blockHint: hoveredBlock.tagName.toLowerCase()
            } satisfies TextQuoteAnchor
          };
          void safeRuntimeSend({
            type: 'ext:syncSelectionPassive',
            context: pendingContextPayload
          });
          showToast('已拾取段落至右侧边栏');
        }
      }
      setPickerMode(false);
    },
    { capture: true, signal }
  );

  document.addEventListener(
    'mouseup',
    (e) => {
      if (pickerActive || e.composedPath().includes(host)) return;
      if (!isContextValid()) return;
      setTimeout(() => {
        if (!isContextValid()) return;
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
          selPopover.style.display = 'none';
          return;
        }
        const text = sel.toString().replace(/\s+/g, ' ').trim();
        if (text.length < 2 || text.length > 1800) {
          selPopover.style.display = 'none';
          return;
        }

        const range = sel.getRangeAt(0);
        const containerEl =
          (range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
            ? (range.commonAncestorContainer as Element)
            : range.commonAncestorContainer.parentElement) || document.body;

        if (containerEl.closest('#pin-agent-dock, .sticky-note-head, .pa-sticky-actions')) {
          selPopover.style.display = 'none';
          return;
        }

        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return;

        const anchor = buildTextQuoteAnchor(range, text);
        const block =
          containerEl.closest(
            'li, p, .qa-layer, .pillar-best, blockquote, td, section, article'
          ) || containerEl;
        const heading = findNearestHeading(block);

        pendingRange = range.cloneRange();
        pendingContextPayload = {
          fileUrl: location.href,
          pageTitle: document.title,
          sectionHeading: heading,
          surroundingText: (block.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 600),
          anchor,
          followup: undefined
        };

        void safeRuntimeSend({
          type: 'ext:syncSelectionPassive',
          context: pendingContextPayload
        });

        const top = Math.max(8, rect.top - 36);
        const left = Math.min(
          window.innerWidth - 140,
          Math.max(8, rect.left + rect.width / 2 - 58)
        );
        selPopover.style.top = `${top}px`;
        selPopover.style.left = `${left}px`;
        selPopover.style.display = 'inline-flex';
      }, 15);
    },
    { signal }
  );

  document.addEventListener(
    'mousedown',
    (e) => {
      if (!isContextValid()) return;
      if (!e.composedPath().includes(host)) {
        selPopover.style.display = 'none';
      }
    },
    { signal }
  );

  selPopover.addEventListener(
    'click',
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      selPopover.style.display = 'none';
      if (!pendingContextPayload) return;

      void safeRuntimeSend({
        type: 'ext:openSidePanelWithContext',
        context: pendingContextPayload
      });
    },
    { signal }
  );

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
      // ignore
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

  document.addEventListener(
    'pin-agent:followup',
    (e: any) => {
      if (!isContextValid()) return;
      const detail = e.detail || {};
      const noteEl = detail.noteId ? document.getElementById(detail.noteId) : null;
      const noteTitle =
        noteEl?.querySelector('.sticky-note-title')?.textContent?.trim() || detail.noteId;

      void safeRuntimeSend({
        type: 'ext:openSidePanelWithContext',
        context: {
          fileUrl: location.href,
          pageTitle: document.title,
          followup: {
            noteId: detail.noteId,
            agentId: detail.agentId,
            sessionId: detail.sessionId,
            repoAlias: detail.repoAlias,
            noteTitle
          }
        }
      });
    },
    { signal }
  );

  document.addEventListener(
    'pin-agent:delete',
    async (e: any) => {
      if (!isContextValid()) return;
      const noteId = e.detail?.noteId;
      if (!noteId) return;
      if (!confirm('确定要从本地 HTML 文件中移除这张便签吗？（自动保留 .pin-backup 备份）')) {
        return;
      }
      const res = await safeRuntimeSend({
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
            agentId: '',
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
        showToast('已从本地 HTML 移除该便签');
      } else if (res) {
        showToast(`移除失败: ${res?.error || 'unknown'}`);
      }
    },
    { signal }
  );

  document.addEventListener(
    'pin-agent:open-source',
    async (e: any) => {
      if (!isContextValid()) return;
      const { source, repoAlias } = e.detail || {};
      if (!source) return;
      const res = await safeRuntimeSend({
        type: 'bridge:openIde',
        payload: { source, repoAlias }
      });
      if (res?.ok) {
        showToast(`已在 ${res.ide} 打开 ${source}`);
      } else if (res) {
        showToast(`打开源码提示: ${res?.error || '请先在设置页关联仓库'}`);
      }
    },
    { signal }
  );

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (signal.aborted || !isContextValid()) return false;

    if (msg?.type === 'pin-agent:ping') {
      sendResponse({ ok: true });
      return false;
    }

    if (msg?.type === 'pin-agent:capture-selection') {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
        const text = sel.toString().replace(/\s+/g, ' ').trim();
        if (text) {
          const range = sel.getRangeAt(0);
          pendingRange = range.cloneRange();
          const containerEl =
            (range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
              ? (range.commonAncestorContainer as Element)
              : range.commonAncestorContainer.parentElement) || document.body;
          const block =
            containerEl.closest(
              'li, p, .qa-layer, .pillar-best, blockquote, td, section, article'
            ) || containerEl;
          pendingContextPayload = {
            fileUrl: location.href,
            pageTitle: document.title,
            sectionHeading: findNearestHeading(block),
            surroundingText: (block.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 600),
            anchor: buildTextQuoteAnchor(range, text)
          };
          sendResponse({ ok: true, context: pendingContextPayload });
          return false;
        }
      }
      sendResponse({ ok: false });
      return false;
    }

    if (msg?.type === 'pin-agent:start-picker') {
      setPickerMode(!pickerActive);
      sendResponse({ ok: true, active: pickerActive });
      return false;
    }

    if (msg?.type === 'pin-agent:get-page-info') {
      const metaRepo = document
        .querySelector('meta[name="pin-agent:repo"]')
        ?.getAttribute('content');
      sendResponse({
        ok: true,
        fileUrl: location.href,
        pageTitle: document.title,
        metaRepo: metaRepo || ''
      });
      return false;
    }

    if (msg?.type === 'pin-agent:hot-mount-note') {
      const note = msg.note as StickyNotePayload;
      const mode = (msg.mode as 'insert' | 'update') || 'insert';
      hotMountNoteInLiveDom(note, mode);
      showToast(mode === 'update' ? '便签已更新并同步落盘' : '便签已钉入当前段落');
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  function hotMountNoteInLiveDom(note: StickyNotePayload, mode: 'insert' | 'update'): void {
    const cardHtml = renderStickyNoteCardHtml(note, note.theme || 'amber');
    const tempWrap = document.createElement('div');
    tempWrap.innerHTML = cardHtml;
    const newCardEl = tempWrap.firstElementChild as HTMLElement;
    newCardEl.hidden = false;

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
      newCardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    if (typeof (window as any).__PIN_AGENT_REFRESH__ === 'function') {
      (window as any).__PIN_AGENT_REFRESH__();
    }
  }
})();
