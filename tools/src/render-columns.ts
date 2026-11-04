// Header lineage of a render table, and the gate on its numeric columns (docs/next-optimization-plan.md §14).
// A column's lineage is, in order: an explicit ref / lineage, a declared formula, a `from` (a whole column taken from a
// sql_query or metric_compute / score_compute result), the object its cells' traces belong to, the library object its
// header names. A column with numbers that is none of these is refused; a text column is 模型撰写. Every number is
// checked: library columns against the cited run, `from` columns against the result, formulas row by row.
// An empty column whose header names a column of a cited table or a tool table of this reply's runs, and a numeric
// column equal to this session's sql_query, are that column even when `from` was left out.
import { formatNumber } from '@dsa/fixtures'
import type { CellValue, ColumnLineage, ColumnNode, ColumnRef, ColumnToken, NumberTag, TableColumn, TaggedNumber } from '@dsa/fixtures'
import type { LibraryDoc, LibraryIndexEntry, RunRecord } from '@dsa/library-host/client'
import { checkFormula, displayTolerance, evaluateRow, formulaDisplay, formulaOrder, parseFormula, type FormulaEnv, type ParsedFormula } from './column-formula.ts'
import { derivedNode, inline, libraryLink, modelNode, modelTextNode } from './column-lineage.ts'
import { fmtScore, parseResultId, stationOf, type RunServices } from './run-util.ts'
import { sqlColumnRef, sqlResult, sqlResultsFor, type SqlResult } from './sql-results.ts'
import { quotedProblem, schemeList } from './quoted-values.ts'
import { sqlColumnLineage } from './sql-lineage.ts'
import { cellValue, matchTracedColumn, numberOfText, shownNumber, toolColumnRef, toolTable, toolTablesFor, type ToolTable } from './tool-tables.ts'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isTagged = (cell: CellValue | undefined): cell is TaggedNumber => isRecord(cell) && typeof (cell as { v?: unknown }).v === 'number'

/** A cited engine run with its library entry. */
export interface ColumnRun { run: RunRecord; entry: LibraryIndexEntry }

export interface ColumnScope {
  svc: RunServices
  runs: ReadonlyMap<string, ColumnRun>
  fallbackRun: string
  /** Run ids this table cites, in appearance order. */
  tableRuns: string[]
  /** Conversation id; numeric columns may match this session's sql_query results. */
  session?: string
}

/** What one column needs before its lineage is decided. */
interface Spec {
  key: string
  label: string
  align?: 'start' | 'end'
  unit?: string
  ref?: { id: string; versionId?: string }
  formula?: string
  from?: string
}

/** sql_query / engine results a table's checks used, for the note under a model formula. */
type Against = Set<string>

function specOf(col: unknown, i: number): Spec {
  if (typeof col === 'string' && col) return { key: col, label: col }
  if (!isRecord(col)) return { key: `c${i}`, label: `列${i + 1}` }
  const named = [col.label, col.name, col.title, col.header].find((v): v is string => typeof v === 'string' && v !== '')
  // rows keyed by the column's name when it has no key (render-reply keys rows given in column order the same way)
  const key = typeof col.key === 'string' && col.key ? col.key : named ?? `c${i}`
  const label = named ?? key
  const lineage = col.lineage
  const versionId = isRecord(lineage) && typeof lineage.versionId === 'string' && lineage.versionId.trim() ? lineage.versionId.trim() : undefined
  const refId = typeof lineage === 'string' ? lineage.trim() : isRecord(lineage) && typeof lineage.id === 'string' ? lineage.id.trim() : typeof col.ref === 'string' ? col.ref.trim() : ''
  return {
    key, label,
    ...(col.align === 'start' || col.align === 'end' ? { align: col.align } : {}),
    ...(typeof col.unit === 'string' ? { unit: col.unit } : {}),
    ...(refId ? { ref: versionId ? { id: refId, versionId } : { id: refId } } : {}),
    ...(typeof col.formula === 'string' && col.formula.trim() ? { formula: col.formula.trim() } : {}),
    ...(typeof col.from === 'string' && col.from.trim() ? { from: col.from.trim() } : {}),
  }
}

function libraryHas(doc: LibraryDoc, id: string): boolean {
  if (doc.aggregation?.id === id) return true
  const lists = [doc.entities, doc.measures, doc.metrics, doc.targets, doc.scoringRules, doc.gradeRules, doc.payoutRules, doc.overrides]
  return lists.some(list => Array.isArray(list) && list.some(object => object?.id === id))
}

/** A library id by id or by name; `station` and `param:` ids as given. */
function objectId(scope: ColumnScope, doc: LibraryDoc, text: string): string | null {
  if (text === 'station' || text.startsWith('param:')) return text
  if (libraryHas(doc, text)) return text
  const named = scope.svc.store.resolveColumn(doc, text)
  return named && (named === 'station' || named.startsWith('param:') || libraryHas(doc, named)) ? named : null
}

function runOf(scope: ColumnScope, id: string | undefined): (ColumnRun & { id: string }) | null {
  const runId = id && scope.runs.has(id) ? id : scope.tableRuns.find(r => scope.runs.has(r)) ?? (scope.runs.has(scope.fallbackRun) ? scope.fallbackRun : '')
  const found = runId ? scope.runs.get(runId) : undefined
  return found ? { ...found, id: runId } : null
}

function docOf(scope: ColumnScope, versionId: string): LibraryDoc | null {
  return scope.svc.store.get(versionId) ?? null
}

/** Value of a library object for a station in a run, or null when the run has none. */
export function runValue(run: RunRecord, doc: LibraryDoc, id: string, station: string): number | null {
  const result = run.result as any
  const score = (result?.scores ?? []).find((s: any) => s.station === station)
  if (doc.aggregation?.id === id) return typeof score?.total?.value === 'number' ? score.total.value : null
  const item = (score?.items ?? []).find((i: any) => i.rule === id)
  if (item) return typeof item.score?.value === 'number' ? item.score.value : null
  const traces = Object.values(result?.traces ?? {}) as any[]
  for (const kind of ['metric', 'measure', 'payout']) {
    const hit = traces.find(t => t.kind === kind && t.object === id && stationOf(String(t.id)) === station && typeof t.value === 'number')
    if (hit) return hit.value
  }
  return null
}

