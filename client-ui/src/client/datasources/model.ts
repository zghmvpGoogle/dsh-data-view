/**
 * Pure helpers for the 数据源 page: form ↔ input, validation, and the Chinese
 * display text the page shows as-is. No React, no storage, no logging — a
 * password stays in the form object until the page sends it to the Remote.
 */
import type { DataSourceEntry, DataSourceInput, DataSourceList, DataSourceSsl } from '@dsa/library-host/src/types.ts'
import { errorText } from '../parts/error-text.ts'

export type { DataSourceEntry, DataSourceInput, DataSourceList, DataSourceSsl }

/** PostgreSQL default port. */
export const DEFAULT_PORT = 5432

/** PostgreSQL default schema. */
export const DEFAULT_SCHEMA = 'public'

/** Shared mapping file still offered in the dropdown. A new connection does not start here. */
export const DEFAULT_MAPPINGS = 'data/library/mappings.json'

/** Dropdown label for an empty mapping path: the host creates data/library/mappings/<id>.json. */
export const OWN_MAPPINGS_LABEL = '新建：这个数据源自己的映射文件'

/** SSL modes the form and the Host accept. */
export const SSL_VALUES: readonly DataSourceSsl[] = ['disable', 'require', 'verify-full']

/** Fields the form can flag. Password is never a validation field: empty means "leave it". */
export type FormField = 'label' | 'host' | 'port' | 'database' | 'user' | 'schema' | 'mappings' | 'ssl'

/** Controlled form. Port stays text so a bad value can be explained instead of coerced. */
export interface DataSourceForm {
  /** Saved page-source id. Empty when creating. */
  id: string
  label: string
  host: string
  port: string
  database: string
  user: string
  /** Never filled from the server. Empty means "do not change" when editing. */
  password: string
  clearPassword: boolean
  schema: string
  ssl: DataSourceSsl
  mappings: string
}

/** Whether an action is allowed, and the Chinese reason when it is not. */
export interface Gate {
  allowed: boolean
  /** Empty when `allowed` is true. */
  reason: string
}

/** Chinese lines the card shows for one connection. */
export interface SourceDisplay {
  address: string
  driver: string
  ssl: string
  origin: string
  originNote: string
  password: string
  user: string
  schema: string
  mappings: string
}

/**
 * An empty create form. Port, schema, and SSL start at the defaults. The mapping file
 * starts empty so the host creates one for this data source. The dropdown still offers existing files.
 * @returns the blank form.
 */
export function blankForm(): DataSourceForm {
  return {
    id: '',
    label: '',
    host: '',
    port: String(DEFAULT_PORT),
    database: '',
    user: '',
    password: '',
    clearPassword: false,
    schema: DEFAULT_SCHEMA,
    ssl: 'disable',
    mappings: '',
  }
}

/**
 * Edit form for a saved connection. The password field starts empty so a saved
 * password is never copied into the page.
 * @param entry - the connection being edited.
 * @returns the form.
 */
export function formFromEntry(entry: DataSourceEntry): DataSourceForm {
  return {
    id: entry.id,
    label: entry.label,
    host: entry.host,
    port: String(entry.port > 0 ? entry.port : DEFAULT_PORT),
    database: entry.database,
    user: entry.user,
    password: '',
    clearPassword: false,
    schema: entry.schema.trim() || DEFAULT_SCHEMA,
    ssl: entry.ssl,
    mappings: entry.mappings.trim(),
  }
}

/**
 * Parse a port field. Blank, non-digits, and values outside 1–65535 are null.
 * @param text - the field text.
 * @returns the integer, or null.
 */
export function portNumber(text: string): number | null {
  const trimmed = text.trim()
  if (!/^[0-9]+$/.test(trimmed) || trimmed.length > 5) return null
  const value = Number(trimmed)
  if (!Number.isInteger(value) || value < 1 || value > 65535) return null
  return value
}

/** Whether `value` is an SSL mode the Host accepts. */
export function isSsl(value: string): value is DataSourceSsl {
  return (SSL_VALUES as readonly string[]).includes(value)
}

