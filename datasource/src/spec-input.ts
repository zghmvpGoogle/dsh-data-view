// Build a SpecRunInput from a dsa-bindings/1 file (docs/data-binding.md).
// The mapping row's own statistics window is ignored: the spec measure's window, or the calendar month, is bound
// as {from}/{to}. Placeholders are never interpolated. The same SQL and the same bound parameters run once.

import { LOAD_PARALLEL, mapLimit, measureSql } from './loader.ts'
import type { MappingRow } from './loader.ts'
import type { DataSource, Scalar } from './types.ts'
import type {
  AssessmentSpec,
  SpecAttribute,
  SpecFact,
  SpecMeasure,
  SpecObjectInput,
  SpecRunInput,
} from './spec-types.ts'

const MAX_ROWS = 1_000_000

export interface SpecBindingEntry {
  /** Mapping target. A param is `rule.name` (`${rule}.${name}`), not the row's target. `null` means there is no field. */
  field?: string | null
  /** Month fact read from a column of the entity query. `"city"` is the scope city the row was read for. */
  column?: string
  /** Raw text → a value listed on the spec input. Text only. Unlisted raw values pass through. */
  values?: Record<string, string>
  note?: string
}

export interface SpecAttributeBinding {
  /** Result column of the entity query, `"city"` for the scope city, or `null` when the source has no such column. */
  column: string | null
  values?: Record<string, string>
  note?: string
}

/** One city-month binding file, `dsa-bindings/1`. */
export interface SpecBindings {
  format: 'dsa-bindings/1'
  period: string
  city: string
  source: string
  /** `target` of the mapping row with `kind: "entity"`. */
  entity: string
  attributes: Record<string, SpecAttributeBinding>
  inputs: Record<string, SpecBindingEntry>
}

export interface SpecInputHit {
  id: string
  /** Objects that received a value. A per-all param or an all-grain fact is 1 when the single value was read. */
  objects: number
  /** Object-days that received a value. 0 when the input is not daily. */
  days: number
}

export interface SpecInputGap {
  id: string
  object?: string
  date?: string
  /** Set when the previous period had no usable value. */
  period?: 'previous'
  reason: 'missing' | 'negative' | 'unmatched'
  /** The dropped number, or the text after the values map. */
  value?: number | string
}

export interface SpecUnmatchedValue {
  id: string
  object?: string
  date?: string
  /** Text as read, before the values map. */
  raw: string
  /** Text after the values map. It is not in the spec's `values`. */
  value: string
}

export interface SpecInputReport {
  objects: number
  /** One row per bound input that is read. `field: null` and `column: null` are listed in `unbound` instead. */
  hits: SpecInputHit[]
  missing: SpecInputGap[]
  /** Unbound inputs. An attribute with `column: null` sets `kind` to `属性`. */
  unbound: Array<{ id: string; note?: string; kind?: '属性' }>
  unmatchedValues: SpecUnmatchedValue[]
  queries: number
  elapsedMs: number
  /** Month the reads used. The `period` argument, unless a different `dataPeriod` shifted them. */
  dataPeriod: string
}

export interface SpecInputOptions {
  ds: DataSource
  mappings: MappingRow[]
  spec: AssessmentSpec
  bindings: SpecBindings
  period: string
  /**
   * Read this month (YYYY-MM) with the spec's rules. Omit it and the reads use `period`.
   * When it differs from `scheme.period` (or from `period` when the spec has none), windows shift onto this month.
   */
  dataPeriod?: string
  versionId?: string
}

interface BindParams {
  city: string
  from: string
  to: string
  period: string
}

interface Span {
  from: string
  to: string
  period: string
}

type Cell =
  | { ok: true; value: string | number | boolean }
  | { ok: false; reason: 'missing' | 'negative' | 'unmatched'; value?: number | string; raw?: string }

interface HitState {
  objects: number
  days: number
  seen: Set<string>
}

interface DayDraft {
  date: string
  measures: Record<string, number>
  facts: Record<string, unknown>
}

interface Draft {
  id: string
  name?: string
  city: string
  row: Record<string, Scalar>
  attributes: Record<string, string | number>
  measures: Record<string, number>
  params: Record<string, number | string>
  facts: Record<string, unknown>
  days: Map<string, DayDraft>
  previous: Record<string, number>
}

