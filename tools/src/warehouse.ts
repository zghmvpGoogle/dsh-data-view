// Lazy warehouse: DSA_DATASOURCE opens a read-only source, DSA_MAPPINGS selects the mapping file.
// Lives in @dsa/tools (not library-host) because only this package may depend on @dsa/datasource, and the
// compute tools already own the step "fetch input, then runStore.compute". The host stays free of that dependency.
// The SDK is imported at call time so tests without the package (and a tools bundle that must not inline the
// worker) still run: type-stripped source, or lib/index.js next to lib/worker.js.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { BuildOptions, BuildReport, DataSource, DataSourceConfig, MappingRow } from '@dsa/datasource'
import type { DataSourceTable } from '@dsa/library-host/client'
import type { DataSourceRegistry, EnvSource, SourceProbe, StoredSource } from './datasources.ts'
import { existsInRepo, readPath } from './state.ts'

export const SYNTHETIC_NOTE = '合成数仓数据（不是真实经营数据），只用于测试和演示'

/** Note for a real warehouse: names the source the numbers were read from. */
export function measuredNote(label: string): string {
  return `数据来自数据源「${label}」，按字段映射取数后由引擎计算。`
}

export function sourceNote(label: string, synthetic: boolean): string {
  return synthetic ? SYNTHETIC_NOTE : measuredNote(label)
}

/** Fact shown as 标签. Synthetic stays an assumption; a real source is measured. */
export function tagFact(label: string, synthetic: boolean): string {
  const note = sourceNote(label, synthetic)
  return synthetic ? `合成数仓 · 假设：${note}` : `实测：${note}`
}

/** Days inside a version's month that a date-range trial reads (BuildOptions.range). */
export interface DateRange { from: string; to: string }

/** The range of a run built for a date-range trial (its input's facts.range), else null. */
export function rangeOfInput(input: { facts?: Record<string, unknown> } | undefined): DateRange | null {
  const range = input?.facts?.range as Partial<DateRange> | undefined
  return typeof range?.from === 'string' && typeof range.to === 'string' ? { from: range.from, to: range.to } : null
}

export interface CityBuild {
  input: { stations: unknown[]; facts?: Record<string, unknown>; versionId?: string }
  report: BuildReport
  /** When this input was read from the source (ISO); not part of the input, so the same data finds the same run. */
  fetchedAt?: string
}

/** An input fetch in flight or done: when it started (ms), its result, and whether it has finished. */
export interface InputEntry { startedAt: number; build: Promise<CityBuild>; settled?: boolean }

export interface Warehouse {
  id: string
  label: string
  synthetic: boolean
  /** SQL the source speaks; sql_query tells the model. */
  dialect: 'sqlite' | 'postgres'
  /** Opened from the 数据源 page's list, or from DSA_DATASOURCE. */
  origin?: 'page' | 'env'
  ds: DataSource
  mappings: MappingRow[]
  mappingsPath: string
  buildCityInput: (opts: BuildOptions) => Promise<CityBuild>
  /** The statement one measure mapping runs (the SDK's measureSql); absent on injected test warehouses. */
  measureSql?: (row: MappingRow) => string
  /** The SQLite file of a file-backed source; a synthetic one may keep its planted settlement beside it (official.csv). */
  path?: string
  /** Same version and the same open source reuse one fetch for INPUT_TTL_MS; runStore then reuses the engine run. */
  inputs: Map<string, InputEntry>
}

interface DatasourceApi {
  loadDataSourceConfig: (env?: Record<string, string | undefined>) => DataSourceConfig | null
  openDataSource: (config: DataSourceConfig) => DataSource
  buildCityInput: (opts: BuildOptions) => Promise<CityBuild>
  measureSql: (row: MappingRow) => string
}

export interface WarehouseLookup {
  warehouse: Warehouse | null
  /** Set when DSA_DATASOURCE is present but the source could not be opened. Unset means "no source". */
  error?: string
}

interface Cache { key: string; warehouse: Warehouse }

