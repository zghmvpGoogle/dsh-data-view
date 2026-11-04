// Field mappings written from the 度量与映射 page and by mapping_save: try a draft on the primary data source, save
// it into that source's mapping file, or remove it. The trial reads through the same buildCityInput the compute tools
// use, restricted to the station entity and the one draft row, so what the trial shows is what compute will read.
// A draft passes when the query runs, at least one station of the city gets a value and no value is negative;
// stations without a value are listed as a warning. Only a passing draft is saved, with verification
// { state: 'verified', by: 'trial' } (the rule the user set on 2026-10-26: a clean trial counts as verified).
import { dropCatalog } from './data-tools.ts'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { MappingRow } from '@dsa/datasource'
import type { LibraryDoc, LibraryIndexEntry } from '@dsa/library-host/client'
import type { Warehouse } from './warehouse.ts'
import { readPath, writePath } from './state.ts'

/** What the page or the assistant fills in. `kind: 'entity'` is the station list and takes `sql` only. */
export interface MappingDraft {
  kind?: 'measure' | 'entity'
  table?: string
  value?: string
  keyColumn?: string
  dateColumn?: string
  monthColumn?: string
  filter?: string
  /**
   * Station list query (entity): selects key, name, optional opened and group columns. For a measure, a whole query
   * that returns key and value (joins allowed, e.g. a surrogate-key fact table to its station dimension), in place of
   * table / value / keyColumn. Binds {city}, {from}, {to}, {period}.
   */
  sql?: string
  /** Daily read of a measure that has `sql`: key, date and value. */
  dailySql?: string
  note?: string
}

export interface MappingTrialRow { station: string; name: string; value: number | null }

/** Result of a trial; `ok` is the pass rule above. Every list is capped; the counts are not. */
export interface MappingTrial {
  ok: boolean
  kind: 'measure' | 'entity'
  target: { id: string; name: string }
  versionId: string
  cities: string[]
  period: string
  source: { id: string; label: string; synthetic: boolean; file: string }
  /** The statement that runs, placeholders unbound. */
  sql: string
  stations: number
  withValue: number
  missing: string[]
  missingCount: number
  negatives: { station: string; value: number }[]
  sample: MappingTrialRow[]
  /** Why it did not pass (empty when ok). */
  problems: string[]
  /** Passed, but worth a look. */
  warnings: string[]
  elapsedMs: number
}

export interface MappingSaved {
  trial: MappingTrial
  row: MappingRow
  file: string
  /** True when an earlier row for the same target was replaced. */
  replaced: boolean
}

const SAMPLE = 20
const MAX_TEXT = { value: 500, filter: 1000, sql: 4000, note: 300 }
const LIST = 20

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** The library measure a query names (id, name or alias), or null. */
export function findMeasure(doc: LibraryDoc, query: string): any | null {
  const q = query.trim().toLowerCase()
  if (!q) return null
  return (doc.measures ?? []).find((m: any) => [m.id, m.name, ...(m.aliases ?? [])].some(n => String(n ?? '').trim().toLowerCase() === q)) ?? null
}

