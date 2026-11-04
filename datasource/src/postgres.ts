import { DataSourceError } from './errors.ts'
import { bindPlaceholders, checkReadOnly, quoteIdent } from './sql.ts'
import type { ColumnInfo, ColumnProfile, DataSource, DataSourceConfig, QueryLogEntry, QueryResult, Scalar, TableInfo } from './types.ts'
import type { Pool, PoolClient, QueryResult as PgQueryResult, TypeOverrides } from 'pg'

const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_MAX_ROWS = 10_000
const MAX_LOG = 500
const ESTIMATE_BELOW = 1_000_000
const CURSOR = 'dsa_c'

const OID = {
  bool: 16,
  int8: 20,
  int2: 21,
  int4: 23,
  text: 25,
  json: 114,
  float4: 700,
  float8: 701,
  bpchar: 1042,
  varchar: 1043,
  date: 1082,
  timestamp: 1114,
  timestamptz: 1184,
  numeric: 1700,
  jsonb: 3802,
  uuid: 2950,
} as const

const OID_NAME: Record<number, string> = {
  [OID.bool]: 'boolean',
  [OID.int8]: 'bigint',
  [OID.int2]: 'smallint',
  [OID.int4]: 'integer',
  [OID.text]: 'text',
  [OID.json]: 'json',
  [OID.float4]: 'real',
  [OID.float8]: 'double precision',
  [OID.bpchar]: 'character',
  [OID.varchar]: 'character varying',
  [OID.date]: 'date',
  [OID.timestamp]: 'timestamp without time zone',
  [OID.timestamptz]: 'timestamp with time zone',
  [OID.numeric]: 'numeric',
  [OID.jsonb]: 'jsonb',
  [OID.uuid]: 'uuid',
}

function pickTimeout(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback
  return value
}

function pickMaxRows(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback
  return Math.floor(value)
}

function num(value: Scalar | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function sslConfig(mode: 'disable' | 'require' | 'verify-full'): false | { rejectUnauthorized: boolean } {
  if (mode === 'require') return { rejectUnauthorized: false }
  if (mode === 'verify-full') return { rejectUnauthorized: true }
  return false
}

/**
 * Server functions with effects outside the read-only transaction (ending sessions, reading server files, other
 * databases, settings, advisory locks, sleeping). A read-only account is still the real protection; this keeps a
 * model's query from reaching them through a privileged account. Matched as a call anywhere in the text.
 */
const UNSAFE_FUNCTIONS = /\b(pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_read_file|pg_read_binary_file|pg_ls_\w+|pg_stat_file|lo_\w+|dblink\w*|set_config|pg_advisory\w*|pg_try_advisory\w*|pg_sleep\w*|pg_switch_wal|pg_create_\w+|pg_drop_\w+|pg_promote|pg_notify|query_to_xml\w*|table_to_xml\w*|cursor_to_xml|database_to_xml\w*|schema_to_xml\w*)\s*\(/i

/** The first server function of UNSAFE_FUNCTIONS the statement calls, or null. */
export function unsafeFunction(sql: string): string | null {
  return UNSAFE_FUNCTIONS.exec(sql)?.[1]?.toLowerCase() ?? null
}

/** `DECLARE CURSOR FOR` cannot carry a trailing semicolon. The gate already allows one. */
function executableSql(sql: string): string {
  let body = sql.replace(/\s+$/, '')
  body = body.replace(/\s*--[^\n]*$/, '').replace(/\s+$/, '')
  if (body.endsWith(';')) body = body.slice(0, -1).replace(/\s+$/, '')
  return body
}

function parseBool(value: string): Scalar {
  const lower = value.toLowerCase()
  return lower === 't' || lower === 'true' || lower === '1' || lower === 'y' || lower === 'yes' || lower === 'on' ? 1 : 0
}

/** int8 and numeric: numbers, except integers outside the safe range, which stay strings. */
function parseNumberish(value: string): Scalar {
  const text = value.trim()
  if (text === '') return value
  if (/^[+-]?\d+$/.test(text)) {
    const parsed = Number(text)
    if (!Number.isSafeInteger(parsed)) return value
    return parsed
  }
  if (/^[+-]?(?:\d+\.\d*|\d*\.\d+)(?:[eE][+-]?\d+)?$/.test(text) || /^[+-]?\d+[eE][+-]?\d+$/.test(text)) {
    const parsed = Number(text)
    if (!Number.isFinite(parsed)) return value
    if (Number.isInteger(parsed) && !Number.isSafeInteger(parsed)) return value
    return parsed
  }
  const parsed = Number(text)
  if (!Number.isFinite(parsed)) return value
  if (Number.isInteger(parsed) && !Number.isSafeInteger(parsed)) return value
  return parsed
}

function parseTimestamp(value: string, withZone: boolean): Scalar {
  if (value === 'infinity' || value === '-infinity') return value
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(\.\d+)?(.*)$/.exec(value)
  if (!match) return value
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const frac = match[7] ?? ''
  const rest = match[8] ?? ''
  const msText = frac ? frac.slice(1, 4).padEnd(3, '0') : '0'
  const ms = Number(msText)
  if (![year, month, day, hour, minute, second, ms].every(part => Number.isFinite(part))) return value
  let utc = Date.UTC(year, month - 1, day, hour, minute, second, ms)
  if (withZone) {
    const tz = /([+-])(\d{2})(?::?(\d{2}))?/.exec(rest)
    if (tz) {
      const hours = Number(tz[2])
      const mins = Number(tz[3] ?? '0')
      if (Number.isFinite(hours) && Number.isFinite(mins)) {
        const sign = tz[1] === '-' ? -1 : 1
        utc -= sign * (hours * 60 + mins) * 60_000
      }
    }
  }
  if (!Number.isFinite(utc)) return value
  const date = new Date(utc)
  if (year < 100) date.setUTCFullYear(year)
  return date.toISOString()
}

function installParsers(types: TypeOverrides): void {
  types.setTypeParser(OID.bool, parseBool)
  types.setTypeParser(OID.int8, parseNumberish)
  types.setTypeParser(OID.numeric, parseNumberish)
  types.setTypeParser(OID.date, value => value)
  types.setTypeParser(OID.timestamp, value => parseTimestamp(value, false))
  types.setTypeParser(OID.timestamptz, value => parseTimestamp(value, true))
  types.setTypeParser(OID.json, value => value)
  types.setTypeParser(OID.jsonb, value => value)
}

function toScalar(value: unknown): Scalar {
  if (value == null) return null
  if (typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'bigint') {
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) ? parsed : String(value)
  }
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value)
    } catch {
      return null
    }
  }
  return String(value)
}

