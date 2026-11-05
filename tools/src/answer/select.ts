// Row selection over a cited result: `where` conditions, `sort` keys, a row named by its text (站点名、考核项、区域).
// Conditions are `列 op 值` joined by 且 / and; op is one of < <= > >= = != (≤ ≥ ≠ too), 包含 for text, and
// `列 in (甲, 乙)` for a list of values; a value that is another column's name compares the two columns.
// A percent column compared with a bare number above 1.5 is refused: the cells hold fractions (93.00% is 0.93).
import { columnOf, isEmptyCell, nameColumn, numberOf, textOf, type Got, type SourceCell, type SourceColumn, type SourceTable } from './sources.ts'
import { nearest } from './near.ts'

type Row = Record<string, SourceCell>
type Op = '<' | '<=' | '>' | '>=' | '=' | '!=' | 'contains'

const OPS: Record<string, Op> = { '<': '<', '<=': '<=', '≤': '<=', '>': '>', '>=': '>=', '≥': '>=', '=': '=', '==': '=', '!=': '!=', '≠': '!=', '<>': '!=', 包含: 'contains' }
const CONDITION = /^(.+?)\s*(<=|>=|==|!=|<>|≤|≥|≠|<|>|=|包含)\s*(.+)$/u
const AND = /\s+(?:且|并且|and)\s+|\s*(?:&&|，且|,\s*且)\s*|(?<=\S)\s*(?:且|并且)\s*(?=\S)/iu
const IN = /^(.+?)\s+(?:in|IN|属于)\s*[(（[](.*)[)）\]]$/u
// 列 为空 / 不为空 (is null / is not null): the group 2 is set for not empty
const EMPTY = /^(.+?)\s*(?:为空|是空|is\s+null|(不为空|非空|不是空|is\s+not\s+null))$/iu
const QUOTED = /^(?:"(.*)"|“(.*)”|'(.*)'|‘(.*)’|「(.*)」)$/su

/** Whether a column shows percents: its numbers are fractions, written 93.00%. */
function percentColumn(source: SourceTable, column: SourceColumn): boolean {
  const texts = source.rows.map(r => r[column.key]).filter(c => numberOf(c) !== null).map(c => textOf(c))
  return texts.length > 0 && texts.every(t => /[%％]\s*$/u.test(t))
}

/** A column whose filled cells are all text (站点, 评级): no number comparison can keep a row. */
function textColumn(source: SourceTable, column: SourceColumn): boolean {
  const filled = source.rows.map(r => r[column.key]).filter(c => !isEmptyCell(c))
  return filled.length > 0 && filled.every(c => numberOf(c) === null)
}

function parseValue(raw: string): { text: string } | { number: number; percent: boolean } {
  const s = raw.trim()
  const q = QUOTED.exec(s)
  if (q) return { text: q.slice(1).find(x => x !== undefined) ?? '' }
  const m = /^([+\-−]?\d[\d,]*(?:\.\d+)?)\s*([%％])?\s*(?:分|元|单|个|站|天|次)?$/u.exec(s)
  if (m) {
    const n = Number(m[1]!.replaceAll(',', '').replace('−', '-'))
    return m[2] ? { number: n / 100, percent: true } : { number: n, percent: false }
  }
  return { text: s }
}

/** A predicate for `where`; an empty text keeps every row. */
const NEGATED = /^(?:不|未|非|无)/u

/**
 * The values a yes / no column can hold (评级是否一致: 一致 / 不一致), when it is one: its label asks 是否, or its texts
 * are a word and its negation. A where on any other word (评级是否一致 = 是) would count 0 rows without a word, so it is
 * refused. Null for any other column, where a value no row has yet is a real answer (评级 = 极差 with none).
 */
