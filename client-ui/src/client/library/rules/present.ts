/**
 * Presentation helpers for 规则. Layer words are already partly translated by
 * the view model; `grade` is not, and `termOf` maps it to 评级.
 */
import { formatNumber } from '@dsa/fixtures'
import { termOf } from '../../parts/terms.ts'

/**
 * What an override acts on, in Chinese, joined with 、.
 * @param layer - view-model layer text, e.g. `计分、grade、奖惩`.
 */
export function actOn(layer: string): string {
  const parts = layer.split('、').map(part => part.trim()).filter(Boolean)
  if (parts.length === 0) return '—'
  return parts.map(part => termOf(part)).join('、')
}

/**
 * First `limit` impact names, and how many were left out.
 * @param items - impact labels.
 * @param limit - how many tags to show before 「等 N 项」. Default 4.
 */
export function impactClip<T>(items: readonly T[], limit = 4): { shown: T[]; rest: number } {
  const cap = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 4
  if (items.length <= cap) return { shown: [...items], rest: 0 }
  return { shown: items.slice(0, cap), rest: items.length - cap }
}

/** True when the text is an internal id rather than a readable name. */
export function looksLikeId(text: string): boolean {
  return !/\p{Script=Han}/u.test(text) && /[A-Za-z0-9_]{3,}/.test(text)
}

/** Confidence to two decimals. */
export function confText(value: number): string {
  return formatNumber(value, 2)
}

/** Below 0.7 the number is a caution, not a decoration. */
export function confNeedsReview(value: number): boolean {
  return value < 0.7
}
