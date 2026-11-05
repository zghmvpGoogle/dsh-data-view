// The results an `answer` card can cite, under one shape: tool tables (tb_…: score_compute, station_diagnose,
// score_simulate, metric_compute, metric_query) and sql_query results (sql_…). The card takes columns, cells and
// aggregates from these; the model never writes a value. Both stores keep a result for its conversation only.
import { formatValue, type CellValue, type ColumnLineage, type NumberTag, type NumberUnit, type TaggedNumber } from '@dsa/fixtures'
import { provenanceForRun } from '../compute.ts'
import { loadRun, type RunServices } from '../run-util.ts'
import { sqlColumnLineage } from '../sql-lineage.ts'
import { queryColumnUnit, queryNumber, SQL_ID, sqlResult, sqlResultsFor } from '../sql-results.ts'
import { numberOfText, sessionToolTables, shownNumber, toolTable } from '../tool-tables.ts'
import { currentSession } from '../session-scope.ts'
import { nearest } from './near.ts'

export interface SourceColumn {
  key: string
  label: string
  align?: 'start' | 'end'
  unit?: string
  /** How a plain number of this column is written (sql columns, inferred from values and header; ui-guidelines 4.11). */
  shown?: NumberUnit
  lineage?: ColumnLineage
}

/** A cell as the source holds it: a tagged number, text, a status label, a plain number (sql), or nothing. */
export type SourceCell = CellValue | number | null

export interface SourceTable {
  id: string
  /** tool name, or sql_query */
  tool: string
  /** run the numbers come from; null for a query */
  runId: string | null
  columns: SourceColumn[]
  rows: Record<string, SourceCell>[]
  /** tag of a number the source wrote without one: temporary for a query, the run's label for a tool */
  tag: NumberTag
  /** data label for the card: 样例数据 / 合成数据 / the source label */
  dataLabel: string
  sample: boolean
  synthetic: boolean
}

export type Got<T> = { ok: true; value: T } | { ok: false; error: string }

const TOOL_ID = /^tb_[0-9a-f]{12}$/

const isTagged = (cell: unknown): cell is TaggedNumber => typeof cell === 'object' && cell !== null && typeof (cell as { v?: unknown }).v === 'number'
const isStatus = (cell: unknown): cell is { status: string; text: string } => typeof cell === 'object' && cell !== null && typeof (cell as { status?: unknown }).status === 'string'

/** Text that only stands for "no value". */
const EMPTY = /^(?:—|-|–|无|空|n\/a|null)?$/iu

/** The number a cell holds: tagged, plain, or a number written as text (93.3 分, 12.5%). Null for text and empty cells. */
export function numberOf(cell: SourceCell | undefined): number | null {
  if (cell === null || cell === undefined) return null
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null
  if (isTagged(cell)) return Number.isFinite(cell.v) ? cell.v : null
  if (typeof cell === 'string') return numberOfText(cell)
  return null
}

/** The text a cell shows. */
export function textOf(cell: SourceCell | undefined): string {
  if (cell === null || cell === undefined) return ''
  if (typeof cell === 'number') return shownNumber(cell)
  if (isTagged(cell)) return cell.text ?? shownNumber(cell.v)
  if (isStatus(cell)) return cell.text
  return String(cell)
}

export const isEmptyCell = (cell: SourceCell | undefined): boolean => cell === null || cell === undefined || (typeof cell === 'string' && EMPTY.test(cell.trim()))

/** A cell for the card: numbers become tagged numbers (keeping a tool's trace and run), text stays text. */
export function cardCell(cell: SourceCell | undefined, source: SourceTable, column?: SourceColumn): CellValue {
  if (cell === null || cell === undefined) return '—'
  if (isTagged(cell)) return cell
  if (typeof cell === 'number') return { v: cell, text: column?.shown ? formatValue(cell, column.shown, { bare: true }) : shownNumber(cell), tag: source.tag }
  if (isStatus(cell)) return cell as CellValue
  const n = typeof cell === 'string' && !EMPTY.test(cell.trim()) ? numberOfText(cell) : null
  return n === null ? cell : { v: n, text: cell, tag: source.tag }
}

/** A query cell as the store keeps it: numbers (pg returns numeric as text), text, or null. */
function sqlCell(value: unknown): SourceCell {
  if (value === null || value === undefined) return null
  const n = queryNumber(value)
  if (n !== null) return n
  if (typeof value === 'number') return null
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return JSON.stringify(value)
}

function fromSql(id: string): SourceTable | null {
  const result = sqlResult(id)
  if (!result) return null
  return {
    id, tool: 'sql_query', runId: null,
    columns: result.columns.map(name => {
      const shown = queryColumnUnit(name, result.rows)
      return { key: name, label: name, ...(shown ? { shown } : {}), lineage: sqlColumnLineage(result, name) }
    }),
    rows: result.rows.map(row => Object.fromEntries(result.columns.map(name => [name, sqlCell(row[name])]))),
    tag: 'temporary', dataLabel: result.synthetic ? '合成数据' : result.dataSource, sample: false, synthetic: result.synthetic,
  }
}

