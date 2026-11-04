// Build an engine city input from a read-only data source and a mapping file.
// Table and column names are quoted; value expressions and filters are trusted mapping text and spliced as-is.
// Placeholders ({city}, {from}, {to}, {period}) are never interpolated — the driver binds them.

import { quoteIdent } from './sql.ts'
import type { DataSource, Scalar } from './types.ts'

export interface MappingRow {
  kind: 'entity' | 'measure' | 'param' | 'fact' | 'day'
  target: string
  /**
   * Whole query for any kind: entity rows return key, name and group columns; `day` rows return key, date and value
   * (the query is already daily — there is no separate `dailySql`); others return key and value.
   */
  sql?: string
  /** Whole query for the daily read of a measure that has `sql`: key, date and value. */
  dailySql?: string
  table?: string
  value?: string
  keyColumn?: string
  dateColumn?: string
  monthColumn?: string
  filter?: string
  rule?: string
  name?: string
  /**
   * Statistics window other than the calendar month: it ends on `cutoffDay` of the month and starts the day after
   * `cutoffDay` of the previous month, except in `firstPeriod`, which starts on the 1st (e.g. 4.17: first month
   * 1–28, then 29th of last month to the 28th). Only for `dateColumn` mappings.
   */
  window?: { cutoffDay: number; firstPeriod?: string }
  [k: string]: unknown
}

export interface BuildOptions {
  ds: DataSource
  mappings: MappingRow[]
  lib: any
  city: string
  period: string
  versionId?: string
  dailyMeasures?: string[]
  previousMeasures?: string[]
  /** The source holds synthetic data; the input's note says so. */
  synthetic?: boolean
  /**
   * Days inside the period to read instead of the whole month (a date-range trial, e.g. 10-01..10-10). Date-column
   * mappings read only these days, in place of their own statistics window; month-column mappings cannot be split,
   * stay whole-month and are listed in `report.wholeMonth`. Previous-month mappings are unchanged.
   */
  range?: { from: string; to: string }
}

export interface BuildReport {
  stations: number
  measures: { id: string; mapped: boolean; nulls: number }[]
  params: number
  queries: number
  missing: { station: string; measure: string }[]
  /** Previous-month measures a station that is not new in this month has no value for (improvement items need them). */
  previousMissing: { station: string; measure: string }[]
  /** Impossible values (negative counts) that were dropped; each is also listed in `missing`. */
  invalid: { station: string; measure: string; value: number }[]
  /** With `range`: measures and params read from a month column, so they hold the whole month. */
  wholeMonth?: string[]
  /**
   * Measures wanted daily (the default set and what the library's daily overrides need) whose mapping can only be read
   * for the whole month (no dateColumn, no dailySql): skipped, not an error (next-optimization-plan 26.4).
   */
  notDaily?: string[]
  /**
   * Station-days written from `kind: 'day'`. `badWeather` counts days that received a `bad` or `severe` flag.
   * `peakBadOrderShare` counts days that received a numeric share (after percent normalization).
   */
  days: { badWeather: number; peakBadOrderShare: number }
  elapsedMs: number
}

interface BindParams {
  city: string
  from: string
  to: string
  period: string
}

interface PeriodRange {
  from: string
  to: string
  prevFrom: string
  prevTo: string
  prevPeriod: string
}

interface Draft {
  id: string
  name: string
  group: Record<string, string>
  opened: string | null
  measures: Record<string, number>
  params: Record<string, Record<string, number>>
  days: Array<{
    date: string
    measures: Record<string, number>
    flags?: { badWeather: 'bad' | 'severe' }
    peakBadOrderShare?: number
  }>
  facts: Record<string, unknown>
  previous?: { measures: Record<string, number>; previous?: { measures: Record<string, number> } }
}

const MAX_ROWS = 1_000_000
const RESERVED = new Set(['key', 'name', 'opened'])
const GROUP_ORDER = ['站点难度', '新老城', '站点类型', '排名区域']
const DEFAULT_DAILY = ['pushed_delivery_orders', 'delivery_reason_cancel_orders']

/** Queries the loader runs at once (foundation-plan F1.1); the PostgreSQL pool holds as many connections. */
export const LOAD_PARALLEL = 4

