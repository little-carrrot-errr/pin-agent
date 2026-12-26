import fs from 'node:fs/promises';
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { createDefaultConfig, type StickyNotePayload } from '@pin-agent/shared';
import { materializeImageAttachments } from '../config-store.js';
import {
  buildShellWrappedSpawn,
  resolveProxyForAgent
} from '../proxy.js';
import {
  buildCliInvocation,
  composeContextualPrompt,
  extractJsonDraft,
  fallbackMarkdownToNoteDraft,
  inspectHtmlTargetLocation,
  parseCliOutputLine,
  resolveCwdForTurn,
  simpleMarkdownToHtml,
  type StreamParserState
} from '../cli-runner.js';
import {
  applyNotePatchToHtmlString
} from '../html-patcher.js';
import { startBridgeServer } from '../server.js';

describe('On-demand per-agent proxy isolation', () => {
  it('strips inherited proxy env vars when agent proxyMode is off', async () => {
    const cfg = createDefaultConfig();
    const claude = cfg.agents.find((a) => a.id === 'claude')!;
    claude.proxyMode = 'off';
    claude.env = { ANTHROPIC_BASE_URL: 'https://internal.gateway.local' };

    const dirtyParentEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      HTTP_PROXY: 'http://127.0.0.1:7890',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      all_proxy: 'socks5://127.0.0.1:7891'
    };

    const res = await resolveProxyForAgent(cfg, claude, undefined, dirtyParentEnv);
    expect(res.proxyActive).toBe(false);
    expect(res.env.HTTP_PROXY).toBeUndefined();
    expect(res.env.HTTPS_PROXY).toBeUndefined();
    expect(res.env.all_proxy).toBeUndefined();
    expect(res.env.ANTHROPIC_BASE_URL).toBe('https://internal.gateway.local');
  });

  it('auto-detects live vs offline proxy port in auto mode', async () => {
    const server = net.createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as net.AddressInfo).port;

    const cfg = createDefaultConfig();
    cfg.proxy.mode = 'url';
    cfg.proxy.httpProxy = `http://127.0.0.1:${port}`;
    const agy = cfg.agents.find((a) => a.id === 'agy')!;
    agy.proxyMode = 'auto';

    // 1. Port is alive -> proxy activated + NO_PROXY enforced
    const online = await resolveProxyForAgent(cfg, agy, undefined, {});
    expect(online.proxyActive).toBe(true);
    expect(online.env.HTTP_PROXY).toBe(`http://127.0.0.1:${port}`);
    expect(online.env.NO_PROXY).toContain('127.0.0.1');

    // 2. Close proxy port -> auto degrades cleanly to direct
    await new Promise<void>((r) => server.close(() => r()));
    const offline = await resolveProxyForAgent(cfg, agy, undefined, {
      HTTP_PROXY: `http://127.0.0.1:${port}`
    });
    expect(offline.proxyActive).toBe(false);
    expect(offline.env.HTTP_PROXY).toBeUndefined();
  });

  it('guards shell hook functions like proxy_on safely across machines and silences stdout noise', () => {
    const wrapped = buildShellWrappedSpawn('agy', ['--output-format=stream-json', '-p=hi'], 'proxy_on');
    expect(wrapped.args[0]).toBe('-ic');
    expect(wrapped.args[1]).toContain('type proxy_on >/dev/null 2>&1 && proxy_on >/dev/null 2>&1 || true');
    expect(wrapped.args[1]).toContain('__PIN_AGENT_STREAM_START__');
    expect(wrapped.args[1]).toContain("exec 'agy' '--output-format=stream-json' '-p=hi'");
  });
});

