// Where a conclusion number comes from when it carries no trace: one cell of a query or tool table, named by `from`
// ("sql_…:列名" / "tb_…:列名") and `row`, or a `formula` over such columns. render checks the written value against
// that cell or formula at display precision. A number matched only by value would let a moved number through
// whenever some other cell happens to hold the moved value, so nothing here searches for a value.
import { displayTolerance, parseFormula, type FormulaAst } from './column-formula.ts'
import { sqlColumnRef } from './sql-results.ts'
import { numberOfText, shownNumber, toolColumnRef } from './tool-tables.ts'

interface Column { label: string; key: string }
interface Source { ref: string; key: string; columns: Column[]; rows: readonly Record<string, unknown>[] }
type Got<T> = { ok: true; value: T } | { ok: false; error: string }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A conclusion number names its source with from or formula. */
export function hasBinding(node: Record<string, unknown>): boolean {
  return typeof node.from === 'string' || typeof node.formula === 'string'
}

/**
 * Null when `v` (shown as `text`) is the value of the cell `from` and `row` name, or of `formula`; else the reason,
 * in Chinese, for the model.
 */
export function bindingProblem(node: Record<string, unknown>, v: number, text: string | undefined): string | null {
  const got = typeof node.formula === 'string' ? formulaValue(node.formula, node.row) : cellValueOf(node.from, node.row)
  if (!got.ok) return got.error
  if (sameShown(got.value.value, v, text)) return null
  return `写的是 ${text ?? v}，但${got.value.what}是 ${shownNumber(got.value.value)}`
}

function sameShown(value: number, v: number, text: string | undefined): boolean {
  const tolerance = displayTolerance(v, text) + 1e-9 * Math.max(1, Math.abs(v))
  // a percent written as 24 (text 24%) is the same number as 0.24, and 0.24 (text 24%) the same as a source's 24
  const percent = text !== undefined && /[%％]/.test(text)
  return Math.abs(value - v) <= tolerance || (percent && (Math.abs(value * 100 - v) <= tolerance || Math.abs(value / 100 - v) <= tolerance))
}

function sourceOf(ref: string): Got<Source> {
  const sql = sqlColumnRef(ref)
  if (sql && 'error' in sql) return { ok: false, error: sql.error }
  if (sql) return { ok: true, value: { ref: `${sql.result.id}:${sql.column}`, key: sql.column, columns: sql.result.columns.map(c => ({ label: c, key: c })), rows: sql.result.rows } }
  const tool = toolColumnRef(ref)
  if (tool && 'error' in tool) return { ok: false, error: tool.error }
  if (tool) return { ok: true, value: { ref: `${tool.table.id}:${tool.column.label}`, key: tool.column.key, columns: tool.table.columns.map(c => ({ label: c.label, key: c.key })), rows: tool.table.rows } }
  return { ok: false, error: `「${ref}」要写成 "sql_…:列名"（sql_query 返回的 resultId 加列名）或 "tb_…:列名"（工具返回的 tableId 加列名）` }
}

function numberOf(cell: unknown): number | null {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null
  if (typeof cell === 'string') return numberOfText(cell)
  return isRecord(cell) && typeof cell.v === 'number' && Number.isFinite(cell.v) ? cell.v : null
}

function textOf(cell: unknown): string {
  if (typeof cell === 'string') return cell.trim()
  if (typeof cell === 'number') return String(cell)
  if (isRecord(cell) && typeof cell.text === 'string') return cell.text.trim()
  return isRecord(cell) && typeof cell.v === 'number' ? String(cell.v) : ''
}

const sameCell = (cell: unknown, want: unknown): boolean => {
  if (typeof want === 'number') return numberOf(cell) === want
  return typeof want === 'string' && want.trim() !== '' && textOf(cell) === want.trim()
}

/** The row `row` names: text a cell of that row shows (a station name), or {列: 值} when one cell is not enough. */
function rowOf(source: Source, row: unknown): Got<number> {
  if (row === undefined || row === null || row === '') {
    if (source.rows.length === 1) return { ok: true, value: 0 }
    return { ok: false, error: `${source.ref} 有 ${source.rows.length} 行，加 row 写明是哪一行（那一行的站点名等文字；一列分不开时写成 {"列名": "值", …}）` }
  }
  let hits: number[]
  let shown: string
  if (isRecord(row)) {
    const keys: [string, unknown][] = []
    for (const [name, want] of Object.entries(row)) {
      const column = source.columns.find(c => c.label === name) ?? source.columns.find(c => c.key === name)
      if (!column) return { ok: false, error: `row 里的列「${name}」不在 ${source.ref.split(/[:：]/)[0]} 里，可用的列：${source.columns.map(c => c.label).join('、')}` }
      keys.push([column.key, want])
    }
    hits = source.rows.flatMap((r, i) => (keys.every(([key, want]) => sameCell(r[key], want)) ? [i] : []))
    shown = ` ${JSON.stringify(row)} `
  } else if (typeof row === 'string' || typeof row === 'number') {
    hits = source.rows.flatMap((r, i) => (Object.values(r).some(cell => sameCell(cell, row)) ? [i] : []))
    shown = `「${row}」`
  } else return { ok: false, error: 'row 要写成那一行的文字（如站点名），或 {"列名": "值"}' }
  if (hits.length === 1) return { ok: true, value: hits[0] as number }
  if (!hits.length) {
    const sample = [...new Set(source.rows.slice(0, 8).map(r => source.columns.map(c => textOf(r[c.key])).find(t => t && numberOf(t) === null) ?? '').filter(Boolean))]
    return { ok: false, error: `${source.ref} 里没有${shown}这一行${sample.length ? `（前几行是 ${sample.join('、')}）` : ''}` }
  }
  return { ok: false, error: `${shown}在 ${source.ref} 里对上了 ${hits.length} 行，写成 {"列名": "值", …} 再加一列区分，或改用 formula` }
}

