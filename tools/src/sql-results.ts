// sql_query results kept for render: a table column can say `from: "sql_…:列名"` or a formula can read
// `{sql_…:列名}`, and render checks the numbers against the rows the query returned. Held in memory for the life of
// the tool process (the newest RESULTS), so an id from an earlier process is reported as expired, never guessed. A
// result is seen only by the conversation that ran the query.
import { createHash } from 'node:crypto'
import { inferUnit, type NumberUnit } from '@dsa/fixtures'
import { currentSession } from './session-scope.ts'

const RESULTS = 64

/** Columns that hold identifiers, dates or periods: their numbers are text, never grouped (2026, 1001). */
// 年 / 月 only as the whole name (月份, 年月): 整月准时率 is a rate, not a period
const ID_COLUMN = /(^|_)(id|key|code|no)$|编号|编码|代码|ID|日期|期间|^(年|月|年份|月份|年月|统计月份?)$|date|month|year/i
const NUMERIC_TEXT = /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i

/** A query value as a number: numbers, bigints and the numeric text pg returns for numeric columns. */
export function queryNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string' && NUMERIC_TEXT.test(value.trim())) return Number(value)
  return null
}

/** The unit a query column is shown in, or null to show it as it came (identifiers, dates, text). */
export function queryColumnUnit(name: string, rows: readonly Record<string, unknown>[]): NumberUnit | null {
  if (ID_COLUMN.test(name)) return null
  const values = rows.map(row => queryNumber(row[name])).filter((v): v is number => v !== null)
  return values.length ? inferUnit(values, name) : null
}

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
  results.set(id, { id, ...result, session: result.session || currentSession() })
  while (results.size > RESULTS) {
    const oldest = results.keys().next().value
    if (oldest === undefined) break
    results.delete(oldest)
  }
  return id
}

/** A result of this conversation; another conversation's result is not found. */
export function sqlResult(id: string): SqlResult | null {
  const result = results.get(id)
  // as for tool tables, a result no conversation made (a script or a test) is seen by all
  return result && (!result.session || result.session === currentSession()) ? result : null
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
  if (!found && results.has(id)) return { error: `sql 结果 ${id} 是别的对话里查出来的，不是这次对话的；请在本对话里调用 sql_query，引用它返回的 resultId` }
  if (!found) return { error: `sql 结果 ${id} 不存在或已过期，请重新调用 sql_query 并引用新的 resultId` }
  const column = name.trim()
  if (!found.columns.includes(column)) return { error: `sql 结果 ${id} 没有列「${column}」，可用的列：${found.columns.join('、')}` }
  return { result: found, column }
}
