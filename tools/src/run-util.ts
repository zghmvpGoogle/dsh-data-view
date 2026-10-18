// Shared helpers of the tools that compute on the engine run store: result ids, number formatting, tagged numbers.
import type { TaggedNumber } from '@dsa/fixtures'
import type { LibraryStore } from '@dsa/library-host/store'
import type { LibraryDoc, LibraryIndexEntry, RunRecord } from '@dsa/library-host/client'
import type { ProposalService, RunStore } from '@dsa/library-host'
import type { Warehouse } from './warehouse.ts'

/** What the compute tools need of the library host (`ctx.dsaLibrary`), plus an optional injected warehouse. */
export interface RunServices {
  store: LibraryStore
  runStore: RunStore
  proposalService: ProposalService
  /** Injected warehouse. `null` forces the sample city; omit to read DSA_DATASOURCE. */
  warehouse?: Warehouse | null
}

/** Where every number of these tools comes from until real data access exists (Stage E). */
export const SAMPLE_SOURCE = '样例数据（engine/fixtures/sample-city.json，20 个站点，按所选城市的库计算）'
export const SAMPLE_NOTE = '数据来自样例城市（构造值，不是真实经营数据），所有数字只能当作假设使用；真实取数接入前不能用于结算或对外结论。'

const norm = (s: unknown): string => String(s ?? '').replace(/\s+/g, '').toLowerCase()
const round = (v: number, digits: number): number => Math.round(v * 10 ** digits) / 10 ** digits

/** `res_<metric>@<run>` names a metric_compute result, `sc_<rule>@<run>` a score_compute result. */
const RESULT_ID = /^(res|sc)_(.+)@(run-[0-9a-f]{12})$/

export function resultIdOf(kind: 'res' | 'sc', object: string, runId: string): string {
  return `${kind}_${object}@${runId}`
}

/** The metric or rule and the run a result id points at; null when it is not one of ours. */
export function parseResultId(id: unknown): { kind: 'res' | 'sc'; object: string; runId: string } | null {
  const m = typeof id === 'string' ? RESULT_ID.exec(id.trim()) : null
  return m ? { kind: m[1] as 'res' | 'sc', object: m[2]!, runId: m[3]! } : null
}

/** A value in the unit the library uses (ratio is a fraction). */
export function fmtValue(value: number | null | undefined, unit: string | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  switch (unit) {
    case 'ratio': return `${round(value * 100, 2).toFixed(2)}%`
    case 'minute': return `${round(value, 2)} 分钟`
    case 'order': return `${round(value, 0)} 单`
    case 'count': return `${round(value, 2)} 个`
    case 'point': return `${round(value, 2)} 分`
    default: return String(round(value, 4))
  }
}

export const fmtScore = (value: number | null | undefined): string => (value === null || value === undefined || !Number.isFinite(value) ? '—' : `${round(value, 1).toFixed(1)} 分`)

/** A number computed from sample data: tagged 假设, linked to its trace in the run when it has one. */
export function sampled(v: number, text: string, trace?: string, run?: string): TaggedNumber {
  return { v, tag: 'assumed', text, ...(trace ? { trace } : {}), ...(trace && run ? { run } : {}) }
}

export function median(values: number[]): number | null {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}

/** The library version a call is about: versionId or city when given, else the first current one (Guangzhou, the sample's city). */
export function pickEntry(store: LibraryStore, args: Readonly<Record<string, unknown>>): LibraryIndexEntry | null {
  const versionId = typeof args.versionId === 'string' ? args.versionId.trim() : ''
  const city = typeof args.city === 'string' ? args.city.trim() : ''
  if (versionId) return store.resolveVersion(versionId)
  if (city) return store.resolveVersion(city)
  const all = store.index()
  return all.find(e => e.state === 'current') ?? all[0] ?? null
}

/** A metric by id, name or alias. */
export function findMetric(doc: LibraryDoc, name: string): any | null {
  const q = norm(name)
  return (doc.metrics ?? []).find((m: any) => [m.id, m.name, ...(m.aliases ?? [])].some(n => norm(n) === q)) ?? null
}

/** A scoring rule by id or item name, or the first rule of a metric. */
export function findRule(doc: LibraryDoc, name: string, metricId?: string): any | null {
  const q = norm(name)
  const rules = doc.scoringRules ?? []
  return (q ? rules.find((r: any) => norm(r.id) === q || norm(r.item) === q) : undefined) ?? (metricId ? rules.find((r: any) => r.metric === metricId) : undefined) ?? null
}

/** The stored run behind a result id, with its library entry and document. */
export function loadRun(svc: RunServices, runId: string): { run: RunRecord; entry: LibraryIndexEntry; doc: LibraryDoc } | null {
  const run = svc.runStore.get(runId)
  const entry = run ? svc.store.entry(run.versionId) : null
  const doc = run ? svc.store.doc(run.versionId) : null
  return run && entry && doc ? { run, entry, doc } : null
}

/** Station name from a run. */
export const stationName = (run: RunRecord, id: string): string => run.stationNames[id] ?? id

/** The station id of a trace id `<station>/<kind>/<object>`. */
export const stationOf = (traceId: string): string => traceId.split('/')[0] ?? ''
