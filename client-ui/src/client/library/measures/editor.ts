/**
 * Pure state for the 度量与映射 editor: expression assembly, column guesses,
 * trial wording, and list order. No React, no Remote.
 */
import type { MappingDraftInput, MappingTrialView } from '../../remote.ts'
import type { MeasureState } from './present.ts'
import { errorText } from '../../parts/error-text.ts'

/** How a value expression is built. `custom` is the text the user typed. */
export type AggregateMode = 'sum' | 'count' | 'avg' | 'max' | 'min' | 'ratio' | 'custom'

export const AGGREGATE_MODES: readonly { id: AggregateMode; label: string }[] = [
  { id: 'sum', label: '合计' },
  { id: 'count', label: '计数' },
  { id: 'avg', label: '平均' },
  { id: 'max', label: '最大' },
  { id: 'min', label: '最小' },
  { id: 'ratio', label: '分子 ÷ 分母' },
  { id: 'custom', label: '自定义表达式' },
]

/** Pieces of a value expression. Unused pieces stay empty. */
export interface ValueParts {
  mode: AggregateMode
  column: string
  numerator: string
  denominator: string
  custom: string
}

/** Date column or month column, never both. */
export type TimeKind = 'date' | 'month'

/** What the mapping form holds for one measure. */
export interface MeasureFields {
  table: string
  value: ValueParts
  keyColumn: string
  timeKind: TimeKind
  timeColumn: string
  filter: string
  note: string
}

/** A saved mapping row, loosely read: missing fields are empty strings. */
export interface ExistingMapping {
  table: string
  value: string
  sql: string
  note: string
  filter: string
  keyColumn: string
  dateColumn: string
  monthColumn: string
}

/** Default column guess from a table's column names. */
export interface ColumnGuess {
  keyColumn: string
  timeKind: TimeKind
  timeColumn: string
}

/** Chinese lines the trial panel shows as-is. */
export interface TrialDisplay {
  passed: boolean
  headline: string
  coverage: string
  problems: string[]
  warnings: string[]
  missing: string
  sample: { station: string; name: string; value: string }[]
  sql: string
  syntheticNote: string
}

const EMPTY_VALUE: ValueParts = { mode: 'sum', column: '', numerator: '', denominator: '', custom: '' }

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

/**
 * Parse a saved value expression. Anything that is not one of the six built forms
 * becomes a custom expression, kept verbatim (trimmed).
 * @param expression - `value` from a mapping row.
 * @returns the form pieces.
 */
export function parseValue(expression: string): ValueParts {
  const text = expression.trim()
  if (!text) return { ...EMPTY_VALUE }
  const ratio = /^sum\("([^"]+)"\)\s*\/\s*nullif\(\s*sum\("([^"]+)"\)\s*,\s*0\s*\)$/i.exec(text)
  if (ratio) {
    return { mode: 'ratio', column: '', numerator: ratio[1] ?? '', denominator: ratio[2] ?? '', custom: text }
  }
  const count = /^count\(\s*\*\s*\)$/i.exec(text)
  if (count) return { mode: 'count', column: '', numerator: '', denominator: '', custom: text }
  const agg = /^(sum|avg|max|min)\("([^"]+)"\)$/i.exec(text)
  if (agg) {
    const mode = (agg[1] ?? 'sum').toLowerCase() as 'sum' | 'avg' | 'max' | 'min'
    return { mode, column: agg[2] ?? '', numerator: '', denominator: '', custom: text }
  }
  return { mode: 'custom', column: '', numerator: '', denominator: '', custom: text }
}

/**
 * Build the value expression the host expects. Empty when a required column is missing.
 * @param parts - the form pieces.
 * @returns the expression, or ''.
 */
export function assembleValue(parts: ValueParts): string {
  switch (parts.mode) {
    case 'sum':
    case 'avg':
    case 'max':
    case 'min': {
      const column = parts.column.trim()
      return column ? `${parts.mode}(${quoteIdent(column)})` : ''
    }
    case 'count':
      return 'count(*)'
    case 'ratio': {
      const numerator = parts.numerator.trim()
      const denominator = parts.denominator.trim()
      if (!numerator || !denominator) return ''
      return `sum(${quoteIdent(numerator)}) / nullif(sum(${quoteIdent(denominator)}), 0)`
    }
    case 'custom':
      return parts.custom.trim()
    default: {
      const unexpected: never = parts.mode
      return unexpected
    }
  }
}

