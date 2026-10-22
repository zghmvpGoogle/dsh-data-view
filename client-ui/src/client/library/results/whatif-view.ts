/**
 * Pure helpers for 失分分析 and 改善模拟. No I/O.
 * Bar width is the item's loss as a share of the largest positive loss.
 */
import { formatMoney, formatScore } from './derive.ts'

export const AFFECTED_LIMIT = 10
export const SAMPLE_UNREAL = '样例数据，不是真实结果'
export const SYNTHETIC_UNREAL = '合成数据，不是真实结果'

export type DeltaTone = 'up' | 'down' | 'flat' | 'none'

/** Caution when the run is sample or synthetic. Null for a real warehouse. */
export function unrealNote(source: string, synthetic: boolean, label = ''): string | null {
  if (source === 'sample' || /样例/.test(label)) return SAMPLE_UNREAL
  if (synthetic || /合成/.test(label)) return SYNTHETIC_UNREAL
  return null
}

/** Largest positive loss. Non-positive losses do not set the scale. */
export function maxLoss(items: readonly { lost: number }[]): number {
  let max = 0
  for (const item of items) if (item.lost > max) max = item.lost
  return max
}

/** Bar width 0–100. A non-positive loss, or a non-positive scale, is an empty bar. */
export function lossBarPercent(lost: number, max: number): number {
  if (!Number.isFinite(lost) || lost <= 0 || !Number.isFinite(max) || max <= 0) return 0
  return Math.max(0, Math.min(100, lost / max * 100))
}

/** Largest loss first. Ties keep the incoming order. */
export function byLoss<T extends { lost: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => b.lost - a.lost)
}

/** Score minus the region median. Null when either side is missing. */
export function medianDelta(score: number | null, median: number | null): number | null {
  if (score === null || median === null || !Number.isFinite(score) || !Number.isFinite(median)) return null
  return score - median
}

/** Above the median is up (better). Within 0.05 is flat. */
export function deltaTone(delta: number | null): DeltaTone {
  if (delta === null || !Number.isFinite(delta)) return 'none'
  if (Math.abs(delta) < 0.05) return 'flat'
  return delta > 0 ? 'up' : 'down'
}

/** Signed score for the median gap. Flat renders as 持平. */
export function formatSignedScore(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  if (Math.abs(value) < 0.05) return '持平'
  const text = formatScore(Math.abs(value))
  return value > 0 ? `+${text}` : `−${text}`
}

/** Signed yuan. Zero stays 0. */
export function formatSignedMoney(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  const text = formatMoney(Math.abs(value))
  return value > 0 ? `+${text}` : `−${text}`
}

/** Measure values: integers stay whole, other magnitudes keep a readable number of digits. */
export function formatMeasure(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  if (Number.isInteger(value)) return value.toLocaleString('zh-CN')
  const abs = Math.abs(value)
  const digits = abs >= 100 ? 2 : abs >= 1 ? 4 : 6
  const rounded = Math.round(value * 10 ** digits) / 10 ** digits
  return rounded.toLocaleString('zh-CN', { maximumFractionDigits: digits })
}

/** Library name when it differs from the id; otherwise the id. */
export function overrideLabel(id: string, name?: string | null): string {
  const trimmed = name?.trim() ?? ''
  return trimmed && trimmed !== id ? trimmed : id
}

export function splitAffected<T>(rows: readonly T[], limit = AFFECTED_LIMIT): { shown: T[]; rest: number } {
  const cap = limit > 0 ? limit : 0
  return { shown: rows.slice(0, cap), rest: Math.max(0, rows.length - cap) }
}

/** “另有 N 个站点”, or null when every row is shown. */
export function restLabel(rest: number): string | null {
  return rest > 0 ? `另有 ${rest} 个站点` : null
}

export interface NextGradeCopy {
  reachable: boolean
  measureName: string | null
  from: number | null
  to: number | null
  gradeAfter: string | null
  note: string
  totalBefore: number | null
  totalAfter: number | null
  bonusBefore: number
  bonusAfter: number
}

export interface NextGradeParts {
  measureName: string
  from: string
  to: string
  grade: string
  totalBefore: string
  totalAfter: string
  bonusBefore: string
  bonusAfter: string
}

/** Pieces of “把〈度量名〉从 X 改到 Y 可升到〈评级〉，总分 A → B，奖金 C → D”. */
export function nextGradeParts(input: NextGradeCopy): NextGradeParts {
  return {
    measureName: input.measureName?.trim() || '该度量',
    from: formatMeasure(input.from),
    to: formatMeasure(input.to),
    grade: input.gradeAfter?.trim() || '下一级',
    totalBefore: formatScore(input.totalBefore),
    totalAfter: formatScore(input.totalAfter),
    bonusBefore: formatMoney(input.bonusBefore),
    bonusAfter: formatMoney(input.bonusAfter),
  }
}

/** The sentence, or the unreachable reason when the grade cannot be reached. */
export function nextGradeLine(input: NextGradeCopy): string {
  if (!input.reachable) return input.note
  const parts = nextGradeParts(input)
  return `把${parts.measureName}从 ${parts.from} 改到 ${parts.to} 可升到${parts.grade}，总分 ${parts.totalBefore} → ${parts.totalAfter}，奖金 ${parts.bonusBefore} → ${parts.bonusAfter}`
}