/** The same value with the trace it was read from, for filling an empty column. */
function runCell(run: RunRecord, doc: LibraryDoc, id: string, station: string): { value: number; trace?: string; score?: boolean } | null {
  const result = run.result as any
  const score = (result?.scores ?? []).find((s: any) => s.station === station)
  if (doc.aggregation?.id === id) return typeof score?.total?.value === 'number' ? { value: score.total.value, trace: score.total.trace, score: true } : null
  const item = (score?.items ?? []).find((i: any) => i.rule === id)
  if (item) return typeof item.score?.value === 'number' ? { value: item.score.value, trace: item.score.trace, score: true } : null
  const traces = Object.values(result?.traces ?? {}) as any[]
  for (const kind of ['metric', 'measure', 'payout']) {
    const hit = traces.find(t => t.kind === kind && t.object === id && stationOf(String(t.id)) === station && typeof t.value === 'number')
    if (hit) return { value: hit.value, trace: String(hit.id) }
  }
  return null
}

/** Station id of each row, from the column whose lineage is the station list (by name or id). */
function stationsOf(rows: readonly Record<string, CellValue>[], stationKey: string | null, run: RunRecord | null): (string | null)[] {
  if (!stationKey) return rows.map(() => null)
  const byName = new Map<string, string>()
  for (const [id, name] of Object.entries(run?.stationNames ?? {})) byName.set(String(name), id)
  return rows.map(row => {
    const cell = row[stationKey]
    const text = typeof cell === 'string' ? cell.trim() : isRecord(cell) && typeof (cell as { text?: unknown }).text === 'string' ? String((cell as { text: string }).text).trim() : ''
    if (!text) return null
    if (run?.stationNames && Object.hasOwn(run.stationNames, text)) return text
    return byName.get(text) ?? null
  })
}

/** Text of a text or status cell; null for numbers. */
function textOf(cell: CellValue | number | null | undefined): string | null {
  if (typeof cell === 'string') return cell.trim()
  if (isRecord(cell) && !isTagged(cell) && typeof (cell as { text?: unknown }).text === 'string') return String((cell as { text: string }).text).trim()
  return null
}

/** A cell with nothing in it: missing, null, empty or a dash. */
const blank = (cell: CellValue | undefined): boolean => cell === undefined || cell === null || (typeof cell === 'string' && /^\s*[—–-]?\s*$/u.test(cell))

function cellNumber(cell: CellValue | undefined): number | null {
  return isTagged(cell) ? cell.v : null
}

function shown(cell: TaggedNumber): string {
  return cell.text ?? String(cell.v)
}

function near(cell: TaggedNumber, value: number): boolean {
  return Math.abs(value - cell.v) <= displayTolerance(cell.v, cell.text) + 1e-9 * Math.max(1, Math.abs(cell.v))
}

/** Rows of another table (a sql result, a tool table) matched to this one, and the columns that matched them. */
interface Aligned<T> { rows: (T | null)[]; by: string[] }

/**
 * By the text columns both tables have whose values identify every row; else by a text column of ours whose values
 * name one row each in some column of theirs (站名 against 站点). By position only when no column of ours names the
 * rows: a table that names its rows and cannot be matched is not matched, so a number never lands on another row.
 * @param theirText - the text of one of their rows in the column with this label, or null when they have no such text.
 */
function alignRows<T>(theirs: readonly T[], labels: readonly string[], theirText: (row: T, label: string) => string | null, rows: readonly Record<string, CellValue>[], specs: readonly Spec[]): Aligned<T> {
  const has = (label: string) => labels.includes(label)
  const shared = specs.filter(spec => has(spec.label) && rows.every(row => textOf(row[spec.key]) !== null))
  if (shared.length) {
    const keys = shared.filter(spec => rows.every(row => theirs.some(r => theirText(r, spec.label) === textOf(row[spec.key]))))
    if (!keys.length) return { rows: rows.map(() => null), by: [] }
    // each row must name one of theirs: 站点难度「C」on every row is shared, but it is every row's, not one (h02 r2
    // filled the first C station's 刷单量 into all nine rows). Then the row names (站点 against 站点名称) below decide.
    const matched = rows.map(row => {
      const hits = theirs.filter(r => keys.every(spec => theirText(r, spec.label) === textOf(row[spec.key])))
      return hits.length === 1 ? hits[0] as T : null
    })
    if (matched.every(row => row !== null)) return { rows: matched, by: keys.map(spec => spec.label) }
  }
  // our columns that name the rows: text on every row, no two rows the same
  const naming = specs.filter(spec => {
    const texts = rows.map(row => (isTagged(row[spec.key]) ? null : textOf(row[spec.key])))
    return rows.length > 0 && texts.every(text => text !== null) && new Set(texts).size === texts.length
  })
  if (!naming.length) return { rows: rows.map((_, i) => theirs[i] ?? null), by: [] }
  for (const spec of naming) {
    for (const label of labels) {
      const matched = rows.map(row => {
        const hits = theirs.filter(r => theirText(r, label) === textOf(row[spec.key]))
        return hits.length === 1 ? hits[0] as T : null
      })
      if (matched.every(row => row !== null)) return { rows: matched, by: [label] }
    }
  }
  return { rows: rows.map(() => null), by: [] }
}

function sqlRows(result: SqlResult, rows: readonly Record<string, CellValue>[], specs: readonly Spec[]): Aligned<Record<string, unknown>> {
  const text = (value: unknown): string | null => (typeof value === 'string' ? value.trim() : value === null || value === undefined ? null : String(value))
  return alignRows(result.rows, result.columns, (row, label) => text(row[label]), rows, specs)
}

function toolRows(table: ToolTable, rows: readonly Record<string, CellValue>[], specs: readonly Spec[]): Aligned<Record<string, CellValue | number>> {
  const keyOf = (label: string) => table.columns.find(c => c.label === label)?.key
  return alignRows(table.rows, table.columns.map(c => c.label), (row, label) => { const key = keyOf(label); return key === undefined ? null : textOf(row[key]) }, rows, specs)
}

/** What to say when a row of another table could not be found. */
function alignHint(id: string, aligned: Aligned<unknown>, textColumns: readonly string[]): string {
  if (aligned.by.length) return `（按「${aligned.by.join('」「')}」对行）`
  return textColumns.length ? `（没有能对上行的文字列，按位置对行；请让表里有一列和 ${id} 的「${textColumns.join('」或「')}」同名同值，用来对行）` : '（按位置对行）'
}

/** A number with a word in front, which no formula can produce: 低 100.0、高 18.6. */
const WORDED_NUMBER = /^(?:高|低|多|少|升|降|涨|跌|增|减|差|约|↑|↓)\s*[+\-−]?\d[\d,]*(?:\.\d+)?\s*(?:%|％|分|元|单|个|站|天|次|人|pp)?$/u

/** A number written as text, as a number cell for the checks (the row shown keeps the text). */
function numberFromText(cell: CellValue | undefined): TaggedNumber | null {
  if (typeof cell !== 'string') return null
  const v = numberOfText(cell)
  return v === null ? null : { v, text: cell.trim(), tag: 'computed' }
}

