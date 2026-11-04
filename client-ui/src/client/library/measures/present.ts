/**
 * Presentation of 度量与映射. The view model keeps a one-line verification
 * summary; the mapping row from `dsaLibrary.mappings` (already fetched) still
 * has the SQL expression and the sample. Nothing here changes that payload.
 */
import { formatTime } from '../../parts/terms.ts'

/** Short line under the filter chips. */
export const MEASURE_HINT = '无映射在前。未经样本、画像和对账不算已验证。'

export type MeasureChip = 'all' | 'unmapped' | 'mapped' | 'unverified'

/**
 * Compact-row status.
 * Real verification is 已验证. A pass that only ran on synthetic data is its own state,
 * not 已验证 and not 已映射未验证.
 */
export type MeasureState = 'verified' | 'synthetic' | 'unverified' | 'failed' | 'unmapped' | 'unknown'

/** What `dataSource()` says about one measure id. */
export interface SourceVerification {
  verified: boolean
  synthetic: boolean
}

export interface SampleRow {
  key: string
  value: string
}

/** Structured verification for the expanded row. Sample is empty when the record has none. */
export interface VerificationFacts {
  dataset: string
  rows: number | null
  nulls: number | null
  passed: boolean
  synthetic: boolean
  matchesTruth: boolean
  sample: SampleRow[]
  at: string
}

const AGGREGATION: Record<string, string> = {
  count: '计数',
  sum: '合计',
  avg: '平均',
  mean: '平均',
  min: '最小',
  max: '最大',
}

const UNIT: Record<string, string> = {
  ratio: '%',
  minute: '分钟',
  order: '单',
  count: '次',
  point: '分',
  person: '人',
  meter: '米',
  order_per_rider: '单/人',
}

/**
 * Status of one measure's mapping.
 * Real verification is `passed` and not synthetic. Synthetic pass is its own state.
 * A failed record stays distinct from “mapped, not yet checked”.
 * @param mapping - the view-model mapping, or null.
 * @param known - false when the Host did not provide a mapping table.
 */
export function measureState(
  mapping: { verification: { passed: boolean; synthetic: boolean } | null } | null,
  known: boolean,
): MeasureState {
  if (!mapping) return known ? 'unmapped' : 'unknown'
  const verification = mapping.verification
  if (!verification) return 'unverified'
  if (!verification.passed) return 'failed'
  if (verification.synthetic) return 'synthetic'
  return 'verified'
}

/**
 * Read a mapping row's `verification` the same way the view model does
 * (`'verified'`, or `{ state, dataset }`). Null when the row has no record.
 * @param raw - `verification` on a `dsaLibrary.mappings` row.
 */
export function hintFromRaw(raw: unknown): { passed: boolean; synthetic: boolean } | null {
  if (raw === 'verified') return { passed: true, synthetic: false }
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (!('state' in record) && !('verified' in record) && !('passed' in record)) return null
  const dataset = typeof record.dataset === 'string' ? record.dataset : ''
  return {
    passed: record.state === 'verified' || record.verified === true || record.passed === true,
    synthetic: record.synthetic === true || /synthetic|合成/.test(dataset),
  }
}

/**
 * The verification the badge uses. The pre-redesign page read the view-model
 * summary (`mapping.verification`, itself built from the mapping row). A raw
 * `dsaLibrary.mappings` row still carries `verification` when that summary is
 * missing. `dataSource()` only says whether the connected source verified the
 * id; a synthetic source is never real verification.
 * @param model - view-model verification, or null.
 * @param raw - `verification` on the mapping row, if that row was loaded.
 * @param source - `dataSource()` coverage for this id, or null when the source did not list it.
 */
export function verificationHint(
  model: { passed: boolean; synthetic: boolean } | null | undefined,
  raw: unknown,
  source: SourceVerification | null | undefined,
): { passed: boolean; synthetic: boolean } | null {
  const fromRaw = hintFromRaw(raw)
  if (fromRaw) return fromRaw
  if (model) return { passed: model.passed, synthetic: model.synthetic }
  if (source?.verified) return { passed: true, synthetic: source.synthetic }
  return null
}

/**
 * Measure ids the connected warehouse maps, or an empty map on the sample city.
 * @param status - `dataSource()`, or null while it is loading.
 */
export function coverageByMeasure(status: {
  kind: string
  synthetic: boolean
  error: string | null
  mappings: { measureIds: readonly { id: string; verified: boolean }[] }
} | null | undefined): ReadonlyMap<string, SourceVerification> {
  const map = new Map<string, SourceVerification>()
  if (!status || status.kind !== 'warehouse' || status.error) return map
  for (const row of status.mappings.measureIds) {
    const previous = map.get(row.id)
    map.set(row.id, { verified: (previous?.verified ?? false) || row.verified, synthetic: status.synthetic })
  }
  return map
}