/**
 * Build the Remote input. An empty password is omitted (editing keeps the saved
 * one). `clearPassword` is sent only when the box is checked and no new password
 * was typed. Editing includes the id. A valid port is sent as an integer.
 * Callers validate first; an invalid port is omitted rather than sent as NaN.
 * @param form - the current form.
 * @returns the input.
 */
export function toDataSourceInput(form: DataSourceForm): DataSourceInput {
  const port = portNumber(form.port)
  const id = form.id.trim()
  return {
    label: form.label.trim(),
    host: form.host.trim(),
    database: form.database.trim(),
    user: form.user.trim(),
    schema: form.schema.trim() || DEFAULT_SCHEMA,
    ssl: isSsl(form.ssl) ? form.ssl : 'disable',
    mappings: form.mappings.trim(),
    ...(port !== null ? { port } : {}),
    ...(id !== '' ? { id } : {}),
    ...(form.password !== '' ? { password: form.password } : {}),
    ...(form.password === '' && form.clearPassword ? { clearPassword: true } : {}),
  }
}

/**
 * Field → Chinese error. Empty means the form can be submitted.
 * Name, host, database, and user are required. Port must be an integer 1–65535.
 * Length limits match the Host so a round trip is not the first time the user hears them.
 * @param form - the current form.
 * @param others - existing connections; a duplicate name is an error when this list is passed.
 * @returns the errors.
 */
export function validateForm(form: DataSourceForm, others: readonly Pick<DataSourceEntry, 'id' | 'label'>[] = []): Partial<Record<FormField, string>> {
  const errors: Partial<Record<FormField, string>> = {}
  const label = form.label.trim()
  const host = form.host.trim()
  const database = form.database.trim()
  const user = form.user.trim()
  const schema = form.schema.trim()
  const mappings = form.mappings.trim()
  if (!label) errors.label = '名称不能为空'
  else if (label.length > 60) errors.label = '名称太长（最多 60 个字符）'
  else if (others.some(other => other.id !== form.id.trim() && other.label.trim() === label)) errors.label = `已有名为「${label}」的数据源`
  if (!host) errors.host = '主机不能为空'
  else if (host.length > 200) errors.host = '主机太长（最多 200 个字符）'
  if (!database) errors.database = '数据库名不能为空'
  else if (database.length > 63) errors.database = '数据库名太长（最多 63 个字符）'
  if (!user) errors.user = '用户名不能为空'
  else if (user.length > 63) errors.user = '用户名太长（最多 63 个字符）'
  if (!form.port.trim()) errors.port = '端口不能为空'
  else if (portNumber(form.port) === null) errors.port = '端口要是 1–65535 的整数'
  if (schema.length > 63) errors.schema = 'schema 太长（最多 63 个字符）'
  if (mappings.length > 200) errors.mappings = '映射文件太长（最多 200 个字符）'
  if (!isSsl(form.ssl)) errors.ssl = 'SSL 只能是不加密、require 或 verify-full'
  return errors
}

/**
 * Connection address. PostgreSQL is `host:port/database`. A file source (no host) is the path.
 * @param entry - host, port, and database (or file path).
 * @returns the address.
 */
export function addressOf(entry: Pick<DataSourceEntry, 'host' | 'port' | 'database'>): string {
  const host = entry.host.trim()
  if (host === '') return entry.database
  return `${host}:${entry.port}/${entry.database}`
}

/**
 * SSL in Chinese.
 * @param ssl - the stored mode.
 * @returns the label.
 */
export function sslText(ssl: DataSourceSsl): string {
  switch (ssl) {
    case 'disable': return '不加密'
    case 'require': return '要求加密'
    case 'verify-full': return '加密并校验证书'
    default: {
      const unexpected: never = ssl
      return unexpected
    }
  }
}

/**
 * Where the connection was added, as a short label.
 * @param origin - `page` or `env`.
 * @returns 页面添加 or 启动参数.
 */
export function originLabel(origin: DataSourceEntry['origin']): string {
  return origin === 'env' ? '启动参数' : '页面添加'
}

/**
 * Why that origin matters. The startup source cannot be edited or removed here.
 * @param origin - `page` or `env`.
 * @returns the explanation.
 */
export function originNote(origin: DataSourceEntry['origin']): string {
  return origin === 'env'
    ? '由启动参数配置，不能编辑或删除；可以设为主数据库、测试连接和浏览表'
    : '在这个页面添加'
}

