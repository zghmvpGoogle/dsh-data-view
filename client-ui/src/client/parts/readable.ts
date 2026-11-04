/**
 * Presentation helpers for conversation cards and the trace sidebar.
 * They only reshape text the tools already returned; they do not change payloads.
 */
import type { TaggedNumber } from '@dsa/fixtures'
import type { DataProvenance } from '@dsa/fixtures'
import { provenanceFrom, provenanceView } from './provenance.ts'
import { termOf } from './terms.ts'

/** A fact row as stored on a step card. */
export interface FactRow {
  label: string
  value: string | TaggedNumber
}

/** Library version fields needed to match a card's scheme text. */
export interface VersionLike {
  versionId: string
  label: string
  period: string
}

const KEY = /^[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+$/
const PERIOD = /\d{4}-\d{2}/
const runId = (): RegExp => /run-[0-9a-f]{8,}/g

/**
 * Display text of a fact value.
 * @param value - a string or a tagged number.
 * @returns the text a reader would see, or `''` when absent.
 */
export function factText(value: string | TaggedNumber | undefined): string {
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  return value.text ?? String(value.v)
}

/**
 * First `YYYY-MM` in a label, path or sentence.
 * @param text - any card string.
 * @returns the period, or null.
 */
export function periodIn(text: string): string | null {
  return PERIOD.exec(text)?.[0] ?? null
}

/**
 * Period encoded in a version id (`scheme:城市:2026-10`).
 * @param versionId - library version id.
 * @returns the period, or null.
 */
export function periodOfVersion(versionId: string): string | null {
  const parts = versionId.split(':')
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    if (part !== undefined && /^\d{4}-\d{2}$/.test(part)) return part
  }
  return periodIn(versionId)
}

/**
 * Readable stand-in for a version id while the catalogue is loading.
 * Never returns the raw id.
 * @param versionId - library version id.
 * @returns city and period, or a generic label.
 */
export function fallbackVersionName(versionId: string): string {
  const period = periodOfVersion(versionId)
  const city = versionId.split(':').find(part => /[\u4e00-\u9fff]/.test(part))
  if (city && period) return `${city} ${period}`
  if (period) return period
  return '方案版本'
}

/**
 * Match a card hint (version id, Chinese label, or a `、`-joined list) to a catalogue entry.
 * @param versions - `dsaLibrary.list()` rows, when loaded.
 * @param hint - scheme label or version id from the card.
 * @returns the version id, or null.
 */
export function matchVersion(versions: readonly VersionLike[] | undefined, hint: string | null): string | null {
  if (!hint || !versions?.length) return null
  const hints = hint.split('、').map(part => part.trim()).filter(Boolean)
  for (const item of hints) {
    const exact = versions.find(version => version.versionId === item || version.label === item)
    if (exact) return exact.versionId
  }
  const fuzzy = versions.find(version => hints.some(item => item.includes(version.label) || version.label.includes(item)))
  return fuzzy?.versionId ?? null
}

/**
 * Object id → Chinese name, from a library document.
 * @param doc - library document, or null while loading.
 * @returns the map; empty when there is no document.
 */
export function nameMap(doc: { [key: string]: unknown } | null | undefined): Map<string, string> {
  const map = new Map<string, string>()
  if (!doc) return map
  const lists = [doc.measures, doc.metrics, doc.overrides, doc.gradeRules, doc.payoutRules, doc.targets, doc.entities, doc.scoringRules]
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const row = item as { id?: unknown; name?: unknown; item?: unknown }
      const id = typeof row.id === 'string' ? row.id : ''
      const named = typeof row.name === 'string' && row.name ? row.name : typeof row.item === 'string' ? row.item : ''
      if (id && named && named !== id) map.set(id, named)
    }
  }
  return map
}

/** Chinese name for a rule id, or a short kind word. Empty when the id should only be an identifier. */
export function nameOfId(id: string, names: ReadonlyMap<string, string>): string {
  const direct = names.get(id)
  if (direct) return direct
  if (id.endsWith('sample-city.json')) return '样例城市'
  const slash = id.split('/')
  const rule = slash.length === 2 ? slash[1] ?? '' : id
  const named = names.get(rule)
  if (named) return named
  if (rule.startsWith('override_')) return '覆盖规则'
  if (rule.startsWith('grade_')) return '评级规则'
  if (rule.startsWith('payout_')) return '奖惩规则'
  if (id.startsWith('reference/')) return '方案文件'
  return ''
}

