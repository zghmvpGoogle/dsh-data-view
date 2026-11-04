// Shared helpers of the tools that compute on the engine run store: result ids, number formatting, tagged numbers.
import { formatCount, formatMinutes, formatPlain, formatRatio, formatScore, MISSING } from '@dsa/fixtures'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { TaggedNumber } from '@dsa/fixtures'
import type { LibraryStore } from '@dsa/library-host/store'
import type { LibraryDoc, LibraryIndexEntry, RunRecord } from '@dsa/library-host/client'
import type { ProposalService, RunStore, SettlementStore, SettlementSummary } from '@dsa/library-host'
import type { DateRange, Warehouse } from './warehouse.ts'

/** What the compute tools need of the library host (`ctx.dsaLibrary`), plus an optional injected warehouse. */
export interface RunServices {
  store: LibraryStore
  runStore: RunStore
  proposalService: ProposalService
  /** Settlement runs; a published one is the month's baseline (publishedRun). Absent in tests that do not need it. */
  settlementStore?: SettlementStore
  /** Injected warehouse. `null` forces the sample city; omit to read DSA_DATASOURCE. */
  warehouse?: Warehouse | null
}

/** Where every number of these tools comes from until real data access exists (Stage E). */
export const SAMPLE_SOURCE = '样例数据（engine/fixtures/sample-city.json，20 个站点，按所选城市的库计算）'
export const SAMPLE_NOTE = '数据来自样例城市（构造值，不是真实经营数据），所有数字只能当作假设使用；真实取数接入前不能用于结算或对外结论。'

const norm = (s: unknown): string => String(s ?? '').replace(/\s+/g, '').toLowerCase()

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

/**
 * The from / to of a compute call as days inside the version's month (`period` is YYYY-MM). A missing end is the
 * month's first or last day; the whole month is `range: null`. Dates outside the month are an error, so a question
 * about other days never silently gets the month's numbers.
 */
export function dateRangeOf(args: Readonly<Record<string, unknown>>, period: string): { range: DateRange | null } | { error: string } {
  const given = (key: string): string => (typeof args[key] === 'string' ? String(args[key]).trim().replace(/\//g, '-') : '')
  const from = given('from'), to = given('to')
  if (!from && !to) return { range: null }
  const match = /^(\d{4})-(\d{2})$/.exec(period)
  if (!match) return { error: `方案版本的考核月 ${period} 不是 YYYY-MM，不能按日期截取` }
  const last = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate()
  const first = `${period}-01`, end = `${period}-${String(last).padStart(2, '0')}`
  const range = { from: from || first, to: to || end }
  for (const day of [range.from, range.to]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: `日期 ${day} 要写成 YYYY-MM-DD（这个方案版本的考核月是 ${period}）` }
    if (day < first || day > end) return { error: `日期 ${day} 不在这个方案版本的考核月 ${period}（${first} 至 ${end}）里；别的月份要选那个月的方案版本` }
  }
  if (range.from > range.to) return { error: `开始日期 ${range.from} 晚于结束日期 ${range.to}` }
  return { range: range.from === first && range.to === end ? null : range }
}

/** `10-01 至 10-10（10 天）` */
export function rangeText(range: DateRange): string {
  const days = Math.round((Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / 86_400_000) + 1
  return `${range.from.slice(5)} 至 ${range.to.slice(5)}（${days} 天）`
}

/** A value in the unit the library uses (ratio is a fraction). */
export function fmtValue(value: number | null | undefined, unit: string | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  // ui-guidelines 4.11: one writing for each unit, shared with the page (@dsa/fixtures format)
  switch (unit) {
    case 'ratio': return formatRatio(value)
    case 'minute': return formatMinutes(value)
    case 'order': return `${formatCount(value)} 单`
    case 'count': return `${Number.isInteger(value) ? formatCount(value) : formatPlain(value, 2)} 个`
    case 'point': return `${formatScore(value)} 分`
    default: return formatPlain(value, 4)
  }
}

export const fmtScore = (value: number | null | undefined): string => (value === null || value === undefined || !Number.isFinite(value) ? MISSING : `${formatScore(value)} 分`)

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

const liveScope = new AsyncLocalStorage<true>()

/**
 * Run `work` reading the warehouse now even where the month has a published settlement (按当前数据试算 of the 结果
 * tab): inside it `publishedRun` finds nothing, so the tools compute a trial on the current data.
 */
export function onLiveData<T>(work: () => Promise<T>): Promise<T> {
  return liveScope.run(true, work)
}

/**
 * The run of the version's published settlement (its city and month), put back in the run store when the runs dir no
 * longer has it; null when the month has none, or inside `onLiveData`. Tools read it instead of the warehouse so the
 * numbers stay the settled ones after the warehouse changes.
 */
export function publishedRun(svc: RunServices, entry: LibraryIndexEntry): { run: RunRecord; settlement: SettlementSummary } | null {
  if (liveScope.getStore()) return null
  const settlement = svc.settlementStore?.published(entry.scope.values.join('、'), entry.period)
  if (!settlement || settlement.versionId !== entry.versionId) return null
  const run = svc.settlementStore!.run(settlement.id)
  if (!run) return null
  svc.runStore.restore(run)
  return { run, settlement }
}

/**
 * How a warehouse run stands to the month's settlement: the published settlement itself, or a trial (试算) the
 * settlement does not cover. Null for the sample city, a date-range trial or a what-if scenario, which say so already.
 */
export function baselineOf(svc: RunServices, run: RunRecord): { kind: 'settlement'; settlement: SettlementSummary } | { kind: 'trial'; published: SettlementSummary | null } | null {
  if (!svc.settlementStore || run.source === 'sample' || run.scenarioOf || (run.input?.facts as { range?: unknown } | undefined)?.range) return null
  const entry = svc.store.entry(run.versionId)
  if (!entry) return null
  const published = svc.settlementStore.published(entry.scope.values.join('、'), entry.period)
  return published?.runId === run.id ? { kind: 'settlement', settlement: published } : { kind: 'trial', published }
}

/** Station name from a run. */
export const stationName = (run: RunRecord, id: string): string => run.stationNames[id] ?? id

/** The station id of a trace id `<station>/<kind>/<object>`. */
export const stationOf = (traceId: string): string => traceId.split('/')[0] ?? ''
