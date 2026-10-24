// sql_query results kept for render: a table column can say `from: "sql_…:列名"` or a formula can read
// `{sql_…:列名}`, and render checks the numbers against the rows the query returned. Held in memory for the life of
// the tool process (the newest RESULTS), so an id from an earlier process is reported as expired, never guessed.
import { createHash } from 'node:crypto'

const RESULTS = 64

export interface SqlResult {
  id: string
  sql: string
  columns: string[]
  rows: Record<string, unknown>[]
  /** Data source label, and whether it holds synthetic data. */
  dataSource: string
  synthetic: boolean
  /** Conversation that ran the query, when sql_query was called inside one. */
  session?: string
}

const results = new Map<string, SqlResult>()
let counter = 0

/** Keep a query result; returns its `sql_<12 hex>` id. */
export function saveSqlResult(result: Omit<SqlResult, 'id'>): string {
  counter += 1
  const id = `sql_${createHash('sha256').update(`${result.sql}\0${counter}\0${Date.now()}`).digest('hex').slice(0, 12)}`
  results.set(id, { id, ...result })
  while (results.size > RESULTS) {
    const oldest = results.keys().next().value
    if (oldest === undefined) break
    results.delete(oldest)
  }
  return id
}

export function sqlResult(id: string): SqlResult | null {
  return results.get(id) ?? null
}

/** Query results saved for this conversation, oldest first (newest last). */
export function sqlResultsFor(session: string): SqlResult[] {
  return [...results.values()].filter(result => result.session === session)
}

export const SQL_ID = /^sql_[0-9a-f]{12}$/

/**
 * `sql_…:列名` → the result and the column.
 * @returns null when the text is not of that form; `{ error }` when the id or the column is unknown.
 */
export function sqlColumnRef(text: string): { result: SqlResult; column: string } | { error: string } | null {
  const match = /^(sql_[0-9a-f]{12})[:：](.+)$/.exec(text.trim())
  if (!match) return null
  const [, id, name] = match as unknown as [string, string, string]
  const found = sqlResult(id)
  if (!found) return { error: `sql 结果 ${id} 不存在或已过期，请重新调用 sql_query 并引用新的 resultId` }
  const column = name.trim()
  if (!found.columns.includes(column)) return { error: `sql 结果 ${id} 没有列「${column}」，可用的列：${found.columns.join('、')}` }
  return { result: found, column }
}
