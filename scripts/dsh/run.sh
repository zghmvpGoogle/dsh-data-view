#!/usr/bin/env bash
# Start dsh web against this repo's library, talking to the real DeepSeek model through the project's relay
# (not the official API): https://dsh.19970128.xyz/v1, model auto/deepseek-v4.1-flash (set in bundle/cordis.patch.yml).
# Key: $DEEPSEEK_API_KEY, else the local, git-ignored scripts/dsh/deepseek.env (one line DEEPSEEK_API_KEY=...).
# $DEEPSEEK_BASE_URL / $DSA_MODEL override the endpoint and model.
# DSA_SCRIPTED_LLM=1 starts the fixed-script mock instead: only for automated tests that need repeatable answers,
# never for demos, screenshots or acceptance (CLAUDE.md).
# Replies use the cite-only `answer` card (docs/foundation-plan.md F3.1); DSA_REPLY=render is the v1 fallback for one round.
#   scripts/dsh/run.sh            # prints the web URL (with token) once ready
#   scripts/dsh/run.sh --port 3081  # arguments go to `dsh web`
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
# dsh runs the model's shell commands in a sandbox; on Linux that is bubblewrap. Without it every command fails
# (or waits for approval to run unconfined), and the import and migration skills stop there.
if [ "$(uname -s)" = Linux ] && ! command -v bwrap > /dev/null; then
  echo "dsa: bubblewrap (bwrap) is not installed, so the model's shell commands cannot run; install it, e.g. apt-get install bubblewrap" >&2
fi

if [ "${DSA_SCRIPTED_LLM:-}" = 1 ]; then
  # the fixed scripts call the v1 render tool; the default reply mode is answer (F3.1)
  export DSA_REPLY="${DSA_REPLY:-render}"
  node packages/dsa/demo/scripted-llm.mjs 8790 > /tmp/dsa-scripted-llm.log 2>&1 &
  export DEEPSEEK_BASE_URL=http://127.0.0.1:8790/v1 DEEPSEEK_API_KEY=mock
else
  if { [ -z "${DEEPSEEK_API_KEY:-}" ] || [ "${DEEPSEEK_API_KEY}" = mock ]; } && [ -f "$REPO/scripts/dsh/deepseek.env" ]; then
    set -a; . "$REPO/scripts/dsh/deepseek.env"; set +a
  fi
  # A base URL left over from a scripted run would send the real conversation to the mock.
  case "${DEEPSEEK_BASE_URL:-}" in *127.0.0.1:8790*|*localhost:8790*) unset DEEPSEEK_BASE_URL ;; esac
  if [ -z "${DEEPSEEK_API_KEY:-}" ] || [ "${DEEPSEEK_API_KEY}" = mock ]; then
    echo "dsa: no DeepSeek relay key: set DEEPSEEK_API_KEY or write scripts/dsh/deepseek.env (DSA_SCRIPTED_LLM=1 for the test mock)" >&2
    exit 1
  fi
  export DEEPSEEK_BASE_URL="${DEEPSEEK_BASE_URL:-https://dsh.19970128.xyz/v1}"
fi
[ -n "${DSA_MODEL+x}" ] && export DSA_MODEL
exec pnpm dsh web --no-open "$@"
