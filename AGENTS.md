# AGENTS.md — Autonomous Setup & Development Guide for AI Agents

> **Target Audience**: AI coding agents (`Antigravity / agy`, `Claude Code / claude`, `OpenCode`, `Codex`, `Gemini CLI`, `Cursor`, `Windsurf`).
> When a user asks you to **"clone, configure, and start PinAgent"** (or contribute to this codebase), follow this deterministic playbook end-to-end—**including mandatory live E2E verification before handing control back to the user**.

---

## 1. Golden Rule: Verify End-to-End Before Asking the User to Test

Never hand an untested setup to the user:
1. Auto-discover which CLI agents and proxy mechanisms exist on the user's machine.
2. Configure **per-CLI proxy isolation** accurately (some CLIs require a proxy or `proxy_on` shell hook, while others use domestic/intranet gateways that **break** if proxied).
3. Run `node packages/bridge/dist/cli.js verify` to execute a real end-to-end regression check (HTML surgical patcher + Bridge auth + live CLI streaming turn).
4. Start (or install as a persistent OS service via `node packages/bridge/dist/cli.js service install` on macOS) the Bridge daemon on `127.0.0.1:17321` and verify `GET http://127.0.0.1:17321/api/health` returns `200 OK` (note: `service restart` automatically waits for `inFlightStreams === 0` so active user chat turns are never interrupted).

---

## 2. Autonomous User Onboarding Runbook (6 Steps)

### Step 1: Install Dependencies & Build All Workspace Packages

```bash
pnpm install
pnpm build
```
Confirm `packages/extension/dist/manifest.json` and `packages/bridge/dist/cli.js` are generated cleanly.

---

### Step 2: Auto-Discover Installed CLI Agents, Proxy Environment & Git Repos

Run the built-in discovery scanner (masks all proxy credentials automatically):

```bash
node packages/bridge/dist/cli.js discover --json
```

Inspect three critical signals from the JSON output (and ask the user ONLY if something is ambiguous):

1. **Installed CLI Agents (`report.agents`)**:
   - Checks `PATH` for `agy` (Antigravity), `claude` (Claude Code), `opencode` (OpenCode), `gemini` (Gemini CLI), and `codex` (OpenAI Codex).
   - If the user uses another custom CLI binary not in the default list, check `which <cli>` and add an entry to `agents[]` in `~/.pin-agent/config.json` with `protocol: "custom-template"`.

2. **Global Proxy Mechanism (`report.proxy`)**:
   - **Shell Pre-Hook (`hasShellProxyOn: true`)**: Many developers define a shell function/alias such as `proxy_on` in `~/.zshrc` or `~/.bashrc` (often pointing to an authenticated remote or dynamic corporate proxy, not `127.0.0.1:7890`).
     - When `hasShellProxyOn` is `true`, set `proxy.mode = "shell"` and `proxy.shellInit = "proxy_on"`.
     - PinAgent executes `{ type proxy_on >/dev/null 2>&1 && proxy_on >/dev/null 2>&1 || true; }` + a stdout sentinel before `exec <cli>`, so `.zshrc` banners or `echo "Proxy enabled..."` lines **never** pollute the CLI's `stream-json` stdout!
   - **Local Proxy Client Port (`activeLocalPorts`)**: If no `proxy_on` function exists, check detected local proxy ports (Clash/Mihomo `7890`/`7897`, Surge `6152`, V2Ray/Sing-box `10808`/`10809`, Shadowsocks `1080`/`1087`).
     - Set `proxy.mode = "url"` and `proxy.httpProxy = "http://127.0.0.1:<port>"`.
   - **No Proxy Needed**: Leave `proxyMode: "off"` on all agents.

3. **Per-CLI Proxy Isolation Strategy (CRITICAL — Do Not Apply One Blanket Rule!)**:
   Different CLIs on the same machine often require **opposite** proxy settings:
   - **Inspect Custom Gateways**:
     - Check `~/.claude/settings.json` (`env.ANTHROPIC_BASE_URL`), `~/.config/opencode/opencode.json`, etc. (inspect hostnames only; **never print or log API keys/tokens**).
     - If a CLI points to a **custom, domestic, or corporate internal gateway** (`usesCustomGateway: true`), you **MUST** set `"proxyMode": "off"` for that CLI! PinAgent will explicitly strip `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` when spawning it so proxy variables never hijack internal traffic.
   - **Overseas Official Endpoints** (e.g., `agy` talking to Google Antigravity, `gemini` talking to Google APIs, or `claude`/`codex` without custom base URLs):
     - If the user relies on `proxy_on` (`proxy.mode === "shell"`), set `"proxyMode": "on"` (or `"auto"`).
     - If the user relies on a local GUI proxy port (`127.0.0.1:7890`) that might be closed on other networks/laptops, set `"proxyMode": "auto"` (probes TCP port in `<30ms` and falls back to direct automatically when offline).
   - **Loopback & Intranet Bypass**: Always keep `proxy.noProxy` populated with `localhost,127.0.0.1,::1,.local,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16` so local Language Servers (like `ANTIGRAVITY_LS_ADDRESS` on `127.0.0.1`) never get routed through an external proxy.

---

### Step 3: Apply Configuration (`~/.pin-agent/config.json`)

Bootstrap `~/.pin-agent/config.json` (`0600` permissions) automatically from discovery:

```bash
node packages/bridge/dist/cli.js onboard
```

If you need to customize `workspaces` (mapping logical repo aliases like `"my-backend"` to local paths `"/Users/.../my-backend"` and `ideScheme`: `"idea" | "vscode" | "cursor" | "antigravity"`) or tweak per-agent `proxyMode` / `model` / `env`, edit `~/.pin-agent/config.json` directly.