/** A column that only numbers the rows (排名 1, 2, 3 …): position, not a computed value. */
function isOrdinal(spec: Spec, rows: readonly Record<string, CellValue>[]): boolean {
  if (!/排名|名次|序号|排序|^#$|^no\.?$/iu.test(spec.label)) return false
  const values = rows.map(row => { const cell = row[spec.key]; return isTagged(cell) ? cell.v : null })
  if (values.some(v => v === null || !Number.isInteger(v))) return false
  return [...values].sort((a, b) => (a as number) - (b as number)).every((v, i) => v === i + 1)
}

/** Drop a trailing unit in brackets: 区域中位数（分） → 区域中位数. */
export const bareLabel = (label: string): string => label.replace(/\s*[（(][^（）()]*[）)]\s*$/u, '').trim()
const bare = bareLabel

/**
 * A tool column's lineage, for a column of this table. Its references to the tool table's other columns point at the
 * column of this table with the same label, or carry that column's lineage inline when this table has none.
 */
function remapped(lineage: ColumnLineage, table: ToolTable, specs: readonly Spec[], depth = 0): ColumnLineage {
  return 'node' in lineage ? { node: remapNode(lineage.node, table, specs, depth) } : lineage
}

function remapNode(node: ColumnNode, table: ToolTable, specs: readonly Spec[], depth: number): ColumnNode {
  if (!node.formula) return node
  const token = (t: ColumnToken): ColumnToken => {
    const ref = t.ref
    if (ref === undefined) return t
    if ('node' in ref) return { text: t.text, ref: { node: remapNode(ref.node, table, specs, depth + 1) } }
    if (!('column' in ref)) return t
    const theirs = table.columns.find(c => c.key === ref.column)
    const mine = theirs ? specs.find(spec => bare(spec.label) === bare(theirs.label)) : undefined
    if (mine) return { text: t.text, ref: { column: mine.key } }
    if (theirs?.lineage && depth < 4) return { text: t.text, ref: remapped(theirs.lineage, table, specs, depth + 1) }
    return { text: t.text }
  }
  return { ...node, formula: node.formula.map(token) }
}

/** A library object's name in a document, for a formula token. */
function objectName(doc: LibraryDoc, id: string): string {
  if (doc.aggregation?.id === id) return String((doc.aggregation as { name?: unknown }).name ?? '总分')
  const lists = [doc.entities, doc.measures, doc.metrics, doc.targets, doc.scoringRules, doc.gradeRules, doc.payoutRules, doc.overrides]
  for (const list of lists) {
    const found = Array.isArray(list) ? (list as { id?: string; name?: string; item?: string }[]).find(object => object?.id === id) : undefined
    if (found) return String(found.name ?? found.item ?? id)
  }
  return id
}

/**
 * The other column of the same source a header names when `from` points elsewhere (表头「区域」, from 站数): the card
 * would show one column's numbers under another's name. Null when the header is this column or a name of its own.
 */
function otherColumn(header: string, column: string, labels: readonly string[]): string | null {
  const head = bare(header)
  if (head === bare(column)) return null
  return labels.find(label => label !== column && bare(label) === head) ?? null
}

/**
 * Whether a header names the object a result id gives (配送准时率得分 for the on-time scoring rule), or is a bare
 * value word (得分). 权重 or 失分 over a score result is another number.
 */
function headerNames(label: string, doc: LibraryDoc, id: string): boolean {
  const head = bare(label).replace(/(得分|分数|达成值|指标值|结果|值|分)$/u, '')
  if (!head) return true
  const rule = (doc.scoringRules as { id?: string; metric?: string }[] | undefined)?.find(r => r.id === id)
  const names = [objectName(doc, id), ...(rule?.metric ? [objectName(doc, rule.metric)] : [])]
  return names.some(name => name.includes(head) || head.includes(name))
}

function numberOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return null
}

/** What fillFrom would show, so two sources with the same values are not treated as a conflict. */
function fillKey(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return `n:${value}`
  if (typeof value === 'string') {
    const n = numberOfText(value)
    if (n !== null) return `n:${n}`
    const text = value.trim()
    return text === '' || text === '—' || text === '–' || text === '-' ? '—' : `s:${text}`
  }
  if (value == null) return '—'
  if (isTagged(value as CellValue)) return `n:${(value as TaggedNumber).v}`
  if (isRecord(value) && typeof (value as { text?: unknown }).text === 'string') return `s:${String((value as { text: string }).text).trim()}`
  return `j:${JSON.stringify(value)}`
}

function sameFill(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, i) => fillKey(value) === fillKey(b[i]))
}

/** Up to three `from`s the model can copy onto the column. */
function fromAdvice(froms: readonly string[]): string {
  const shown = [...new Set(froms)].slice(0, 3).map(from => `from: "${from}"`)
  return shown.length ? `可以写 ${shown.join('、')}` : ''
}

/** One value per row when every row aligns the way fillFrom requires; null when a row does not. */
function valuesOf<T>(aligned: Aligned<T>, read: (row: T) => unknown): unknown[] | null {
  const out: unknown[] = []
  for (const row of aligned.rows) {
    if (row == null) return null
    out.push(read(row))
  }
  return out.length ? out : null
}

/** `filled`: the cells of formula columns the model left empty, computed here (column key → one cell per row). */
interface Built { columns: TableColumn[]; against: string[]; filled: Record<string, CellValue[]> }

/**
 * Lineage of every column, and the checks on its numbers.
 * @returns the columns, or the problems (Chinese, for the model) by column.
 */
