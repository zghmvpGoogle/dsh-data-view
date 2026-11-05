// catalog_list, catalog_describe, data_profile, sql_query over a read-only data source.
// Without a source the *Tool wrappers return the `fallback` outcome: the fixture @dsa/mock-tools used to register,
// passed in by the registration so this module has no runtime dependency on @dsa/fixtures.
// Meta follows those fixtures: step cards for catalog and sql, health card
// for data_profile (client-ui switches on meta.kind).
import { formatCount, formatValue, type NumberUnit } from '@dsa/fixtures'
import type { HealthMeta, StepMeta, TableColumn, TaggedNumber } from '@dsa/fixtures'
import type { ColumnInfo, ColumnProfile, DataSource, QueryResult, Scalar, TableInfo } from '@dsa/datasource'
import type { DataService, DataSourceManager, DataSourceStatus, LibraryDoc, LibraryIndexEntry, MappingEditor, RunInput } from '@dsa/library-host/client'
import type { LibraryStore } from '@dsa/library-host/store'
import type { ToolOutcome } from './handlers.ts'
import { inline, textNode } from './column-lineage.ts'
import { notFound, str, type Args } from './handlers.ts'
import { removeMapping, saveMapping, trialMapping } from './mapping-edit.ts'
import { pickEntry } from './run-util.ts'
import { sqlColumnLineage } from './sql-lineage.ts'
import { queryColumnUnit, queryNumber, saveSqlResult, sqlResult } from './sql-results.ts'
import { activeWarehouse, cityInputFor, sourceNote, unmappedOf, type Warehouse, type WarehouseLookup } from './warehouse.ts'

const SQL_MAX_ROWS = 200
const PREVIEW_ROWS = 12

