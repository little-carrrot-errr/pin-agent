import type {
  ChatStreamEvent,
  ChatTurnRequest,
  DistillNoteRequest,
  PinAgentConfig,
  SaveNoteToHtmlRequest
} from '@pin-agent/shared';

const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:17321';

async function getBridgeConnection(): Promise<{ baseUrl: string; token: string }> {
  const stored = await chrome.storage.local.get(['bridgeUrl', 'bridgeToken']);
  const baseUrl = String(stored.bridgeUrl || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
  const token = String(stored.bridgeToken || '').trim();
  return { baseUrl, token };
}

async function bridgeFetch(path: string, init: RequestInit = {}): Promise<any> {
  const { baseUrl, token } = await getBridgeConnection();
  const headers: Record<string, string> = {
    'X-Pin-Agent-Client': 'extension',
    ...(init.headers as Record<string, string> | undefined)
  };
  if (init.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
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
    .catch((err: any) =>
      sendResponse({ ok: false, error: err?.message || String(err) })
    );

  return true; // keep async message channel open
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
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Pin-Agent-Client': 'extension'
      };
      if (token) headers.Authorization = `Bearer ${token}`;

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