function pickColumn(names: readonly string[], includes: string, exact: string): string {
  const hits = names.filter(name => name.includes(includes))
  if (hits.length === 0) return ''
  const found = hits.find(name => name === exact)
  if (found) return found
  return [...hits].sort((a, b) => a.length - b.length || names.indexOf(a) - names.indexOf(b))[0] ?? ''
}

/**
 * Guess the station key and the time column. A name containing 站点ID is the key
 * (an exact 站点ID wins). A name containing 日期 is the date column; otherwise a
 * name containing 月份 is the month column. Date wins when both exist.
 * @param names - column names of the selected table.
 * @returns the guess. `timeColumn` is empty when nothing matched.
 */
export function guessColumns(names: readonly string[]): ColumnGuess {
  const keyColumn = pickColumn(names, '站点ID', '站点ID')
  const date = pickColumn(names, '日期', '日期')
  if (date) return { keyColumn, timeKind: 'date', timeColumn: date }
  const month = pickColumn(names, '月份', '月份')
  if (month) return { keyColumn, timeKind: 'month', timeColumn: month }
  return { keyColumn, timeKind: 'date', timeColumn: '' }
}

/**
 * Read a mapping row plus the view-model summary. The row wins when both have a field.
 * @param entry - a `mappings()` row, or undefined.
 * @param model - the view-model mapping, or null.
 * @returns empty strings for anything missing.
 */
export function existingMapping(
  entry: {
    table?: string | undefined
    value?: string | undefined
    sql?: string | undefined
    note?: string | undefined
    filter?: unknown
    keyColumn?: unknown
    dateColumn?: unknown
    monthColumn?: unknown
  } | undefined,
  model: { table: string; value: string; note: string } | null,
): ExistingMapping {
  return {
    table: textOf(entry?.table) || model?.table.trim() || '',
    value: textOf(entry?.value) || model?.value.trim() || '',
    sql: textOf(entry?.sql),
    note: textOf(entry?.note) || model?.note.trim() || '',
    filter: textOf(entry?.filter),
    keyColumn: textOf(entry?.keyColumn),
    dateColumn: textOf(entry?.dateColumn),
    monthColumn: textOf(entry?.monthColumn),
  }
}

/**
 * Initial form. A saved date or month column is kept; blanks are filled from `columnNames`.
 * @param existing - a saved mapping, or undefined for a new one.
 * @param columnNames - columns of the saved table, possibly empty while the catalog loads.
 * @returns the form.
 */
export function initialMeasureFields(existing: ExistingMapping | undefined, columnNames: readonly string[]): MeasureFields {
  const guess = guessColumns(columnNames)
  const date = existing?.dateColumn.trim() ?? ''
  const month = existing?.monthColumn.trim() ?? ''
  const timeKind: TimeKind = date ? 'date' : month ? 'month' : guess.timeKind
  const timeColumn = date || month || guess.timeColumn
  return {
    table: existing?.table.trim() ?? '',
    value: parseValue(existing?.value ?? ''),
    keyColumn: existing?.keyColumn.trim() || guess.keyColumn,
    timeKind,
    timeColumn,
    filter: existing?.filter.trim() ?? '',
    note: existing?.note.trim() ?? '',
  }
}

/**
 * Fill a blank key or time column once the catalog arrives. A column the user already
 * picked is left alone. Returns the same object when nothing changes.
 * @param fields - the current form.
 * @param columnNames - columns of the selected table.
 * @returns the form.
 */
export function fillBlanks(fields: MeasureFields, columnNames: readonly string[]): MeasureFields {
  if (columnNames.length === 0) return fields
  const guess = guessColumns(columnNames)
  const keyColumn = fields.keyColumn.trim() || guess.keyColumn
  let timeKind = fields.timeKind
  let timeColumn = fields.timeColumn.trim()
  if (!timeColumn && guess.timeColumn) {
    timeKind = guess.timeKind
    timeColumn = guess.timeColumn
  }
  if (keyColumn === fields.keyColumn && timeKind === fields.timeKind && timeColumn === fields.timeColumn) return fields
  return { ...fields, keyColumn, timeKind, timeColumn }
}

function keepColumn(name: string, names: ReadonlySet<string>): string {
  return name && names.has(name) ? name : ''
}