const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`

function show(value: Scalar | undefined): string {
  if (value === null || value === undefined || value === '') return '—'
  return String(value)
}

function temporary(value: number, text: string): TaggedNumber {
  return { v: value, tag: 'temporary', text }
}

function cell(value: Scalar, unit?: NumberUnit | null): string | TaggedNumber {
  // pg returns numeric columns as text: a number column of a query is still a number
  const n = unit ? queryNumber(value) : null
  if (n !== null) return temporary(n, formatValue(n, unit!, { bare: true }))
  if (typeof value !== 'number') return show(value)
  // a column without a unit is written by what its values and header say (ui-guidelines 4.11); ids stay as text
  return temporary(value, unit ? formatValue(value, unit, { bare: true }) : String(value))
}

function step(tool: string, summary: string, status: StepMeta['status'], facts: StepMeta['facts'], extra: Partial<StepMeta> = {}): StepMeta {
  return { kind: 'dsa/step', tool, status, summary, facts, traces: {}, ...extra }
}

function sourceFacts(wh: Warehouse): StepMeta['facts'] {
  return [
    { label: '数据来源', value: wh.label },
    { label: '合成数据', value: wh.synthetic ? '是（只用于测试和演示）' : '否' },
  ]
}

function stamp(wh: Warehouse, value: Record<string, unknown>): Record<string, unknown> {
  return { ...value, dataSource: wh.label, synthetic: wh.synthetic, dialect: dialectName(wh) }
}

/** SQL dialect of the primary source, as the model is told to write queries. */
export function dialectName(wh: Pick<Warehouse, 'dialect'>): 'PostgreSQL' | 'SQLite' {
  return wh.dialect === 'postgres' ? 'PostgreSQL' : 'SQLite'
}

/** Where catalog names and types are read from, per dialect. */
function catalogOrigin(wh: Pick<Warehouse, 'dialect'>): { tables: string; columns: string } {
  return wh.dialect === 'postgres'
    ? { tables: 'information_schema.tables（当前 schema 的表和视图）', columns: 'information_schema.columns' }
    : { tables: 'sqlite_master（不含 sqlite_ 开头的内部表）', columns: 'PRAGMA table_info' }
}

interface DsFailure { code: string; message: string }

function dsFailure(error: unknown): DsFailure | null {
  if (typeof error !== 'object' || error === null || !('code' in error) || !('message' in error)) return null
  const code = String((error as { code: unknown }).code)
  if (code !== 'readonly' && code !== 'unknown-table' && code !== 'syntax' && code !== 'timeout' && code !== 'driver' && code !== 'closed' && code !== 'missing-param') return null
  return { code, message: String((error as { message: unknown }).message) }
}

function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!
    prev[0] = i
    for (let j = 1; j <= b.length; j++) {
      const next = prev[j]!
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + cost)
      diag = next
    }
  }
  return prev[b.length]!
}

/** Up to five table names a typo might have meant. */
export function similarTables(wanted: string, names: readonly string[]): string[] {
  const q = wanted.trim().toLowerCase()
  if (!q) return []
  return names.map(name => {
    const n = name.toLowerCase()
    let score = 0
    if (n === q) score += 1000
    if (n.includes(q) || q.includes(n)) score += 50
    let prefix = 0
    while (prefix < n.length && prefix < q.length && n[prefix] === q[prefix]) prefix++
    score += prefix * 2
    score += Math.max(0, 12 - editDistance(n, q))
    return { name, score }
  }).filter(item => item.score >= 8).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh')).slice(0, 5).map(item => item.name)
}

/** The source's table list is reused this long (foundation-plan F1.1); saving a mapping or reopening the source drops it. */
export const CATALOG_TTL_MS = 5 * 60_000
const catalogs = new WeakMap<DataSource, { at: number; tables: Promise<TableInfo[]> }>()
const describes = new WeakMap<DataSource, Map<string, { at: number; columns: Promise<Awaited<ReturnType<DataSource['describe']>>> }>>()

/** The table list of a source, from the last 5 minutes when there is one. A failed read is not kept. */
export function cachedTables(ds: DataSource, now = Date.now()): Promise<TableInfo[]> {
  const hit = catalogs.get(ds)
  if (hit && now - hit.at <= CATALOG_TTL_MS) return hit.tables
  const tables = ds.tables() as Promise<TableInfo[]>
  catalogs.set(ds, { at: now, tables })
  tables.catch(() => { if (catalogs.get(ds)?.tables === tables) catalogs.delete(ds) })
  return tables
}

/** One table's columns, from the last 5 minutes when there is one. */
export function cachedDescribe(ds: DataSource, table: string, now = Date.now()): ReturnType<DataSource['describe']> {
  let byTable = describes.get(ds)
  if (!byTable) { byTable = new Map(); describes.set(ds, byTable) }
  const hit = byTable.get(table)
  if (hit && now - hit.at <= CATALOG_TTL_MS) return hit.columns
  const columns = ds.describe(table)
  byTable.set(table, { at: now, columns })
  columns.catch(() => { if (byTable!.get(table)?.columns === columns) byTable!.delete(table) })
  return columns
}

/** Forget the cached catalog of a source (a mapping was saved, or the user asked for a fresh look). */
export function dropCatalog(ds: DataSource): void {
  catalogs.delete(ds)
  describes.delete(ds)
}

async function tableNames(ds: DataSource): Promise<string[]> {
  return (await cachedTables(ds)).map(table => table.name)
}

function missingTable(tool: string, table: string, names: readonly string[]): ToolOutcome {
  const similar = similarTables(table, names)
  const hint = similar.length ? `相近的表：${similar.join('、')}` : '没有名称相近的表'
  const message = `表不存在：${table}。${hint}`
  return {
    value: { found: false, error: message, table, similar, provisional: false, decisionKeys: [] },
    meta: step(tool, message, 'warning', [{ label: '结果', value: message }, ...(similar.length ? [{ label: '相近的表', value: similar.join('、') }] : [])]),
  }
}

async function refused(tool: string, wh: Warehouse, error: unknown, table?: string): Promise<ToolOutcome | null> {
  const failure = dsFailure(error)
  if (!failure) return null
  if (failure.code === 'unknown-table' && table && !failure.message.includes('没有列')) {
    let names: string[] = []
    try { names = await tableNames(wh.ds) } catch { /* the reason still stands without suggestions */ }
    return missingTable(tool, table, names)
  }
  return {
    value: stamp(wh, { ok: false, found: false, error: failure.message, ...(tool === 'sql_query' ? { label: 'temporary' } : {}), provisional: false, decisionKeys: [] }),
    meta: step(tool, failure.message, 'warning', [...sourceFacts(wh), { label: '结果', value: failure.message }]),
  }
}

async function guard<T>(tool: string, wh: Warehouse, table: string | undefined, work: () => Promise<T>): Promise<T | ToolOutcome> {
  try {
    return await work()
  } catch (error) {
    const outcome = await refused(tool, wh, error, table)
    if (outcome) return outcome
    const message = error instanceof Error ? error.message : String(error)
    return notFound(tool, message)
  }
}

/** A catalog text column. Counts come from the source's catalog and count(*), not a library object. */
function catalogColumn(key: string, label: string, description: string, align?: 'end'): TableColumn {
  return { key, label, ...(align ? { align } : {}), lineage: inline(textNode(label, description)) }
}

function isOutcome(value: unknown): value is ToolOutcome {
  return typeof value === 'object' && value !== null && 'meta' in value && 'value' in value
}

/** catalog_list: every table, with column and row counts. */
export async function catalogList(wh: Warehouse): Promise<ToolOutcome> {
  const listed = await guard('catalog_list', wh, undefined, () => cachedTables(wh.ds))
  if (isOutcome(listed)) return listed
  const tables = listed as TableInfo[]
  // the column names come along, so a query can be written without describing every table first
  const fields = new Map<string, string[]>()
  if (tables.length <= CATALOG_FIELD_TABLES) {
    for (const table of tables) {
      try { fields.set(table.name, (await cachedDescribe(wh.ds, table.name)).map(c => c.name)) } catch { /* the count still stands */ }
    }
  }
  const meta = step('catalog_list', `${tables.length} 张表`, 'ok', sourceFacts(wh), {
    dataSource: wh.label,
    preview: {
      columns: [
        catalogColumn('name', '表', `读自数据源目录（${catalogOrigin(wh).tables}）的表名。`),
        catalogColumn('columns', '列数', `读自数据源目录（${catalogOrigin(wh).columns}）的列数。`, 'end'),
        catalogColumn('rows', '行数', wh.dialect === 'postgres'
          ? '对该表 select count(*) 得到的行数；表很大（估计超过 100 万行）时是 PostgreSQL 统计信息里的估计值。'
          : '读自数据源目录：对该表 select count(*) 得到的行数。', 'end'),
      ],
      rows: tables.slice(0, 30).map(table => ({ name: table.name, columns: String(table.columns), rows: String(table.rows) })),
      totalRows: tables.length,
    },
  })
  return {
    value: stamp(wh, {
      tables: tables.map(table => {
        const names = fields.get(table.name)
        return { name: table.name, columns: table.columns, rows: table.rows, ...(names ? { fields: names.slice(0, CATALOG_FIELDS) } : {}) }
      }),
      ...(fields.size ? { next: CATALOG_NEXT } : {}),
    }),
    meta,
  }
}

/** Tables up to which catalog_list lists every table's column names, and the names it lists per table. */
const CATALOG_FIELD_TABLES = 40
const CATALOG_FIELDS = 40
export const CATALOG_NEXT = 'fields 是每张表的列名（最多 40 个），写查询够用，不必再逐表 catalog_describe；要看类型或样例值时再对那一张表调。站点名单、日期覆盖、名单外站点和缺天的站点，data_profile 已经给出（stationList 是本期站点名单的查询），不要再写 sql_query 核对。'

/** catalog_describe: columns and types. A missing table names the closest tables. */
export async function catalogDescribe(wh: Warehouse, args: Args): Promise<ToolOutcome> {
  const table = str(args.table)
  if (!table) return notFound('catalog_describe', '缺少 table：要查看的表名')
  const described = await guard('catalog_describe', wh, table, async () => {
    const columns = await wh.ds.describe(table)
    const counted = await wh.ds.query(`select count(*) as n from ${quoteIdent(table)}`, {}, { maxRows: 1 })
    let sample: Record<string, Scalar> = {}
    try {
      const one = await wh.ds.query(`select * from ${quoteIdent(table)} limit 1`, {}, { maxRows: 1 })
      sample = one.rows[0] ?? {}
    } catch { /* columns still stand without a sample row */ }
    return { columns, rows: Number(counted.rows[0]?.n ?? 0), sample }
  })
  if (isOutcome(described)) return described
  const { columns, rows, sample } = described as { columns: ColumnInfo[]; rows: number; sample: Record<string, Scalar> }
  const meta = step('catalog_describe', `${table} · ${formatCount(rows)} 行`, 'ok', [
    ...sourceFacts(wh),
    { label: '行数', value: String(rows) },
    { label: '列数', value: String(columns.length) },
  ], {
    dataSource: wh.label,
    preview: {
      columns: [
        catalogColumn('field', '字段', `读自数据源目录（${catalogOrigin(wh).columns}）的列名。`),
        catalogColumn('type', '类型', `读自数据源目录（${catalogOrigin(wh).columns}）的列类型；没有类型则空。`),
        catalogColumn('sample', '样例 / 分布', '该表第一行这一列的值（select * limit 1）。没有行则为空。这里只取样例，不做分布统计。'),
      ],
      rows: columns.slice(0, 40).map(column => ({ field: column.name, type: column.type ?? '—', sample: show(sample[column.name]) })),
      totalRows: columns.length,
    },
  })
  return { value: stamp(wh, { table, columns: columns.map(column => ({ name: column.name, type: column.type })), columnCount: columns.length, rows }), meta }
}

function columnArg(args: Args): string[] | undefined {
  const raw = args.columns ?? args.column
  if (typeof raw === 'string' && raw.trim()) return raw.split(/[,，\s]+/).filter(Boolean)
  if (Array.isArray(raw)) {
    const names = raw.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean)
    return names.length ? names : undefined
  }
  return undefined
}

function columnCheck(column: ColumnProfile): HealthMeta['checks'][number] {
  const state = column.nulls === 0 ? 'pass' : column.rows > 0 && column.nulls === column.rows ? 'fail' : 'warning'
  const samples = column.samples.length ? column.samples.map(show).join('、') : '—'
  return {
    name: column.name, state,
    detail: `空值 ${column.nulls} · 去重 ${column.distinct} · 最小 ${show(column.min)} · 最大 ${show(column.max)} · 样本 ${samples}`,
  }
}

/** data_profile: row count, nulls, distinct, min/max and samples for a table or some of its columns. */
export async function dataProfile(wh: Warehouse, args: Args): Promise<ToolOutcome> {
  const table = str(args.table)
  if (!table) return notFound('data_profile', '缺少 table：要画像的表名')
  const columns = columnArg(args)
  const profiled = await guard('data_profile', wh, table, () => wh.ds.profile(table, columns))
  if (isOutcome(profiled)) return profiled
  const profile = profiled as { table: string; rows: number; columns: ColumnProfile[] }
  const meta: HealthMeta = {
    kind: 'dsa/health',
    batch: wh.label,
    fingerprint: wh.synthetic ? 'synthetic' : wh.id,
    coverage: `${formatCount(profile.rows)} 行 · ${profile.columns.length} 列`,
    tables: [{ name: profile.table, rows: profile.rows, updatedAt: new Date().toISOString() }],
    checks: [
      { name: '行数', state: profile.rows > 0 ? 'pass' : 'warning', detail: `${profile.rows} 行` },
      ...profile.columns.map(columnCheck),
    ],
  }
  return {
    value: stamp(wh, {
      table: profile.table, rows: profile.rows,
      columns: profile.columns.map(column => ({
        name: column.name, type: column.type, rows: column.rows, nulls: column.nulls, distinct: column.distinct,
        min: column.min, max: column.max, samples: column.samples,
      })),
    }),
    meta,
  }
}

// ---------------------------------------------------------------- data_profile by period: batch health check

interface TableStat { name: string; previous: boolean; daily: boolean; rows: number; days: number; first: string | null; last: string | null; outside: number; outsideDates: string[]; prevWhole: boolean; nulls: number; negatives: number }

/** Rows of one table and period that repeat: exact copies, and rows of the same station, day (or month) and codes whose values differ. */
interface RepeatStat { table: string; key: string; copies: number; copyKeys: string[]; versions: number; versionKeys: string[]; versionColumns: string[] }

// columns that number loads or versions of a row (load_seq, version, batch, updated at): left out of a row's grain
const VERSION_COLUMN = /(^|_)(load_?seq|seq|ver|version|batch|src_batch|upd_?ts|updated_?at|etl_\w+|load_?(ts|time|dt))$/i

/** A column that is NULL on some days of one station, in one table of this period. */
interface NullCell { table: string; key: string; column: string; at: number; days: number; stationDays: number; monthly?: boolean }

const NUMERIC = /int|real|num|dec|float|double/i

/** Tables the health check reads at once (foundation-plan F1.1; the PostgreSQL pool holds 4 connections). */
const HEALTH_PARALLEL = 4

/** Map with at most `limit` calls in flight; results keep the input order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) { const index = next++; out[index] = await fn(items[index]!) }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker))
  return out
}

/** First and last day of a YYYY-MM period, and the number of days. */
function monthOf(period: string): { from: string; to: string; days: number } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(period)
  if (!m) return null
  const days = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate()
  if (Number(m[2]) < 1 || Number(m[2]) > 12) return null
  return { from: `${period}-01`, to: `${period}-${String(days).padStart(2, '0')}`, days }
}

/** Short stable fingerprint of the batch statistics. */
function fingerprintOf(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(16).padStart(8, '0')
}

const num = (v: Scalar | undefined): number => (typeof v === 'number' ? v : Number(v ?? 0) || 0)

/**
 * data_profile with a period: the 数据体检 card of one month on the warehouse. Tables are the ones the field
 * mappings read; the checks are what the compute tools depend on: the station list, every day of the month present,
 * nulls by station and column (a whole month empty leaves the measure without a value; a few days are summed
 * without them), rows outside the month (filtered out; last month kept whole is named as such), stations outside the
 * list (with why), unmapped measures, unverified mappings.
 */
export async function batchHealth(wh: Warehouse, args: Args, store?: LibraryStore): Promise<ToolOutcome> {
  const period = str(args.period)
  const month = monthOf(period)
  if (!month) return notFound('data_profile', `期间格式应为 YYYY-MM，例如 2026-10；收到“${period}”`)
  const entry = store ? (str(args.city) || str(args.versionId) ? pickEntry(store, args) : store.index().find(e => e.period === period && e.state === 'current') ?? store.index().find(e => e.period === period) ?? null) : null
  const cities = str(args.city) ? [str(args.city)] : entry?.scope.values ?? []
  const params = { from: month.from, to: month.to, period }

  // a table read only for last month (period: 'previous', e.g. last month's grade) is checked on last month
  const byTable = new Map<string, { date?: string; month?: string; key: string; previous: boolean; used: Set<string> }>()
  for (const row of wh.mappings) {
    if (row.kind === 'entity' || !row.table || !row.keyColumn) continue
    const previous = row.period === 'previous'
    // the columns the mappings read: nulls and negatives elsewhere in the table touch no measure (真实库冒烟：休息开始时间)
    const used = [...`${row.value ?? ''} ${row.filter ?? ''}`.matchAll(/"((?:[^"]|"")+)"/g)].map(m => m[1]!.replaceAll('""', '"'))
    const seen = byTable.get(row.table)
    if (seen) { seen.previous &&= previous; for (const c of used) seen.used.add(c); continue }
    byTable.set(row.table, { key: row.keyColumn, previous, used: new Set(used), ...(row.dateColumn ? { date: row.dateColumn } : {}), ...(row.monthColumn ? { month: row.monthColumn } : {}) })
  }
  const prevPeriod = (() => { const d = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 2, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}` })()
  const prevMonth = monthOf(prevPeriod)!
  const prevParams = { from: prevMonth.from, to: prevMonth.to, period: prevPeriod }
  const stats: TableStat[] = []
  // stations with fewer days than the month in some daily table: the fewest days and the first day seen
  const shortKeys = new Map<string, { days: number; first: string }>()
  // rows per station key in the daily tables, to find stations outside the period's station list
  const keyRows = new Map<string, number>()
  // station keys per table in this period, to tell a key column the station list never uses from a few stray stations
  const tableKeys = new Map<string, Map<string, number>>()
  const repeats: RepeatStat[] = []
  const repeatCheck = async (name: string, cols: { key: string; date?: string; month?: string }, described: Array<{ name: string; type: string | null }>, where: string, p: Record<string, string>): Promise<void> => {
    const t = quoteIdent(name), k = quoteIdent(cols.key)
    const time = quoteIdent((cols.date ?? cols.month)!)
    const versionColumns = described.filter(c => VERSION_COLUMN.test(c.name)).map(c => c.name)
    const values = described.filter(c => !versionColumns.includes(c.name) && c.type !== null && NUMERIC.test(c.type)).map(c => c.name)
    const codes = described.filter(c => !versionColumns.includes(c.name) && !values.includes(c.name)).map(c => c.name)
    const all = [k, time, ...described.map(c => quoteIdent(c.name))].join(', ')
    const grain = [k, time, ...codes.map(quoteIdent)].join(', ')
    const copies = await wh.ds.query(`select ${k} as key, sum(n - 1) as extra from (select ${all}, count(*) as n from ${t} where ${where} group by ${all} having count(*) > 1) d group by ${k} order by ${k}`, p)
    const differs = values.length ? values.map(c => `max(${quoteIdent(c)}) <> min(${quoteIdent(c)})`).join(' or ') : '1 = 0'
    const versions = await wh.ds.query(`select ${k} as key, count(*) as groups from (select ${grain} from ${t} where ${where} group by ${grain} having count(*) > 1 and (${differs})) d group by ${k} order by ${k}`, p)
    const copied = copies.rows.filter(r => r.key != null), versioned = versions.rows.filter(r => r.key != null)
    if (!copied.length && !versioned.length) return
    repeats.push({
      table: name, key: cols.key, versionColumns,
      copies: copied.reduce((n, r) => n + num(r.extra), 0), copyKeys: copied.map(r => String(r.key)),
      versions: versioned.reduce((n, r) => n + num(r.groups), 0), versionKeys: versioned.map(r => String(r.key)),
    })
  }
  // NULLs per table, station and column, so the 空值 check can say which station and measure is affected
  const nullCells: NullCell[] = []
  const work = async (): Promise<void> => {
    // tables are checked HEALTH_PARALLEL at a time (foundation-plan F1.1); what they add is put back in table order below
    await mapLimit([...byTable].sort((a, b) => a[0].localeCompare(b[0])), HEALTH_PARALLEL, async ([name, cols]) => {
      const t = quoteIdent(name)
      const described = (await wh.ds.describe(name)).filter(c => c.name !== cols.key && c.name !== cols.date && c.name !== cols.month)
      const columns = described.filter(c => cols.used.has(c.name)).map(c => c.name)
      const nullSum = columns.length ? columns.map(c => `sum(case when ${quoteIdent(c)} is null then 1 else 0 end)`).join(' + ') : '0'
      // counts, distances and minutes are never negative
      const numeric = described.filter(c => cols.used.has(c.name) && c.type !== null && NUMERIC.test(c.type)).map(c => c.name)
      const negSum = numeric.length ? numeric.map(c => `sum(case when ${quoteIdent(c)} < 0 then 1 else 0 end)`).join(' + ') : '0'
      if (cols.date) {
        const d = quoteIdent(cols.date)
        const p = cols.previous ? prevParams : params
        const r = (await wh.ds.query(`select count(*) as n, count(distinct ${d}) as days, min(${d}) as first, max(${d}) as last, ${nullSum} as nulls, ${negSum} as negatives from ${t} where ${d} >= {from} and ${d} <= {to}`, p)).rows[0] ?? {}
        const out = cols.previous ? {} : (await wh.ds.query(`select count(*) as n from ${t} where ${d} < {from} or ${d} > {to}`, p)).rows[0] ?? {}
        // last month kept whole (history a rule reads, e.g. 安全驾驶) is one item; the other days outside the period
        // are listed, up to six (five are shown, the sixth tells the list is longer)
        const pp = { ...p, prevFrom: prevMonth.from, prevTo: prevMonth.to }
        const prevWhole = !cols.previous && num(out.n) > 0
          && num((await wh.ds.query(`select count(distinct ${d}) as n from ${t} where ${d} >= {prevFrom} and ${d} <= {prevTo}`, pp)).rows[0]?.n) >= prevMonth.days
        const outDays = !cols.previous && num(out.n) > 0
          ? (await wh.ds.query(`select distinct ${d} as day from ${t} where (${d} < {from} or ${d} > {to})${prevWhole ? ` and not (${d} >= {prevFrom} and ${d} <= {prevTo})` : ''} order by day limit 6`, pp)).rows.map(row => row.day == null ? '' : String(row.day)).filter(Boolean)
          : []
        if (!cols.previous) {
          const k = quoteIdent(cols.key)
          const few = await wh.ds.query(`select ${k} as key, count(distinct ${d}) as days, min(${d}) as first from ${t} where ${d} >= {from} and ${d} <= {to} group by ${k} having count(distinct ${d}) < ${month.days}`, p)
          const keys = await wh.ds.query(`select ${k} as key, count(*) as n from ${t} where ${d} >= {from} and ${d} <= {to} group by ${k}`, p)
          const counted = new Map<string, number>()
          for (const row of keys.rows) if (row.key != null) counted.set(String(row.key), num(row.n))
          tableKeys.set(name, counted)
          await repeatCheck(name, cols, described, `${d} >= {from} and ${d} <= {to}`, p)
          for (const row of few.rows) {
            if (row.key == null) continue
            const key = String(row.key), days = num(row.days), seen = shortKeys.get(key)
            const first = row.first == null ? '—' : String(row.first)
            // ties keep the earlier first day, so the result does not depend on which table answered first
            if (!seen || days < seen.days || (days === seen.days && first < seen.first)) shortKeys.set(key, { days, first })
          }
        }
        if (!cols.previous && num(r.nulls) > 0 && columns.length) {
          const nk = quoteIdent(cols.key)
          const perColumn = columns.map((column, i) => `count(distinct case when ${quoteIdent(column)} is null then ${d} end) as v${i}`)
          const cells = await wh.ds.query(`select ${nk} as key, count(distinct ${d}) as days, ${perColumn.join(', ')} from ${t} where ${d} >= {from} and ${d} <= {to} group by ${nk}`, p)
          for (const row of cells.rows) {
            if (row.key == null) continue
            columns.forEach((column, i) => {
              const days = num(row[`v${i}`])
              if (days > 0) nullCells.push({ table: name, key: String(row.key), column, at: i, days, stationDays: num(row.days) })
            })
          }
        }
        stats.push({ name, previous: cols.previous, daily: true, rows: num(r.n), days: num(r.days), first: r.first == null ? null : String(r.first), last: r.last == null ? null : String(r.last), outside: num(out.n), outsideDates: outDays, prevWhole, nulls: num(r.nulls), negatives: num(r.negatives) })
      } else if (cols.month) {
        const mcol = quoteIdent(cols.month)
        const r = (await wh.ds.query(`select count(*) as n, ${nullSum} as nulls, ${negSum} as negatives from ${t} where ${mcol} = {period}`, cols.previous ? prevParams : params)).rows[0] ?? {}
        if (!cols.previous) {
          const keys = await wh.ds.query(`select ${quoteIdent(cols.key)} as key, count(*) as n from ${t} where ${mcol} = {period} group by ${quoteIdent(cols.key)}`, params)
          // monthly tables only tell whether the key column is the station list's; strays are counted on the daily tables
          tableKeys.set(name, new Map(keys.rows.filter(row => row.key != null).map(row => [String(row.key), 0])))
          await repeatCheck(name, cols, described, `${mcol} = {period}`, params)
        }
        // a NULL in a monthly table is the station's whole month: the measure has no value at all
        if (!cols.previous && num(r.nulls) > 0 && columns.length) {
          const nk = quoteIdent(cols.key)
          const perColumn = columns.map((column, i) => `max(case when ${quoteIdent(column)} is null then 1 else 0 end) as v${i}`)
          const cells = await wh.ds.query(`select ${nk} as key, ${perColumn.join(', ')} from ${t} where ${mcol} = {period} group by ${nk}`, params)
          for (const row of cells.rows) {
            if (row.key == null) continue
            columns.forEach((column, i) => { if (num(row[`v${i}`]) > 0) nullCells.push({ table: name, key: String(row.key), column, at: i, days: 1, stationDays: 1, monthly: true }) })
          }
        }
        stats.push({ name, previous: cols.previous, daily: false, rows: num(r.n), days: 0, first: null, last: null, outside: 0, outsideDates: [], prevWhole: false, nulls: num(r.nulls), negatives: num(r.negatives) })
      }
    })
  }
  const done = await guard('data_profile', wh, undefined, work)
  if (isOutcome(done)) return done
  // the same order as a serial check: by table (a stable sort keeps each table's own order)
  const byName = (a: { table?: string; name?: string }, b: { table?: string; name?: string }) => String(a.table ?? a.name).localeCompare(String(b.table ?? b.name))
  stats.sort(byName)
  nullCells.sort(byName)
  repeats.sort(byName)
  const orderedKeys = [...tableKeys].sort((a, b) => a[0].localeCompare(b[0]))
  tableKeys.clear()
  for (const [table, keys] of orderedKeys) tableKeys.set(table, keys)

  let stations: number | null = null
  const names = new Map<string, string>()
  const entity = wh.mappings.find(r => r.kind === 'entity' && r.target === 'station')
  if (entity?.sql && cities.length) {
    const counted = await guard('data_profile', wh, undefined, async () => {
      let n = 0
      for (const city of cities) {
        const rows = (await wh.ds.query(entity.sql!, { ...params, city })).rows
        for (const row of rows) if (row.key != null) names.set(String(row.key), row.name == null ? String(row.key) : String(row.name))
        n += rows.length
      }
      return n
    })
    if (isOutcome(counted)) return counted
    stations = counted as number
  }
  // with a station list, only its stations count (a warehouse can hold other cities); without one, every key does
  const short = [...shortKeys].filter(([key]) => !names.size || names.has(key)).sort((a, b) => a[1].days - b[1].days || a[0].localeCompare(b[0]))
  // a table none of whose keys is on the station list keys rows by something else (a surrogate key, another code):
  // its rows are not strays, the mapping has to join it to the station list first
  const foreignKeyed = names.size ? [...tableKeys].filter(([, keys]) => keys.size > 0 && ![...keys.keys()].some(key => names.has(key))).map(([table]) => table) : []
  for (const [table, keys] of tableKeys) {
    if (foreignKeyed.includes(table)) continue
    for (const [key, n] of keys) keyRows.set(key, (keyRows.get(key) ?? 0) + n)
  }
  const strays = names.size ? [...keyRows].filter(([key, n]) => n > 0 && !names.has(key)).sort((a, b) => a[0].localeCompare(b[0])) : []

  // The station list only holds this period's stations; the entity's lookupSql (all stations, no parameters) tells
  // why a station of the daily tables is missing from it: stopped, another city or not opened yet.
  const lookupSql = entity && typeof entity.lookupSql === 'string' && entity.lookupSql.trim() ? entity.lookupSql : null
  const lookedUp = new Map<string, { name: string | null; city: string | null; opened: string | null; stopped: string | null }>()
  if (lookupSql && strays.length) {
    const found = await guard('data_profile', wh, undefined, () => wh.ds.query(lookupSql, {}))
    if (isOutcome(found)) return found
    for (const row of found.rows) {
      if (row.key == null) continue
      lookedUp.set(String(row.key), {
        name: row.name == null ? null : String(row.name),
        city: row.city == null ? null : String(row.city),
        opened: row.opened == null ? null : String(row.opened),
        stopped: row.stopped == null ? null : String(row.stopped),
      })
    }
  }
  const dayOnly = (value: string | null): string | null => {
    if (!value) return null
    const m = /^\d{4}-\d{2}-\d{2}/.exec(value)
    return m ? m[0] : value
  }
  const strayText = ([key]: [string, number]): string => {
    if (!lookupSql) return key
    const row = lookedUp.get(key)
    if (!row) return `${key}（站点表里没有）`
    const stopped = dayOnly(row.stopped)
    const opened = dayOnly(row.opened)
    const reason = stopped && stopped < month.from ? `${stopped} 停用`
      : row.city && !cities.includes(row.city) ? `别的城市：${row.city}`
      : opened && opened > month.to ? `${opened} 才开站`
      : '不在名单'
    return `${row.name ?? key}（${key}，${reason}）`
  }

  // 空值: one line per table, station and column, with the measure the column maps to and what the NULLs cost.
  const doc = entry && store ? store.doc(entry.versionId) : null
  const measureNames = new Map<string, string>()
  for (const m of doc?.measures ?? []) if (m?.id != null) measureNames.set(String(m.id), String(m.name ?? m.id))
  const measureOf = (table: string, column: string): string | null => {
    const hit = wh.mappings.find(r => r.kind === 'measure' && r.table === table && typeof r.value === 'string' && r.value.includes(`"${column}"`))
    const name = hit ? measureNames.get(hit.target) : null
    return name && name !== column ? name : null
  }
  // mappings written as a whole query (joins to a station dimension) have no table to profile: run each one for the
  // period and check what it returns against the station list
  const queried = wh.mappings.filter(r => (r.kind === 'measure' || r.kind === 'param') && typeof r.sql === 'string' && r.sql.trim() && r.period !== 'previous')
  const queryIssues: string[] = []
  if (queried.length && cities.length) {
    const ran = await guard('data_profile', wh, undefined, async () => {
      for (const row of queried) {
        const label = row.kind === 'measure' ? measureNames.get(row.target) ?? row.target : `${row.rule ?? ''}.${row.name ?? row.target}`
        const keys = new Set<string>()
        let nulls = 0, negatives = 0, stray = 0
        for (const city of cities) {
          for (const hit of (await wh.ds.query(row.sql!, { ...params, city })).rows) {
            if (hit.key == null) continue
            const key = String(hit.key)
            if (names.size && !names.has(key)) { stray++; continue }
            keys.add(key)
            if (hit.value == null) nulls++
            else if (num(hit.value) < 0) negatives++
          }
        }
        const absent = names.size ? [...names.keys()].filter(key => !keys.has(key)) : []
        const parts = [
          ...(names.size && keys.size === 0 ? [`没有一个站点在名单上（返回了 ${stray} 个别的键）`] : stray ? [`${stray} 个站点不在名单`] : []),
          ...(keys.size && absent.length ? [`${absent.length} 个站点没有值（${absent.slice(0, 3).map(key => names.get(key) ?? key).join('、')}${absent.length > 3 ? '等' : ''}）`] : []),
          ...(nulls ? [`${nulls} 个值为空`] : []),
          ...(negatives ? [`${negatives} 个负值`] : []),
        ]
        if (parts.length) queryIssues.push(`${label}：${parts.join('，')}`)
      }
    })
    if (isOutcome(ran)) return ran
  }

  const wholeNulls = nullCells.filter(cell => (!names.size || names.has(cell.key)) && cell.days >= cell.stationDays).length
  const nullLines = nullCells
    .filter(cell => !names.size || names.has(cell.key))
    // a whole month of NULLs leaves the measure without a value (the metric and maybe the total go missing): first
    .sort((a, b) => Number(b.days >= b.stationDays) - Number(a.days >= a.stationDays) || a.table.localeCompare(b.table) || a.key.localeCompare(b.key) || a.at - b.at)
    .map(cell => {
      const station = names.get(cell.key) ?? cell.key
      const measure = measureOf(cell.table, cell.column)
      const what = cell.monthly ? '本月为空' : cell.days >= cell.stationDays ? `整月 ${cell.days} 天为空` : `${cell.days} 天为空`
      const consequence = cell.days >= cell.stationDays ? '：该度量缺值，引擎不出用到它的指标，总分可能缺' : '，按其余天合计，可能少算'
      return `${cell.table}：${station}·${cell.column}${measure ? `（${measure}）` : ''} ${what}${consequence}`
    })

  const daily = stats.filter(t => t.daily && !t.previous)
  const firsts = daily.map(t => t.first).filter((x): x is string => x !== null).sort()
  const lasts = daily.map(t => t.last).filter((x): x is string => x !== null).sort()
  const coverage = firsts.length ? `${firsts[0]} 至 ${lasts.at(-1)}` : `${period}（没有按日数据）`
  const shortTables = daily.filter(t => t.days < month.days)
  const nullTables = stats.filter(t => t.nulls > 0)
  const negTables = stats.filter(t => t.negatives > 0)
  const outsideTables = stats.filter(t => t.outside > 0)
  // last month's tables are checked on last month and have no station line here; keep their total
  const totalOnlyNulls = nullTables.filter(t => t.previous)
  const nullLinesShown = [
    ...(nullLines.length ? [`${nullLines.length} 处空值，其中整月为空 ${wholeNulls} 处：${nullLines.slice(0, 8).join('；')}${nullLines.length > 8 ? `等 ${nullLines.length} 条` : ''}`] : []),
    ...totalOnlyNulls.map(t => `${t.name}${t.previous ? '（上月）' : ''} ${t.nulls} 个值为空`),
  ]
  const empty = stats.filter(t => t.rows === 0)
  const mapped = new Set(wh.mappings.filter(r => r.kind === 'measure').map(r => r.target))
  const unmapped = (doc?.measures ?? []).filter((m: any) => !mapped.has(m.id)).map((m: any) => String(m.name ?? m.id))
  const unverified = wh.mappings.filter(r => { const v = r.verification as any; return !(v === 'verified' || (v && typeof v === 'object' && (v.state === 'verified' || v.verified === true))) })

  const checks: HealthMeta['checks'][number][] = [
    stations === null
      ? { name: '站点名单', state: 'warning', detail: '没有指定城市，未核对站点名单' }
      : { name: '站点名单', state: stations > 0 ? 'pass' : 'fail', detail: `${cities.join('、')} 本期在营站点 ${stations} 个` },
    empty.length
      ? { name: '本期数据', state: 'fail', detail: empty.map(t => t.previous ? `${t.name} 上月（${prevPeriod}）没有数据` : `${t.name} 本期没有数据`).join('；') }
      : !stats.length && queried.length ? { name: '本期数据', state: 'pass', detail: '映射都是整段查询，没有按表体检；查询结果见“整段查询”' }
      : { name: '本期数据', state: 'pass', detail: `${stats.length} 张表都有数据${stats.some(t => t.previous) ? `（${stats.filter(t => t.previous).map(t => t.name).join('、')} 按上月 ${prevPeriod} 查）` : ''}` },
    shortTables.length
      ? { name: '日期覆盖', state: 'warning', detail: shortTables.map(t => `${t.name} 只有 ${t.days}/${month.days} 天（${t.first ?? '—'} 至 ${t.last ?? '—'}）`).join('；') }
      : { name: '日期覆盖', state: 'pass', detail: `${daily.length} 张按日表都覆盖 ${month.days} 天` },
    short.length
      ? { name: '站点缺天', state: 'warning', detail: `${short.length} 个站点本期不满 ${month.days} 天：${short.slice(0, 5).map(([key, v]) => `${names.get(key) ?? key}（${v.first.slice(5)} 起，${v.days} 天）`).join('、')}${short.length > 5 ? '等' : ''}；新开站或断档，按日期区间分析时这些站可能没有数据` }
      : { name: '站点缺天', state: 'pass', detail: `站点在按日表里都有 ${month.days} 天数据` },
    nullTables.length
      ? { name: '空值', state: 'warning', detail: nullLinesShown.length ? nullLinesShown.join('；') : `${nullTables.map(t => `${t.name} ${t.nulls} 个`).join('、')}；这些值在求和中按缺值处理` }
      : { name: '空值', state: 'pass', detail: '映射用到的表本期没有空值' },
    negTables.length
      ? { name: '负值', state: 'fail', detail: `${negTables.map(t => `${t.name}${t.previous ? '（上月）' : ''} ${t.negatives} 个`).join('、')}；计数不应为负，月合计为负的站点按缺值处理，其余会少算，需要先查清数据` }
      : { name: '负值', state: 'pass', detail: '数值列没有负数' },
    ...(names.size ? [strays.length
      ? { name: '名单外站点', state: 'warning' as const, detail: `${strays.length} 个站点不在本期站点名单（停用或别的城市），按日表里却有 ${strays.reduce((n, [, rows]) => n + rows, 0)} 行：${strays.slice(0, 5).map(strayText).join('、')}${strays.length > 5 ? '等' : ''}；取数按名单过滤，不计入，直接查表时要自己排除` }
      : { name: '名单外站点', state: 'pass' as const, detail: '按日表里的站点都在本期名单里' }] : []),
    ...(queried.length ? [queryIssues.length
      ? { name: '整段查询', state: 'warning' as const, detail: `${queried.length} 条整段查询映射里 ${queryIssues.length} 条结果有问题：${queryIssues.slice(0, 6).join('；')}${queryIssues.length > 6 ? `等 ${queryIssues.length} 条` : ''}；这些查询的表没有逐表体检（重复行、期间外、空值由查询自己处理）` }
      : { name: '整段查询', state: 'pass' as const, detail: `${queried.length} 条整段查询映射本期每个名单站点都有值，没有空值、负值和名单外站点；它们读的表没有逐表体检，重复行、期间外数据由查询自己处理` }] : []),
    ...(names.size && foreignKeyed.length ? [{
      name: '站点键', state: 'fail' as const,
      detail: `${foreignKeyed.map(table => `${table}.${byTable.get(table)?.key}`).join('、')} 的值和站点名单的站点ID一个都对不上（例如 ${[...(tableKeys.get(foreignKeyed[0]!)?.keys() ?? [])].slice(0, 3).join('、')}；名单是 ${[...names.keys()].slice(0, 3).join('、')}）：这列多半是内部代理键或别的编码，按它取数每个站都会缺值；映射要用整段查询关联站点维表，返回名单上的站点ID`,
    }] : []),
    repeats.length
      ? { name: '重复行', state: 'warning', detail: repeats.map(r => {
        const show = (keys: string[]) => `${keys.slice(0, 3).map(k => names.get(k) ?? k).join('、')}${keys.length > 3 ? ` 等 ${keys.length} 个站` : ''}`
        return `${r.table}：${[
          ...(r.copies ? [`${r.copies} 行整行重复（${show(r.copyKeys)}），直接 sum 会多算`] : []),
          ...(r.versions ? [`${r.versions} 组同站同期同编码有多行且取值不同（${show(r.versionKeys)}）${r.versionColumns.length ? `，像是多次入库的版本，按 ${r.versionColumns.join('、')} 取最新一版` : '，要先弄清哪一行算数'}`] : []),
        ].join('；')}`
      }).join('；') }
      : { name: '重复行', state: 'pass', detail: '映射用到的表本期没有重复行或同一站同一期的多个版本' },
    outsideTables.length
      ? { name: '期间外数据', state: 'warning', detail: `${outsideTables.reduce((n, t) => n + t.outside, 0)} 行不在 ${period}：${outsideTables.map(t => `${t.name} ${t.outside} 行（${[...(t.prevWhole ? [`上月 ${prevPeriod} 整月`] : []), ...(t.outsideDates.length ? [`${t.outsideDates.slice(0, 5).join('、')}${t.outsideDates.length > 5 ? '等' : ''}`] : [])].join('，另有 ')}）`).join('；')}；取数时按日期过滤，不计入` }
      : { name: '期间外数据', state: 'pass', detail: `没有 ${period} 以外的行` },
    ...(doc ? [unmapped.length
      ? { name: '字段映射', state: 'warning' as const, detail: `${unmapped.length} 个度量没有映射：${unmapped.slice(0, 5).join('、')}${unmapped.length > 5 ? '等' : ''}` }
      : { name: '字段映射', state: 'pass' as const, detail: `${doc.measures?.length ?? 0} 个度量都有映射` }] : []),
    unverified.length
      ? { name: '映射验证', state: 'warning', detail: `${unverified.length} 条映射没有通过验证` }
      : { name: '映射验证', state: 'pass', detail: `${wh.mappings.length} 条映射都已验证${wh.synthetic ? '（在合成数据上）' : ''}` },
    ...(wh.synthetic ? [{ name: '数据性质', state: 'warning' as const, detail: '合成数仓数据，不是真实经营数据，只用于测试和演示' }] : []),
  ]
  const tables = stats.map(t => ({ name: t.previous ? `${t.name}（上月）` : t.name, rows: t.rows, updatedAt: t.last ?? (t.previous ? prevPeriod : period) }))
  const meta: HealthMeta = {
    kind: 'dsa/health',
    batch: `${wh.label} · ${period}`,
    fingerprint: fingerprintOf(JSON.stringify(stats)),
    coverage,
    tables,
    checks,
  }
  return {
    value: stamp(wh, {
      batch: meta.batch, period, cities, coverage, stations, fingerprint: meta.fingerprint,
      tables: tables.map(t => ({ name: t.name, rows: t.rows })),
      warnings: checks.filter(c => c.state !== 'pass').map(c => `${c.name}：${c.detail}`),
      ...(entity?.sql && cities.length === 1 ? { stationList: { sql: literalSql(entity.sql, { ...params, city: cities[0] as string }), stations, note: STATION_LIST_NOTE } } : {}),
      next: HEALTH_NEXT,
    }),
    meta,
  }
}

