// How a number the card computes is written: like the column it comes from (93.12%, 85.3 分, 1,204 单), or as the
// model's `format` asks ("0.0", "0.00%", "0 元"). The value never changes, only its text.
import { shownNumber } from '../tool-tables.ts'

const UNITS = new Set(['%', '％', '分', '元', '单', '个', '站', '天', '次', '人', '分钟', 'km', '公里', 'pp'])

export interface Style { decimals: number; percent: boolean; unit: string }

const NUMBER = /[+\-−]?\d[\d,]*(?:\.(\d+))?/u

/** The style a column's texts share: decimals and unit of the first text that holds a number. */
export function styleOf(texts: readonly string[]): Style | null {
  for (const text of texts) {
    const m = NUMBER.exec(text)
    if (!m) continue
    const rest = text.slice((m.index ?? 0) + m[0].length).trim()
    const decimals = m[1]?.length ?? 0
    if (rest === '%' || rest === '％') return { decimals, percent: true, unit: '' }
    return { decimals, percent: false, unit: UNITS.has(rest) ? rest : '' }
  }
  return null
}

const grouped = (v: number, decimals: number): string => {
  const fixed = Math.abs(v).toFixed(decimals)
  const [int, frac] = fixed.split('.') as [string, string | undefined]
  const withCommas = int.length > 4 ? int.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : int
  return `${v < 0 && Number(fixed) !== 0 ? '-' : ''}${withCommas}${frac ? `.${frac}` : ''}`
}

/** v written in a style; without one, as a query or tool row shows it. */
export function written(v: number, style: Style | null): string {
  if (!style) return shownNumber(v)
  if (style.percent) return `${grouped(v * 100, style.decimals)}%`
  return `${grouped(v, style.decimals)}${style.unit ? ` ${style.unit}` : ''}`
}

/** A `format` the model gave: "0", "0.0", "0.00%", "0.0 分". Null when it is not one. */
export function parseFormat(format: unknown): Style | null | { error: string } {
  if (format === undefined || format === null || format === '') return null
  const m = typeof format === 'string' ? /^0(?:\.(0+))?\s*([%％])?\s*(\S*)$/u.exec(format.trim()) : null
  if (!m) return { error: `format「${String(format)}」看不懂：写 "0"、"0.0"、"0.00%" 或 "0.0 分" 这样的样式` }
  return { decimals: m[1]?.length ?? 0, percent: Boolean(m[2]), unit: m[3] ?? '' }
}

/** Decimals a difference or sum of these styles shows: the most any operand shows. */
export function joinStyles(styles: readonly (Style | null)[], additive: boolean): Style | null {
  const known = styles.filter((s): s is Style => s !== null)
  if (!known.length) return null
  const decimals = Math.min(4, Math.max(...known.map(s => s.decimals)))
  if (!additive) return { decimals: Math.max(decimals, 2), percent: false, unit: '' }
  const percent = known.every(s => s.percent)
  const units = new Set(known.map(s => s.unit))
  return { decimals, percent, unit: !percent && units.size === 1 ? [...units][0]! : '' }
}
