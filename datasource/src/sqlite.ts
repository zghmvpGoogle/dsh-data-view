import { DatabaseSync } from 'node:sqlite'
import { DataSourceError } from './errors.ts'
import type { ColumnInfo, Scalar } from './types.ts'

export interface StatementResult {
  columns: ColumnInfo[]
  rows: Record<string, Scalar>[]
  truncated: boolean
}

/** Open a file read-only and freeze it with query_only, so a bypassed gate still cannot write. */
export function openReadOnly(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: true })
  db.exec('PRAGMA query_only = ON')
  return db
}

function columnType(type: string | null | undefined): string | null {
  if (type == null || type === '') return null
  return type
}

function toScalar(value: unknown): Scalar {
  if (value == null) return null
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  // Blobs are not scalars. Drop them rather than inventing an encoding.
  return null
}

function toRow(row: Record<string, unknown>): Record<string, Scalar> {
  const out: Record<string, Scalar> = {}
  for (const [key, value] of Object.entries(row)) out[key] = toScalar(value)
  return out
}

function mapSqliteError(error: unknown): DataSourceError {
  if (error instanceof DataSourceError) return error
  const message = error instanceof Error ? error.message : String(error)
  const errcode = typeof error === 'object' && error !== null && 'errcode' in error ? Number((error as { errcode: unknown }).errcode) : NaN
  const lower = message.toLowerCase()
  if (errcode === 8 || lower.includes('readonly') || lower.includes('read-only') || lower.includes('query_only')) {
    return new DataSourceError('readonly', `只读连接拒绝写操作：${message}`)
  }
  if (lower.includes('no such table')) {
    const name = message.match(/no such table:\s*(.+)$/i)?.[1] ?? ''
    return new DataSourceError('unknown-table', name ? `表不存在：${name}` : '表不存在')
  }
  if (lower.includes('syntax error') || lower.includes('incomplete input') || lower.includes('unrecognized token')) {
    return new DataSourceError('syntax', `SQL 语法错误：${message}`)
  }
  return new DataSourceError('driver', message)
}

/**
 * Run one statement on an already read-only connection. Reads one extra row to set `truncated`.
 * Bigints from `setReadBigInts` are converted to numbers.
 */
export function executeStatement(db: DatabaseSync, sql: string, values: Scalar[], maxRows: number): StatementResult {
  let stmt
  try {
    stmt = db.prepare(sql)
  } catch (error) {
    throw mapSqliteError(error)
  }
  if (typeof stmt.setReadBigInts === 'function') stmt.setReadBigInts(true)
  let columns: ColumnInfo[]
  try {
    columns = stmt.columns().map(column => ({ name: column.name, type: columnType(column.type) }))
  } catch (error) {
    throw mapSqliteError(error)
  }
  const rows: Record<string, Scalar>[] = []
  let truncated = false
  try {
    for (const row of stmt.iterate(...values)) {
      if (rows.length >= maxRows) {
        truncated = true
        break
      }
      rows.push(toRow(row as Record<string, unknown>))
    }
  } catch (error) {
    throw mapSqliteError(error)
  }
  return { columns, rows, truncated }
}
