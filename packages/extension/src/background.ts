import type {
  ChatStreamEvent,
  ChatTurnRequest,
  DistillNoteRequest,
  PinAgentConfig,
  SaveNoteToHtmlRequest,
  TextQuoteAnchor
} from '@pin-agent/shared';

const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:17321';

export interface CapturedScreenshotPayload {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  width: number;
  height: number;
}

export interface ActivePageSelectionContext {
  tabId: number;
  fileUrl: string;
  pageTitle: string;
  sectionHeading?: string;
  surroundingText?: string;
  anchor?: TextQuoteAnchor;
  inferredAnchor?: TextQuoteAnchor;
  screenshot?: CapturedScreenshotPayload;
  followup?: {
    noteId: string;
    agentId?: string;
    sessionId?: string;
    repoAlias?: string;
    noteTitle?: string;
  };
  updatedAt: number;
}

let latestContext: ActivePageSelectionContext | null = null;
let pendingScreenshotsQueue: CapturedScreenshotPayload[] = [];

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    if (typeof FileReader !== 'undefined') {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('FileReader error'));
      reader.readAsDataURL(blob);
      return;
    }
    blob
      .arrayBuffer()
      .then((buf) => {
        const bytes = new Uint8Array(buf);
        const chunks: string[] = [];
        for (let i = 0; i < bytes.length; i += 8192) {
          chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
        }
        resolve(`data:${blob.type || 'image/png'};base64,${btoa(chunks.join(''))}`);
      })
      .catch(reject);
  });
}

async function cropVisibleTabPng(
  fullDataUrl: string,
  rect: {
    x: number;
    y: number;
    width: number;
    height: number;
    viewportWidth: number;
    viewportHeight: number;
    dpr: number;
  }
): Promise<{ dataUrl: string; width: number; height: number }> {
  const resp = await fetch(fullDataUrl);
  const srcBlob = await resp.blob();
  const bitmap = await createImageBitmap(srcBlob);

  try {
    const scaleX = rect.viewportWidth > 0 ? bitmap.width / rect.viewportWidth : rect.dpr || 1;
    const scaleY = rect.viewportHeight > 0 ? bitmap.height / rect.viewportHeight : rect.dpr || 1;

    const sx = Math.max(0, Math.min(bitmap.width - 1, Math.round(rect.x * scaleX)));
    const sy = Math.max(0, Math.min(bitmap.height - 1, Math.round(rect.y * scaleY)));
    const sw = Math.max(1, Math.min(bitmap.width - sx, Math.round(rect.width * scaleX)));
    const sh = Math.max(1, Math.min(bitmap.height - sy, Math.round(rect.height * scaleY)));

    const maxEdge = 2000;
    const downscale = Math.min(1, maxEdge / Math.max(sw, sh));
    const outW = Math.max(1, Math.round(sw * downscale));
    const outH = Math.max(1, Math.round(sh * downscale));

    const canvas = new OffscreenCanvas(outW, outH);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, outW, outH);

    const outBlob = await canvas.convertToBlob({ type: 'image/png' });
    const dataUrl = await blobToDataUrl(outBlob);
    return { dataUrl, width: outW, height: outH };
  } finally {
    bitmap.close();
  }
}

// Clicking the PinAgent toolbar icon natively toggles Chrome's right Side Panel
chrome.sidePanel
  ?.setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});

// Register Right-Click Context Menus so selecting text -> Right-Click works anywhere (just like Doubao/Arc)
function registerContextMenus(): void {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'pin-agent-ask-selection',
      title: '发送选中内容至 PinAgent 侧栏考证',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: 'pin-agent-crop-screenshot',
      title: '在当前页面框选截图发送至 PinAgent',
      contexts: ['page', 'image']
    });
    chrome.contextMenus.create({
      id: 'pin-agent-open-panel',
      title: '打开 PinAgent 右侧考证栏',
      contexts: ['page']
    });
  });
}

