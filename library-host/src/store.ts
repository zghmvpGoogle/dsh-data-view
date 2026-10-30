// Plain loading and query logic for data/library, free of dsh dependencies so tests and tools can use it directly.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { annotationRel, sanitizeAnnotationFile } from './annotations.ts'
import { AuditLog } from './audit.ts'
import { resolveColumn } from './lineage.ts'
import type {
  AnnotationFile, DecisionConfirmations, DecisionImpactFile, DecisionImpactLevel, DecisionImpactSummary, DecisionReview, DecisionReviewState, DecisionTable, LibraryDoc, LibraryIndexEntry, LibraryObjectView, LibrarySummary, ObjectKind, SourceBlock, SourceView,
} from './types.ts'

/** Top-level library arrays and the object kind each one holds. */
export const ARRAY_KINDS = {
  entities: 'entity', measures: 'measure', metrics: 'metric', targets: 'target', scoringRules: 'scoringRule',
  gradeRules: 'gradeRule', payoutRules: 'payoutRule', overrides: 'override', testCases: 'testCase',
} as const satisfies Record<string, ObjectKind>

/** Find the library root: explicit path, DSA_LIBRARY_ROOT, then data/library above this module or the working directory. */
export function resolveLibraryRoot(explicit?: string, from: string = import.meta.dirname): string {
  const given = explicit || process.env.DSA_LIBRARY_ROOT
  if (given) return resolvePath(given)
  for (const start of [from, process.cwd()]) {
    for (let dir = resolvePath(start); ; dir = dirname(dir)) {
      if (existsSync(join(dir, 'data/library/index.json'))) return join(dir, 'data/library')
      if (dirname(dir) === dir) break
    }
  }
  return resolvePath(from, '../../data/library')
}

/**
 * Where the host keeps runtime state (confirmations, reviews, annotations, decision proposals, runs, settlements,
 * exports, edited mappings, the audit log): DSA_STATE_DIR, else $DSH_HOME/dsa (DSH_HOME defaults to ~/.dsh). Using the
 * product leaves the data repository as it was (docs/review-2026-10-29.md §6.6).
 */
export function resolveStateDir(explicit?: string, env: Record<string, string | undefined> = process.env): string {
  const given = explicit || env.DSA_STATE_DIR?.trim()
  if (given) return resolvePath(given)
  return join(env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'dsa')
}

interface Cached<T> { mtime: number; value: T }

/** A decision at or above this confidence counts as passed without anyone confirming it (用户 2026-10-26). */
export const AUTO_PASS_CONFIDENCE = 0.8

const CONFIRMATIONS_FORMAT = 'dsa-decision-confirmations/1'

/** Scheme tree block as stored in source/tree.slim.json. */
interface TreeBlock { kind: string; text?: string; level?: number; cells?: { r: number; c: number; text: string }[]; items?: { text: string }[] }

const ADDRESS = /^b(\d+)(?:r(\d+)c(\d+)|i(\d+))?(?:_\d+)?$/

export class LibraryStore {
  readonly root: string
  /**
   * Directory of the runtime state, laid out like the library root (decisions/<period>.confirmations.json,
   * reviews/, annotations/, proposals/). Without the option it is the library root itself, as tests use it.
   */
  readonly stateDir: string
  private auditLog: AuditLog | undefined
  private cache = new Map<string, Cached<unknown>>()
  /** Reviewed library documents by version, rebuilt when the library, the decision table or the confirmations change. */
  private reviewed = new Map<string, { raw: unknown; table: unknown; confirmations: unknown; impact: unknown; value: LibraryDoc }>()
  private watcher: FSWatcher | undefined

  constructor(root: string = resolveLibraryRoot(), options: { stateDir?: string } = {}) {
    this.root = resolvePath(root)
    this.stateDir = options.stateDir ? resolvePath(options.stateDir) : this.root
  }

