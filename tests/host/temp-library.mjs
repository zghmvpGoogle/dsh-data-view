// Helpers for the proposal tests: a temporary copy of data/library (the real one is never written), a ProposalService
// over it that runs the real apply-decisions core and engine from this repository, and a snapshot of every file.
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LibraryStore } from '../../library-host/src/store.ts'
import { ProposalService } from '../../library-host/src/proposals.ts'
import { RunStore } from '../../library-host/src/runs.ts'

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
export const GZ = 'xiaoxiang_partner_station:广州:2026-10'
export const SZ = 'xiaoxiang_partner_station:深圳:2026-10'
/** Every library registered in the repository's index.json, in index order (10 cities in 2026-10). */
export const INDEXED = JSON.parse(readFileSync(join(REPO, 'data/library/index.json'), 'utf8'))
export const ALL_VERSIONS = INDEXED.map(v => v.versionId)
/** The city label tools print: the scope of the library joined by 、 (中山 is 中山、珠海). */
export const ALL_LABELS = INDEXED.map(v => v.scope.values.join('、'))
export const ALL_CITIES = INDEXED.map(v => v.versionId.split(':')[1])

/**
 * On-time rate without the fake-orders term: the change the demo proposes. Applying it to a library makes the
 * demo's own state, so tests that must hold in both states do not use it.
 */
export const NO_FAKE_PATCHES = [
  { op: 'set', target: 'delivery_on_time_rate', path: 'formula.ast', value: { op: 'div', args: [{ op: 'sub', args: [{ ref: 'pushed_delivery_orders' }, { ref: 'late_delivery_orders' }] }, { ref: 'pushed_delivery_orders' }] } },
  { op: 'set', target: 'delivery_on_time_rate', path: 'dependencies', value: ['pushed_delivery_orders', 'late_delivery_orders'] },
]

/**
 * Doubles the late orders in the on-time rate and drops the fake-orders term. It differs from the formula in the
 * committed library and from the one the demo proposal produces, so a proposal built on it always changes the
 * metric and moves the sample city's scores, whatever decision text the table holds.
 */
export const DOUBLE_LATE_PATCH = { op: 'set', target: 'delivery_on_time_rate', path: 'formula.ast', value: { op: 'div', args: [{ op: 'sub', args: [{ ref: 'pushed_delivery_orders' }, { op: 'mul', args: [{ ref: 'late_delivery_orders' }, { const: 2 }] }] }, { ref: 'pushed_delivery_orders' }] } }
export const DOUBLE_LATE_DISPLAY = '(推配送订单 − 配送超时单量 × 2) ÷ 推配送订单'

/** Test runner that never runs the suite. */
export const passingTests = async () => ({ ok: true, pass: 7, fail: 0, durationMs: 3, tail: '' })
export const failingTests = async () => ({ ok: false, pass: 6, fail: 1, durationMs: 3, tail: 'not ok 1 - pinned old behaviour' })

/**
 * What the host writes into data/library while it runs: confirmations, reviews, annotations, proposals. A temporary
 * library starts without them, so a decision someone confirmed or a review written in the real repository does
 * not change what a test sees.
 */
export function isRuntimeState(rel) {
  const parts = rel.split(/[\\/]/)
  return parts[0] === 'proposals' || parts[0] === 'reviews' || parts[0] === 'annotations' || /^dsa\.db/.test(parts[0])
    || (parts[0] === 'decisions' && /\.confirmations\.json$/.test(parts[parts.length - 1]))
}

function copyCommitted(root) {
  const source = join(REPO, 'data/library')
  cpSync(source, root, { recursive: true, filter: from => !isRuntimeState(relative(source, from)) })
}

let committed = null
/**
 * A read-only store over the committed library: one temporary copy per test process without runtime state,
 * removed when the process exits. Tests that only read use it instead of new LibraryStore() on the live data/library.
 */
export function committedStore() {
  if (committed) return committed
  const dir = mkdtempSync(join(tmpdir(), 'dsa-committed-'))
  copyCommitted(join(dir, 'data/library'))
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
  committed = new LibraryStore(join(dir, 'data/library'))
  return committed
}

export function tempLibrary(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsa-proposals-'))
  const root = join(dir, 'data/library')
  copyCommitted(root)
  const store = new LibraryStore(root)
  const service = new ProposalService(store, { repoRoot: REPO, runTests: passingTests, ...options })
  return { dir, root, store, service, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/** A temporary library with the services the compute tools use: store, run store (runs under the temp dir), proposal service. */
export function tempHost(options = {}) {
  const t = tempLibrary(options)
  const runStore = new RunStore(t.store, { pipeline: () => t.service.pipeline(), sample: () => t.service.sample(), engineVersion: () => t.service.engineVersion(), dir: join(t.dir, 'data/runs') })
  return { ...t, runStore, svc: { store: t.store, runStore, proposalService: t.service } }
}

/** Hash of every file below `root` outside proposals/ and the audit log, by relative path. */
export function snapshot(root) {
  const out = {}
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) { if (entry.name !== 'proposals') walk(full) } else if (!/^dsa\.db/.test(entry.name)) out[relative(root, full)] = createHash('sha1').update(readFileSync(full)).digest('hex')
    }
  }
  walk(root)
  return out
}

export const APPROVAL = { outcome: 'allowed-once', via: 'test', at: '2026-10-17T00:00:00.000Z' }