function fromTool(svc: RunServices, id: string): SourceTable | null {
  const table = toolTable(id)
  if (!table) return null
  const loaded = loadRun(svc, table.runId)
  const p = loaded ? provenanceForRun(loaded.run, null) : null
  return {
    id, tool: table.tool, runId: table.runId,
    columns: table.columns.map(c => ({ key: c.key, label: c.label, ...(c.align ? { align: c.align } : {}), ...(c.unit ? { unit: c.unit } : {}), ...(c.lineage ? { lineage: c.lineage } : {}) })),
    rows: table.rows.map(row => ({ ...row })),
    tag: p && p.label === 'measured' ? 'computed' : 'assumed',
    dataLabel: !p || p.kind === 'sample' ? '样例数据' : p.synthetic ? '合成数据' : p.dataSource,
    sample: !p || p.kind === 'sample', synthetic: Boolean(p?.synthetic),
  }
}

/** Ids of this conversation's results, newest first, for an error that suggests one. */
function knownIds(): string[] {
  const tools = sessionToolTables().map(t => `${t.id}（${t.tool}：${t.columns.map(c => c.label).join('、')}）`)
  const sqls = sqlResultsFor(currentSession()).reverse().map(r => `${r.id}（sql_query：${r.columns.join('、')}）`)
  return [...tools, ...sqls]
}

/**
 * The cited result, or why it cannot be cited: an unknown id lists the results this conversation has.
 * @param id - tb_… or sql_… as a tool returned it.
 */
export function sourceOf(svc: RunServices, id: unknown): Got<SourceTable> {
  // tb_…:列 written where only the result goes: the result (the column is the slot's own field)
  const text = typeof id === 'string' ? id.trim().replace(/^((?:tb|sql)_[0-9a-f]+)[:：·].*$/u, '$1') : ''
  if (!text) return { ok: false, error: '缺少结果 id：写工具返回的 tableId（tb_…）或 sql_query 的 resultId（sql_…）' }
  const found = TOOL_ID.test(text) ? fromTool(svc, text) : SQL_ID.test(text) ? fromSql(text) : null
  if (found) return { ok: true, value: found }
  const known = knownIds()
  const hint = known.length ? `这次对话里可以引用的结果：${known.slice(0, 8).join('；')}` : '这次对话还没有可引用的结果：先调用 metric_compute、metric_query、score_compute、station_diagnose、score_simulate 或 sql_query'
  if (!TOOL_ID.test(text) && !SQL_ID.test(text)) return { ok: false, error: `「${text}」不是结果 id（tb_… 或 sql_…）。${/^(?:res|sc)_/.test(text) ? '计算结果请引用它返回的 tableId。' : ''}${hint}` }
  return { ok: false, error: `结果 ${text} 不在这次对话里，或已过期。${hint}` }
}

const plain = (s: string): string => s.replace(/\s+/g, '').replace(/[（(][^（）()]*[）)]$/u, '').toLowerCase()
// a band header with other dashes or without its 分 (低于60 → 低于 60 分, 60-80 → 60–80 分)
const loose = (s: string): string => plain(s).replace(/[-–—~～]/gu, '-').replace(/分$/u, '')
// a longer phrasing of one column (总分差异 → 总分差, 站点名称 → 站点)
const LONGER = /^(?:异|名称|值|额)$/u
const only = <T>(list: readonly T[]): T | undefined => (list.length === 1 ? list[0] : undefined)

/**
 * A column by its label or key; a header written with other spacing or without its unit also finds it.
 * @param close - also take the one column a close name points to (dashes, a longer phrasing, the end of its name).
 */
export function columnOf(source: SourceTable, name: unknown, close = true): Got<SourceColumn> {
  const wanted = typeof name === 'string' ? name.trim() : ''
  if (!wanted) return { ok: false, error: `没写列名；${source.id} 的列：${source.columns.map(c => c.label).join('、')}` }
  const found = source.columns.find(c => c.label === wanted) ?? source.columns.find(c => c.key === wanted)
    ?? source.columns.find(c => plain(c.label) === plain(wanted))
    ?? (close ? closeColumn(source, wanted) : undefined)
  if (found) return { ok: true, value: found }
  const near = nearest(wanted, source.columns.map(c => c.label))
  return { ok: false, error: `${source.id} 没有列「${wanted}」${near.length ? `，是不是「${near.join('」或「')}」？` : ''}可用的列：${source.columns.map(c => c.label).join('、')}` }
}

function closeColumn(source: SourceTable, wanted: string): SourceColumn | undefined {
  return only(source.columns.filter(c => loose(c.label) === loose(wanted)))
    ?? only(source.columns.filter(c => plain(wanted).startsWith(plain(c.label)) && LONGER.test(plain(wanted).slice(plain(c.label).length))))
    // the end of one column's name (区域 → 排名区域, 刷单量 → 配送刷单量); 得分 beside 现行得分 and 改动后得分 still asks
    ?? (plain(wanted).length >= 2 ? only(source.columns.filter(c => plain(c.label).endsWith(plain(wanted)))) : undefined)
}

/** The column that names the rows: the first one whose cells are text (站点, 考核项, 区域, 场景). */
export function nameColumn(source: SourceTable): SourceColumn | null {
  return source.columns.find(c => source.rows.some(r => typeof r[c.key] === 'string' && numberOf(r[c.key]) === null && !isEmptyCell(r[c.key]))) ?? null
}
