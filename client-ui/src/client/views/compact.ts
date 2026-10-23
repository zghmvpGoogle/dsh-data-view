/**
 * Pure helpers behind the compact chat cards (docs/ui-guidelines.md 4.10): show the exceptions, merge what repeats,
 * and name what a toggle opens. Kept apart from the components so tests can run them.
 */

/** Checks split into the ones that need attention (shown) and the ones that passed (folded). */
export function splitChecks<T extends { state: string }>(checks: readonly T[], passed: (state: string) => boolean = state => state === 'pass' || state === 'done'): { problems: T[]; passed: T[] } {
  const problems: T[] = []
  const ok: T[] = []
  for (const check of checks) (passed(check.state) ? ok : problems).push(check)
  return { problems, passed: ok }
}

/** One line for a set of checks: 9 项检查全部通过 / 2 项需注意 / 1 项未通过、1 项需注意. */
export function checksLead(checks: readonly { state: string }[]): string {
  const failed = checks.filter(check => check.state === 'fail' || check.state === 'error').length
  const warned = checks.filter(check => check.state === 'warning').length
  if (failed === 0 && warned === 0) return checks.length > 0 ? `${checks.length} 项检查全部通过` : '没有检查项'
  return [failed ? `${failed} 项未通过` : '', warned ? `${warned} 项需注意` : ''].filter(Boolean).join('、')
}

/**
 * The basis every reconciliation difference shares, when they all share one: same item, same reason, no decision
 * keys and no alternative causes. The card then says it once above the table instead of on every row.
 * @returns `{ field, basis, cause }`, or null when the rows differ.
 */
export function uniformBasis(rows: readonly { field: string; cause: string; note: string; decisionKeys: readonly string[]; candidates: readonly { label: string }[] }[]): { field: string; basis: string; cause: string } | null {
  const first = rows[0]
  if (!first || rows.length < 2) return null
  const basisOf = (row: typeof first): string => row.candidates[0]?.label ?? row.note
  const basis = basisOf(first)
  for (const row of rows) {
    if (row.field !== first.field || row.cause !== first.cause || basisOf(row) !== basis) return null
    if (row.decisionKeys.length > 0 || row.candidates.length > 1) return null
  }
  return { field: first.field, basis, cause: first.cause }
}

/**
 * Short tab labels for the evidence of one reply: a prefix most titles share (“配送准时率 · …”) is dropped,
 * other titles stay whole. A title without “ · ” is kept.
 */
export function evidenceTabLabels(titles: readonly string[]): string[] {
  const prefixOf = (title: string): string | null => {
    const at = title.indexOf(' · ')
    return at > 0 ? title.slice(0, at) : null
  }
  const counts = new Map<string, number>()
  for (const title of titles) {
    const prefix = prefixOf(title)
    if (prefix) counts.set(prefix, (counts.get(prefix) ?? 0) + 1)
  }
  let common: string | null = null
  for (const [prefix, count] of counts) if (count >= 2 && (common === null || count > (counts.get(common) ?? 0))) common = prefix
  return titles.map(title => (common !== null && prefixOf(title) === common ? title.slice(common.length + 3) : title))
}

/** A change line as the proposal card groups it. `city` and `baseName` are set for multi-city dry runs. */
export interface GroupableLine {
  key: string
  objectName: string
  baseName?: string | undefined
  city?: string | undefined
  field: string
  path?: string | undefined
  before: string
  after: string
}

/**
 * A field that only engineers read: a formula's structure (`formula.ast`), dependency lists, machine-readable
 * blocks. The card folds them behind「查看全部修改操作」; the readable formula and texts stay visible.
 */
export function isTechnicalLine(line: Pick<GroupableLine, 'path' | 'before' | 'after'>): boolean {
  const path = line.path ?? ''
  if (/(^|\.)(ast|dependencies|machine)(\.|$)/.test(path)) return true
  // Lists of snake_case ids on both sides (a number or a word alone is a real value, not an id list).
  const id = '[a-z][a-z0-9]*_[a-z0-9_]*'
  const idList = new RegExp(`^${id}(?:[、,，]\\s*${id})*…?$`)
  const side = (text: string): boolean => text === '—' || idList.test(text)
  return side(line.before) && side(line.after) && (line.before !== '—' || line.after !== '—')
}

/**
 * Merge the same change made in several cities into one line with the list of cities.
 * Lines keep their first-seen order; a line without a city is its own group.
 * @returns groups of `{ line, cities }`; `line.objectName` is the name without the city.
 */