  /** The audit log of this state directory (<state dir>/dsa.db). */
  get audit(): AuditLog {
    this.auditLog ??= new AuditLog(join(this.stateDir, 'dsa.db'))
    return this.auditLog
  }

  /**
   * File of a runtime-state record: its copy in the state directory, or, when that is missing and the state lives
   * apart from the library, the one a host before the move left beside the library (`scripts/dsa/migrate-state.mjs`
   * moves those).
   */
  statePath(rel: string): string {
    const file = join(this.stateDir, rel)
    if (this.stateDir === this.root || existsSync(file)) return file
    const legacy = join(this.root, rel)
    return existsSync(legacy) ? legacy : file
  }

  /** Write a runtime-state record atomically into the state directory. */
  writeState(rel: string, text: string): string {
    const file = join(this.stateDir, rel)
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, text)
    renameSync(tmp, file)
    // only this file: a coarse mtime could otherwise hand back the record before the write
    this.cache.delete(file)
    return file
  }

  /** Drop every cached file. */
  invalidate(): void {
    this.cache.clear()
  }

  /** Watch the root recursively and invalidate on change; returns a disposer. */
  watch(onChange?: (file: string | null) => void): () => void {
    this.watcher?.close()
    try {
      this.watcher = watch(this.root, { recursive: true }, (_event, file) => {
        this.invalidate()
        onChange?.(file ? String(file) : null)
      })
      this.watcher.on('error', () => {})
    } catch { /* root missing: reads still validate by mtime */ }
    // state written by another process (the page and a conversation share one directory) is read by mtime anyway
    return () => { this.watcher?.close(); this.watcher = undefined }
  }

  /** Read a JSON file below the root, cached until its mtime changes; null when absent. */
  private json<T>(rel: string, file: string = join(this.root, rel)): T | null {
    const key = file
    let mtime: number
    try { mtime = statSync(file).mtimeMs } catch { this.cache.delete(key); return null }
    const hit = this.cache.get(key)
    if (hit && hit.mtime === mtime) return hit.value as T
    const value = JSON.parse(readFileSync(file, 'utf8')) as T
    this.cache.set(key, { mtime, value })
    return value
  }

  /** A runtime-state JSON record (see statePath). */
  private stateJson<T>(rel: string): T | null {
    return this.json<T>(rel, this.statePath(rel))
  }

  index(): LibraryIndexEntry[] {
    return this.json<LibraryIndexEntry[]>('index.json') ?? []
  }

  entry(versionId: string): LibraryIndexEntry | null {
    return this.index().find(e => e.versionId === versionId) ?? null
  }

  /** Resolve a reference to an index entry: versionId, label, `city:period`, a city, or a period. Ambiguous or unknown gives null. */
  resolveVersion(ref: string, period?: string): LibraryIndexEntry | null {
    const entries = this.index()
    const exact = entries.find(e => e.versionId === ref || e.label === ref)
    if (exact) return exact
    const pick = (list: LibraryIndexEntry[]) => {
      const scoped = period ? list.filter(e => e.period === period) : list
      if (scoped.length <= 1) return scoped[0] ?? null
      const current = scoped.filter(e => e.state === 'current').sort((a, b) => b.period.localeCompare(a.period))
      return current[0] ?? null
    }
    const [city, per] = ref.split(':')
    const byCity = entries.filter(e => e.scope.values.includes(city!) && (per === undefined || e.period === per))
    if (byCity.length) return pick(byCity)
    const byPeriod = entries.filter(e => e.period === ref)
    return byPeriod.length === 1 ? byPeriod[0]! : null
  }

  /** library.json as it is on disk, without the decision review overlay of `doc()`; for code that rewrites libraries. */
  rawDoc(versionId: string): LibraryDoc | null {
    const entry = this.entry(versionId)
    return entry ? this.json<LibraryDoc>(`${entry.dir}/library.json`) : null
  }

  /**
   * The library document of a version, or null. Each resolved issue carries `resolution.review` (see decisionReview), and
   * `resolution.provisional` / `scheme.confirmation.provisional` mean pending only: confirmed and auto-passed decisions are
   * settled. library.json itself is not changed; the same inputs give the same object, so callers may key caches on it.
   */
  doc(versionId: string): LibraryDoc | null {
    const entry = this.entry(versionId)
    const raw = entry ? this.json<LibraryDoc>(`${entry.dir}/library.json`) : null
    if (!entry || !raw) return null
    const table = this.decisions(entry.period)
    const confirmations = this.confirmations(entry.period)
    const impact = this.decisionImpact(entry.period)
    const hit = this.reviewed.get(versionId)
    if (hit && hit.raw === raw && hit.table === table && hit.confirmations === confirmations && hit.impact === impact) return hit.value
    const value = reviewDoc(raw, key => this.decisionReview(entry.period, key))
    this.reviewed.set(versionId, { raw, table, confirmations, impact, value })
    return value
  }

  list(): LibrarySummary[] {
    return this.index().flatMap(entry => {
      const doc = this.doc(entry.versionId)
      if (!doc) return []
      const issues = doc.validationIssues ?? []
      const objects = Object.keys(ARRAY_KINDS).reduce((n, key) => n + ((doc as any)[key]?.length ?? 0), doc.aggregation ? 1 : 0)
      return [{
        ...entry,
        provisional: doc.scheme?.confirmation?.provisional === true,
        counts: {
          objects, issues: issues.length,
          openIssues: issues.filter(i => i.status !== 'resolved').length,
          provisionalIssues: issues.filter(i => i.resolution?.provisional === true).length,
        },
      }]
    })
  }

  get(versionId: string): LibraryDoc | null {
    return this.doc(versionId)
  }

  issues(versionId: string): any[] {
    return this.doc(versionId)?.validationIssues ?? []
  }

  decisions(period: string): DecisionTable | null {
    if (!/^[\w.-]+$/.test(period)) return null
    return this.json<DecisionTable>(`decisions/${period}.json`)
  }

  /** decisions/<period>.confirmations.json, or null when nobody has confirmed anything in that period. */
  confirmations(period: string): DecisionConfirmations | null {
    if (!/^[\w.-]+$/.test(period)) return null
    return this.stateJson<DecisionConfirmations>(`decisions/${period}.confirmations.json`)
  }

  /** decisions/<period>.impact.json (scripts/library/decision-impact.mjs), or null when it was never computed. */
  decisionImpact(period: string): DecisionImpactFile | null {
    if (!/^[\w.-]+$/.test(period)) return null
    let impact: DecisionImpactFile | null
    try { impact = this.json<DecisionImpactFile>(`decisions/${period}.impact.json`) } catch { return null }
    // computed from another decision table (a proposal was applied since): not used until the script runs again
    return impact && impact.inputs?.table === this.tableHash(period) ? impact : null
  }

  private tableHashes = new WeakMap<object, string>()

  /** The 16-hex hash of decisions/<period>.json as the impact script takes it. */
  private tableHash(period: string): string | null {
    const table = this.decisions(period)
    if (!table) return null
    let known = this.tableHashes.get(table)
    if (!known) {
      known = createHash('sha256').update(readFileSync(join(this.root, `decisions/${period}.json`), 'utf8')).digest('hex').slice(0, 16)
      this.tableHashes.set(table, known)
    }
    return known
  }

  /**
   * How far one decision of the period's table is settled (review §6.7). A person's confirmation settles it. Otherwise its
   * impact decides when one was computed on the synthetic month: high stays pending until someone confirms it, medium
   * and low pass (medium is sampled weekly); a decision whose alternatives the synthetic month never exercised, or that
   * has none, falls back to its confidence. An interpretation is `engine`; an unknown key is pending.
   */
  decisionReview(period: string, key: string): DecisionReview {
    const table = this.decisions(period)
    const decision = (table?.decisions ?? []).find(d => d?.key === key)
    const interpretation = decision ? undefined : (table?.interpretations ?? []).find((d: any) => d?.key === key)
    const entry = decision ?? interpretation
    const confidence = typeof entry?.confidence === 'number' && Number.isFinite(entry.confidence) ? entry.confidence : null
    const mark = this.confirmations(period)?.confirmed?.[key]
    const found = decision ? this.decisionImpact(period)?.decisions?.[key] : undefined
    const impact = found ? impactSummary(found) : undefined
    const extra = impact ? { impact } : {}
    if (decision && mark) return { key, state: 'confirmed', confidence, by: mark.by, at: mark.at, basis: 'person', ...extra }
    if (interpretation) return { key, state: 'engine', confidence }
    if (impact?.level === 'high') return { key, state: 'pending', confidence, basis: 'impact', ...extra }
    if (impact?.level === 'medium' || impact?.level === 'low') return { key, state: 'auto', confidence, basis: 'impact', ...extra }
    const state: DecisionReviewState = entry && confidence !== null && confidence >= AUTO_PASS_CONFIDENCE ? 'auto' : 'pending'
    return { key, state, confidence, basis: 'confidence', ...extra }
  }

  /** Every decision of the period's table with its review state, the largest impact first (table order among equals). */
  decisionReviews(period: string): DecisionReview[] {
    const reviews = (this.decisions(period)?.decisions ?? []).filter(d => typeof d?.key === 'string').map(d => this.decisionReview(period, d.key))
    return reviews.map((r, i) => ({ r, i })).sort((a, b) => impactRank(b.r.impact) - impactRank(a.r.impact) || a.i - b.i).map(x => x.r)
  }

  /** The keys among `keys` whose decision is still pending in `period` (the ones a card may call 代确认). */
  pendingKeys(period: string, keys: readonly string[]): string[] {
    return keys.filter(key => this.decisionReview(period, key).state === 'pending')
  }

  /**
   * Record that `who` confirmed a decision. Idempotent: confirming again keeps the first confirmation.
   * Only the confirmations file is written; the decision table and the libraries stay as they are.
   */
  confirmDecision(period: string, key: string, who: string, sessionId?: string, now: Date = new Date()): DecisionReview {
    if (!/^[\w.-]+$/.test(period)) throw new Error(`期间不合法：${period}`)
    const table = this.decisions(period)
    if (!table) throw new Error(`没有 ${period} 的决策表`)
    if (!(table.decisions ?? []).some(d => d?.key === key)) throw new Error(`决策表 ${period} 里没有决策 ${key}`)
    const current = this.confirmations(period)
    if (current?.confirmed?.[key]) return this.decisionReview(period, key)
    const next: DecisionConfirmations = {
      format: CONFIRMATIONS_FORMAT, period,
      confirmed: { ...(current?.confirmed ?? {}), [key]: { by: who, at: now.toISOString(), ...(sessionId ? { sessionId } : {}) } },
    }
    this.writeState(`decisions/${period}.confirmations.json`, `${JSON.stringify(next, null, 2)}\n`)
    this.audit.record(who, 'decision.confirm', `decision:${period}:${key}`, sessionId ? { sessionId } : {})
    return this.decisionReview(period, key)
  }

  /** Rows of mappings.json. */
  mappings(): Record<string, any>[] {
    return this.json<{ mappings?: Record<string, any>[] }>('mappings.json')?.mappings ?? []
  }

  /** Every object of a library with its kind. */
  objects(doc: LibraryDoc): { kind: ObjectKind; object: any }[] {
    const out: { kind: ObjectKind; object: any }[] = []
    for (const [key, kind] of Object.entries(ARRAY_KINDS)) for (const object of (doc as any)[key] ?? []) out.push({ kind, object })
    if (doc.aggregation) out.push({ kind: 'aggregation', object: doc.aggregation })
    return out
  }

  /** An object by id with its sources, referencing issues, decision keys and change history. */
  object(versionId: string, id: string): LibraryObjectView | null {
    const doc = this.doc(versionId)
    if (!doc) return null
    const found = this.objects(doc).find(o => o.object?.id === id)
    return found ? this.view(versionId, doc, found.kind, found.object) : null
  }

  /** The lineage id a table header names in `doc` (see lineage.ts resolveColumn), or null. Tools reach it through the store. */
  resolveColumn(doc: LibraryDoc, label: string): string | null {
    return resolveColumn(doc, label)
  }

  /** Build the view for an object already located in `doc`. */
  view(versionId: string, doc: LibraryDoc, kind: ObjectKind, object: any): LibraryObjectView {
    const tree = () => this.tree(versionId)
    const sources = (object.meta?.source ?? []).flatMap((a: string) => {
      const block = this.sourceBlock(doc, a, tree)
      return block ? [block] : []
    })
    const issues = (doc.validationIssues ?? []).filter(i => Array.isArray(i.refs) && i.refs.includes(object.id))
    const resolved = issues.filter(i => i.resolution)
    const decisionKeys = [...new Set<string>(resolved.map(i => i.resolution.decisionKey).filter(Boolean))]
    const changes = (doc.changeLog ?? []).filter(c => c.target === object.id).sort((a, b) => b.seq - a.seq)
    return {
      kind, object, sources, issues, decisionKeys,
      provisional: resolved.some(i => i.resolution.provisional === true),
      changes,
    }
  }

  private tree(versionId: string): { blocks: TreeBlock[] } | null {
    const entry = this.entry(versionId)
    const doc = entry && this.doc(versionId)
    const rel = doc?.scheme?.source?.tree
    return entry && typeof rel === 'string' ? this.json(`${entry.dir}/${rel}`) : null
  }

  /** A registered source block, else one synthesized from the scheme tree (fragment `_n` addresses resolve to their unit). */
  private sourceBlock(doc: LibraryDoc, address: string, tree: () => { blocks: TreeBlock[] } | null): SourceBlock | null {
    const blocks = doc.sourceBlocks ?? []
    const hit = blocks.find(b => b.id === address) ?? blocks.find(b => b.id === address.replace(/_\d+$/, ''))
    if (hit) return hit
    const t = tree()
    const text = t ? resolveAddress(t, address) : undefined
    const m = ADDRESS.exec(address)
    if (text === undefined || !m) return null
    const block = Number(m[1])
    const sibling = blocks.find(b => b.block === block)
    const cell = m[2] !== undefined ? { r: Number(m[2]), c: Number(m[3]) } : null
    return { id: address.replace(/_\d+$/, ''), block, cell, section: sibling?.section ?? sectionOf(t!, block), text }
  }

  /**
   * Annotations of a version (aliases, notes, display names). Empty when the file is missing; null when the version
   * is unknown. Cached until the file's mtime changes; `watch` drops the cache, so an external edit is visible on the
   * next read.
   */
  annotations(versionId: string): AnnotationFile | null {
    const entry = this.entry(versionId)
    if (!entry) return null
    let raw: unknown = null
    try { raw = this.stateJson<unknown>(annotationRel(entry.dir)) } catch { raw = null }
    return sanitizeAnnotationFile(entry.versionId, raw)
  }

  /** Original scheme text at an address with neighbouring blocks of the same section. */
  source(versionId: string, address: string): SourceView | null {
    const doc = this.doc(versionId)
    if (!doc) return null
    const block = this.sourceBlock(doc, address, () => this.tree(versionId))
    if (!block) return null
    const row = block.cell?.r
    const context = (doc.sourceBlocks ?? []).filter(b => b.id !== block.id && b.section === block.section
      && (b.block === block.block ? row !== undefined && b.cell?.r === row : Math.abs(b.block - block.block) <= 1))
    return { address, section: block.section || null, text: block.text, context }
  }
}