/** Map with at most `limit` calls in flight; results keep the input order. The first failure rejects. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++
      out[index] = await fn(items[index]!, index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker))
  return out
}

/** Measures the low-achievement override reads per day besides its condition metric (next-optimization-plan 26.4). */
const LOW_ACHIEVEMENT_EXTRAS = ['effective_scheduled_riders', 'station_safety_efficiency']

function formulaRefs(node: any): string[] {
  if (node == null || typeof node !== 'object') return []
  if (node.ref !== undefined) return [String(node.ref)]
  return (Array.isArray(node.args) ? node.args : []).flatMap(formulaRefs)
}

/**
 * Measures the library's daily overrides need per day (next-optimization-plan 26.4): for `low_achievement_as_met`,
 * every measure its `when.daily.metric` formula reads (through other metrics), plus effective scheduled riders and
 * station safety efficiency when the library has them as measures. Read from the library, never hard-coded per city.
 */
export function libraryDailyMeasures(lib: any): string[] {
  const measures = new Set<string>((lib?.measures ?? []).map((m: any) => String(m?.id)))
  const metrics = new Map<string, any>((lib?.metrics ?? []).map((m: any) => [String(m?.id), m]))
  const out = new Set<string>()
  const seen = new Set<string>()
  const walk = (id: string): void => {
    if (seen.has(id)) return
    seen.add(id)
    if (measures.has(id)) { out.add(id); return }
    const metric = metrics.get(id)
    if (!metric) return
    for (const dep of [...formulaRefs(metric.formula?.ast), ...(metric.dependencies ?? []).map(String)]) walk(dep)
  }
  for (const o of lib?.overrides ?? []) {
    const metric = o?.when?.daily?.metric
    if (o?.kind !== 'low_achievement_as_met' || typeof metric !== 'string') continue
    walk(metric)
    for (const id of LOW_ACHIEVEMENT_EXTRAS) if (measures.has(id)) out.add(id)
  }
  return [...out]
}

/** Whether a mapping row can be read per day: a date column, or a whole query with its daily form. */
function readsDaily(row: MappingRow): boolean {
  if (row.sql) return typeof row.dailySql === 'string' && row.dailySql.trim() !== ''
  return Boolean(row.dateColumn) && !row.monthColumn
}
const NEW_EXTRAS = [
  'late_delivery_orders',
  'fake_orders_not_late',
  'severe_late_8_30_orders',
  'severe_late_30_60_orders',
  'severe_late_60_orders',
]
const NEW_DAY_ORDER = [
  'pushed_delivery_orders',
  'late_delivery_orders',
  'fake_orders_not_late',
  'severe_late_8_30_orders',
  'severe_late_30_60_orders',
  'severe_late_60_orders',
  'delivery_reason_cancel_orders',
]
const DEFAULT_PREVIOUS = [
  'red_light_passes',
  'signalized_intersection_passes',
  'wrong_way_distance',
  'travel_distance',
  'speeding_intersection_passes',
  'intersection_passes',
  'helmet_qualified_riders',
  'helmet_sampled_riders',
]

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** The from/to a mapping row binds: the row's own statistics window, else the given params. */
export function windowFor(row: MappingRow, params: { from: string; to: string; period: string }): { from: string; to: string } {
  const w = row.window
  if (!w) return { from: params.from, to: params.to }
  if (!row.dateColumn && !row.sql) throw new Error(`映射 ${row.target} 设了统计窗口，但没有 dateColumn`)
  if (!Number.isInteger(w.cutoffDay) || w.cutoffDay < 1 || w.cutoffDay > 28) throw new Error(`映射 ${row.target} 的统计窗口截止日要在 1–28 之间`)
  const match = /^(\d{4})-(\d{2})$/.exec(params.period)
  if (!match) throw new Error(`bad period ${params.period}`)
  const year = Number(match[1])
  const month = Number(match[2])
  const to = `${year}-${pad(month)}-${pad(w.cutoffDay)}`
  if (w.firstPeriod && params.period <= w.firstPeriod) return { from: `${year}-${pad(month)}-01`, to }
  const start = new Date(Date.UTC(year, month - 2, w.cutoffDay + 1))
  return { from: `${start.getUTCFullYear()}-${pad(start.getUTCMonth() + 1)}-${pad(start.getUTCDate())}`, to }
}