export function groupLines<T extends GroupableLine>(lines: readonly T[]): { line: T; cities: string[] }[] {
  const groups = new Map<string, { line: T; cities: string[] }>()
  for (const line of lines) {
    const name = line.baseName ?? line.objectName
    const id = line.city === undefined ? `solo:${line.key}` : `${name}\u0000${line.field}\u0000${line.path ?? ''}\u0000${line.before}\u0000${line.after}`
    const found = groups.get(id)
    if (found) {
      if (line.city !== undefined && !found.cities.includes(line.city)) found.cities.push(line.city)
      continue
    }
    groups.set(id, { line: { ...line, objectName: name }, cities: line.city === undefined ? [] : [line.city] })
  }
  return [...groups.values()]
}

/** Every city name, a version that covers several (“中山、珠海”) counted once per city. */
export function cityNames(cities: readonly string[]): string[] {
  const names: string[] = []
  for (const name of cities.flatMap(city => city.split('、'))) if (name && !names.includes(name)) names.push(name)
  return names
}

/** “19 个城市”, or the names when there are at most two. */
export function citiesText(cities: readonly string[]): string {
  const names = cityNames(cities)
  if (names.length === 0) return ''
  return names.length <= 2 ? names.join('、') : `${names.length} 个城市`
}

/** A structural field's own label: the proposal shows the readable formula as「公式」, its tree as「公式结构」. */
export function technicalField(line: Pick<GroupableLine, 'path' | 'field'>): string {
  const path = line.path ?? ''
  if (/(^|\.)ast$/.test(path)) return '公式结构'
  if (/(^|\.)dependencies$/.test(path)) return '依赖的度量'
  return line.field
}

/**
 * Merge per-city messages that say the same thing (“广州：样例城市 20 个站点……”, “深圳：样例城市 20 个站点……”).
 * Only a text two or more messages share is merged; any other message stays as it was.
 * @returns `{ text, cities }` in first-seen order; `cities` is empty for a message left as it was.
 */
export function groupCityMessages(messages: readonly string[]): { text: string; cities: string[] }[] {
  const split = messages.map(message => {
    const matched = /^([^：:，。\s]{1,40})：(.+)$/s.exec(message)
    return matched ? { city: matched[1] as string, text: matched[2] as string, whole: message } : { city: null, text: message, whole: message }
  })
  const shared = new Map<string, number>()
  for (const item of split) if (item.city !== null) shared.set(item.text, (shared.get(item.text) ?? 0) + 1)
  const out: { text: string; cities: string[] }[] = []
  const at = new Map<string, { text: string; cities: string[] }>()
  for (const item of split) {
    if (item.city === null || (shared.get(item.text) ?? 0) < 2) { out.push({ text: item.whole, cities: [] }); continue }
    const found = at.get(item.text)
    if (found) { if (!found.cities.includes(item.city)) found.cities.push(item.city); continue }
    const group = { text: item.text, cities: [item.city] }
    at.set(item.text, group)
    out.push(group)
  }
  return out
}

/** The risk the reply leads with when its risks are folded: the first error, else the first warning, else the first. */
export function topRisk<T extends { level: string }>(risks: readonly T[]): T | undefined {
  return risks.find(risk => risk.level === 'error') ?? risks.find(risk => risk.level === 'warning') ?? risks[0]
}

/**
 * Split change lines into the ones the card shows and the structural ones it folds. A formula's tree is folded
 * only when the same object's readable formula is also in the list (otherwise it is the change itself, e.g. a
 * copied formula); when nothing readable is left, everything is shown.
 */
export function splitTechnical<T extends Pick<GroupableLine, 'objectName' | 'path' | 'before' | 'after'>>(lines: readonly T[]): { main: T[]; technical: T[] } {
  const readableFormula = new Set(lines.filter(line => /(^|\.)formula\.(display|text)$/.test(line.path ?? '')).map(line => line.objectName))
  const folds = (line: T): boolean => {
    if (!isTechnicalLine(line)) return false
    return !/(^|\.)ast$/.test(line.path ?? '') || readableFormula.has(line.objectName)
  }
  const main = lines.filter(line => !folds(line))
  const technical = lines.filter(folds)
  return main.length === 0 ? { main: [...lines], technical: [] } : { main, technical }
}

/**
 * What a differing station's basis folds: the decisions its stage depends on and the other causes it could have.
 * Only the top candidate shows; this names the rest on the expand button, or null when there is nothing more.
 */
export function basisMore(row: { decisionKeys: readonly string[]; candidates: readonly unknown[] }): string | null {
  const parts = [
    ...(row.decisionKeys.length ? [`${row.decisionKeys.length} 条相关决策`] : []),
    ...(row.candidates.length > 1 ? [`另 ${Math.min(2, row.candidates.length - 1)} 种归因`] : []),
  ]
  return parts.length ? parts.join('、') : null
}