**Privacy Invariant**:
- Secrets, proxy URLs, and machine-local absolute paths (`/Users/...`) belong **ONLY** in `~/.pin-agent/config.json`.
- Never write local absolute paths or proxy URLs into `.html` files (HTML sticky notes store only `data-repo="<alias>"` and relative `file:line` source badges so annotated HTML files can be safely uploaded to any public/private cloud drive).

---

### Step 4: Run Mandatory Live End-to-End Verification

Before starting the long-running daemon or messaging the user, run:

```bash
# Verify default installed CLI agent end-to-end (HTML patcher + Bridge auth + live CLI turn)
node packages/bridge/dist/cli.js verify

# If multiple CLIs are installed (e.g. agy and claude), verify each enabled CLI!
node packages/bridge/dist/cli.js verify --agent agy
```

- Every step (`[1/3] Surgical HTML patcher`, `[2/3] Bridge HTTP & Extension auth`, `[3/3] Live CLI stream-json turn`) **must pass (`✅`)**.
- If `[3/3]` fails for any installed CLI, inspect its `proxyMode`, `shellInit`, or CLI login status (`agy doctor` / `claude --version`), fix `~/.pin-agent/config.json`, and re-run `verify` until green!

---

### Step 5: Install Cross-CLI Skill & Start (or Restart) the Bridge Daemon

1. Link the `html-sticky-note` skill into `~/.agents/skills/` and `~/.claude/skills/`:
   ```bash
   bash scripts/install-skill.sh
   ```
2. Check if an older Bridge process is already listening on `17321`; if so, stop it and launch the freshly built Bridge daemon:
   ```bash
   lsof -ti :17321 | xargs kill 2>/dev/null || true
   nohup node packages/bridge/dist/cli.js start > ~/.pin-agent/bridge.log 2>&1 &
   curl -fsS http://127.0.0.1:17321/api/health
   ```

---

### Step 6: Handoff Summary to the User

Once `verify` and `/api/health` are green, give the user a concise summary containing:
1. Which CLI agents were detected and what `proxyMode` (`on` / `auto` / `off`) was configured for each.
2. Which local git repositories were bound as workspace aliases.
3. The 2-step Chrome Extension load instruction:
   - Open `chrome://extensions` → enable **Developer mode** → click **Load unpacked** and select `<abs-path-to-repo>/packages/extension/dist`.
   - Open **Details** on PinAgent and enable **"Allow access to file URLs"** (required for local `file:///.../*.html` files).

---

## 3. Autonomous Upgrade Runbook (When User Asks to "Update PinAgent")

When a user asks you to pull updates or upgrade an existing PinAgent clone:
1. Pull latest `main` and rebuild all workspace packages:
   ```bash
   pnpm update:self
   # Or manually:
   # git pull --ff-only origin main && pnpm install && pnpm build && bash scripts/install-skill.sh
   ```
2. Restart the Bridge daemon without dropping active user streams:
   - On macOS with LaunchAgent installed (`~/Library/LaunchAgents/com.pinagent.bridge.plist`):
     ```bash
     node packages/bridge/dist/cli.js service restart
     node packages/bridge/dist/cli.js service status
     ```
   - Otherwise stop the existing process on port `17321` and launch `node packages/bridge/dist/cli.js start` (or install LaunchAgent via `node packages/bridge/dist/cli.js service install`).
3. Verify `curl -fsS http://127.0.0.1:17321/api/health` matches the latest `version` in `package.json`, then remind the user to click **🔄 Reload** on **PinAgent** at `chrome://extensions`.

---

## 4. Codebase Architecture Quick Reference (For Contributors & Maintenance Agents)

- `packages/shared/src/index.ts`: Canonical TypeScript types (`PinAgentConfig`, `AgentProfile`, `StickyNotePayload`, `ChatStreamEvent`), built-in CLI presets, and note distillation templates.
- `packages/html-runtime/src/index.ts`: Zero-dependency ~4KB vanilla CSS+JS runtime injected into annotated `.html` files so sticky notes expand/collapse, clone multi-references, and render a floating TOC dock 100% offline on any cloud drive without the extension.
- `packages/bridge/src/`:
  - `discover.ts`: Auto-discovers installed CLIs, `proxy_on` shell hooks, active local proxy ports, custom CLI gateways, and git repositories.
  - `proxy.ts`: Child-process proxy isolation (`off` strips all proxy env vars; `on`/`auto` supports both URL injection and `zsh/bash -ic` shell hooks with `SHELL_STDOUT_SENTINEL` stdout isolation).
  - `cli-runner.ts`: Unified streaming adapter for `agy` (`--output-format=stream-json` + `step_update` events), `claude` (`stream-json`), `opencode` (`run --format json`), `gemini` (`-o stream-json`), `codex` (`exec --json`), and custom templates.
  - `html-patcher.ts`: Visible-text character-offset projection + W3C `TextQuoteSelector` surgical HTML patcher (never reformats unrelated HTML lines; writes `.pin-backup/` snapshots).
  - `server.ts`: Loopback-only (`127.0.0.1:17321`) HTTP + SSE server with MV3 Extension auth guard.
- `packages/extension/`: Chrome Manifest V3 extension using Chrome's native `chrome.sidePanel` (true side-by-side browser split pane, zero page overlap), Orca-style block picker, Geist/Linear UI (`public/sidepanel.html`, `public/options.html`), and live DOM sticky-note hot-mounting (`src/content.ts`).

When modifying code, always run `pnpm build && pnpm test && pnpm typecheck` and `node packages/bridge/dist/cli.js verify --skip-llm` (or full `verify`) before committing.