let cache: Cache | null = null
let opening: Promise<Warehouse | null> | null = null

const here = (): string => dirnameOf(fileURLToPath(import.meta.url))

function dirnameOf(file: string): string {
  const slash = file.lastIndexOf('/')
  return slash < 0 ? '.' : file.slice(0, slash)
}

function canStripTypes(): boolean {
  const blocked = process.execArgv.includes('--no-experimental-strip-types')
    || String(process.env.NODE_OPTIONS ?? '').includes('--no-experimental-strip-types')
  return !blocked
}

function packageEntry(): string | null {
  try {
    return createRequire(import.meta.url).resolve('@dsa/' + 'datasource')
  } catch {
    return null
  }
}

/** Places the SDK may live: installed package, sibling of this module (host copy or repo), then the data repo. */
function sdkCandidates(repoRoot: string): string[] {
  const dir = here()
  const files = [
    packageEntry(),
    join(dir, '../../datasource/lib/index.js'),
    join(repoRoot, 'datasource/lib/index.js'),
    ...(canStripTypes() ? [join(dir, '../../datasource/src/index.ts'), join(repoRoot, 'datasource/src/index.ts')] : []),
  ]
  const out: string[] = []
  for (const file of files) {
    if (!file || !existsSync(file) || out.includes(file)) continue
    out.push(file)
  }
  return out
}

async function loadSdk(repoRoot: string): Promise<DatasourceApi> {
  const files = sdkCandidates(repoRoot)
  let last = '没有找到 datasource/src 或 datasource/lib'
  for (const file of files) {
    try {
      return await import(pathToFileURL(file).href) as DatasourceApi
    } catch (error) {
      last = error instanceof Error ? error.message : String(error)
    }
  }
  throw new Error(`找不到 @dsa/datasource（${last}）`)
}

function resolveFile(given: string, repoRoot: string): string {
  if (isAbsolute(given)) return given
  const fromRepo = resolve(repoRoot, given)
  // a connection made on the page has its mapping file only as the state copy (state.ts), never in the repository
  return existsInRepo(fromRepo) ? fromRepo : resolve(given)
}

/**
 * Mapping file: DSA_MAPPINGS when set. Otherwise the synthetic fixture when the source id is `ds-sqlite`
 * or the path marks synthetic data; else data/library/mappings.json.
 */
export function mappingsPathFor(cfg: DataSourceConfig, env: Record<string, string | undefined>, repoRoot: string, raw: string): string {
  const given = env.DSA_MAPPINGS?.trim()
  if (given) return resolveFile(given, repoRoot)
  const path = cfg.path ?? ''
  const syntheticDefault = cfg.id === 'ds-sqlite' || path.toLowerCase().includes('synthetic') || raw.toLowerCase().includes('synthetic')
  return join(repoRoot, syntheticDefault ? 'fixtures/synthetic/mappings.json' : 'data/library/mappings.json')
}

function markedSynthetic(cfg: DataSourceConfig, mappingsPath: string, raw: string, doc: Record<string, unknown> | null): boolean {
  if (doc?.synthetic === true) return true
  const parts = [cfg.id, cfg.path ?? '', cfg.label ?? '', mappingsPath, raw]
  if (typeof doc?.connection === 'string') parts.push(doc.connection)
  if (typeof doc?.note === 'string') parts.push(doc.note)
  if (raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (parsed.synthetic === true) return true
      if (typeof parsed.label === 'string') parts.push(parsed.label)
    } catch { /* loadDataSourceConfig already accepted the JSON */ }
  }
  const blob = parts.join('\n').toLowerCase()
  return blob.includes('synthetic') || blob.includes('合成')
}

function readMappings(repoFile: string): { rows: MappingRow[]; doc: Record<string, unknown> | null } {
  const file = readPath(repoFile)
  if (!existsSync(file)) throw new Error(`找不到映射文件：${file}`)
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`映射文件不是合法的 JSON：${file}（${error instanceof Error ? error.message : String(error)}）`)
  }
  const doc = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  const rows = Array.isArray(parsed) ? parsed : doc?.mappings
  if (!Array.isArray(rows)) throw new Error(`映射文件没有 mappings：${file}`)
  return { rows: rows as MappingRow[], doc }
}

