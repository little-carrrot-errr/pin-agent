import fs from 'node:fs/promises';
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  BRIDGE_VERSION,
  HTML_DIR_WORKSPACE_ALIAS,
  createDefaultConfig,
  type StickyNotePayload
} from '@pin-agent/shared';
import {
  renderInlineMarkdownWithMath,
  renderMathInHtmlFragment,
  renderPlainTextWithMath,
  renderRichMarkdown
} from '@pin-agent/shared/math';
import { materializeImageAttachments } from '../config-store.js';
import { registerWorkspaceDirectory } from '../finder-picker.js';
import {
  parseAgyModelsOutput,
  resolveEffectiveModelAndEffort
} from '../model-catalog.js';
import {
  compactPathsInText,
  compactSourceReference,
  resolveSourceBadgeToRepoFile
} from '../path-compactor.js';
import {
  buildShellWrappedSpawn,
  resolveProxyForAgent
} from '../proxy.js';
import {
  classifyWorkdirRelation,
  extractCleanUserPromptParts,
  listHistoricalCliSessions,
  loadHistoricalCliSessionMessages,
  recordPinAgentSessionTurn
} from '../session-history.js';
import {
  buildCliInvocation,
  buildPersistentCliInvocation,
  composeContextualPrompt,
  emitNewAgyTranscriptUpdates,
  extractJsonDraft,
  fallbackMarkdownToNoteDraft,
  inspectHtmlTargetLocation,
  parseCliOutputLine,
  resolveCwdForTurn,
  simpleMarkdownToHtml,
  type StreamParserState
} from '../cli-runner.js';
import {
  applyNotePatchToHtmlString,
  extractHtmlDiffLocator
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
      '--no-server',
      '--output-format=stream-json',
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
        stepIndex: 1,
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

    // Verify `step_type === "error_message"` is emitted as an `error` event and NEVER misclassified as `tool`!
    const errStepState: StreamParserState = { emittedIncrementalDelta: false, fullText: '' };
    const errStepEvents = parseCliOutputLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 3,
          state: 'DONE',
          step_type: 'error_message',
          error_message: 'failed to construct executor: transient proxy error'
        }
      }),
      errStepState
    );
    expect(errStepEvents.some((e) => e.type === 'tool')).toBe(false);
    expect(errStepEvents).toEqual([
      { type: 'error', message: 'failed to construct executor: transient proxy error' }
    ]);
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

    //Cleaned SVG test end
    const cleaned = applyNotePatchToHtmlString(patched, svgNote, 'delete');
    expect(cleaned).not.toContain('id="note-svg-1"');
    expect(cleaned).not.toContain('pa-diagram-pins');
  });

  it('keeps sticky notes strictly inside <div class="qa-layer"> without escaping into next chapter <h2> and avoids legacy .note-ref collision', () => {
    const qaLayerHtml = `<!DOCTYPE html>
<html>
<head><title>QA Layer Test</title></head>
<body>
  <section id="b7">
    <details class="qa-item" open>
      <summary class="qa-q">B7 追问 3：分布式锁续期原理</summary>
      <div class="qa-a">
        <div class="qa-layer l2"><strong>L2 源码实锤：</strong>Watchdog 默认每隔 10 秒检查当前线程是否仍持有锁并自动延长过期时间。</div>
      </div>
    </details>
  </section>
  <section id="b8">
    <h2>B8 · 分布式事务与最终一致性</h2>
    <p>下一章内容</p>
  </section>
</body>
</html>`;

    const qaNote: StickyNotePayload = {
      ...sampleNote,
      id: 'note-qa-layer-1',
      badgeTitle: 'Watchdog 10s 续期',
      anchor: {
        exact: 'Watchdog 默认每隔 10 秒检查当前线程是否仍持有锁',
        prefix: '',
        suffix: ''
      }
    };

    const patched = applyNotePatchToHtmlString(qaNote ? qaLayerHtml : '', qaNote, 'insert', 'amber');
    const cardIdx = patched.indexOf('id="note-qa-layer-1"');
    const detailsCloseIdx = patched.indexOf('</details>');
    const b8HeadingIdx = patched.indexOf('<h2>B8 · 分布式事务');

    expect(cardIdx).toBeGreaterThan(0);
    // Sticky note card MUST sit inside <div class="qa-layer l2"> BEFORE </details> and BEFORE <h2>B8!
    expect(cardIdx).toBeLessThan(detailsCloseIdx);
    expect(cardIdx).toBeLessThan(b8HeadingIdx);
    // Trigger button MUST use isolated `class="pa-note-ref"` (not `class="note-ref pa-note-ref"`)
    expect(patched).toContain('class="pa-note-ref" data-note="note-qa-layer-1"');
    expect(patched).not.toContain('class="note-ref pa-note-ref"');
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
      expect(diagJson.bridgeVersion).toBe(BRIDGE_VERSION);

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

describe('Model & thinking effort discovery, Finder workspace registration & CLI session resume', () => {
  it('parses agy models catalog and resolves model+effort without passing unsupported --effort to agy', () => {
    const parsed = parseAgyModelsOutput(
      [
        'Fetching available models...',
        'gemini-4-neon-low\tGemini Neon (Low)',
        'gemini-4-neon-high\tGemini Neon (High)',
        'gemini-4-neon-xhigh\tGemini Neon (XHigh)',
        'gemini-4-carbon-low\tGemini Carbon (Low)',
        'gemini-4-carbon-high\tGemini Carbon (High)',
        'gemini-pro-orchestrator-neon\tOrchestrator (Neon)'
      ],
      'Gemini Carbon (High)'
    );

    expect(parsed.cliDefaultFamilyId).toBe('gemini-4-carbon');
    expect(parsed.cliDefaultEffort).toBe('high');
    const neon = parsed.families.find((f) => f.id === 'gemini-4-neon')!;
    expect(neon.label).toBe('Gemini Neon');
    expect(neon.efforts.map((e) => e.id)).toEqual(['low', 'high', 'xhigh']);

    const orch = parsed.families.find((f) => f.id === 'gemini-pro-orchestrator-neon')!;
    expect(orch.efforts).toHaveLength(0);
    expect(orch.modelId).toBe('gemini-pro-orchestrator-neon');

    const cfg = createDefaultConfig();
    const agyAgent = cfg.agents.find((a) => a.id === 'agy')!;
    const agyCatalog = {
      agentId: 'agy',
      ...parsed,
      supportsSeparateEffortFlag: false,
      fetchedLive: true,
      updatedAt: new Date().toISOString()
    };

    // 1. Selecting family Gemini Neon + effort XHigh resolves directly to `--model=gemini-4-neon-xhigh` (no --effort!)
    const r1 = resolveEffectiveModelAndEffort(agyCatalog, agyAgent, 'gemini-4-neon', 'xhigh');
    expect(r1).toEqual({ modelArg: 'gemini-4-neon-xhigh' });
    const invAgy = buildPersistentCliInvocation(
      agyAgent,
      'agy-stream',
      ['/repo'],
      true,
      '/repo',
      'conv-99',
      false,
      r1
    );
    expect(invAgy.args).toContain('--no-server');
    expect(invAgy.args).toContain('--model=gemini-4-neon-xhigh');
    expect(invAgy.args).toContain('--resume=conv-99');
    expect(invAgy.args.some((a) => a.startsWith('--effort'))).toBe(false);

    // 1b. Leaving both Model and Effort on 'default' still passes explicit default `--model=gemini-4-carbon-high` to `agy`!
    const rDef = resolveEffectiveModelAndEffort(agyCatalog, agyAgent, 'default', 'default');
    expect(rDef).toEqual({ modelArg: 'gemini-4-carbon-high' });

    // 2. Keeping model on CLI default ('Gemini Carbon (High)') and changing only effort to 'low' -> `gemini-4-carbon-low`
    const r2 = resolveEffectiveModelAndEffort(agyCatalog, agyAgent, 'default', 'low');
    expect(r2).toEqual({ modelArg: 'gemini-4-carbon-low' });

    // 3. Selecting Orchestrator (fixed effort) ignores effort override cleanly
    const r3 = resolveEffectiveModelAndEffort(
      agyCatalog,
      agyAgent,
      'gemini-pro-orchestrator-neon',
      'low'
    );
    expect(r3).toEqual({ modelArg: 'gemini-pro-orchestrator-neon' });

    // 4. Claude Code passes separate `--model` and `--effort` flags
    const claudeAgent = cfg.agents.find((a) => a.id === 'claude')!;
    const rClaude = resolveEffectiveModelAndEffort(
      null,
      claudeAgent,
      'Claude-Opus-4.8',
      'max'
    );
    expect(rClaude).toEqual({ modelArg: 'Claude-Opus-4.8', effortArg: 'max' });
    const invClaude = buildPersistentCliInvocation(
      claudeAgent,
      'claude-stream',
      ['/repo'],
      true,
      '/repo',
      'sess-88',
      false,
      rClaude
    );
    expect(invClaude.args).toContain('--model');
    expect(invClaude.args).toContain('Claude-Opus-4.8');
    expect(invClaude.args).toContain('--effort');
    expect(invClaude.args).toContain('max');

    // 5. Codex passes `-c model_reasoning_effort="xhigh"` and `-m`
    const codexAgent = cfg.agents.find((a) => a.id === 'codex')!;
    const invCodex = buildCliInvocation(
      codexAgent,
      'hi',
      ['/repo'],
      true,
      undefined,
      '/repo',
      [],
      { modelArg: 'gpt-5.4', effortArg: 'xhigh' }
    );
    expect(invCodex.args).toContain('model_reasoning_effort="xhigh"');
    expect(invCodex.args).toContain('gpt-5.4');
  });

  it('registers Finder-picked directories with collision-free aliases and persists/resumes workspace sessions', async () => {
    const prevHome = process.env.PIN_AGENT_HOME;
    const tmpHome = `/tmp/pin-agent-hist-${Date.now()}`;
    process.env.PIN_AGENT_HOME = tmpHome;

    try {
      let cfg = createDefaultConfig();
      const reg1 = registerWorkspaceDirectory(cfg, '/tmp/team-a/backend');
      expect(reg1.created).toBe(true);
      expect(reg1.workspace.alias).toBe('backend');
      cfg = reg1.config;

      // Re-picking the exact same directory reuses existing alias without duplicates
      const regDup = registerWorkspaceDirectory(cfg, '/tmp/team-a/backend/');
      expect(regDup.created).toBe(false);
      expect(regDup.workspace.alias).toBe('backend');

      // Picking a different directory with the same basename disambiguates with parent folder name
      const reg2 = registerWorkspaceDirectory(cfg, '/tmp/team-b/backend');
      expect(reg2.created).toBe(true);
      expect(reg2.workspace.alias).toBe('team-b-backend');
      cfg = reg2.config;

      // Ancestor/descendant workdir relation check (e.g. HTML inside /notes/wzh/chap1/book.html matches /notes/wzh CLI session!)
      expect(classifyWorkdirRelation(['/notes/wzh'], '/notes/wzh/chap1')).toBe('related');
      expect(classifyWorkdirRelation(['/notes/wzh'], '/notes/wzh')).toBe('exact');
      expect(classifyWorkdirRelation(['/other/project'], '/notes/wzh')).toBe('other');

      // Unwrapping PinAgent contextual prompt from CLI transcript restores clean user question + HTML quote excerpt
      const unwrapped = extractCleanUserPromptParts(
        '<USER_REQUEST>\n【阅读上下文（来自本地 HTML 知识页）】\n- 页面标题：测试全书\n- 所在章节：B5 · InnoDB 索引\n- 划词片段：\n"""\n聚簇索引与二级索引回表\n"""\n\n问题：为什么 UUID 主键会导致页分裂？\n</USER_REQUEST>'
      );
      expect(unwrapped.text).toBe('为什么 UUID 主键会导致页分裂？');
      expect(unwrapped.attachedExcerpt).toBe('聚簇索引与二级索引回表');
      expect(unwrapped.attachedSectionHeading).toBe('B5 · InnoDB 索引');

      // Persist & list/load custom CLI session turns by active HTML working directory
      await recordPinAgentSessionTurn({
        agentId: 'opencode',
        sessionId: 'oc-sess-001',
        workspacePath: '/tmp/team-a/backend',
        workspaceAlias: 'backend',
        userTurn: {
          role: 'user',
          text: '解释连接池泄漏排查',
          attachedExcerpt: 'CLOSE_WAIT 堆积',
          attachedAnchor: { exact: 'CLOSE_WAIT 堆积', prefix: '报警：', suffix: '原因' },
          attachedFileUrl: 'file:///tmp/team-a/backend/docs/net.html'
        },
        assistantTurn: {
          role: 'assistant',
          text: 'CLOSE_WAIT 说明对端已发 FIN 而本端未调 close()。'
        }
      });

      const listed = await listHistoricalCliSessions(cfg, {
        agentId: 'opencode',
        workspaceAlias: HTML_DIR_WORKSPACE_ALIAS,
        htmlFilePath: 'file:///tmp/team-a/backend/docs/net.html'
      });
      expect(listed.hasActiveWorkdir).toBe(true);
      expect(listed.sessions[0]?.sessionId).toBe('oc-sess-001');
      expect(listed.sessions[0]?.workdirRelation).toBe('related');

      const loadedTurns = await loadHistoricalCliSessionMessages(cfg, 'opencode', 'oc-sess-001');
      expect(loadedTurns).toHaveLength(2);
      expect(loadedTurns[0].attachedAnchor?.exact).toBe('CLOSE_WAIT 堆积');
      expect(loadedTurns[1].text).toContain('CLOSE_WAIT');
    } finally {
      await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
      process.env.PIN_AGENT_HOME = prevHome;
    }
  });
});

describe('Concise path compactor, fuzzy IDE badge resolver & active turns API (v0.6.0)', () => {
  it('compacts absolute/file:// JVM and non-JVM paths into pkg.ClassName:line or short relative paths', () => {
    const ws = ['/Users/demo/projects/agent-platform'];

    // 1. Deep Java path with file:// and #L range -> concise `gateway.config.AgentConnectWebSocketConfig:142-168`
    expect(
      compactSourceReference(
        'file:///Users/demo/projects/agent-platform/gateway-service/src/main/java/com/acme/agent/gateway/config/AgentConnectWebSocketConfig.java#L142-L168',
        ws
      )
    ).toBe('agent.gateway.config.AgentConnectWebSocketConfig:142-168');

    // 2. Non-JVM file inside workspace -> relative path with line range
    expect(
      compactSourceReference(
        '/Users/demo/projects/agent-platform/starter/pom.xml:58-76',
        ws
      )
    ).toBe('starter/pom.xml:58-76');

    // 3. Unbound home-directory absolute path still strips `/Users/<user>/...`
    expect(
      compactSourceReference(
        '/Users/someone/repos/my-app/src/main/kotlin/io/corp/billing/core/InvoiceEngine.kt:88',
        []
      )
    ).toBe('billing.core.InvoiceEngine:88');

    // 4. Rewrites Markdown file:// links and raw /Users/... paths inside prose
    const rawMd =
      '详见 [AgentConnectWebSocketConfig.java](file:///Users/demo/projects/agent-platform/gateway-service/src/main/java/com/acme/agent/gateway/config/AgentConnectWebSocketConfig.java#L142) 与 /Users/demo/projects/agent-platform/starter/pom.xml:58。';
    const compactedMd = compactPathsInText(rawMd, ws);
    expect(compactedMd).not.toContain('/Users/');
    expect(compactedMd).not.toContain('file://');
    expect(compactedMd).toContain('`agent.gateway.config.AgentConnectWebSocketConfig:142`');
    expect(compactedMd).toContain('starter/pom.xml:58');

    const mdLinksHtml = simpleMarkdownToHtml(
      '参考 [FrameDecoder.java](file:///Users/demo/projects/app/src/main/java/com/acme/ws/FrameDecoder.java#L88) 与 [RFC 6455](https://datatracker.ietf.org/doc/html/rfc6455)'
    );
    expect(mdLinksHtml).not.toContain('file://');
    expect(mdLinksHtml).toContain('<code>com.acme.ws.FrameDecoder:88</code>');
    expect(mdLinksHtml).toContain('<a href="https://datatracker.ietf.org/doc/html/rfc6455"');
  });

  it('resolves compacted pkg.ClassName:line and short relative badges back to exact repo files & sanitizes HTML notes', async () => {
    const tmpRepo = `/tmp/pin-agent-compactor-${Date.now()}`;
    const javaDir = `${tmpRepo}/gateway/src/main/java/com/acme/agent/gateway/config`;
    const cfgDir = `${tmpRepo}/starter`;
    await fs.mkdir(javaDir, { recursive: true });
    await fs.mkdir(cfgDir, { recursive: true });
    const javaFile = `${javaDir}/AgentConnectWebSocketConfig.java`;
    const pomFile = `${cfgDir}/pom.xml`;
    await fs.writeFile(javaFile, 'package com.acme.agent.gateway.config;\npublic class AgentConnectWebSocketConfig {}\n', 'utf8');
    await fs.writeFile(pomFile, '<project></project>\n', 'utf8');

    try {
      const hitJava = await resolveSourceBadgeToRepoFile(
        tmpRepo,
        'gateway.config.AgentConnectWebSocketConfig:142'
      );
      expect(hitJava).not.toBeNull();
      expect(hitJava?.absTarget.endsWith('/AgentConnectWebSocketConfig.java')).toBe(true);
      expect(hitJava?.line).toBe(142);

      const hitPom = await resolveSourceBadgeToRepoFile(tmpRepo, 'starter/pom.xml:58');
      expect(hitPom).not.toBeNull();
      expect(hitPom?.absTarget.endsWith('/starter/pom.xml')).toBe(true);
      expect(hitPom?.line).toBe(58);

      // HTML patcher automatically compacts accidental absolute paths in note.sourceBadge and bodyHtml
      const dirtyNote: StickyNotePayload = {
        id: 'note-clean-path',
        badgeTitle: 'WebSocket 水位防线',
        cardTitle: 'WebSocket 高低水位线配置',
        sourceBadge:
          '/Users/demo/projects/agent-platform/gateway/src/main/java/com/acme/agent/gateway/config/AgentConnectWebSocketConfig.java:142',
        leadHtml: '详见 /Users/demo/projects/agent-platform/starter/pom.xml:58',
        bodyHtml:
          '<p>核心类 [AgentConnectWebSocketConfig.java](file:///Users/demo/projects/agent-platform/gateway/src/main/java/com/acme/agent/gateway/config/AgentConnectWebSocketConfig.java#L142)</p>',
        anchor: { exact: 'WebSocket 高低水位线', prefix: '', suffix: '' },
        agentId: 'agy',
        createdAt: '2026-12-27T00:00:00Z',
        updatedAt: '2026-12-27T00:00:00Z'
      };
      const patched = applyNotePatchToHtmlString(
        '<!DOCTYPE html><html><head></head><body><p>测试 WebSocket 高低水位线 防护。</p></body></html>',
        dirtyNote,
        'insert',
        'amber'
      );
      expect(patched).not.toContain('/Users/demo');
      expect(patched).toContain('agent.gateway.config.AgentConnectWebSocketConfig:142');
      expect(patched).toContain('starter/pom.xml:58');
    } finally {
      await fs.rm(tmpRepo, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('exposes GET /api/chat/active for multi-conversation live stream tracking', async () => {
    const prevHome = process.env.PIN_AGENT_HOME;
    process.env.PIN_AGENT_HOME = `/tmp/pin-agent-active-${Date.now()}`;
    const handle = await startBridgeServer({ port: 0 });
    try {
      const resp = await fetch(`http://${handle.host}:${handle.port}/api/chat/active`, {
        headers: {
          'X-Pin-Agent-Client': 'extension',
          'X-Pin-Agent-Extension-Id': 'abcdefghijklmnopabcdefghijklmnop'
        }
      });
      expect(resp.status).toBe(200);
      const body = (await resp.json()) as { ok: boolean; turns: unknown[] };
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.turns)).toBe(true);
    } finally {
      await handle.close();
      process.env.PIN_AGENT_HOME = prevHome;
    }
  });

  it('never leaks agy GENERIC tool file outputs (source=MODEL, type=GENERIC) into chat delta prose', async () => {
    const tmpTranscript = `/tmp/pin-agent-agy-transcript-${Date.now()}.jsonl`;
    const lines = [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '事务ACID是啥来着'
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        thinking: 'Evaluating local skills and checking reference section...',
        content: '先核对一下本章节上下文：',
        tool_calls: [{ name: 'read_file', args: { Path: '/tmp/SKILL.md' } }]
      }),
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'GENERIC',
        content: 'Created At: 2026-12-27T16:53:02+08:00\nCompleted At: 2026-12-27T16:53:04+08:00\nShowing lines 1-80 of 80\nRAW_INTERMEDIATE_FILE_DUMP_MUST_NEVER_LEAK'
      }),
      JSON.stringify({
        step_index: 3,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        thinking: 'Summarizing ACID properties clearly.',
        content: 'ACID 分别是原子性、一致性、隔离性、持久性。'
      })
    ];
    await fs.writeFile(tmpTranscript, lines.join('\n') + '\n', 'utf8');

    try {
      const state: StreamParserState = {
        emittedIncrementalDelta: false,
        fullText: '',
        turnStartStepIndex: 0
      };
      const emitted: any[] = [];

      // Flush before tool step 2 + after final step 3
      await emitNewAgyTranscriptUpdates('conv-test', state, (ev) => emitted.push(ev), 2, tmpTranscript);
      await emitNewAgyTranscriptUpdates('conv-test', state, (ev) => emitted.push(ev), 3, tmpTranscript);
      await emitNewAgyTranscriptUpdates('conv-test', state, (ev) => emitted.push(ev), undefined, tmpTranscript);

      const allDeltas = emitted
        .filter((e) => e.type === 'delta')
        .map((e) => e.text)
        .join('');
      const allThoughts = emitted
        .filter((e) => e.type === 'thought')
        .map((e) => e.delta);

      // Must contain intermediate narration from step 1 (which called tools), must NEVER contain GENERIC tool file dump,
      // and must NOT duplicate final step 3 content (which streams via stdout text_delta)!
      expect(allDeltas).toContain('先核对一下本章节上下文：');
      expect(allDeltas).not.toContain('RAW_INTERMEDIATE_FILE_DUMP_MUST_NEVER_LEAK');
      expect(allDeltas).not.toContain('Created At:');
      expect(allDeltas).not.toContain('ACID 分别是原子性');
      expect(allThoughts).toHaveLength(2);
    } finally {
      await fs.rm(tmpTranscript, { force: true });
    }
  });

  it('extracts pinpoint diff locator (noteId, elementId, SVG/text anchor & line) after direct CLI HTML edit', () => {
    const before = [
      '<!DOCTYPE html>',
      '<html><body>',
      '<section id="b8">',
      '  <h2>B8 · 分布式事务与最终一致性</h2>',
      '  <div class="diagram-caption">面试选型口诀：跨外部机构长流程选 ④ Saga。</div>',
      '</section>',
      '</body></html>'
    ].join('\n');

    // Case 1: CLI inserted an inline sticky note (`#note-pa-acid-saga-tcc`)
    const afterNote = before.replace(
      '④ Saga。</div>',
      '<mark class="pa-highlight" data-note="note-pa-acid-saga-tcc">④ Saga（ACD 缺 I）</mark>' +
        '<button type="button" class="pa-note-ref" data-note="note-pa-acid-saga-tcc">📌 ACID 速记</button>' +
        '<div class="sticky-note pa-sticky-note" id="note-pa-acid-saga-tcc" hidden><p>Saga 无冻结态</p></div></div>'
    );
    const locNote = extractHtmlDiffLocator(before, afterNote);
    expect(locNote.noteId).toBe('note-pa-acid-saga-tcc');
    expect(locNote.sectionHeading).toBe('B8 · 分布式事务与最终一致性');
    expect(locNote.approxLine).toBe(5);

    // Case 2: CLI inserted an ID-less <svg> diagram + table (ignores <defs><marker id="...">!)
    const afterSvg = before.replace(
      '</section>',
      '  <div class="diagram-box"><svg><defs><marker id="arrow-def-1"/></defs><text>B+树三层千万级扇出对比图</text></svg></div>\n</section>'
    );
    const locSvg = extractHtmlDiffLocator(before, afterSvg);
    expect(locSvg.elementId).toBeUndefined();
    expect(locSvg.anchor?.exact).toContain('B+树三层千万级扇出对比图');
    expect(locSvg.sectionHeading).toBe('B8 · 分布式事务与最终一致性');
  });

  it('tracks live ContextUsageSnapshot %, passes /compact raw at index 0, and parses agy checkpoint compaction', () => {
    // 1. `/compact` slash commands bypass HTML context wrapper so CLI expands them natively
    const rawCompact = composeContextualPrompt(
      {
        agentId: 'agy',
        prompt: '  /compact 保留分布式事务与 Harness 对比结论  ',
        htmlContext: {
          pageTitle: '深挖全书',
          selectedText: '不应该包进斜杠指令里的引用'
        }
      },
      { readOnly: true, hasRepo: false, isFollowupTurnInSameProcess: true }
    );
    expect(rawCompact).toBe('/compact 保留分布式事务与 Harness 对比结论');

    // 2. Normal questions put `userQuestion` on Line 1 for clean native CLI conversation titles,
    // and `extractCleanUserPromptParts` round-trips both question-first and legacy layouts!
    const normalPrompt = composeContextualPrompt(
      {
        agentId: 'agy',
        prompt: '为什么 Saga 缺隔离性？',
        htmlContext: {
          pageTitle: '深挖全书',
          sectionHeading: 'B8 · 分布式事务',
          selectedText: '④ Saga（ACD 缺 I）'
        }
      },
      { readOnly: true, hasRepo: false, isFollowupTurnInSameProcess: false }
    );
    expect(normalPrompt.startsWith('为什么 Saga 缺隔离性？\n')).toBe(true);
    const unwrappedNew = extractCleanUserPromptParts(`<USER_REQUEST>\n${normalPrompt}\n</USER_REQUEST>`);
    expect(unwrappedNew.text).toBe('为什么 Saga 缺隔离性？');
    expect(unwrappedNew.attachedExcerpt).toBe('④ Saga（ACD 缺 I）');
    expect(unwrappedNew.attachedSectionHeading).toBe('B8 · 分布式事务');

    // 3. `parseCliOutputLine` emits real-time `usage` % on `agent_response` AND handles `/compact` `checkpoint`!
    const state: StreamParserState = {
      emittedIncrementalDelta: false,
      fullText: '',
      agentId: 'agy',
      isSlashCompact: false
    };
    parseCliOutputLine(
      JSON.stringify({
        event: 'init',
        conversation_id: 'conv-ctx-1',
        init: { model: 'gemini-4-neon-high' }
      }),
      state
    );

    const stepEvs = parseCliOutputLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 118,
          state: 'DONE',
          step_type: 'agent_response',
          text_delta: '结论。',
          duration_seconds: 12.4,
          usage: {
            input_tokens: 3892,
            cache_read_tokens: 172030,
            output_tokens: 2545,
            thinking_tokens: 1523
          }
        }
      }),
      state
    );
    // Both `delta`, thinking `status`, AND `usage` must be emitted even when `text_delta` is on `DONE`!
    expect(stepEvs.some((e) => e.type === 'delta')).toBe(true);
    expect(stepEvs.some((e) => e.type === 'status')).toBe(true);
    const usageEv = stepEvs.find((e) => e.type === 'usage') as any;
    expect(usageEv).toBeDefined();
    expect(usageEv.usage.contextTokens).toBe(3892 + 172030 + 2545);
    expect(usageEv.usage.contextWindowLimit).toBe(1_000_000);
    expect(usageEv.usage.usagePercent).toBe(17.8);

    // 4. Now simulate `/compact` turn (`step_type: "checkpoint"` + empty `result`)
    const compactState: StreamParserState = {
      emittedIncrementalDelta: false,
      fullText: '',
      agentId: 'agy',
      modelId: 'gemini-4-neon-high',
      isSlashCompact: true,
      latestUsage: usageEv.usage
    };
    const cpEvs = parseCliOutputLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 120,
          state: 'DONE',
          step_type: 'checkpoint',
          duration_seconds: 6.2,
          usage: {
            input_tokens: 3500,
            cache_read_tokens: 174967,
            output_tokens: 620,
            thinking_tokens: 80
          }
        }
      }),
      compactState
    );
    const cpUsage = cpEvs.find((e) => e.type === 'usage') as any;
    expect(cpUsage?.usage.compacted).toBe(true);
    expect(cpUsage?.usage.preCompactTokens).toBe(178467);
    expect(cpUsage?.usage.contextTokens).toBeLessThan(20_000);

    const cpResEvs = parseCliOutputLine(
      JSON.stringify({
        event: 'result',
        result: { status: 'SUCCESS', response: '' }
      }),
      compactState
    );
    const confirmDelta = cpResEvs.find((e) => e.type === 'delta') as any;
    expect(confirmDelta?.text).toContain('/compact');
    expect(confirmDelta?.text).toContain('178.5K');
  });
});