/**
 * Switch table. Columns that are not on the new table are replaced by a guess, or cleared.
 * An empty catalog only changes the table name, so a prefilled row is not wiped while tables load.
 * @param fields - the current form.
 * @param table - the newly selected table.
 * @param columnNames - its columns.
 * @returns the form.
 */
export function applyTable(fields: MeasureFields, table: string, columnNames: readonly string[]): MeasureFields {
  if (columnNames.length === 0) return { ...fields, table }
  const names = new Set(columnNames)
  const guess = guessColumns(columnNames)
  const keyColumn = keepColumn(fields.keyColumn, names) || guess.keyColumn
  const keptTime = keepColumn(fields.timeColumn, names)
  const timeKind = keptTime ? fields.timeKind : guess.timeKind
  const timeColumn = keptTime || guess.timeColumn
  const value = fields.value
  const nextValue: ValueParts = value.mode === 'custom' || value.mode === 'count'
    ? value
    : value.mode === 'ratio'
      ? { ...value, numerator: keepColumn(value.numerator, names), denominator: keepColumn(value.denominator, names) }
      : { ...value, column: keepColumn(value.column, names) }
  return { ...fields, table, keyColumn, timeKind, timeColumn, value: nextValue }
}

/** Column names for the selects: selected values first if the catalog does not list them, then name order. */
export function columnOptions(names: readonly string[], selected: readonly string[]): string[] {
  const ordered = [...names].sort((a, b) => a.localeCompare(b, 'zh'))
  const extra = selected.map(name => name.trim()).filter(name => name && !ordered.includes(name))
  return [...extra, ...ordered]
}

/**
 * Table names for the dropdown: name order, filtered by a search box. The current table stays
 * even when the search hides it, so the select does not jump.
 * @param names - table names.
 * @param query - the search box.
 * @param selected - the current table.
 * @returns the options.
 */
export function tableOptions(names: readonly string[], query: string, selected: string): string[] {
  const ordered = [...names].sort((a, b) => a.localeCompare(b, 'zh'))
  const q = query.trim().toLowerCase()
  const filtered = q ? ordered.filter(name => name.toLowerCase().includes(q)) : ordered
  if (selected && !filtered.includes(selected)) return [selected, ...filtered]
  return filtered
}

/**
 * Why the form cannot be sent, or '' when it can.
 * @param fields - the current form.
 * @returns a Chinese sentence.
 */
export function measureDraftError(fields: MeasureFields): string {
  if (!fields.table.trim()) return '要选一张表'
  if (!assembleValue(fields.value)) {
    if (fields.value.mode === 'ratio') return '要选分子列和分母列'
    if (fields.value.mode === 'custom') return '要写取值表达式'
    return '要选取值列'
  }
  if (!fields.keyColumn.trim()) return '要选站点键列'
  if (!fields.timeColumn.trim()) return fields.timeKind === 'month' ? '要选月份列' : '要选日期列'
  return ''
}

/** Why a station-list query cannot be sent, or ''. */
export function stationDraftError(sql: string): string {
  return sql.trim() ? '' : '要写站点列表查询'
}

/**
 * The draft a measure form sends. Empty filter and note are omitted.
 * @param fields - a form that already passed `measureDraftError`.
 * @returns the draft.
 */
export function measureDraft(fields: MeasureFields): MappingDraftInput {
  const filter = fields.filter.trim()
  const note = fields.note.trim()
  const time = fields.timeKind === 'month'
    ? { monthColumn: fields.timeColumn.trim() }
    : { dateColumn: fields.timeColumn.trim() }
  return {
    kind: 'measure',
    table: fields.table.trim(),
    value: assembleValue(fields.value),
    keyColumn: fields.keyColumn.trim(),
    ...time,
    ...(filter ? { filter } : {}),
    ...(note ? { note } : {}),
  }
}

/**
 * The draft a station-list form sends.
 * @param sql - the query.
 * @param note - optional note.
 * @returns the draft.
 */
export function stationDraft(sql: string, note: string): MappingDraftInput {
  const trimmed = note.trim()
  return { kind: 'entity', sql: sql.trim(), ...(trimmed ? { note: trimmed } : {}) }
}

/** A number in the sample table. Null and non-finite values are 空. */
export function formatTrialValue(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '空'
  if (Object.is(value, -0)) return '0'
  if (Number.isInteger(value)) return String(value)
  return String(Math.round(value * 10000) / 10000)
}