function toRow(row: Record<string, unknown>): Record<string, Scalar> {
  const out: Record<string, Scalar> = {}
  for (const [key, value] of Object.entries(row)) out[key] = toScalar(value)
  return out
}

function columnType(oid: number): string | null {
  return OID_NAME[oid] ?? null
}

/**
 * pg 8's simple-query protocol returns one result for one statement, and an array (in order) when
 * several statements share a round trip. `FETCH …; COMMIT` puts the rows on the first result.
 */
function firstPgResult(result: PgQueryResult | PgQueryResult[]): PgQueryResult {
  const first = Array.isArray(result) ? result[0] : result
  if (!first || !Array.isArray(first.rows) || !Array.isArray(first.fields)) {
    throw new DataSourceError('driver', 'PostgreSQL 查询没有返回结果')
  }
  return first
}

function shape(result: PgQueryResult, maxRows: number): { columns: ColumnInfo[]; rows: Record<string, Scalar>[]; truncated: boolean } {
  const truncated = result.rows.length > maxRows
  const sliced = truncated ? result.rows.slice(0, maxRows) : result.rows
  return {
    columns: result.fields.map(field => ({ name: field.name, type: columnType(field.dataTypeID) })),
    rows: sliced.map(row => toRow(row)),
    truncated,
  }
}

function pgCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) return String((error as { code: unknown }).code)
  return ''
}

function pgMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Read-only PostgreSQL source. The pool is created on the first query, not when opening. */
export class PostgresDataSource implements DataSource {
  readonly id: string
  readonly label: string
  readonly dialect = 'postgres' as const
  readonly #host: string
  readonly #port: number
  readonly #database: string
  readonly #user: string
  readonly #password: string | undefined
  readonly #schema: string
  readonly #ssl: 'disable' | 'require' | 'verify-full'
  readonly #timeoutMs: number
  readonly #maxRows: number
  #closed = false
  #entries: QueryLogEntry[] = []
  #pool: Pool | null = null
  #poolPromise: Promise<Pool> | null = null