/** Resolve a source address against a scheme tree: `b31` block, `b22r4c4` cell, `b34i2` list item; `_n` names a fragment of that unit. */
export function resolveAddress(tree: { blocks: TreeBlock[] }, address: string): string | undefined {
  const m = ADDRESS.exec(address)
  const block = m ? tree.blocks[Number(m[1])] : undefined
  if (!m || !block) return undefined
  if (m[2] !== undefined) return block.cells?.find(c => c.r === Number(m[2]) && c.c === Number(m[3]))?.text
  if (m[4] !== undefined) return block.items?.[Number(m[4])]?.text
  if (block.kind === 'list') return block.items?.map(i => i.text).join('\n')
  if (block.kind === 'table') return block.cells?.map(c => c.text).join('\n')
  return block.text
}

/** Section number of the nearest heading before a block. */
function sectionOf(tree: { blocks: TreeBlock[] }, block: number): string {
  for (let i = block; i >= 0; i--) {
    const b = tree.blocks[i]
    if (b?.kind === 'heading') return /^\s*(\d+(?:\.\d+)*|附则\s*\d)/.exec(b.text ?? '')?.[1]?.replace(/\s+/g, '') ?? ''
  }
  return ''
}

const LEVEL_RANK: Record<DecisionImpactLevel, number> = { high: 4, medium: 3, untested: 2, none: 1, low: 0 }