/** Clean a draft; throws a Chinese message on a missing or malformed field. Columns are checked against the table. */
export async function checkDraft(wh: Warehouse, raw: MappingDraft): Promise<MappingDraft & { kind: 'measure' | 'entity' }> {
  const kind = raw?.kind === 'entity' ? 'entity' : 'measure'
  const note = text(raw?.note)
  if (note.length > MAX_TEXT.note) throw new Error(`说明太长（最多 ${MAX_TEXT.note} 个字）`)
  if (kind === 'entity') {
    const sql = text(raw.sql)
    if (!sql) throw new Error('站点映射要写查询：select 站点ID as key, 站点名称 as name …，可以用 {city}、{from}、{to}')
    if (sql.length > MAX_TEXT.sql) throw new Error(`查询太长（最多 ${MAX_TEXT.sql} 个字符）`)
    return { kind, sql, ...(note ? { note } : {}) }
  }
  const whole = text(raw?.sql), dailySql = text(raw?.dailySql)
  if (whole) {
    for (const q of [whole, dailySql]) if (q.length > MAX_TEXT.sql) throw new Error(`查询太长（最多 ${MAX_TEXT.sql} 个字符）`)
    if (!/\bas\s+"?key"?\b/i.test(whole) || !/\bas\s+"?value"?\b/i.test(whole)) throw new Error('整段查询要返回 key（站点ID）和 value 两列：select … as key, … as value …，用 {from}、{to} 或 {period} 卡住考核月')
    if (dailySql && !/\bas\s+"?date"?\b/i.test(dailySql)) throw new Error('按日查询要返回 key、date、value 三列')
    return { kind, sql: whole, ...(dailySql ? { dailySql } : {}), ...(note ? { note } : {}) }
  }
  const table = text(raw?.table), value = text(raw?.value), keyColumn = text(raw?.keyColumn)
  const dateColumn = text(raw?.dateColumn), monthColumn = text(raw?.monthColumn), filter = text(raw?.filter)
  if (!table) throw new Error('要选一张表')
  if (!value) throw new Error('要写取值：选列和汇总方式，或直接写表达式，如 sum("推配单量")')
  if (!keyColumn) throw new Error('要选站点键列（每行属于哪个站点）')
  if (!dateColumn && !monthColumn) throw new Error('要选日期列或月份列，用来只取考核月的数据')
  if (dateColumn && monthColumn) throw new Error('日期列和月份列只选一个')
  if (value.length > MAX_TEXT.value) throw new Error(`取值表达式太长（最多 ${MAX_TEXT.value} 个字符）`)
  if (filter.length > MAX_TEXT.filter) throw new Error(`过滤条件太长（最多 ${MAX_TEXT.filter} 个字符）`)
  if (/;/.test(value) || /;/.test(filter)) throw new Error('取值和过滤条件里不能有分号')
  const tables = await wh.ds.tables()
  if (!tables.some(t => t.name === table)) throw new Error(`主数据库「${wh.label}」里没有表 ${table}`)
  const columns = new Set((await wh.ds.describe(table)).map(c => c.name))
  for (const [label, name] of [['站点键列', keyColumn], ['日期列', dateColumn], ['月份列', monthColumn]] as const) {
    if (name && !columns.has(name)) throw new Error(`表 ${table} 没有${label} ${name}`)
  }
  return { kind, table, value, keyColumn, ...(dateColumn ? { dateColumn } : { monthColumn }), ...(filter ? { filter } : {}), ...(note ? { note } : {}) }
}

/** The mapping row a draft becomes; fields of the row it replaces (statistics window, period) are kept. */
function rowOf(target: string, draft: MappingDraft & { kind: 'measure' | 'entity' }, before: MappingRow | undefined): MappingRow {
  const { verification: _v, origin: _o, session: _s, updatedAt: _u, sql: _sql, table: _t, value: _val, keyColumn: _k, dateColumn: _d, monthColumn: _m, filter: _f, note: _n, dailySql: _ds, ...kept } = (before ?? {}) as MappingRow
  if (draft.kind === 'entity') return { ...kept, kind: 'entity', target, sql: draft.sql!, ...(draft.note ? { note: draft.note } : {}) }
  if (draft.sql) return { ...kept, kind: 'measure', target, sql: draft.sql, ...(draft.dailySql ? { dailySql: draft.dailySql } : {}), ...(draft.note ? { note: draft.note } : {}) } as MappingRow
  return {
    ...kept, kind: 'measure', target, table: draft.table!, value: draft.value!, keyColumn: draft.keyColumn!,
    ...(draft.dateColumn ? { dateColumn: draft.dateColumn } : { monthColumn: draft.monthColumn! }),
    ...(draft.filter ? { filter: draft.filter } : {}),
    ...(draft.note ? { note: draft.note } : {}),
  } as MappingRow
}

function citiesOf(entry: LibraryIndexEntry): string[] {
  return entry.scope.values.length ? entry.scope.values : [entry.label]
}