function yesNoDomain(source: SourceTable, column: SourceColumn): string[] | null {
  const texts = [...new Set(source.rows.map(r => textOf(r[column.key]).trim()).filter(t => t && t !== '—' && numberOf(t) === null))]
  const positive = new Set(texts.map(t => (NEGATED.test(t) && t.length > 1 ? t.slice(1) : t === '否' ? '是' : t)))
  if (positive.size !== 1) return null
  const [word] = [...positive] as [string]
  const negations = word === '是' ? ['否'] : ['不', '未', '非', '无'].map(n => n + word).filter(n => texts.includes(n))
  if (!column.label.includes('是否') && texts.length < 2) return null
  return [word, ...(negations.length ? negations : [`不${word}`])]
}

export function parseWhere(source: SourceTable, where: unknown): Got<(row: Row) => boolean> {
  if (where === undefined || where === null || (typeof where === 'string' && !where.trim())) return { ok: true, value: () => true }
  if (typeof where !== 'string') return { ok: false, error: 'where 要写成文字条件，如 "总分 < 80"、"区域 = \\"花都\\""、"总分 < 80 且 评级 = \\"极差\\""' }
  if (/\s(?:或|or)\s|\|\|/iu.test(where)) return { ok: false, error: `where「${where}」里有“或”：只支持用“且”连接的条件；要两组行时分成两个槽位或两张表` }
  const tests: ((row: Row) => boolean)[] = []
  for (const part of where.split(AND).map(p => p.trim()).filter(Boolean)) {
    const list = IN.exec(part)
    if (list) {
      const got = columnOf(source, list[1])
      if (!got.ok) return got
      const column = got.value
      const values = list[2]!.split(/[,，、]/u).map(v => parseValue(v)).filter(v => !('text' in v) || v.text)
      if (!values.length) return { ok: false, error: `条件「${part}」：括号里没有值` }
      tests.push(row => values.some(v => 'text' in v ? textOf(row[column.key]).trim() === v.text : numberOf(row[column.key]) === v.number))
      continue
    }
    const empty = EMPTY.exec(part)
    if (empty) {
      const got = columnOf(source, empty[1])
      if (!got.ok) return got
      const key = got.value.key, wantEmpty = !empty[2]
      tests.push(row => isEmptyCell(row[key]) === wantEmpty)
      continue
    }
    const m = CONDITION.exec(part)
    if (!m) return { ok: false, error: `条件「${part}」看不懂：写成 列名 运算符 值，运算符是 < <= > >= = != 或 包含，如 "总分 < 80"；一组值写 列名 in (甲, 乙)` }
    const got = columnOf(source, m[1])
    if (!got.ok) return got
    const column = got.value
    const op = OPS[m[2]!]!
    // the other side names a column of the same result (官方总分 < 安全线, 引擎评级 != 官方评级): compare row by row
    const rawValue = m[3]!.trim()
    const right = QUOTED.test(rawValue) ? undefined : source.columns.find(c => c.label === rawValue && c.key !== column.key)
    if (right) {
      tests.push(row => {
        const a = numberOf(row[column.key]), b = numberOf(row[right.key])
        if (a !== null && b !== null) return op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : op === '>=' ? a >= b : op === '=' ? a === b : op === '!=' ? a !== b : false
        if (a !== null || b !== null || !['=', '!='].includes(op)) return false
        const x = textOf(row[column.key]).trim(), y = textOf(row[right.key]).trim()
        return op === '=' ? x === y : x !== y
      })
      continue
    }
    const value = parseValue(m[3]!)
    if ('number' in value) {
      if (op === 'contains') return { ok: false, error: `条件「${part}」：包含 只用于文字` }
      // a number against a text column (站点 > 0) keeps no row and silently counts 0
      if (textColumn(source, column)) {
        return { ok: false, error: `条件「${part}」：列「${column.label}」是文字，不能和数字比较；数全部行时不写 where，比较文字写 ${column.label} = "…"` }
      }
      if (!value.percent && Math.abs(value.number) > 1.5 && percentColumn(source, column)) {
        return { ok: false, error: `条件「${part}」：列「${column.label}」是百分比（单元格存的是小数，93.00% 是 0.93），请把值写成百分数，如 ${value.number}%` }
      }
      const n = value.number
      tests.push(row => {
        const v = numberOf(row[column.key])
        if (v === null) return false
        const eps = 1e-9 * Math.max(1, Math.abs(n))
        switch (op) {
          case '<': return v < n - eps
          case '<=': return v <= n + eps
          case '>': return v > n + eps
          case '>=': return v >= n - eps
          case '=': return Math.abs(v - n) <= eps
          default: return Math.abs(v - n) > eps
        }
      })
    } else {
      if (!['=', '!=', 'contains'].includes(op)) return { ok: false, error: `条件「${part}」：文字只能用 =、!= 或 包含 比较；值是数字时不要加引号` }
      const want = value.text
      if (op !== 'contains') {
        const domain = yesNoDomain(source, column)
        if (domain && !domain.includes(want)) return { ok: false, error: `条件「${part}」：列「${column.label}」的值是 ${domain.join('、')}，没有「${want}」` }
      }
      tests.push(row => {
        const t = textOf(row[column.key]).trim()
        return op === 'contains' ? t.includes(want) : op === '=' ? t === want : t !== want
      })
    }
  }
  return { ok: true, value: row => tests.every(test => test(row)) }
}

