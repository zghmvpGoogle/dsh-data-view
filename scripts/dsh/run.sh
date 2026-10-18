#!/usr/bin/env bash
# Start dsh web against this repo's library, with the scripted mock LLM unless DEEPSEEK_API_KEY is set.
#   scripts/dsh/run.sh            # prints the web URL (with token) once ready
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
DSH_DIR="${DSH_DIR:-$(dirname "$REPO")/deepseek-harness}"
export DSA_LIBRARY_ROOT="${DSA_LIBRARY_ROOT:-$REPO/data/library}"
# Warehouse tools read these. `exec` keeps the environment; export so dsh's launch snapshot sees them too.
[ -n "${DSA_DATASOURCE+x}" ] && export DSA_DATASOURCE
[ -n "${DSA_MAPPINGS+x}" ] && export DSA_MAPPINGS
# The web process does not type-strip. Build @dsa/datasource next to the host's tools copy so
# lib/index.js can spawn lib/worker.js when DSA_DATASOURCE is set.
if [ -n "${DSA_DATASOURCE:-}" ] && [ -d "$DSH_DIR/packages/dsa" ] && [ -x "$DSH_DIR/node_modules/.bin/tsdown" ]; then
  HOST_DS="$DSH_DIR/packages/dsa/datasource"
  if [ ! -f "$HOST_DS/lib/worker.js" ] || [ "$REPO/datasource/src/source.ts" -nt "$HOST_DS/lib/worker.js" ]; then
    mkdir -p "$HOST_DS"
    tar -C "$REPO/datasource" --exclude node_modules --exclude lib -cf - . | tar -C "$HOST_DS" -xf -
    if ! (cd "$HOST_DS" && "$DSH_DIR/node_modules/.bin/tsdown"); then
      echo "dsa: failed to build @dsa/datasource; warehouse tools will report the error" >&2
    fi
  fi
fi
cd "$DSH_DIR"
if [ -z "${DEEPSEEK_API_KEY:-}" ]; then
  node packages/dsa/demo/scripted-llm.mjs 8790 > /tmp/dsa-scripted-llm.log 2>&1 &
  export DEEPSEEK_BASE_URL=http://127.0.0.1:8790/v1 DEEPSEEK_API_KEY=mock
fi
exec pnpm dsh web --no-open
