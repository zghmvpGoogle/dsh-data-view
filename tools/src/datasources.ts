// The 数据源 page's connections: a list kept in $DSH_HOME/dsa/datasources.json (no passwords) with exactly one primary
// whenever any exists, passwords in the dsh credential store. Every read the tools make goes to the primary source
// (see activeWarehouse). The startup source (DSA_DATASOURCE) is listed as a read-only entry with id `env`.
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  DataSourceEntry, DataSourceInput, DataSourceList, DataSourceManager, DataSourceSsl, DataSourceTable, DataSourceTest,
} from '@dsa/library-host/client'
import { existsInRepo, listRepoDir, writePath } from './state.ts'

/** Id of the startup source in the list. */
export const ENV_SOURCE_ID = 'env'

const SSL: readonly DataSourceSsl[] = ['disable', 'require', 'verify-full']
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const DEFAULT_MAPPINGS = 'data/library/mappings.json'
/** Where a connection made on the page keeps its own field mappings. */
const OWN_MAPPINGS_DIR = 'data/library/mappings'

/** A page connection as stored: everything but the password. */
export interface StoredSource {
  id: string
  label: string
  driver: 'postgres'
  host: string
  port: number
  database: string
  user: string
  schema: string
  ssl: DataSourceSsl
  mappings: string
  createdAt: string
  updatedAt: string
}

interface ListFile {
  format: 'dsa-datasources/1'
  /** The primary source's id; `env` names the startup source. Null only while the list is empty. */
  primary: string | null
  sources: StoredSource[]
}

/** Where passwords live. The tools plugin backs it with ctx.credentials; tests use a map. */
export interface SecretStore {
  has(id: string): Promise<boolean>
  get(id: string): Promise<string | undefined>
  set(id: string, value: string): Promise<void>
  unset(id: string): Promise<void>
}

/** The startup source as the page shows it. */
export interface EnvSource {
  label: string
  driver: 'postgres' | 'sqlite'
  path: string
  mappings: string
}

/** Opens a connection to test it or list its tables; the warehouse module supplies the real one. */
export interface SourceProbe {
  test(source: StoredSource | EnvSource, password: string | undefined): Promise<DataSourceTest>
  tables(source: StoredSource | EnvSource, password: string | undefined): Promise<DataSourceTable[]>
}

/** In-memory secrets for tests and for a host without the credential store (saving a password then fails). */
export function memorySecrets(): SecretStore {
  const values = new Map<string, string>()
  return {
    has: async id => values.has(id),
    get: async id => values.get(id),
    set: async (id, value) => { values.set(id, value) },
    unset: async id => { values.delete(id) },
  }
}

/** Shape of `ctx.credentials` this module uses (records keyed `<scope>/<id>`). */
export interface CredentialRecords {
  readRecord(key: string): Promise<{ kind: string; payload?: unknown } | undefined>
  describeRecord(key: string): Promise<{ configured: boolean }>
  modifyRecord(key: string, mutate: (current: unknown) => Promise<{ kind: 'grant'; payload: unknown } | undefined>): Promise<unknown>
  deleteRecord(key: string): Promise<void>
}

/**
 * Secrets in the dsh credential store: record `dsa-tools/datasource-<id>`, a grant whose payload is `{ password }`.
 * @param credentials - `ctx.credentials`.
 */
export function credentialSecrets(credentials: CredentialRecords): SecretStore {
  const key = (id: string) => `dsa-tools/datasource-${id}`
  return {
    has: async id => (await credentials.describeRecord(key(id))).configured,
    async get(id) {
      const record = await credentials.readRecord(key(id))
      const payload = record?.kind === 'grant' ? record.payload as { password?: unknown } | undefined : undefined
      return typeof payload?.password === 'string' ? payload.password : undefined
    },
    async set(id, value) {
      await credentials.modifyRecord(key(id), async () => ({ kind: 'grant', payload: { password: value } }))
    },
    unset: async id => credentials.deleteRecord(key(id)),
  }
}