/** The statement a row runs (entity: its own SQL). */
function sqlOf(wh: Warehouse, row: MappingRow): string {
  if (row.kind === 'entity' || row.sql) return String(row.sql ?? '')
  return wh.measureSql ? wh.measureSql(row) : `select ${row.keyColumn} as key, ${row.value} as value from ${row.table}`
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Try a draft for one library measure (or the station entity) on the warehouse, for every city of the version.
 * @throws on a malformed draft or an unknown measure; a failing query is a trial that did not pass.
 */
/** Measures every station needs per day (the loader's default daily set): their mapping must be readable per day. */
const DAILY_REQUIRED = ['pushed_delivery_orders', 'delivery_reason_cancel_orders']

export async function trialMapping(wh: Warehouse, doc: LibraryDoc, entry: LibraryIndexEntry, query: string, raw: MappingDraft): Promise<MappingTrial> {
  const started = Date.now()
  const draft = await checkDraft(wh, raw)
  const measure = draft.kind === 'entity' ? { id: 'station', name: '站点' } : findMeasure(doc, query)
  if (!measure) throw new Error(`指标库 ${entry.versionId} 里没有度量“${query}”`)
  const target = String(measure.id)
  const before = wh.mappings.find(r => r.kind === draft.kind && r.target === target)
  const row = rowOf(target, draft, before)
  const entities = draft.kind === 'entity' ? [row] : wh.mappings.filter(r => r.kind === 'entity')
  const rows = draft.kind === 'entity' ? entities : [...entities, row]
  const lib = { ...doc, measures: draft.kind === 'entity' ? [] : [measure] }
  const cities = citiesOf(entry)
  const trial: MappingTrial = {
    ok: false, kind: draft.kind, target: { id: target, name: String(measure.name ?? target) }, versionId: entry.versionId, cities, period: entry.period,
    source: { id: wh.id, label: wh.label, synthetic: wh.synthetic, file: wh.mappingsPath },
    sql: (() => { try { return sqlOf(wh, row) } catch (error) { return `（${message(error)}）` } })(),
    stations: 0, withValue: 0, missing: [], missingCount: 0, negatives: [], sample: [], problems: [], warnings: [], elapsedMs: 0,
  }
  if (draft.kind === 'measure' && !entities.length) trial.problems.push('主数据库还没有站点映射：先建站点映射（站点列表），度量才知道属于哪些站点')
  else {
    try {
      for (const city of cities) {
        // a measure the engine needs per day (推配送订单, 配送原因取消) is read daily on purpose, so a whole query without
        // dailySql is refused here instead of being skipped quietly in compute (next-optimization-plan 26.4)
        const dailyMeasures = DAILY_REQUIRED.includes(target) ? [target] : []
        const built = await wh.buildCityInput({ ds: wh.ds, mappings: rows, lib, city, period: entry.period, versionId: entry.versionId, synthetic: wh.synthetic, dailyMeasures })
        const stations = built.input.stations as Array<{ id: string; name?: string; measures?: Record<string, number> }>
        trial.stations += stations.length
        if (draft.kind === 'entity') {
          trial.withValue += stations.length
          for (const s of stations) if (trial.sample.length < SAMPLE) trial.sample.push({ station: s.id, name: s.name ?? s.id, value: null })
          continue
        }
        for (const s of stations) {
          const value = s.measures?.[target]
          if (typeof value === 'number') {
            trial.withValue += 1
            if (trial.sample.length < SAMPLE) trial.sample.push({ station: s.id, name: s.name ?? s.id, value })
          } else {
            trial.missingCount += 1
            if (trial.missing.length < LIST) trial.missing.push(s.id)
          }
        }
        for (const bad of built.report.invalid.filter(i => i.measure === target)) if (trial.negatives.length < LIST) trial.negatives.push({ station: bad.station, value: bad.value })
      }
    } catch (error) {
      trial.problems.push(`查询报错：${message(error)}`)
    }
  }
  if (!trial.problems.length) {
    if (trial.stations === 0) trial.problems.push(draft.kind === 'entity' ? `查询没有返回 ${cities.join('、')} ${entry.period} 的站点` : '没有站点：站点映射在这个城市和月份没有返回站点')
    else if (draft.kind === 'measure' && trial.withValue === 0) trial.problems.push(`${trial.stations} 个站点都没有取到值：检查表、站点键列和日期列是否对得上`)
    else if (trial.negatives.length) trial.problems.push(`有 ${trial.negatives.length} 个站点的值是负数：${trial.negatives.slice(0, 5).map(n => `${n.station}=${n.value}`).join('、')}`)
  }
  if (draft.kind === 'measure' && trial.missingCount && !trial.problems.length) trial.warnings.push(`${trial.missingCount} 个站点没有取到值（计算时按缺数处理）：${trial.missing.slice(0, 8).join('、')}${trial.missingCount > 8 ? ' 等' : ''}`)
  if (wh.synthetic) trial.warnings.push('合成数据：只说明映射在合成库上能取到数，不代表真实库')
  trial.ok = trial.problems.length === 0
  trial.elapsedMs = Date.now() - started
  return trial
}

interface MappingFile { connection?: string; note?: string; mappings: MappingRow[]; [k: string]: unknown }

function readFile(repoPath: string, wh: Warehouse): MappingFile {
  const path = readPath(repoPath)
  if (!existsSync(path)) return { connection: wh.id, note: `数据源「${wh.label}」的字段映射`, mappings: [] }
  const parsed = JSON.parse(readFileSync(path, 'utf8'))
  if (Array.isArray(parsed)) return { mappings: parsed }
  if (!parsed || !Array.isArray(parsed.mappings)) throw new Error(`映射文件没有 mappings：${path}`)
  return parsed
}

function writeAtomic(repoPath: string, doc: MappingFile): void {
  const path = writePath(repoPath)
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`)
  renameSync(tmp, path)
}

/** Point the open warehouse at the new rows so the next compute reads them. */
function refresh(wh: Warehouse, rows: MappingRow[]): void {
  wh.mappings = rows
  wh.inputs.clear()
  dropCatalog(wh.ds)
}

/**
 * Trial, then save a passing draft into the warehouse's mapping file (one row per target, replacing the old one).
 * @param origin - `user` from the page, `model` from mapping_save.
 * @throws when the draft does not pass (the trial says why) or the file cannot be written.
 */
export async function saveMapping(
  wh: Warehouse, doc: LibraryDoc, entry: LibraryIndexEntry, query: string, raw: MappingDraft,
  origin: 'user' | 'model', opts: { sessionId?: string; now?: Date } = {},
): Promise<MappingSaved> {
  if (!wh.mappingsPath) throw new Error(`数据源「${wh.label}」没有映射文件，不能保存`)
  const trial = await trialMapping(wh, doc, entry, query, raw)
  if (!trial.ok) throw Object.assign(new Error(`试算没有通过，没有保存：${trial.problems.join('；')}`), { trial })
  const draft = await checkDraft(wh, raw)
  const file = readFile(wh.mappingsPath, wh)
  const before = file.mappings.find(r => r?.kind === trial.kind && r.target === trial.target.id)
  const at = (opts.now ?? new Date()).toISOString()
  const row: MappingRow = {
    ...rowOf(trial.target.id, draft, before),
    state: 'confirmed', origin, updatedAt: at, ...(opts.sessionId ? { session: opts.sessionId } : {}),
    verification: {
      state: 'verified', by: 'trial', at, versionId: entry.versionId, cities: trial.cities, period: entry.period,
      stations: trial.stations, rows: trial.withValue, nulls: trial.missingCount,
      sample: trial.sample.map(s => (trial.kind === 'entity' ? [s.station, s.name] : [s.station, s.value])),
      ...(wh.synthetic ? { dataset: 'synthetic' } : {}),
    },
  }
  let placed = false
  const rows = file.mappings.flatMap(r => {
    if (r?.kind !== trial.kind || r.target !== trial.target.id) return [r]
    if (placed) return []
    placed = true
    return [row]
  })
  if (!placed) rows.push(row)
  writeAtomic(wh.mappingsPath, { ...file, mappings: rows })
  refresh(wh, rows)
  return { trial, row, file: wh.mappingsPath, replaced: before !== undefined }
}

/** Remove the mapping of one library measure (or the station entity, target `station`). */
export function removeMapping(wh: Warehouse, kind: 'measure' | 'entity', target: string): { file: string; removed: number } {
  if (!wh.mappingsPath) throw new Error(`数据源「${wh.label}」没有映射文件`)
  const file = readFile(wh.mappingsPath, wh)
  const rows = file.mappings.filter(r => !(r?.kind === kind && r.target === target))
  const removed = file.mappings.length - rows.length
  if (!removed) throw new Error(`映射文件里没有 ${target} 的映射`)
  writeAtomic(wh.mappingsPath, { ...file, mappings: rows })
  refresh(wh, rows)
  return { file: wh.mappingsPath, removed }
}
