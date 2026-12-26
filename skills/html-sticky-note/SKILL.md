---
name: html-sticky-note
description: >-
  Verify facts against the local codebase and pin structured, self-contained
  sticky notes (.pa-note-ref + .pa-sticky-note) directly onto local HTML
  knowledge documents. Compatible with Antigravity (agy), Claude Code (cc),
  OpenCode, and Gemini CLI. Activate when the user asks to annotate an HTML
  page, add an inline源码便签/sticky note to an HTML section, or distill a Q&A
  into a PinAgent HTML card.
---

# HTML Sticky-Note Skill (`PinAgent` DOM Specification)

Use this skill whenever the user wants to **explain a concept from a local HTML page using real codebase facts** and **embed the explanation back into the `.html` file as an inline expandable sticky note** that works 100% offline on any cloud drive.

## 1. Core Principles

1. **Ground-Truth Codebase Verification First**:
   - Always search and read the actual source repository before drafting a note.
   - Cite exact relative `file/path:startLine-endLine` (and git commit hash if relevant) in `.sticky-note-src`. Never invent file names or line numbers.
2. **Privacy & Cloud-Drive Portability**:
   - **NEVER** write machine-local absolute paths (such as `/Users/<username>/...`), API keys, or proxy URLs into the `.html` file.
   - Use logical repository aliases in `data-repo="<repo-alias>"` and relative paths in `.sticky-note-src`.
3. **Surgical Edits Only**:
   - Never reformat or re-serialize the entire `.html` document. Edit only the target anchor sentence and insert the sticky-note card at the end of the enclosing block (`<li>`, `<td>`, `<blockquote>`) or immediately after `</p>`.

## 2. DOM Structure Specification

### A. Inline Trigger Anchor (inserted right after the target phrase)

```html
<mark class="pa-highlight" data-note="note-pa-example">target phrase in HTML</mark><button type="button" class="note-ref pa-note-ref" data-note="note-pa-example" aria-expanded="false">📌 14字以内短标题 <span class="note-arrow">▾</span></button>
```

### B. Expandable Sticky-Note Card

Place inside the enclosing `<li>...</li>` (before `</li>`), or immediately after `</p>` (never put a `<div>` inside `<p>`):

```html
<div class="sticky-note pa-sticky-note" id="note-pa-example" data-pa-theme="amber" data-agent="agy" data-repo="my-repo" hidden>
  <div class="sticky-note-head">
    <div class="sticky-note-title">📌 完整追问标题 <span class="sticky-note-src">module/File.java:42-68</span></div>
    <div class="pa-sticky-actions">
      <button type="button" class="pa-sticky-btn pa-btn-followup pa-ext-only">💬 追问</button>
      <button type="button" class="pa-sticky-btn pa-btn-delete pa-ext-only">🗑️</button>
      <button type="button" class="sticky-note-close">✕ 收起</button>
    </div>
  </div>
  <div class="sn-lead">💡 一句话破题：用直觉类比一句话点透底层本质。</div>
  <div class="pa-sticky-body">
    <p><strong>1. 核心机制拆解：</strong></p>
    <ul>
      <li>要点一（结合真实源码字段与配置值）</li>
      <li>要点二（边界条件与防坑细节）</li>
    </ul>
    <pre class="sn-diagram">ASCII 流程/内存布局示意图（可选）</pre>
  </div>
</div>
```

### C. Self-Contained Runtime Check

If the target HTML file does not yet contain `id="pin-agent-runtime-style"` and `id="pin-agent-runtime-script"`, run `@pin-agent/bridge` (`POST /api/html/save`) or inject the self-contained style/script tags from `@pin-agent/html-runtime` before `</head>` and `</body>` so the HTML file remains 100% interactive without any browser extension installed.