/**
 * Chinese name from the loaded library, or `''` when the id itself should be shown.
 * Generic kind words (`覆盖规则`) are not a name.
 * @param id - object id, optionally `station/rule`.
 * @param names - object id → Chinese name.
 * @returns the name, or `''`.
 */
export function mappedName(id: string, names: ReadonlyMap<string, string>): string {
  const keys = id.includes('/') ? [id, ...id.split('/').filter(Boolean)] : [id]
  for (const key of keys) {
    const named = names.get(key)
    if (named && named !== key && /[\u4e00-\u9fff]/.test(named)) return named
  }
  return ''
}

/** The import tool writes `dryRun`; readers should see 预演. */
export function showDryRun(text: string): string {
  return text.replace(/dryRun/g, '预演')
}

/** First `max` Unicode scalar values, with … when clipped. */
export function clipChars(text: string, max: number): string {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  return `${chars.slice(0, max).join('')}…`
}

/** Drop a trailing data-source phrase that the row tag already says (the tag comes from the one provenance reading). */
export function summaryWithoutSource(summary: string, dataSource: string | undefined): string {
  const provenance = dataSource ? provenanceFrom({ label: dataSource }) : null
  const parts = summary.split(' · ').map(part => part.trim()).filter(Boolean)
  const kept = parts
    .filter(part => !provenance || !saysSource(part, provenance.kind, provenanceView(provenance).tag, dataSource ?? ''))
    .map(part => termOf(part))
  return kept.join(' · ')
}

/** Whether a summary part only repeats the source the tag already shows. */
function saysSource(text: string, kind: DataProvenance['kind'], tag: string, dataSource: string): boolean {
  if (text === tag || text === dataSource) return true
  if (kind === 'sample') return text.includes('样例')
  if (kind === 'synthetic') return text.includes('合成')
  if (kind === 'custom') return text.includes('自定义')
  return dataSource.includes(text)
}

/** Template name in Chinese, plus anchors as `88% → 0 分 · …`. */
export function formatTemplate(raw: string): { name: string; anchors: string } {
  const parts = raw.split(' · ').map(part => part.trim()).filter(Boolean)
  const head = parts[0] ?? ''
  const anchors = parts.slice(1).map(formatAnchor).filter(Boolean).join(' · ')
  return { name: termOf(head), anchors }
}

function formatAnchor(raw: string): string {
  const matched = /^(.+?)(?:→|->|=>)(.+)$/.exec(raw.trim())
  if (!matched) return termOf(raw.trim())
  const left = trimNumeric(matched[1] ?? '')
  const rightRaw = (matched[2] ?? '').trim()
  const right = /分$/.test(rightRaw) ? rightRaw : `${trimNumeric(rightRaw)} 分`
  return `${left} → ${right}`
}

function trimNumeric(raw: string): string {
  const matched = /^(-?\d+(?:\.\d+)?)(.*)$/.exec(raw.trim())
  if (!matched || matched[1] === undefined) return raw.trim()
  const digits = matched[1].includes('.') ? matched[1].replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : matched[1]
  return `${digits}${matched[2] ?? ''}`
}

/**
 * One-line score conclusion, e.g. `19 / 20 个站点计分，中位数 89.8 分，4 个低于 80 分`.
 * @param facts - the step's fact rows.
 * @returns the sentence, or `''` when the facts do not describe a scoring run.
 */
export function scoreHeadline(facts: readonly FactRow[]): string {
  const byLabel = new Map(facts.map(fact => [fact.label, factText(fact.value)]))
  const participated = byLabel.get('参与计分') ?? ''
  const median = byLabel.get('中位数') ?? ''
  const below = byLabel.get('低于 80 分') ?? ''
  const parts: string[] = []
  const counted = /^(\d+)\s*\/\s*(\d+)\s*个站点/.exec(participated)
  const only = /^(\d+)\s*个站点/.exec(participated)
  if (counted) parts.push(`${counted[1]} / ${counted[2]} 个站点计分`)
  else if (only) parts.push(`${only[1]} 个站点计分`)
  else if (participated) parts.push(participated)
  if (median && median !== '—') parts.push(`中位数 ${median.replace(/\s*分$/, '')} 分`)
  const belowCount = /^(\d+)/.exec(below)
  if (belowCount) parts.push(`${belowCount[1]} 个低于 80 分`)
  return parts.join('，')
}