/**
 * Status from every source the page can see. A synthetic pass is `合成数据已验证`,
 * not 已映射未验证. Listed by the connected source counts as mapped even when the
 * view-model row has no verification object.
 */
export function measureStatus(input: {
  mapping: { verification: { passed: boolean; synthetic: boolean } | null } | null
  known: boolean
  rawVerification: unknown
  rawMapped: boolean
  source: SourceVerification | null
}): MeasureState {
  const listed = input.source !== null
  const mapped = input.mapping !== null || input.rawMapped || listed
  const known = input.known || listed || input.rawMapped
  if (!mapped) return known ? 'unmapped' : 'unknown'
  const hint = verificationHint(input.mapping?.verification ?? null, input.rawVerification, input.source)
  return measureState({ verification: hint }, true)
}

/** Badge text for a measure status. 合成数据已验证 is the one label longer than 6 characters. */
export function stateBadge(state: MeasureState): { tone: 'ok' | 'warn' | 'error' | 'neutral'; text: string } {
  switch (state) {
    case 'verified': return { tone: 'ok', text: '已验证' }
    case 'synthetic': return { tone: 'neutral', text: '合成数据已验证' }
    case 'failed': return { tone: 'error', text: '验证未通过' }
    case 'unmapped': return { tone: 'warn', text: '未映射' }
    case 'unknown': return { tone: 'neutral', text: '未知' }
    default: return { tone: 'warn', text: '已映射未验证' }
  }
}

/** Chip counts. 未验证 is mapped but not checked (failed counts too). Synthetic pass does not. */
export function measureCounts(states: readonly MeasureState[]): { all: number; unmapped: number; mapped: number; unverified: number } {
  let unmapped = 0
  let mapped = 0
  let unverified = 0
  for (const state of states) {
    if (state === 'unmapped' || state === 'unknown') unmapped += 1
    else mapped += 1
    if (state === 'unverified' || state === 'failed') unverified += 1
  }
  return { all: states.length, unmapped, mapped, unverified }
}

/** Whether a row belongs under the active chip. */
export function matchesChip(state: MeasureState, chip: MeasureChip): boolean {
  if (chip === 'all') return true
  if (chip === 'unmapped') return state === 'unmapped' || state === 'unknown'
  if (chip === 'mapped') return state !== 'unmapped' && state !== 'unknown'
  return state === 'unverified' || state === 'failed'
}

/** “2 个指标”, with the names for the hover title. */
export function citedLabel(names: readonly string[]): { text: string; title: string } {
  if (names.length === 0) return { text: '无', title: '没有指标引用' }
  return { text: `${names.length} 个指标`, title: names.join('、') }
}

/** Quoted identifiers in a value expression, in order, without duplicates. */
export function quotedFields(expression: string): string[] {
  const out: string[] = []
  for (const match of expression.matchAll(/"([^"]+)"/g)) {
    const field = match[1]
    if (field && !out.includes(field)) out.push(field)
  }
  return out
}

/**
 * One-line mapping source: field names · table. The field comes first because the cell truncates from the right and
 * the field is what a reader checks against the scheme; the title keeps the table and the full expression.
 * @param table - mapping table, possibly empty.
 * @param expression - value SQL or aggregate expression.
 */
export function mappingSource(table: string, expression: string): { text: string; title: string; table: string } {
  // F2.7: the table name is an identifier (IdText beside the fields), not part of the prose line
  const fields = quotedFields(expression)
  const fieldText = fields.length > 0 ? fields.join('、') : expression.trim()
  const left = table.trim()
  const title = [left, expression.trim()].filter(Boolean).join(' · ')
  return { text: fieldText || (left ? '整行' : '无映射'), title: title || '还没有字段映射', table: left }
}

/** Value expression, preferring a full `sql` when the row has one. */
export function sqlText(entry: { sql?: string | undefined; value?: string | undefined } | undefined, modelValue: string): string {
  const sql = entry?.sql?.trim() ?? ''
  if (sql) return sql
  return entry?.value?.trim() || modelValue.trim()
}

/** Scheme口径 in Chinese: how it aggregates, and the unit. */
export function schemeText(aggregation: string, unit: string): string {
  const how = AGGREGATION[aggregation] ?? (/\p{Script=Han}/u.test(aggregation) ? aggregation : '汇总')
  const labeled = UNIT[unit.trim()] ?? unit.trim()
  return labeled ? `${how}，单位为${labeled}` : how
}