/** The list file: DSA_DATASOURCES_FILE, else $DSH_HOME/dsa/datasources.json (DSH_HOME defaults to ~/.dsh). */
export function listFilePath(env: Record<string, string | undefined> = process.env): string {
  const given = env.DSA_DATASOURCES_FILE?.trim()
  if (given) return resolve(given)
  return join(env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'dsa', 'datasources.json')
}

function text(value: unknown, name: string, { required = true, max = 200 } = {}): string {
  if (value === undefined || value === null) {
    if (required) throw new Error(`缺少${name}`)
    return ''
  }
  if (typeof value !== 'string') throw new Error(`${name}必须是文字`)
  const out = value.trim()
  if (required && !out) throw new Error(`${name}不能为空`)
  if (out.length > max) throw new Error(`${name}太长（最多 ${max} 个字符）`)
  return out
}

export class DataSourceRegistry implements DataSourceManager {
  private readonly file: string
  private readonly repoRoot: string
  private readonly secretsOf: () => SecretStore | null
  private readonly env: () => EnvSource | null
  private readonly probe: SourceProbe
  private readonly clock: () => Date
  /** Bumped on every change, so the warehouse cache reopens the primary source. */
  revision = 0

  constructor(opts: { file: string; repoRoot: string; secrets: SecretStore | null | (() => SecretStore | null); env: () => EnvSource | null; probe: SourceProbe; now?: () => Date }) {
    this.file = opts.file
    this.repoRoot = opts.repoRoot
    const secrets = opts.secrets
    this.secretsOf = typeof secrets === 'function' ? secrets : () => secrets
    this.env = opts.env
    this.probe = opts.probe
    this.clock = opts.now ?? (() => new Date())
  }

  private read(): ListFile {
    if (!existsSync(this.file)) return { format: 'dsa-datasources/1', primary: null, sources: [] }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch (error) {
      throw new Error(`数据源清单不是合法的 JSON：${this.file}（${error instanceof Error ? error.message : String(error)}）`)
    }
    const doc = parsed as Partial<ListFile> | null
    if (!doc || doc.format !== 'dsa-datasources/1' || !Array.isArray(doc.sources)) throw new Error(`数据源清单格式不对：${this.file}`)
    return { format: 'dsa-datasources/1', primary: typeof doc.primary === 'string' ? doc.primary : null, sources: doc.sources }
  }

