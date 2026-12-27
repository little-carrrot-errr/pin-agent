# 📌 PinAgent

[简体中文文档](./README.zh-CN.md) | **English**

**Pin local CLI Agent insights (`agy`, `Claude Code`, `OpenCode`, `Gemini CLI`, `Codex`) directly onto any local HTML page as 100% self-contained, cloud-drive-portable sticky notes.**

When reading local `.html` technical books, offline documentation, arXiv HTML papers, or exported notes, switching to a terminal, toggling proxy scripts (`proxy_on`), launching a CLI agent in the right codebase repo, and manually copying answers back breaks your reading flow—and loses bidirectional context.

**PinAgent** closes the entire loop inside Chrome while keeping every `.html` file **100% self-contained (zero external server needed to read or expand notes anywhere)**.

---

## ✨ Key Features

- **🖱️ Chrome Native Side Panel + 4 Multimodal Input Modes (`file://` & localhost)**:
  1. **Select-to-Ask**: Highlight any phrase (floating glass popover or right-click menu) to stream answers side-by-side without overlapping page content.
  2. **Universal DOM & SVG Block Picker**: Hover to pick any paragraph, table, or individual `<rect>`/`<text>` node inside inline `<svg>` diagrams, with `↑` / `↓` arrow keys to zoom hierarchy levels.
  3. **In-Page Region Screenshot Crop**: Drag a selection rectangle over complex charts, tables, or formulas to capture crisp Retina screenshots directly into the chat composer.
  4. **Clipboard Paste (`⌘V` / `Ctrl+V`), Drag-and-Drop & Image Upload**: Paste system screenshots straight into the dialog and inspect them in one persistent multi-turn CLI process.
  5. **1-Click Excerpt Jump & Spotlight**: Click any captured quote chip (in the composer or on any historical chat bubble) to smoothly scroll back to that exact paragraph or `<svg>` diagram node in the original HTML page with an animated spotlight pulse (auto-expanding collapsed `<details>` blocks).
- **🧠 Live CLI Model & Thinking Effort Pickers + Native Finder Workdir + Session `--resume`**:
  - **Dynamic Model & Effort Dropdowns**: Auto-discovers models & reasoning efforts (`Low` / `Medium` / `High` / `XHigh` / `Max`) supported by your local terminal CLIs (`agy models`, `~/.claude/settings.json`, `codex`, `opencode`, `gemini`). Switching model or effort mid-chat seamlessly preserves your active `sessionId`.
  - **Native Finder Working Directory Picker**: Click **`📂 Pick Working Directory in Finder...`** (or **`📄 Current HTML Directory`**) right from the Side Panel or Settings UI to switch workspaces without copy-pasting paths.
  - **Multi-Conversation List & Concurrent Stream-Preserving Switcher**: Query and search all CLI conversations (`Chat | Threads | Logs`) scoped to your active workspace, start new threads, or switch freely across multiple conversations while background turns continue streaming concurrently (`1 ⟳` live indicator) without dropping a single token. Collapsing/closing the Chrome Side Panel likewise keeps streams alive and auto-reattaches on reopen.
  - **Live Context Window % Meter & 1-Click `/compact` Compaction**: Radial progress ring in the composer footer displays real-time active context tokens, window percentage, and prefix cache hit rate, with 1-click **`⚡ Compact Context (/compact)`** (or direct `/compact` slash command input) to shrink long conversations into native summary checkpoints in seconds.
  - **Concise High-Signal Answers & `pkg.ClassName:line` Short Citations**: Eliminates verbose machine-local absolute paths (`/Users/...`, `file:///...`), automatically compacting JVM classes to `pkg.ClassName:142` and config/script files to short relative paths (`starter/pom.xml:58-76`) while still fuzzy-resolving source badges back to exact files when jumping to your local IDE.
