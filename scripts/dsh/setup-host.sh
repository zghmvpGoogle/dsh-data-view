#!/usr/bin/env bash
# Prepare a dsh host checkout with the dsa packages built and wired into the web profile.
# Idempotent: rerun after changing any dsa package to resync and rebuild.
#
#   scripts/dsh/setup-host.sh [--skip-core]     # --skip-core: don't rebuild dsh itself
#
# Env: DSH_DIR (default ../deepseek-harness), DSH_REF (pinned host commit), DSH_HOME (default ~/.dsh)
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
DSH_DIR="${DSH_DIR:-$(dirname "$REPO")/deepseek-harness}"
DSH_REF="${DSH_REF:-687f282e}"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
PROFILE="$DSH_HOME/profiles/web"
SKIP_CORE=0
[ "${1:-}" = "--skip-core" ] && SKIP_CORE=1

# Packages copied into packages/dsa/, in build order. demo has no build.
PACKAGES=(fixtures library-host engine datasource tools guards skills mock-tools client-ui bundle demo)
# Packages with a Typert remote: must be in tsconfig.host.json references for codegen.
TYPERT=(library-host tools)

log() { printf '\n== %s\n' "$*"; }

if [ ! -d "$DSH_DIR/.git" ]; then
  log "clone dsh into $DSH_DIR"
  git clone https://github.com/deepseek-ai/deepseek-harness.git "$DSH_DIR"
fi
cd "$DSH_DIR"
if [ "$(git rev-parse --short=8 HEAD)" != "${DSH_REF:0:8}" ]; then
  log "checkout $DSH_REF"
  git fetch origin && git checkout --quiet "$DSH_REF"
fi

log "sync dsa packages"
for p in "${PACKAGES[@]}"; do
  [ -d "$REPO/$p" ] || continue
  mkdir -p "packages/dsa/$p"
  (cd "$REPO/$p" && tar cf - --exclude=node_modules --exclude=lib .) | (cd "packages/dsa/$p" && tar xf -)
done

log "register Typert packages"
node - "${TYPERT[@]}" <<'NODE'
const fs = require('node:fs')
const file = 'tsconfig.host.json'
const text = fs.readFileSync(file, 'utf8')
const missing = process.argv.slice(2).map(p => `./packages/dsa/${p}`).filter(p => !text.includes(`"${p}"`))
if (missing.length) {
  // tsconfig.host.json is JSONC (has comments): insert as text instead of JSON.parse
  const anchor = '"references": ['
  if (!text.includes(anchor)) throw new Error(`${file}: no ${anchor}`)
  const entries = missing.map(path => `\n    { "path": "${path}" },`).join('')
  fs.writeFileSync(file, text.replace(anchor, anchor + entries))
  console.log('added', missing.join(', '))
}
NODE

log "pnpm install"
pnpm install --no-frozen-lockfile
if [ "$SKIP_CORE" = 0 ]; then
  log "build dsh"
  # dsh's root build bundles every packages/*/* from lib/types/, which dsa packages only get
  # from the steps below. Keep the Typert packages and their tsconfig references (the host
  # compiler needs them) and park the rest meanwhile.
  CORE_KEEP=" fixtures datasource ${TYPERT[*]} "
  PARKED="$DSH_DIR/.dsa-parked"
  rm -rf "$PARKED"; mkdir -p "$PARKED"
  for p in "${PACKAGES[@]}"; do
    d="packages/dsa/$p"
    if [ -d "$d" ] && [[ "$CORE_KEEP" != *" $p "* ]]; then mv "$d" "$PARKED/$p"; fi
  done
  restore() { for d in "$PARKED"/*; do [ -e "$d" ] && mv "$d" packages/dsa/; done; rm -rf "$PARKED"; }
  trap restore EXIT
  pnpm run build
  restore; trap - EXIT
fi

log "build dsa packages"
# a failing step must stop the script: `set -e` does not fire on the left side of `&&`, so no `a && b` chains here
built() { (cd "packages/dsa/$1" && shift && "$@") || { echo "build failed: packages/dsa/$*" >&2; exit 1; }; }
if [ -d packages/dsa/fixtures ]; then built fixtures npx tsc -b; built fixtures npx tsdown; fi
built library-host npx tsc -b
npx tsx scripts/generate-typert.ts
built library-host npx tsdown
if [ -f packages/dsa/engine/tsdown.config.ts ]; then built engine npx tsdown; fi
built datasource npx tsc -b
built datasource npx tsdown
built tools npx tsc -b
built tools npx tsdown
built guards npx tsc -b
built guards npx tsdown
built skills npx tsc -b
built skills npx tsdown
built mock-tools npx tsdown
built client-ui npx tsc -b
built client-ui npx tsdown --config-loader native

log "wire web profile at $PROFILE"
mkdir -p "$PROFILE/node_modules/@dsa"
node - "$PROFILE/package.json" <<'NODE'
const fs = require('node:fs')
const file = process.argv[2]
const json = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8'))
  : { name: 'dsh-profile-web', private: true, dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } } }
const bundles = json.dsh.profile.bundles
if (!bundles.includes('@dsa/bundle')) bundles.push('@dsa/bundle')
fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n')
NODE
for p in "${PACKAGES[@]}"; do
  [ "$p" = demo ] && continue
  [ -d "packages/dsa/$p" ] && ln -sfn "$DSH_DIR/packages/dsa/$p" "$PROFILE/node_modules/@dsa/$p"
done

log "done — start with scripts/dsh/run.sh"
