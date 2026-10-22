#!/bin/bash
# Cloud sessions only: install the pi assistant (docs/pi-assistant.md) and fd, which pi
# cannot download itself behind the proxy. xAI login still needs the user (`pi` → /login).
set -euo pipefail

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi

if ! command -v pi >/dev/null 2>&1; then
  npm install -g @earendil-works/pi-coding-agent
fi

if ! command -v fd >/dev/null 2>&1; then
  if ! command -v fdfind >/dev/null 2>&1; then
    apt-get install -y fd-find || { apt-get update && apt-get install -y fd-find; }
  fi
  ln -sf "$(command -v fdfind)" /usr/local/bin/fd
fi
