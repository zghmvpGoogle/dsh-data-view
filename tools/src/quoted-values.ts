// What a number tagged quoted may be when it names the library object it comes from (ref): a number written in that
// object (a weight, an anchor's score, a payout amount), a constant target of the object's metric, or for a grade rule
// the target or safety line of the row's group. Nothing under `meta` (source blocks, confidence) counts.
import type { LibraryDoc } from '@dsa/library-host/client'
import { displayTolerance } from './column-formula.ts'

type Rec = Record<string, unknown>
const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

interface GradeLine { group: Record<string, string>; targetLine?: number; safetyLine?: number }

function objectOf(doc: LibraryDoc, id: string): Rec | null {
  if (id.startsWith('param:')) {
    const rule = id.slice('param:'.length).split(':')[0] ?? ''
    return objectOf(doc, rule)
  }
  if (isRecord(doc.aggregation) && doc.aggregation.id === id) return doc.aggregation as Rec
  const lists = [doc.entities, doc.measures, doc.metrics, doc.targets, doc.scoringRules, doc.gradeRules, doc.payoutRules, doc.overrides]
  for (const list of lists) {
    const found = Array.isArray(list) ? list.find(object => isRecord(object) && object.id === id) : undefined
    if (isRecord(found)) return found
  }
  return null
}

/** The library has an object with this id (a param id: its scoring rule). */
export function hasObject(doc: LibraryDoc, id: string): boolean {
  return objectOf(doc, id) !== null
}

/** Numbers of an object, those written in its scheme text included (达成目标值：24% → 24); an id or a key has none. */
function numbersIn(value: unknown, out: number[] = []): number[] {
  if (typeof value === 'number') { if (Number.isFinite(value)) out.push(value) }
  else if (typeof value === 'string') { if (/[\u4e00-\u9fff%％]/u.test(value)) for (const hit of value.matchAll(/\d+(?:\.\d+)?/g)) out.push(Number(hit[0])) }
  else if (Array.isArray(value)) for (const item of value) numbersIn(item, out)
  else if (isRecord(value)) for (const [key, inner] of Object.entries(value)) if (key !== 'meta') numbersIn(inner, out)
  return out
}

/** Metrics an object names: its own metric, a scoring rule's sub-items' metrics. */
function metricsIn(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) metricsIn(item, out)
  else if (isRecord(value)) {
    if (typeof value.metric === 'string') out.add(value.metric)
    for (const [key, child] of Object.entries(value)) if (key !== 'meta') metricsIn(child, out)
  }
  return out
}

/**
 * Numbers a quoted number with this ref may be; null when the ref is not an object of the library, or a target it
 * rests on is issued per station (param_view): that value is in the data, not the scheme.
 */
function quotedNumbers(doc: LibraryDoc, id: string): number[] | null {
  const object = objectOf(doc, id)
  if (!object) return null
  const metrics = metricsIn(object)
  if (Array.isArray(doc.metrics) && doc.metrics.some(m => isRecord(m) && m.id === id)) metrics.add(id)
  const targets = (Array.isArray(doc.targets) ? doc.targets : []).filter((t): t is Rec => isRecord(t) && (t.id === id || (typeof t.metric === 'string' && metrics.has(t.metric))))
  if (targets.some(t => typeof t.value !== 'number')) return null
  const numbers = numbersIn(object)
  for (const target of targets) numbersIn(target, numbers)
  return numbers
}

function gradeLines(doc: LibraryDoc, id: string): GradeLine[] | null {
  const rule = Array.isArray(doc.gradeRules) ? doc.gradeRules.find(r => isRecord(r) && r.id === id) : undefined
  if (!isRecord(rule) || !Array.isArray(rule.lines)) return null
  return rule.lines.filter(isRecord).map(line => ({
    group: isRecord(line.group) ? Object.fromEntries(Object.entries(line.group).map(([k, v]) => [k, String(v)])) : {},
    ...(typeof line.targetLine === 'number' ? { targetLine: line.targetLine } : {}),
    ...(typeof line.safetyLine === 'number' ? { safetyLine: line.safetyLine } : {}),
  }))
}

function same(value: number, v: number, text: string | undefined): boolean {
  const tolerance = displayTolerance(v, text) + 1e-9 * Math.max(1, Math.abs(v))
  // a target kept as 0.9604 is shown as 96.04%
  const percent = text !== undefined && /[%％]/.test(text)
  return Math.abs(value - v) <= tolerance || (percent && (Math.abs(value * 100 - v) <= tolerance || Math.abs(value / 100 - v) <= tolerance))
}

const shown = (values: readonly number[]): string => [...new Set(values.map(v => String(Math.round(v * 1e6) / 1e6)))].slice(0, 12).join('、')

/**
 * Whether the numbers a quoted cell under `id` may be are the scheme's own list (a weight, a per-order rate), not a
 * grade line checked by the row's group, nor a target issued per station.
 */
export function schemeList(doc: LibraryDoc, id: string, header = ''): boolean {
  if (gradeLines(doc, id)?.length && /目标线|安全线|合格线/.test(header)) return false
  return quotedNumbers(doc, id) !== null
}

/**
 * A quoted number that names `id`: null when `v` is one of that object's numbers; else why not, in Chinese.
 * For a grade rule a column named 目标线 / 安全线 (合格线) is held to that line, of the row's group when a text cell of the
 * row names it (站点难度 A), so a line moved to another group or swapped with the other line is refused.
 */
export function quotedProblem(doc: LibraryDoc, id: string, v: number, text: string | undefined, header = '', row: Readonly<Record<string, string>> = {}): string | null {
  const lines = gradeLines(doc, id)
  const field = /目标线/.test(header) ? 'targetLine' : /安全线|合格线/.test(header) ? 'safetyLine' : null
  if (lines?.length && field) {
    const ofRow = lines.filter(line => {
      const keys = Object.entries(line.group)
      return keys.length > 0 && keys.every(([key, want]) => Object.entries(row).some(([label, got]) => (label === key || key.endsWith(label) || label.endsWith(key)) && got === want))
    })
    const pick = ofRow.length ? ofRow : lines
    const allowed = pick.map(line => line[field]).filter((n): n is number => typeof n === 'number')
    if (allowed.some(value => same(value, v, text))) return null
    const which = field === 'targetLine' ? '目标线' : '安全线'
    const group = ofRow.length ? `（${Object.entries(ofRow[0]!.group).map(([k, g]) => `${k} ${g}`).join('、')}）` : ''
    return `写的是 ${text ?? v}，但评级规则 ${id}${group}的${which}是 ${shown(allowed)}`
  }
  const numbers = quotedNumbers(doc, id)
  if (!numbers) return null
  if (numbers.some(value => same(value, v, text))) return null
  return `写的是 ${text ?? v}，但库对象 ${id} 里没有这个数（有 ${shown(numbers) || '无'}）。引自方案的数要是 ref 所指对象里写着的数；不是的话改 ref，或标 inferred`
}
