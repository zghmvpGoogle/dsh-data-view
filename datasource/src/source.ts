import { Worker } from 'node:worker_threads'
import { loadDataSourceConfig } from './config.ts'
import { asErrorCode, DataSourceError } from './errors.ts'
import { PostgresDataSource } from './postgres.ts'
import { bindPlaceholders, checkReadOnly, quoteIdent } from './sql.ts'
import type { ColumnInfo, ColumnProfile, DataSource, DataSourceConfig, QueryLogEntry, QueryResult, Scalar, TableInfo } from './types.ts'

const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_MAX_ROWS = 10_000
const MAX_LOG = 500
// Source runs load worker.ts by type stripping; the bundle ships lib/worker.js next to lib/index.js.
const workerUrl = new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url)

interface Pending {
  worker: Worker
  resolve: (result: { columns: ColumnInfo[]; rows: Record<string, Scalar>[]; truncated: boolean }) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface WorkerMessage {
  id: number
  ok: boolean
  columns?: ColumnInfo[]
  rows?: Record<string, Scalar>[]
  truncated?: boolean
  message?: string
  code?: string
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
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

class SqliteDataSource implements DataSource {
  readonly id: string
  readonly label: string
  readonly dialect = 'sqlite' as const
  private readonly path: string
  private readonly timeoutMs: number
  private readonly maxRows: number
  private closed = false
  private entries: QueryLogEntry[] = []
  private worker: Worker | null = null
  private seq = 0
  private pending = new Map<number, Pending>()
  private tail: Promise<void> = Promise.resolve()

  constructor(config: DataSourceConfig) {
    this.id = config.id
    this.label = config.label ?? config.id
    this.path = config.path ?? ''
    this.timeoutMs = pickTimeout(config.timeoutMs, DEFAULT_TIMEOUT_MS)
    this.maxRows = pickMaxRows(config.maxRows, DEFAULT_MAX_ROWS)
  }

  async query(sql: string, params?: Record<string, Scalar>, opts?: { maxRows?: number; timeoutMs?: number }): Promise<QueryResult> {
    this.assertOpen()
    return this.enqueue(() => this.queryNow(sql, params ?? {}, opts ?? {}))
  }

  async tables(): Promise<TableInfo[]> {
    this.assertOpen()
    return this.enqueue(() => this.tablesNow())
  }

  async describe(table: string): Promise<ColumnInfo[]> {
    this.assertOpen()
    return this.enqueue(() => this.describeNow(table))
  }

  async profile(table: string, columns?: string[]): Promise<{ table: string; rows: number; columns: ColumnProfile[] }> {
    this.assertOpen()
    return this.enqueue(() => this.profileNow(table, columns))
  }

  log(): readonly QueryLogEntry[] {
    this.assertOpen()
    return this.entries.slice()
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    const worker = this.worker
    this.worker = null
    this.rejectWorker(worker, new DataSourceError('closed', '数据源已关闭'))
    if (!worker) return
    worker.unref()
    // terminate() does not interrupt a SQLite call stuck in native code; don't wait forever.
    await Promise.race([worker.terminate().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 50))])
  }