function withLabel(cfg: DataSourceConfig, synthetic: boolean): DataSourceConfig {
  let label = cfg.label ?? cfg.id
  if (synthetic && cfg.path && label === basename(cfg.path)) label = '合成数仓'
  return { ...cfg, label }
}

function resolveSqlitePath(cfg: DataSourceConfig, repoRoot: string): DataSourceConfig {
  if (cfg.driver !== 'sqlite' || !cfg.path || isAbsolute(cfg.path)) return cfg
  return { ...cfg, path: resolveFile(cfg.path, repoRoot) }
}

/**
 * Open the warehouse named by the environment, or null when DSA_DATASOURCE is unset.
 * The same env and repo reuse one connection. Call `resetWarehouseCache` between tests.
 */
export async function openWarehouseFromEnv(env: Record<string, string | undefined>, repoRoot: string): Promise<Warehouse | null> {
  const raw = env.DSA_DATASOURCE
  if (raw === undefined || raw.trim() === '') return null
  const key = `${raw}\0${env.DSA_MAPPINGS ?? ''}\0${repoRoot}`
  if (cache?.key === key) return cache.warehouse
  if (opening) {
    await opening
    if (cache?.key === key) return cache.warehouse
  }
  const work = openWarehouseNow(env, repoRoot, raw, key)
  opening = work
  try {
    return await work
  } finally {
    if (opening === work) opening = null
  }
}

async function openWarehouseNow(env: Record<string, string | undefined>, repoRoot: string, raw: string, key: string): Promise<Warehouse | null> {
  await closeWarehouse()
  const sdk = await loadSdk(repoRoot)
  const loaded = sdk.loadDataSourceConfig(env)
  if (!loaded) return null
  const cfg = resolveSqlitePath(loaded, repoRoot)
  const mappingsPath = mappingsPathFor(cfg, env, repoRoot, raw)
  const { rows, doc } = readMappings(mappingsPath)
  const synthetic = markedSynthetic(cfg, mappingsPath, raw, doc)
  const opened = withLabel(cfg, synthetic)
  const ds = sdk.openDataSource(opened)
  const warehouse: Warehouse = {
    id: opened.id, label: ds.label, synthetic, dialect: dialectOf(ds), origin: 'env', ds, mappings: rows, mappingsPath,
    ...(opened.driver === 'sqlite' && opened.path ? { path: opened.path } : {}),
    buildCityInput: opts => sdk.buildCityInput(opts), measureSql: row => sdk.measureSql(row), inputs: new Map(),
  }
  cache = { key, warehouse }
  return warehouse
}

function dialectOf(ds: DataSource): 'sqlite' | 'postgres' {
  return (ds as { dialect?: string }).dialect === 'postgres' ? 'postgres' : 'sqlite'
}

/** The 数据源 page's list, set by the tools plugin. Null (tests, no plugin) keeps the startup source as the only one. */
let registry: DataSourceRegistry | null = null

/** Point activeWarehouse at the page's list (null clears it). */
export function useRegistry(next: DataSourceRegistry | null): void {
  registry = next
}

/** Connection settings of a page source, with its password; never logged or stored. */
export function postgresConfig(source: StoredSource, password: string | undefined): DataSourceConfig {
  return {
    id: source.id, driver: 'postgres', label: source.label,
    host: source.host, port: source.port, database: source.database, user: source.user,
    schema: source.schema, ssl: source.ssl, ...(password !== undefined ? { password } : {}),
  } as DataSourceConfig
}