/**
 * Driver name shown on the card.
 * @param driver - postgres or sqlite.
 * @returns PostgreSQL or SQLite.
 */
export function driverText(driver: DataSourceEntry['driver']): string {
  return driver === 'sqlite' ? 'SQLite' : 'PostgreSQL'
}

/**
 * Whether a password is saved. The startup source keeps its password outside this page.
 * @param entry - origin and the saved-password flag.
 * @returns the Chinese status.
 */
export function passwordText(entry: Pick<DataSourceEntry, 'origin' | 'password'>): string {
  if (entry.origin === 'env') return '随启动参数提供，页面不显示'
  return entry.password ? '已保存' : '未保存'
}

/**
 * Every display line of one card.
 * @param entry - the connection.
 * @returns the lines.
 */
export function sourceDisplay(entry: DataSourceEntry): SourceDisplay {
  return {
    address: addressOf(entry),
    driver: driverText(entry.driver),
    ssl: sslText(entry.ssl),
    origin: originLabel(entry.origin),
    originNote: originNote(entry.origin),
    password: passwordText(entry),
    user: entry.user.trim() || '—',
    schema: entry.schema.trim() || '—',
    mappings: entry.mappings.trim() || OWN_MAPPINGS_LABEL,
  }
}

/**
 * Page sources can be edited. The startup source cannot.
 * @param entry - the connection.
 * @returns whether the edit action exists.
 */
export function canEdit(entry: Pick<DataSourceEntry, 'origin'>): boolean {
  return entry.origin !== 'env'
}

/**
 * Whether this connection can be removed. The startup source never can. The
 * primary connection cannot while another source (including the startup source) exists.
 * @param entry - the connection.
 * @param sources - the full list, including this one.
 * @returns the gate and the reason.
 */
export function removeState(entry: Pick<DataSourceEntry, 'id' | 'origin' | 'primary'>, sources: readonly Pick<DataSourceEntry, 'id'>[]): Gate {
  if (entry.origin === 'env') return { allowed: false, reason: '启动参数配置的数据源不能删除' }
  const others = sources.filter(source => source.id !== entry.id).length
  if (entry.primary && others > 0) return { allowed: false, reason: '主数据库在还有别的数据源时不能删除，请先把别的数据源设为主数据库' }
  return { allowed: true, reason: '' }
}

/**
 * One sentence naming the database every new read uses, or that analysis is on the sample city.
 * @param list - the page list.
 * @returns the summary.
 */
export function primarySummary(list: Pick<DataSourceList, 'sources' | 'primary'>): string {
  const entry = list.primary === null ? undefined : list.sources.find(source => source.id === list.primary)
  if (!entry) return '当前没有主数据库，分析读的是样例数据。'
  // the address is on the card below (地址), not in this sentence (ui-guidelines 6.2: no paths in body text)
  return `当前主数据库是「${entry.label}」。新的计算、诊断、查询都读这个库。`
}

/**
 * What saving a new connection will do to the primary flag. Null when editing.
 * @param sources - the current list.
 * @param editing - true when the form edits a saved connection.
 * @returns the hint, or null.
 */
export function becomePrimaryHint(sources: readonly Pick<DataSourceEntry, 'origin'>[], editing: boolean): string | null {
  if (editing) return null
  if (sources.some(source => source.origin === 'page')) return '保存后不会自动成为主数据库。要切换，请使用「设为主数据库」。'
  if (sources.some(source => source.origin === 'env')) return '这是第一个在页面添加的连接。若启动参数数据源没有被设为主数据库，保存后它会自动成为主数据库。'
  return '这是第一个数据源，保存后会自动成为主数据库。'
}

/**
 * Confirmation before switching the primary database.
 * @param label - the connection that would become primary.
 * @returns the sentence.
 */
export function switchConfirm(label: string): string {
  return `切换后新的计算、诊断、查询都读「${label}」`
}

/**
 * Confirmation before removing a page source.
 * @param entry - the connection.
 * @param sources - the full list.
 * @returns the sentence.
 */
