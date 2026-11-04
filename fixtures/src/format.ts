/**
 * The one way numbers are written (docs/ui-guidelines.md 4.11; foundation-plan F2.1). The tools and the page both
 * use these functions, so the same number reads the same in a card, the 结果 tab, the pages and the boards. Nothing
 * outside this module calls toFixed, toLocaleString or Intl.NumberFormat (tests/client/number-format.test.mjs).
 */

/** What a value that cannot be computed shows; its reason goes on the same line or in a hover tip. */
export const MISSING = '—'

/** U+2212, the minus sign of a negative number or a difference. */
export const MINUS = '−'

/** Units the library and the tools name. */
export type NumberUnit = 'score' | 'money' | 'ratio' | 'count' | 'minute' | 'plain'

const ok = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v)

/** Round half away from zero to `digits` places (toFixed rounds binary fractions like 1.005 down). */
export function round(v: number, digits: number): number {
  const f = 10 ** digits
  const r = Math.round(Math.abs(v) * f + 1e-9) / f
  return v < 0 ? -r : r
}

/** `v` with exactly `digits` places, no grouping, ASCII minus. The only toFixed in the product. */
export function fixed(v: number, digits: number): string {
  const r = round(v, digits)
  const text = Math.abs(r).toFixed(digits)
  return r < 0 && Number(text) !== 0 ? `-${text}` : text
}

/** Thousands separators from 1,000 on, on the integer part of a plain decimal text. */
function grouped(text: string): string {
  const negative = text.startsWith('-')
  const body = negative ? text.slice(1) : text
  const [int, frac] = body.split('.') as [string, string | undefined]
  const withCommas = int.length >= 4 ? int.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : int
  return `${negative ? MINUS : ''}${withCommas}${frac !== undefined ? `.${frac}` : ''}`
}

/** A number with `digits` places and thousands separators (1,234.50); negative with “−”. */
export function formatNumber(v: number | null | undefined, digits: number): string {
  return ok(v) ? grouped(fixed(v, digits)) : MISSING
}

/** At most `digits` places, trailing zeros dropped (a value without a unit: 0.1234, 12, 1,204.5). */
export function formatPlain(v: number | null | undefined, digits = 4): string {
  if (!ok(v)) return MISSING
  const text = fixed(v, digits).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  return grouped(text === '-0' ? '0' : text)
}

/** Scores: 1 decimal (85.3). */
export const formatScore = (v: number | null | undefined): string => formatNumber(v, 1)

/** Money: 2 decimals, thousands from 1,000 (1,234.50). */
export const formatMoney = (v: number | null | undefined): string => formatNumber(v, 2)

/** Money on a stat card: from 10,000 on in 万 with 2 decimals (12.35 万), below as formatMoney. */
export function formatMoneyShort(v: number | null | undefined): string {
  if (!ok(v)) return MISSING
  return Math.abs(v) >= 10_000 ? `${formatNumber(v / 10_000, 2)} 万` : formatMoney(v)
}

/** A ratio (a fraction) as a percentage: 2 decimals, 3 below 0.1% (96.25%, 0.045%). */
export function formatRatio(v: number | null | undefined): string {
  if (!ok(v)) return MISSING
  const pct = v * 100
  return `${formatNumber(pct, pct !== 0 && Math.abs(pct) < 0.1 ? 3 : 2)}%`
}

/** Counts, orders, people, stations: an integer with thousands from 1,000 (12,480). */
export const formatCount = (v: number | null | undefined): string => formatNumber(v, 0)

/** Durations: 2 decimals and 分钟 (31.25 分钟); `bare` leaves the unit to the header. */
export function formatMinutes(v: number | null | undefined, bare = false): string {
  if (!ok(v)) return MISSING
  return bare ? formatNumber(v, 2) : `${formatNumber(v, 2)} 分钟`
}

/** The unit word written after a number in prose (none for ratio, which carries %). */
const SUFFIX: Record<NumberUnit, string> = { score: ' 分', money: ' 元', ratio: '', count: '', minute: ' 分钟', plain: '' }

/**
 * A number in its unit. In a table the unit is in the header and the cell is `bare`; in prose the unit follows.
 * @param unit - a NumberUnit, or a library unit name (ratio, minute, order, count, point, yuan, …).
 */
export function formatValue(v: number | null | undefined, unit: string | null | undefined, options: { bare?: boolean; count?: string } = {}): string {
  if (!ok(v)) return MISSING
  const u = unitOf(unit)
  const body = u === 'score' ? formatScore(v) : u === 'money' ? formatMoney(v) : u === 'ratio' ? formatRatio(v)
    : u === 'count' ? formatCount(v) : u === 'minute' ? formatNumber(v, 2) : formatPlain(v)
  if (options.bare) return body
  if (u === 'count') return options.count ? `${body} ${options.count}` : body
  return `${body}${SUFFIX[u]}`
}

/** Library and tool unit names onto the NumberUnit the table above knows. Unknown names are plain. */
export function unitOf(unit: string | null | undefined): NumberUnit {
  switch ((unit ?? '').trim()) {
    case 'score': case 'point': case '分': return 'score'
    case 'money': case 'yuan': case '元': return 'money'
    case 'ratio': case 'percent': case '%': return 'ratio'
    case 'count': case 'order': case 'orders': case 'person': case 'station': case 'day': case '单': case '个': case '人': case '站': case '天': case '次': return 'count'
    case 'minute': case 'minutes': case '分钟': return 'minute'
    default: return 'plain'
  }
}

/**
 * A difference: always signed, “−” for negative, the precision of the quantity; a ratio's difference in 个百分点.
 * @param unit - the quantity's unit (as formatValue).
 */
export function formatDelta(v: number | null | undefined, unit: string | null | undefined = 'plain'): string {
  if (!ok(v)) return MISSING
  const u = unitOf(unit)
  const sign = round(v, 6) > 0 ? '+' : ''
  if (u === 'ratio') return `${sign}${formatNumber(v * 100, 2)} 个百分点`
  const body = u === 'score' ? formatScore(v) : u === 'money' ? formatMoney(v) : u === 'count' ? formatCount(v) : u === 'minute' ? formatNumber(v, 2) : formatPlain(v)
  return `${sign}${body}${SUFFIX[u]}`
}

/**
 * The unit of a column without one (sql_query, formula columns): integers are counts; a header with 率 or 占比 whose
 * values all lie in 0–1 is a ratio; anything else is plain.
 */
export function inferUnit(values: readonly (number | null | undefined)[], header = ''): NumberUnit {
  const known = values.filter(ok)
  if (!known.length) return 'plain'
  if (/率|占比|比例/.test(header) && known.every(v => v >= 0 && v <= 1)) return 'ratio'
  if (known.every(v => Number.isInteger(v))) return 'count'
  return 'plain'
}

/**
 * The number a formatted text shows, or null: reads thousands separators, “−”, % (as a fraction) and 万.
 * The inverse the evaluation scripts and the reply checks use, so a grouped number is read back the same.
 */
export function parseFormatted(text: string): number | null {
  const m = /([+\-−]?)(\d[\d,]*(?:\.\d+)?)\s*(%|％|万)?/u.exec(text)
  if (!m) return null
  const n = Number(m[2]!.replace(/,/g, '')) * (m[1] === '-' || m[1] === MINUS ? -1 : 1)
  if (!Number.isFinite(n)) return null
  return m[3] === '%' || m[3] === '％' ? n / 100 : m[3] === '万' ? n * 10_000 : n
}