/** Filter text, or a short empty line. */
export function filterText(filter: string): string {
  const text = filter.trim()
  if (!text || text === '无' || text === '—' || text === '无。') return '没有过滤条件'
  return text
}

/** Who wrote the mapping, and when, to the minute. Empty when the row says neither. */
export function creditLine(origin: string, updatedAt: string): string {
  const who = origin === 'model' ? '模型提出' : origin === 'analyst' ? '分析师' : origin.trim()
  const when = updatedAt.trim() ? formatTime(updatedAt) : ''
  return [who, when].filter(Boolean).join(' · ')
}

/** Chinese dataset name. Internal ids such as `synthetic-warehouse` are not shown. */
export function datasetLabel(dataset: string): string {
  const text = dataset.trim()
  if (!text) return '数仓'
  if (/synthetic|合成/.test(text)) return '合成数仓'
  if (/\p{Script=Han}/u.test(text)) return text
  return '数仓'
}

/** Period `2026-10` stays; an instant is formatted to the minute. */
export function whenLabel(at: string): string {
  const text = at.trim()
  if (!text) return ''
  if (/^\d{4}-\d{2}$/.test(text)) return text
  return formatTime(text)
}

/** Result line for a verification record. */
export function resultText(facts: VerificationFacts): string {
  const base = !facts.passed ? '未通过' : facts.matchesTruth ? '与真值一致' : '已通过'
  const when = whenLabel(facts.at)
  return when ? `${base} · ${when}` : base
}

function cell(value: unknown): string {
  if (value === null || value === undefined || value === '') return '空'
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return value ? '是' : '否'
  return JSON.stringify(value)
}

function sampleOf(sample: unknown): SampleRow[] {
  if (!Array.isArray(sample)) return []
  const out: SampleRow[] = []
  for (const row of sample) {
    if (Array.isArray(row)) {
      out.push({ key: cell(row[0]), value: cell(row[1]) })
      continue
    }
    if (row && typeof row === 'object') {
      const rec = row as Record<string, unknown>
      out.push({ key: cell(rec.key ?? rec.station ?? rec.id), value: cell(rec.value ?? rec.v ?? rec.amount) })
    }
  }
  return out
}

function factsFromText(text: string): VerificationFacts | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const where = /在(.+?)上验证/.exec(trimmed)
  const datasetRaw = where?.[1] ?? ''
  const bag = /（([^）]*)）/.exec(trimmed)?.[1] ?? ''
  const rows = /(\d+)\s*行/.exec(bag)
  const nulls = /空值\s*(\d+)/.exec(bag)
  const at = bag.split('，').map(part => part.trim()).find(part => /^\d{4}-\d{2}/.test(part)) ?? ''
  return {
    dataset: datasetLabel(datasetRaw),
    rows: rows?.[1] !== undefined ? Number(rows[1]) : null,
    nulls: nulls?.[1] !== undefined ? Number(nulls[1]) : null,
    passed: !trimmed.startsWith('未通过'),
    synthetic: /synthetic|合成/.test(`${datasetRaw} ${trimmed}`),
    matchesTruth: /真值一致/.test(trimmed),
    sample: [],
    at,
  }
}

/**
 * Verification fields for the detail. Prefers the raw mapping record (it has the sample);
 * otherwise parses the view-model sentence. Null when nothing was recorded.
 * @param raw - `verification` on a mapping row: `'verified'` or `{ state, dataset, rows, nulls, sample }`.
 * @param fallbackText - the view-model sentence, when the raw record is absent.
 */
export function verificationFacts(raw: unknown, fallbackText: string | null): VerificationFacts | null {
  if (raw === 'verified') {
    return { dataset: '数仓', rows: null, nulls: null, passed: true, synthetic: false, matchesTruth: false, sample: [], at: '' }
  }
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    const datasetRaw = typeof record.dataset === 'string' ? record.dataset : ''
    const at = typeof record.at === 'string' ? record.at : ''
    return {
      dataset: datasetLabel(datasetRaw),
      rows: typeof record.rows === 'number' ? record.rows : null,
      nulls: typeof record.nulls === 'number' ? record.nulls : null,
      passed: record.state === 'verified' || record.verified === true,
      synthetic: /synthetic|合成/.test(datasetRaw),
      matchesTruth: record.matchesTruth === true,
      sample: sampleOf(record.sample),
      at,
    }
  }
  return fallbackText ? factsFromText(fallbackText) : null
}