function cellValueOf(from: unknown, row: unknown): Got<{ value: number; what: string }> {
  if (typeof from !== 'string') return { ok: false, error: 'from 要写成 "sql_…:列名" 或 "tb_…:列名"' }
  const source = sourceOf(from)
  if (!source.ok) return source
  const index = rowOf(source.value, row)
  if (!index.ok) return index
  const cell = source.value.rows[index.value]?.[source.value.key]
  const value = numberOf(cell)
  const what = ` ${source.value.ref}${row === undefined ? ' ' : ` 的${isRecord(row) ? ` ${JSON.stringify(row)} ` : `「${row}」`}那一行`}`
  if (value === null) return { ok: false, error: `${what.trim()}不是数（是「${textOf(cell) || '空'}」）` }
  return { ok: true, value: { value, what } }
}

const COMPARE = /count\(\s*\{([^{}]+)\}\s*(<=|>=|!=|≠|≤|≥|<|>|=)\s*(-?\d+(?:\.\d+)?|"[^"]*"|“[^”]*”)\s*\)/gu

/** count({sql_…:总分} < 80) and count({sql_…:区域} = "花都区") become the number of rows that pass. */
function countsWhere(formula: string): Got<string> {
  let error = ''
  const out = formula.replace(COMPARE, (whole, ref: string, op: string, raw: string) => {
    const source = sourceOf(ref)
    if (!source.ok) { error ||= source.error; return whole }
    const quoted = /^["“]/.test(raw)
    const want = quoted ? raw.slice(1, -1) : Number(raw)
    if (quoted && !['=', '!=', '≠'].includes(op)) { error ||= `${whole}：文字只能比 = 或 ≠`; return whole }
    const passes = (cell: unknown): boolean => {
      if (typeof want === 'string') return (textOf(cell) === want.trim()) === (op === '=')
      const n = numberOf(cell)
      if (n === null) return false
      return op === '<' ? n < want : op === '>' ? n > want : op === '<=' || op === '≤' ? n <= want : op === '>=' || op === '≥' ? n >= want : op === '=' ? n === want : n !== want
    }
    return String(source.value.rows.filter(r => passes(r[source.value.key])).length)
  })
  return error ? { ok: false, error } : { ok: true, value: out }
}

function formulaValue(formula: string, row: unknown): Got<{ value: number; what: string }> {
  const counted = countsWhere(formula)
  if (!counted.ok) return counted
  const parsed = parseFormula(counted.value)
  if (!parsed.ok) return { ok: false, error: `formula「${formula}」：${parsed.error}` }
  const sources = new Map<string, Source>()
  for (const ref of parsed.formula.refs) {
    const source = sourceOf(ref)
    if (!source.ok) return { ok: false, error: `formula「${formula}」：${source.error}` }
    sources.set(ref, source.value)
  }
  const evaluate = (node: FormulaAst): Got<number> => {
    if ('const' in node) return { ok: true, value: node.const }
    if ('agg' in node) {
      const source = sources.get(node.ref) as Source
      const cells = source.rows.map(r => r[source.key])
      // count is of the rows that show anything, so a column of station names counts its stations
      if (node.agg === 'count') return { ok: true, value: cells.filter(cell => textOf(cell) !== '').length }
      const values = cells.map(numberOf).filter((n): n is number => n !== null)
      if (!values.length) return { ok: false, error: `formula「${formula}」：${source.ref} 没有数，无法${node.agg === 'sum' ? '求和' : node.agg === 'avg' ? '求平均' : '求中位数'}` }
      const sorted = [...values].sort((a, b) => a - b)
      const mid = sorted.length >> 1
      const value = node.agg === 'sum' ? values.reduce((a, b) => a + b, 0)
        : node.agg === 'avg' ? values.reduce((a, b) => a + b, 0) / values.length
          : sorted.length % 2 ? sorted[mid] as number : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2
      return { ok: true, value }
    }
    if ('ref' in node) {
      const source = sources.get(node.ref) as Source
      const index = rowOf(source, row)
      if (!index.ok) return { ok: false, error: `formula「${formula}」：${index.error}；整列请用 sum/avg/median/count` }
      const value = numberOf(source.rows[index.value]?.[source.key])
      return value === null ? { ok: false, error: `formula「${formula}」：${source.ref} 那一行不是数` } : { ok: true, value }
    }
    const values: number[] = []
    for (const arg of node.args) {
      const got = evaluate(arg)
      if (!got.ok) return got
      values.push(got.value)
    }
    const [a = Number.NaN, ...rest] = values
    const value = node.op === 'neg' ? -a : node.op === 'abs' ? Math.abs(a) : node.op === 'min' ? Math.min(...values) : node.op === 'max' ? Math.max(...values)
      : node.op === 'add' ? values.reduce((x, y) => x + y, 0) : node.op === 'mul' ? values.reduce((x, y) => x * y, 1)
        : node.op === 'sub' ? rest.reduce((x, y) => x - y, a) : rest.reduce((x, y) => x / y, a)
    return Number.isFinite(value) ? { ok: true, value } : { ok: false, error: `formula「${formula}」算出来不是有限数` }
  }
  const got = evaluate(parsed.formula.ast)
  return got.ok ? { ok: true, value: { value: got.value, what: `按 formula ${formula} 算得的值` } } : got
}