const STATION_LIST_NOTE = '本期站点名单的查询（与取数用的名单相同）：直接查日表时把它写成 with 子句再 join，名单外的站点（停用、别的城市）就排除了；不用再查名单、城市或日期范围。'

/** A mapping query with its {name} parameters written in as SQL literals, so sql_query can run it as it stands. */
export function literalSql(sql: string, params: Readonly<Record<string, string | number>>): string {
  return sql.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name]
    if (value === undefined) return whole
    return typeof value === 'number' ? String(value) : `'${value.replace(/'/g, "''")}'`
  })
}

/** What to do after the whole-period health check: the model used to re-check every table it had just checked. */
export const HEALTH_NEXT = '体检卡已经展示给用户。用户只要数据体检时，体检卡就是答复：正文写 1–3 句结论和要处理的事，不要再逐表 catalog_describe、sql_query 复查（体检已经查过日期覆盖、站点缺天、空值、负值、重复行、期间外数据、名单外站点、站点键和字段映射；stationList 是本期站点名单的查询，直接查表时照抄），也不要再 render 一张体检表；用户追问某一项时再查，一两次就够。体检是分析的第一步时，接着做分析，体检发现的问题写进疑点。'

function sqlMeta(wh: Warehouse, sql: string, result: QueryResult, resultId: string): StepMeta {
  const stored = sqlResult(resultId)
  const shown = result.rows.slice(0, PREVIEW_ROWS)
  const units = new Map(result.columns.map(column => [column.name, queryColumnUnit(column.name, result.rows)]))
  const summary = result.truncated ? `临时口径 · 截断至 ${SQL_MAX_ROWS} 行` : `临时口径 · ${result.rows.length} 行`
  const facts: StepMeta['facts'] = [
    { label: '结果标签', value: '临时口径（自由查询，未经指标库）' },
    { label: '结果 id', value: resultId },
    ...sourceFacts(wh),
    ...(result.truncated ? [{ label: '截断', value: `结果超过 ${SQL_MAX_ROWS} 行，只返回前 ${SQL_MAX_ROWS} 行` }] : []),
    { label: '耗时', value: `${result.elapsedMs} ms` },
  ]
  return step('sql_query', summary, 'warning', facts, {
    dataSource: wh.label,
    preview: {
      columns: result.columns.map(column => ({ key: column.name, label: column.name, ...(stored ? { lineage: sqlColumnLineage(stored, column.name) } : {}) })),
      rows: shown.map(row => Object.fromEntries(result.columns.map(column => [column.name, cell(row[column.name] ?? null, units.get(column.name))]))),
      totalRows: result.rows.length,
    },
    code: { language: 'sql', text: sql },
  })
}

