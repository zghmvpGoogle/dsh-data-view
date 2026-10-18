/** Scalar cell: SQLite blobs and bigints are coerced before they leave the driver. */
export type Scalar = string | number | null

export interface DataSourceConfig {
  id: string
  driver: 'sqlite' | 'postgres'
  path?: string
  label?: string
  timeoutMs?: number
  maxRows?: number
}

export interface ColumnInfo {
  name: string
  type: string | null
}

export interface TableInfo {
  name: string
  columns: number
  rows: number
}

export interface QueryResult {
  columns: ColumnInfo[]
  rows: Record<string, Scalar>[]
  truncated: boolean
  elapsedMs: number
  sql: string
}

export interface QueryLogEntry {
  at: string
  source: string
  sql: string
  params: Record<string, Scalar>
  elapsedMs: number
  rows: number
  ok: boolean
  error?: string
}

export interface ColumnProfile {
  name: string
  type: string | null
  rows: number
  nulls: number
  distinct: number
  min: Scalar
  max: Scalar
  samples: Scalar[]
}

export interface DataSource {
  readonly id: string
  readonly label: string
  query(sql: string, params?: Record<string, Scalar>, opts?: { maxRows?: number; timeoutMs?: number }): Promise<QueryResult>
  tables(): Promise<TableInfo[]>
  describe(table: string): Promise<ColumnInfo[]>
  profile(table: string, columns?: string[]): Promise<{ table: string; rows: number; columns: ColumnProfile[] }>
  log(): readonly QueryLogEntry[]
  close(): Promise<void>
}
