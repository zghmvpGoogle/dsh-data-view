#!/usr/bin/env bash
# Start dsh web against this repo's library, with the scripted mock LLM unless DEEPSEEK_API_KEY is set.
#   scripts/dsh/run.sh            # prints the web URL (with token) once ready
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
DSH_DIR="${DSH_DIR:-$(dirname "$REPO")/deepseek-harness}"
export DSA_LIBRARY_ROOT="${DSA_LIBRARY_ROOT:-$REPO/data/library}"
cd "$DSH_DIR"
if [ -z "${DEEPSEEK_API_KEY:-}" ]; then
  node packages/dsa/demo/scripted-llm.mjs 8790 > /tmp/dsa-scripted-llm.log 2>&1 &
  export DEEPSEEK_BASE_URL=http://127.0.0.1:8790/v1 DEEPSEEK_API_KEY=mock
fi
exec pnpm dsh web --no-open