/** Open a page source (the primary one). The same source at the same revision reuses one connection. */
async function openPageSource(source: StoredSource, password: string | undefined, revision: number, repoRoot: string): Promise<Warehouse> {
  const key = `page\0${source.id}\0${source.updatedAt}\0${revision}\0${repoRoot}`
  if (cache?.key === key) return cache.warehouse
  if (opening) {
    await opening
    if (cache?.key === key) return cache.warehouse
  }
  const work = (async () => {
    await closeWarehouse()
    const sdk = await loadSdk(repoRoot)
    const mappingsPath = resolveFile(source.mappings, repoRoot)
    const { rows, doc } = readMappings(mappingsPath)
    const cfg = postgresConfig(source, password)
    const synthetic = markedSynthetic(cfg, mappingsPath, '', doc)
    const ds = sdk.openDataSource(cfg)
    const warehouse: Warehouse = {
      id: source.id, label: source.label, synthetic, dialect: dialectOf(ds), origin: 'page', ds, mappings: rows, mappingsPath,
      buildCityInput: opts => sdk.buildCityInput(opts), measureSql: row => sdk.measureSql(row), inputs: new Map(),
    }
    cache = { key, warehouse }
    return warehouse
  })()
  opening = work
  try {
    return await work
  } finally {
    if (opening === work) opening = null
  }
}

/**
 * Warehouse for a tool call: the primary source of the 数据源 page, else the startup source (DSA_DATASOURCE), else none.
 * An injected `warehouse` (including null) wins, so tests do not leak DSA_DATASOURCE into each other.
 * A primary source that cannot be opened is an error; nothing falls back to another source or the sample city.
 */
export async function activeWarehouse(
  svc: { warehouse?: Warehouse | null; proposalService?: { repoRoot: string }; sourceRegistry?: DataSourceRegistry | null },
  env: Record<string, string | undefined> = process.env,
): Promise<WarehouseLookup> {
  if (svc.warehouse !== undefined) return { warehouse: svc.warehouse }
  const list = svc.sourceRegistry !== undefined ? svc.sourceRegistry : registry
  const root = svc.proposalService?.repoRoot
  try {
    const primary = list ? list.primary() : null
    if (primary?.kind === 'page') {
      if (!root) return { warehouse: null, error: '没有数据仓库根目录，不能打开主数据库' }
      return { warehouse: await openPageSource(primary.source, await list!.password(primary.source.id), list!.revision, root) }
    }
    if (list && !primary) return { warehouse: null }
  } catch (error) {
    return { warehouse: null, error: `主数据库打不开：${error instanceof Error ? error.message : String(error)}` }
  }
  if (env.DSA_DATASOURCE === undefined || env.DSA_DATASOURCE.trim() === '') return { warehouse: null }
  if (!root) return { warehouse: null, error: '没有数据仓库根目录，不能打开 DSA_DATASOURCE' }
  try {
    return { warehouse: await openWarehouseFromEnv(env, root) }
  } catch (error) {
    return { warehouse: null, error: error instanceof Error ? error.message : String(error) }
  }
}

/** The startup source as the 数据源 page lists it, or null when DSA_DATASOURCE is unset or unreadable. */
export function envSource(env: Record<string, string | undefined>, repoRoot: string): EnvSource | null {
  const raw = env.DSA_DATASOURCE?.trim()
  if (!raw) return null
  let cfg: DataSourceConfig
  if (raw.startsWith('sqlite:')) cfg = { id: 'ds-sqlite', driver: 'sqlite', path: raw.slice('sqlite:'.length), label: basename(raw.slice('sqlite:'.length)) }
  else if (raw.startsWith('{')) {
    try { cfg = JSON.parse(raw) as DataSourceConfig } catch { return null }
  } else {
    try { cfg = JSON.parse(readFileSync(resolveFile(raw, repoRoot), 'utf8')) as DataSourceConfig } catch { return null }
  }
  const mappingsPath = mappingsPathFor(cfg, env, repoRoot, raw)
  let doc: Record<string, unknown> | null = null
  try { doc = readMappings(mappingsPath).doc } catch { /* listed anyway; opening reports the error */ }
  const synthetic = markedSynthetic(cfg, mappingsPath, raw, doc)
  const label = withLabel(cfg, synthetic).label ?? cfg.id
  const rel = mappingsPath.startsWith(repoRoot + '/') ? mappingsPath.slice(repoRoot.length + 1) : mappingsPath
  return { label: `${label}（启动参数）`, driver: cfg.driver === 'postgres' ? 'postgres' : 'sqlite', path: cfg.path ?? '', mappings: rel }
}