/** sql_query: one read-only statement. At most 200 rows reach the model; a refused statement returns the Chinese reason. */
export async function sqlQuery(wh: Warehouse, args: Args, session = ''): Promise<ToolOutcome> {
  const sql = str(args.sql)
  if (!sql) return notFound('sql_query', '缺少 sql：一条 SELECT 或 WITH')
  const queried = await guard('sql_query', wh, undefined, () => wh.ds.query(sql, {}, { maxRows: SQL_MAX_ROWS }))
  if (isOutcome(queried)) return queried
  const result = queried as QueryResult
  const resultId = saveSqlResult({
    sql, columns: result.columns.map(column => column.name), rows: result.rows as Record<string, unknown>[],
    dataSource: wh.label, synthetic: wh.synthetic, session,
  })
  return {
    value: stamp(wh, {
      resultId, cite: `render 表格里整列取自这次查询时，列上写 from: "${resultId}:列名"；公式里写 {${resultId}:列名}；结论里的一个数写 from: "${resultId}:列名" 加 row（那一行的站点名等，只有一行时不写），行数、合计、比值写 formula，如 "count({${resultId}:列名})"`,
      rows: result.rows.length, truncated: result.truncated, maxRows: SQL_MAX_ROWS, label: 'temporary',
      columns: result.columns.map(column => column.name), data: result.rows, elapsedMs: result.elapsedMs,
    }),
    meta: sqlMeta(wh, sql, result, resultId),
  }
}

