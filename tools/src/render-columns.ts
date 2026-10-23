// Header lineage of a render table, and the gate on its numeric columns (docs/next-optimization-plan.md §14).
// A column's lineage is, in order: an explicit ref / lineage, a declared formula, a `from` (a whole column taken from a
// sql_query or metric_compute / score_compute result), the object its cells' traces belong to, the library object its
// header names. A column with numbers that is none of these is refused; a text column is 模型撰写. Every number is
// checked: library columns against the cited run, `from` columns against the result, formulas row by row.
import type { CellValue, ColumnLineage, ColumnRef, TableColumn, TaggedNumber } from '@dsa/fixtures'
import type { LibraryDoc, LibraryIndexEntry, RunRecord } from '@dsa/library-host/client'
import { checkFormula, displayTolerance, formulaDisplay, formulaOrder, parseFormula, type FormulaEnv, type ParsedFormula } from './column-formula.ts'
import { inline, libraryLink, modelNode, modelTextNode } from './column-lineage.ts'
import { parseResultId, stationOf, type RunServices } from './run-util.ts'
import { sqlColumnRef, sqlResult, type SqlResult } from './sql-results.ts'
import { sqlColumnLineage } from './sql-lineage.ts'
import { cellValue, matchTracedColumn, toolColumnRef, type ToolTable } from './tool-tables.ts'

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
  const key = typeof col.key === 'string' && col.key ? col.key : `c${i}`
  const label = typeof col.label === 'string' && col.label ? col.label : typeof col.key === 'string' && col.key ? col.key : `列${i + 1}`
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

function cellNumber(cell: CellValue | undefined): number | null {
  return isTagged(cell) ? cell.v : null
}

function shown(cell: TaggedNumber): string {
  return cell.text ?? String(cell.v)
}

function near(cell: TaggedNumber, value: number): boolean {
  return Math.abs(value - cell.v) <= displayTolerance(cell.v, cell.text) + 1e-9 * Math.max(1, Math.abs(cell.v))
}

/** Rows of a sql result matched to the table: by the text columns both have, else by position. */
function sqlRows(result: SqlResult, rows: readonly Record<string, CellValue>[], specs: readonly Spec[]): (Record<string, unknown> | null)[] {
  const shared = specs.filter(spec => result.columns.includes(spec.label) && rows.every(row => typeof row[spec.key] === 'string'))
  if (!shared.length) return rows.map((_, i) => result.rows[i] ?? null)
  return rows.map(row => result.rows.find(r => shared.every(spec => String(r[spec.label] ?? '') === String(row[spec.key]))) ?? null)
}

/** Rows of a tool table matched to the table: by the text columns both have (same label), else by position. */
function toolRows(table: ToolTable, rows: readonly Record<string, CellValue>[], specs: readonly Spec[]): (Record<string, CellValue | number> | null)[] {
  const shared = specs.flatMap(spec => {
    const other = table.columns.find(c => c.label === spec.label)
    return other && rows.every(row => textOf(row[spec.key]) !== null) ? [{ mine: spec.key, theirs: other.key }] : []
  })
  if (!shared.length) return rows.map((_, i) => table.rows[i] ?? null)
  return rows.map(row => table.rows.find(r => shared.every(pair => textOf(r[pair.theirs]) === textOf(row[pair.mine]))) ?? null)
}

function numberOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return null
}

interface Built { columns: TableColumn[]; against: string[] }

/**
 * Lineage of every column, and the checks on its numbers.
 * @returns the columns, or the problems (Chinese, for the model) by column.
 */
export function resolveColumns(raw: unknown, rows: readonly Record<string, CellValue>[], where: string, scope: ColumnScope): Built | { problems: string[] } {
  const specs: Spec[] = Array.isArray(raw) && raw.length
    ? raw.map((col, i) => specOf(col, i))
    : Object.keys(rows[0] ?? {}).map(key => ({ key, label: key }))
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

  const numeric = (spec: Spec) => rows.some(row => isTagged(row[spec.key]))
  const quotedOnly = (spec: Spec) => rows.every(row => !isTagged(row[spec.key]) || row[spec.key] && (row[spec.key] as TaggedNumber).tag === 'quoted')

  // Pass 1: everything but formulas.
  for (const spec of specs) {
    if (spec.formula) continue
    const hasNumbers = numeric(spec)
    if (spec.from) {
      const tool = toolColumnRef(spec.from)
      if (tool && 'error' in tool) { problems.push(`${at(spec)}：${tool.error}`); continue }
      if (tool) {
        if (!tool.column.lineage) { problems.push(`${at(spec)}：工具结果的「${tool.column.label}」列没有溯源，不能整列引用`); continue }
        const matched = toolRows(tool.table, rows, specs)
        let bad = ''
        for (let i = 0; i < rows.length && !bad; i++) {
          const cell = rows[i]?.[spec.key]
          if (!isTagged(cell)) continue
          const value = cellValue(matched[i]?.[tool.column.key] ?? undefined)
          if (value === null || !near(cell, value)) bad = `${at(spec)} 第 ${i + 1} 行写的是 ${shown(cell)}，${tool.table.id} 的「${tool.column.label}」${value === null ? '在这一行没有值（或对不上行）' : `是 ${value}`}`
        }
        if (bad) { problems.push(bad); continue }
        against.add(tool.table.id)
        lineage.set(spec.key, tool.column.lineage)
        continue
      }
      const sql = sqlColumnRef(spec.from)
      if (sql && 'error' in sql) { problems.push(`${at(spec)}：${sql.error}`); continue }
      if (sql) {
        const matched = sqlRows(sql.result, rows, specs)
        for (let i = 0; i < rows.length; i++) {
          const cell = rows[i]?.[spec.key]
          if (!isTagged(cell)) continue
          const value = numberOf(matched[i]?.[sql.column])
          if (value === null || !near(cell, value)) { problems.push(`${at(spec)} 第 ${i + 1} 行写的是 ${shown(cell)}，${sql.result.id} 的「${sql.column}」${value === null ? '在这一行没有值（或对不上行）' : `是 ${value}`}`); break }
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
        if (equal && typeof object === 'string' && doc && libraryHas(doc, object)) {
          const bad = checkLibrary(spec, run, doc, object)
          if (bad) { problems.push(bad); continue }
          lineage.set(spec.key, libraryLink(run.entry.versionId, object))
          continue
        }
        const tool = equal ? null : matchTracedColumn(run.id, spec.label, traced, near)
        if (tool) {
          against.add(tool.table.id)
          lineage.set(spec.key, tool.lineage)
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
      lineage.set(spec.key, libraryLink(baseRun.entry.versionId, named))
      continue
    }
    if (hasNumbers) {
      problems.push(quotedOnly(spec)
        ? `${at(spec)} 是方案里的数（tag quoted），请用 ref 写出它出自哪个考核项、参数或目标值（库对象名称或 id）`
        : `${at(spec)} 有数字，但既对不上指标库对象，也没有写 formula 或 from。自己算的列写 formula（如 "{本月配送准时率} − {上月配送准时率}"，引用同表的列、库对象、{sql_…:列名}）；整列取自工具结果写 from（"tb_…:列名"（工具返回的 tableId）、"sql_…:列名" 或结果 id）`)
      continue
    }
    lineage.set(spec.key, inline(modelTextNode(spec.label)))
  }

  // Pass 2: model formulas, checked row by row.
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
        refs.set(name, { value: row => numberOf(matched[row]?.[sql.column]), token: sqlColumnLineage(sql.result, sql.column) })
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
  }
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