interface Role {
  /** Phrase after 「是」 in a kind-mismatch error. */
  label: string
  kind: MappingRow['kind']
  allowColumn?: boolean
  /** Grain day: the mapping must be readable per day. */
  daily?: boolean
  /** The reads below must restrict `{from}` / `{to}`. */
  window?: boolean
  needMonth?: boolean
  needDaily?: boolean
  text?: boolean
  allowed?: string[]
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function dateUtc(value: string): number | null {
  const match = DATE_RE.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utc = Date.UTC(year, month - 1, day)
  const dt = new Date(utc)
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null
  return utc
}

function iso(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * Same rules as the executor's `resolveBound`: period.start / period.end / period.day(n) / prev_month.day(n).
 * `clampDay` keeps a day past the end of the month (period.day(31) in a 30-day month is the 30th). The executor does not clamp.
 */
function resolveBound(bound: string, range: { from: string; to: string }, clampDay = false): string {
  if (bound === 'period.start') return range.from
  if (bound === 'period.end') return range.to
  const periodDay = /^period\.day\((\d+)\)$/.exec(bound)
  const prevDay = /^prev_month\.day\((\d+)\)$/.exec(bound)
  const hit = periodDay ?? prevDay
  if (!hit) throw new Error(`窗口界限「${bound}」无法识别`)
  const anchor = dateUtc(range.from)
  if (anchor === null) throw new Error('期间起止不是合法日期')
  const start = new Date(anchor)
  const shifted = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + (prevDay ? -1 : 0), 1))
  const year = shifted.getUTCFullYear()
  const month = shifted.getUTCMonth()
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const day = Number(hit[1])
  if (clampDay && day > last) return iso(year, month, last)
  if (day < 1 || day > last) throw new Error(`窗口界限「${bound}」在这个月不存在`)
  return iso(year, month, day)
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function parsePeriod(period: string): { year: number; month: number } {
  const match = /^(\d{4})-(\d{2})$/.exec(period)
  if (!match) throw new Error(`期间 ${period} 不是 YYYY-MM`)
  const year = Number(match[1])
  const month = Number(match[2])
  if (month < 1 || month > 12) throw new Error(`期间 ${period} 不是 YYYY-MM`)
  return { year, month }
}

function calendarMonth(period: string): { from: string; to: string } {
  const { year, month } = parsePeriod(period)
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return { from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-${pad(dim)}` }
}

function shiftPeriod(period: string, delta: number): string {
  const { year, month } = parsePeriod(period)
  const moved = new Date(Date.UTC(year, month - 1 + delta, 1))
  return `${moved.getUTCFullYear()}-${pad(moved.getUTCMonth() + 1)}`
}

function shiftIsoMonth(isoDate: string, delta: number): string {
  const utc = dateUtc(isoDate)
  if (utc === null) throw new Error(`日期 ${isoDate} 不是 YYYY-MM-DD`)
  const dt = new Date(utc)
  const moved = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + delta, 1))
  const last = new Date(Date.UTC(moved.getUTCFullYear(), moved.getUTCMonth() + 1, 0)).getUTCDate()
  return iso(moved.getUTCFullYear(), moved.getUTCMonth(), Math.min(dt.getUTCDate(), last))
}

function monthSpan(period: string): Span {
  return { ...calendarMonth(period), period }
}

function monthDelta(fromPeriod: string, toPeriod: string): number {
  const from = parsePeriod(fromPeriod)
  const to = parsePeriod(toPeriod)
  return (to.year - from.year) * 12 + (to.month - from.month)
}

function shiftRange(range: { from: string; to: string }, delta: number): { from: string; to: string } {
  return { from: shiftIsoMonth(range.from, delta), to: shiftIsoMonth(range.to, delta) }
}

/** `scheme.period` when it is YYYY-MM, otherwise the `period` argument. */
function schemePeriodOf(spec: AssessmentSpec, period: string): string {
  const raw = spec.scheme?.period
  if (typeof raw !== 'string') return period
  const match = /^(\d{4})-(\d{2})$/.exec(raw)
  if (!match) return period
  const month = Number(match[2])
  if (month < 1 || month > 12) return period
  return raw
}

/** No window: the calendar month of `period`. A window resolves against `schemeRange` (previous: that range minus one month). */
function measureSpan(measure: SpecMeasure, period: string, schemeRange: { from: string; to: string }, previous: boolean, clampDay = false): Span {
  const active = previous ? shiftPeriod(period, -1) : period
  if (!measure.window) return monthSpan(active)
  const range = previous
    ? { from: shiftIsoMonth(schemeRange.from, -1), to: shiftIsoMonth(schemeRange.to, -1) }
    : schemeRange
  const from = resolveBound(measure.window.from, range, clampDay)
  const to = resolveBound(measure.window.to, range, clampDay)
  if (from > to) throw new Error(`输入 ${measure.id} 的统计区间 ${from} 晚于 ${to}`)
  return { from, to, period: active }
}

function normalizeNumber(value: unknown): number | null {
  if (typeof value === 'bigint') value = Number(value)
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (Number.isInteger(value)) return value
  const nearest = Math.round(value)
  if (Math.abs(value - nearest) <= 1e-9) return nearest
  const cleaned = Number(value.toFixed(12))
  return Math.abs(cleaned - value) <= 1e-9 ? cleaned : value
}

function dayKey(value: unknown): string | null {
  if (value == null || value === '') return null
  const text = String(value).trim()
  if (!text) return null
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text)
  return match?.[1] ?? text
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function matches(row: MappingRow, field: string): boolean {
  if (row.kind === 'param') return Boolean(row.rule && row.name && `${row.rule}.${row.name}` === field)
  return row.target === field
}

function hasBothBounds(sql: string | undefined): boolean {
  return typeof sql === 'string' && sql.includes('{from}') && sql.includes('{to}')
}

/** The query can be cut to a date range. A generated date-column query binds `{from}` and `{to}` itself. */
function limitsRange(row: MappingRow, daily: boolean): boolean {
  if (row.sql) return hasBothBounds(daily ? row.dailySql : row.sql)
  if (row.monthColumn) return false
  return Boolean(row.dateColumn)
}

/** A day-grain read needs a date column or, for a whole query, `dailySql` (a `day` row's `sql` is already daily). */
function canReadDaily(row: MappingRow): boolean {
  if (typeof row.sql === 'string' && row.sql.trim()) {
    if (row.kind === 'day') return true
    return typeof row.dailySql === 'string' && row.dailySql.trim() !== ''
  }
  return Boolean(row.dateColumn) && !row.monthColumn
}

/**
 * Field catalog flags. `daily` is `canReadDaily`. `ranged` is `limitsRange(row, false)`:
 * the monthly statement — or a `day` row's own `sql`, which is already the daily query —
 * can be cut with `{from}` and `{to}`. A separate `dailySql` is reported only via `daily`;
 * a windowed day-grain measure still checks that form inside `checkBindings`.
 */
export function mappingReadFlags(row: MappingRow): { daily: boolean; ranged: boolean } {
  return { daily: canReadDaily(row), ranged: limitsRange(row, false) }
}

function wantsMonthValue(measure: SpecMeasure): boolean {
  return measure.grain === 'month' || measure.monthly == null || measure.monthly === 'sum'
}

function noteField(entry: unknown): { note?: string } {
  const note = isRecord(entry) ? noteOf(entry) : undefined
  return note ? { note } : {}
}

function noteOf(entry: { note?: unknown }): string | undefined {
  return typeof entry.note === 'string' && entry.note.trim() ? entry.note : undefined
}

function valueMapOf(id: string, value: unknown, errors: string[]): Record<string, string> | undefined {
  if (value == null) return undefined
  if (!isRecord(value)) {
    errors.push(`输入 ${id} 的 values 必须是对象（库里的值 → 计算说明里的值）`)
    return undefined
  }
  const map: Record<string, string> = {}
  for (const [raw, mapped] of Object.entries(value)) {
    if (typeof mapped !== 'string') {
      errors.push(`输入 ${id} 的对照值必须是文字（库里的值「${raw}」）`)
      continue
    }
    map[raw] = mapped
  }
  return map
}

function checkValueMap(id: string, map: Record<string, string> | undefined, allowed: string[] | undefined, warnings: string[]): void {
  if (!map || !allowed || allowed.length === 0) return
  const ok = new Set(allowed)
  for (const [raw, mapped] of Object.entries(map)) {
    if (ok.has(mapped)) continue
    warnings.push(`输入 ${id} 的对照值「${mapped}」不在计算说明的取值里（库里的值「${raw}」），取数时这个值记为缺失`)
  }
}

function kindError(id: string, role: Role, field: string, actual: string): string {
  const hint = role.kind === 'param' ? '（field 写 rule.name）' : ''
  const column = role.allowColumn ? '，或写对象列 column' : ''
  return `输入 ${id} 是${role.label}，要绑 kind 为 ${role.kind} 的字段${hint}${column}，现在「${field}」是 ${actual}`
}

function inspectEntry(
  id: string,
  entry: unknown,
  role: Role,
  mappings: MappingRow[],
  errors: string[],
  warnings: string[],
): void {
  if (!isRecord(entry)) {
    errors.push(`输入 ${id} 没有绑定，写 field 或 field: null`)
    return
  }
  const column = typeof entry.column === 'string' ? entry.column.trim() : ''
  const hasField = Object.prototype.hasOwnProperty.call(entry, 'field')
  const field = entry.field
  const map = valueMapOf(id, entry.values, errors)

  if (column && role.allowColumn) {
    if (typeof field === 'string' && field.trim()) errors.push(`输入 ${id} 不能同时写 field 和 column`)
    if (role.text) checkValueMap(id, map, role.allowed, warnings)
    return
  }
  if (column) {
    errors.push(`输入 ${id} 不是按月事实，不能用 column，要写 field`)
    return
  }
  if (!hasField || field === undefined) {
    errors.push(`输入 ${id} 没有绑定，写 field 或 field: null`)
    return
  }
  if (field === null) {
    const note = noteOf(entry)
    warnings.push(`输入 ${id} 没有对应字段（field: null）${note ? `：${note}` : ''}`)
    return
  }
  if (typeof field !== 'string' || !field.trim()) {
    errors.push(`输入 ${id} 的 field 不是字段名，写映射字段或 field: null`)
    return
  }
  const found = mappings.filter(row => matches(row, field))
  if (found.length === 0) {
    const asTarget = mappings.find(row => row.kind === 'param' && row.target === field && row.rule && row.name)
    const hint = asTarget ? `。参数要写 rule.name「${asTarget.rule}.${asTarget.name}」，不是 target` : ''
    errors.push(`输入 ${id} 的字段「${field}」在映射里不存在${hint}`)
    return
  }
  const row = found.find(item => item.kind === role.kind) ?? found[0]!
  if (row.kind !== role.kind) {
    errors.push(kindError(id, role, field, row.kind))
    return
  }
  if (role.daily && !canReadDaily(row)) errors.push(`${id} 要按日读，字段 ${field} 只能整月读`)
  if (role.window && ((role.needMonth && !limitsRange(row, false)) || (role.needDaily && !limitsRange(row, true)))) {
    errors.push(`输入 ${id} 有统计区间，字段 ${field} 只能整月读（monthColumn，或 sql 里没有 {from}、{to}）`)
  }
  if (role.text) checkValueMap(id, map, role.allowed, warnings)
}

function textAllowed(type: string | undefined, values: string[] | undefined): { text: boolean; allowed?: string[] } {
  if (type != null && type !== 'text') return { text: false }
  return values ? { text: true, allowed: values } : { text: true }
}

/**
 * Content-free checks from docs/data-binding.md. Every problem is returned; nothing is thrown.
 * Issued params, data facts, measures and attributes must each appear. Scheme params, pending params and manual facts need no binding.
 */
export function checkBindings(
  spec: AssessmentSpec,
  bindings: SpecBindings,
  mappings: MappingRow[],
): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  if (!Array.isArray(mappings)) return { errors: ['mappings 必须是数组'], warnings }
  if (bindings?.format !== 'dsa-bindings/1') errors.push(`绑定表的 format 必须是 dsa-bindings/1，现在是「${bindings?.format ?? ''}」`)
  const inputs = isRecord(bindings?.inputs) ? bindings.inputs as Record<string, unknown> : {}
  const attributes = isRecord(bindings?.attributes) ? bindings.attributes as Record<string, unknown> : {}
  if (!bindings?.entity || typeof bindings.entity !== 'string') errors.push('绑定表没有 entity（映射里 kind 为 entity 的 target）')
  else {
    const entity = mappings.find(row => row.kind === 'entity' && row.target === bindings.entity)
    if (!entity) errors.push(`绑定的实体「${bindings.entity}」在映射里没有 kind 为 entity 的行`)
    else if (typeof entity.sql !== 'string' || !entity.sql.trim()) errors.push(`实体「${bindings.entity}」没有 sql，对象要写整段查询`)
  }

  for (const attr of spec.entity?.attributes ?? []) {
    const entry = attributes[attr.id]
    if (!isRecord(entry)) {
      errors.push(`属性 ${attr.id} 没有绑定，写 column 或 column: null`)
      continue
    }
    const hasColumn = Object.prototype.hasOwnProperty.call(entry, 'column')
    if (hasColumn && entry.column === null) {
      const note = noteOf(entry)
      warnings.push(`属性 ${attr.id} 没有对应列（column: null）${note ? `：${note}` : ''}`)
      const map = valueMapOf(attr.id, entry.values, errors)
      const text = textAllowed(attr.type, attr.values)
      if (text.text) checkValueMap(attr.id, map, text.allowed, warnings)
      continue
    }
    const column = typeof entry.column === 'string' ? entry.column.trim() : ''
    if (!column) {
      errors.push(`属性 ${attr.id} 没有写 column`)
      continue
    }
    const map = valueMapOf(attr.id, entry.values, errors)
    const text = textAllowed(attr.type, attr.values)
    if (text.text) checkValueMap(attr.id, map, text.allowed, warnings)
  }

  for (const measure of spec.inputs?.measures ?? []) {
    const needMonth = wantsMonthValue(measure)
    inspectEntry(measure.id, inputs[measure.id], {
      label: '度量',
      kind: 'measure',
      daily: measure.grain === 'day',
      window: measure.window != null,
      needMonth: measure.window != null && needMonth,
      needDaily: measure.window != null && measure.grain === 'day',
    }, mappings, errors, warnings)
  }

  for (const param of spec.inputs?.params ?? []) {
    if (param.origin !== 'issued') continue
    const perAll = param.per === 'all'
    inspectEntry(param.id, inputs[param.id], {
      label: perAll ? '全体下发的参数' : '按对象下发的参数',
      kind: 'param',
    }, mappings, errors, warnings)
  }

  for (const fact of spec.inputs?.facts ?? []) {
    if (fact.origin !== 'data') continue
    const text = textAllowed(fact.type, fact.values)
    if (fact.grain === 'day') {
      inspectEntry(fact.id, inputs[fact.id], { label: '按日事实', kind: 'day', daily: true, ...text }, mappings, errors, warnings)
    } else if (fact.grain === 'month') {
      inspectEntry(fact.id, inputs[fact.id], { label: '按月事实', kind: 'fact', allowColumn: true, ...text }, mappings, errors, warnings)
    } else if (fact.grain === 'all') {
      inspectEntry(fact.id, inputs[fact.id], { label: '全体事实', kind: 'fact', ...text }, mappings, errors, warnings)
    } else {
      errors.push(`输入 ${fact.id} 的 grain「${String(fact.grain)}」无法绑定`)
    }
  }

  return { errors, warnings }
}

function takeCount(value: unknown): Cell {
  const n = normalizeNumber(typeof value === 'bigint' ? Number(value) : value)
  if (n == null) return { ok: false, reason: 'missing' }
  if (n < 0) return { ok: false, reason: 'negative', value: n }
  return { ok: true, value: n }
}

function readText(raw: unknown, map: Record<string, string> | undefined, allowed: string[] | undefined): Cell {
  if (raw == null) return { ok: false, reason: 'missing' }
  const text = String(raw).trim()
  if (!text) return { ok: false, reason: 'missing' }
  const mapped = map && Object.prototype.hasOwnProperty.call(map, text) ? map[text]! : text
  if (allowed && allowed.length > 0 && !allowed.includes(mapped)) return { ok: false, reason: 'unmatched', raw: text, value: mapped }
  return { ok: true, value: mapped }
}

function readNumber(raw: unknown): Cell {
  if (typeof raw === 'bigint') raw = Number(raw)
  if (typeof raw === 'string' && raw.trim()) {
    const n = normalizeNumber(Number(raw.trim()))
    if (n == null) return { ok: false, reason: 'missing' }
    return { ok: true, value: n }
  }
  const n = normalizeNumber(raw)
  if (n == null) return { ok: false, reason: 'missing' }
  return { ok: true, value: n }
}

function readBoolean(raw: unknown): Cell {
  if (raw === true || raw === 1) return { ok: true, value: true }
  if (raw === false || raw === 0) return { ok: true, value: false }
  if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase()
    if (text === 'true' || text === '1' || text === 'yes' || text === '是') return { ok: true, value: true }
    if (text === 'false' || text === '0' || text === 'no' || text === '否') return { ok: true, value: false }
    if (!text) return { ok: false, reason: 'missing' }
  }
  if (raw == null) return { ok: false, reason: 'missing' }
  const shown = String(raw).trim()
  return { ok: false, reason: 'unmatched', raw: shown, value: shown }
}

function readAttribute(attr: SpecAttribute, raw: unknown, map: Record<string, string> | undefined): Cell {
  if (attr.type === 'number') return readNumber(raw)
  if (attr.type === 'date') {
    const day = dayKey(raw)
    if (!day) return { ok: false, reason: 'missing' }
    return { ok: true, value: day }
  }
  return readText(raw, map, attr.values)
}

function readFact(fact: SpecFact, raw: unknown, map: Record<string, string> | undefined): Cell {
  if (fact.type === 'number') return readNumber(raw)
  if (fact.type === 'boolean') return readBoolean(raw)
  if (fact.type === 'date') {
    const day = dayKey(raw)
    if (!day) return { ok: false, reason: 'missing' }
    return { ok: true, value: day }
  }
  return readText(raw, map, fact.values)
}

function readParam(raw: unknown): Cell {
  if (typeof raw === 'bigint') raw = Number(raw)
  if (typeof raw === 'number') {
    const n = normalizeNumber(raw)
    if (n == null) return { ok: false, reason: 'missing' }
    return { ok: true, value: n }
  }
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return { ok: false, reason: 'missing' }
    return { ok: true, value: text }
  }
  return { ok: false, reason: 'missing' }
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function columnOf(entry: unknown): string {
  if (!isRecord(entry) || typeof entry.column !== 'string') return ''
  return entry.column.trim()
}

function unboundAttribute(entry: unknown): boolean {
  return isRecord(entry) && entry.column === null
}

function fieldOf(entry: unknown): string | null | undefined {
  if (!isRecord(entry) || !Object.prototype.hasOwnProperty.call(entry, 'field')) return undefined
  const field = entry.field
  if (field == null) return null
  return typeof field === 'string' ? field : undefined
}

function mapOf(entry: unknown): Record<string, string> | undefined {
  if (!isRecord(entry) || !isRecord(entry.values)) return undefined
  const map: Record<string, string> = {}
  for (const [raw, mapped] of Object.entries(entry.values)) if (typeof mapped === 'string') map[raw] = mapped
  return map
}

function findRow(mappings: MappingRow[], field: string, kind: MappingRow['kind']): MappingRow | undefined {
  return mappings.find(row => row.kind === kind && matches(row, field))
}

/**
 * Read one period into a spec run input.
 * Throws the joined `checkBindings` errors before any query. `field: null` and an attribute's `column: null` are warnings and are listed on the report.
 * A missing value or a negative measure is left unset (the executor reports it) and listed on the report. Nothing is filled with 0.
 * An explicit `dataPeriod` that differs from `scheme.period` reads that month. Windowed measures resolve against `scheme.range`
 * shifted by that many months (a day past the target month is clamped). `rangeOverride` is that shifted range, for the caller
 * to copy onto the spec before `runSpec`. The executor itself is unchanged and still reads `scheme.range`.
 */
export async function buildSpecInput(opts: SpecInputOptions): Promise<{ input: SpecRunInput; report: SpecInputReport; rangeOverride?: { from: string; to: string } }> {
  const started = Date.now()
  const { ds, mappings, spec, bindings, period } = opts
  if (opts.dataPeriod != null) parsePeriod(opts.dataPeriod)
  const checked = checkBindings(spec, bindings, mappings)
  if (checked.errors.length) throw new Error(checked.errors.join('\n'))

  const schemeRange = spec.scheme?.range
  if (!schemeRange?.from || !schemeRange?.to) throw new Error('计算说明缺少 scheme.range')
  const anchor = schemePeriodOf(spec, period)
  const requested = opts.dataPeriod
  let readPeriod = period
  let trialShift = false
  if (requested != null && requested !== anchor) {
    readPeriod = requested
    trialShift = true
  }
  const windowRange = trialShift ? shiftRange(schemeRange, monthDelta(anchor, readPeriod)) : schemeRange
  const scope = spec.scheme?.scope?.values
  if (!Array.isArray(scope)) throw new Error('计算说明 scheme.scope.values 必须是城市列表')
  const cities: string[] = []
  const seenCity = new Set<string>()
  for (const city of scope) {
    if (typeof city !== 'string' || !city) throw new Error('计算说明 scheme.scope.values 里的城市必须是文字')
    if (seenCity.has(city)) continue
    seenCity.add(city)
    cities.push(city)
  }
  const base = monthSpan(readPeriod)
  const entityRow = mappings.find(row => row.kind === 'entity' && row.target === bindings.entity)
  if (!entityRow?.sql) throw new Error(`实体「${bindings.entity}」没有 sql，对象要写整段查询`)

  const jobs: Array<{ sql: string; params: BindParams }> = []
  const jobIndex = new Map<string, number>()
  const addJob = (sql: string, params: BindParams): number => {
    const key = `${sql}\0${params.city}\0${params.from}\0${params.to}\0${params.period}`
    const existing = jobIndex.get(key)
    if (existing !== undefined) return existing
    const index = jobs.length
    jobIndex.set(key, index)
    jobs.push({ sql, params })
    return index
  }
  const addSpan = (sql: string, span: Span): number[] => {
    if (sql.includes('{city}')) return cities.map(city => addJob(sql, { city, from: span.from, to: span.to, period: span.period }))
    return [addJob(sql, { city: bindings.city || cities[0] || '', from: span.from, to: span.to, period: span.period })]
  }

  const entityJobs = cities.map(city => ({ city, job: addJob(entityRow.sql!, { city, from: base.from, to: base.to, period: base.period }) }))

  const gaps: SpecInputGap[] = []
  const unmatched: SpecUnmatchedValue[] = []
  const unbound: SpecInputReport['unbound'] = []
  const hitState = new Map<string, HitState>()
  const order: string[] = []
  const hitOf = (id: string): HitState => {
    let hit = hitState.get(id)
    if (!hit) {
      hit = { objects: 0, days: 0, seen: new Set() }
      hitState.set(id, hit)
    }
    return hit
  }
  const track = (id: string): void => {
    order.push(id)
    hitOf(id)
  }
  const markObject = (id: string, objectId: string): void => {
    const hit = hitOf(id)
    if (hit.seen.has(objectId)) return
    hit.seen.add(objectId)
    hit.objects += 1
  }
  const markDay = (id: string, objectId: string): void => {
    hitOf(id).days += 1
    markObject(id, objectId)
  }
  const pushGap = (gap: SpecInputGap): void => {
    gaps.push(gap)
  }
  const pushUnmatched = (item: SpecUnmatchedValue, period?: 'previous'): void => {
    unmatched.push(item)
    pushGap({
      id: item.id,
      ...(item.object ? { object: item.object } : {}),
      ...(item.date ? { date: item.date } : {}),
      ...(period ? { period } : {}),
      reason: 'unmatched',
      value: item.value,
    })
  }
  const failCell = (id: string, cell: Cell, where: { object?: string; date?: string; period?: 'previous' }): void => {
    if (!cell.ok && cell.reason === 'unmatched') {
      pushUnmatched({ id, ...(where.object ? { object: where.object } : {}), ...(where.date ? { date: where.date } : {}), raw: cell.raw ?? '', value: String(cell.value ?? '') }, where.period)
      return
    }
    pushGap({
      id,
      ...(where.object ? { object: where.object } : {}),
      ...(where.date ? { date: where.date } : {}),
      ...(where.period ? { period: where.period } : {}),
      reason: cell.ok ? 'missing' : cell.reason === 'negative' ? 'negative' : 'missing',
      ...(!cell.ok && cell.reason === 'negative' && cell.value !== undefined ? { value: cell.value } : {}),
    })
  }

  interface MeasurePlan {
    id: string
    current: Span
    wantMonth: boolean
    dailyJobs: number[] | null
    monthJobs: number[] | null
    previousJobs: number[] | null
    previousMode: 'aggregate' | 'avg' | 'last' | null
    previousSpan: Span | null
  }
  interface KeyedPlan {
    id: string
    jobs: number[]
    per: 'entity' | 'all'
    read: (raw: unknown) => Cell
    slot: 'param' | 'fact'
  }
  interface DayFactPlan {
    id: string
    jobs: number[]
    span: Span
    read: (raw: unknown) => Cell
  }
  interface ColumnFactPlan {
    id: string
    column: string
    read: (raw: unknown) => Cell
  }

  const measurePlans: MeasurePlan[] = []
  const keyedPlans: KeyedPlan[] = []
  const dayFactPlans: DayFactPlan[] = []
  const columnFacts: ColumnFactPlan[] = []

  const rowOrThrow = (id: string, field: string, kind: MappingRow['kind']): MappingRow => {
    const row = findRow(mappings, field, kind)
    if (!row) throw new Error(`输入 ${id} 的字段「${field}」在映射里不存在`)
    return row
  }

  for (const attr of spec.entity?.attributes ?? []) {
    const entry = bindings.attributes?.[attr.id]
    if (unboundAttribute(entry)) {
      unbound.push({ id: attr.id, kind: '属性', ...noteField(entry) })
      continue
    }
    track(attr.id)
  }

  for (const measure of spec.inputs?.measures ?? []) {
    const entry = bindings.inputs?.[measure.id]
    if (fieldOf(entry) === null) {
      unbound.push({ id: measure.id, ...noteField(entry) })
      continue
    }
    const field = fieldOf(entry)
    if (typeof field !== 'string') continue
    track(measure.id)
    const row = rowOrThrow(measure.id, field, 'measure')
    const current = measureSpan(measure, readPeriod, windowRange, false, trialShift)
    const wantMonth = wantsMonthValue(measure)
    const daily = measure.grain === 'day'
    let previousMode: MeasurePlan['previousMode'] = null
    if (measure.previous) {
      if (measure.grain === 'month' || measure.monthly == null || measure.monthly === 'sum') previousMode = 'aggregate'
      else if (measure.monthly === 'avg') previousMode = 'avg'
      else if (measure.monthly === 'last') previousMode = 'last'
    }
    const previousSpan = previousMode ? measureSpan(measure, readPeriod, windowRange, true, trialShift) : null
    measurePlans.push({
      id: measure.id,
      current,
      wantMonth,
      dailyJobs: daily ? addSpan(measureSql(row, { daily: true }), current) : null,
      monthJobs: wantMonth ? addSpan(measureSql(row, { daily: false }), current) : null,
      previousJobs: previousMode === 'aggregate' && previousSpan
        ? addSpan(measureSql(row, { daily: false }), previousSpan)
        : previousMode && previousSpan
          ? addSpan(measureSql(row, { daily: true }), previousSpan)
          : null,
      previousMode,
      previousSpan,
    })
  }

  for (const param of spec.inputs?.params ?? []) {
    if (param.origin !== 'issued') continue
    const entry = bindings.inputs?.[param.id]
    if (fieldOf(entry) === null) {
      unbound.push({ id: param.id, ...noteField(entry) })
      continue
    }
    const field = fieldOf(entry)
    if (typeof field !== 'string') continue
    track(param.id)
    const row = rowOrThrow(param.id, field, 'param')
    keyedPlans.push({
      id: param.id,
      jobs: addSpan(measureSql(row, { daily: false }), base),
      per: param.per === 'all' ? 'all' : 'entity',
      read: readParam,
      slot: 'param',
    })
  }

  for (const fact of spec.inputs?.facts ?? []) {
    if (fact.origin !== 'data') continue
    const entry = bindings.inputs?.[fact.id]
    const column = columnOf(entry)
    const field = fieldOf(entry)
    if (field === null && !(fact.grain === 'month' && column)) {
      unbound.push({ id: fact.id, ...noteField(entry) })
      continue
    }
    track(fact.id)
    const map = mapOf(entry)
    const read = (raw: unknown): Cell => readFact(fact, raw, map)
    if (fact.grain === 'month' && column && field == null) {
      columnFacts.push({ id: fact.id, column, read })
      continue
    }
    if (typeof field !== 'string') continue
    if (fact.grain === 'day') {
      const row = rowOrThrow(fact.id, field, 'day')
      dayFactPlans.push({ id: fact.id, jobs: addSpan(measureSql(row, { daily: true }), base), span: base, read })
    } else if (fact.grain === 'month' || fact.grain === 'all') {
      const row = rowOrThrow(fact.id, field, 'fact')
      keyedPlans.push({
        id: fact.id,
        jobs: addSpan(measureSql(row, { daily: false }), base),
        per: fact.grain === 'all' ? 'all' : 'entity',
        read,
        slot: 'fact',
      })
    }
  }

  const results = await mapLimit(jobs, LOAD_PARALLEL, async job => {
    const result = await ds.query(job.sql, {
      city: job.params.city,
      from: job.params.from,
      to: job.params.to,
      period: job.params.period,
    }, { maxRows: MAX_ROWS })
    if (result.truncated) throw new Error(`查询被截断（超过 ${MAX_ROWS} 行）`)
    return result.rows
  })
  const rowsOf = (indexes: number[]): Record<string, Scalar>[] => {
    const rows: Record<string, Scalar>[] = []
    for (const index of indexes) {
      const part = results[index]
      if (part) rows.push(...part)
    }
    return rows
  }

  const drafts: Draft[] = []
  const seenId = new Set<string>()
  for (const item of entityJobs) {
    for (const row of results[item.job] ?? []) {
      if (row.key == null || row.key === '') continue
      const id = String(row.key)
      if (seenId.has(id)) continue
      seenId.add(id)
      const name = row.name == null || String(row.name).trim() === '' ? undefined : String(row.name)
      drafts.push({
        id,
        ...(name ? { name } : {}),
        city: item.city,
        row,
        attributes: {},
        measures: {},
        params: {},
        facts: {},
        days: new Map(),
        previous: {},
      })
    }
  }
  const draftById = new Map(drafts.map(draft => [draft.id, draft]))
  const ensureDay = (draft: Draft, date: string): DayDraft => {
    let day = draft.days.get(date)
    if (!day) {
      day = { date, measures: {}, facts: {} }
      draft.days.set(date, day)
    }
    return day
  }
  const rawColumn = (draft: Draft, column: string): unknown => (column === 'city' ? draft.city : draft.row[column])

  for (const attr of spec.entity?.attributes ?? []) {
    const entry = bindings.attributes?.[attr.id]
    if (unboundAttribute(entry)) continue
    const map = mapOf(entry)
    const column = columnOf(entry)
    for (const draft of drafts) {
      const cell = readAttribute(attr, rawColumn(draft, column), map)
      if (!cell.ok) {
        failCell(attr.id, cell, { object: draft.id })
        continue
      }
      if (typeof cell.value === 'boolean') continue
      draft.attributes[attr.id] = cell.value
      markObject(attr.id, draft.id)
    }
  }

  const indexDaily = (rows: Record<string, Scalar>[], span: Span, read: (raw: unknown) => Cell): Map<string, Map<string, Cell>> => {
    const table = new Map<string, Map<string, Cell>>()
    for (const row of rows) {
      if (row.key == null || row.key === '') continue
      const objectId = String(row.key)
      if (!draftById.has(objectId)) continue
      const date = dayKey(row.date)
      if (!date || date < span.from || date > span.to) continue
      let dates = table.get(objectId)
      if (!dates) {
        dates = new Map()
        table.set(objectId, dates)
      }
      if (dates.has(date)) continue
      dates.set(date, read(row.value))
    }
    return table
  }

  for (const plan of measurePlans) {
    const okObjects = new Set<string>()
    const gapObjects = new Set<string>()
    if (plan.dailyJobs) {
      const table = indexDaily(rowsOf(plan.dailyJobs), plan.current, takeCount)
      for (const [objectId, dates] of table) {
        const draft = draftById.get(objectId)!
        for (const [date, cell] of dates) {
          if (!cell.ok) {
            gapObjects.add(objectId)
            failCell(plan.id, cell, { object: objectId, date })
            continue
          }
          if (typeof cell.value !== 'number') continue
          ensureDay(draft, date).measures[plan.id] = cell.value
          markDay(plan.id, objectId)
          okObjects.add(objectId)
        }
      }
    }
    if (plan.monthJobs) {
      applyKeyed(plan.id, rowsOf(plan.monthJobs), false, (draft, value) => {
        if (typeof value === 'number') draft.measures[plan.id] = value
      })
    } else {
      for (const draft of drafts) {
        if (okObjects.has(draft.id) || gapObjects.has(draft.id)) continue
        pushGap({ id: plan.id, object: draft.id, reason: 'missing' })
      }
    }
    if (plan.previousJobs && plan.previousSpan && plan.previousMode === 'aggregate') {
      applyKeyed(plan.id, rowsOf(plan.previousJobs), true, (draft, value) => {
        if (typeof value === 'number') draft.previous[plan.id] = value
      })
    } else if (plan.previousJobs && plan.previousSpan && (plan.previousMode === 'avg' || plan.previousMode === 'last')) {
      const table = indexDaily(rowsOf(plan.previousJobs), plan.previousSpan, takeCount)
      for (const draft of drafts) {
        const reduced = reduceDays(table.get(draft.id), plan.previousMode)
        if (!reduced.ok || typeof reduced.value !== 'number') {
          failCell(plan.id, reduced.ok ? { ok: false, reason: 'missing' } : reduced, { object: draft.id, period: 'previous' })
          continue
        }
        draft.previous[plan.id] = reduced.value
      }
    }
  }

  function applyKeyed(id: string, rows: Record<string, Scalar>[], previous: boolean, write: (draft: Draft, value: string | number | boolean) => void, read: (raw: unknown) => Cell = takeCount): void {
    const got = new Map<string, Cell>()
    for (const row of rows) {
      if (row.key == null || row.key === '') continue
      const objectId = String(row.key)
      if (!draftById.has(objectId) || got.has(objectId)) continue
      got.set(objectId, read(row.value))
    }
    for (const draft of drafts) {
      const cell = got.get(draft.id) ?? { ok: false as const, reason: 'missing' as const }
      if (!cell.ok) {
        failCell(id, cell, { object: draft.id, ...(previous ? { period: 'previous' as const } : {}) })
        continue
      }
      write(draft, cell.value)
      if (!previous) markObject(id, draft.id)
    }
  }

  function reduceDays(dates: Map<string, Cell> | undefined, mode: 'avg' | 'last'): Cell {
    if (!dates || dates.size === 0) return { ok: false, reason: 'missing' }
    const keys = [...dates.keys()].sort()
    if (mode === 'last') return dates.get(keys[keys.length - 1]!)!
    const nums: number[] = []
    for (const key of keys) {
      const cell = dates.get(key)!
      if (!cell.ok) return cell
      if (typeof cell.value !== 'number') return { ok: false, reason: 'missing' }
      nums.push(cell.value)
    }
    const sum = nums.reduce((total, value) => total + value, 0)
    return { ok: true, value: sum / nums.length }
  }

  const inputParams: Record<string, number | string> = {}
  const inputFacts: Record<string, unknown> = {}

  for (const plan of keyedPlans) {
    const rows = rowsOf(plan.jobs)
    if (plan.per === 'all') {
      applyAll(plan.id, rows, plan.read, value => {
        if (plan.slot === 'param') {
          if (typeof value === 'number' || typeof value === 'string') inputParams[plan.id] = value
        } else {
          inputFacts[plan.id] = value
        }
      })
      continue
    }
    applyKeyed(plan.id, rows, false, (draft, value) => {
      if (plan.slot === 'param') {
        if (typeof value === 'number' || typeof value === 'string') draft.params[plan.id] = value
      } else {
        draft.facts[plan.id] = value
      }
    }, plan.read)
  }

  for (const plan of dayFactPlans) {
    const table = indexDaily(rowsOf(plan.jobs), plan.span, plan.read)
    const seen = new Set<string>()
    for (const [objectId, dates] of table) {
      const draft = draftById.get(objectId)!
      for (const [date, cell] of dates) {
        if (!cell.ok) {
          failCell(plan.id, cell, { object: objectId, date })
          continue
        }
        ensureDay(draft, date).facts[plan.id] = cell.value
        markDay(plan.id, objectId)
        seen.add(objectId)
      }
    }
    for (const draft of drafts) {
      if (seen.has(draft.id)) continue
      const hadGap = gaps.some(gap => gap.id === plan.id && gap.object === draft.id)
      if (hadGap) continue
      pushGap({ id: plan.id, object: draft.id, reason: 'missing' })
    }
  }

  for (const plan of columnFacts) {
    for (const draft of drafts) {
      const cell = plan.read(rawColumn(draft, plan.column))
      if (!cell.ok) {
        failCell(plan.id, cell, { object: draft.id })
        continue
      }
      draft.facts[plan.id] = cell.value
      markObject(plan.id, draft.id)
    }
  }

  function applyAll(id: string, rows: Record<string, Scalar>[], read: (raw: unknown) => Cell, write: (value: string | number | boolean) => void): void {
    const cells: Cell[] = []
    for (const row of rows) {
      const cell = read(row.value)
      if (!cell.ok && cell.reason === 'missing') continue
      cells.push(cell)
    }
    if (cells.length === 0) {
      pushGap({ id, reason: 'missing' })
      return
    }
    const first = cells[0]!
    const same = first.ok && cells.every(cell => cell.ok && cell.value === first.value)
    if (!same) {
      if (!first.ok && first.reason === 'unmatched' && cells.length === 1) failCell(id, first, {})
      else pushGap({ id, reason: 'missing' })
      return
    }
    write(first.value)
    hitOf(id).objects = 1
  }

  drafts.sort((a, b) => cmp(a.id, b.id))
  gaps.sort((a, b) => cmp(a.id, b.id) || cmp(a.object ?? '', b.object ?? '') || cmp(a.date ?? '', b.date ?? '') || cmp(a.period ?? '', b.period ?? '') || cmp(a.reason, b.reason))
  unmatched.sort((a, b) => cmp(a.id, b.id) || cmp(a.object ?? '', b.object ?? '') || cmp(a.date ?? '', b.date ?? ''))
  unbound.sort((a, b) => cmp(a.id, b.id))

  const objects: SpecObjectInput[] = drafts.map(draft => {
    const days = [...draft.days.values()]
      .sort((a, b) => cmp(a.date, b.date))
      .map(day => {
        const out: NonNullable<SpecObjectInput['days']>[number] = { date: day.date, measures: day.measures }
        if (Object.keys(day.facts).length) out.facts = day.facts
        return out
      })
    const out: SpecObjectInput = { id: draft.id, attributes: draft.attributes, measures: draft.measures }
    if (draft.name) out.name = draft.name
    if (Object.keys(draft.params).length) out.params = draft.params
    if (Object.keys(draft.facts).length) out.facts = draft.facts
    if (days.length) out.days = days
    if (Object.keys(draft.previous).length) out.previous = { measures: draft.previous }
    return out
  })

  const input: SpecRunInput = { versionId: opts.versionId ?? spec.scheme?.versionId ?? '', objects }
  if (Object.keys(inputParams).length) input.params = inputParams
  if (Object.keys(inputFacts).length) input.facts = inputFacts

  return {
    input,
    report: {
      objects: objects.length,
      hits: order.map(id => {
        const hit = hitOf(id)
        return { id, objects: hit.objects, days: hit.days }
      }),
      missing: gaps,
      unbound,
      unmatchedValues: unmatched,
      queries: jobs.length,
      elapsedMs: Date.now() - started,
      dataPeriod: readPeriod,
    },
    ...(trialShift ? { rangeOverride: windowRange } : {}),
  }
}
