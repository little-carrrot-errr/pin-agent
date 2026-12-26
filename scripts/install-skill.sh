#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SKILL_SRC="$REPO_ROOT/skills/html-sticky-note"

for TARGET_BASE in "$HOME/.agents/skills" "$HOME/.claude/skills"; do
  mkdir -p "$TARGET_BASE"
  rm -rf "$TARGET_BASE/html-sticky-note"
  cp -R "$SKILL_SRC" "$TARGET_BASE/html-sticky-note"
  echo "✅ Installed html-sticky-note skill -> $TARGET_BASE/html-sticky-note"
done