async function reinjectOpenHtmlTabs(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      const url = tab.url || '';
      if (!tab.id) continue;
      const isTarget =
        (url.startsWith('file://') && /\.x?html?(?:[#?].*)?$/i.test(url)) ||
        url.startsWith('http://localhost') ||
        url.startsWith('http://127.0.0.1');
      if (isTarget) {
        chrome.scripting
          .executeScript({ target: { tabId: tab.id }, files: ['content.js'] })
          .catch(() => {});
      }
    }
  } catch {
    // ignore
  }
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
  void reinjectOpenHtmlTabs();
});
chrome.runtime.onStartup?.addListener(() => registerContextMenus());
registerContextMenus();

async function ensureContentScriptOnTab(tabId: number): Promise<boolean> {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: 'pin-agent:ping' });
    if (ping?.ok) return true;
  } catch {
    // Not injected yet (e.g. tab was opened before extension reload) -> inject dynamically!
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });
    return true;
  } catch {
    return false;
  }
}

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  const tabId = tab?.id;
  if (!tabId) return;

  // MUST open sidePanel synchronously inside the user gesture handler!
  const openPromise = chrome.sidePanel?.open
    ? chrome.sidePanel.open({ tabId })
    : Promise.resolve();

  const selectedText = (info.selectionText || '').replace(/\s+/g, ' ').trim();
  if (selectedText) {
    latestContext = {
      tabId,
      fileUrl: info.pageUrl || tab?.url || '',
      pageTitle: tab?.title || '',
      anchor: {
        exact: selectedText,
        prefix: '',
        suffix: ''
      },
      updatedAt: Date.now()
    };
    chrome.storage.session?.set({ latestContext }).catch(() => {});
  }

  openPromise
    .then(async () => {
      const injected = await ensureContentScriptOnTab(tabId);
      if (info.menuItemId === 'pin-agent-crop-screenshot' && injected) {
        await chrome.tabs
          .sendMessage(tabId, { type: 'pin-agent:start-screenshot-crop' })
          .catch(() => null);
        return;
      }
      // Also ask content script (auto-injecting if needed) to capture exact DOM Range & prefix/suffix anchor!
      if (injected && selectedText) {
        const rich = await chrome.tabs
          .sendMessage(tabId, { type: 'pin-agent:capture-selection' })
          .catch(() => null);
        if (rich?.ok && rich.context) {
          latestContext = {
            ...rich.context,
            tabId,
            updatedAt: Date.now()
          };
          chrome.storage.session?.set({ latestContext }).catch(() => {});
        }
      }
      if (latestContext) {
        chrome.runtime
          .sendMessage({ type: 'sidepanel:contextUpdated', context: latestContext })
          .catch(() => {});
      }
    })
    .catch(() => {});
});

