/**
 * Pure helpers of the column lineage popover: the one-line conclusion of a data source, the rows
 * under it, and the plain text of a formula. Kept apart from the component so tests can run them.
 */
import type { ColumnLineage, ColumnNode, ColumnRef } from '@dsa/fixtures'
import type { LineageNode } from '../remote.ts'

/** What the data-source helpers read: a library mapping (LineageSource) or a card's own field leaf (ColumnFieldSource). */
export interface SourceLike {
  readonly dataSource: string
  readonly sample: boolean
  readonly table?: string
  readonly columns: readonly string[]
  readonly expression?: string
  readonly keyColumn?: string
  readonly dateColumn?: string
  readonly monthColumn?: string
  readonly filter?: string
  readonly groupBy?: readonly string[]
  readonly window?: string
  readonly period?: string
}

const AGGREGATE: Record<string, string> = { sum: '求和', count: '计数', avg: '求平均', max: '取最大值', min: '取最小值' }

/** A single aggregate over one quoted column, e.g. `sum("推配单量")` → `{fn: '求和', column: '推配单量'}`. */
export function simpleAggregate(expression: string | undefined): { fn: string; column: string } | null {
  const match = /^\s*(sum|count|avg|max|min)\(\s*"([^"]+)"\s*\)\s*$/i.exec(expression ?? '')
  if (!match) return null
  const fn = AGGREGATE[match[1]!.toLowerCase()]
  return fn ? { fn, column: match[2]! } : null
}

/** A formula as one line of text, for the accessible name and copying. */
export function formulaText(tokens: readonly { readonly text: string }[] | undefined): string {
  return (tokens ?? []).map(token => token.text).join('')
}

/** Where the time window comes from, in words. */
function windowText(source: SourceLike): string | undefined {
  const previous = source.period === 'previous' ? '，取上月' : ''
  if (source.monthColumn) return `「${source.monthColumn}」等于考核月${previous}`
  if (source.dateColumn) return `「${source.dateColumn}」在${source.window ?? '考核月'}内${previous}`
  return previous ? '取上月' : undefined
}

/**
 * The first line of a data source: which table and column, and how it is aggregated.
 * @param source - the mapping a leaf is read with.
 * @returns e.g. 取自 report_灯塔_订单_站点 的「推配单量」，按「站点ID」求和.
 */
export function sourceConclusion(source: SourceLike): string {
  const simple = simpleAggregate(source.expression)
  if (!source.expression) {
    const from = source.table ? `取自 ${source.table} 的查询` : '由查询语句读出'
    return source.columns.length ? `${from}，用到 ${source.columns.length} 列` : from
  }
  if (!source.table) return '由查询语句读出'
  const key = source.keyColumn ?? (source.groupBy?.length === 1 ? source.groupBy[0] : undefined)
  const by = key ? `按「${key}」` : ''
  if (simple) return `取自 ${source.table} 的「${simple.column}」，${by}${simple.fn}`
  const columns = source.columns.length ? ` 的 ${source.columns.map(c => `「${c}」`).join('、')}` : ''
  return `取自 ${source.table}${columns}，${by}计算`
}

/**
 * Label/value rows under the conclusion. The full query is shown separately.
 * @param source - the mapping.
 * @returns rows; empty fields are left out.
 */
export function sourceRows(source: SourceLike): { label: string; value: string; code?: boolean }[] {
  const rows: { label: string; value: string; code?: boolean }[] = []
  rows.push({ label: '数据源', value: source.sample ? `${source.dataSource}（未连接数据库，下面是映射草稿）` : source.dataSource })
  if (source.table) rows.push({ label: '数据库表', value: source.table, code: true })
  if (source.columns.length) rows.push({ label: '用到的列', value: source.columns.join('、'), code: true })
  if (source.expression && !simpleAggregate(source.expression)) rows.push({ label: '计算式', value: source.expression, code: true })
  if (source.keyColumn) rows.push({ label: '汇总粒度', value: `每个「${source.keyColumn}」一行` })
  else if (source.groupBy?.length) rows.push({ label: '汇总粒度', value: `按 ${source.groupBy.map(c => `「${c}」`).join('、')} 分组` })
  const time = windowText(source)
  if (time) rows.push({ label: '时间范围', value: time })
  if (source.filter) rows.push({ label: '筛选条件', value: source.filter, code: true })
  return rows
}

/** Badge tone of a mapping state. */
export function sourceTone(state: string): 'ok' | 'warn' | 'neutral' {
  return state === '已验证' ? 'ok' : state === '草稿' ? 'warn' : 'neutral'
}

/** Inputs the formula does not show, so the list under it only repeats what is not already a link. */
export function extraInputs(node: LineageNode): LineageNode['inputs'] {
  const shown = new Set((node.formula ?? []).flatMap(token => (token.ref === undefined ? [] : [token.ref])))
  return node.inputs.filter(input => !shown.has(input.id))
}

/**
 * Break a one-line query at its clauses (from / where / group by, and top-level `and`) for reading.
 * Text inside quotes and parentheses is left as it is.
 */
export function formatSql(sql: string): string {
  let out = '', depth = 0, quote = ''
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!
    if (quote) {
      out += ch
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; out += ch; continue }
    if (ch === '(') depth++
    if (ch === ')') depth = Math.max(0, depth - 1)
    if (depth === 0 && ch === ' ') {
      const rest = sql.slice(i + 1)
      const clause = /^(from|where|group by|order by)\b/i.exec(rest)
      if (clause) { out += '\n'; continue }
      if (/^and\b/i.test(rest)) { out += '\n  '; continue }
    }
    out += ch
  }
  return out
}

/** One level of the popover: a library object (read through dsaLibrary.lineage) or a node the card carries. */
export type LineageStep =
  | { readonly kind: 'lib'; readonly versionId: string; readonly id: string; readonly name: string; readonly column?: string }
  | { readonly kind: 'node'; readonly node: ColumnNode; readonly name: string; readonly column?: string }

/** Other columns of the same table, by key: what a `{ column }` reference opens. */
export type ColumnContext = Readonly<Record<string, { readonly label: string; readonly lineage?: ColumnLineage | undefined }>>

/** A table's columns keyed for `{ column }` references. */
export function columnContextOf(columns: readonly { readonly key: string; readonly label: string; readonly lineage?: ColumnLineage | undefined }[]): ColumnContext {
  return Object.fromEntries(columns.map(column => [column.key, { label: column.label, lineage: column.lineage }]))
}

/** The first step of a header's lineage. */
export function stepOf(lineage: ColumnLineage, name: string, column?: string): LineageStep {
  const at = column === undefined ? {} : { column }
  return 'node' in lineage ? { kind: 'node', node: lineage.node, name, ...at } : { kind: 'lib', versionId: lineage.versionId, id: lineage.id, name, ...at }
}

/**
 * The step a column-formula reference opens.
 * @param ref - the token's reference.
 * @param name - the token text, used as the crumb until the node loads.
 * @param columns - the table's columns.
 * @param path - steps already open: a column that is on it is not opened again (a cycle stops there).
 * @returns the step, or null when the reference leads nowhere (unknown column, column without lineage, cycle).
 */
export function stepFor(ref: ColumnRef, name: string, columns: ColumnContext, path: readonly LineageStep[]): LineageStep | null {
  if ('column' in ref) {
    if (path.some(step => step.column === ref.column)) return null
    const lineage = columns[ref.column]?.lineage
    return lineage ? stepOf(lineage, name, ref.column) : null
  }
  if ('node' in ref) return { kind: 'node', node: ref.node, name }
  return { kind: 'lib', versionId: ref.versionId, id: ref.id, name }
}

