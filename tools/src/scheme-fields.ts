// scheme_build actions fields and bind: list the current source and write a binding file.
// Reads an assessment that is already in the library. Does not name any scheme content.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DataSource, MappingRow } from '@dsa/datasource'
import { loadSpecSdk } from './spec-sdk.ts'

export const NO_SOURCE = '没有接数据源，先在数据源页面接上'
export const NOT_SUBMITTED = '城市还没入库，先 submit'
export const NO_BINDINGS = '还没绑定数据，先用 scheme_build 的 fields、bind'

const SAMPLE_LIMIT = 8
const ENTITY_ROWS = 50
const TEXT_ROWS = 200

export interface ConnectedSource {
  id: string
  label: string
  synthetic: boolean
  ds: DataSource
  mappings: MappingRow[]
}

const BINDING_FORMAT = [
  '绑定表格式 dsa-bindings/1。一城一月一份，和计算说明放在同一目录。只写编号，不写读到的数据。',
  '计算说明里的每个对象属性、每个度量、每个外部下发的参数（origin 为 issued）、每个来自数据的事实（origin 为 data）都要出现。度量、参数、事实对不上就写 field: null；属性对不上就写 column: null。note 里写缺什么，不许猜。',
  '属性的 column：对象查询返回的列名，或 city（取城市名本身），或 null（数据源没有这一列，取数时不写这个属性）。度量、事实、按日标记的 field 写映射 target；参数的 field 写 rule.name（形如「规则.名称」）。',
  'values 只给文本：库里的取值和计算说明列出的取值不同时写对照（库里的值 → 计算说明里的值），没写的值原样用。',
  '示例：',
  JSON.stringify({
    format: 'dsa-bindings/1',
    period: '2026-11',
    city: '甲城',
    source: '<数据源编号>',
    entity: '<映射里 kind 为 entity 的 target>',
    attributes: {
      '<属性 id>': { column: '<列名或 city>', values: { '<库里的值>': '<计算说明里的值>' } },
      '<没有对应列的属性 id>': { column: null, note: '<缺什么>' },
    },
    inputs: {
      '<输入 id>': { field: '<target 或 rule.name>', values: { '<库里的值>': '<计算说明里的值>' }, note: '<为什么对得上>' },
      '<没有对应字段的 id>': { field: null, note: '<缺什么>' },
    },
  }, null, 2),
].join('\n')

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function assessmentPath(period: string, city: string): string {
  return join('data', 'library', period, city, 'assessment.json')
}

export function bindingsPath(period: string, city: string): string {
  return join('data', 'library', period, city, 'bindings.json')
}

export function readAssessment(repoRoot: string, period: string, city: string): { spec: Record<string, unknown> } | { error: string } {
  const file = join(repoRoot, assessmentPath(period, city))
  if (!existsSync(file)) return { error: NOT_SUBMITTED }
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!isRecord(parsed)) return { error: '计算说明不是对象' }
    return { spec: parsed }
  } catch (error) {
    return { error: `计算说明无法读取：${error instanceof Error ? error.message : String(error)}` }
  }
}

/** null when the library has no bindings file. `at` is the file modification time. */
export function bindingsStatus(repoRoot: string, period: string, city: string): { unbound: number; at: string } | null {
  const file = join(repoRoot, bindingsPath(period, city))
  if (!existsSync(file)) return null
  const at = statSync(file).mtime.toISOString()
  let unbound = 0
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (isRecord(parsed)) unbound = unboundIds(parsed).length
  } catch {
    // The file is there; a broken document still counts as written, with nothing readable as unbound.
  }
  return { unbound, at }
}

function monthBounds(period: string): { from: string; to: string } | { error: string } {
  const match = /^(\d{4})-(\d{2})$/.exec(period)
  if (!match?.[1] || !match[2]) return { error: `期间 ${period} 不是 YYYY-MM，无法确定当月` }
  const year = Number(match[1])
  const month = Number(match[2])
  if (month < 1 || month > 12) return { error: `期间 ${period} 不是 YYYY-MM，无法确定当月` }
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const mm = String(month).padStart(2, '0')
  const dd = String(dim).padStart(2, '0')
  return { from: `${year}-${mm}-01`, to: `${year}-${mm}-${dd}` }
}

function firstScopeCity(spec: Record<string, unknown>): string | { error: string } {
  const scheme = isRecord(spec.scheme) ? spec.scheme : {}
  const scope = isRecord(scheme.scope) ? scheme.scope : {}
  const values = Array.isArray(scope.values) ? scope.values : []
  const city = values.find(item => typeof item === 'string' && item.trim() !== '')
  if (typeof city !== 'string') return { error: '计算说明 scheme.scope.values 没有城市' }
  return city
}

function fieldId(row: MappingRow): string {
  if (row.kind === 'param' && row.rule && row.name) return `${row.rule}.${row.name}`
  return row.target
}

function distinctStrings(values: unknown[], limit: number): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (value == null) continue
    const text = typeof value === 'string' ? value : String(value)
    if (text === '' || seen.has(text)) continue
    seen.add(text)
    out.push(text)
    if (out.length >= limit) break
  }
  return out
}

function isNumericValue(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'bigint') return true
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (!text) return false
  return Number.isFinite(Number(text))
}