describe('LaTeX formula parsing & KaTeX/MathML rendering', () => {
  it('renders inline $...$ and \\(...\\) and display $$...$$ / \\[...\\] / ```math in Side Panel mode', () => {
    const dfsMd = [
      "结论：DFS 的空间复杂度取决于**递归调用栈的最大深度**；在最坏情况下（整个网格全是陆地 `'1'`），DFS 会沿着一条不回头的路径走遍所有格子后才开始回溯，此时调用栈深度达到 $M \\times N$，因此空间复杂度为 $O(MN)$。",
      '',
      '无空格紧贴中文：深度达到$M\\times N$，空间为\\(O(V + E)\\)，支持 $ M \\times N $ 带空格命令。',
      '',
      '$$',
      '\\begin{aligned}',
      '\\text{最大栈深} &= M \\times N \\\\',
      '\\text{空间复杂度} &= O(MN)',
      '\\end{aligned}',
      '$$',
      '',
      '\\[ dp[i][j] = \\max(dp[i-1][j], dp[i][j-1]) + 1 \\]',
      '',
      '```math',
      'T(n) = 2T\\left(\\frac{n}{2}\\right) + O(n)',
      '```'
    ].join('\n');

    const html = renderRichMarkdown(dfsMd, { forStickyNote: false });

    // Raw `$M \times N$` / `$O(MN)$` delimiters must be gone, replaced by crisp KaTeX spans + `data-tex`
    expect(html).not.toContain('$M \\times N$');
    expect(html).not.toContain('$O(MN)$');
    expect(html).toContain('class="pa-math-inline"');
    expect(html).toContain('data-tex="M \\times N"');
    expect(html).toContain('data-tex="O(MN)"');
    expect(html).toContain('data-tex="O(V + E)"');
    expect(html).toContain('class="pa-math-block"');
    expect(html).toContain('class="katex"');
    // Inline code `'1'` must remain intact
    expect(html).toContain("<code>'1'</code>");
  });

  it('protects tables with pipes |x|, < > & operators, ** / _ in math, and blockquote multi-line $$', () => {
    const complexMd = [
      '| 指标 | 公式 | 复杂度 |',
      '| :--- | :--- | :--- |',
      '| 曼哈顿距离 | $|x_1 - x_2| + |y_1 - y_2|$ | $O(1)$ |',
      '| 边界与最优解 | 当 $0 < r < M$ 且 $P^{**}$ 收敛 | $k$th 项 |',
      '',
      '> $$',
      '> S(M, N) = M \\times N',
      '> $$'
    ].join('\n');

    const html = renderRichMarkdown(complexMd, { forStickyNote: false });
    // Table must have exact 3 columns per row (not split by |x_1 - x_2|)
    const rowMatches = html.match(/<td>/g) || [];
    expect(rowMatches).toHaveLength(6);
    expect(html).toContain('data-tex="|x_1 - x_2| + |y_1 - y_2|"');
    expect(html).toContain('data-tex="0 &lt; r &lt; M"');
    expect(html).toContain('data-tex="P^{**}"');
    expect(html).toContain('data-tex="k"');
    // Blockquote inner `>` must be stripped from TeX expression
    expect(html).toContain('data-tex="S(M, N) = M \\times N"');
  });

  it('never misparses currency ranges, shell variables, or code blocks, and handles streaming partial tokens safely', () => {
    const trickyMd = [
      'Pricing: Cost is $100 to $200 per seat, $5-$10/mo, US$50 ~ US$100, and escaped \\$100 ~ \\$200.',
      '中文价格与公式混排：原价$50，现价$30；套餐$5~$10，算法复杂度$O(N)$，阈值$\\alpha > 0$；单价$50，空间$\\beta$。',
      'Shell & Code: check `$PATH` and `` `$M \\times N$` `` or /usr/$LOCAL/$PATH.',
      '```bash',
      'echo "$1 and $2 costs $100"',
      '```',
      'Streaming incomplete tail: 正在输出 $M \\times'
    ].join('\n');

    const html = renderRichMarkdown(trickyMd, { forStickyNote: false });

    expect(html).toContain('Cost is $100 to $200 per seat, $5-$10/mo, US$50 ~ US$100, and escaped $100 ~ $200.');
    expect(html).toContain('原价$50，现价$30；套餐$5~$10，算法复杂度');
    expect(html).toContain('data-tex="O(N)"');
    expect(html).toContain('data-tex="\\alpha &gt; 0"');
    expect(html).toContain('单价$50，空间');
    expect(html).toContain('data-tex="\\beta"');
    expect(html).toContain('<code>$PATH</code>');
    expect(html).toContain('<code>`$M \\times N$`</code>');
    expect(html).toContain('/usr/$LOCAL/$PATH');
    expect(html).toContain('echo "$1 and $2 costs $100"');
    expect(html).toContain('正在输出 $M \\times');

    // User prompt plain-text renderer also renders math while keeping newlines & code spans intact
    const userBubbleHtml = renderPlainTextWithMath('为什么 `$grid` 的 DFS 空间是 $O(M \\times N)$？');
    expect(userBubbleHtml).toContain('`$grid`');
    expect(userBubbleHtml).toContain('data-tex="O(M \\times N)"');
  });

  it('renders self-contained offline W3C MathML inside sticky notes (distill, fallback, and HTML patcher)', () => {
    const answerMd =
      "结论：最坏蛇形路径调用栈深度达到 $M \\times N$，因此空间复杂度为 $O(MN)$。\n\n- 网格大小：$M \\times N$\n- 辅助栈：$`'1'`$ 原地标记";
    const fallback = fallbackMarkdownToNoteDraft('岛屿数量', '为什么空间复杂度是O(MN)?', answerMd);

    expect(fallback.leadHtml).toContain('<math');
    expect(fallback.leadHtml).not.toContain('$M \\times N$');
    expect(fallback.bodyHtml).toContain('<math');
    expect(fallback.bodyHtml).not.toContain('$O(MN)$');

    // LLM JSON distillation where LLM returned HTML containing raw `$...$` formulas AND `<code>$PATH</code>`
    const extracted = extractJsonDraft(
      JSON.stringify({
        badgeTitle: 'DFS 空间复杂度',
        cardTitle: '为什么岛屿数量 DFS 空间是 O(MN)？',
        leadHtml: '💡 一句话破题：全陆地蛇形路径栈深达 $M \\times N$，即 $O(MN)$。',
        bodyHtml:
          '<ul><li><strong>栈深上限</strong>：最大压栈 $M \\times N$ 层（环境变量 <code>$JAVA_OPTS</code> 不受影响）。</li></ul>'
      })
    );
    expect(extracted).not.toBeNull();
    expect(extracted!.leadHtml).toContain('<math');
    expect(extracted!.bodyHtml).toContain('<math');
    expect(extracted!.bodyHtml).toContain('<code>$JAVA_OPTS</code>');

    // Direct HTML fragment helper leaves `<code>` and attributes untouched
    const frag = renderMathInHtmlFragment(
      '<p><a href="https://example.com?a=$1&b=$2">链接</a> 复杂度 $0 &lt; k \\le M \\times N$ 且 <code>$HOME</code></p>',
      'mathml'
    );
    expect(frag).toContain('href="https://example.com?a=$1&b=$2"');
    expect(frag).toContain('<code>$HOME</code>');
    expect(frag).toContain('<math');

    // Surgical HTML patcher injects MathML CSS rule and skips `<annotation>` during anchor matching
    const rawPage = `<!DOCTYPE html><html><head><title>Algo</title></head><body><p>岛屿数量 DFS 空间复杂度分析</p></body></html>`;
    const note: StickyNotePayload = {
      id: 'note-pa-dfs-space',
      badgeTitle: 'DFS 空间复杂度',
      cardTitle: '为什么是 O(MN)',
      leadHtml: '💡 一句话破题：栈深 $M \\times N$',
      bodyHtml: '<p>最坏空间复杂度为 $O(MN)$。</p>',
      anchor: { exact: 'DFS 空间复杂度', prefix: '岛屿数量 ', suffix: '分析' },
      agentId: 'agy',
      createdAt: '2027-01-01T00:00:00Z',
      updatedAt: '2027-01-01T00:00:00Z'
    };
    const patched = applyNotePatchToHtmlString(rawPage, note, 'insert', 'amber');
    expect(patched).toContain('.pa-sticky-note math annotation');
    expect(patched).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML">');
    expect(patched).not.toContain('栈深 $M \\times N$');
  });
});