export function resolveColumns(raw: unknown, given: readonly Record<string, CellValue>[], where: string, scope: ColumnScope): Built | { problems: string[] } {
  const specs: Spec[] = Array.isArray(raw) && raw.length
    ? raw.map((col, i) => specOf(col, i))
    : Object.keys(given[0] ?? {}).map(key => ({ key, label: key }))
  // A number written as text is still a number: it is checked like one.
  const rows: Record<string, CellValue>[] = given.map(row => Object.fromEntries(Object.entries(row).map(([key, cell]) => [key, numberFromText(cell) ?? cell])))
  if (!specs.length) return { problems: [`${where} 缺少 columns，也没有行可以推断列`] }
  const problems: string[] = []
  const lineage = new Map<string, ColumnLineage>()
  const against: Against = new Set()
  const at = (spec: Spec) => `${where} 列「${spec.label}」`
  const baseRun = runOf(scope, undefined)
  const baseDoc = baseRun ? docOf(scope, baseRun.entry.versionId) : null

  // The station column first: library lookups go row by row through it.
  let stationKey: string | null = null
  for (const spec of specs) {
    const id = spec.ref?.id ?? (baseDoc ? scope.svc.store.resolveColumn(baseDoc, spec.label) : null)
    if (id === 'station' && !rows.some(row => isTagged(row[spec.key]))) { stationKey = spec.key; break }
  }
  const stations = stationsOf(rows, stationKey, baseRun?.run ?? null)

  /** Check a numeric column against a library object of `run`, row by row (a cell's own trace first). */
  const checkLibrary = (spec: Spec, run: ColumnRun & { id: string }, doc: LibraryDoc, id: string): string | null => {
    const traces = (run.run.result as any)?.traces ?? {}
    for (let i = 0; i < rows.length; i++) {
      const cell = rows[i]?.[spec.key]
      if (!isTagged(cell)) continue
      const traced = cell.trace ? traces[cell.trace] : undefined
      if (traced && typeof traced.value === 'number') {
        // a trace of another object only borrows that number's provenance for this column
        if (traced.object !== id) return `${at(spec)} 第 ${i + 1} 行的 trace ${cell.trace} 是「${objectName(doc, String(traced.object))}」的，这一列是「${objectName(doc, id)}」`
        if (!near(cell, traced.value)) return `${at(spec)} 第 ${i + 1} 行写的是 ${shown(cell)}，它的 trace ${cell.trace} 的值是 ${traced.value}`
        continue
      }
      const station = stations[i]
      if (!station) return `${at(spec)} 第 ${i + 1} 行的数没有 trace，表里也没有能对上站点的「站点」列，无法按运行 ${run.id} 核对。请带上 trace，或加一列站点名称`
      const value = runValue(run.run, doc, id, station)
      if (value === null) return `${at(spec)} 第 ${i + 1} 行：运行 ${run.id} 里没有这个站点的「${spec.label}」，无法核对`
      if (!near(cell, value)) return `${at(spec)} 第 ${i + 1} 行写的是 ${shown(cell)}，运行 ${run.id} 里这个站点是 ${value}`
    }
    against.add(run.id)
    return null
  }

  /** Check a whole column against a tool table's column, row by row; null when it agrees. */
  const checkTool = (spec: Spec, table: ToolTable, column: TableColumn): string | null => {
    const aligned = toolRows(table, rows, specs)
    for (let i = 0; i < rows.length; i++) {
      const cell = rows[i]?.[spec.key]
      if (!isTagged(cell)) continue
      const value = cellValue(aligned.rows[i]?.[column.key] ?? undefined)
      if (value === null || !near(cell, value)) {
        const texts = table.columns.filter(c => table.rows.some(r => textOf(r[c.key]) !== null && cellValue(r[c.key]) === null)).map(c => c.label)
        return `${at(spec)} 第 ${i + 1} 行写的是 ${shown(cell)}，${table.id} 的「${column.label}」${value === null ? '在这一行没有值（或对不上行）' : `是 ${value}`}${alignHint(table.id, aligned, texts)}`
      }
    }
    return null
  }

  /**
   * A header that is a column of a tool table of this run (失分 of station_diagnose) whose rows match ours but whose
   * numbers differ: the numbers are some other step's (a score under 失分), not what the header says.
   */
  const toolClash = (spec: Spec, runId: string): string | null => {
    for (const table of toolTablesFor([runId])) {
      for (const column of table.columns) {
        if (bare(column.label) !== bare(spec.label)) continue
        const aligned = toolRows(table, rows, specs)
        if (!rows.length || aligned.rows.some(row => !row)) continue
        if (rows.some((row, i) => { const cell = row[spec.key]; const value = cellValue(aligned.rows[i]?.[column.key] ?? undefined); return isTagged(cell) && value !== null && !near(cell, value) })) {
          return `${at(spec)} 的数和 ${table.id} 的「${column.label}」对不上：这些数是它们 trace 那一步的值，不是「${column.label}」。取自那张表就写 from "${table.id}:${column.label}"，否则改表头`
        }
      }
    }
    return null
  }

  /**
   * The column of a query or tool table a text column was copied from (排名区域 from the sql_query result the other
   * columns cite): the same label and the same text on every row. Null when the model wrote the texts itself.
   */
  const copiedText = (spec: Spec): ColumnLineage | null => {
    const texts = rows.map(row => textOf(row[spec.key]))
    if (!rows.length || texts.some(text => text === null)) return null
    const label = bare(spec.label)
    const cited = specs.flatMap(s => (s.from ? [s.from] : []))
    const queries = [...new Map(cited.flatMap(from => { const sql = sqlColumnRef(from); return sql && !('error' in sql) ? [[sql.result.id, sql.result] as const] : [] })).values()]
    for (const result of queries) {
      const column = result.columns.find(c => c === spec.label || c === label)
      if (column === undefined) continue
      const aligned = sqlRows(result, rows, specs)
      if (texts.every((text, i) => { const value = aligned.rows[i]?.[column]; return value !== undefined && value !== null && String(value).trim() === text })) {
        against.add(result.id)
        return sqlColumnLineage(result, column)
      }
    }
    const tables = [...new Map([
      ...cited.flatMap(from => { const tool = toolColumnRef(from); return tool && !('error' in tool) ? [tool.table] : [] }),
      ...toolTablesFor(scope.runs.keys()),
    ].map(table => [table.id, table] as const)).values()]
    for (const table of tables) {
      const column = table.columns.find(c => c.lineage && bare(c.label) === label)
      if (!column?.lineage) continue
      const aligned = toolRows(table, rows, specs)
      if (texts.every((text, i) => textOf(aligned.rows[i]?.[column.key] as CellValue | undefined) === text)) {
        against.add(table.id)
        return remapped(column.lineage, table, specs)
      }
    }
    return null
  }

  interface AutoMatch { from: string; values: unknown[] | null }

  /**
   * `from` for a column left empty on every row. Cited tables first, then tool tables of this reply's runs.
   * Several that align with different values are not guessed; a same-named column that does not align is named so
   * the model can write `from`.
   */
  function emptyColumnFrom(spec: Spec, cited: readonly string[]): { from: string } | { conflict: string } | { advice: string } {
    const label = bare(spec.label)
    const seen = new Set<string>()
    const toolMatches = (table: ToolTable, into: AutoMatch[]): void => {
      if (seen.has(table.id)) return
      seen.add(table.id)
      for (const column of table.columns) {
        if (!column.lineage || bare(column.label) !== label) continue
        const from = `${table.id}:${column.label}`
        const resolved = toolColumnRef(from)
        if (!resolved || 'error' in resolved || resolved.column.key !== column.key) continue
        into.push({ from, values: valuesOf(toolRows(table, rows, specs), row => row[column.key]) })
      }
    }
    const sqlMatches = (result: SqlResult, into: AutoMatch[]): void => {
      if (seen.has(result.id)) return
      seen.add(result.id)
      for (const column of result.columns) {
        if (bare(column) !== label) continue
        const from = `${result.id}:${column}`
        const resolved = sqlColumnRef(from)
        if (!resolved || 'error' in resolved || resolved.column !== column) continue
        into.push({ from, values: valuesOf(sqlRows(result, rows, specs), row => row[column]) })
      }
    }
    const tier1: AutoMatch[] = []
    for (const from of cited) {
      const tool = toolColumnRef(from)
      if (tool && !('error' in tool)) toolMatches(tool.table, tier1)
      const sql = sqlColumnRef(from)
      if (sql && !('error' in sql)) sqlMatches(sql.result, tier1)
    }
    const tier2: AutoMatch[] = []
    for (const table of toolTablesFor(scope.runs.keys())) toolMatches(table, tier2)
    const choose = (matches: readonly AutoMatch[]): { from: string } | { conflict: true } | null => {
      const aligned = matches.filter((m): m is AutoMatch & { values: unknown[] } => m.values !== null)
      const first = aligned[0]
      if (!first) return null
      return aligned.every(m => sameFill(m.values, first.values)) ? { from: first.from } : { conflict: true }
    }
    const chosen1 = choose(tier1)
    const picked = chosen1 ?? choose(tier2)
    if (picked && 'from' in picked) return picked
    if (picked && 'conflict' in picked) {
      const which = chosen1 && 'conflict' in chosen1 ? tier1 : tier2
      return { conflict: fromAdvice(which.filter(m => m.values !== null).map(m => m.from)) }
    }
    return { advice: fromAdvice([...tier1, ...tier2].map(m => m.from)) }
  }

  /** This session's sql column with the same header, when every row's number matches that result. Newest wins. */
  function copiedSql(spec: Spec): { result: SqlResult; column: string } | null {
    const session = scope.session ?? ''
    if (!session) return null
    const label = bare(spec.label)
    const list = sqlResultsFor(session)
    for (let i = list.length - 1; i >= 0; i--) {
      const result = list[i]
      if (!result) continue
      const column = result.columns.find(name => bare(name) === label && sqlAgrees(spec, result, name))
      if (column) return { result, column }
    }
    return null
  }

  function sqlAgrees(spec: Spec, result: SqlResult, column: string): boolean {
    if (!rows.length) return false
    const matched = sqlRows(result, rows, specs)
    for (let i = 0; i < rows.length; i++) {
      const cell = rows[i]?.[spec.key]
      if (!isTagged(cell)) return false
      const value = numberOf(matched.rows[i]?.[column])
      if (value === null || !near(cell, value)) return false
    }
    return true
  }

  // A column none of whose rows has a value is a key mix-up, unless its header names a column we can fill from.
  const absent = new Set<string>()
  const cited = specs.flatMap(s => s.from ? [s.from] : [])
  for (const spec of specs) {
    if (spec.formula || spec.from || !given.length || given.some(row => row[spec.key] !== undefined)) continue
    const inferred = emptyColumnFrom(spec, cited)
    if ('from' in inferred) { spec.from = inferred.from; continue }
    absent.add(spec.key)
    const base = `${at(spec)} 在每一行里都没有值：行的键要和列的 key 一致（这一列的 key 是「${spec.key}」，第 1 行的键是「${Object.keys(given[0] ?? {}).join('」「')}」），或按列顺序写成数组`
    if ('conflict' in inferred) {
      problems.push(inferred.conflict
        ? `${at(spec)} 有多个同名列都能对上每一行，但值不相同，请写明 from。${inferred.conflict}`
        : `${at(spec)} 有多个同名列都能对上每一行，但值不相同，请写明 from`)
      continue
    }
    problems.push(inferred.advice ? `${base}。${inferred.advice}` : base)
  }

  // A number with a word in front (低 100.0) cannot be checked or given a formula.
  const worded = new Set<string>()
  for (const spec of specs) {
    const i = given.findIndex(row => typeof row[spec.key] === 'string' && WORDED_NUMBER.test(String(row[spec.key]).trim()))
    if (i < 0) continue
    worded.add(spec.key)
    problems.push(`${at(spec)} 第 ${i + 1} 行把数写成了文字「${String(given[i]?.[spec.key]).trim()}」：表格里的数写成数字单元格 {v,text,tag}，方向用正负号（如 −100.0），文字说明另起一列；这样表头才能给出公式`)
  }

  const numeric = (spec: Spec) => rows.some(row => isTagged(row[spec.key]))
  const quotedOnly = (spec: Spec) => rows.every(row => !isTagged(row[spec.key]) || row[spec.key] && (row[spec.key] as TaggedNumber).tag === 'quoted')
  /** The text cells of a row by header (站点难度 → A): a scheme line can depend on the row's group. */
  const rowTexts = (row: Record<string, CellValue>): Record<string, string> => Object.fromEntries(specs.flatMap(other => {
    const cell = row[other.key]
    const text = typeof cell === 'string' ? cell.trim() : isRecord(cell) && typeof cell.text === 'string' && !isTagged(cell) ? cell.text.trim() : ''
    return text && bare(other.label).length >= 2 ? [[bare(other.label), text]] : []
  }))
  /** Scheme numbers (tag quoted) under a ref are numbers written in that library object. */
  const quotedCheck = (spec: Spec, doc: LibraryDoc, id: string): string | null => {
    for (const [i, row] of rows.entries()) {
      const cell = row[spec.key]
      if (!isTagged(cell) || cell.tag !== 'quoted') continue
      const bad = quotedProblem(doc, id, cell.v, cell.text, spec.label, rowTexts(row))
      if (bad) return `${at(spec)} 第 ${i + 1} 行${bad}`
    }
    // a scheme number that differs from station to station (0.05 for one, 0.1 for another): the scheme has both, but
    // not which station takes which, so swapping them would pass (h07 r4). Grade lines go by the row's group above.
    if (stations.some(Boolean) && schemeList(doc, id, spec.label)) {
      const values = [...new Set(rows.flatMap(row => { const cell = row[spec.key]; return isTagged(cell) && cell.tag === 'quoted' ? [cell.v] : [] }))]
      if (values.length > 1) return `${at(spec)} 的数逐站不同（${values.join('、')}）：方案 ${id} 里这几个数都有，但哪一站用哪个不是方案写着的，核对不了。按站取的数请引用工具结果（from tb_…/sql_… 的列），或改标 inferred 并在正文说明怎么定的`
    }
    return null
  }

  /** Cells this gate wrote: formula columns and from columns the model left empty (column key → one cell per row). */
  const filled: Record<string, CellValue[]> = {}
  /**
   * A from column left empty on every row, filled from its source by the rows matched through the text columns both
   * tables have (站点, 考核项). Returns a problem when a row cannot be matched.
   */
  const fillFrom = (spec: Spec, aligned: Aligned<Record<string, unknown>>, source: string, read: (row: Record<string, unknown>) => unknown, tag: NumberTag): string | null => {
    const cells: CellValue[] = []
    for (let i = 0; i < rows.length; i++) {
      const row = aligned.rows[i]
      if (!row) return `${at(spec)} 第 ${i + 1} 行在 ${source} 里对不上行${aligned.by.length ? `（按「${aligned.by.join('」「')}」对行）` : '：两张表要有同名、同值的文字列（如站点、考核项）来对行'}`
      const value = read(row)
      const worded = typeof value === 'string' ? numberOfText(value) : null
      cells.push(typeof value === 'number' ? { v: value, text: shownNumber(value), tag }
        : worded !== null ? { v: worded, text: String(value), tag }
          : value === null || value === undefined ? '—' : (value as CellValue))
    }
    cells.forEach((cell, i) => { (rows[i] as Record<string, CellValue>)[spec.key] = cell })
    filled[spec.key] = cells
    return null
  }

  // Pass 1: everything but formulas.
  for (const spec of specs) {
    if (spec.formula || worded.has(spec.key) || absent.has(spec.key)) continue
    const hasNumbers = numeric(spec)
    if (spec.from) {
      const tool = toolColumnRef(spec.from)
      if (tool && 'error' in tool) { problems.push(`${at(spec)}：${tool.error}`); continue }
      if (tool) {
        if (!tool.column.lineage) { problems.push(`${at(spec)}：工具结果的「${tool.column.label}」列没有溯源，不能整列引用`); continue }
        const other = otherColumn(spec.label, tool.column.label, tool.table.columns.map(c => c.label))
        if (other) { problems.push(`${at(spec)} 的表头是 ${tool.table.id} 的「${other}」列，from 却指向「${tool.column.label}」：from 写成 "${tool.table.id}:${other}"，或把表头改成这一列的名字`); continue }
        if (rows.length && rows.every(row => blank(row[spec.key]))) {
          const bad = fillFrom(spec, toolRows(tool.table, rows, specs) as Aligned<Record<string, unknown>>, tool.table.id, row => row[tool.column.key], 'computed')
          if (bad) { problems.push(bad); continue }
        }
        const bad = checkTool(spec, tool.table, tool.column)
        if (bad) { problems.push(bad); continue }
        against.add(tool.table.id)
        lineage.set(spec.key, remapped(tool.column.lineage, tool.table, specs))
        continue
      }
      const sql = sqlColumnRef(spec.from)
      if (sql && 'error' in sql) { problems.push(`${at(spec)}：${sql.error}`); continue }
      if (sql) {
        const other = otherColumn(spec.label, sql.column, sql.result.columns)
        if (other) { problems.push(`${at(spec)} 的表头是 ${sql.result.id} 的「${other}」列，from 却指向「${sql.column}」：from 写成 "${sql.result.id}:${other}"，或把表头改成这一列的名字`); continue }
        if (rows.length && rows.every(row => blank(row[spec.key]))) {
          const bad = fillFrom(spec, sqlRows(sql.result, rows, specs), sql.result.id, row => row[sql.column], 'temporary')
          if (bad) { problems.push(bad); continue }
        }
        const matched = sqlRows(sql.result, rows, specs)
        for (let i = 0; i < rows.length; i++) {
          const cell = rows[i]?.[spec.key]
          if (!isTagged(cell)) continue
          const value = numberOf(matched.rows[i]?.[sql.column])
          if (value === null || !near(cell, value)) {
            const texts = sql.result.columns.filter(c => sql.result.rows.some(r => typeof r[c] === 'string'))
            problems.push(`${at(spec)} 第 ${i + 1} 行写的是 ${shown(cell)}，${sql.result.id} 的「${sql.column}」${value === null ? '在这一行没有值（或对不上行）' : `是 ${value}`}${alignHint(sql.result.id, matched, texts)}`)
            break
          }
        }
        against.add(sql.result.id)
        lineage.set(spec.key, sqlColumnLineage(sql.result, sql.column))
        continue
      }
      const parsed = parseResultId(spec.from)
      const run = parsed ? runOf(scope, parsed.runId) : null
      if (!parsed || !run || run.id !== parsed.runId) { problems.push(`${at(spec)} 的 from「${spec.from}」不是 sql_…:列名，也不是本次回复引用的 res_…@run-… / sc_…@run-… 结果 id`); continue }
      const doc = docOf(scope, run.entry.versionId)
      if (!doc || !libraryHas(doc, parsed.object)) { problems.push(`${at(spec)}：${spec.from} 的对象不在指标库里`); continue }
      if (!headerNames(spec.label, doc, parsed.object)) { problems.push(`${at(spec)} 的 from 是「${objectName(doc, parsed.object)}」的结果，表头却没写它：表头写出对象名（如「${objectName(doc, parsed.object)}得分」），别的数取自工具表格写 from "tb_…:列名"`); continue }
      if (rows.length && rows.every(row => blank(row[spec.key]))) {
        // left empty: filled station by station from the result's run, each cell with its trace
        if (!stationKey) { problems.push(`${at(spec)} 留空要按站点补数，表里要有一列站点`); continue }
        const tag: NumberTag = (scope.runs.get(run.id) as { p?: { label?: string } } | undefined)?.p?.label === 'measured' ? 'computed' : 'assumed'
        const cells: CellValue[] = stations.map(station => {
          const got = station ? runCell(run.run, doc, parsed.object, station) : null
          return got ? { v: got.value, text: got.score ? fmtScore(got.value) : shownNumber(got.value), tag, ...(got.trace ? { trace: got.trace, run: run.id } : {}) } : '—'
        })
        cells.forEach((cell, i) => { (rows[i] as Record<string, CellValue>)[spec.key] = cell })
        filled[spec.key] = cells
        lineage.set(spec.key, libraryLink(run.entry.versionId, parsed.object))
        continue
      }
      if (hasNumbers) { const bad = checkLibrary(spec, run, doc, parsed.object); if (bad) { problems.push(bad); continue } }
      lineage.set(spec.key, libraryLink(run.entry.versionId, parsed.object))
      continue
    }
    if (spec.ref) {
      const run = runOf(scope, undefined)
      const versionId = spec.ref.versionId ?? run?.entry.versionId
      const doc = versionId ? docOf(scope, versionId) : null
      const id = doc ? objectId(scope, doc, spec.ref.id) : null
      if (!versionId || !doc || !id) { problems.push(`${at(spec)} 的 ref「${spec.ref.id}」不是指标库里的对象${versionId ? '' : '（本次回复没有引用运行，查不到方案版本）'}`); continue }
      if (hasNumbers && !quotedOnly(spec) && id !== 'station' && !id.startsWith('param:')) {
        if (!run) { problems.push(`${at(spec)}：没有引用运行，无法核对这一列的数`); continue }
        const bad = checkLibrary(spec, run, doc, id)
        if (bad) { problems.push(bad); continue }
      }
      if (hasNumbers && quotedOnly(spec) && id !== 'station') { const bad = quotedCheck(spec, doc, id); if (bad) { problems.push(bad); continue } }
      lineage.set(spec.key, libraryLink(versionId, id))
      continue
    }
    if (hasNumbers) {
      // the object the cells' traces belong to
      const cells = rows.map(row => row[spec.key]).filter(isTagged)
      const traced = cells.every(cell => cell.trace && cell.run) ? cells : []
      const runIds = new Set(traced.map(cell => cell.run as string))
      const run = runIds.size === 1 ? runOf(scope, [...runIds][0]) : null
      const objects = run ? new Set(traced.map(cell => (run.run.result as any)?.traces?.[cell.trace as string]?.object)) : new Set()
      const object = objects.size === 1 ? [...objects][0] : undefined
      if (run) {
        // A value equal to its trace is that library object; a value derived from it (失分 from the item's score
        // trace) is the tool column that carries the same traces.
        const traces = (run.run.result as any)?.traces ?? {}
        const equal = traced.every(cell => typeof traces[cell.trace as string]?.value === 'number' && near(cell, traces[cell.trace as string].value))
        const doc = docOf(scope, run.entry.versionId)
        const clash = equal ? toolClash(spec, run.id) : null
        if (clash) { problems.push(clash); continue }
        if (equal && typeof object === 'string' && doc && libraryHas(doc, object)) {
          const bad = checkLibrary(spec, run, doc, object)
          if (bad) { problems.push(bad); continue }
          lineage.set(spec.key, libraryLink(run.entry.versionId, object))
          continue
        }
        // A transposed table (rows 总分 / 奖金 …, a column per run): every cell is its own library object.
        const ids = [...new Set(traced.map(cell => traces[cell.trace as string]?.object))]
        if (equal && doc && ids.length > 1 && ids.every(id => typeof id === 'string' && libraryHas(doc, id))) {
          const names = new Map<string, string>()
          for (const id of ids as string[]) { let name = objectName(doc, id); while ([...names.values()].includes(name)) name = `${name}′`; names.set(id, name) }
          const template = `${bare(spec.label)}：${[...names.values()].map(name => `{${name}}`).join('、')}`
          const refs = Object.fromEntries([...names].map(([id, name]) => [name, libraryLink(run.entry.versionId, id)]))
          lineage.set(spec.key, inline(derivedNode(spec.label, template, refs, {
            description: `每一行是行首那一项在运行 ${run.id} 里的结果，逐格按 trace 核对过；点开各项看它怎么算出来。`,
            facts: [{ label: '运行', value: run.id }],
          })))
          against.add(run.id)
          continue
        }
        const tool = equal ? null : matchTracedColumn(run.id, spec.label, traced, near)
        if (tool) {
          against.add(tool.table.id)
          lineage.set(spec.key, remapped(tool.lineage, tool.table, specs))
          continue
        }
        if (!equal && typeof object === 'string' && doc && libraryHas(doc, object)) {
          problems.push(`${checkLibrary(spec, run, doc, object) ?? at(spec)}。这一列的数和它带的 trace 对不上，也对不上同一次运行里任何工具表格的列：取自工具表格的列写 from "tb_…:列名"，自己算的列写 formula`)
          continue
        }
      }
    }
    const named = baseDoc ? objectId(scope, baseDoc, spec.label) : null
    if (named && baseRun) {
      if (hasNumbers && !quotedOnly(spec) && named !== 'station' && !named.startsWith('param:')) {
        const bad = checkLibrary(spec, baseRun, baseDoc as LibraryDoc, named)
        if (bad) { problems.push(bad); continue }
      }
      if (hasNumbers && quotedOnly(spec) && named !== 'station') { const bad = quotedCheck(spec, baseDoc as LibraryDoc, named); if (bad) { problems.push(bad); continue } }
      lineage.set(spec.key, libraryLink(baseRun.entry.versionId, named))
      continue
    }
    if (hasNumbers && isOrdinal(spec, rows)) {
      lineage.set(spec.key, inline(modelTextNode(spec.label)))
      continue
    }
    if (hasNumbers) {
      // the same column of a tool table this reply's runs produced, with the same values (a weight the model tagged
      // quoted included: the tool column says which rule or parameter it comes from)
      const found = toolTablesFor(scope.runs.keys()).flatMap(table => table.columns
        .filter(column => column.lineage && bare(column.label) === bare(spec.label))
        .map(column => ({ table, column })))
        .find(({ table, column }) => checkTool(spec, table, column) === null)
      if (found?.column.lineage) {
        against.add(found.table.id)
        lineage.set(spec.key, remapped(found.column.lineage, found.table, specs))
        continue
      }
    }
    if (hasNumbers) {
      // Numbers copied from this session's sql_query (same header, same value on every row) are that query column.
      const copied = quotedOnly(spec) ? null : copiedSql(spec)
      if (copied) {
        against.add(copied.result.id)
        lineage.set(spec.key, sqlColumnLineage(copied.result, copied.column))
        continue
      }
      problems.push(quotedOnly(spec)
        ? `${at(spec)} 是方案里的数（tag quoted），请用 ref 写出它出自哪个考核项、参数或目标值（库对象名称或 id）`
        : `${at(spec)} 有数字，但既对不上指标库对象，也没有写 formula 或 from。自己算的列写 formula（如 "{本月配送准时率} − {上月配送准时率}"，引用同表的列、库对象、{sql_…:列名}）；整列取自工具结果写 from（"tb_…:列名"（工具返回的 tableId）、"sql_…:列名" 或结果 id）`)
      continue
    }
    lineage.set(spec.key, copiedText(spec) ?? inline(modelTextNode(spec.label)))
  }

  // Pass 2: model formulas, checked row by row.
  /** Decimal places to show computed values with: integers plain, else as many as the columns they come from (2–4). */
  const shownPlaces = (from: readonly string[], values: readonly number[]): number => {
    if (values.every(v => Number.isInteger(v))) return 0
    const places = rows.flatMap(row => from.map(k => row[k]))
      .map(cell => (isTagged(cell) && cell.text ? /\.(\d+)/.exec(cell.text.replaceAll(',', ''))?.[1]?.length ?? 0 : 0))
    return Math.min(4, Math.max(2, ...places))
  }
  const parsedFormulas = new Map<string, ParsedFormula>()
  for (const spec of specs) {
    if (!spec.formula) continue
    const parsed = parseFormula(spec.formula)
    if (!parsed.ok) { problems.push(`${at(spec)} 的 formula「${spec.formula}」写不对：${parsed.error}`); continue }
    parsedFormulas.set(spec.key, parsed.formula)
  }
  const keyOfRef = (ref: string): string | null => specs.find(spec => spec.key === ref || spec.label === ref)?.key ?? null
  const order = formulaOrder(Object.fromEntries([...parsedFormulas].map(([key, formula]) => [key, formula.refs.map(keyOfRef).filter((k): k is string => k !== null)])))
  if (!order.ok) problems.push(`${where} 的公式互相引用成环：${order.path.map(key => specs.find(spec => spec.key === key)?.label ?? key).join(' → ')}`)
  for (const [key, formula] of order.ok ? parsedFormulas : new Map<string, ParsedFormula>()) {
    const spec = specs.find(s => s.key === key) as Spec
    const used = new Set<string>()
    const refs = new Map<string, { value: (row: number) => number | null; token: ColumnRef | null }>()
    let refProblem: string | null = null
    for (const name of formula.refs) {
      const sql = sqlColumnRef(name)
      if (sql && 'error' in sql) { refProblem = `${at(spec)} 的公式引用 {${name}}：${sql.error}`; break }
      if (sql) {
        const matched = sqlRows(sql.result, rows, specs)
        used.add(sql.result.id)
        refs.set(name, { value: row => numberOf(matched.rows[row]?.[sql.column]), token: sqlColumnLineage(sql.result, sql.column) })
        continue
      }
      const sibling = keyOfRef(name)
      if (sibling && sibling !== key) {
        refs.set(name, { value: row => cellNumber(rows[row]?.[sibling]), token: { column: sibling } })
        continue
      }
      const pinned = /^(.+?)@(run-[0-9a-f]{12})$/.exec(name)
      const run = runOf(scope, pinned?.[2])
      if (pinned && (!run || run.id !== pinned[2])) { refProblem = `${at(spec)} 的公式引用 {${name}}：运行 ${pinned[2]} 不在本次回复引用的运行里，请在单元格或表上带上它的 run`; break }
      const doc = run ? docOf(scope, run.entry.versionId) : null
      const id = doc ? objectId(scope, doc, pinned?.[1] ?? name) : null
      if (run && doc && id && id !== 'station' && !id.startsWith('param:')) {
        used.add(run.id)
        refs.set(name, { value: row => { const station = stations[row]; return station ? runValue(run.run, doc, id, station) : null }, token: libraryLink(run.entry.versionId, id) })
        continue
      }
      refProblem = `${at(spec)} 的公式引用 {${name}}：既不是同表的列（${specs.filter(s => s.key !== key).map(s => s.label).join('、') || '无'}），也不是引用运行里的库对象或 {sql_…:列名}。取不到值的项请先作为一列放进表里，或先调用 metric_compute 取到它`
      break
    }
    if (refProblem) { problems.push(refProblem); continue }
    const env: FormulaEnv = {
      rows: rows.length,
      value: (ref, row) => refs.get(ref)?.value(row) ?? (refs.has(ref) ? null : undefined),
    }
    if (rows.length && rows.every(row => blank(row[key]))) {
      // a declared formula with no values: computed here, so the column is right by construction
      const values: number[] = []
      for (let i = 0; i < rows.length; i++) {
        const got = evaluateRow(formula, i, env)
        if (got.value === null) { refProblem = `${at(spec)} 第 ${i + 1} 行按公式算不出值（${got.missing ?? '结果为空'}），请检查公式引用的列在这一行有没有数`; break }
        values.push(got.value)
      }
      if (refProblem) { problems.push(refProblem); continue }
      const places = shownPlaces(formula.refs.map(keyOfRef).filter((k): k is string => k !== null), values)
      const cells = values.map((v): TaggedNumber => ({ v, text: formatNumber(v, places), tag: 'computed' }))
      cells.forEach((cell, i) => { (rows[i] as Record<string, CellValue>)[key] = cell })
      filled[key] = cells
    }
    const expected = rows.map(row => { const cell = row[key]; return isTagged(cell) ? { v: cell.v, ...(cell.text !== undefined ? { text: cell.text } : {}) } : null })
    const checked = checkFormula(formula, expected, env)
    if (!checked.ok) { problems.push(`${at(spec)}：${checked.error}`); continue }
    for (const id of used) against.add(id)
    const tokens = formulaDisplay(formula.target ? formula : { ...formula, target: spec.label }, ref => refs.get(ref)?.token ?? null)
    lineage.set(key, inline(modelNode(spec.label, tokens, { rows: checked.rows, against: [...used] }, spec.unit ? { unit: spec.unit } : {})))
  }

  if (problems.length) return { problems }
  return {
    columns: specs.map(spec => ({
      key: spec.key, label: spec.label,
      ...(spec.align ? { align: spec.align } : {}),
      ...(spec.unit !== undefined ? { unit: spec.unit } : {}),
      ...(lineage.has(spec.key) ? { lineage: lineage.get(spec.key) as ColumnLineage } : {}),
    })),
    against: [...against],
    filled,
  }
}

