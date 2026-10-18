// Version comparison: what differs between two library versions, and what that does to the numbers. Both versions are run
// through the run store on the same input (the stored runs are reused when the library and input are unchanged), so the
// impact is the engine's own result before and after, station by station, never an estimate.
import type { LibraryStore } from './store.ts'
import type { RunStore } from './runs.ts'
import type { JsonValue,
  FieldDelta, LibraryDoc, LibraryIndexEntry, ObjectDelta, ObjectKind, RunInput, RunRecord, StationImpact, StationOutcome, VersionComparison, VersionRef,
} from './types.ts'

const isPlain = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Key of an array element for matching across versions. */
function keyOf(el: any): string | undefined {
  if (!isPlain(el)) return undefined
  if (el.id !== undefined) return String(el.id)
  if (el.name !== undefined) return String(el.name)
  if (isPlain(el.group)) return Object.entries(el.group).map(([k, v]) => `${k}:${String(v)}`).join(',')
  return undefined
}

/** Field-level differences between two values; arrays of keyed objects match by key, others by index. */
export function deepDiff(a: unknown, b: unknown, path = '', out: FieldDelta[] = []): FieldDelta[] {
  if (same(a, b)) return out
  if (Array.isArray(a) && Array.isArray(b)) {
    const ka = a.map(keyOf), kb = b.map(keyOf)
    const keyed = a.length + b.length > 0 && ka.every(k => k !== undefined) && kb.every(k => k !== undefined) && new Set(ka).size === ka.length && new Set(kb).size === kb.length
    if (keyed) {
      const ma = new Map(a.map(x => [keyOf(x)!, x])), mb = new Map(b.map(x => [keyOf(x)!, x]))
      for (const [k, x] of ma) mb.has(k) ? deepDiff(x, mb.get(k), `${path}[${k}]`, out) : out.push({ path: `${path}[${k}]`, change: 'removed', from: x })
      for (const [k, x] of mb) if (!ma.has(k)) out.push({ path: `${path}[${k}]`, change: 'added', to: x })
      return out
    }
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (i >= a.length) out.push({ path: `${path}[${i}]`, change: 'added', to: b[i] })
      else if (i >= b.length) out.push({ path: `${path}[${i}]`, change: 'removed', from: a[i] })
      else deepDiff(a[i], b[i], `${path}[${i}]`, out)
    }
    return out
  }
  if (isPlain(a) && isPlain(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const p = path ? `${path}.${k}` : k
      if (!(k in a)) out.push({ path: p, change: 'added', to: b[k] as JsonValue })
      else if (!(k in b)) out.push({ path: p, change: 'removed', from: a[k] as JsonValue })
      else deepDiff(a[k], b[k], p, out)
    }
    return out
  }
  out.push({ path, change: 'changed', from: a as JsonValue, to: b as JsonValue })
  return out
}

/** Library arrays compared, in report order; sourceBlocks, validationIssues, testCases and changeLog are not. */
const ARRAYS: [string, ObjectKind][] = [
  ['gradeRules', 'gradeRule'], ['scoringRules', 'scoringRule'], ['targets', 'target'], ['payoutRules', 'payoutRule'], ['overrides', 'override'],
  ['metrics', 'metric'], ['measures', 'measure'], ['entities', 'entity'],
]

const nameOf = (o: any): string => o?.name ?? o?.item ?? o?.id ?? ''
const clip = (v: JsonValue, n = 300): JsonValue => (typeof v === 'string' ? (v.length > n ? `${v.slice(0, n)}…` : v) : v !== null && typeof v === 'object' && JSON.stringify(v).length > n ? `${JSON.stringify(v).slice(0, n)}…` : v)