/**
 * Trial panel copy. `headline` is 通过 or 没通过. Coverage is `有值个数 / 站点数`.
 * At most 20 sample rows. Synthetic data is marked 合成数据.
 * @param view - `mappingTrial` / `saveMapping` result.
 * @returns the lines.
 */
export function trialDisplay(view: Pick<MappingTrialView, 'ok' | 'kind' | 'stations' | 'withValue' | 'missing' | 'missingCount' | 'problems' | 'warnings' | 'sample' | 'sql'> & {
  source: { synthetic: boolean }
}): TrialDisplay {
  const missingCount = view.missingCount
  const shown = view.missing.slice(0, 8)
  const missing = missingCount <= 0
    ? ''
    : `没取到值的站点：${shown.join('、')}${missingCount > shown.length ? ` 等 ${missingCount} 个` : ''}`
  const coverage = view.kind === 'entity'
    ? `${view.stations} 个站点`
    : `${view.withValue} / ${view.stations} 个站点有值`
  return {
    passed: view.ok,
    headline: view.ok ? '通过' : '没通过',
    coverage,
    problems: [...view.problems],
    warnings: [...view.warnings],
    missing,
    sample: view.sample.slice(0, 20).map(row => ({
      station: row.station,
      name: row.name.trim() || row.station,
      value: formatTrialValue(row.value),
    })),
    sql: view.sql,
    syntheticNote: view.source.synthetic ? '合成数据' : '',
  }
}

const UNMAPPED: ReadonlySet<MeasureState> = new Set(['unmapped', 'unknown'])

/**
 * Unmapped measures first, stable otherwise.
 * @param rows - the list, already filtered.
 * @param stateOf - status of one row.
 * @returns a new array.
 */
export function sortUnmappedFirst<T>(rows: readonly T[], stateOf: (row: T) => MeasureState): T[] {
  return rows
    .map((row, index) => ({ row, index, rank: UNMAPPED.has(stateOf(row)) ? 0 : 1 }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(item => item.row)
}

/** City and month named in the assistant prompt. Scope values win over the scheme title. */
export function placeOf(entry: {
  label?: string | undefined
  period?: string | undefined
  scope?: { values?: readonly string[] | undefined } | undefined
} | undefined): { city: string; period: string } {
  const values = entry?.scope?.values?.map(value => value.trim()).filter(Boolean) ?? []
  return {
    city: values.length > 0 ? values.join('、') : (entry?.label?.trim() || '当前城市'),
    period: entry?.period?.trim() || '当前月份',
  }
}

/** The message sent for one measure. Wording is fixed so the assistant's skill matches. */
export function measureAskText(city: string, period: string, name: string, id: string): string {
  return `为 ${city} ${period} 的度量“${name}”（${id}）建字段映射：用 mapping_propose 找候选，按 /mapping-verify 核对口径，再用 mapping_save 保存。`
}

/** The message sent for the station list. */
export function stationAskText(city: string, period: string): string {
  return `为 ${city} ${period} 建站点映射（站点列表），核对后用 mapping_save（kind: entity）保存。`
}

/** First line of the station-mapping block. */
export function stationHeadline(present: boolean, database: string): string {
  const name = database.trim() || '主数据库'
  return present ? `已有站点映射 · 主数据库「${name}」` : `还没有站点映射 · 主数据库「${name}」`
}

/** Mapping file path, or a short line when the source did not name one. */
export function mappingFileText(file: string): string {
  return file.trim() || '映射文件还没有记录'
}

/** A thrown Remote failure, safe to show. */
export function messageText(error: unknown): string {
  return errorText(error, '操作失败，请重试')
}

/** The station-list row, if the mapping file has one. */
export function stationRow<T extends { kind: string; target: string }>(rows: readonly T[]): T | undefined {
  return rows.find(row => row.kind === 'entity' && row.target === 'station')
}

const BUSY: Record<string, string> = { trial: '试算', save: '保存', remove: '删除', ask: '打开对话' }

/**
 * Why the mapping buttons are greyed out (docs/foundation-plan.md F4.2): another action is running. Written beside the
 * buttons, not only as a hover tip. Null when nothing runs.
 */
export function busyReason(busy: string): string | null {
  if (!busy) return null
  return `正在${BUSY[busy] ?? '处理'}，完成后其他按钮才能用`
}