const DESC = /^(?:desc|降序|从高到低|由高到低|从大到小|由大到小)$/iu
const ASC = /^(?:asc|升序|从低到高|由低到高|从小到大|由小到大)$/iu

/** A comparator for `sort`: `列 asc|desc`, keys separated by commas. Rows without a value go last. */
export function parseSort(source: SourceTable, sort: unknown): Got<((a: Row, b: Row) => number) | null> {
  if (sort === undefined || sort === null || (typeof sort === 'string' && !sort.trim())) return { ok: true, value: null }
  if (typeof sort !== 'string') return { ok: false, error: 'sort 要写成文字，如 "总分 asc" 或 "失分 desc"' }
  const keys: { column: SourceColumn; dir: 1 | -1 }[] = []
  for (const part of sort.split(/[,，、]/u).map(p => p.trim()).filter(Boolean)) {
    const m = /^(.+?)(?:\s+(\S+))?$/u.exec(part)!
    let name = m[1]!, dir: 1 | -1 = 1
    if (m[2] && DESC.test(m[2])) dir = -1
    else if (m[2] && !ASC.test(m[2])) name = part
    const got = columnOf(source, name)
    if (!got.ok) return got
    keys.push({ column: got.value, dir })
  }
  return {
    ok: true,
    value: (a, b) => {
      for (const { column, dir } of keys) {
        const x = a[column.key], y = b[column.key]
        const nx = numberOf(x), ny = numberOf(y)
        if (nx !== null || ny !== null) {
          if (nx === null) return 1
          if (ny === null) return -1
          if (nx !== ny) return (nx - ny) * dir
          continue
        }
        const c = textOf(x).localeCompare(textOf(y), 'zh')
        if (c) return c * dir
      }
      return 0
    },
  }
}

export interface RowSpec { where?: unknown; sort?: unknown; limit?: unknown; names?: unknown }

/** Rows of `source` by names (in that order), or filtered, sorted and cut. */
/**
 * The 全市 row a grouped result ends with (metric_query, grade_distribution by 排名区域 / 站点难度): the total of the
 * other rows, not one more group. Sorting and ranking leave it out unless a where picks it.
 */
export function isTotalRow(source: SourceTable, row: Row): boolean {
  const first = source.columns[0]
  return !!first && source.rows.length > 1 && textOf(row[first.key]).trim() === '全市'
}

/** Rows after where, sorted, with the total row kept out of the ranking: last when no where names it, else where it sorts. */
export function sortedRows(source: SourceTable, rows: Row[], compare: ((a: Row, b: Row) => number) | null, pickedByWhere: boolean): Row[] {
  if (!compare) return rows
  if (pickedByWhere) return [...rows].sort(compare)
  return [...rows.filter(r => !isTotalRow(source, r)).sort(compare), ...rows.filter(r => isTotalRow(source, r))]
}