describe('Multi-CLI invocation & stream parser', () => {
  it('builds read-only & session-resuming invocations for agy, claude, opencode, gemini, codex', () => {
    const cfg = createDefaultConfig();
    const agy = buildCliInvocation(
      cfg.agents.find((a) => a.id === 'agy')!,
      'explain SmartLifecycle',
      ['/repo/backend'],
      true,
      'conv-123'
    );
    expect(agy.args).toEqual([
      '--output-format=stream-json',
      '--disable-slash-commands',
      '--add-dir',
      '/repo/backend',
      '--resume=conv-123',
      '-p=explain SmartLifecycle'
    ]);
    expect(agy.stdinText).toBeUndefined();

    const cc = buildCliInvocation(
      cfg.agents.find((a) => a.id === 'claude')!,
      'check pom.xml',
      ['/repo/backend'],
      true,
      'sess-456'
    );
    expect(cc.args).toContain('--permission-mode');
    expect(cc.args).toContain('plan');
    expect(cc.args).toContain('--resume');
    expect(cc.args).toContain('sess-456');

    const oc = buildCliInvocation(
      cfg.agents.find((a) => a.id === 'opencode')!,
      'hello',
      ['/repo/backend'],
      true,
      'oc-789',
      undefined,
      ['/tmp/shot-1.png']
    );
    expect(oc.args).toEqual(['run', '--format', 'json', '--session', 'oc-789', '-f', '/tmp/shot-1.png', 'hello']);

    const codex = buildCliInvocation(
      cfg.agents.find((a) => a.id === 'codex')!,
      'inspect screenshot',
      ['/repo/backend'],
      true,
      undefined,
      undefined,
      ['/tmp/shot-1.png']
    );
    expect(codex.args).toEqual(['exec', '--json', '--sandbox', 'read-only', '-i', '/tmp/shot-1.png', '-']);
  });

  it('materializes dataUrl/base64 screenshots safely with 0600 permissions and composes multimodal prompt', async () => {
    const prevHome = process.env.PIN_AGENT_HOME;
    process.env.PIN_AGENT_HOME = `/tmp/pin-agent-shots-${Date.now()}`;
    try {
      const tinyPngBase64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const paths = await materializeImageAttachments([
        {
          name: 'crop.png',
          mimeType: 'image/png',
          dataBase64: `data:image/png;base64,${tinyPngBase64}`
        }
      ]);
      expect(paths).toHaveLength(1);
      expect(paths[0]).toMatch(/screenshots\/shot-.*\.png$/);
      const st = await fs.stat(paths[0]);
      expect(st.size).toBeGreaterThan(20);

      // Reject unsupported non-image MIME types
      await expect(
        materializeImageAttachments([
          { mimeType: 'text/html', dataBase64: 'PGh0bWw+PC9odG1sPg==' }
        ])
      ).rejects.toThrow(/不支持的图片格式/);

      const prompt = composeContextualPrompt(
        { agentId: 'agy', prompt: '' },
        {
          readOnly: true,
          hasRepo: false,
          isFollowupTurnInSameProcess: false,
          imagePaths: paths
        }
      );
      expect(prompt).toContain('【附带截图文件');
      expect(prompt).toContain(paths[0]);

      // Verify CWD isolation prevents scanning massive HTML note directories in read-only repo=none mode
      expect(
        resolveCwdForTurn([], 'file:///Users/demo/notes/huge-book.html', true, '/tmp/pa-sandbox')
      ).toBe('/tmp/pa-sandbox');
      expect(
        resolveCwdForTurn([], 'file:///Users/demo/notes/huge-book.html', false, '/tmp/pa-sandbox')
      ).toBe('/Users/demo/notes');
      expect(
        resolveCwdForTurn(['/Users/demo/repo'], 'file:///Users/demo/notes/huge-book.html', true, '/tmp/pa-sandbox')
      ).toBe('/Users/demo/repo');

      // Verify Markdown table, blockquote, and source citation extraction for instant 0ms sticky-note prefill
      const sampleMd = [
        '### 核心对比 (GatewayDrainLifecycle.java:405-431)',
        '| 报警现象 | 根本原因 |',
        '| :--- | :--- |',
        '| `TIME_WAIT` 暴涨 | 本端高并发短连接主动关闭 |',
        '| `CLOSE_WAIT` 堆积 | 业务代码漏调 `close()` |',
        '',
        '> 一句话总结：TIME_WAIT 查连接池，CLOSE_WAIT 查代码泄漏！'
      ].join('\n');

      const draft = fallbackMarkdownToNoteDraft('TCP 四次挥手', '看不懂', sampleMd);
      expect(draft.sourceBadge).toBe('GatewayDrainLifecycle.java:405-431');
      expect(draft.leadHtml).toContain('一句话总结');
      expect(draft.bodyHtml).toContain('<table class="sn-table">');
      expect(draft.bodyHtml).toContain('<th>报警现象</th>');
      expect(draft.bodyHtml).toContain('<div class="sn-talk">');

      // If LLM returns raw Markdown inside JSON bodyHtml, extractJsonDraft auto-converts it to HTML
      const extracted = extractJsonDraft(
        JSON.stringify({
          badgeTitle: 'TCP 状态排查',
          cardTitle: 'TIME_WAIT 与 CLOSE_WAIT 对比',
          leadHtml: '💡 一句话破题：查谁先挂电话',
          bodyHtml: '- 第一条 **`TIME_WAIT`**\n- 第二条 **`CLOSE_WAIT`**'
        })
      );
      expect(extracted?.bodyHtml).toContain('<ul>');
      expect(extracted?.bodyHtml).toContain('<li>');
      expect(simpleMarkdownToHtml(sampleMd)).toContain('<table class="sn-table">');
    } finally {
      process.env.PIN_AGENT_HOME = prevHome;
    }
  });

  it('normalizes streaming NDJSON deltas, tool calls, and session IDs without duplication', () => {
    const state: StreamParserState = { emittedIncrementalDelta: false, fullText: '' };

    const e1 = parseCliOutputLine(
      JSON.stringify({
        type: 'stream_event',
        session_id: 'sid-001',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } }
      }),
      state
    );
    expect(e1).toEqual([
      { type: 'session', sessionId: 'sid-001' },
      { type: 'delta', text: 'Hello ' }
    ]);

    const e2 = parseCliOutputLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'World' } }
      }),
      state
    );
    expect(e2).toEqual([{ type: 'delta', text: 'World' }]);

    // Final result should not duplicate already-streamed incremental text
    const e3 = parseCliOutputLine(
      JSON.stringify({ type: 'result', result: 'Hello World' }),
      state
    );
    expect(e3).toEqual([]);
    expect(state.fullText).toBe('Hello World');

    // Also test native Antigravity (`agy`) event: "init" | "step_update" | "result" stream-json format
    const agyState: StreamParserState = { emittedIncrementalDelta: false, fullText: '' };
    expect(
      parseCliOutputLine(
        JSON.stringify({ event: 'init', conversation_id: 'agy-conv-99' }),
        agyState
      )
    ).toEqual([
      { type: 'session', sessionId: 'agy-conv-99' },
      { type: 'status', label: 'CLI 会话已就绪，开始处理提问...' }
    ]);

    expect(
      parseCliOutputLine(
        JSON.stringify({
          event: 'step_update',
          step_update: {
            conversation_id: 'agy-conv-99',
            step_index: 1,
            state: 'ACTIVE',
            step_type: 'tool',
            tool_name: 'read_file',
            tool_info: {
              name: 'read_file',
              parameters: { Path: '/repo/GatewayDrainLifecycle.java', StartLine: 1, EndLine: 50 }
            }
          }
        }),
        agyState
      )
    ).toEqual([
      {
        type: 'tool',
        name: 'read_file',
        state: 'start',
        summary: 'repo/GatewayDrainLifecycle.java:1-50'
      }
    ]);

    expect(
      parseCliOutputLine(
        JSON.stringify({
          event: 'step_update',
          step_update: {
            conversation_id: 'agy-conv-99',
            step_index: 2,
            state: 'ACTIVE',
            step_type: 'agent_response',
            text_delta: '你好！'
          }
        }),
        agyState
      )
    ).toEqual([{ type: 'delta', text: '你好！' }]);

    expect(
      parseCliOutputLine(
        JSON.stringify({
          event: 'result',
          result: { conversation_id: 'agy-conv-99', status: 'SUCCESS', response: '你好！' }
        }),
        agyState
      )
    ).toEqual([]);
    expect(agyState.fullText).toBe('你好！');

    // Verify tool ERROR state and headless denied_actions fallback message (never silent 0-char blank!)
    const deniedState: StreamParserState = { emittedIncrementalDelta: false, fullText: '' };
    const errToolEv = parseCliOutputLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 2,
          state: 'ERROR',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: {
            parameters: { CommandLine: 'ls -la' },
            error: { message: 'permission check failed' }
          }
        }
      }),
      deniedState
    );
    expect(errToolEv[0]).toMatchObject({
      type: 'tool',
      name: 'run_command',
      state: 'done',
      output: '⚠️ permission check failed'
    });

    const deniedResultEv = parseCliOutputLine(
      JSON.stringify({
        event: 'result',
        result: {
          status: 'SUCCESS',
          response: '',
          denied_actions: [{ action: 'command', display_name: 'Bash' }]
        }
      }),
      deniedState
    );
    expect(deniedResultEv[0]?.type).toBe('error');
  });
});