function periodRange(period: string): PeriodRange {
  const match = /^(\d{4})-(\d{2})$/.exec(period)
  if (!match) throw new Error(`bad period ${period}`)
  const year = Number(match[1])
  const month = Number(match[2])
  if (month < 1 || month > 12) throw new Error(`bad period ${period}`)
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const prevEnd = new Date(Date.UTC(year, month - 1, 0))
  const py = prevEnd.getUTCFullYear()
  const pm = prevEnd.getUTCMonth() + 1
  const prevPeriod = `${py}-${pad(pm)}`
  return {
    from: `${year}-${pad(month)}-01`,
    to: `${year}-${pad(month)}-${pad(dim)}`,
    prevFrom: `${prevPeriod}-01`,
    prevTo: `${prevPeriod}-${pad(prevEnd.getUTCDate())}`,
    prevPeriod,
  }
}

/** A range inside the period's month, or null when it is the whole month. */
export function rangeWithin(given: { from?: string; to?: string }, period: string): { from: string; to: string } | null {
  const month = periodRange(period)
  const from = given.from || month.from
  const to = given.to || month.to
  for (const day of [from, to]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) throw new Error(`日期 ${day} 不是 YYYY-MM-DD`)
    if (day < month.from || day > month.to) throw new Error(`日期 ${day} 不在 ${period}（${month.from} 至 ${month.to}）里`)
  }
  if (from > to) throw new Error(`开始日期 ${from} 晚于结束日期 ${to}`)
  return from === month.from && to === month.to ? null : { from, to }
}