export function selectRows(source: SourceTable, spec: RowSpec): Got<Row[]> {
  if (spec.names !== undefined) {
    const names = Array.isArray(spec.names) ? spec.names : [spec.names]
    const out: Row[] = []
    for (const name of names) {
      const got = findRow(source, name)
      if (!got.ok) return got
      out.push(got.value)
    }
    return { ok: true, value: out }
  }
  const where = parseWhere(source, spec.where)
  if (!where.ok) return where
  const sort = parseSort(source, spec.sort)
  if (!sort.ok) return sort
  let rows = sortedRows(source, source.rows.filter(where.value), sort.value, spec.where !== undefined)
  if (spec.limit !== undefined) {
    const n = Number(spec.limit)
    if (!Number.isInteger(n) || n < 1) return { ok: false, error: `limit 要写正整数，写的是 ${JSON.stringify(spec.limit)}` }
    rows = rows.slice(0, n)
  }
  return { ok: true, value: rows }
}

/**
 * One row by the text that names it (the 站点、考核项、区域 column), or by `{列名: 值}` when one column is not enough.
 * An unknown name lists the closest ones; a name that two rows share asks for another column.
 */
export function findRow(source: SourceTable, row: unknown): Got<Row> {
  if (typeof row === 'string' || typeof row === 'number') {
    const want = String(row).trim()
    const named = nameColumn(source)
    const textCols = source.columns.filter(c => source.rows.some(r => typeof r[c.key] === 'string'))
    const hit = (cols: SourceColumn[]) => source.rows.filter(r => cols.some(c => textOf(r[c.key]).trim() === want))
    const hits = named ? hit([named]) : []
    const all = hits.length ? hits : hit(textCols)
    if (all.length === 1) return { ok: true, value: all[0]! }
    // a condition written as the row (城市 = 广州 且 难度 = A): the one row it picks
    if (!all.length && (CONDITION.test(want) || IN.test(want))) {
      const test = parseWhere(source, want)
      if (!test.ok) return test
      const picked = source.rows.filter(test.value)
      if (picked.length === 1) return { ok: true, value: picked[0]! }
      return { ok: false, error: `${source.id} 按「${want}」有 ${picked.length} 行：row 要恰好选出一行` }
    }
    if (all.length > 1) return { ok: false, error: `${source.id} 里有 ${all.length} 行都是「${want}」，用 {列名: 值} 再加一列区分` }
    const names = named ? source.rows.map(r => textOf(r[named.key])).filter(t => t && !isEmptyCell(t)) : []
    const near = nearest(want, names)
    return { ok: false, error: `${source.id} 没有「${want}」这一行${near.length ? `，是不是「${near.join('」或「')}」？` : ''}${names.length ? `（${named!.label}：${names.slice(0, 12).join('、')}${names.length > 12 ? ' 等' : ''}）` : ''}` }
  }
  if (typeof row === 'object' && row !== null && !Array.isArray(row)) {
    const pairs: [SourceColumn, string][] = []
    for (const [name, value] of Object.entries(row)) {
      const got = columnOf(source, name)
      if (!got.ok) return got
      pairs.push([got.value, String(value).trim()])
    }
    const all = source.rows.filter(r => pairs.every(([c, v]) => textOf(r[c.key]).trim() === v || (numberOf(r[c.key]) !== null && numberOf(r[c.key]) === Number(v))))
    if (all.length === 1) return { ok: true, value: all[0]! }
    return { ok: false, error: all.length ? `${source.id} 里有 ${all.length} 行符合 ${JSON.stringify(row)}，再加一列区分` : `${source.id} 没有符合 ${JSON.stringify(row)} 的行` }
  }
  return { ok: false, error: 'row 写那一行的名字（站点名、考核项、区域），或 {列名: 值}' }
}