function mappingVerified(row: { readonly [key: string]: unknown }): boolean {
  const verification = row.verification
  if (verification === 'verified') return true
  if (!verification || typeof verification !== 'object') return false
  const record = verification as { state?: unknown; verified?: unknown }
  return record.state === 'verified' || record.verified === true
}

/** Same text as library-host sampleDataStatus. Kept here so this module does not value-import the host. */
const SAMPLE_STATUS: DataSourceStatus = {
  kind: 'sample',
  label: '样例数据',
  synthetic: false,
  note: '样例数据（构造值，只用于演示），不是真实经营数据。',
  mappings: { total: 0, measures: 0, verified: 0, file: null, measureIds: [] },
  error: null,
}

/** What the library host needs in order to read the connected warehouse. An injected `warehouse: null` forces the sample city. */
export interface DataHost {
  warehouse?: Warehouse | null
  proposalService?: { repoRoot: string }
  store?: LibraryStore
}

/**
 * Data service registered on dsaLibrary at plugin start. No source: status is sample and input is null.
 * A configured source that fails to open reports the error and refuses to invent sample input.
 */
export function libraryDataService(host: DataHost, sources?: DataSourceManager): DataService {
  return {
    ...(sources ? { sources } : {}),
    async status() {
      try {
        const looked = await activeWarehouse(host)
        if (looked.error || !looked.warehouse) return { ...SAMPLE_STATUS, error: looked.error ?? null }
        const wh = looked.warehouse
        return {
          kind: 'warehouse',
          label: wh.label,
          synthetic: wh.synthetic,
          dialect: wh.dialect,
          sourceId: wh.origin === 'env' ? 'env' : wh.id,
          note: sourceNote(wh.label, wh.synthetic),
          mappings: {
            total: wh.mappings.length,
            measures: wh.mappings.filter(row => row.kind === 'measure').length,
            verified: wh.mappings.filter(row => mappingVerified(row)).length,
            file: wh.mappingsPath ? relativeFile(host, wh.mappingsPath) : null,
            measureIds: wh.mappings.filter(row => row.kind === 'measure').map(row => ({ id: row.target, verified: mappingVerified(row) })),
            entity: wh.mappings.some(row => row.kind === 'entity'),
          },
          error: null,
        }
      } catch (error) {
        return { ...SAMPLE_STATUS, error: error instanceof Error ? error.message : String(error) }
      }
    },
    async mappings() {
      const looked = await activeWarehouse(host)
      return looked.warehouse ? looked.warehouse.mappings : null
    },
    mappingEditor: mappingEditorFor(host),
    async input(entry, doc, options) {
      const looked = await activeWarehouse(host)
      if (looked.error) throw new Error(looked.error)
      const wh = looked.warehouse
      if (!wh) return null
      const built = await cityInputFor(wh, doc, entry, null, options?.refresh ? { freshAfter: Date.now() } : {})
      if (!built.input.stations.length) {
        const city = entry.scope.values.join('、') || entry.label
        throw new Error(`数据源「${wh.label}」里没有 ${city} ${entry.period} 的站点`)
      }
      return {
        input: built.input as RunInput,
        report: { stations: built.report.stations, missing: built.report.missing.length },
        ...(built.fetchedAt ? { fetch: { fetchedAt: built.fetchedAt, unmapped: unmappedOf(built.report) } } : {}),
      }
    },
    async latestMonth() {
      const looked = await activeWarehouse(host)
      return looked.warehouse ? latestDataMonth(looked.warehouse) : null
    },
    async health(entry) {
      const looked = await activeWarehouse(host)
      if (looked.error) throw new Error(looked.error)
      if (!looked.warehouse) return null
      const outcome = await batchHealth(looked.warehouse, { period: entry.period, versionId: entry.versionId }, host.store)
      if (outcome.meta.kind === 'dsa/health') return outcome.meta
      const message = typeof outcome.value.error === 'string' ? outcome.value.error : '数据体检失败'
      throw new Error(message)
    },
  }
}