/** Split `89.8 分（白云站）` into the number and the station name. */
export function parseScorePoint(text: string): { value: string; name: string } {
  const matched = /^(.*?)（([^）]+)）\s*$/.exec(text.trim())
  if (!matched) return { value: text.trim(), name: '' }
  const name = matched[2] ?? ''
  if (/[\u4e00-\u9fff]/.test(name) || name.length > 12) return { value: (matched[1] ?? '').trim(), name }
  return { value: text.trim(), name: '' }
}

/** Badge for original-text cases. Label stays within 6 characters. */
export function testBadge(raw: string): { tone: 'ok' | 'warn' | 'error' | 'neutral'; label: string; title: string } {
  const title = raw.trim()
  if (!title) return { tone: 'neutral', label: '无用例', title: '没有原文用例' }
  if (/无法执行/.test(title) && !/\d+\s*\/\s*\d+/.test(title)) return { tone: 'warn', label: '无法执行', title }
  const matched = /(\d+)\s*\/\s*(\d+)/.exec(title)
  if (!matched) return { tone: 'neutral', label: '用例', title }
  const pass = Number(matched[1])
  const total = Number(matched[2])
  const failed = /未通过/.test(title) || pass < total
  const ratio = `${pass}/${total}`
  const full = failed ? `未过 ${ratio}` : `通过 ${ratio}`
  const label = Array.from(full).length <= 6 ? full : (failed ? '未通过' : '通过')
  return { tone: failed ? 'error' : pass === total ? 'ok' : 'warn', label, title }
}

/** Override hits, or a single “未命中” note. */
export function parseOverrides(raw: string): { empty: boolean; note: string; items: { name: string; detail: string }[] } {
  const text = raw.trim()
  if (!text || text === '未命中' || text.startsWith('未命中')) return { empty: true, note: text || '未命中', items: [] }
  const items = text.split('、').map(part => part.trim()).filter(Boolean).map(part => {
    const matched = /^(.+?)（(.+)）$/.exec(part)
    if (!matched) return { name: part, detail: '' }
    return { name: (matched[1] ?? part).trim(), detail: (matched[2] ?? '').trim() }
  })
  return { empty: items.length === 0, note: '', items }
}

/** Decision keys joined by `、`. Chinese sentences are not keys. */
export function parseDecisionKeys(raw: string): string[] {
  return raw.split(/[、,，]/).map(part => part.trim()).filter(part => KEY.test(part))
}

/** `代确认口径 bad-weather-blend：…` */
export function parseDecisionPremise(text: string): { key: string; body: string } | null {
  const matched = /代确认口径\s+([A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+)\s*[：:]\s*([\s\S]*)$/.exec(text)
  if (!matched || !matched[1]) return null
  return { key: matched[1], body: (matched[2] ?? '').trim() }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function mentionsKey(text: string, key: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(key)}(?![A-Za-z0-9_-])`).test(text)
}

/**
 * Decision keys an assumption is about: table keys it mentions, else the `代确认口径` / `决策` prefix.
 * @param text - assumption text.
 * @param known - keys in the loaded decision table; empty while loading.
 * @returns keys in mention order.
 */
export function assumptionKeys(text: string, known: readonly string[]): string[] {
  const mentioned = known.filter(key => mentionsKey(text, key))
  if (mentioned.length > 0) return mentioned
  const keys: string[] = []
  const premise = parseDecisionPremise(text)
  if (premise) keys.push(premise.key)
  for (const matched of text.matchAll(/决策\s+([A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+)/g)) {
    const key = matched[1]
    if (key && !keys.includes(key)) keys.push(key)
  }
  return keys
}

/** Assumption text with the decision key removed, so the title is not repeated. */
export function assumptionBody(text: string, keys: readonly string[]): string {
  const premise = parseDecisionPremise(text)
  if (premise && keys.length === 1 && keys[0] === premise.key) return tidy(premise.body)
  let body = text.replace(/代确认口径/g, '')
  for (const key of keys) {
    body = body.replace(new RegExp(`决策\\s*${escapeRegExp(key)}`, 'g'), '')
    body = body.replace(new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(key)}(?![A-Za-z0-9_-])`, 'g'), '')
  }
  return tidy(body)
}

/**
 * Red border only for an unconfirmed item that changes the conclusion.
 * Ordinary premises keep a neutral border.
 * @param item - assumption row.
 * @param confirmedNow - the analyst confirmed this mapping in the session.
 * @param keys - decision keys the row is about.
 * @returns whether the row should use the alert border.
 */
