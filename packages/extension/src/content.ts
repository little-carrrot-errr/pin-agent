import {
  PIN_AGENT_STYLE_ID,
  SELF_CONTAINED_CSS,
  renderStickyNoteCardHtml
} from '@pin-agent/html-runtime';
import type { StickyNotePayload, TextQuoteAnchor } from '@pin-agent/shared';

interface PickCandidate {
  /** Element used to draw the visual highlight frame */
  element: Element;
  /** Readable text extracted from the picked node (works for flat SVG <rect>+<text> boxes too!) */
  extractedText: string;
  /** Surrounding container context (e.g. full diagram text when a single SVG box is picked) */
  surroundingText: string;
  /** Anchor exact phrase that exists verbatim in the HTML/SVG source for surgical disk patching */
  anchorExact: string;
  /** Tag badge shown on the purple highlight frame */
  tagLabel: string;
  /** Enclosing HTML host block (never inside <svg>) for live DOM sticky-note mounting */
  htmlMountTarget: Element;
}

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

  if (typeof (window as any).__PIN_AGENT_TEARDOWN__ === 'function') {
    try {
      (window as any).__PIN_AGENT_TEARDOWN__();
    } catch {
      // ignore
    }
  }

  const lifecycleAbort = new AbortController();
  const { signal } = lifecycleAbort;

  // Restore scroll position seamlessly after a live CLI HTML edit auto-refresh!
  try {
    const savedScroll = sessionStorage.getItem('__pin_agent_restore_scroll__');
    if (savedScroll) {
      sessionStorage.removeItem('__pin_agent_restore_scroll__');
      const parsed = JSON.parse(savedScroll) as { x: number; y: number; ts: number };
      if (Date.now() - parsed.ts < 15_000) {
        const applyScroll = () => window.scrollTo({ left: parsed.x, top: parsed.y, behavior: 'instant' as ScrollBehavior });
        applyScroll();
        requestAnimationFrame(applyScroll);
        window.addEventListener('load', applyScroll, { once: true });
      }
    }
  } catch {
    // ignore
  }

  document.getElementById('pin-agent-ext-host')?.remove();
  document.documentElement.dataset.pinAgentExt = 'active';

  let runtimeStyleEl = document.getElementById(PIN_AGENT_STYLE_ID) as HTMLStyleElement | null;
  if (!runtimeStyleEl) {
    runtimeStyleEl = document.createElement('style');
    runtimeStyleEl.id = PIN_AGENT_STYLE_ID;
    (document.head || document.documentElement).appendChild(runtimeStyleEl);
  }
  runtimeStyleEl.textContent = SELF_CONTAINED_CSS;

  let pendingRange: Range | null = null;
  let pendingHtmlMountTarget: Element | null = null;
  let pendingContextPayload: any = null;

  let pickerActive = false;
  let candidateStack: PickCandidate[] = [];
  let candidateIndex = 0;
  let lastPointerTarget: Element | null = null;

  let cropActive = false;
  let cropDragging = false;
  let cropStartX = 0;
  let cropStartY = 0;
  let cropCurX = 0;
  let cropCurY = 0;

  const host = document.createElement('div');
  host.id = 'pin-agent-ext-host';
  host.style.all = 'initial';
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });

  function teardownSelf(): void {
    if (signal.aborted) return;
    lifecycleAbort.abort();
    document.body.style.cursor = '';
    delete document.documentElement.dataset.pinAgentExt;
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
        border: 2px solid #6366f1;
        background: rgba(99, 102, 241, 0.08);
        border-radius: 6px;
        transition: all 0.05s ease-out;
      }
      .picker-tag {
        position: absolute;
        top: -22px;
        left: -2px;
        background: #6366f1;
        color: #ffffff;
        font-size: 10.5px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 4px 4px 4px 0;
        white-space: nowrap;
        max-width: 340px;
        overflow: hidden;
        text-overflow: ellipsis;
        box-shadow: 0 2px 6px rgba(99, 102, 241, 0.35);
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
      .picker-hud kbd {
        background: rgba(255, 255, 255, 0.14);
        border-radius: 4px;
        padding: 1px 5px;
        font-size: 10.5px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      .picker-hud button {
        background: rgba(255, 255, 255, 0.14);
        color: #fafafa;
        border: none;
        border-radius: 999px;
        padding: 2px 9px;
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
      .crop-mask {
        position: fixed;
        inset: 0;
        z-index: 2147483642;
        display: none;
        cursor: crosshair;
        background: rgba(9, 9, 11, 0.28);
        user-select: none;
      }
      .crop-mask.dragging {
        background: transparent;
      }
      .crop-box {
        position: fixed;
        display: none;
        border: 1.5px solid #f59e0b;
        border-radius: 4px;
        box-shadow: 0 0 0 9999px rgba(9, 9, 11, 0.42);
        pointer-events: none;
      }
      .crop-size {
        position: absolute;
        bottom: -23px;
        right: -1px;
        background: rgba(24, 24, 27, 0.92);
        color: #fde68a;
        font-size: 10.5px;
        font-weight: 600;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        padding: 1px 6px;
        border-radius: 4px;
        white-space: nowrap;
      }
      .locate-spotlight {
        position: fixed;
        z-index: 2147483639;
        pointer-events: none;
        display: none;
        border: 2px solid #f59e0b;
        background: rgba(250, 204, 21, 0.22);
        border-radius: 7px;
        box-shadow: 0 0 0 5px rgba(245, 158, 11, 0.18), 0 10px 28px rgba(217, 119, 6, 0.26);
        animation: paSpotlightPulse 2.2s ease-out forwards;
      }
      .locate-badge {
        position: absolute;
        top: -22px;
        left: -2px;
        background: #d97706;
        color: #ffffff;
        font-size: 10.5px;
        font-weight: 650;
        padding: 1px 7px;
        border-radius: 4px 4px 4px 0;
        white-space: nowrap;
        box-shadow: 0 2px 6px rgba(180, 83, 9, 0.32);
      }
      @keyframes paSpotlightPulse {
        0% { opacity: 0; transform: scale(0.985); }
        14% { opacity: 1; transform: scale(1.01); }
        55% { opacity: 1; transform: scale(1); }
        100% { opacity: 0; transform: scale(1); }
      }
    </style>
    <button id="selPopover" class="popover" type="button">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>
      </svg>
      <span>发送至侧栏考证</span>
    </button>
    <div id="pickerFrame" class="picker-frame"><span id="pickerTag" class="picker-tag">点击拾取</span></div>
    <div id="pickerHud" class="picker-hud">
      <span>单击拾取任意节点/图表 · 按 <kbd>↑</kbd> <kbd>↓</kbd> 扩大/缩小层级 · <kbd>ESC</kbd> 退出</span>
      <button id="btnCancelPicker" type="button">取消</button>
    </div>
    <div id="cropMask" class="crop-mask">
      <div id="cropBox" class="crop-box"><span id="cropSize" class="crop-size">0 × 0</span></div>
    </div>
    <div id="cropHud" class="picker-hud">
      <span>✂️ 按住鼠标拖拽框选网页区域截图 · <kbd>ESC</kbd> 退出</span>
      <button id="btnCancelCrop" type="button">取消</button>
    </div>
    <div id="locateSpotlight" class="locate-spotlight"><span class="locate-badge">📍 原文定位</span></div>
    <div id="toast" class="toast"></div>
  `;

  const selPopover = shadow.getElementById('selPopover') as HTMLButtonElement;
  const pickerFrame = shadow.getElementById('pickerFrame') as HTMLDivElement;
  const pickerTag = shadow.getElementById('pickerTag') as HTMLSpanElement;
  const pickerHud = shadow.getElementById('pickerHud') as HTMLDivElement;
  const btnCancelPicker = shadow.getElementById('btnCancelPicker') as HTMLButtonElement;
  const cropMask = shadow.getElementById('cropMask') as HTMLDivElement;
  const cropBox = shadow.getElementById('cropBox') as HTMLDivElement;
  const cropSize = shadow.getElementById('cropSize') as HTMLSpanElement;
  const cropHud = shadow.getElementById('cropHud') as HTMLDivElement;
  const btnCancelCrop = shadow.getElementById('btnCancelCrop') as HTMLButtonElement;
  const locateSpotlight = shadow.getElementById('locateSpotlight') as HTMLDivElement;
  const toastEl = shadow.getElementById('toast') as HTMLDivElement;

  function showToast(msg: string): void {
    toastEl.textContent = msg;
    toastEl.style.display = 'block';
    setTimeout(() => {
      toastEl.style.display = 'none';
    }, 2500);
  }

  /**
   * Extracts clean space-separated readable text from any HTML or SVG container
   * (so adjacent `<text>FIN (1b)</text><text>0=分片</text>` nodes don't glue together without spaces!).
   */
  function extractCleanNodeText(root: Element): string {
    if (root instanceof SVGElement || root.querySelector('svg')) {
      const pieces: string[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n: Node | null;
      while ((n = walker.nextNode())) {
        const parentTag = n.parentElement?.tagName.toLowerCase();
        if (parentTag === 'style' || parentTag === 'script' || parentTag === 'defs') continue;
        const val = (n.nodeValue || '').replace(/\s+/g, ' ').trim();
        if (val) pieces.push(val);
      }
      return pieces.join(' ');
    }
    return (root.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /**
   * Builds an ordered hierarchy of pickable candidates from innermost node under `(clientX, clientY)`
   * up to enclosing semantic cards/diagrams — supporting flat SVG `<rect>`+`<text>` boxes, `<g>` groups,
   * `<svg>` diagrams, `.diagram-box`, `<figure>`, `<tr>`, `<table>`, `<li>`, `<p>`, `<pre>`, and generic cards!
   */
  function buildPickCandidateStack(
    rawTarget: Element,
    clientX: number,
    clientY: number
  ): PickCandidate[] {
    if (rawTarget.closest('#pin-agent-dock, .pa-sticky-note, .sticky-note, .sidebar')) {
      return [];
    }

    const stack: PickCandidate[] = [];
    const pushedElements = new Set<Element>();

    const pushCandidate = (c: PickCandidate) => {
      if (pushedElements.has(c.element)) return;
      pushedElements.add(c.element);
      stack.push(c);
    };

    // 1. Check if pointer is inside an inline `<svg>` diagram!
    const svgRoot = rawTarget.closest('svg');
    if (svgRoot) {
      const svgBox = svgRoot.getBoundingClientRect();
      const diagramHost =
        svgRoot.closest('.diagram-box, figure, .card, li, section, article, div') ||
        svgRoot.parentElement ||
        document.body;
      const fullDiagramText = extractCleanNodeText(diagramHost).slice(0, 1200);
      const allSvgTexts = Array.from(svgRoot.querySelectorAll('text'));

      // 1a. Check for smallest visual `<rect>` inside `<svg>` containing `(clientX, clientY)` (handles flat SVG diagrams like 图 2!)
      const rects = Array.from(svgRoot.querySelectorAll('rect'));
      let bestRect: SVGRectElement | null = null;
      let bestArea = Infinity;

      for (const rEl of rects) {
        const rb = rEl.getBoundingClientRect();
        if (rb.width < 36 || rb.height < 16) continue;
        // Skip full-canvas background rectangles (>85% of total SVG area)
        if (rb.width * rb.height > svgBox.width * svgBox.height * 0.82) continue;
        if (
          clientX >= rb.left - 2 &&
          clientX <= rb.right + 2 &&
          clientY >= rb.top - 2 &&
          clientY <= rb.bottom + 2
        ) {
          const area = rb.width * rb.height;
          if (area < bestArea) {
            bestArea = area;
            bestRect = rEl;
          }
        }
      }

      if (bestRect) {
        const rb = bestRect.getBoundingClientRect();
        const insideTexts = allSvgTexts
          .filter((tEl) => {
            const tb = tEl.getBoundingClientRect();
            const cx = tb.left + tb.width / 2;
            const cy = tb.top + tb.height / 2;
            return cx >= rb.left - 4 && cx <= rb.right + 4 && cy >= rb.top - 4 && cy <= rb.bottom + 4;
          })
          .map((tEl) => (tEl.textContent || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean);

        if (insideTexts.length > 0) {
          const joined = insideTexts.join(' — ');
          pushCandidate({
            element: bestRect,
            extractedText: joined,
            surroundingText: fullDiagramText,
            anchorExact: insideTexts[0],
            tagLabel: `SVG 节点 · ${insideTexts[0].slice(0, 22)}`,
            htmlMountTarget: diagramHost
          });
        }
      }

      // 1b. If hovering directly over an SVG `<text>` outside a small box (e.g. section heading inside SVG)
      const directTextEl = rawTarget.closest('text');
      if (directTextEl && !bestRect) {
        const txt = (directTextEl.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt) {
          pushCandidate({
            element: directTextEl,
            extractedText: txt,
            surroundingText: fullDiagramText,
            anchorExact: txt,
            tagLabel: `SVG 文本 · ${txt.slice(0, 22)}`,
            htmlMountTarget: diagramHost
          });
        }
      }

      // 1c. Meaningful `<g>` group inside `<svg>` (for grouped SVG diagrams like Mermaid / Excalidraw / PlantUML)
      let gCursor = rawTarget.closest('g');
      while (gCursor && svgRoot.contains(gCursor)) {
        const gb = gCursor.getBoundingClientRect();
        if (
          gb.width >= 48 &&
          gb.height >= 18 &&
          gb.width * gb.height < svgBox.width * svgBox.height * 0.85
        ) {
          const gTexts = Array.from(gCursor.querySelectorAll('text'))
            .map((t) => (t.textContent || '').replace(/\s+/g, ' ').trim())
            .filter(Boolean);
          if (gTexts.length > 0) {
            pushCandidate({
              element: gCursor,
              extractedText: gTexts.join(' · '),
              surroundingText: fullDiagramText,
              anchorExact: gTexts[0],
              tagLabel: `SVG 分组 · ${gTexts[0].slice(0, 22)}`,
              htmlMountTarget: diagramHost
            });
            break;
          }
        }
        gCursor = gCursor.parentElement?.closest('g') || null;
      }

      // 1d. Whole `<svg>` / `.diagram-box` / `<figure>` diagram card!
      const wholeTarget = svgRoot.closest('.diagram-box, figure') || svgRoot;
      const badgeEl = wholeTarget.querySelector('.diagram-badge, figcaption');
      const anchorPhrase =
        (badgeEl?.textContent || '').replace(/\s+/g, ' ').trim() ||
        (allSvgTexts[0]?.textContent || '').replace(/\s+/g, ' ').trim() ||
        fullDiagramText.slice(0, 80);

      pushCandidate({
        element: wholeTarget,
        extractedText: fullDiagramText,
        surroundingText: fullDiagramText,
        anchorExact: anchorPhrase,
        tagLabel: `整张图表 · ${anchorPhrase.slice(0, 24)}`,
        htmlMountTarget: wholeTarget === svgRoot ? diagramHost : wholeTarget
      });
    }

    // 2. Walk up normal HTML semantic & visual blocks from `rawTarget`
    const skipTags = new Set([
      'html',
      'body',
      'main',
      'nav',
      'aside',
      'header',
      'script',
      'style',
      'span',
      'code',
      'strong',
      'em',
      'b',
      'i',
      'a',
      'mark',
      'br',
      'wbr'
    ]);
    const semanticUnitTags = new Set([
      'p',
      'li',
      'pre',
      'blockquote',
      'tr',
      'table',
      'figure',
      'details',
      'summary',
      'h1',
      'h2',
      'h3',
      'h4'
    ]);

    let el: Element | null = svgRoot
      ? (svgRoot.closest('.diagram-box, figure') || svgRoot).parentElement
      : rawTarget;

    while (el && el !== document.body && el !== document.documentElement) {
      if (!(el instanceof SVGElement)) {
        const tag = el.tagName.toLowerCase();
        const cls = typeof el.className === 'string' ? el.className : '';
        if (/\b(layout|main|sidebar)\b/.test(cls)) break;

        if (!skipTags.has(tag) || /\b(diagram-badge|pillar-title|card-title|sec-head)\b/.test(cls)) {
          const r = el.getBoundingClientRect();
          const isSemantic =
            semanticUnitTags.has(tag) ||
            /\b(diagram-box|qa-layer|qa-item|pillar-best|pillar-actual|pillar-compare|pillar-bagu|card|table-wrap)\b/.test(
              cls
            );

          // Also accept generic `div` / `section` / `article` on arbitrary third-party HTML pages if reasonably sized!
          const isReasonableGenericBox =
            (tag === 'div' || tag === 'section' || tag === 'article' || tag === 'td') &&
            r.width >= 100 &&
            r.height >= 24 &&
            r.height <= window.innerHeight * 0.9;

          if ((isSemantic || isReasonableGenericBox) && r.width >= 60 && r.height >= 18) {
            const text = extractCleanNodeText(el);
            if (text.length >= 2) {
              const firstTextLine =
                (
                  el.querySelector('.diagram-badge, .pillar-title, summary, h1, h2, h3, h4')?.textContent ||
                  text
                )
                  .replace(/\s+/g, ' ')
                  .trim()
                  .slice(0, 120);
              const shortTag = cls
                ? `<${tag}.${cls.trim().split(/\s+/)[0]}>`
                : `<${tag}>`;
              pushCandidate({
                element: el,
                extractedText: text.slice(0, 1200),
                surroundingText: text.slice(0, 1400),
                anchorExact: text.slice(0, 260),
                tagLabel: `${shortTag} ${firstTextLine.slice(0, 20)}`,
                htmlMountTarget: el
              });
            }
          }
        }
      }
      el = el.parentElement;
    }

    return stack;
  }

  function renderCurrentPickFrame(): void {
    const active = candidateStack[candidateIndex];
    if (!active) {
      pickerFrame.style.display = 'none';
      return;
    }
    const r = active.element.getBoundingClientRect();
    pickerFrame.style.top = `${r.top - 3}px`;
    pickerFrame.style.left = `${r.left - 4}px`;
    pickerFrame.style.width = `${r.width + 8}px`;
    pickerFrame.style.height = `${r.height + 6}px`;
    const levelHint =
      candidateStack.length > 1
        ? ` (${candidateIndex + 1}/${candidateStack.length} ↑扩大)`
        : '';
    pickerTag.textContent = `${active.tagLabel}${levelHint}`;
    pickerFrame.style.display = 'block';
  }

  function setPickerMode(enabled: boolean): void {
    if (enabled && cropActive) setCropMode(false);
    pickerActive = enabled;
    pickerHud.style.display = enabled ? 'inline-flex' : 'none';
    if (!enabled) {
      pickerFrame.style.display = 'none';
      candidateStack = [];
      candidateIndex = 0;
      lastPointerTarget = null;
      document.body.style.cursor = '';
    } else {
      selPopover.style.display = 'none';
      document.body.style.cursor = 'crosshair';
    }
  }

  function setCropMode(enabled: boolean): void {
    if (enabled && pickerActive) setPickerMode(false);
    cropActive = enabled;
    cropDragging = false;
    cropMask.classList.remove('dragging');
    cropMask.style.display = enabled ? 'block' : 'none';
    cropHud.style.display = enabled ? 'inline-flex' : 'none';
    cropBox.style.display = 'none';
    if (enabled) {
      selPopover.style.display = 'none';
    }
  }

  function updateCropBoxVisual(): void {
    const left = Math.min(cropStartX, cropCurX);
    const top = Math.min(cropStartY, cropCurY);
    const w = Math.abs(cropCurX - cropStartX);
    const h = Math.abs(cropCurY - cropStartY);
    cropBox.style.left = `${left}px`;
    cropBox.style.top = `${top}px`;
    cropBox.style.width = `${w}px`;
    cropBox.style.height = `${h}px`;
    cropSize.textContent = `${Math.round(w)} × ${Math.round(h)}`;
    cropBox.style.display = w >= 2 && h >= 2 ? 'block' : 'none';
  }

  btnCancelPicker.addEventListener('click', () => setPickerMode(false), { signal });
  btnCancelCrop.addEventListener('click', () => setCropMode(false), { signal });

  cropMask.addEventListener(
    'mousedown',
    (e) => {
      if (!cropActive || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      cropDragging = true;
      cropMask.classList.add('dragging');
      cropStartX = e.clientX;
      cropStartY = e.clientY;
      cropCurX = e.clientX;
      cropCurY = e.clientY;
      updateCropBoxVisual();
    },
    { signal }
  );

  window.addEventListener(
    'mousemove',
    (e) => {
      if (!cropActive || !cropDragging) return;
      cropCurX = Math.max(0, Math.min(window.innerWidth, e.clientX));
      cropCurY = Math.max(0, Math.min(window.innerHeight, e.clientY));
      updateCropBoxVisual();
    },
    { capture: true, signal }
  );

  window.addEventListener(
    'mouseup',
    async (e) => {
      if (!cropActive || !cropDragging) return;
      e.preventDefault();
      e.stopPropagation();
      cropCurX = Math.max(0, Math.min(window.innerWidth, e.clientX));
      cropCurY = Math.max(0, Math.min(window.innerHeight, e.clientY));

      const left = Math.min(cropStartX, cropCurX);
      const top = Math.min(cropStartY, cropCurY);
      const width = Math.abs(cropCurX - cropStartX);
      const height = Math.abs(cropCurY - cropStartY);

      setCropMode(false);

      if (width < 12 || height < 12) {
        showToast('框选区域过小，已取消截图');
        return;
      }

      // Infer underlying section & mount target at the center of the screenshotted region
      const centerX = left + width / 2;
      const centerY = top + height / 2;
      const hitEl = document.elementFromPoint(centerX, centerY);
      let inferredHeading = '';
      let inferredAnchor: TextQuoteAnchor | undefined;
      if (hitEl && !host.contains(hitEl)) {
        const candidates = buildPickCandidateStack(hitEl, centerX, centerY);
        const topCand = candidates[0];
        if (topCand) {
          inferredHeading = findNearestHeading(topCand.htmlMountTarget);
          inferredAnchor = {
            exact: topCand.anchorExact,
            prefix: '',
            suffix: '',
            blockHint: topCand.element.tagName.toLowerCase()
          };
          if (!pendingRange && !pendingHtmlMountTarget) {
            pendingHtmlMountTarget = topCand.htmlMountTarget;
          }
        }
      }

      // Wait two animation frames so the crop overlay is 100% unpainted before captureVisibleTab!
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 20)))
      );

      const res = await safeRuntimeSend({
        type: 'ext:captureCroppedTab',
        rect: {
          x: left,
          y: top,
          width,
          height,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          dpr: window.devicePixelRatio || 1
        },
        pageContext: {
          fileUrl: location.href,
          pageTitle: document.title,
          sectionHeading: inferredHeading,
          inferredAnchor
        }
      });

      if (res?.ok) {
        showToast('✂️ 截图已添加至右侧对话框');
      } else {
        showToast(`截图失败: ${res?.error || '请确认已授予页面访问权限'}`);
      }
    },
    { capture: true, signal }
  );

  document.addEventListener(
    'keydown',
    (e) => {
      if (!isContextValid()) return;
      if (cropActive && e.key === 'Escape') {
        e.preventDefault();
        setCropMode(false);
        return;
      }
      if (!pickerActive) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        setPickerMode(false);
        return;
      }
      if (e.key === 'ArrowUp' && candidateStack.length > 1) {
        e.preventDefault();
        candidateIndex = Math.min(candidateStack.length - 1, candidateIndex + 1);
        renderCurrentPickFrame();
      } else if (e.key === 'ArrowDown' && candidateStack.length > 1) {
        e.preventDefault();
        candidateIndex = Math.max(0, candidateIndex - 1);
        renderCurrentPickFrame();
      }
    },
    { capture: true, signal }
  );

  document.addEventListener(
    'mousemove',
    (e) => {
      if (!pickerActive) return;
      if (!isContextValid()) return;
      if (e.composedPath().includes(host)) return;
      const target = e.target as Element | null;
      if (!target) return;

      lastPointerTarget = target;
      candidateStack = buildPickCandidateStack(target, e.clientX, e.clientY);
      candidateIndex = 0;
      renderCurrentPickFrame();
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

      if (candidateStack.length === 0 && lastPointerTarget) {
        candidateStack = buildPickCandidateStack(lastPointerTarget, e.clientX, e.clientY);
      }
      const chosen = candidateStack[candidateIndex];
      if (chosen) {
        pendingHtmlMountTarget = chosen.htmlMountTarget;
        if (!(chosen.element instanceof SVGElement) && !chosen.element.querySelector('svg')) {
          const range = document.createRange();
          range.selectNodeContents(chosen.element);
          pendingRange = range;
        } else {
          pendingRange = null; // Use `pendingHtmlMountTarget` for safe non-SVG live DOM mounting
        }

        pendingContextPayload = {
          fileUrl: location.href,
          pageTitle: document.title,
          sectionHeading: findNearestHeading(chosen.htmlMountTarget),
          surroundingText: chosen.surroundingText,
          anchor: {
            exact: chosen.anchorExact,
            prefix: '',
            suffix: '',
            blockHint: chosen.element.tagName.toLowerCase()
          } satisfies TextQuoteAnchor
        };
        // Note: pass full `chosen.extractedText` in `surroundingText` while keeping `anchor.exact` crisp for disk location!
        if (chosen.extractedText && chosen.extractedText !== chosen.anchorExact) {
          pendingContextPayload.surroundingText = `【点选节点完整内容】：${chosen.extractedText}\n【所属图表/上下文】：${chosen.surroundingText}`;
        }

        void safeRuntimeSend({
          type: 'ext:syncSelectionPassive',
          context: pendingContextPayload
        });
        showToast(`已拾取 ${chosen.tagLabel} 至右侧边栏`);
      }
      setPickerMode(false);
    },
    { capture: true, signal }
  );

  // --- Normal Text Selection Capture ---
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

        const svgHost = containerEl.closest('svg');
        const block =
          (svgHost
            ? svgHost.closest('.diagram-box, figure, .card, div')
            : containerEl.closest(
                'li, p, .qa-layer, .pillar-best, .diagram-box, blockquote, td, section, article'
              )) || containerEl;
        const heading = findNearestHeading(block);

        pendingRange = svgHost ? null : range.cloneRange();
        pendingHtmlMountTarget = block;

        const anchor = svgHost
          ? { exact: text, prefix: '', suffix: '', blockHint: 'svg' }
          : buildTextQuoteAnchor(range, text);

        pendingContextPayload = {
          fileUrl: location.href,
          pageTitle: document.title,
          sectionHeading: heading,
          surroundingText: extractCleanNodeText(block).slice(0, 900),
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

  // ==========================================================================
  // Direct MV3-Safe Sticky-Note & Floating Dock Delegation (No eval / No cross-world CustomEvent.detail loss!)
  // ==========================================================================

  function resolveNoteTargetForTrigger(btn: HTMLElement): HTMLElement | null {
    const noteId = btn.getAttribute('data-note');
    const canonical = noteId ? (document.getElementById(noteId) as HTMLElement | null) : null;
    if (!canonical || !noteId) return null;

    const hostBlock = btn.closest(
      'li, .qa-layer, p, .pillar-best, blockquote, td, .diagram-box, figure, section, article, div'
    );
    if (
      btn.nextElementSibling === canonical ||
      (hostBlock && (hostBlock.contains(canonical) || hostBlock.nextElementSibling === canonical))
    ) {
      return canonical;
    }

    const anyBtn = btn as any;
    if (!anyBtn._cloneNote || !(anyBtn._cloneNote as HTMLElement).isConnected) {
      const clone = canonical.cloneNode(true) as HTMLElement;
      clone.removeAttribute('id');
      clone.classList.add('sticky-note-clone');
      clone.setAttribute('data-source-note', noteId);
      clone.hidden = true;
      if (hostBlock && hostBlock.tagName === 'P') {
        hostBlock.insertAdjacentElement('afterend', clone);
      } else if (hostBlock) {
        hostBlock.appendChild(clone);
      } else {
        btn.insertAdjacentElement('afterend', clone);
      }
      anyBtn._cloneNote = clone;
    }
    return anyBtn._cloneNote as HTMLElement;
  }

  function collapseStickyNoteElement(noteEl: HTMLElement): void {
    noteEl.hidden = true;
    const noteId = noteEl.id || noteEl.getAttribute('data-source-note') || '';
    if (noteId) {
      document.querySelectorAll(`button[data-note="${CSS.escape(noteId)}"]`).forEach((b) => {
        const anyB = b as any;
        if (noteEl.classList.contains('sticky-note-clone')) {
          if (anyB._cloneNote === noteEl) {
            b.classList.remove('is-open');
            b.setAttribute('aria-expanded', 'false');
          }
        } else if (!anyB._cloneNote) {
          b.classList.remove('is-open');
          b.setAttribute('aria-expanded', 'false');
        }
      });
    }
  }

  function renderPinAgentDock(): void {
    const notes = Array.from(
      document.querySelectorAll('.sticky-note[id], .pa-sticky-note[id]')
    ) as HTMLElement[];
    let existing = document.getElementById('pin-agent-dock');
    if (notes.length === 0) {
      existing?.remove();
      return;
    }
    if (!existing) {
      existing = document.createElement('div');
      existing.id = 'pin-agent-dock';
      existing.className = 'pa-dock';
      existing.innerHTML =
        '<div class="pa-dock-panel" hidden>' +
        '<div class="pa-dock-header">' +
        '<span class="pa-dock-title">📌 本页便签目录</span>' +
        '<button type="button" class="pa-dock-action" data-open="false">全部展开</button>' +
        '</div>' +
        '<div class="pa-dock-list"></div>' +
        '</div>' +
        '<button type="button" class="pa-dock-toggle">🗂️ 便签 (<span class="pa-dock-count">0</span>)</button>';
      document.body.appendChild(existing);

      const toggleBtn = existing.querySelector('.pa-dock-toggle') as HTMLButtonElement;
      const panel = existing.querySelector('.pa-dock-panel') as HTMLDivElement;
      const allBtn = existing.querySelector('.pa-dock-action') as HTMLButtonElement;

      toggleBtn.addEventListener('click', () => {
        panel.hidden = !panel.hidden;
      });
      allBtn.addEventListener('click', () => {
        const openNow = allBtn.dataset.open !== 'true';
        allBtn.dataset.open = openNow ? 'true' : 'false';
        allBtn.textContent = openNow ? '全部收起' : '全部展开';
        document
          .querySelectorAll('.sticky-note[id], .pa-sticky-note[id]')
          .forEach((n) => ((n as HTMLElement).hidden = !openNow));
        document
          .querySelectorAll('.note-ref[data-note], .pa-note-ref[data-note]')
          .forEach((b) => {
            b.classList.toggle('is-open', openNow);
            b.setAttribute('aria-expanded', openNow ? 'true' : 'false');
          });
      });
    }

    const countEl = existing.querySelector('.pa-dock-count');
    if (countEl) countEl.textContent = String(notes.length);
    const list = existing.querySelector('.pa-dock-list');
    if (!list) return;
    list.innerHTML = '';

    notes.forEach((noteEl, idx) => {
      const id = noteEl.id;
      const refBtn = document.querySelector(`button[data-note="${CSS.escape(id)}"]`);
      const titleEl = noteEl.querySelector('.sticky-note-title');
      const label = refBtn
        ? (refBtn.textContent || '').replace('▾', '').trim()
        : titleEl
          ? (titleEl.textContent || '').trim()
          : `便签 #${idx + 1}`;
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'pa-dock-item';
      item.textContent = label;
      item.addEventListener('click', () => {
        revealCollapsedAncestors(noteEl);
        noteEl.hidden = false;
        if (refBtn) {
          refBtn.classList.add('is-open');
          refBtn.setAttribute('aria-expanded', 'true');
          refBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          noteEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        const mark = document.querySelector(`mark.pa-highlight[data-note="${CSS.escape(id)}"]`);
        if (mark) {
          mark.classList.remove('pa-flash');
          void (mark as HTMLElement).offsetWidth;
          mark.classList.add('pa-flash');
        }
      });
      list.appendChild(item);
    });
  }

  // Capture-phase delegation for PinAgent sticky notes (works 100% on hot-mounted, reloaded, cloned, and Skill-inserted notes!)
  document.addEventListener(
    'click',
    async (e) => {
      if (!isContextValid()) return;
      if (pickerActive || cropActive || e.composedPath().includes(host)) return;
      const rawTarget = e.target;
      const el =
        rawTarget instanceof Element
          ? rawTarget
          : (rawTarget as Node | null)?.parentElement || null;
      if (!el) return;

      // 1. Delete sticky note button (`.pa-btn-delete`)
      const deleteBtn = el.closest('.pa-btn-delete') as HTMLElement | null;
      if (deleteBtn) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const noteEl = deleteBtn.closest('.pa-sticky-note, .sticky-note') as HTMLElement | null;
        const noteId = noteEl?.id || noteEl?.getAttribute('data-source-note') || '';
        if (!noteId) return;
        if (!window.confirm('确定要从本地 HTML 文件中移除这张便签吗？（自动保留 .pin-backup 备份）')) {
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
          document
            .querySelectorAll(`.sticky-note-clone[data-source-note="${CSS.escape(noteId)}"]`)
            .forEach((c) => c.remove());
          document
            .querySelectorAll(`button[data-note="${CSS.escape(noteId)}"]`)
            .forEach((b) => {
              const parentPins = b.parentElement;
              b.remove();
              if (parentPins?.classList.contains('pa-diagram-pins') && parentPins.children.length === 0) {
                parentPins.remove();
              }
            });
          document
            .querySelectorAll(`mark.pa-highlight[data-note="${CSS.escape(noteId)}"]`)
            .forEach((m) => {
              m.replaceWith(...Array.from(m.childNodes));
            });
          renderPinAgentDock();
          showToast('🗑️ 已从本地 HTML 移除该便签');
        } else if (res) {
          showToast(`移除失败: ${res?.error || 'unknown'}`);
        }
        return;
      }

      // 2. Follow-up button (`.pa-btn-followup`)
      const followupBtn = el.closest('.pa-btn-followup') as HTMLElement | null;
      if (followupBtn) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const noteEl = followupBtn.closest('.pa-sticky-note, .sticky-note') as HTMLElement | null;
        const noteId = noteEl?.id || noteEl?.getAttribute('data-source-note') || '';
        if (!noteId) return;
        const canonical = document.getElementById(noteId) || noteEl;
        const srcBadgeText = canonical?.querySelector('.sticky-note-src')?.textContent || '';
        const rawTitle = canonical?.querySelector('.sticky-note-title')?.textContent || noteId;
        const noteTitle = rawTitle.replace(srcBadgeText, '').replace(/^📌\s*/, '').trim() || noteId;

        void safeRuntimeSend({
          type: 'ext:openSidePanelWithContext',
          context: {
            fileUrl: location.href,
            pageTitle: document.title,
            followup: {
              noteId,
              agentId: canonical?.getAttribute('data-agent') || '',
              sessionId: canonical?.getAttribute('data-session-id') || '',
              repoAlias: canonical?.getAttribute('data-repo') || '',
              noteTitle
            }
          }
        });
        return;
      }

      // 3. Source file:line badge jump to IDE (`.sticky-note-src` inside `.pa-sticky-note`)
      const srcBadge = el.closest(
        '.pa-sticky-note .sticky-note-src, .sticky-note-clone .sticky-note-src'
      ) as HTMLElement | null;
      if (srcBadge) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const source = (srcBadge.textContent || '').trim();
        if (!source) return;
        const noteEl = srcBadge.closest('.pa-sticky-note, .sticky-note') as HTMLElement | null;
        const repoAlias = noteEl?.getAttribute('data-repo') || '';
        const res = await safeRuntimeSend({
          type: 'bridge:openIde',
          payload: { source, repoAlias }
        });
        if (res?.ok) {
          showToast(`已在 ${res.ide} 打开 ${source}`);
        } else if (res) {
          showToast(`打开源码提示: ${res?.error || '请先关联本地工作目录'}`);
        }
        return;
      }

      // 4. Close / Collapse button (`.sticky-note-close` inside `.pa-sticky-note` or `.sticky-note-clone`)
      const closeBtn = el.closest(
        '.pa-sticky-note .sticky-note-close, .sticky-note-clone .sticky-note-close'
      ) as HTMLElement | null;
      if (closeBtn) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const noteEl = closeBtn.closest('.pa-sticky-note, .sticky-note') as HTMLElement | null;
        if (noteEl) collapseStickyNoteElement(noteEl);
        return;
      }

      // 5. Inline `📌` trigger capsule (`.pa-note-ref[data-note]`)
      const refBtn = el.closest('.pa-note-ref[data-note]') as HTMLElement | null;
      if (refBtn) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const targetNote = resolveNoteTargetForTrigger(refBtn);
        if (!targetNote) return;
        const willOpen = targetNote.hidden;
        targetNote.hidden = !willOpen;
        refBtn.classList.toggle('is-open', willOpen);
        refBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        return;
      }
    },
    { capture: true, signal }
  );

  // Fallback bubble listener: if an AI skill inserted a bare `.sticky-note` without `.pa-sticky-note`
  // and the page's static script hadn't bound `.sticky-note-close` on it, collapse it cleanly!
  document.addEventListener(
    'click',
    (e) => {
      if (e.defaultPrevented || !isContextValid()) return;
      const el = e.target instanceof Element ? e.target : null;
      const bareClose = el?.closest('.sticky-note .sticky-note-close') as HTMLElement | null;
      if (bareClose) {
        const noteEl = bareClose.closest('.sticky-note') as HTMLElement | null;
        if (noteEl && !noteEl.hidden) {
          collapseStickyNoteElement(noteEl);
        }
      }
    },
    { signal }
  );

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', renderPinAgentDock, { once: true, signal });
  } else {
    renderPinAgentDock();
  }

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
          const containerEl =
            (range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
              ? (range.commonAncestorContainer as Element)
              : range.commonAncestorContainer.parentElement) || document.body;
          const svgHost = containerEl.closest('svg');
          const block =
            (svgHost
              ? svgHost.closest('.diagram-box, figure, .card, div')
              : containerEl.closest(
                  'li, p, .qa-layer, .pillar-best, .diagram-box, blockquote, td, section, article'
                )) || containerEl;

          pendingRange = svgHost ? null : range.cloneRange();
          pendingHtmlMountTarget = block;

          pendingContextPayload = {
            fileUrl: location.href,
            pageTitle: document.title,
            sectionHeading: findNearestHeading(block),
            surroundingText: extractCleanNodeText(block).slice(0, 900),
            anchor: svgHost
              ? { exact: text, prefix: '', suffix: '', blockHint: 'svg' }
              : buildTextQuoteAnchor(range, text)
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

    if (msg?.type === 'pin-agent:start-screenshot-crop') {
      setCropMode(!cropActive);
      sendResponse({ ok: true, active: cropActive });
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

    if (msg?.type === 'pin-agent:reload-preserve-scroll') {
      try {
        sessionStorage.setItem(
          '__pin_agent_restore_scroll__',
          JSON.stringify({ x: window.scrollX, y: window.scrollY, ts: Date.now() })
        );
      } catch {
        // ignore
      }
      sendResponse({ ok: true });
      setTimeout(() => location.reload(), 30);
      return false;
    }

    if (msg?.type === 'pin-agent:scroll-to-anchor') {
      const result = scrollToAndHighlightAnchor({
        anchor: msg.anchor as TextQuoteAnchor | undefined,
        noteId: typeof msg.noteId === 'string' ? msg.noteId : undefined,
        elementId: typeof msg.elementId === 'string' ? msg.elementId : undefined,
        expandNote: Boolean(msg.expandNote),
        sectionHeading: typeof msg.sectionHeading === 'string' ? msg.sectionHeading : undefined
      });
      sendResponse({ ok: true, ...result });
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
    } else {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pa-note-ref is-open';
      btn.setAttribute('data-note', note.id);
      btn.setAttribute('aria-expanded', 'true');
      btn.innerHTML = `📌 ${note.badgeTitle.replace(/^📌\s*/, '')} <span class="note-arrow">▾</span>`;

      if (pendingRange) {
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

        const hostBlock = btn.closest('li, .qa-layer, p, blockquote, td, .diagram-box, figure');
        if (hostBlock && hostBlock.tagName === 'P') {
          hostBlock.insertAdjacentElement('afterend', newCardEl);
        } else if (hostBlock) {
          hostBlock.appendChild(newCardEl);
        } else {
          btn.insertAdjacentElement('afterend', newCardEl);
        }
      } else if (pendingHtmlMountTarget) {
        // SVG / Diagram / Block-picked node: mount 📌 bar + sticky card cleanly at bottom of diagram box!
        const bar = document.createElement('div');
        bar.className = 'pa-diagram-pins';
        bar.style.marginTop = '8px';
        bar.appendChild(btn);
        if (pendingHtmlMountTarget.tagName === 'P') {
          pendingHtmlMountTarget.insertAdjacentElement('afterend', newCardEl);
          pendingHtmlMountTarget.appendChild(bar);
        } else {
          pendingHtmlMountTarget.appendChild(bar);
          pendingHtmlMountTarget.appendChild(newCardEl);
        }
      }

      newCardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    renderPinAgentDock();
  }

  let spotlightTimer: number | null = null;
  let spotlightRaf: number | null = null;

  function flashSpotlightOnTarget(getRect: () => DOMRect | null): void {
    if (spotlightTimer !== null) {
      clearTimeout(spotlightTimer);
      spotlightTimer = null;
    }
    if (spotlightRaf !== null) {
      cancelAnimationFrame(spotlightRaf);
      spotlightRaf = null;
    }

    locateSpotlight.style.display = 'none';
    void locateSpotlight.offsetWidth;

    const started = performance.now();
    const syncPos = () => {
      const r = getRect();
      if (r && (r.width > 0 || r.height > 0)) {
        locateSpotlight.style.top = `${r.top - 5}px`;
        locateSpotlight.style.left = `${r.left - 6}px`;
        locateSpotlight.style.width = `${Math.max(24, r.width + 12)}px`;
        locateSpotlight.style.height = `${Math.max(20, r.height + 10)}px`;
        if (locateSpotlight.style.display !== 'block') {
          locateSpotlight.style.display = 'block';
        }
      }
      if (performance.now() - started < 2250 && !signal.aborted) {
        spotlightRaf = requestAnimationFrame(syncPos);
      }
    };
    spotlightRaf = requestAnimationFrame(syncPos);

    spotlightTimer = window.setTimeout(() => {
      if (spotlightRaf !== null) {
        cancelAnimationFrame(spotlightRaf);
        spotlightRaf = null;
      }
      locateSpotlight.style.display = 'none';
      spotlightTimer = null;
    }, 2300);
  }

  function revealCollapsedAncestors(node: Node): void {
    let cur: Element | null =
      node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (cur.tagName.toLowerCase() === 'details' && !(cur as HTMLDetailsElement).open) {
        (cur as HTMLDetailsElement).open = true;
      }
      cur = cur.parentElement;
    }
  }

  function suffixOverlap(actual: string, expected: string): number {
    let score = 0;
    const len = Math.min(actual.length, expected.length);
    for (let i = 1; i <= len; i++) {
      if (actual[actual.length - i] === expected[expected.length - i]) score++;
      else break;
    }
    return score;
  }

  function prefixOverlap(actual: string, expected: string): number {
    let score = 0;
    const len = Math.min(actual.length, expected.length);
    for (let i = 0; i < len; i++) {
      if (actual[i] === expected[i]) score++;
      else break;
    }
    return score;
  }

  function scrollToAndHighlightAnchor(opts: {
    anchor?: TextQuoteAnchor;
    noteId?: string;
    elementId?: string;
    expandNote?: boolean;
    sectionHeading?: string;
  }): { matched: boolean; tier: 'note' | 'element' | 'text' | 'heading' | 'none' } {
    // Tier 1a: Explicit sticky note ID
    if (opts.noteId) {
      const mark = document.querySelector(
        `mark.pa-highlight[data-note="${CSS.escape(opts.noteId)}"]`
      ) as HTMLElement | null;
      const refBtn = document.querySelector(
        `button[data-note="${CSS.escape(opts.noteId)}"]`
      ) as HTMLElement | null;
      const card = document.getElementById(opts.noteId);
      const target = (opts.expandNote && card ? card : null) || mark || refBtn || card;
      if (target) {
        revealCollapsedAncestors(target);
        if (card && card.hidden && (opts.expandNote || target === card)) {
          card.hidden = false;
          refBtn?.classList.add('is-open');
          refBtn?.setAttribute('aria-expanded', 'true');
        }
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (mark) {
          mark.classList.remove('pa-flash');
          void mark.offsetWidth;
          mark.classList.add('pa-flash');
        }
        flashSpotlightOnTarget(() => target.getBoundingClientRect());
        return { matched: true, tier: 'note' };
      }
    }

    // Tier 1b: Explicit modified DOM element ID (e.g. newly added diagram, section, or table)
    if (opts.elementId) {
      const el = document.getElementById(opts.elementId);
      if (el && !/^(script|style|noscript|defs|marker)$/i.test(el.tagName)) {
        revealCollapsedAncestors(el);
        if (
          (el as HTMLElement).hidden &&
          (el.classList.contains('pa-sticky-note') || el.classList.contains('sticky-note'))
        ) {
          (el as HTMLElement).hidden = false;
          const btn = document.querySelector(`button[data-note="${CSS.escape(opts.elementId)}"]`);
          btn?.classList.add('is-open');
          btn?.setAttribute('aria-expanded', 'true');
        }
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        flashSpotlightOnTarget(() => el.getBoundingClientRect());
        return { matched: true, tier: 'element' };
      }
    }

    // Tier 2: Live DOM + Inline SVG Visible-Text Projection with Prefix/Suffix Disambiguation
    const rawExact = (opts.anchor?.exact || '').replace(/\s+/g, ' ').trim();
    if (rawExact) {
      const chars: string[] = [];
      const nodeRefs: { node: Text; startOffset: number; endOffset: number }[] = [];

      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let prevParent: Element | null = null;
      let tNode: Node | null;

      while ((tNode = walker.nextNode())) {
        const textNode = tNode as Text;
        const parent = textNode.parentElement;
        if (!parent) continue;
        const tag = parent.tagName.toLowerCase();
        if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'defs') continue;
        if (
          parent.closest(
            '#pin-agent-dock, #pin-agent-ext-host, .pa-sticky-note, .sticky-note, .pa-note-ref, .note-ref'
          )
        ) {
          continue;
        }

        const val = textNode.nodeValue || '';
        if (!val) continue;

        // Insert virtual whitespace between distinct SVG <text> / table cells so glued text nodes match cleanly
        if (
          prevParent &&
          prevParent !== parent &&
          chars.length > 0 &&
          chars[chars.length - 1] !== ' ' &&
          !/^\s/.test(val) &&
          (parent instanceof SVGElement ||
            /^(td|th|li|p|div|h[1-6]|dt|dd)$/i.test(tag))
        ) {
          const lastRef = nodeRefs[nodeRefs.length - 1];
          chars.push(' ');
          nodeRefs.push(lastRef);
        }
        prevParent = parent;

        for (let i = 0; i < val.length; i++) {
          const ch = val[i];
          if (/\s/.test(ch)) {
            if (chars.length > 0 && chars[chars.length - 1] === ' ') {
              nodeRefs[nodeRefs.length - 1] = {
                node: nodeRefs[nodeRefs.length - 1].node,
                startOffset: nodeRefs[nodeRefs.length - 1].startOffset,
                endOffset: textNode === nodeRefs[nodeRefs.length - 1].node ? i + 1 : nodeRefs[nodeRefs.length - 1].endOffset
              };
              continue;
            }
            chars.push(' ');
            nodeRefs.push({ node: textNode, startOffset: i, endOffset: i + 1 });
          } else {
            chars.push(ch);
            nodeRefs.push({ node: textNode, startOffset: i, endOffset: i + 1 });
          }
        }
      }

      const fullText = chars.join('');
      const needles = Array.from(
        new Set(
          [
            rawExact,
            rawExact.split(' — ')[0]?.trim(),
            rawExact.slice(0, 72).trim(),
            rawExact.slice(0, 32).trim()
          ].filter((s): s is string => Boolean(s && s.length >= 2))
        )
      );

      for (const needle of needles) {
        const hitIndices: number[] = [];
        let pos = 0;
        while (pos <= fullText.length - needle.length) {
          const idx = fullText.indexOf(needle, pos);
          if (idx < 0) break;
          hitIndices.push(idx);
          pos = idx + 1;
        }

        if (hitIndices.length > 0) {
          const wantPre = (opts.anchor?.prefix || '').replace(/\s+/g, ' ').trim();
          const wantSuf = (opts.anchor?.suffix || '').replace(/\s+/g, ' ').trim();
          let bestIdx = hitIndices[0];
          let bestScore = -1;

          for (const idx of hitIndices) {
            let score = 0;
            if (wantPre) {
              const actualPre = fullText.slice(Math.max(0, idx - wantPre.length - 8), idx);
              score += suffixOverlap(actualPre.trimEnd(), wantPre);
            }
            if (wantSuf) {
              const endPos = idx + needle.length;
              const actualSuf = fullText.slice(endPos, endPos + wantSuf.length + 8);
              score += prefixOverlap(actualSuf.trimStart(), wantSuf);
            }
            if (opts.sectionHeading) {
              const refEl = nodeRefs[idx]?.node.parentElement;
              if (refEl && findNearestHeading(refEl) === opts.sectionHeading) {
                score += 20;
              }
            }
            if (score > bestScore) {
              bestScore = score;
              bestIdx = idx;
            }
          }

          const startRef = nodeRefs[bestIdx];
          const endRef = nodeRefs[bestIdx + needle.length - 1];
          if (startRef && endRef) {
            revealCollapsedAncestors(startRef.node);
            const range = document.createRange();
            try {
              range.setStart(startRef.node, startRef.startOffset);
              range.setEnd(endRef.node, endRef.endOffset);
            } catch {
              range.selectNodeContents(startRef.node);
            }

            const startEl = startRef.node.parentElement || document.body;
            const svgRoot = startEl.closest('svg');
            if (svgRoot) {
              // Check if a small visual <rect> encloses this SVG text node so spotlight frames the whole diagram node box!
              const tb = startEl.getBoundingClientRect();
              const cx = tb.left + tb.width / 2;
              const cy = tb.top + tb.height / 2;
              const svgBox = svgRoot.getBoundingClientRect();
              let bestRect: Element = startEl;
              let bestArea = Infinity;
              for (const rEl of Array.from(svgRoot.querySelectorAll('rect'))) {
                const rb = rEl.getBoundingClientRect();
                if (rb.width < 32 || rb.height < 16) continue;
                if (rb.width * rb.height > svgBox.width * svgBox.height * 0.82) continue;
                if (cx >= rb.left - 4 && cx <= rb.right + 4 && cy >= rb.top - 4 && cy <= rb.bottom + 4) {
                  const area = rb.width * rb.height;
                  if (area < bestArea) {
                    bestArea = area;
                    bestRect = rEl;
                  }
                }
              }
              pendingRange = null;
              pendingHtmlMountTarget =
                svgRoot.closest('.diagram-box, figure, .card, div') || svgRoot.parentElement;
              bestRect.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
              flashSpotlightOnTarget(() => bestRect.getBoundingClientRect());
              return { matched: true, tier: 'text' };
            }

            pendingRange = range.cloneRange();
            pendingHtmlMountTarget =
              startEl.closest('li, p, .qa-layer, .pillar-best, blockquote, td, section, article') ||
              startEl;
            startEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            flashSpotlightOnTarget(() => range.getBoundingClientRect());
            return { matched: true, tier: 'text' };
          }
        }
      }
    }

    // Tier 3: Fallback to Section Heading
    const headingNeedle = (opts.sectionHeading || '').replace(/\s+/g, ' ').trim();
    if (headingNeedle) {
      const headings = Array.from(
        document.querySelectorAll('h1, h2, h3, h4, .diagram-badge, summary')
      );
      const hit = headings.find((h) =>
        (h.textContent || '').replace(/\s+/g, ' ').includes(headingNeedle.slice(0, 24))
      );
      if (hit) {
        revealCollapsedAncestors(hit);
        hit.scrollIntoView({ behavior: 'smooth', block: 'center' });
        flashSpotlightOnTarget(() => hit.getBoundingClientRect());
        return { matched: true, tier: 'heading' };
      }
    }

    showToast('未在当前页面找到该引用片段（可能已被编辑或处于其他页面）');
    return { matched: false, tier: 'none' };
  }
})();