function safeMessage(error: unknown, password: string | undefined): string {
  let message = error instanceof Error ? error.message : String(error)
  if (password) message = message.split(password).join('***')
  return message
}

/**
 * Test connections and list tables for the 数据源 page. Each call opens its own connection and closes it,
 * so testing never disturbs the primary source in use.
 */
export function sourceProbe(repoRoot: string, env: Record<string, string | undefined> = process.env): SourceProbe {
  const open = async (source: StoredSource | EnvSource, password: string | undefined): Promise<DataSource> => {
    const sdk = await loadSdk(repoRoot)
    if ('id' in source) return sdk.openDataSource(postgresConfig(source, password))
    const loaded = sdk.loadDataSourceConfig(env)
    if (!loaded) throw new Error('这次启动没有设置 DSA_DATASOURCE')
    return sdk.openDataSource(resolveSqlitePath(loaded, repoRoot))
  }
  return {
    async test(source, password) {
      const started = Date.now()
      const dialect = 'id' in source ? 'postgres' : source.driver
      let ds: DataSource | null = null
      try {
        ds = await open(source, password)
        const probe = dialect === 'postgres' ? 'select version() as v' : 'select sqlite_version() as v'
        const version = String((await ds.query(probe, {}, { maxRows: 1, timeoutMs: 10_000 })).rows[0]?.v ?? '')
        const tables = (await ds.tables()).length
        const short = dialect === 'postgres' ? version.split(' ').slice(0, 2).join(' ') : `SQLite ${version}`
        return { ok: true, message: `连接成功：${short}，${tables} 张表`, elapsedMs: Date.now() - started, dialect, version: short, tables }
      } catch (error) {
        return { ok: false, message: `连接失败：${safeMessage(error, password)}`, elapsedMs: Date.now() - started, dialect }
      } finally {
        await ds?.close().catch(() => undefined)
      }
    },
    async tables(source, password) {
      let ds: DataSource | null = null
      try {
        ds = await open(source, password)
        const out: DataSourceTable[] = []
        for (const table of (await ds.tables()).slice(0, 300)) {
          const columns = await ds.describe(table.name)
          out.push({ name: table.name, columns, rows: table.rows, ...((table as { rowsEstimated?: boolean }).rowsEstimated ? { rowsEstimated: true } : {}) })
        }
        return out
      } catch (error) {
        throw new Error(safeMessage(error, password))
      } finally {
        await ds?.close().catch(() => undefined)
      }
    },
  }
}


/** A fetched city input is reused this long by conversation tools (docs/foundation-plan.md F1.2, decision 3). */
export const INPUT_TTL_MS = 10 * 60_000
interface FreshScope { after: number; done: Set<string> }
const freshScope = new AsyncLocalStorage<FreshScope>()

/**
 * Run work that must read the source again (重新计算, 按原条件重算, a board refresh): city inputs fetched before the
 * work started are not reused; fetches made inside it are shared, so one rerun reads each city once.
 */
export function withFreshData<T>(work: () => Promise<T>, now: number = Date.now()): Promise<T> {
  return freshScope.run({ after: now, done: new Set() }, work)
}

/**
 * Fetch one version's city-month input, reusing a fetch for the same version and period made in the last
 * INPUT_TTL_MS. Inside `withFreshData`, or with `freshAfter`, only a fetch still in flight or started after that time
 * is reused.
 * A version over several cities (e.g. 中山、珠海) reads each city and joins the stations.
 */