export function removeConfirm(entry: Pick<DataSourceEntry, 'id' | 'label'>, sources: readonly Pick<DataSourceEntry, 'id'>[]): string {
  const others = sources.some(source => source.id !== entry.id)
  if (!others) return `确定删除「${entry.label}」？删除后没有主数据库，分析将改读样例数据。`
  return `确定删除「${entry.label}」？已保存的密码会一起清除。`
}

/**
 * Success names the server version and table count; failure is the Host's reason.
 * @param result - a connection test.
 * @returns the line shown beside the button.
 */
export function testResultText(result: { ok: boolean; message: string; version?: string | undefined; tables?: number | undefined }): string {
  if (!result.ok) return errorText(result.message, '连接失败')
  const bits: string[] = []
  if (result.version?.trim()) bits.push(result.version.trim())
  if (typeof result.tables === 'number') bits.push(`${result.tables} 张表`)
  if (bits.length === 0) return result.message.trim() || '连接成功'
  return `连接成功：${bits.join('，')}`
}

/**
 * Row count. An estimate is marked 约.
 * @param table - table metadata.
 * @returns the count line.
 */
export function rowsText(table: { rows: number; rowsEstimated?: boolean | undefined }): string {
  return table.rowsEstimated ? `约 ${table.rows} 行` : `${table.rows} 行`
}

/**
 * Mapping files for the dropdown. The shared file is always offered, then the Host
 * list, then the value already saved on this connection. Creating also offers an
 * empty value first: the host makes a file for that data source.
 * @param files - `mappingFiles` from the list.
 * @param current - the form's current value.
 * @param creating - true on the new-connection form.
 * @returns unique paths. Empty string, when present, is the own-file choice.
 */
export function mappingChoices(files: readonly string[], current = '', creating = false): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const add = (value: string) => {
    const text = value.trim()
    if (text === '' || seen.has(text)) return
    seen.add(text)
    out.push(text)
  }
  if (creating || current.trim() === '') {
    out.push('')
    seen.add('')
  }
  add(DEFAULT_MAPPINGS)
  for (const file of files) add(file)
  add(current)
  return out
}

/**
 * Primary connection first, then name order, so the conclusion is the first card.
 * @param sources - the list.
 * @returns a new array.
 */
export function orderedSources<T extends Pick<DataSourceEntry, 'primary' | 'label'>>(sources: readonly T[]): T[] {
  return [...sources].sort((a, b) => Number(b.primary) - Number(a.primary) || a.label.localeCompare(b.label, 'zh'))
}

/**
 * A message safe to show. Objects are not serialized: a thrown input must not
 * print a password.
 * @param error - a rejection or a thrown value.
 * @returns the text.
 */
export function messageOf(error: unknown): string {
  return errorText(error, '操作失败，请重试')
}

/**
 * The primary source's mapping progress (docs/foundation-plan.md F1.3): station list mapped or not, measures mapped
 * and verified. `needsWork` asks the card for 去建映射.
 * @param mappings - `dataSource().mappings` of the primary source.
 * @param libraryMeasures - measures the selected library version has, when known.
 */
export function mappingProgress(mappings: { measures: number; verified: number; entity?: boolean; measureIds?: readonly { id: string; verified: boolean }[] } | null | undefined, libraryMeasures?: number): { text: string; needsWork: boolean } | null {
  if (!mappings) return null
  // `verified` counts every verified row (station list, parameters too); count measures by id, as the overview does
  const byId = new Map<string, boolean>()
  for (const row of mappings.measureIds ?? []) byId.set(row.id, (byId.get(row.id) ?? false) || row.verified)
  const measures = mappings.measureIds ? byId.size : mappings.measures
  const verifiedCount = mappings.measureIds ? [...byId.values()].filter(Boolean).length : Math.min(mappings.verified, mappings.measures)
  const station = mappings.entity === false ? '站点映射未建' : mappings.entity === true ? '站点映射已建' : ''
  const of = libraryMeasures ? `${measures}/${libraryMeasures}` : `${measures} 个`
  const verified = measures > 0 ? `（已验证 ${verifiedCount} 个）` : ''
  const text = [station, `度量映射 ${of}${verified}`].filter(Boolean).join(' · ')
  const needsWork = mappings.entity === false || measures === 0 || (libraryMeasures !== undefined && measures < libraryMeasures)
  return { text, needsWork }
}