/** The page's mapping editor over the primary source. Each call opens (or reuses) the primary warehouse. */
export function mappingEditorFor(host: DataHost): MappingEditor {
  const open = async (): Promise<Warehouse> => {
    const looked = await activeWarehouse(host)
    if (looked.error) throw new Error(looked.error)
    if (!looked.warehouse) throw new Error('还没有主数据库：先在“数据源”页面接一个数据库，映射写进它自己的映射文件')
    return looked.warehouse
  }
  const version = (versionId: string): { entry: LibraryIndexEntry; doc: LibraryDoc } => {
    const store = host.store
    if (!store) throw new Error('指标库没有加载')
    const entry = store.resolveVersion(versionId)
    const doc = entry ? store.doc(entry.versionId) : null
    if (!entry || !doc) throw new Error(`没有指标库版本 ${versionId}`)
    return { entry, doc }
  }
  return {
    async trial(versionId, measure, draft) {
      const { entry, doc } = version(versionId)
      return trialMapping(await open(), doc, entry, measure, draft)
    },
    async save(versionId, measure, draft, origin, sessionId) {
      const { entry, doc } = version(versionId)
      const saved = await saveMapping(await open(), doc, entry, measure, draft, origin, sessionId ? { sessionId } : {})
      host.store?.audit.record(origin, 'mapping.save', `mapping:${measure}`, { versionId: entry.versionId, file: relativeFile(host, saved.file), replaced: saved.replaced, ...(sessionId ? { sessionId } : {}) })
      return { trial: saved.trial, file: relativeFile(host, saved.file), replaced: saved.replaced }
    },
    async remove(kind, target) {
      const removed = removeMapping(await open(), kind, target)
      host.store?.audit.record('owner', 'mapping.remove', `mapping:${target}`, { kind: kind ?? 'measure', file: relativeFile(host, removed.file), removed: removed.removed })
      return { file: relativeFile(host, removed.file), removed: removed.removed }
    },
  }
}