async function getBridgeConnection(): Promise<{ baseUrl: string; token: string }> {
  const stored = await chrome.storage.local.get(['bridgeUrl', 'bridgeToken']);
  const baseUrl = String(stored.bridgeUrl || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
  const token = String(stored.bridgeToken || '').trim();
  return { baseUrl, token };
}

function buildAuthHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Pin-Agent-Client': 'extension',
    'X-Pin-Agent-Extension-Id': chrome.runtime.id,
    ...(extra || {})
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function bridgeFetch(path: string, init: RequestInit = {}): Promise<any> {
  const { baseUrl, token } = await getBridgeConnection();
  const headers = buildAuthHeaders(token, init.headers as Record<string, string> | undefined);
  if (init.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const resp = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data?.ok === false) {
    throw new Error(data?.error || `Bridge HTTP ${resp.status}`);
  }
  return data;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'ext:openSidePanelWithContext') {
    const tabId = sender.tab?.id;
    if (tabId) {
      latestContext = {
        ...msg.context,
        tabId,
        updatedAt: Date.now()
      };
      chrome.storage.session?.set({ latestContext }).catch(() => {});

      const openPromise = chrome.sidePanel?.open
        ? chrome.sidePanel.open({ tabId })
        : Promise.resolve();

      openPromise
        .then(() => {
          chrome.runtime
            .sendMessage({ type: 'sidepanel:contextUpdated', context: latestContext })
            .catch(() => {});
          sendResponse({ ok: true });
        })
        .catch((err: any) => {
          sendResponse({ ok: false, error: err?.message || String(err) });
        });
      return true;
    }
  }

  if (msg?.type === 'ext:syncSelectionPassive') {
    const tabId = sender.tab?.id;
    if (tabId) {
      latestContext = {
        ...msg.context,
        tabId,
        updatedAt: Date.now()
      };
      chrome.storage.session?.set({ latestContext }).catch(() => {});
      chrome.runtime
        .sendMessage({ type: 'sidepanel:contextUpdated', context: latestContext })
        .catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg?.type === 'ext:captureCroppedTab') {
    (async () => {
      const tabId = sender.tab?.id;
      const windowId = sender.tab?.windowId;
      if (!tabId || typeof windowId !== 'number') {
        return { ok: false, error: 'Missing active tab window' };
      }

      const fullDataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
      const cropped = await cropVisibleTabPng(fullDataUrl, msg.rect);

      const shot: CapturedScreenshotPayload = {
        id: `shot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: `网页截图 (${cropped.width}×${cropped.height}).png`,
        mimeType: 'image/png',
        dataUrl: cropped.dataUrl,
        width: cropped.width,
        height: cropped.height
      };

      const pageCtx = msg.pageContext || {};
      const nextContext: ActivePageSelectionContext = {
        tabId,
        fileUrl: pageCtx.fileUrl || sender.tab?.url || '',
        pageTitle: pageCtx.pageTitle || sender.tab?.title || '',
        sectionHeading: pageCtx.sectionHeading || latestContext?.sectionHeading || '',
        anchor: latestContext?.tabId === tabId ? latestContext?.anchor : undefined,
        inferredAnchor: pageCtx.inferredAnchor,
        screenshot: shot,
        updatedAt: Date.now()
      };
      latestContext = nextContext;

      // Try delivering straight to open Side Panel; if Side Panel isn't open yet, queue it and open Side Panel!
      let delivered = false;
      try {
        const ack = await chrome.runtime.sendMessage({
          type: 'sidepanel:screenshotCaptured',
          screenshot: shot,
          context: nextContext
        });
        if (ack?.received) delivered = true;
      } catch {
        // Side panel not open yet
      }

      if (!delivered) {
        pendingScreenshotsQueue.push(shot);
        if (pendingScreenshotsQueue.length > 4) pendingScreenshotsQueue.shift();
        if (chrome.sidePanel?.open) {
          await chrome.sidePanel.open({ tabId }).catch(() => {});
        }
      }

      return { ok: true, width: cropped.width, height: cropped.height };
    })()
      .then(sendResponse)
      .catch((err: any) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg?.type === 'ext:drainPendingScreenshots') {
    const items = pendingScreenshotsQueue.splice(0, pendingScreenshotsQueue.length);
    sendResponse({ ok: true, screenshots: items });
    return false;
  }

  if (msg?.type === 'ext:getLatestContext') {
    (async () => {
      if (latestContext) return { ok: true, context: latestContext };
      const sess = await chrome.storage.session?.get('latestContext').catch(() => ({}));
      return { ok: true, context: (sess as any)?.latestContext || null };
    })().then(sendResponse);
    return true;
  }

  if (msg?.type === 'ext:ensureContentScript') {
    (async () => {
      const tabId = Number(msg.tabId);
      if (!tabId) return { ok: false, error: 'Missing tabId' };
      const injected = await ensureContentScriptOnTab(tabId);
      const fileAccess = await chrome.extension?.isAllowedFileSchemeAccess?.().catch(() => true);
      return { ok: injected, fileAccessAllowed: fileAccess !== false };
    })().then(sendResponse);
    return true;
  }

  if (msg?.type === 'ext:jumpToHtmlAnchor') {
    (async () => {
      const toBrowserUrl = (raw?: string): string => {
        const v = (raw || '').trim();
        if (!v) return '';
        if (v.startsWith('/')) {
          return encodeURI(`file://${v}`);
        }
        return v;
      };
      const normalizeUrlKey = (u?: string): string => {
        const raw = toBrowserUrl(u).split('#')[0];
        if (!raw) return '';
        try {
          return decodeURIComponent(raw);
        } catch {
          return raw;
        }
      };

      const wantBrowserUrl = toBrowserUrl(msg.fileUrl).split('#')[0];
      const wantKey = normalizeUrlKey(msg.fileUrl);
      let targetTab: chrome.tabs.Tab | undefined;

      if (msg.preferredTabId) {
        const t = await chrome.tabs.get(Number(msg.preferredTabId)).catch(() => null);
        if (t && (!wantKey || normalizeUrlKey(t.url) === wantKey)) {
          targetTab = t;
        }
      }

      if (!targetTab && wantKey) {
        const allTabs = await chrome.tabs.query({});
        targetTab = allTabs.find((t) => normalizeUrlKey(t.url) === wantKey);
      }

      if (!targetTab) {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (activeTab && (!wantBrowserUrl || !wantBrowserUrl.startsWith('file://'))) {
          targetTab = activeTab;
        }
      }

      // If original local HTML tab was closed, reopen it automatically and wait for DOM ready!
      if (
        !targetTab &&
        wantBrowserUrl &&
        (wantBrowserUrl.startsWith('file://') || wantBrowserUrl.startsWith('http://'))
      ) {
        const created = await chrome.tabs.create({ url: wantBrowserUrl, active: true });
        targetTab = created;
        await new Promise<void>((resolve) => {
          const timeout = setTimeout(resolve, 2500);
          const listener = (tid: number, info: chrome.tabs.TabChangeInfo) => {
            if (tid === created.id && info.status === 'complete') {
              clearTimeout(timeout);
              chrome.tabs.onUpdated.removeListener(listener);
              resolve();
            }
          };
          chrome.tabs.onUpdated.addListener(listener);
        });
      }

      if (!targetTab?.id) {
        return { ok: false, error: '未找到对应的 HTML 标签页' };
      }

      if (!targetTab.active) {
        await chrome.tabs.update(targetTab.id, { active: true }).catch(() => {});
      }

      await ensureContentScriptOnTab(targetTab.id);
      const res = await chrome.tabs
        .sendMessage(targetTab.id, {
          type: 'pin-agent:scroll-to-anchor',
          anchor: msg.anchor,
          noteId: msg.noteId,
          elementId: msg.elementId,
          expandNote: Boolean(msg.expandNote),
          sectionHeading: msg.sectionHeading
        })
        .catch((e: any) => ({ ok: false, error: e?.message || String(e) }));
      return { ok: true, tabId: targetTab.id, ...(res || {}) };
    })()
      .then(sendResponse)
      .catch((err: any) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  (async () => {
    switch (msg?.type) {
      case 'ext:openOptions': {
        await chrome.runtime.openOptionsPage();
        return { ok: true };
      }
      case 'bridge:health': {
        return await bridgeFetch('/api/health', { method: 'GET' });
      }
      case 'bridge:getConfig': {
        return await bridgeFetch('/api/config', { method: 'GET' });
      }
      case 'bridge:saveConfig': {
        return await bridgeFetch('/api/config', {
          method: 'PUT',
          body: JSON.stringify(msg.config as Partial<PinAgentConfig>)
        });
      }
      case 'bridge:getModels': {
        const qs = new URLSearchParams({
          agentId: String(msg.agentId || ''),
          refresh: msg.refresh ? '1' : '0',
          ...(msg.proxyOverride ? { proxyOverride: String(msg.proxyOverride) } : {})
        });
        return await bridgeFetch(`/api/models?${qs.toString()}`, { method: 'GET' });
      }
      case 'bridge:pickDirectory': {
        return await bridgeFetch('/api/fs/pick-directory', {
          method: 'POST',
          body: JSON.stringify(msg.payload || {})
        });
      }
      case 'bridge:listSessions': {
        const qs = new URLSearchParams({
          agentId: String(msg.agentId || ''),
          ...(msg.workspaceAlias ? { workspaceAlias: String(msg.workspaceAlias) } : {}),
          ...(msg.htmlFilePath ? { htmlFilePath: String(msg.htmlFilePath) } : {}),
          includeAllDirs: msg.includeAllDirs ? '1' : '0'
        });
        return await bridgeFetch(`/api/sessions?${qs.toString()}`, { method: 'GET' });
      }
      case 'bridge:getSessionMessages': {
        const qs = new URLSearchParams({
          agentId: String(msg.agentId || ''),
          sessionId: String(msg.sessionId || '')
        });
        return await bridgeFetch(`/api/sessions/messages?${qs.toString()}`, { method: 'GET' });
      }
      case 'bridge:abortDialog': {
        return await bridgeFetch('/api/chat/abort', {
          method: 'POST',
          body: JSON.stringify({ dialogId: msg.dialogId })
        });
      }
      case 'bridge:getActiveTurns': {
        return await bridgeFetch('/api/chat/active', { method: 'GET' });
      }
      case 'bridge:testProxy': {
        return await bridgeFetch('/api/proxy/test', {
          method: 'POST',
          body: JSON.stringify(msg.payload || {})
        });
      }
      case 'bridge:discover': {
        return await bridgeFetch('/api/discover', {
          method: 'POST',
          body: JSON.stringify(msg.payload || {})
        });
      }
      case 'bridge:closeDialog': {
        return await bridgeFetch('/api/chat/close', {
          method: 'POST',
          body: JSON.stringify({ dialogId: msg.dialogId })
        });
      }
      case 'bridge:distill': {
        return await bridgeFetch('/api/distill', {
          method: 'POST',
          body: JSON.stringify(msg.payload as DistillNoteRequest)
        });
      }
      case 'bridge:saveHtml': {
        return await bridgeFetch('/api/html/save', {
          method: 'POST',
          body: JSON.stringify(msg.payload as SaveNoteToHtmlRequest)
        });
      }
      case 'bridge:openIde': {
        return await bridgeFetch('/api/ide/open', {
          method: 'POST',
          body: JSON.stringify(msg.payload)
        });
      }
      default:
        return { ok: false, error: `Unknown message type: ${msg?.type}` };
    }
  })()
    .then((res) => sendResponse(res))
    .catch((err: any) => sendResponse({ ok: false, error: err?.message || String(err) }));

  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'pin-agent-chat') return;

  let ac: AbortController | null = null;
  let disconnected = false;

  const safePost = (payload: unknown) => {
    if (disconnected) return;
    try {
      port.postMessage(payload);
    } catch {
      disconnected = true;
    }
  };

  port.onDisconnect.addListener(() => {
    disconnected = true;
    ac?.abort();
  });

  port.onMessage.addListener(async (msg) => {
    if (msg?.type === 'abort') {
      ac?.abort();
      return;
    }
    if (msg?.type !== 'start') return;

    ac?.abort();
    ac = new AbortController();

    try {
      const { baseUrl, token } = await getBridgeConnection();
      const headers = buildAuthHeaders(token, { 'Content-Type': 'application/json' });

      const resp = await fetch(`${baseUrl}/api/chat/stream`, {
        method: 'POST',
        headers,
        body: JSON.stringify(msg.payload as ChatTurnRequest),
        signal: ac.signal
      });

      if (!resp.ok || !resp.body) {
        const errBody = await resp.json().catch(() => ({}));
        safePost({
          type: 'event',
          event: {
            type: 'error',
            message: errBody?.error || `Bridge HTTP ${resp.status}`
          } satisfies ChatStreamEvent
        });
        safePost({ type: 'stream-closed' });
        return;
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
                const ev = JSON.parse(jsonStr) as ChatStreamEvent;
                safePost({ type: 'event', event: ev });
              } catch {
                // ignore malformed chunk
              }
            }
          }
        }
      }
      safePost({ type: 'stream-closed' });
    } catch (err: any) {
      if (!ac.signal.aborted) {
        safePost({
          type: 'event',
          event: {
            type: 'error',
            message: err?.message || String(err)
          } satisfies ChatStreamEvent
        });
      }
      safePost({ type: 'stream-closed' });
    }
  });
});
