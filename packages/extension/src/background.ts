import type {
  ChatStreamEvent,
  ChatTurnRequest,
  DistillNoteRequest,
  PinAgentConfig,
  SaveNoteToHtmlRequest,
  TextQuoteAnchor
} from '@pin-agent/shared';

const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:17321';

export interface ActivePageSelectionContext {
  tabId: number;
  fileUrl: string;
  pageTitle: string;
  sectionHeading?: string;
  surroundingText?: string;
  anchor?: TextQuoteAnchor;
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

// Clicking the PinAgent toolbar icon natively toggles Chrome's right Side Panel (zero page overlap!)
chrome.sidePanel
  ?.setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});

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
  // Handle synchronous user-gesture `chrome.sidePanel.open` immediately before any `await`!
  if (msg?.type === 'ext:openSidePanelWithContext') {
    const tabId = sender.tab?.id;
    if (tabId) {
      latestContext = {
        ...msg.context,
        tabId,
        updatedAt: Date.now()
      };
      chrome.storage.session?.set({ latestContext }).catch(() => {});

      // Must call sidePanel.open synchronously inside the user-gesture message handler!
      const openPromise = chrome.sidePanel?.open
        ? chrome.sidePanel.open({ tabId })
        : Promise.resolve();

      openPromise
        .then(() => {
          // Notify already-open sidepanel (if any) to update immediately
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

  if (msg?.type === 'ext:getLatestContext') {
    (async () => {
      if (latestContext) return { ok: true, context: latestContext };
      const sess = await chrome.storage.session?.get('latestContext').catch(() => ({}));
      return { ok: true, context: (sess as any)?.latestContext || null };
    })().then(sendResponse);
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