/** A mapping file path relative to the data repository when it lies inside it. */
function relativeFile(host: DataHost, file: string): string {
  const root = host.proposalService?.repoRoot
  return root && file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file
}

async function openOr(tool: string, svc: { warehouse?: Warehouse | null; proposalService?: { repoRoot: string } }): Promise<WarehouseLookup | ToolOutcome> {
  const looked = await activeWarehouse(svc)
  if (looked.error) return notFound(tool, looked.error)
  return looked
}

/** Sample outcome used when no data source is configured. */
export type Fallback = (args: Args) => ToolOutcome

export async function catalogListTool(svc: { warehouse?: Warehouse | null; proposalService?: { repoRoot: string } }, args: Args, fallback: Fallback): Promise<ToolOutcome> {
  const looked = await openOr('catalog_list', svc)
  if (isOutcome(looked)) return looked
  if (!looked.warehouse) return fallback(args)
  return catalogList(looked.warehouse)
}

export async function catalogDescribeTool(svc: { warehouse?: Warehouse | null; proposalService?: { repoRoot: string } }, args: Args, fallback: Fallback): Promise<ToolOutcome> {
  const looked = await openOr('catalog_describe', svc)
  if (isOutcome(looked)) return looked
  if (!looked.warehouse) return fallback(args)
  return catalogDescribe(looked.warehouse, args)
}

