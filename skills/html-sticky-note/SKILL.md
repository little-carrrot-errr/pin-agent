---
name: html-sticky-note
description: >-
  Verify facts against the local codebase and pin concise, high-density,
  self-contained sticky notes (.pa-note-ref + .pa-sticky-note) directly onto
  local HTML knowledge documents. Compatible with Antigravity (agy), Claude Code
  (cc), OpenCode, and Gemini CLI. Activate when the user asks to annotate an
  HTML page, add an inline 源码便签 / sticky note to an HTML section, or distill
  a Q&A into a PinAgent HTML card.
---

# HTML Sticky-Note Skill (`PinAgent` v0.6 Specification)

Use this skill whenever the user wants to **explain a concept from a local HTML page using real codebase facts** and **embed the explanation back into the `.html` file as an inline expandable sticky note** that works 100% offline on any cloud drive and integrates natively with the PinAgent browser extension.

## 1. Core Rules (Conciseness, Short Package+Class Paths & Safety)

1. **Concise & Direct High-Signal Writing (拒绝长篇废话)**:
   - Lead immediately with a 1-sentence intuition summary in `.sn-lead` (`💡 一句话破题：...`).
   - Keep `.pa-sticky-body` crisp and scannable: **2–4 short bullet points** (`1–2 lines` per `<li>`) or a compact comparison `<table class="sn-table">` / small `<pre class="sn-diagram">`. Never paste walls of prose or redundant filler.
2. **Short Package+Class+Line Citations — ZERO Machine-Local Absolute Paths!**:
   - **STRICTLY FORBIDDEN**: Never output machine-local absolute paths (`/Users/<user>/...`, `/home/<user>/...`, `C:\Users\...`) or `file:///...` URIs anywhere in chat replies, `.sticky-note-src`, `.sn-lead`, or `.pa-sticky-body`!
   - **Java / Kotlin / Scala**: Cite as **`shortPackage.ClassName:startLine-endLine`** (e.g., `gateway.config.AgentConnectWebSocketConfig:142-168` or `lifecycle.GatewayDrainLifecycle:405` — package + class + line is concise, unambiguous, and click-to-open in IntelliJ IDEA / VS Code!).
   - **Other Languages & Configs**: Cite short repo-relative `module/file.ext:line` (e.g., `starter/pom.xml:58-76`, `bridge/cli-runner.ts:210`).
   - Never fabricate file names or line numbers; verify against the actual repository first.
3. **Surgical Edits & Valid HTML5 Placement**:
   - Edit only the target anchor phrase and insert the sticky-note card at the end of the enclosing `<li>`, `<td>`, `<blockquote>`, `.qa-layer`, or **immediately after `</p>`** (never nest a `<div>` inside `<p>` or inside `<svg>`! For `<svg>` diagrams, mount `<div class="pa-diagram-pins">` + `<div class="sticky-note pa-sticky-note">` right after `</svg>` / `.diagram-scroll`).

## 2. Mandatory Interactive DOM Structure

Every sticky note MUST follow this exact attribute contract so expand (`📌`), collapse (`✕ 收起`), follow-up (`💬 追问`), IDE source jump (`.sticky-note-src`), and delete (`🗑️`) work both offline and with the PinAgent extension:

### A. Inline Trigger Anchor

- Must use class `pa-note-ref` (do **not** add legacy `note-ref`, which can collide with DIY page scripts and cause double-toggle bugs!) and `data-note="<unique-note-id>"` matching the card's `id`.

```html
<mark class="pa-highlight" data-note="note-pa-ws-humongous">256K chars 在 JVM UTF-16 布局下恰好超过 512KB</mark><button type="button" class="pa-note-ref" data-note="note-pa-ws-humongous" aria-expanded="false">📌 G1 Humongous 差16字节 <span class="note-arrow">▾</span></button>
```

### B. Expandable Sticky-Note Card

- Must include `class="sticky-note pa-sticky-note"`, matching `id="note-pa-..."`, and the **`hidden`** attribute (collapsed by default).
- Store only logical repo alias in `data-repo="<repo-alias>"` (never absolute local path).

```html
<div class="sticky-note pa-sticky-note" id="note-pa-ws-humongous" data-pa-theme="amber" data-agent="agy" data-repo="agent-connect" hidden>
  <div class="sticky-note-head">
    <div class="sticky-note-title">📌 为什么 256K chars 接收缓冲会差 16 字节踩进 G1 Humongous？ <span class="sticky-note-src">gateway.config.AgentConnectWebSocketConfig:142-168</span></div>
    <div class="pa-sticky-actions">
      <button type="button" class="pa-sticky-btn pa-btn-followup pa-ext-only" title="恢复原 CLI 会话继续追问">💬 追问</button>
      <button type="button" class="pa-sticky-btn pa-btn-delete pa-ext-only" title="从 HTML 中移除此便签">🗑️</button>
      <button type="button" class="sticky-note-close">✕ 收起</button>
    </div>
  </div>
  <div class="sn-lead">💡 一句话破题：<code>char[262144]</code> 占 <code>524,288B</code> 数据 + <code>16B</code> 数组对象头 = <code>524,304B</code>，刚好越过 1MB G1 Region 的 50%（<code>524,288B</code>）红线。</div>
  <div class="pa-sticky-body">
    <ul>
      <li><strong>碎片代价</strong>：每个活跃连接独占整块 1MB Humongous Region，剩余近 500KB 无法分配其他对象，且仅 Mixed/Full GC 可回收。</li>
      <li><strong>修复方案</strong>：上限下调至 <code>240K chars</code>（<code>480KB &lt; 512KB</code>）退回普通 Eden 区，闲置二进制缓冲压至 <code>8KB</code>。</li>
    </ul>
  </div>
</div>
```

## 3. Guaranteeing Self-Contained Offline Runtime (`pin-agent-runtime-script`)

A `.pa-sticky-note` card requires `<style id="pin-agent-runtime-style">` in `<head>` and `<script id="pin-agent-runtime-script">` before `</body>` so expand/collapse and the floating `🗂️ 便签` TOC dock work 100% standalone even without the Chrome extension:

- **Preferred (Automatic via Local PinAgent Bridge)**:
  If PinAgent Bridge is running on `http://127.0.0.1:17321`, save or delete notes via `POST /api/html/save` using the local token at `~/.pin-agent/token` — it performs surgical `TextQuoteAnchor` patching, `.pin-backup/` snapshotting, path sanitization, and runtime injection automatically:
  ```bash
  TOKEN="$(cat ~/.pin-agent/token)"
  curl -fsS -X POST http://127.0.0.1:17321/api/html/save \
    -H "Authorization: Bearer $TOKEN" \
    -H "Content-Type: application/json" \
    -d '{"filePath":"/abs/path/to/page.html","mode":"insert","note":{...}}'
  ```
- **When Editing HTML Directly (`edit_file`)**:
  Check whether `id="pin-agent-runtime-style"` and `id="pin-agent-runtime-script"` already exist in the `.html` file. If missing, ensure capture-phase click delegation for `.pa-note-ref[data-note]` and `.pa-sticky-note .sticky-note-close` (plus `.pa-sticky-note[hidden] { display: none !important; }`) is injected before `</head>` / `</body>` so clicking `📌` and `✕ 收起` works immediately offline!