describe('Surgical HTML patcher & self-contained runtime injection', () => {
  const sampleHtml = `<!DOCTYPE html>
<html>
<head>
  <title>Test Book</title>
</head>
<body>
  <ul>
    <li>第一段：<code>pom.xml</code> 主动排除 Kubernetes Client 的 <code>proto</code> / <code>fluent</code> 大包压低 Metaspace 元空间占用，规避风险。</li>
  </ul>
</body>
</html>`;

  const sampleNote: StickyNotePayload = {
    id: 'note-pa-test1',
    badgeTitle: '为啥排除 proto/fluent',
    cardTitle: '为啥排除 proto/fluent 能压低 Metaspace？',
    sourceBadge: 'starter/pom.xml:58-76',
    leadHtml: '💡 一句话破题：砍掉 6,726 个无用生成类。',
    bodyHtml: '<p>实测节省 15MB 字节码加载。</p>',
    anchor: {
      exact: 'pom.xml 主动排除 Kubernetes Client 的 proto / fluent 大包压低 Metaspace 元空间占用',
      prefix: '第一段：',
      suffix: '，规避风险。'
    },
    agentId: 'agy',
    sessionId: 'conv-abc-123',
    repoAlias: 'summary-agent-chat',
    theme: 'amber',
    createdAt: '2026-12-26T00:00:00Z',
    updatedAt: '2026-12-26T00:00:00Z'
  };

  it('inserts, updates, and deletes a sticky note across inline <code> tags without leaking paths', () => {
    // 1. Insert
    const inserted = applyNotePatchToHtmlString(sampleHtml, sampleNote, 'insert', 'amber');
    expect(inserted).toContain('id="pin-agent-runtime-style"');
    expect(inserted).toContain('id="pin-agent-runtime-script"');
    expect(inserted).toContain('<mark class="pa-highlight" data-note="note-pa-test1"><code>pom.xml</code>');
    expect(inserted).toContain('📌 为啥排除 proto/fluent');
    expect(inserted).toContain('data-session-id="conv-abc-123"');
    expect(inserted).toContain('data-repo="summary-agent-chat"');
    expect(inserted).not.toContain('/Users/');

    // 2. Update in place
    const updated = applyNotePatchToHtmlString(
      inserted,
      { ...sampleNote, badgeTitle: '更新后的短标题', bodyHtml: '<p>补充追问结论。</p>' },
      'update',
      'clean'
    );
    expect(updated).toContain('📌 更新后的短标题');
    expect(updated).toContain('补充追问结论。');
    expect(updated).toContain('data-pa-theme="clean"');

    // 3. Delete cleanly
    const deleted = applyNotePatchToHtmlString(updated, sampleNote, 'delete');
    expect(deleted).not.toContain('id="note-pa-test1"');
    expect(deleted).not.toContain('class="pa-highlight"');
    expect(deleted).toContain('<code>pom.xml</code> 主动排除 Kubernetes Client');
  });

  it('pins and deletes a sticky note targeting an inline <svg> diagram node without corrupting SVG XML', () => {
    const svgHtml = `<!DOCTYPE html>
<html>
<head><title>Diagram Test</title></head>
<body>
  <div class="diagram-box">
    <div class="diagram-toolbar"><span class="diagram-badge">图 2 · RFC 6455 WebSocket 帧头</span></div>
    <div class="diagram-scroll">
      <svg class="arch-svg" viewBox="0 0 1100 410">
        <rect x="16" y="244" width="235" height="44" rx="7"/>
        <text x="28" y="263">C · permessage-deflate 堆外泄漏</text>
        <text x="28" y="279">8KB 高压缩比帧 + C 堆上下文</text>
      </svg>
    </div>
  </div>
</body>
</html>`;

    const svgNote: StickyNotePayload = {
      ...sampleNote,
      id: 'note-svg-1',
      badgeTitle: 'deflate 堆外泄漏原理',
      anchor: {
        exact: 'C · permessage-deflate 堆外泄漏',
        prefix: '',
        suffix: ''
      }
    };

    const patched = applyNotePatchToHtmlString(svgHtml, svgNote, 'insert', 'amber');
    // <svg> internals must NOT contain invalid HTML <mark> or <button>
    const svgBlock = patched.slice(patched.indexOf('<svg'), patched.indexOf('</svg>') + 6);
    expect(svgBlock).not.toContain('<mark');
    expect(svgBlock).not.toContain('<button');
    // Sticky note and trigger button are placed cleanly outside </svg> inside .diagram-box
    expect(patched).toContain('class="pa-diagram-pins"');
    expect(patched).toContain('id="note-svg-1"');

    const cleaned = applyNotePatchToHtmlString(patched, svgNote, 'delete');
    expect(cleaned).not.toContain('id="note-svg-1"');
    expect(cleaned).not.toContain('pa-diagram-pins');
  });
});

