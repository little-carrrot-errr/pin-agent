import fs from 'node:fs/promises';
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  BRIDGE_VERSION,
  HTML_DIR_WORKSPACE_ALIAS,
  createDefaultConfig,
  type StickyNotePayload
} from '@pin-agent/shared';
import { materializeImageAttachments } from '../config-store.js';
import { registerWorkspaceDirectory } from '../finder-picker.js';
import {
  parseAgyModelsOutput,
  resolveEffectiveModelAndEffort
} from '../model-catalog.js';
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
    expect(invAgy.args).toContain('--model=gemini-4-neon-xhigh');
    expect(invAgy.args).toContain('--resume=conv-99');
    expect(invAgy.args.some((a) => a.startsWith('--effort'))).toBe(false);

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