export function assumptionUrgent(
  item: { kind: string; text: string; confirmed: boolean },
  confirmedNow: boolean,
  keys: readonly string[],
): boolean {
  if (item.confirmed || confirmedNow) return false
  if (item.kind === 'mapping' || item.kind === 'change') return true
  return keys.length > 0 && item.kind === 'premise'
}

/** Pull `run-…` ids out of a footer sentence. */
export function splitRunIds(text: string): { text: string; ids: string[] } {
  const ids = [...new Set(text.match(runId()) ?? [])]
  const rest = tidy(text.replace(runId(), ' ').replace(/\s*·\s*(?:·\s*)+/g, ' · '))
  return { text: rest, ids }
}

/** `白云站（G20）` → name plus an identifier. Chinese parentheses stay in the name. */
export function splitNameId(text: string): { name: string; id: string | null } {
  const matched = /^(.+?)（([A-Za-z0-9_-]+)）$/.exec(text.trim())
  if (!matched || !matched[2] || /[\u4e00-\u9fff]/.test(matched[2])) return { name: text.trim(), id: null }
  return { name: (matched[1] ?? '').trim(), id: matched[2] }
}

/** A path, run id, version id, or internal object id. */
export function looksLikeId(value: string): boolean {
  if (looksLikePath(value)) return true
  if (/^run-[0-9a-f]{8,}$/.test(value)) return true
  if (/^[A-Za-z][\w.-]*:[\u4e00-\u9fff\w-]+:\d{4}-\d{2}$/.test(value)) return true
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value) && (value.includes('_') || /^[A-Z]/.test(value))) return true
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+){1,}$/.test(value)) return true
  if (/^b\d{1,4}(?:r\d+c\d+)?(?:i\d+)?$/.test(value) || /^blocks\[\d+\]$/.test(value)) return true
  return false
}

/** File path (`reference/2026-10/上海.json`, `engine/fixtures/sample-city.json`). */
export function looksLikePath(value: string): boolean {
  return /(?:^|\/)[^/]+\.[A-Za-z0-9]{1,8}$/.test(value) && value.includes('/')
}

/** One `id：reason` clause, when the whole string is a list of them. */
export interface IdClause {
  name: string
  id: string
  detail: string
}

/**
 * Parse `override_must_day：原因；G20/grade_monthly：原因`.
 * A semicolon inside a reason stays in that reason; a new clause starts only at `；` before another id.
 * @param text - a risk or fact sentence.
 * @param names - object names, possibly empty.
 * @returns the clauses, or null when the text is ordinary prose.
 */
export function humanizeClauses(text: string, names: ReadonlyMap<string, string>): IdClause[] | null {
  const source = text.trim()
  if (!source) return null
  const marks: { idStart: number; detailStart: number; id: string }[] = []
  const re = /(?:^|[；;])\s*([A-Za-z0-9_./:-]{2,})[：:]/g
  for (const matched of source.matchAll(re)) {
    const id = matched[1]
    if (!id || !looksLikeId(id)) continue
    const full = matched[0]
    const rel = full.lastIndexOf(id)
    if (rel < 0) continue
    const idStart = (matched.index ?? 0) + rel
    marks.push({ idStart, detailStart: idStart + id.length + 1, id })
  }
  const first = marks[0]
  if (!first) return null
  if (source.slice(0, first.idStart).replace(/[；;：:\s]/g, '') !== '') return null
  return marks.map((mark, index) => {
    const next = marks[index + 1]
    const raw = source.slice(mark.detailStart, next ? next.idStart : source.length)
    return { name: nameOfId(mark.id, names), id: mark.id, detail: clauseDetail(raw) }
  })
}

/** Drop separators left at a clause boundary, including an empty `；：`. */
function clauseDetail(raw: string): string {
  return raw
    .replace(/[；;]\s*[：:]/g, '；')
    .replace(/^[：:、，,；;\s]+/, '')
    .replace(/[：:、，,；;\s]+$/, '')
    .replace(/；\s*；+/g, '；')
    .trim()
}

/** A slice of prose, or an identifier that should follow its Chinese name. */
export type Segment = { kind: 'text'; text: string } | { kind: 'id'; value: string; label?: string }