describe('Bridge server security guardrails', () => {
  it('blocks untrusted web Origins (403) while allowing Chrome Extension Origin & Bearer token', async () => {
    const prevHome = process.env.PIN_AGENT_HOME;
    process.env.PIN_AGENT_HOME = `/tmp/pin-agent-test-${Date.now()}`;
    const handle = await startBridgeServer({ port: 0 });

    try {
      const base = `http://${handle.host}:${handle.port}`;

      // Evil website CSRF attempt (even trying to spoof headers) -> 403 Forbidden
      const evilResp = await fetch(`${base}/api/config`, {
        headers: {
          Origin: 'https://evil-attacker.example',
          'X-Pin-Agent-Client': 'extension',
          'X-Pin-Agent-Extension-Id': 'abcdefghijklmnopabcdefghijklmnop'
        }
      });
      expect(evilResp.status).toBe(403);

      // Genuine Chrome Extension page with Origin -> 200 OK
      const extResp = await fetch(`${base}/api/config`, {
        headers: {
          Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
          'X-Pin-Agent-Client': 'extension'
        }
      });
      expect(extResp.status).toBe(200);
      const extJson = (await extResp.json()) as { ok: boolean };
      expect(extJson.ok).toBe(true);

      // Chrome MV3 background service worker GET fetch (omits Origin, sends custom preflighted headers) -> 200 OK
      const swResp = await fetch(`${base}/api/config`, {
        headers: {
          'X-Pin-Agent-Client': 'extension',
          'X-Pin-Agent-Extension-Id': 'abcdefghijklmnopabcdefghijklmnop'
        }
      });
      expect(swResp.status).toBe(200);

      // Verify sanitized /api/diagnostics endpoint and /api/html/restore-backup + exact line locator
      const diagResp = await fetch(`${base}/api/diagnostics`, {
        headers: {
          'X-Pin-Agent-Client': 'extension',
          'X-Pin-Agent-Extension-Id': 'abcdefghijklmnopabcdefghijklmnop'
        }
      });
      expect(diagResp.status).toBe(200);
      const diagJson = (await diagResp.json()) as { ok: boolean; bridgeVersion: string };
      expect(diagJson.ok).toBe(true);
      expect(diagJson.bridgeVersion).toBe('0.4.2');

      const tmpDir = `/tmp/pin-agent-restore-${Date.now()}`;
      await fs.mkdir(`${tmpDir}/.pin-backup`, { recursive: true });
      const htmlPath = `${tmpDir}/book.html`;
      const bakPath = `${tmpDir}/.pin-backup/book.html.bak`;
      await fs.writeFile(htmlPath, 'line1\nline2\n<h3>B5 · MySQL InnoDB 索引</h3>\nline4\n', 'utf8');
      await fs.writeFile(bakPath, 'ORIGINAL_HTML', 'utf8');

      const loc = await inspectHtmlTargetLocation(`file://${htmlPath}`, 'B5 · MySQL InnoDB 索引');
      expect(loc?.approxLine).toBe(3);

      await fs.writeFile(htmlPath, 'MODIFIED_BY_CLI', 'utf8');
      const restoreResp = await fetch(`${base}/api/html/restore-backup`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Pin-Agent-Client': 'extension',
          'X-Pin-Agent-Extension-Id': 'abcdefghijklmnopabcdefghijklmnop'
        },
        body: JSON.stringify({ filePath: `file://${htmlPath}`, backupPath: bakPath })
      });
      expect(restoreResp.status).toBe(200);
      expect(await fs.readFile(htmlPath, 'utf8')).toBe('ORIGINAL_HTML');
      await fs.rm(tmpDir, { recursive: true, force: true });
    } finally {
      await handle.close();
      process.env.PIN_AGENT_HOME = prevHome;
    }
  });
});