/** data_profile: a table (or some columns) when `table` is given, else the batch health check of `period`. */
export async function dataProfileTool(svc: { warehouse?: Warehouse | null; proposalService?: { repoRoot: string }; store?: LibraryStore }, args: Args, fallback: Fallback): Promise<ToolOutcome> {
  const looked = await openOr('data_profile', svc)
  if (isOutcome(looked)) return looked
  if (!looked.warehouse) return fallback(args)
  if (str(args.table)) return dataProfile(looked.warehouse, args)
  const period = str(args.period) || svc.store?.index().find(e => e.state === 'current')?.period || ''
  return batchHealth(looked.warehouse, { ...args, period }, svc.store)
}

export async function sqlQueryTool(svc: { warehouse?: Warehouse | null; proposalService?: { repoRoot: string } }, args: Args, fallback: Fallback, session = ''): Promise<ToolOutcome> {
  const looked = await openOr('sql_query', svc)
  if (isOutcome(looked)) return looked
  if (!looked.warehouse) return fallback(args)
  return sqlQuery(looked.warehouse, args, session)
}

const quoteName = (name: string): string => `"${name.replace(/"/g, '""')}"`

/**
 * The newest month the source holds (docs/foundation-plan.md F1.5): max of the date or month column of up to three
 * measure tables the mappings read. Null when no mapping names a table with such a column, or nothing could be read.
 */
export async function latestDataMonth(wh: Pick<Warehouse, 'ds' | 'mappings'>): Promise<string | null> {
  const seen = new Set<string>()
  const targets: { table: string; column: string }[] = []
  for (const row of wh.mappings) {
    const column = row.dateColumn ?? row.monthColumn
    if (row.kind !== 'measure' || !row.table || !column) continue
    const key = `${row.table}\0${column}`
    if (seen.has(key)) continue
    seen.add(key)
    targets.push({ table: row.table, column })
    if (targets.length >= 3) break
  }
  let best: string | null = null
  for (const { table, column } of targets) {
    try {
      const out = await wh.ds.query(`select max(${quoteName(column)}) as v from ${quoteName(table)}`, {}, { maxRows: 1, timeoutMs: 15_000 })
      const month = yearMonthOf(out.rows[0]?.v)
      if (month && (!best || month > best)) best = month
    } catch { /* a table that cannot be read gives no month */ }
  }
  return best
}

function yearMonthOf(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 7)
  const text = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''
  const m = /^(\d{4})-?(\d{2})/.exec(text)
  return m ? `${m[1]}-${m[2]}` : null
}