function unboundIds(bindings: Record<string, unknown>): string[] {
  const ids: string[] = []
  const inputs = isRecord(bindings.inputs) ? bindings.inputs : {}
  for (const [id, entry] of Object.entries(inputs)) {
    if (isRecord(entry) && entry.field === null) ids.push(id)
  }
  const attributes = isRecord(bindings.attributes) ? bindings.attributes : {}
  for (const [id, entry] of Object.entries(attributes)) {
    if (isRecord(entry) && entry.column === null) ids.push(id)
  }
  ids.sort((a, b) => a.localeCompare(b, 'zh'))
  return ids
}

export function writeBindings(repoRoot: string, period: string, city: string, bindings: Record<string, unknown>): string {
  const rel = bindingsPath(period, city)
  const file = join(repoRoot, rel)
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(bindings, null, 2)}\n`)
  renameSync(tmp, file)
  return rel
}

export interface FieldView {
  source: string
  format: string
  entity: { target: string; columns: Array<{ name: string; samples: string[] }> }
  fields: Array<{ field: string; kind: string; name?: string; note?: string; daily: boolean; ranged: boolean; samples?: string[] }>
}

/** Columns of the entity query and one row per other mapping, with daily/ranged from mappingReadFlags. */
export async function fieldView(repoRoot: string, period: string, city: string, source: ConnectedSource): Promise<FieldView | { error: string }> {
  const loaded = readAssessment(repoRoot, period, city)
  if ('error' in loaded) return loaded
  const scopeCity = firstScopeCity(loaded.spec)
  if (typeof scopeCity !== 'string') return scopeCity
  const bounds = monthBounds(period)
  if ('error' in bounds) return bounds
  const entity = source.mappings.find(row => row.kind === 'entity')
  if (!entity) return { error: '映射里没有 kind 为 entity 的行' }
  if (typeof entity.sql !== 'string' || !entity.sql.trim()) return { error: `实体「${entity.target}」没有 sql` }
  const params = { city: scopeCity, from: bounds.from, to: bounds.to, period }
  let queried
  try {
    queried = await source.ds.query(entity.sql, params, { maxRows: ENTITY_ROWS })
  } catch (error) {
    return { error: `对象查询失败：${error instanceof Error ? error.message : String(error)}` }
  }
  const names = queried.columns.length > 0 ? queried.columns.map(column => column.name) : Object.keys(queried.rows[0] ?? {})
  const columns = names.map(name => ({
    name,
    samples: distinctStrings(queried.rows.map(row => row[name]), SAMPLE_LIMIT),
  }))
  const sdk = await loadSpecSdk(repoRoot)
  const fields: FieldView['fields'] = []
  for (const row of source.mappings) {
    if (row === entity) continue
    const flags = sdk.mappingReadFlags(row)
    const item: FieldView['fields'][number] = { field: fieldId(row), kind: row.kind, daily: flags.daily, ranged: flags.ranged }
    if (typeof row.name === 'string' && row.name) item.name = row.name
    if (typeof row.note === 'string' && row.note) item.note = row.note
    if (row.kind === 'day' || row.kind === 'fact') {
      const samples = await textSamples(sdk, source, row, params)
      if (samples) item.samples = samples
    }
    fields.push(item)
  }
  return { source: source.id, format: BINDING_FORMAT, entity: { target: entity.target, columns }, fields }
}

async function textSamples(
  sdk: Awaited<ReturnType<typeof loadSpecSdk>>,
  source: ConnectedSource,
  row: MappingRow,
  params: { city: string; from: string; to: string; period: string },
): Promise<string[] | undefined> {
  try {
    const sql = sdk.measureSql(row)
    const result = await source.ds.query(sql, params, { maxRows: TEXT_ROWS })
    const values = result.rows.map(item => item.value).filter(value => value != null && String(value).trim() !== '')
    if (values.length === 0 || values.every(isNumericValue)) return undefined
    const samples = distinctStrings(values, SAMPLE_LIMIT)
    return samples.length ? samples : undefined
  } catch {
    return undefined
  }
}

export interface BindReady {
  bindings: Record<string, unknown>
  warnings: string[]
  unbound: string[]
}

/**
 * Fill format/period/city/source when they are missing, then checkBindings.
 * A non-empty error list is returned without a document to write.
 */
export async function prepareBind(
  repoRoot: string,
  period: string,
  city: string,
  raw: unknown,
  source: ConnectedSource,
): Promise<BindReady | { error: string } | { errors: string[]; warnings: string[] }> {
  const loaded = readAssessment(repoRoot, period, city)
  if ('error' in loaded) return loaded
  if (!isRecord(raw)) return { error: 'bind 需要 bindings，整张绑定表（对象）' }
  const bindings: Record<string, unknown> = { ...raw }
  if (bindings.format == null || bindings.format === '') bindings.format = 'dsa-bindings/1'
  if (bindings.period == null || bindings.period === '') bindings.period = period
  if (bindings.city == null || bindings.city === '') bindings.city = city
  if (bindings.source == null || bindings.source === '') bindings.source = source.id
  if (bindings.period !== period) return { error: `绑定表的期间是「${String(bindings.period)}」，这次写入的是 ${period}` }
  if (bindings.city !== city) return { error: `绑定表的城市是「${String(bindings.city)}」，这次写入的是 ${city}` }
  if (bindings.source !== source.id) return { error: `绑定表的 source 是「${String(bindings.source)}」，当前数据源是 ${source.id}` }
  const sdk = await loadSpecSdk(repoRoot)
  const checked = sdk.checkBindings(loaded.spec, bindings, source.mappings)
  if (checked.errors.length) return { errors: checked.errors, warnings: checked.warnings }
  return { bindings, warnings: checked.warnings, unbound: unboundIds(bindings) }
}