/**
 * Pull paths and internal ids out of a sentence. The readable remainder comes first; ids follow.
 * @param text - card prose.
 * @param names - optional object names.
 * @returns segments. Empty text yields nothing.
 */
export function segmentReadable(text: string, names: ReadonlyMap<string, string> = new Map()): Segment[] {
  const hits = collectHits(text, names)
  if (hits.length === 0) {
    const cleaned = tidy(text)
    return cleaned ? [{ kind: 'text', text: cleaned }] : []
  }
  let prose = ''
  let cursor = 0
  for (const hit of hits) {
    prose += text.slice(cursor, hit.start)
    cursor = hit.end
  }
  prose += text.slice(cursor)
  const cleaned = tidy(prose)
  const segments: Segment[] = []
  if (cleaned) segments.push({ kind: 'text', text: cleaned })
  for (const hit of hits) {
    segments.push(hit.label ? { kind: 'id', value: hit.value, label: hit.label } : { kind: 'id', value: hit.value })
  }
  return segments
}

interface Hit { start: number; end: number; value: string; label: string }

function collectHits(text: string, names: ReadonlyMap<string, string>): Hit[] {
  const specs: { source: string; label: (value: string) => string }[] = [
    { source: String.raw`(?:~\/|(?:[\w.-]+\/)+)[\w.\u4e00-\u9fff-]+\.[A-Za-z0-9]{1,8}`, label: pathLabel },
    { source: String.raw`[A-Za-z][\w.-]*:[\u4e00-\u9fffA-Za-z0-9_-]+:\d{4}-\d{2}`, label: () => '' },
    { source: String.raw`(?:res|sc)_[A-Za-z0-9_.-]+@run-[0-9a-f]{8,}`, label: () => '' },
    { source: String.raw`run-[0-9a-f]{8,}`, label: () => '' },
    { source: String.raw`[A-Za-z][A-Za-z0-9_-]{0,32}\/[a-z][a-z0-9_]*(?:_[a-z0-9]+)+`, label: value => nameOfId(value, names) },
    { source: String.raw`[a-z][a-z0-9]*(?:_[a-z0-9]+){1,}`, label: value => nameOfId(value, names) },
    { source: String.raw`blocks\[\d+\]|b\d{1,4}(?:r\d+c\d+)?(?:i\d+)?`, label: () => '' },
  ]
  const found: Hit[] = []
  for (const spec of specs) {
    const re = new RegExp(spec.source, 'g')
    for (const matched of text.matchAll(re)) {
      const value = matched[0]
      const start = matched.index ?? 0
      found.push({ start, end: start + value.length, value, label: spec.label(value) })
    }
  }
  found.sort((left, right) => left.start - right.start || (right.end - right.start) - (left.end - left.start))
  const kept: Hit[] = []
  let end = -1
  for (const hit of found) {
    if (hit.start < end) continue
    kept.push(hit)
    end = hit.end
  }
  return kept
}

function pathLabel(value: string): string {
  if (value.endsWith('sample-city.json')) return '样例城市'
  if (value.startsWith('reference/')) return '方案文件'
  if (value.startsWith('data/')) return '数据文件'
  if (value.startsWith('engine/')) return '样例文件'
  return ''
}

/** Trim punctuation left behind when an id is lifted out of a sentence. */
export function tidy(text: string): string {
  return text
    .replace(/（\s*[，,]\s*/g, '（')
    .replace(/[，,]\s*）/g, '）')
    .replace(/（\s*）/g, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s*·\s*(?:·\s*)+/g, ' · ')
    .replace(/(?:^|\s)·\s*$/g, '')
    .replace(/^\s*·\s*/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[；;]\s*[：:]/g, '；')
    .replace(/^[：:、，,；;\s]+/, '')
    .replace(/[：:、，,；;\s]+$/, '')
    .replace(/；\s*；/g, '；')
    .trim()
}

const JARGON = new Set([
  'piecewise_linear', 'ratio_to_target', 'range_to_adjust', 'rule_table', 'daily_breach_penalty',
  'per_event_penalty', 'volume_incentive', 'grade_adjust', 'lines_rank', 'per_unit_pool',
  'allocate_by_multiple', 'rank_penalty', 'weight', 'adjust', 'grade', 'payout',
])

/** Replace known English template and category words. Other words stay. */
export function translateJargon(text: string): string {
  return text.replace(/[A-Za-z][A-Za-z0-9_]*/g, word => (JARGON.has(word) ? termOf(word) : word))
}