/** tb_… tables a reply cites (in from or formulas): each rests on the run of the tool that saved it. */
export function citedToolTables(components: unknown): ToolTable[] {
  const found = new Map<string, ToolTable>()
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(visit); return }
    if (typeof node === 'string') {
      for (const match of node.matchAll(/tb_[0-9a-f]{12}/g)) {
        const table = toolTable(match[0])
        if (table) found.set(table.id, table)
      }
      return
    }
    if (isRecord(node)) Object.values(node).forEach(visit)
  }
  visit(components)
  return [...found.values()]
}

/** This session's sql_… results that have a column a reply's table names without citing it: the table may copy them. */
export function namedSqlResults(components: unknown, session: string): SqlResult[] {
  if (!session) return []
  const labels = new Set<string>()
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(visit); return }
    if (!isRecord(node)) return
    if (Array.isArray(node.columns)) {
      for (const column of node.columns) {
        const label = isRecord(column) ? [column.label, column.name, column.title, column.key].find(v => typeof v === 'string' && v) : column
        if (typeof label === 'string') labels.add(bare(label))
      }
    }
    Object.values(node).forEach(visit)
  }
  visit(components)
  return sqlResultsFor(session).filter(result => result.columns.some(column => labels.has(bare(column))))
}

/** sql_… ids a reply's tables cite (in from or formulas), for a reply that has no engine run. */
export function citedSqlResults(components: unknown): SqlResult[] {
  const found = new Map<string, SqlResult>()
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(visit); return }
    if (typeof node === 'string') {
      for (const match of node.matchAll(/sql_[0-9a-f]{12}/g)) {
        const result = sqlResult(match[0])
        if (result) found.set(result.id, result)
      }
      return
    }
    if (isRecord(node)) Object.values(node).forEach(visit)
  }
  visit(components)
  return [...found.values()]
}