export function cityInputFor(
  wh: Warehouse, doc: unknown, entry: { versionId: string; period: string; scope: { values: string[] } }, range?: DateRange | null,
  options: { freshAfter?: number; now?: number } = {},
): Promise<CityBuild> {
  const cities = entry.scope.values.length ? entry.scope.values : ['']
  const key = `${entry.versionId}\0${cities.join('、')}\0${entry.period}${range ? `\0${range.from}..${range.to}` : ''}`
  const now = options.now ?? Date.now()
  const scope = freshScope.getStore()
  const freshAfter = options.freshAfter ?? (scope && !scope.done.has(key) ? scope.after : undefined)
  const hit = wh.inputs.get(key)
  // a fresh read reuses only a fetch still in flight (several widgets refreshing at once) or one started after the request
  const stale = hit !== undefined && (now - hit.startedAt > INPUT_TTL_MS || (freshAfter !== undefined && hit.settled === true && hit.startedAt < freshAfter))
  scope?.done.add(key)
  if (hit && !stale) return hit.build
  const one = (city: string) => wh.buildCityInput({
    ds: wh.ds, mappings: wh.mappings, lib: doc, city, period: entry.period, versionId: entry.versionId, synthetic: wh.synthetic,
    ...(range ? { range } : {}),
  })
  const fetchedAt = new Date(now).toISOString()
  const pending = Promise.all(cities.map(one)).then((parts): CityBuild => {
    if (parts.length === 1) return { ...parts[0]!, fetchedAt }
    const [first] = parts
    const stations = parts.flatMap(p => p.input.stations as Array<{ id: string }>).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const report: BuildReport = {
      ...first!.report,
      stations: stations.length,
      params: parts.reduce((n, p) => n + p.report.params, 0),
      queries: parts.reduce((n, p) => n + p.report.queries, 0),
      missing: parts.flatMap(p => p.report.missing),
      previousMissing: parts.flatMap(p => p.report.previousMissing),
      invalid: parts.flatMap(p => p.report.invalid),
      ...(parts.some(p => p.report.notDaily?.length) ? { notDaily: [...new Set(parts.flatMap(p => p.report.notDaily ?? []))] } : {}),
      days: {
        badWeather: parts.reduce((n, p) => n + (p.report.days?.badWeather ?? 0), 0),
        peakBadOrderShare: parts.reduce((n, p) => n + (p.report.days?.peakBadOrderShare ?? 0), 0),
      },
      elapsedMs: parts.reduce((n, p) => n + p.report.elapsedMs, 0),
      measures: first!.report.measures.map((m, i) => ({ ...m, nulls: parts.reduce((n, p) => n + (p.report.measures[i]?.nulls ?? 0), 0) })),
    }
    return { input: { ...first!.input, stations }, report, fetchedAt }
  }).then(result => {
    const current = wh.inputs.get(key)
    if (current?.build === pending) current.settled = true
    return result
  }, error => {
    if (wh.inputs.get(key)?.build === pending) wh.inputs.delete(key)
    throw error
  })
  wh.inputs.set(key, { startedAt: now, build: pending })
  return pending
}

/** compute() options naming the fetch a build came from, so the run records its time and missing mappings. */
export function fetchOf(built: CityBuild): { fetch: { fetchedAt: string; unmapped: string[] } } | undefined {
  return built.fetchedAt ? { fetch: { fetchedAt: built.fetchedAt, unmapped: unmappedOf(built.report) } } : undefined
}

/** Measures the fetch had no mapping for (ids), from a build report. */
export function unmappedOf(report: BuildReport | null | undefined): string[] {
  return (report?.measures ?? []).filter(m => !m.mapped).map(m => m.id)
}

/** Drop the env-opened connection. Injected sources are the caller's to close. */
export async function closeWarehouse(): Promise<void> {
  const current = cache
  cache = null
  if (current) await current.warehouse.ds.close().catch(() => undefined)
}

/** Test helper: close and forget the env cache so the next call reads process.env again. */
export async function resetWarehouseCache(): Promise<void> {
  await closeWarehouse()
}