  private write(doc: ListFile): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 })
    renameSync(tmp, this.file)
    try { chmodSync(this.file, 0o600) } catch { /* best effort on filesystems without modes */ }
    this.revision += 1
  }

  /**
   * The primary source id after the invariant: a stored primary that still exists wins; with page sources and no valid
   * primary, the first page source; with none, the startup source when configured.
   */
  private primaryOf(doc: ListFile): string | null {
    const env = this.env()
    if (doc.primary === ENV_SOURCE_ID && env) return ENV_SOURCE_ID
    if (doc.primary && doc.sources.some(s => s.id === doc.primary)) return doc.primary
    if (doc.sources.length) return doc.sources[0]!.id
    return env ? ENV_SOURCE_ID : null
  }

  /** The source every read goes to, or null for the sample city. A stored env primary without DSA_DATASOURCE is an error. */
  primary(): { kind: 'page'; source: StoredSource } | { kind: 'env'; source: EnvSource } | null {
    const doc = this.read()
    if (doc.primary === ENV_SOURCE_ID && !this.env() && doc.sources.length) {
      throw new Error('主数据库是启动参数数据源，但这次启动没有设置 DSA_DATASOURCE；请在数据源页面另设主数据库')
    }
    const id = this.primaryOf(doc)
    if (id === null) return null
    if (id === ENV_SOURCE_ID) return { kind: 'env', source: this.env()! }
    return { kind: 'page', source: doc.sources.find(s => s.id === id)! }
  }

  /** The credential store, looked up per call: the service may start after the tools. */
  private get secrets(): SecretStore | null {
    return this.secretsOf()
  }

  /** Password of a page source, from the credential store. */
  async password(id: string): Promise<string | undefined> {
    return this.secrets ? this.secrets.get(id) : undefined
  }

  private mappingFiles(): string[] {
    const out = new Set<string>([DEFAULT_MAPPINGS])
    for (const dir of ['data/library', OWN_MAPPINGS_DIR, 'fixtures/synthetic']) {
      for (const name of listRepoDir(join(this.repoRoot, dir))) if (/mappings.*\.json$/.test(name)) out.add(`${dir}/${name}`)
    }
    return [...out].sort()
  }

  /** Create the empty mapping file of a new connection and return its repository path. */
  private ownMappings(id: string, label: string): string {
    const rel = `${OWN_MAPPINGS_DIR}/${id}.json`
    const abs = join(this.repoRoot, rel)
    if (!existsInRepo(abs)) {
      const file = writePath(abs)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `${JSON.stringify({ connection: id, note: `数据源「${label}」的字段映射，在“度量与映射”页面或用 mapping_save 写入`, mappings: [] }, null, 2)}\n`)
    }
    return rel
  }

  private checkMappings(path: string): string {
    const abs = resolve(this.repoRoot, path)
    const rel = relative(this.repoRoot, abs)
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`映射文件要在数据仓库里：${path}`)
    if (!existsInRepo(abs)) throw new Error(`找不到映射文件：${path}`)
    return rel.split(sep).join('/')
  }

  private async view(source: StoredSource, primary: string | null): Promise<DataSourceEntry> {
    return {
      id: source.id, label: source.label, driver: 'postgres', origin: 'page',
      host: source.host, port: source.port, database: source.database, user: source.user, schema: source.schema, ssl: source.ssl,
      mappings: source.mappings, primary: source.id === primary,
      password: this.secrets ? await this.secrets.has(source.id) : false,
      createdAt: source.createdAt, updatedAt: source.updatedAt,
    }
  }

  async list(): Promise<DataSourceList> {
    const doc = this.read()
    const primary = this.primaryOf(doc)
    const sources = await Promise.all(doc.sources.map(s => this.view(s, primary)))
    const env = this.env()
    if (env) {
      sources.push({
        id: ENV_SOURCE_ID, label: env.label, driver: env.driver, origin: 'env',
        host: '', port: 0, database: env.path, user: '', schema: '', ssl: 'disable',
        mappings: env.mappings, primary: primary === ENV_SOURCE_ID, password: false,
      })
    }
    return { sources, primary, credentials: this.secrets !== null, mappingFiles: this.mappingFiles() }
  }

  private normalize(input: DataSourceInput, existing: StoredSource | undefined): Omit<StoredSource, 'id' | 'createdAt' | 'updatedAt'> {
    if (!input || typeof input !== 'object') throw new Error('数据源设置格式不对')
    const port = input.port ?? existing?.port ?? 5432
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口要是 1–65535 的整数')
    const ssl = input.ssl ?? existing?.ssl ?? 'disable'
    if (!SSL.includes(ssl)) throw new Error('SSL 只能是 disable、require 或 verify-full')
    const schema = text(input.schema, 'schema', { required: false, max: 63 }) || existing?.schema || 'public'
    return {
      label: text(input.label, '名称', { max: 60 }),
      driver: 'postgres',
      host: text(input.host, '主机'),
      port,
      database: text(input.database, '数据库名', { max: 63 }),
      user: text(input.user, '用户名', { max: 63 }),
      schema,
      ssl,
      // empty for a new connection: it gets its own file, data/library/mappings/<id>.json (made in save)
      mappings: (() => { const given = text(input.mappings, '映射文件', { required: false }); return given ? this.checkMappings(given) : existing?.mappings ?? '' })(),
    }
  }

  async save(input: DataSourceInput): Promise<DataSourceEntry> {
    const doc = this.read()
    const id = input?.id === undefined || input.id === '' ? undefined : text(input.id, 'id', { max: 40 })
    if (id === ENV_SOURCE_ID) throw new Error('启动参数数据源不能在页面上修改，请改启动参数 DSA_DATASOURCE')
    const existing = id ? doc.sources.find(s => s.id === id) : undefined
    if (id && !existing) throw new Error(`没有数据源 ${id}`)
    const fields = this.normalize(input, existing)
    if (doc.sources.some(s => s.id !== id && s.label === fields.label)) throw new Error(`已有名为「${fields.label}」的数据源`)
    const password = typeof input.password === 'string' && input.password !== '' ? input.password : undefined
    if ((password !== undefined || input.clearPassword) && !this.secrets) {
      throw new Error('没有加载 dsh 凭据服务，不能保存密码；请在 dsh 配置里加载 @deepseek-ai/dsh-credentials-local')
    }
    const now = this.clock().toISOString()
    let saved: StoredSource
    if (existing) {
      saved = { ...existing, ...fields, updatedAt: now }
      doc.sources = doc.sources.map(s => (s.id === saved.id ? saved : s))
    } else {
      let fresh = ''
      do fresh = `pg-${randomBytes(4).toString('hex')}`; while (doc.sources.some(s => s.id === fresh))
      if (!ID.test(fresh)) throw new Error('生成数据源 id 失败')
      saved = { id: fresh, ...fields, mappings: fields.mappings || this.ownMappings(fresh, fields.label), createdAt: now, updatedAt: now }
      doc.sources.push(saved)
      // the first page source is primary unless the startup source was chosen explicitly
      if (doc.primary !== ENV_SOURCE_ID && !doc.sources.some(s => s.id === doc.primary)) doc.primary = saved.id
    }
    if (password !== undefined) await this.secrets!.set(saved.id, password)
    else if (input.clearPassword) await this.secrets!.unset(saved.id)
    doc.primary = this.primaryOf(doc)
    this.write(doc)
    return this.view(saved, doc.primary)
  }

  async remove(id: string): Promise<DataSourceList> {
    if (id === ENV_SOURCE_ID) throw new Error('启动参数数据源不能在页面上删除，请改启动参数 DSA_DATASOURCE')
    const doc = this.read()
    const target = doc.sources.find(s => s.id === id)
    if (!target) throw new Error(`没有数据源 ${id}`)
    const primary = this.primaryOf(doc)
    const others = doc.sources.length - 1 + (this.env() ? 1 : 0)
    if (primary === id && others > 0) throw new Error(`「${target.label}」是主数据库，先把别的数据源设为主数据库再删除`)
    doc.sources = doc.sources.filter(s => s.id !== id)
    doc.primary = primary === id ? null : primary
    doc.primary = this.primaryOf(doc)
    this.write(doc)
    if (this.secrets) await this.secrets.unset(id)
    return this.list()
  }

  async setPrimary(id: string): Promise<DataSourceList> {
    const doc = this.read()
    if (id === ENV_SOURCE_ID) {
      if (!this.env()) throw new Error('这次启动没有设置 DSA_DATASOURCE，启动参数数据源不能设为主数据库')
    } else if (!doc.sources.some(s => s.id === id)) {
      throw new Error(`没有数据源 ${id}`)
    }
    doc.primary = id
    this.write(doc)
    return this.list()
  }

  private async target(given: string | DataSourceInput): Promise<{ source: StoredSource | EnvSource; password: string | undefined }> {
    if (typeof given === 'string') {
      if (given === ENV_SOURCE_ID) {
        const env = this.env()
        if (!env) throw new Error('这次启动没有设置 DSA_DATASOURCE')
        return { source: env, password: undefined }
      }
      const source = this.read().sources.find(s => s.id === given)
      if (!source) throw new Error(`没有数据源 ${given}`)
      return { source, password: await this.password(source.id) }
    }
    const existing = given?.id ? this.read().sources.find(s => s.id === given.id) : undefined
    const fields = this.normalize(given, existing)
    const now = this.clock().toISOString()
    const typed = typeof given.password === 'string' && given.password !== '' ? given.password : undefined
    const password = typed ?? (existing && !given.clearPassword ? await this.password(existing.id) : undefined)
    return { source: { id: existing?.id ?? 'unsaved', ...fields, createdAt: now, updatedAt: now }, password }
  }

  async test(given: string | DataSourceInput): Promise<DataSourceTest> {
    const { source, password } = await this.target(given)
    return this.probe.test(source, password)
  }

  async tables(id: string): Promise<DataSourceTable[]> {
    const { source, password } = await this.target(id)
    return this.probe.tables(source, password)
  }
}
