<div align="center">

<img src="./docs/assets/logo.png" width="84" height="84" alt="PinAgent Logo" />

# PinAgent

**Pin local CLI Agent insights (`Claude Code`, `Antigravity agy`, `Codex`, `OpenCode`, `Gemini CLI`) directly onto any local HTML page as 100% self-contained, cloud-drive-portable sticky notes.**

[**English**](./README.md) · [**简体中文**](./README.zh-CN.md)

[Why PinAgent](#-why-pinagent) · [Visual Tour](#-visual-feature-tour) · [1-Prompt Install](#-30-second-one-prompt-agent-setup-recommended) · [Manual Quick Start](#-manual-quick-start) · [Architecture](#️-local-first-architecture--privacy) · [Upgrading](#-upgrading)

[![Latest Release](https://img.shields.io/github/v/release/little-carrrot-errr/pin-agent?style=flat-square&color=d97706&label=release)](https://github.com/little-carrrot-errr/pin-agent/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-10b981?style=flat-square)](./LICENSE)
[![Chrome MV3](https://img.shields.io/badge/Chrome-Manifest%20V3%20Side%20Panel-4f46e5?style=flat-square)](./packages/extension)
[![HTML Runtime](https://img.shields.io/badge/HTML%20Runtime-~4KB%20Zero--Dep-f59e0b?style=flat-square)](./packages/html-runtime)
[![Local First](https://img.shields.io/badge/Local--First-127.0.0.1%20Loopback-0f172a?style=flat-square)](./packages/bridge)

</div>

<p align="center">
  <img src="./docs/assets/hero-workspace-en.png" width="100%" alt="PinAgent Chrome Split-Screen Workspace — Local HTML Page + Codebase-Grounded CLI Side Panel" />
</p>

---

## 💡 Why PinAgent?

When deep-reading local `.html` technical books, arXiv HTML papers (`ar5iv`), architecture RFCs, or exported notes alongside a real codebase, your workflow breaks into pieces:
- **Context-Switching Friction**: Switch to a terminal → run `proxy_on` → `cd` into the right repository → launch `claude` or `agy` → copy-paste paragraphs back and forth.
- **Conflicting Per-CLI Proxy Rules**: One CLI (`agy` / `codex`) needs a local HTTP/SOCKS5 proxy or shell `proxy_on`, while another (`claude` / `opencode` on an enterprise intranet gateway) breaks if `HTTP_PROXY` is set.
- **Ephemeral Terminal Answers**: Insights stay trapped in scrollback instead of living beside the exact sentence or `<svg>` diagram node you questioned—and days later you cannot resume that exact CLI session from the page.
- **Cloud-Locked Web Clippers**: Standard browser highlighters lock annotations inside extension IndexedDB or a proprietary SaaS; send the `.html` file to **iCloud, Google Drive, Notion, Feishu, or an iPad**, and every note disappears.

### How PinAgent Compares

| Capability | Web Clippers / Cloud Highlighters | Raw Terminal CLI (`claude` / `agy`) | 📌 **PinAgent** |
| :--- | :---: | :---: | :---: |
| **Grounded in Local Git Codebases** | ❌ | ✅ *(manual copy-paste)* | ✅ **Auto-mounted + `pkg.Class:line` citations** |
| **100% Portable Single `.html` File** | ❌ *(locked in DB / SaaS)* | ❌ *(lost in terminal)* | ✅ **`~4KB` vanilla runtime · works offline anywhere** |
| **Resume Past CLI Context Days Later** | ❌ | ⚠️ *(manual ID lookup)* | ✅ **1-click `💬 Follow-up` (`--resume`) on any note** |
| **Per-CLI On-Demand Proxy Isolation** | N/A | ❌ *(manual `.zshrc`)* | ✅ **`<30ms` TCP probe / `proxy_on` / clean env strip** |
| **`<svg>` Sub-Node Picker & Region Crop** | ❌ | ❌ | ✅ **4 multimodal pickers + spotlight jump-back** |
| **Context Window % Ring & `/compact`** | N/A | ✅ *(CLI only)* | ✅ **Live radial meter + 1-click ~4s `/compact`** |

---

## ✨ Visual Feature Tour

### 1. Chrome Native Side Panel, 4 Multimodal Pickers & Dual-Mode HTML Editing

- **Side-by-Side Without Covering Content**: Uses Chrome's native `chrome.sidePanel` so your local `.html` document reflows cleanly on the left while answers, thinking traces, and tool calls stream on the right.
- **4 Ways to Capture Page Context**:
  1. **Select-to-Ask**: Highlight any text (glass popover or right-click menu) to quote it with W3C `TextQuoteSelector` anchoring.
  2. **DOM & Inline `<svg>` Sub-Node Picker (`🎯`)**: Hover to pick paragraphs, tables, or individual `<g>` / `<rect>` / `<text>` nodes inside complex `<svg>` architecture diagrams (`↑` / `↓` zooms hierarchy levels).
  3. **In-Page Region Screenshot Crop (`✂️`)**: Drag-crop charts, formulas, or diagrams at Retina DPI directly into the persistent CLI session.
  4. **Clipboard Paste (`⌘V` / `Ctrl+V`) & Drag-and-Drop**: Paste any system screenshot straight into the composer.
- **1-Click Spotlight Jump-Back**: Click any quote chip (or **`📍 Locate Edit`** after an in-place HTML edit) to auto-expand collapsed `<details>` blocks, scroll smoothly to the exact DOM/`<svg>` target, and trigger a golden spotlight pulse.
- **Dual Safety Modes (`🔒 Read-Only Q&A` ↔ `✏️ Direct HTML Edit`)**:
  - **`🔒 Read-Only Q&A` (Default)**: Engine-enforced write lock + `0ms` instant sticky-note prefill + `~3s` AI note distillation.
  - **`✏️ Direct HTML Edit`**: Feeds exact pre-computed line numbers to your CLI agent so it surgically injects `<svg>` diagrams or comparison tables, auto-snapshots `.pin-backup/`, reloads Chrome while preserving scroll height, and supports **1-click byte-exact `⏪ Undo`**.

---

### 2. 100% Self-Contained Sticky Notes & 4-Way Bidirectional Linking

<p align="center">
  <img src="./docs/assets/bento-portable-notes-en.png" width="100%" alt="100% Self-Contained HTML Sticky Notes — 3 Themes & Cloud-Drive Portability" />
</p>

- **Zero External Server Required**: Surgically patches only the anchored sentence and embeds a **~4KB zero-dependency vanilla CSS+JS runtime**. Drop your `.html` onto **iCloud, Google Drive, OneDrive, Notion, Feishu, or open on mobile Safari**—all sticky notes, **3 built-in skins** (`Amber Tape`, `Clean Light/Dark Adaptive`, `Academic Margin`), and the floating **`🗂️ Notes TOC`** work natively without the extension installed.
- **4-Way Bidirectional Links**:
  1. **Text ↔ Sticky Note**: Inline `<mark>` highlight + `📌` capsule trigger + collapsible card + bottom-right `🗂️ Notes TOC`.
  2. **Sticky Note ↔ CLI Session (`--resume`)**: Stores `data-agent` & `data-session-id` on every card; click **`💬 Follow-up`** days later to resume the exact CLI conversation with full prior codebase context.
  3. **Sticky Note ↔ Local IDE**: Compacts verbose paths into high-signal `pkg.ClassName:142` or `module/file.ts:58` badges that fuzzy-resolve and open directly in **VS Code, Cursor, IntelliJ IDEA, or Antigravity**.

---

### 3. Per-CLI On-Demand Proxy Matrix, Concurrent Multi-Thread (`1 ⟳`) & 4s `/compact`

<p align="center">
  <img src="./docs/assets/bento-cli-proxy-en.png" width="100%" alt="Per-CLI On-Demand Proxy Isolation, Multi-Thread Concurrency, and Live Context /compact" />
</p>

- **Visual Per-CLI Proxy Center**: Configure HTTP/SOCKS5 URLs or shell hooks (`proxy_on`, guarded safely across machines) in Settings. Set `agy` to **`Auto`** (`<30ms` local port probe—mounts proxy when online, falls back to direct offline) while keeping `claude` on **`Off`** (explicitly strips `HTTP_PROXY` / `ALL_PROXY` so intranet gateways never fail) with automatic `NO_PROXY` protection.
- **Dynamic Model, Thinking Effort & Native Finder Workdir**: Auto-discovers supported models & reasoning efforts (`Low` / `Medium` / `High` / `XHigh` / `Max`) from your local CLIs, picks workspaces via native **macOS Finder**, and searches/resumes terminal CLI history scoped to your active directory.
- **Concurrent Multi-Thread Switcher (`Chat | Threads 1⟳ | Logs`)**: Start or switch across multiple CLI conversations while background threads keep streaming without dropping a single token (even when collapsing the Chrome Side Panel).
- **Live Context Window % Ring & 1-Click `/compact`**: Radial footer gauge tracks real-time active tokens, context window %, and prefix cache hit rate—with amber alerts above `145K` tokens and 1-click **`⚡ Compact Context (/compact)`** (or raw `/compact` input) to summarize long sessions in ~4s inside the live persistent worker.

#### Supported CLI Agents Out of the Box

| CLI Agent | Binary | Persistent Multi-Turn Pool | Native `--resume` | Live `/compact` & Context % |
| :--- | :--- | :---: | :---: | :---: |
| **Antigravity** | `agy` | ✅ (`stream-json`) | ✅ | ✅ (`checkpoint`) |
| **Claude Code** | `claude` (`cc`) | ✅ (`stream-json`) | ✅ | ✅ (`compact_boundary`) |
| **OpenAI Codex** | `codex` | ⚡ *(per-turn exec)* | ✅ | ➖ |
| **OpenCode** | `opencode` | ⚡ *(per-turn run)* | ✅ | ➖ |
| **Gemini CLI** | `gemini` | ⚡ *(stream-json)* | ✅ | ➖ |
| **Custom CLI** | *Any command template* | ⚡ | Configurable | ➖ |

---

## 🏗️ Local-First Architecture & Privacy

<p align="center">
  <img src="./docs/assets/workflow-architecture-en.png" width="100%" alt="PinAgent Local-First 4-Way Bidirectional Architecture" />
</p>

- **Strict Loopback & CSRF Protection**: `@pin-agent/bridge` binds exclusively to `127.0.0.1:17321` and validates Chrome Extension Origin + preflight headers to block untrusted websites and DNS rebinding.
- **Zero Privacy Leak in Shared HTML**: Proxy credentials and machine-local paths (`/Users/you/...`) stay strictly in `~/.pin-agent/config.json` (`0600` permissions). Shared `.html` files store only logical workspace aliases (e.g. `data-repo="payment-gateway"`) and compact relative citations.

```text
pin-agent/
├── packages/
│   ├── shared/          # Shared TypeScript schemas, CLI presets, context window limits & templates
│   ├── html-runtime/    # ~4KB zero-dependency self-contained sticky-note CSS + JS runtime
│   ├── bridge/          # Local daemon (127.0.0.1:17321): persistent CLI pool, per-CLI proxy, surgical HTML patcher
│   └── extension/       # Chrome Manifest V3 extension: Side Panel, DOM/<svg> pickers, Settings Center
├── skills/
│   └── html-sticky-note/# Cross-CLI Skill for Antigravity (agy), Claude Code, OpenCode & Gemini CLI
└── examples/
    └── demo-knowledge-page.html
```

---

## 🤖 30-Second One-Prompt Agent Setup (Recommended)

Already using **Claude Code (`claude`)**, **Antigravity (`agy`)**, **Codex**, **OpenCode**, or **Cursor**? Paste this single prompt into your coding agent—it will follow [`AGENTS.md`](./AGENTS.md) to auto-discover your installed CLIs, per-CLI proxy / `proxy_on` requirements, and local Git repositories, run a live end-to-end verification test, and start the background daemon:

```text
Clone https://github.com/little-carrrot-errr/pin-agent, read AGENTS.md, auto-discover my local CLI agents and per-CLI proxy setup, run end-to-end verification, and start the PinAgent bridge daemon.
```

---

## 🚀 Manual Quick Start

### 1. Build & Start the Local Bridge (`Node.js >= 20`, `pnpm`)

```bash
git clone https://github.com/little-carrrot-errr/pin-agent.git
cd pin-agent
pnpm install && pnpm build

# Check detected CLI agents & local proxy port status
node packages/bridge/dist/cli.js doctor

# Recommended (macOS): install as an auto-healing background LaunchAgent service
node packages/bridge/dist/cli.js service install

# Or run in the foreground (listens only on http://127.0.0.1:17321)
pnpm start:bridge
```

### 2. Load the Chrome Extension

1. Open `chrome://extensions` in Google Chrome and enable **Developer mode** (top right).
2. Click **Load unpacked** and select `packages/extension/dist` *(or download `pin-agent-chrome-extension-v0.7.0.zip` from [GitHub Releases](https://github.com/little-carrrot-errr/pin-agent/releases) and extract it)*.
3. Click **Details** on **PinAgent** and turn **ON** **"Allow access to file URLs"** *(required for `file:///.../*.html` pages)*.

### 3. Configure Proxy & Workspaces Visually

1. Click **📌 PinAgent** in Chrome → **⚙️ Settings**.
2. *(Optional)* Configure your HTTP/SOCKS5 proxy URL or `proxy_on` hook, click **⚡ Test Proxy Connectivity**, and set per-CLI modes (`Auto` / `On` / `Off`).
3. Pick your local codebase folder via **📂 Pick in Finder**, open [`examples/demo-knowledge-page.html`](./examples/demo-knowledge-page.html) (or any local `.html` file) in Chrome, highlight any sentence, and ask!

### 4. *(Optional)* Install the Cross-CLI `html-sticky-note` Skill

```bash
bash scripts/install-skill.sh
```
Installs the `html-sticky-note` skill into `~/.agents/skills/` and `~/.claude/skills/` so terminal `agy` and `claude` sessions can also pin spec-compliant sticky notes directly into local HTML documents.

---

## 🔄 Upgrading

Upgrading preserves 100% of your `~/.pin-agent/config.json` settings and all existing HTML sticky notes:

```bash
cd /path/to/pin-agent
pnpm update:self
# Equivalent to: bash scripts/update.sh (git pull + build + skill sync + zero-drop bridge restart)
```

Then click **`🔄 Reload Extension`** directly from the version-sync banner at the top of the PinAgent Side Panel (or click **🔄 Reload** on `chrome://extensions`).

---

## 🌟 Great Use Cases

- **Deep-Reading Exported Technical Books & Study Guides**: Pin verified codebase call-chains, benchmarks, and `<svg>` diagrams right under dense paragraphs.
- **Offline arXiv HTML Papers (`ar5iv` / SingleFile HTML saves)**: Ask `Claude Code` or `agy` to cross-check equations against a reference PyTorch/Rust repo and keep portable margin notes on iCloud.
- **Team Architecture RFCs & Postmortems**: Share a single `.html` file in Feishu / Slack / Google Drive with expandable, code-cited `📌` annotations that anyone can read offline with zero setup.

---

## 🤝 Contributing & License

Issues, PRs, and new CLI adapters are warmly welcome! If **PinAgent** saves your reading & codebase-research flow, please consider giving the repo a **⭐ Star** to help more developers find it.

[MIT License](./LICENSE) © Wang Zhuohang (`little-carrrot-errr`)
