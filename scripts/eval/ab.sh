#!/usr/bin/env bash
# Phase 1.5 A/B (docs/review-2026-10-29.md §8, plan §22): the 27 eval questions on the synthetic warehouse, asked to the
# real DeepSeek model through the relay (scripts/dsh/run.sh), once with the v1 reply (render) and once with v2
# (DSA_REPLY=answer, the default since F3.1; v1 runs with DSA_REPLY=render). Each variant gets its own dsh host, port and DSH_HOME, so the two batches run side by side and
# their session logs never mix. Results are synthetic data (合成数据).
#   scripts/eval/ab.sh <outDir> [--repeat=5] [--only=v1|v2] [--questions=<file>] [--resume]
# V1_PORT / V2_PORT (default 3080 / 3081) let a second batch run beside the first, e.g. half the questions each.
# Writes <outDir>/<variant>/runs.json and the page text of every run; score with scripts/eval/score.mjs
# --sessions-dir <outDir>/<variant>/home/sessions.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
export DSH_DIR="${DSH_DIR:-$(dirname "$REPO")/deepseek-harness}"
OUT="$(mkdir -p "${1:?usage: scripts/eval/ab.sh <outDir> [--repeat=5] [--only=v1|v2] [--resume]}" && cd "$1" && pwd)"
shift
REPEAT=5 ONLY='' RESUME='' QUESTIONS="$REPO/tests/eval/2026-10/questions.json"
for arg in "$@"; do
  case "$arg" in
    --repeat=*) REPEAT="${arg#--repeat=}" ;;
    --only=*) ONLY="${arg#--only=}" ;;
    --resume) RESUME=--resume ;;
    --questions=*) QUESTIONS="$(cd "$(dirname "${arg#--questions=}")" && pwd)/$(basename "${arg#--questions=}")" ;;
    *) echo "ab.sh: unknown argument $arg" >&2; exit 2 ;;
  esac
done

# The warehouse tests/eval/2026-10/facts.json was computed on: the generator, then the planted settlement, which also
# empties two stations' measures (scripts/synthetic/official.mjs --plant). reconcile's synthetic: true makes the same
# planted settlement from the run.
if [ ! -f "$OUT/warehouse/warehouse.db" ]; then
  node "$REPO/scripts/synthetic/warehouse.mjs" "$OUT/warehouse" --city 广州 --period 2026-10 --stations 60 --seed 20261018
  node "$REPO/scripts/synthetic/official.mjs" "$OUT/warehouse" --plant --city 广州 --period 2026-10
fi
# The frozen facts must come out of this warehouse, or the scores mean nothing.
node "$REPO/scripts/eval/facts.mjs" --db "$OUT/warehouse/warehouse.db" --official "$OUT/warehouse/official.csv" --out "$OUT/warehouse/facts.json" > /dev/null
node -e '
const [frozen, now] = process.argv.slice(1).map(f => JSON.parse(require("fs").readFileSync(f, "utf8")))
const differ = Object.keys(frozen).filter(id => JSON.stringify(frozen[id].facts) !== JSON.stringify(now[id]?.facts))
if (differ.length) { console.error(`ab.sh: facts differ from the frozen ones: ${differ.join(", ")}`); process.exit(1) }
' "$REPO/tests/eval/2026-10/facts.json" "$OUT/warehouse/facts.json"
export DSA_DATASOURCE="sqlite:$OUT/warehouse/warehouse.db" DSA_MAPPINGS="$REPO/fixtures/synthetic/mappings.json"

run_variant() {
  local variant="$1" port="$2" reply="$3"
  local dir="$OUT/$variant" home="$OUT/$variant/home"
  mkdir -p "$home"
  # The web profile and credentials, without the sessions of other runs.
  for item in .credentials.yaml .anonymous-user-id profiles; do
    if [ -e "$HOME/.dsh/$item" ] && [ ! -e "$home/$item" ]; then cp -RP "$HOME/.dsh/$item" "$home/"; fi
  done
  # The workspaces too, with their session lists emptied: a home without a workspace shows 选择一个工作区开始 and the
  # composer never enables 发送消息.
  if [ -f "$HOME/.dsh/storages/workspace.json" ] && [ ! -e "$home/storages/workspace.json" ]; then
    mkdir -p "$home/storages"
    node -e 'const fs = require("fs"); const w = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
for (const id in w.tables?.workspaces ?? {}) w.tables.workspaces[id].sessionIds = []
if (w.global) { w.global.archivedSessionIds = []; w.global.pinnedSessionIds = [] }
fs.writeFileSync(process.argv[2], JSON.stringify(w, null, 2))' "$HOME/.dsh/storages/workspace.json" "$home/storages/workspace.json"
  fi
  # Its own process group so the whole host stops with it: setsid on Linux; macOS has none, so job control instead.
  if command -v setsid > /dev/null; then
    DSH_HOME="$home" DSA_REPLY="$reply" setsid "$REPO/scripts/dsh/run.sh" --port "$port" > "$dir/host.log" 2>&1 &
  else
    set -m
    DSH_HOME="$home" DSA_REPLY="$reply" "$REPO/scripts/dsh/run.sh" --port "$port" > "$dir/host.log" 2>&1 &
    set +m
  fi
  local host=$!
  # run.sh execs pnpm, which starts the web process: stop the whole process group when the batch ends.
  trap "kill -- -$host 2> /dev/null || true" EXIT
  local url=''
  for _ in $(seq 1 120); do
    url="$(grep -o "http://127.0.0.1:$port/?token=[^ ]*" "$dir/host.log" | head -1 || true)"
    [ -n "$url" ] && break
    sleep 2
  done
  [ -n "$url" ] || { echo "ab.sh: the $variant host did not start, see $dir/host.log" >&2; return 1; }
  echo "ab.sh: $variant on port $port (DSA_REPLY=${reply:-answer})"
  (cd "$DSH_DIR" && PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$([ -d /opt/pw-browsers ] && echo /opt/pw-browsers)}" node "$REPO/client-ui/scripts/screenshot-chat.mjs" "$dir" "$url" \
    --questions="$QUESTIONS" --repeat="$REPEAT" --runs="$dir/runs.json" \
    --sessions-dir="$home/sessions" --no-expand $RESUME) > "$dir/batch.log" 2>&1
}

status=0
if [ -z "$ONLY" ] || [ "$ONLY" = v1 ]; then (run_variant v1 "${V1_PORT:-3080}" render) & v1=$!; fi
if [ -z "$ONLY" ] || [ "$ONLY" = v2 ]; then (run_variant v2 "${V2_PORT:-3081}" answer) & v2=$!; fi
[ -n "${v1:-}" ] && { wait "$v1" || status=1; }
[ -n "${v2:-}" ] && { wait "$v2" || status=1; }
exit "$status"
