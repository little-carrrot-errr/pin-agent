#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "🔄 [1/4] Pulling latest PinAgent commits from GitHub..."
git pull --ff-only origin main

echo "📦 [2/4] Installing dependencies & building all packages..."
pnpm install
pnpm build

echo "🧩 [3/4] Syncing cross-CLI html-sticky-note skill..."
bash scripts/install-skill.sh || true

echo "🚀 [4/4] Performing zero-drop restart of Local Bridge service..."
if [[ "$(uname -s)" == "Darwin" ]] && [[ -f "$HOME/Library/LaunchAgents/com.pinagent.bridge.plist" ]]; then
  node packages/bridge/dist/cli.js service restart
  node packages/bridge/dist/cli.js service status
else
  echo "ℹ️  macOS LaunchAgent service not installed yet."
  echo "   - To install auto-healing background service (macOS): node packages/bridge/dist/cli.js service install"
  echo "   - Or restart foreground daemon manually: pnpm start:bridge"
fi

echo ""
echo "✅ PinAgent code & Bridge updated! Final step in Chrome:"
echo "   Open chrome://extensions -> find PinAgent -> click the 🔄 Reload icon."