function inclusiveDays(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`)
  const end = Date.parse(`${to}T00:00:00Z`)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) throw new Error(`bad date span ${from}..${to}`)
  return Math.round((end - start) / 86_400_000) + 1
}

const BAD_WEATHER: Record<string, 'bad' | 'severe'> = {
  '比较恶劣': 'bad',
  '比较恶劣天气': 'bad',
  bad: 'bad',
  '非常恶劣': 'severe',
  '非常恶劣天气': 'severe',
  severe: 'severe',
}

interface DayMark {
  badWeather?: 'bad' | 'severe'
  peakBadOrderShare?: number
}

/** Keep integer results as integers and strip binary dust (within 1e-9) so ratios match the warehouse truth. */
function normalizeNumber(value: unknown): number | null {
  if (typeof value === 'bigint') value = Number(value)
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (Number.isInteger(value)) return value
  const nearest = Math.round(value)
  if (Math.abs(value - nearest) <= 1e-9) return nearest
  const cleaned = Number(value.toFixed(12))
  return Math.abs(cleaned - value) <= 1e-9 ? cleaned : value
}

/** `比较恶劣` / `bad` → bad, `非常恶劣` / `severe` → severe. 正常、一般恶劣、空 and anything else stay unmarked. */
function normalizeBadWeather(value: unknown): 'bad' | 'severe' | null {
  if (value == null) return null
  const text = String(value).trim()
  if (!text) return null
  return BAD_WEATHER[text] ?? null
}

/** A number. Values above 1 are percentages (17 → 0.17). 1 stays 1. */
function normalizeShare(value: unknown): number | null {
  let n = normalizeNumber(value)
  if (n == null && typeof value === 'string') {
    const text = value.trim().replace(/%$/, '').trim()
    if (text) n = normalizeNumber(Number(text))
  }
  if (n == null) return null
  return n > 1 ? n / 100 : n
}

/** Calendar day. A timestamp prefix (`2026-10-01T…` or `2026-10-01 02:00:00`) keeps the date so it joins measure rows. */
function dayKey(value: unknown): string | null {
  if (value == null || value === '') return null
  const text = String(value).trim()
  if (!text) return null
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text)
  return match?.[1] ?? text
}

function dayMark(marks: Map<string, Map<string, DayMark>>, stationId: string, date: string): DayMark {
  let byDate = marks.get(stationId)
  if (!byDate) {
    byDate = new Map()
    marks.set(stationId, byDate)
  }
  let mark = byDate.get(date)
  if (!mark) {
    mark = {}
    byDate.set(date, mark)
  }
  return mark
}

/** Library measures and params of this period that a month column holds, so a date range cannot split them. */
function wholeMonthIds(mappings: MappingRow[], lib: any): string[] {
  const used = new Set((lib.measures as any[]).map(m => String(m.id)))
  // a whole query that does not read {from}/{to} cannot be cut to a date range either
  const monthly = (row: MappingRow): boolean => !!row.monthColumn || (!!row.sql && !/\{(from|to)\}/.test(row.sql))
  const ids = mappings.filter(row => monthly(row) && !isPrevious(row) && (row.kind === 'measure' ? used.has(row.target) : row.kind === 'param'))
    .map(row => (row.kind === 'param' && row.rule && row.name ? `${row.rule}.${row.name}` : row.target))
  return [...new Set(ids)]
}

function isPrevious(row: MappingRow): boolean {
  return row.period === 'previous'
}

function firstOf(rows: MappingRow[], kind: MappingRow['kind'], target?: string): MappingRow | undefined {
  return rows.find(row => row.kind === kind && (target == null || row.target === target))
}

function byTarget(rows: MappingRow[], kind: MappingRow['kind']): Map<string, MappingRow> {
  const map = new Map<string, MappingRow>()
  for (const row of rows) {
    if (row.kind === kind && !map.has(row.target)) map.set(row.target, row)
  }
  return map
}

function groupOf(row: Record<string, Scalar>): Record<string, string> {
  const raw: Record<string, string> = {}
  for (const [col, value] of Object.entries(row)) {
    if (RESERVED.has(col) || value == null) continue
    raw[col] = String(value)
  }
  const group: Record<string, string> = {}
  for (const key of GROUP_ORDER) if (Object.prototype.hasOwnProperty.call(raw, key)) group[key] = raw[key]!
  for (const key of Object.keys(raw)) if (!Object.prototype.hasOwnProperty.call(group, key)) group[key] = raw[key]!
  return group
}

function dayIds(dailyIds: string[], isNew: boolean): string[] {
  if (!isNew) return dailyIds
  const wanted = new Set([...dailyIds, ...NEW_EXTRAS])
  const ordered = NEW_DAY_ORDER.filter(id => wanted.has(id))
  for (const id of dailyIds) if (!ordered.includes(id)) ordered.push(id)
  return ordered
}

/**
 * Aggregate one measure/param/fact mapping.
 * `daily` adds the date column and groups by it; monthly mappings (monthColumn) ignore it.
 */
export function measureSql(row: MappingRow, opts: { daily?: boolean } = {}): string {
  // a whole query (e.g. joining a surrogate-key fact table to its station dimension) is used as written: it returns
  // key and value, and the daily one (`dailySql`) also date; placeholders are bound by the driver as for other rows
  if (row.sql) {
    // a day marker's sql already returns key, date and value; measures keep the monthly sql unless dailySql is set
    if (!opts.daily || row.kind === 'day') return row.sql
    if (typeof row.dailySql !== 'string' || !row.dailySql.trim()) throw new Error(`按日度量 ${row.target} 没有 dailySql`)
    return row.dailySql
  }
  if (!row.table || !row.value || !row.keyColumn) throw new Error(`映射 ${row.target} 缺少 table、value 或 keyColumn`)
  const key = quoteIdent(row.keyColumn)
  const table = quoteIdent(row.table)
  const select = [`${key} as key`]
  const group = [key]
  const where: string[] = []
  if (row.monthColumn) {
    where.push(`${quoteIdent(row.monthColumn)} = {period}`)
  } else if (row.dateColumn) {
    const date = quoteIdent(row.dateColumn)
    if (opts.daily) {
      select.push(`${date} as date`)
      group.push(date)
    }
    where.push(`${date} >= {from}`)
    where.push(`${date} <= {to}`)
  } else {
    throw new Error(`映射 ${row.target} 缺少 dateColumn 或 monthColumn`)
  }
  if (row.filter) where.push(`(${row.filter})`)
  select.push(`${row.value} as value`)
  return `select ${select.join(', ')} from ${table} where ${where.join(' and ')} group by ${group.join(', ')}`
}

/** Daily read of a `kind: 'day'` row: its `sql`, or `measureSql` with the date column (a month column would drop the date). */
function dayMarkerSql(row: MappingRow): string {
  if (typeof row.sql === 'string' && row.sql.trim()) return row.sql
  if (!row.dateColumn) throw new Error(`按日标记 ${row.target} 没有 dateColumn`)
  const { monthColumn: _month, ...daily } = row
  return measureSql(daily as MappingRow, { daily: true })
}

const DAY_TARGETS = new Set(['badWeather', 'peakBadOrderShare'])

function assertDayTarget(row: MappingRow): void {
  if (DAY_TARGETS.has(row.target)) return
  throw new Error(`按日标记 ${row.target} 无法识别，只认 badWeather 和 peakBadOrderShare`)
}

/**
 * Assemble one city-month engine input. Stations are sorted by id.
 * A measure with no mapping, or a station with no value, is omitted and listed in `report.missing`.
 */
export async function buildCityInput(opts: BuildOptions): Promise<{ input: any; report: BuildReport }> {
  const started = Date.now()
  const { ds, mappings, lib, city, period } = opts
  if (!Array.isArray(mappings)) throw new Error('mappings 必须是数组')
  if (!Array.isArray(lib?.measures)) throw new Error('指标库缺少 measures')
  for (const row of mappings) if (row.kind === 'day') assertDayTarget(row)
  const range = periodRange(period)
  const span = opts.range ? rangeWithin(opts.range, period) : null
  const current: BindParams = { city, from: span?.from ?? range.from, to: span?.to ?? range.to, period }
  const previous: BindParams = { city, from: range.prevFrom, to: range.prevTo, period: range.prevPeriod }
  // explicit dailyMeasures are read as given (a missing daily form is an error); the default set adds what the
  // library's daily overrides need and skips measures mapped only by month (report.notDaily)
  const explicitDaily = opts.dailyMeasures !== undefined
  const dailyIds = opts.dailyMeasures ?? [...new Set([...DEFAULT_DAILY, ...libraryDailyMeasures(lib)])]
  const notDaily: string[] = []
  const previousIds = opts.previousMeasures ?? DEFAULT_PREVIOUS
  let queries = 0

  const run = async (sql: string, params: BindParams, row?: MappingRow): Promise<Record<string, Scalar>[]> => {
    queries += 1
    // a date-range trial reads its own days, not the mapping's statistics window
    const window = row && !(span && params === current) ? windowFor(row, params) : {}
    const result = await ds.query(sql, { ...params, ...window }, { maxRows: MAX_ROWS })
    if (result.truncated) throw new Error(`查询被截断（超过 ${MAX_ROWS} 行）`)
    return result.rows
  }

  const entity = firstOf(mappings, 'entity', 'station')
  if (!entity?.sql) throw new Error('缺少站点实体映射')
  const entityRows = await run(entity.sql, current)
  const drafts: Draft[] = []
  const seenIds = new Set<string>()
  for (const row of entityRows) {
    if (row.key == null || seenIds.has(String(row.key))) continue
    const id = String(row.key)
    seenIds.add(id)
    drafts.push({
      id,
      name: row.name == null ? id : String(row.name),
      group: groupOf(row),
      opened: row.opened == null ? null : String(row.opened),
      measures: {},
      params: {},
      days: [],
      facts: {},
    })
  }
  // a library that groups stations by 城市 (e.g. 岳阳 with 湘潭) gets the city the station was read for
  const stationEntity = Array.isArray(lib.entities) ? lib.entities.find((e: any) => e?.id === 'station') : null
  const wantsCity = (stationEntity?.groupAttributes ?? []).some((a: any) => a?.name === '城市')
  if (wantsCity) for (const station of drafts) station.group['城市'] ??= city
  drafts.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const byId = new Map(drafts.map(station => [station.id, station]))

  const measureRows = byTarget(mappings, 'measure')
  const measureReport: BuildReport['measures'] = []
  const missing: BuildReport['missing'] = []
  const invalid: BuildReport['invalid'] = []
  const previousMissing: BuildReport['previousMissing'] = []
  // independent reads run LOAD_PARALLEL at a time; results are applied in library order, so the input is the same
  const measureHits = await mapLimit(lib.measures as any[], LOAD_PARALLEL, async (measure: any) => {
    const row = measureRows.get(String(measure.id))
    return row ? run(measureSql(row, { daily: false }), isPrevious(row) ? previous : current, row) : null
  })
  for (const [index, measure] of (lib.measures as any[]).entries()) {
    const id = String(measure.id)
    const row = measureRows.get(id)
    if (!row) {
      measureReport.push({ id, mapped: false, nulls: drafts.length })
      for (const station of drafts) missing.push({ station: station.id, measure: id })
      continue
    }
    const rows = measureHits[index]!
    const seen = new Set<string>()
    let nulls = 0
    for (const hit of rows) {
      if (hit.key == null) continue
      const station = byId.get(String(hit.key))
      if (!station || seen.has(station.id)) continue
      seen.add(station.id)
      const value = normalizeNumber(hit.value)
      if (value == null || value < 0) {
        nulls += 1
        missing.push({ station: station.id, measure: id })
        if (value != null) invalid.push({ station: station.id, measure: id, value })
        continue
      }
      station.measures[id] = value
    }
    for (const station of drafts) {
      if (seen.has(station.id)) continue
      nulls += 1
      missing.push({ station: station.id, measure: id })
    }
    measureReport.push({ id, mapped: true, nulls })
  }

  let paramsWritten = 0
  const paramRows = mappings.filter(row => row.kind === 'param' && row.rule && row.name)
  const paramHits = await mapLimit(paramRows, LOAD_PARALLEL, row => run(measureSql(row, { daily: false }), isPrevious(row) ? previous : current, row))
  for (const [index, row] of paramRows.entries()) {
    if (!row.rule || !row.name) continue
    const rows = paramHits[index]!
    for (const hit of rows) {
      if (hit.key == null) continue
      const station = byId.get(String(hit.key))
      const value = normalizeNumber(hit.value)
      if (!station || value == null) continue
      const params = (station.params[row.rule] ??= {})
      params[row.name] = value
      paramsWritten += 1
    }
  }

  const newIds = new Set<string>()
  for (const station of drafts) {
    if (!station.opened || station.opened < range.from || station.opened > current.to) continue
    newIds.add(station.id)
    station.facts.newStationDays = inclusiveDays(station.opened, current.to)
    station.facts.newStationFirstDate = station.opened
  }

  const dayWanted = [...new Set([...dailyIds, ...NEW_EXTRAS])]
  const dayValues = new Map<string, Map<string, Map<string, number>>>()
  const dayReads: { id: string; row: MappingRow }[] = []
  for (const id of dayWanted) {
    const row = measureRows.get(id)
    if (!row) continue
    if (!explicitDaily && !readsDaily(row)) {
      notDaily.push(id)
      continue
    }
    if (!row.dateColumn && !row.sql) throw new Error(`按日度量 ${id} 没有 dateColumn`)
    dayReads.push({ id, row })
  }
  const dayHits = await mapLimit(dayReads, LOAD_PARALLEL, ({ row }) => run(measureSql(row, { daily: true }), current, row))
  for (const [index, { id }] of dayReads.entries()) {
    const rows = dayHits[index]!
    const table = new Map<string, Map<string, number>>()
    for (const hit of rows) {
      if (hit.key == null || hit.date == null) continue
      const station = byId.get(String(hit.key))
      const value = normalizeNumber(hit.value)
      const date = dayKey(hit.date)
      if (!station || value == null || !date) continue
      let dates = table.get(station.id)
      if (!dates) {
        dates = new Map()
        table.set(station.id, dates)
      }
      dates.set(date, value)
    }
    dayValues.set(id, table)
  }

  // Day markers share the build's active bounds: a date-range trial, else the row's statistics window (or the month).
  const dayMarks = new Map<string, Map<string, DayMark>>()
  let badWeatherDays = 0
  let shareDays = 0
  const markerRows = [...byTarget(mappings, 'day').values()]
  const markerHits = await mapLimit(markerRows, LOAD_PARALLEL, row => run(dayMarkerSql(row), current, row))
  for (const [index, row] of markerRows.entries()) {
    const bounds = span ?? windowFor(row, current)
    for (const hit of markerHits[index]!) {
      if (hit.key == null) continue
      const station = byId.get(String(hit.key))
      const date = dayKey(hit.date)
      if (!station || !date || date < bounds.from || date > bounds.to) continue
      if (row.target === 'badWeather') {
        const flag = normalizeBadWeather(hit.value)
        if (!flag) continue
        const mark = dayMark(dayMarks, station.id, date)
        if (!mark.badWeather) badWeatherDays += 1
        mark.badWeather = flag
        continue
      }
      const share = normalizeShare(hit.value)
      if (share == null) continue
      const mark = dayMark(dayMarks, station.id, date)
      if (mark.peakBadOrderShare == null) shareDays += 1
      mark.peakBadOrderShare = share
    }
  }

  for (const station of drafts) {
    const marks = dayMarks.get(station.id)
    const baseIds = dayIds(dailyIds, newIds.has(station.id))
    // A bad-weather day is read like a new station (NEW_EXTRAS included). The blend skips a day that lacks them.
    // Days without a flag keep the station's own daily set.
    const flaggedIds = dayIds(dailyIds, true)
    const dates = new Set<string>()
    for (const id of baseIds) {
      const found = dayValues.get(id)?.get(station.id)
      if (!found) continue
      for (const date of found.keys()) dates.add(date)
    }
    if (marks) for (const date of marks.keys()) dates.add(date)
    station.days = [...dates].sort().map(date => {
      const mark = marks?.get(date)
      const ids = mark?.badWeather ? flaggedIds : baseIds
      const measures: Record<string, number> = {}
      for (const id of ids) {
        const value = dayValues.get(id)?.get(station.id)?.get(date)
        if (value != null) measures[id] = value
      }
      const day: Draft['days'][number] = { date, measures }
      if (mark?.badWeather) day.flags = { badWeather: mark.badWeather }
      if (mark?.peakBadOrderShare != null) day.peakBadOrderShare = mark.peakBadOrderShare
      return day
    }).filter(day => Object.keys(day.measures).length > 0 || day.flags?.badWeather != null || day.peakBadOrderShare != null)
  }

  // last month, and the month before it (last month's improvement, for the 持续改善 exemption)
  const beforeLast = periodRange(range.prevPeriod)
  const twoBack: BindParams = { city, from: beforeLast.prevFrom, to: beforeLast.prevTo, period: beforeLast.prevPeriod }
  // reads run concurrently; impossible values are listed after all of them finish, in a fixed order
  const readPrevious = async (row: MappingRow, id: string, params: BindParams, label: string): Promise<{ table: Map<string, number>; bad: BuildReport['invalid'] }> => {
    const table = new Map<string, number>()
    const bad: BuildReport['invalid'] = []
    for (const hit of await run(measureSql(row, { daily: false }), params, row)) {
      if (hit.key == null) continue
      const value = normalizeNumber(hit.value)
      if (value == null) continue
      if (value < 0) {
        if (byId.has(String(hit.key))) bad.push({ station: String(hit.key), measure: `${label}:${id}`, value })
        continue
      }
      table.set(String(hit.key), value)
    }
    return { table, bad }
  }
  const prevValues = new Map<string, Map<string, number>>()
  const twoBackValues = new Map<string, Map<string, number>>()
  const prevReads = previousIds.flatMap(id => { const row = measureRows.get(id); return row ? [{ id, row }] : [] })
  const prevHits = await mapLimit(prevReads.flatMap(read => [{ ...read, params: previous, label: '上月' }, { ...read, params: twoBack, label: '前月' }]), LOAD_PARALLEL,
    read => readPrevious(read.row, read.id, read.params, read.label))
  prevReads.forEach(({ id }, index) => {
    const last = prevHits[index * 2]!, before = prevHits[index * 2 + 1]!
    prevValues.set(id, last.table)
    twoBackValues.set(id, before.table)
    invalid.push(...last.bad, ...before.bad)
  })
  for (const station of drafts) {
    const measures: Record<string, number> = {}
    let any = false
    for (const id of previousIds) {
      const value = prevValues.get(id)?.get(station.id)
      if (value == null) {
        if (prevValues.has(id) && !newIds.has(station.id)) previousMissing.push({ station: station.id, measure: id })
        continue
      }
      measures[id] = value
      any = true
    }
    if (!any) continue
    station.previous = { measures }
    const before: Record<string, number> = {}
    for (const id of previousIds) {
      const value = twoBackValues.get(id)?.get(station.id)
      if (value != null) before[id] = value
    }
    if (Object.keys(before).length) station.previous.previous = { measures: before }
  }

  const factRows = mappings.filter(row => row.kind === 'fact')
  const factHits = await mapLimit(factRows, LOAD_PARALLEL, row => run(measureSql(row, { daily: false }), isPrevious(row) ? previous : current, row))
  for (const [index, row] of factRows.entries()) {
    const rows = factHits[index]!
    for (const hit of rows) {
      if (hit.key == null || hit.value == null || hit.value === '') continue
      const station = byId.get(String(hit.key))
      if (!station) continue
      station.facts[row.target] = typeof hit.value === 'number' ? normalizeNumber(hit.value) : hit.value
    }
  }

  const stations = drafts.map(station => {
    const out: Record<string, unknown> = {
      id: station.id,
      name: station.name,
      group: station.group,
      measures: station.measures,
      params: station.params,
      days: station.days,
      facts: station.facts,
    }
    if (station.previous) out.previous = station.previous
    return out
  })

  return {
    input: {
      versionId: opts.versionId ?? `synthetic-${city}-${period}`,
      facts: {
        note: opts.synthetic ? '合成数仓取数（不是真实经营数据）' : `数仓取数：${ds.label}`,
        source: ds.label,
        period,
        ...(span ? { range: span } : {}),
      },
      stations,
    },
    report: {
      stations: stations.length,
      measures: measureReport,
      params: paramsWritten,
      queries,
      missing,
      previousMissing,
      invalid,
      ...(span ? { wholeMonth: wholeMonthIds(mappings, lib) } : {}),
      ...(notDaily.length ? { notDaily: [...new Set(notDaily)] } : {}),
      days: { badWeather: badWeatherDays, peakBadOrderShare: shareDays },
      elapsedMs: Date.now() - started,
    },
  }
}

/**
 * Join the per-city builds of a version that spans several cities (e.g. 中山、珠海): stations sorted by id,
 * report counts summed; facts come from the first city.
 */
export function mergeCityBuilds(parts: Array<{ input: any; report: BuildReport }>): { input: any; report: BuildReport } {
  const [first] = parts
  if (!first) throw new Error('没有可合并的城市取数')
  if (parts.length === 1) return first
  const stations = parts.flatMap(p => p.input.stations as Array<{ id: string }>).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const report: BuildReport = {
    ...first.report,
    stations: stations.length,
    params: parts.reduce((n, p) => n + p.report.params, 0),
    queries: parts.reduce((n, p) => n + p.report.queries, 0),
    missing: parts.flatMap(p => p.report.missing),
    previousMissing: parts.flatMap(p => p.report.previousMissing),
    invalid: parts.flatMap(p => p.report.invalid),
    ...(parts.some(p => p.report.notDaily?.length) ? { notDaily: [...new Set(parts.flatMap(p => p.report.notDaily ?? []))] } : {}),
    days: {
      badWeather: parts.reduce((n, p) => n + p.report.days.badWeather, 0),
      peakBadOrderShare: parts.reduce((n, p) => n + p.report.days.peakBadOrderShare, 0),
    },
    elapsedMs: parts.reduce((n, p) => n + p.report.elapsedMs, 0),
    measures: first.report.measures.map((m, i) => ({ ...m, nulls: parts.reduce((n, p) => n + (p.report.measures[i]?.nulls ?? 0), 0) })),
  }
  return { input: { ...first.input, stations }, report }
}