- **🤖 Universal Multi-CLI Agent Adapter**: Out-of-the-box support for **Antigravity (`agy`)**, **Claude Code (`claude` / `cc`)**, **OpenCode (`opencode`)**, **Gemini CLI (`gemini`)**, **OpenAI Codex (`codex`)**, plus any custom CLI command template.
- **🌐 Visual On-Demand Proxy Isolation**:
  - Configure HTTP/SOCKS5 proxy URLs or shell pre-hooks (e.g., `proxy_on`) directly inside the Extension Settings UI—no terminal config editing required.
  - **Per-CLI Strategy**: Set `agy` to `Auto` (probes local proxy port in `<30ms`—uses proxy when online, automatically falls back to direct on other networks/machines!) while keeping `claude` or `opencode` on `Off` (explicitly strips all proxy env vars so intranet gateways never break), or toggle live from the chat drawer header.
- **🔗 4-Way Bidirectional Linking**:
  1. **Text ↔ Sticky Note**: Inline `<mark>` highlight + `📌` capsule badge (`<button class="note-ref pa-note-ref">`) + expandable sticky card + floating bottom-right `🗂️ Notes TOC`.
  2. **Sticky Note ↔ CLI Session (`--resume`)**: Stores `data-agent` & `data-session-id` on the sticky note. Days later, click **`💬 Follow-up`** on any sticky note to resume that exact CLI session with full prior codebase context and update the note in place!
  3. **Sticky Note ↔ Local IDE**: Click verified source badges (e.g. `GatewayDrainLifecycle.java:405`) to jump straight to that file and line in IntelliJ IDEA, VS Code, Cursor, or Antigravity.
- **☁️ 100% Cloud-Drive Portable & Zero Privacy Leak**:
  - Surgically patches only the target sentence and injects a **~4KB zero-dependency vanilla CSS+JS runtime** into the `.html` file (with automatic `.pin-backup/` snapshots).
  - Drop the `.html` file onto **iCloud, Google Drive, OneDrive, Notion/Feishu, or open on mobile**: all highlights, `📌` sticky notes, themes (`Amber`, `Clean Light/Dark`, `Academic Margin`), and TOC navigation work natively offline without the extension!
  - **Privacy by Design**: Proxy credentials and machine-local paths (`/Users/you/...`) stay strictly in `~/.pin-agent/config.json` (`0600`). Only logical repo aliases (`data-repo="my-service"`) and relative file citations are written into HTML.
- **🔒 Dual-Mode Safety (`🔒 Read-Only Q&A` ↔ `✏️ Direct HTML Edit`) & 1-Click Diagnostics**:
  - Loopback-only (`127.0.0.1`) Bridge protected by Extension Origin + custom preflight guard against web CSRF / DNS rebinding.
  - **`🔒 Read-Only Q&A` (Default)**: Engine-enforced write block (`deny: ["write_file(*)"]`) + `0ms` instant sticky-note prefill (including Markdown tables) + `~3s` pre-warmed lightweight AI note distillation.
  - **`✏️ Direct HTML Edit`**: Pre-calculates exact target line numbers in large `.html` files so CLI agents surgically inject inline `<svg>` diagrams & tables in 1 step, with automatic `.pin-backup/` snapshots, scroll-preserving live browser reload, and 1-click **Undo**.
  - **1-Click Masked Diagnostic Bundle**: Export or copy full sanitized CLI stream + Bridge diagnostics (`.log`) with automatic proxy credential masking.

---

## 🏗️ Monorepo Architecture

```text
pin-agent/
├── packages/
│   ├── shared/          # Shared TypeScript schemas, CLI presets, and distillation templates
│   ├── html-runtime/    # ~4KB zero-dependency self-contained sticky-note CSS + JS runtime
│   ├── bridge/          # Local daemon (127.0.0.1:17321): on-demand proxy, multi-CLI streaming, surgical HTML patcher
│   └── extension/       # Chrome Manifest V3 extension: selection bubble, margin chat drawer, visual Settings Center
├── skills/
│   └── html-sticky-note/# Cross-CLI Skill for agy, Claude Code, and OpenCode
└── examples/
    └── demo-knowledge-page.html
```