/** Object-level differences between two library documents (`meta` ignored). */
export function diffLibraries(a: LibraryDoc, b: LibraryDoc, limit = 80): VersionComparison['diff'] {
  const objects: ObjectDelta[] = []
  const counts = { added: 0, removed: 0, changed: 0, unchanged: 0 }
  const compare = (kind: ObjectKind, ao: any | undefined, bo: any | undefined): void => {
    if (!ao || !bo) {
      const change = ao ? 'removed' : 'added'
      counts[change]++
      objects.push({ kind, id: (ao ?? bo).id, name: nameOf(ao ?? bo), change })
      return
    }
    const { meta: _ma, ...xa } = ao, { meta: _mb, ...xb } = bo
    // 覆盖规则的 validity 写着方案期间，每个月都跟着变：不算差异
    const fields = deepDiff(xa, xb).filter(f => !(f.path === 'validity' && f.from === a.scheme?.period && f.to === b.scheme?.period))
    if (!fields.length) { counts.unchanged++; return }
    counts.changed++
    objects.push({
      kind, id: bo.id, name: nameOf(bo), change: 'changed', fieldCount: fields.length,
      fields: fields.slice(0, 40).map(f => ({ path: f.path, change: f.change, ...(f.from !== undefined ? { from: clip(f.from) } : {}), ...(f.to !== undefined ? { to: clip(f.to) } : {}) })),
    })
  }
  for (const [key, kind] of ARRAYS) {
    const la: any[] = (a as any)[key] ?? [], lb: any[] = (b as any)[key] ?? []
    const ma = new Map(la.map(o => [o.id, o])), mb = new Map(lb.map(o => [o.id, o]))
    for (const [id, o] of ma) compare(kind, o, mb.get(id))
    for (const [id, o] of mb) if (!ma.has(id)) compare(kind, undefined, o)
  }
  if (a.aggregation || b.aggregation) compare('aggregation', a.aggregation, b.aggregation)
  const order = { changed: 0, added: 1, removed: 2 }
  objects.sort((x, y) => order[x.change] - order[y.change])
  return { counts, objects: objects.slice(0, limit), truncated: objects.length > limit }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const round = (v: number): number => Math.round(v * 1e6) / 1e6

/** Per-station total, grade and net payout of a stored run. */
export function outcomes(run: RunRecord): Map<string, StationOutcome> {
  const out = new Map<string, StationOutcome>()
  const at = (id: string): StationOutcome => {
    let o = out.get(id)
    if (!o) out.set(id, o = { total: null, grade: null, net: null })
    return o
  }
  for (const s of run.result?.scores ?? []) at(s.station).total = num(s.total?.value)
  for (const g of run.result?.grades ?? []) at(g.station).grade = typeof g.grade === 'string' ? g.grade : null
  for (const p of run.result?.payout?.stations ?? []) at(p.station).net = num(p.net)
  return out
}

const refOf = (e: LibraryIndexEntry): VersionRef => ({ versionId: e.versionId, label: e.label, city: e.scope.values.join('、'), period: e.period, state: e.state })

export class CompareService {
  private readonly store: LibraryStore
  private readonly runs: RunStore

  constructor(store: LibraryStore, runs: RunStore) {
    this.store = store
    this.runs = runs
  }

  /**
   * Compare two versions: the object and field differences of their libraries, and the engine's result for each on the
   * same input (the connected data source when one is registered, otherwise the sample city adapted to each version's city).
   * @throws when a version is unknown or a run fails.
   */
  async compare(fromVersionId: string, toVersionId: string, input?: RunInput): Promise<VersionComparison> {
    const a = this.store.resolveVersion(fromVersionId), b = this.store.resolveVersion(toVersionId)
    if (!a) throw new Error(`没有指标库版本 ${fromVersionId}`)
    if (!b) throw new Error(`没有指标库版本 ${toVersionId}`)
    const da = this.store.doc(a.versionId), db = this.store.doc(b.versionId)
    if (!da || !db) throw new Error('指标库文件读取失败')
    const [runA, runB] = [await this.runs.compute(a.versionId, input), await this.runs.compute(b.versionId, input)]
    const ra = this.runs.get(runA.id)!, rb = this.runs.get(runB.id)!
    const before = outcomes(ra), after = outcomes(rb)
    const ids = [...new Set([...before.keys(), ...after.keys()])].sort()
    const delta = (x: number | null | undefined, y: number | null | undefined): number | null => (x == null || y == null ? null : round(y - x))
    const stations: StationImpact[] = ids.map(station => {
      const x = before.get(station) ?? null, y = after.get(station) ?? null
      return {
        station, name: rb.stationNames[station] ?? ra.stationNames[station] ?? station, before: x, after: y,
        totalDelta: delta(x?.total, y?.total), gradeChanged: (x?.grade ?? null) !== (y?.grade ?? null), netDelta: delta(x?.net, y?.net),
      }
    })
    const sum = (m: Map<string, StationOutcome>): number => round([...m.values()].reduce((n, o) => n + (o.net ?? 0), 0))
    return {
      from: refOf(a), to: refOf(b), sameCity: a.scope.values.join('、') === b.scope.values.join('、'),
      diff: diffLibraries(da, db), input: input !== undefined ? 'custom' : runA.source, runs: { from: runA, to: runB },
      impact: {
        stations,
        summary: {
          stations: stations.length,
          totalChanged: stations.filter(s => s.totalDelta !== null && s.totalDelta !== 0).length,
          gradeChanged: stations.filter(s => s.gradeChanged).length,
          payoutChanged: stations.filter(s => s.netDelta !== null && s.netDelta !== 0).length,
          maxTotalDelta: round(Math.max(0, ...stations.map(s => Math.abs(s.totalDelta ?? 0)))),
          poolBefore: num(ra.result?.payout?.pool?.value), poolAfter: num(rb.result?.payout?.pool?.value),
          netBefore: sum(before), netAfter: sum(after),
        },
      },
    }
  }
}