  private assertOpen(): void {
    if (this.closed) throw new DataSourceError('closed', '数据源已关闭')
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn)
    this.tail = run.then(() => undefined, () => undefined)
    return run
  }

  private async queryNow(sql: string, params: Record<string, Scalar>, opts: { maxRows?: number; timeoutMs?: number }): Promise<QueryResult> {
    this.assertOpen()
    const started = Date.now()
    const at = new Date().toISOString()
    const loggedParams = { ...params }
    try {
      const gate = checkReadOnly(sql)
      if (!gate.ok) throw new DataSourceError('readonly', gate.reason)
      const bound = bindPlaceholders(sql, params)
      const maxRows = pickMaxRows(opts.maxRows, this.maxRows)
      const timeoutMs = pickTimeout(opts.timeoutMs, this.timeoutMs)
      const executed = await this.execute(bound.sql, bound.values, maxRows, timeoutMs)
      const elapsedMs = Date.now() - started
      this.pushLog({ at, source: this.id, sql, params: loggedParams, elapsedMs, rows: executed.rows.length, ok: true })
      return { ...executed, elapsedMs, sql: bound.sql }
    } catch (error) {
      const wrapped = error instanceof DataSourceError ? error : new DataSourceError('driver', error instanceof Error ? error.message : String(error))
      this.pushLog({ at, source: this.id, sql, params: loggedParams, elapsedMs: Date.now() - started, rows: 0, ok: false, error: wrapped.message })
      throw wrapped
    }
  }

  private async tablesNow(): Promise<TableInfo[]> {
    this.assertOpen()
    // `sqlite_` is a reserved prefix; escape `_` so a name like sqliteXbug is not treated as internal.
    const listed = await this.execute(
      "select name from sqlite_master where type = 'table' and lower(name) not like 'sqlite\\_%' escape '\\' order by name",
      [],
      this.maxRows,
      this.timeoutMs,
    )
    const tables: TableInfo[] = []
    for (const row of listed.rows) {
      const name = String(row.name)
      const cols = await this.execute('select count(*) as n from pragma_table_info(?)', [name], 1, this.timeoutMs)
      const count = await this.execute(`select count(*) as n from ${quoteIdent(name)}`, [], 1, this.timeoutMs)
      tables.push({ name, columns: num(cols.rows[0]?.n), rows: num(count.rows[0]?.n) })
    }
    return tables
  }

  private async describeNow(table: string): Promise<ColumnInfo[]> {
    this.assertOpen()
    await this.assertTable(table)
    const result = await this.execute('select name, type from pragma_table_info(?) order by cid', [table], this.maxRows, this.timeoutMs)
    return result.rows.map(row => ({
      name: String(row.name),
      type: row.type == null || row.type === '' ? null : String(row.type),
    }))
  }

  private async profileNow(table: string, columns?: string[]): Promise<{ table: string; rows: number; columns: ColumnProfile[] }> {
    this.assertOpen()
    const info = await this.describeNow(table)
    const known = new Map(info.map(column => [column.name, column]))
    const wanted = columns ?? info.map(column => column.name)
    for (const name of wanted) {
      if (!known.has(name)) throw new DataSourceError('unknown-table', `表「${table}」没有列「${name}」`)
    }
    const count = await this.execute(`select count(*) as n from ${quoteIdent(table)}`, [], 1, this.timeoutMs)
    const rows = num(count.rows[0]?.n)
    const profiles: ColumnProfile[] = []
    for (const name of wanted) {
      const quoted = quoteIdent(name)
      const stats = await this.execute(
        `select sum(case when ${quoted} is null then 1 else 0 end) as nulls, count(distinct ${quoted}) as distinct_n, min(${quoted}) as min_v, max(${quoted}) as max_v from ${quoteIdent(table)}`,
        [],
        1,
        this.timeoutMs,
      )
      const samples = await this.execute(
        `select ${quoted} as v from ${quoteIdent(table)} where ${quoted} is not null order by ${quoted} limit 5`,
        [],
        5,
        this.timeoutMs,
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

  private async assertTable(table: string): Promise<void> {
    const found = await this.execute("select name from sqlite_master where type = 'table' and name = ?", [table], 1, this.timeoutMs)
    if (found.rows.length === 0) throw new DataSourceError('unknown-table', `表不存在：${table}`)
  }

  private execute(sql: string, values: Scalar[], maxRows: number, timeoutMs: number): Promise<{ columns: ColumnInfo[]; rows: Record<string, Scalar>[]; truncated: boolean }> {
    this.assertOpen()
    const worker = this.ensureWorker()
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        if (this.worker === worker) this.worker = null
        worker.unref()
        worker.terminate().catch(() => undefined)
        reject(new DataSourceError('timeout', `查询超时（${timeoutMs} ms）`))
      }, timeoutMs)
      this.pending.set(id, { worker, resolve, reject, timer })
      try {
        worker.postMessage({ id, sql, values, maxRows })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new DataSourceError('driver', error instanceof Error ? error.message : String(error)))
      }
    })
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(workerUrl, { workerData: { path: this.path } })
    // A timed-out SQLite call cannot be interrupted; unref so it does not keep the process alive.
    worker.unref()
    worker.on('message', (msg: WorkerMessage) => this.onMessage(worker, msg))
    worker.on('error', (error) => this.rejectWorker(worker, new DataSourceError('driver', error.message)))
    worker.on('exit', () => {
      if (this.worker === worker) this.worker = null
      this.rejectWorker(worker, new DataSourceError('driver', '查询进程已退出'))
    })
    this.worker = worker
    return worker
  }

  private onMessage(worker: Worker, msg: WorkerMessage): void {
    const pending = this.pending.get(msg.id)
    if (!pending || pending.worker !== worker) return
    clearTimeout(pending.timer)
    this.pending.delete(msg.id)
    if (msg.ok) pending.resolve({ columns: msg.columns ?? [], rows: msg.rows ?? [], truncated: msg.truncated === true })
    else pending.reject(new DataSourceError(asErrorCode(msg.code), msg.message ?? '查询失败'))
  }

  private rejectWorker(worker: Worker | null, error: Error): void {
    for (const [id, pending] of this.pending) {
      if (worker !== null && pending.worker !== worker) continue
      clearTimeout(pending.timer)
      this.pending.delete(id)
      pending.reject(error)
    }
  }

  private pushLog(entry: QueryLogEntry): void {
    this.entries.push(entry)
    if (this.entries.length > MAX_LOG) this.entries.splice(0, this.entries.length - MAX_LOG)
  }
}

function hasText(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** Open a data source. PostgreSQL connects on the first query; the password stays in memory. */
export function openDataSource(config: DataSourceConfig): DataSource {
  if (config.driver === 'postgres') {
    if (!config.id) throw new DataSourceError('driver', '数据源缺少 id')
    const missing = (['host', 'database', 'user'] as const).filter(key => !hasText(config[key]))
    if (missing.length > 0) {
      throw new DataSourceError('driver', `PostgreSQL 数据源缺少 ${missing.join('、')}：请在数据源页面填写连接信息`)
    }
    return new PostgresDataSource(config)
  }
  if (config.driver !== 'sqlite') throw new DataSourceError('driver', `不支持的数据源驱动：${String(config.driver)}`)
  if (!config.path) throw new DataSourceError('driver', 'SQLite 数据源缺少 path')
  if (!config.id) throw new DataSourceError('driver', '数据源缺少 id')
  return new SqliteDataSource(config)
}

export { loadDataSourceConfig }