---

## 🤖 One-Prompt Agent Setup (Recommended)

Using **Antigravity (`agy`)**, **Claude Code (`claude`)**, **OpenCode**, **Cursor**, or **Codex**? Just paste this single prompt into your coding agent—it will read [`AGENTS.md`](./AGENTS.md), auto-discover your installed CLIs, shell `proxy_on` / local proxy ports, and git repositories, run a live end-to-end verification test, and start the daemon for you:

```text
Clone https://github.com/little-carrrot-errr/pin-agent, read AGENTS.md, auto-discover my local CLI agents and per-CLI proxy setup, run end-to-end verification, and start the PinAgent bridge daemon.
```

---

## 🚀 Manual Quick Start

### 1. Build & Start the Local Bridge

```bash
git clone https://github.com/little-carrrot-errr/pin-agent.git
cd pin-agent
pnpm install
pnpm build

# Diagnose detected CLI agents & proxy status
node packages/bridge/dist/cli.js doctor

# Start the local bridge daemon (listens on http://127.0.0.1:17321)
pnpm start:bridge
```

### 2. Load the Chrome Extension

1. Open `chrome://extensions` in Google Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select `packages/extension/dist`.
4. Click **Details** on **PinAgent** and turn ON **"Allow access to file URLs"** (required so Chrome allows annotating local `file:///.../*.html` files).

### 3. Configure Proxy, CLI Agents & Repo Aliases Visually

1. Click the **📌 PinAgent** icon in Chrome → **⚙️ Settings**.
2. Set your optional HTTP/SOCKS5 proxy URL (or shell hook like `proxy_on`) and click **⚡ Test Proxy Connectivity**.
3. Choose per-CLI proxy mode (`Auto` / `On` / `Off` / `Custom`) and map your local source repositories to clean aliases (e.g. `my-backend` → `/path/to/repo`).
4. Open `examples/demo-knowledge-page.html` (or any local `.html` file) in Chrome, select any sentence, and click **📌 Ask Local Agent**!

### 4. (Optional) Install the Cross-CLI Skill

```bash
bash scripts/install-skill.sh
```
Installs `html-sticky-note` into `~/.agents/skills/` and `~/.claude/skills/` so you can also ask `agy` or `claude` directly from your terminal to pin structured sticky notes into any local HTML file.

---

## 🔄 Updating PinAgent to the Latest Version

Upgrading preserves 100% of your local `~/.pin-agent/config.json` (proxy settings & workspace aliases) and all existing HTML sticky notes.

### Option A: One-Prompt AI Agent Upgrade

Paste this into `agy`, `Claude Code`, or `OpenCode`:

```text
Update my local PinAgent installation to the latest GitHub main branch: run git pull --ff-only origin main && pnpm install && pnpm build, perform a zero-drop service restart (node packages/bridge/dist/cli.js service restart), and verify service status.
```
Then open `chrome://extensions` and click the **🔄 Reload** icon on **PinAgent**.

### Option B: 1-Command CLI Upgrade (Git Clone Users)

```bash
cd /path/to/pin-agent
pnpm update:self
# Equivalent to: bash scripts/update.sh
```
*(Pulls latest `origin/main`, runs `pnpm install && pnpm build`, syncs the cross-CLI skill, and performs a zero-drop restart of the macOS `LaunchAgent` Bridge service if installed; if running in the foreground, press `Ctrl+C` and re-run `pnpm start:bridge`.)*

Finally, reload the Chrome Extension UI:
1. Open `chrome://extensions` in Chrome.
2. Click the **🔄 Reload** icon on the **PinAgent** card (if you installed from a [GitHub Releases](https://github.com/little-carrrot-errr/pin-agent/releases) `.zip`, extract the latest `pin-agent-chrome-extension-v0.5.0.zip` over your folder first, then click **🔄 Reload**).

---

## 📄 License

[MIT](./LICENSE) © Wang Zhuohang (`little-carrrot-errr`)