  constructor(config: DataSourceConfig) {
    if (!config.host || !config.database || !config.user) {
      throw new DataSourceError('driver', 'PostgreSQL 数据源缺少 host、database 或 user')
    }
    const ssl = config.ssl ?? 'disable'
    if (ssl !== 'disable' && ssl !== 'require' && ssl !== 'verify-full') {
      throw new DataSourceError('driver', '数据源配置的 ssl 必须是 disable、require 或 verify-full')
    }
    const port = config.port === undefined ? 5432 : Math.floor(config.port)
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new DataSourceError('driver', '数据源配置的 port 必须是 1–65535 的整数')
    }
    this.id = config.id
    this.label = config.label ?? config.id
    this.#host = config.host
    this.#port = port
    this.#database = config.database
    this.#user = config.user
    this.#password = config.password
    this.#schema = config.schema?.trim() ? config.schema.trim() : 'public'
    this.#ssl = ssl
    this.#timeoutMs = pickTimeout(config.timeoutMs, DEFAULT_TIMEOUT_MS)
    this.#maxRows = pickMaxRows(config.maxRows, DEFAULT_MAX_ROWS)
  }

  async query(sql: string, params?: Record<string, Scalar>, opts?: { maxRows?: number; timeoutMs?: number }): Promise<QueryResult> {
    this.assertOpen()
    const started = Date.now()
    const at = new Date().toISOString()
    const loggedParams = params ?? {}
    const timeoutMs = pickTimeout(opts?.timeoutMs, this.#timeoutMs)
    try {
      const gate = checkReadOnly(sql)
      if (!gate.ok) throw new DataSourceError('readonly', gate.reason)
      const unsafe = unsafeFunction(sql)
      if (unsafe) throw new DataSourceError('readonly', `不允许的函数：${unsafe}`)
      const bound = bindPlaceholders(sql, loggedParams, 'postgres')
      const maxRows = pickMaxRows(opts?.maxRows, this.#maxRows)
      const executed = await this.run(executableSql(bound.sql), bound.values, maxRows, timeoutMs)
      const elapsedMs = Date.now() - started
      this.pushLog({ at, source: this.id, sql: this.scrub(sql), params: this.scrubParams(loggedParams), elapsedMs, rows: executed.rows.length, ok: true })
      return { ...executed, elapsedMs, sql: bound.sql }
    } catch (error) {
      const wrapped = this.wrap(error, timeoutMs)
      this.pushLog({
        at,
        source: this.id,
        sql: this.scrub(sql),
        params: this.scrubParams(loggedParams),
        elapsedMs: Date.now() - started,
        rows: 0,
        ok: false,
        error: wrapped.message,
      })
      throw wrapped
    }
  }

  async tables(): Promise<TableInfo[]> {
    this.assertOpen()
    // names, column counts and the planner's row estimate in one query; exact counts only for small tables
    const listed = await this.run(
      `select t.table_name as name,
              (select count(*) from information_schema.columns c where c.table_schema = t.table_schema and c.table_name = t.table_name) as cols,
              (select c.reltuples from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
                where n.nspname = t.table_schema and c.relname = t.table_name) as estimate
         from information_schema.tables t
        where t.table_schema = $1 and t.table_type in ('BASE TABLE', 'VIEW')
        order by t.table_name`,
      [this.#schema],
      this.#maxRows,
      this.#timeoutMs,
    )
    const tables: TableInfo[] = []
    for (const row of listed.rows) {
      const name = String(row.name)
      const columns = num(row.cols)
      const reltuples = num(row.estimate)
      if (reltuples >= ESTIMATE_BELOW) {
        tables.push({ name, columns, rows: Math.round(reltuples), rowsEstimated: true })
        continue
      }
      try {
        const count = await this.run(`select count(*) as n from ${quoteIdent(this.#schema)}.${quoteIdent(name)}`, [], 1, this.#timeoutMs)
        tables.push({ name, columns, rows: num(count.rows[0]?.n) })
      } catch (error) {
        // a never-analyzed big table (reltuples -1) can outlast the timeout: keep the listing, mark the count estimated
        if (!(error instanceof DataSourceError) || error.code !== 'timeout') throw error
        tables.push({ name, columns, rows: Math.max(0, Math.round(reltuples)), rowsEstimated: true })
      }
    }
    return tables
  }

  async describe(table: string): Promise<ColumnInfo[]> {
    this.assertOpen()
    await this.assertTable(table)
    const result = await this.run(
      'select column_name as name, data_type as type from information_schema.columns where table_schema = $1 and table_name = $2 order by ordinal_position',
      [this.#schema, table],
      this.#maxRows,
      this.#timeoutMs,
    )
    return result.rows.map(row => ({
      name: String(row.name),
      type: row.type == null || row.type === '' ? null : String(row.type),
    }))
  }

  async profile(table: string, columns?: string[]): Promise<{ table: string; rows: number; columns: ColumnProfile[] }> {
    this.assertOpen()
    const info = await this.describe(table)
    const known = new Map(info.map(column => [column.name, column]))
    const wanted = columns ?? info.map(column => column.name)
    for (const name of wanted) {
      if (!known.has(name)) throw new DataSourceError('unknown-table', `表「${table}」没有列「${name}」`)
    }
    const qualified = `${quoteIdent(this.#schema)}.${quoteIdent(table)}`
    const count = await this.run(`select count(*) as n from ${qualified}`, [], 1, this.#timeoutMs)
    const rows = num(count.rows[0]?.n)
    const profiles: ColumnProfile[] = []
    for (const name of wanted) {
      const quoted = quoteIdent(name)
      const stats = await this.run(
        `select count(*) filter (where ${quoted} is null) as nulls, count(distinct ${quoted}) as distinct_n, min(${quoted}) as min_v, max(${quoted}) as max_v from ${qualified}`,
        [],
        1,
        this.#timeoutMs,
      )
      const samples = await this.run(
        `select ${quoted} as v from ${qualified} where ${quoted} is not null order by ${quoted} limit 5`,
        [],
        5,
        this.#timeoutMs,
      )
      const stat = stats.rows[0] ?? {}
      profiles.push({
        name,
        type: known.get(name)?.type ?? null,
        rows,
        nulls: num(stat.nulls),
        distinct: num(stat.distinct_n),
        min: stat.min_v ?? null,
        max: stat.max_v ?? null,
        samples: samples.rows.map(row => row.v ?? null),
      })
    }
    return { table, rows, columns: profiles }
  }

  log(): readonly QueryLogEntry[] {
    this.assertOpen()
    return this.#entries.slice()
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    const pool = this.#pool
    const pending = this.#poolPromise
    this.#pool = null
    this.#poolPromise = null
    if (pool) {
      await pool.end().catch(() => undefined)
      return
    }
    if (pending) {
      const created = await pending.catch(() => null)
      if (created) await created.end().catch(() => undefined)
    }
  }

  private assertOpen(): void {
    if (this.#closed) throw new DataSourceError('closed', '数据源已关闭')
  }

  private async assertTable(table: string): Promise<void> {
    const found = await this.run(
      `select table_name from information_schema.tables where table_schema = $1 and table_name = $2 and table_type in ('BASE TABLE', 'VIEW')`,
      [this.#schema, table],
      1,
      this.#timeoutMs,
    )
    if (found.rows.length === 0) throw new DataSourceError('unknown-table', `表不存在：${table}`)
  }

  private scrub(text: string): string {
    const secret = this.#password
    if (!secret) return text
    return text.split(secret).join('***')
  }

  private scrubParams(params: Record<string, Scalar>): Record<string, Scalar> {
    const out: Record<string, Scalar> = {}
    for (const [key, value] of Object.entries(params)) out[key] = typeof value === 'string' ? this.scrub(value) : value
    return out
  }

  private wrap(error: unknown, timeoutMs: number): DataSourceError {
    if (error instanceof DataSourceError) return new DataSourceError(error.code, this.scrub(error.message))
    const message = this.scrub(pgMessage(error))
    if (this.#closed) return new DataSourceError('closed', '数据源已关闭')
    const code = pgCode(error)
    if (code === '57014' || /statement timeout/i.test(message) || /canceling statement due to statement timeout/i.test(message)) {
      return new DataSourceError('timeout', `查询超时（${Math.floor(timeoutMs)} ms）`)
    }
    if (code === '25006' || code === '25001' || /read-only transaction/i.test(message) || /read only/i.test(message)) {
      return new DataSourceError('readonly', `只读连接拒绝写操作：${message}`)
    }
    if (code === '42P01') {
      const name = message.match(/relation "([^"]+)" does not exist/i)?.[1]
      return new DataSourceError('unknown-table', name ? `表不存在：${name}` : '表不存在')
    }
    if (code === '42601' || /syntax error/i.test(message)) return new DataSourceError('syntax', `SQL 语法错误：${message}`)
    if (/password authentication failed/i.test(message) || /ECONNREFUSED/i.test(message) || /connect/i.test(message)) {
      return new DataSourceError('driver', `无法连接 PostgreSQL：${message}`)
    }
    return new DataSourceError('driver', message)
  }

  private async run(sql: string, values: Scalar[], maxRows: number, timeoutMs: number): Promise<{ columns: ColumnInfo[]; rows: Record<string, Scalar>[]; truncated: boolean }> {
    const limit = Math.max(0, Math.floor(maxRows))
    const timeout = Math.max(1, Math.floor(timeoutMs))
    // onConnect already set default_transaction_read_only. SET LOCAL ends with the transaction, so a
    // short timeout cannot stay on a pooled connection. Three round trips: begin+timeout, declare, fetch+commit.
    // COMMIT closes the cursor; there is no separate CLOSE.
    const begin = `BEGIN READ ONLY; SET LOCAL statement_timeout = ${timeout}`
    const declareSql = `DECLARE ${CURSOR} NO SCROLL CURSOR FOR ${sql}`
    const fetch = `FETCH ${limit + 1} FROM ${CURSOR}; COMMIT`
    try {
      return await this.withClient(async client => {
        try {
          await client.query(begin)
          await client.query(declareSql, values)
          const fetched = (await client.query(fetch)) as PgQueryResult | PgQueryResult[]
          return shape(firstPgResult(fetched), limit)
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined)
          throw error
        }
      })
    } catch (error) {
      throw this.wrap(error, timeout)
    }
  }

  private async withClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const pool = await this.ensurePool()
    this.assertOpen()
    const client = await pool.connect()
    let failed = false
    try {
      return await fn(client)
    } catch (error) {
      failed = true
      throw error
    } finally {
      if (failed) client.release(new Error('discard'))
      else client.release()
    }
  }

  private async ensurePool(): Promise<Pool> {
    this.assertOpen()
    if (this.#pool) return this.#pool
    if (!this.#poolPromise) this.#poolPromise = this.createPool()
    try {
      const pool = await this.#poolPromise
      if (this.#closed) {
        await pool.end().catch(() => undefined)
        throw new DataSourceError('closed', '数据源已关闭')
      }
      this.#pool = pool
      return pool
    } catch (error) {
      this.#poolPromise = null
      throw error
    }
  }

  private async createPool(): Promise<Pool> {
    let loaded: typeof import('pg')
    try {
      loaded = await import('pg')
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new DataSourceError('driver', `无法加载 PostgreSQL 驱动 pg：${detail}`)
    }
    const pg = loaded.default
    const types = new pg.TypeOverrides()
    installParsers(types)
    const password = this.#password
    const pool = new pg.Pool({
      host: this.#host,
      port: this.#port,
      database: this.#database,
      user: this.#user,
      ...(password !== undefined ? { password } : {}),
      // as many connections as the loader runs queries at once (loader LOAD_PARALLEL; foundation-plan F1.1)
      max: 4,
      ssl: sslConfig(this.#ssl),
      types,
      application_name: 'dsa-datasource',
      connectionTimeoutMillis: 10_000,
      onConnect: async client => {
        await client.query('SET default_transaction_read_only = on')
        await client.query(`SET statement_timeout = ${Math.floor(this.#timeoutMs)}`)
        await client.query(`SET search_path TO ${quoteIdent(this.#schema)}`)
        await client.query("SET timezone = 'UTC'")
      },
    })
    pool.on('error', () => undefined)
    return pool
  }

  private pushLog(entry: QueryLogEntry): void {
    this.#entries.push(entry)
    if (this.#entries.length > MAX_LOG) this.#entries.splice(0, this.#entries.length - MAX_LOG)
  }
}