/** Order of the review queue: level, then the money and the stations an alternative moves. */
function impactRank(impact: DecisionImpactSummary | undefined): number {
  if (!impact) return 1e15
  return LEVEL_RANK[impact.level] * 1e12 + Math.min(impact.payout, 1e9) * 1e2 + Math.min(impact.gradeStations, 99)
}

/** The review-facing part of one decision's impact: the largest effect of each alternative over the cities. */
function impactSummary(d: DecisionImpactFile['decisions'][string]): DecisionImpactSummary {
  return {
    level: d.level, gradeStations: d.gradeStations, totalStations: d.totalStations, payout: d.payout, maxStation: d.maxStation,
    alternatives: (d.alternatives ?? []).map(a => {
      const cities = Object.values(a.cities ?? {})
      const ok = cities.filter(c => !c.error)
      const error = cities.find(c => c.error)?.error
      return {
        label: a.label, ...(a.decision ? { decision: a.decision } : {}),
        gradeStations: Math.max(0, ...ok.map(c => c.gradeStations ?? 0)), totalStations: Math.max(0, ...ok.map(c => c.totalStations ?? 0)),
        payout: Math.max(0, ...ok.map(c => c.payout ?? 0)), maxStation: Math.max(0, ...ok.map(c => c.maxStation ?? 0)),
        ...(error ? { error } : {}),
      }
    }),
    ...(d.note ? { note: d.note } : {}),
  }
}

/**
 * A copy of `raw` with each resolved issue's decision review: `resolution.review` and `resolution.provisional`
 * (pending only), and `scheme.confirmation.provisional` true while any resolved issue is pending.
 */
function reviewDoc(raw: LibraryDoc, review: (key: string) => DecisionReview): LibraryDoc {
  const issues = (raw.validationIssues ?? []).map((issue: any) => {
    const key = issue?.resolution?.decisionKey
    if (typeof key !== 'string' || !key) return issue
    const r = review(key)
    return { ...issue, resolution: { ...issue.resolution, review: r, provisional: r.state === 'pending' } }
  })
  const confirmation = raw.scheme?.confirmation
  const doc: any = { ...raw, validationIssues: issues }
  if (confirmation?.provisional === true) {
    const pending = issues.some((i: any) => i?.resolution?.provisional === true)
    doc.scheme = { ...raw.scheme, confirmation: { ...confirmation, provisional: pending } }
  }
  return doc as LibraryDoc
}
