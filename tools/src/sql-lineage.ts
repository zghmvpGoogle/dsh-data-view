// Lineage of a sql_query result column: its select-list expression, with every field it reads opening the table and
// column (数据库字段), the where filter and the group by grain. Queries the parser cannot break down (CTE, subquery,
// set operations, select *) show the column's expression fragment and the whole query.
import type { ColumnFieldSource, ColumnLineage, ColumnToken } from '@dsa/fixtures'
import { fieldNode, inline, queryNode } from './column-lineage.ts'
import { parseSelectColumns, type SqlField } from './sql-columns.ts'
import type { SqlResult } from './sql-results.ts'

/** One identifier, optionally qualified, outside string literals: [whole, qualifier?, name]. */
const IDENT = String.raw`"(?:[^"]|"")*"|\x60[^\x60]*\x60|\[[^\]]*\]|[\p{L}_][\p{L}\p{N}_$]*`
const QUALIFIED = new RegExp(String.raw`'(?:[^']|'')*'|(?:(${IDENT})\s*\.\s*)?(${IDENT})`, 'gu')

function unquote(name: string): string {
  if (name.startsWith('"')) return name.slice(1, -1).replaceAll('""', '"')
  if (name.startsWith('`') || name.startsWith('[')) return name.slice(1, -1)
  return name
}

/**
 * The expression as formula tokens: each field it reads becomes a reference to its 数据库字段 node; quotes are dropped.
 * @param fields - the fields the parser found, with their tables.
 */
function expressionTokens(expression: string, fields: readonly SqlField[], fieldRef: (field: SqlField) => ColumnLineage): ColumnToken[] {
  const tokens: ColumnToken[] = []
  const push = (text: string) => {
    const last = tokens.at(-1)
    if (last && last.ref === undefined) tokens[tokens.length - 1] = { text: last.text + text }
    else tokens.push({ text })
  }
  let at = 0
  for (const match of expression.matchAll(QUALIFIED)) {
    const start = match.index ?? 0
    const name = match[2]
    if (name === undefined) continue // a string literal
    const column = unquote(name)
    const field = fields.find(f => f.column === column)
    if (!field) continue
    if (start > at) push(expression.slice(at, start))
    tokens.push({ text: column, ref: fieldRef(field) })
    at = start + match[0].length
  }
  if (at < expression.length) push(expression.slice(at))
  return tokens
}

/**
 * @param result - the stored sql_query result.
 * @param column - one of its column names.
 */
export function sqlColumnLineage(result: SqlResult, column: string): ColumnLineage {
  const parsed = parseSelectColumns(result.sql)
  const base = { dataSource: result.dataSource, synthetic: result.synthetic, sample: false, sql: result.sql }
  const facts = [{ label: '结果', value: `${result.id}（自由查询，临时口径，未经指标库）` }]
  if (parsed.complex) {
    const fragment = parsed.columns.find(c => c.name === column)?.expression
    return inline(queryNode(column, null, { ...base, ...(parsed.tables.length ? { table: parsed.tables.join('、') } : {}), columns: [] }, {
      facts: [...facts, { label: '解析', value: parsed.reason }, ...(fragment ? [{ label: '这一列的写法', value: fragment }] : [])],
    }))
  }
  const found = parsed.columns.find(c => c.name === column)
  if (!found) {
    return inline(queryNode(column, null, { ...base, table: parsed.tables.join('、'), columns: [] }, { facts: [...facts, { label: '解析', value: '在 select 列表里找不到这一列' }] }))
  }
  const filter = parsed.where ? { filter: parsed.where } : {}
  const groupBy = parsed.groupBy.length ? { groupBy: [...parsed.groupBy] } : {}
  const fieldRef = (field: SqlField): ColumnLineage => {
    const table = field.table ?? (parsed.tables.length === 1 ? parsed.tables[0] : undefined)
    const source: ColumnFieldSource = { ...base, ...(table ? { table } : { table: parsed.tables.join('、') }), columns: [field.column], ...filter, ...groupBy }
    return inline(fieldNode(field.column, source, table ? {} : { facts: [{ label: '所属表', value: `查询读了 ${parsed.tables.join('、')}，这一列没写表名` }] }))
  }
  const formula: ColumnToken[] = found.fields.length
    ? [{ text: `${column} = ` }, ...expressionTokens(found.expression, found.fields, fieldRef)]
    : [{ text: `${column} = ${found.expression}` }]
  const tables = [...new Set(found.fields.map(field => field.table).filter((t): t is string => t !== null))]
  const source: ColumnFieldSource = {
    ...base,
    table: (tables.length ? tables : parsed.tables).join('、'),
    columns: found.fields.map(field => field.column),
    expression: found.expression,
    ...filter, ...groupBy,
  }
  return inline(queryNode(column, formula, source, {
    facts: [...facts, ...(parsed.having ? [{ label: '分组后筛选', value: parsed.having }] : [])],
  }))
}
