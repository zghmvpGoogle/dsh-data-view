#!/usr/bin/env bash
# Prepare pi for scripts/pi/run.mjs in a fresh container. No xAI login: pi reaches every model through
# the dsh relay with the same key as dsh (DEEPSEEK_API_KEY or scripts/dsh/deepseek.env). Idempotent.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
command -v pi > /dev/null || npm install -g @earendil-works/pi-coding-agent
# pi downloads fd from GitHub on first start; the cloud proxy refuses that, so use the system package.
if ! command -v fd > /dev/null; then
  if command -v fdfind > /dev/null || { command -v apt-get > /dev/null && apt-get install -y fd-find > /dev/null; }; then
    ln -sf "$(command -v fdfind)" /usr/local/bin/fd
  fi
fi
if [ -z "${DEEPSEEK_API_KEY:-}" ] && [ ! -f "$REPO/scripts/dsh/deepseek.env" ]; then
  echo "pi: 没有中转 Key：设置 DEEPSEEK_API_KEY 或写 scripts/dsh/deepseek.env" >&2
  exit 1
fi
echo "pi $(pi --version) 就绪；用 node scripts/pi/run.mjs <岗位> \"<任务卡>\" 启动"
