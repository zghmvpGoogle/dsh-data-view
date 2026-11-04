/**
 * Pure helpers for 失分分析 and 改善模拟. No I/O.
 * Bar width is the item's loss as a share of the largest positive loss.
 */
import * as formatValue from '@dsa/fixtures'
import { formatMetric, formatMoney, formatScore, gradeRank } from './derive.ts'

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

/** Largest loss first; items without a score (their loss is not computed) last. Ties keep the incoming order. */
export function byLoss<T extends { lost: number; score?: number | null }>(items: readonly T[]): T[] {
  const unscored = (item: T) => item.score === null ? 1 : 0
  return [...items].sort((a, b) => unscored(a) - unscored(b) || b.lost - a.lost)
}

/**
 * One row of 失分分析 (F2.2/F2.5): an item without a score shows “—” for score and loss (missing data is not 0
 * points lost), with its reason once; the metric value comes from the results row.
 */
export interface LossRowView {
  metric: string
  score: string
  lost: string
  /** The loss bar is drawn only for a computed loss. */
  scored: boolean
  reason: string | null
}

export function lossRow(
  item: { score: number | null; lost: number; reason?: string | undefined },
  cell?: { metric: number | null; missing: string | null; exempt: boolean } | undefined,
  unit: string | null = null,
): LossRowView {
  const metric = cell ? formatMetric(cell.metric, unit) : formatValue.MISSING
  if (cell?.exempt) return { metric, score: '免考', lost: formatValue.MISSING, scored: false, reason: cell.missing || item.reason || null }
  if (item.score === null || !Number.isFinite(item.score)) {
    return { metric, score: formatValue.MISSING, lost: formatValue.MISSING, scored: false, reason: cell?.missing || item.reason || '缺度量，算不出' }
  }
  return { metric, score: formatScore(item.score), lost: formatScore(item.lost), scored: true, reason: null }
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

/** Signed score for the median gap and the before/after change. Flat renders as 持平. */
export function formatSignedScore(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  if (Math.abs(value) < 0.05) return '持平'
  const text = formatScore(Math.abs(value))
  return value > 0 ? `+${text}` : `−${text}`
}

/**
 * Card line for the region-median gap.
 * `signed` is the number alone (coloured); null when the phrase is a reason, not a delta.
 */
export function medianLine(score: number | null, median: number | null, region: string | null): {
  text: string
  tone: DeltaTone
  signed: string | null
} {
  if (!region) return { text: '无排名区域', tone: 'none', signed: null }
  const delta = medianDelta(score, median)
  if (delta === null) return { text: '无同区域中位数', tone: 'none', signed: null }
  const signed = formatSignedScore(delta)
  return { text: `区域中位数 ${signed}`, tone: deltaTone(delta), signed }
}

/**
 * ↑ when the grade improves (优秀 is best). 持平 when it does not change.
 * Gaining a grade is up; losing one is down.
 */
export function gradeChangeMark(before: string | null, after: string | null): { text: string; tone: DeltaTone } {
  const left = before?.trim() ?? ''
  const right = after?.trim() ?? ''
  if (!left && !right) return { text: '持平', tone: 'flat' }
  if (!left) return { text: '↑', tone: 'up' }
  if (!right) return { text: '↓', tone: 'down' }
  if (left === right) return { text: '持平', tone: 'flat' }
  const leftRank = gradeRank(left)
  const rightRank = gradeRank(right)
  if (leftRank === null || rightRank === null || leftRank === rightRank) return { text: '持平', tone: 'flat' }
  return rightRank < leftRank ? { text: '↑', tone: 'up' } : { text: '↓', tone: 'down' }
}

/** A displayed 0. Scores within 0.05 render as 0.0 and fold into “其余 N 项为 0”. */
export function isDisplayedZero(score: number | null): boolean {
  return score !== null && Number.isFinite(score) && Math.abs(score) < 0.05
}

/** Non-zero 调分 items keep their order. Zero-score items are counted, not listed. */
export function splitAdjusts<T extends { score: number | null }>(items: readonly T[]): { shown: T[]; zeroCount: number } {
  const shown: T[] = []
  let zeroCount = 0
  for (const item of items) {
    if (isDisplayedZero(item.score)) zeroCount++
    else shown.push(item)
  }
  return { shown, zeroCount }
}

/** “其余 N 项为 0”, or null when every item is listed. */
export function restZeroLabel(count: number): string | null {
  return count > 0 ? `其余 ${count} 项为 0` : null
}

/** Title number for “调分 +0.2”. Zero stays 0.0; a missing total is an em dash. */
export function adjustHeading(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  if (Math.abs(value) < 0.05) return '0.0'
  return formatSignedScore(value)
}

/** One 调分 item: positive without a plus, negative with a minus. */
export function formatAdjustValue(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  if (value < 0) return formatSignedScore(value)
  return formatScore(value)
}

/** Signed yuan (ui-guidelines 4.11 差值). Zero stays 0. */
export function formatSignedMoney(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return formatValue.MISSING
  if (value === 0) return '0'
  return formatValue.formatDelta(value, 'money').replace(/ 元$/, '')
}

/** Measure values: integers stay whole, other magnitudes keep a readable number of digits. */
export function formatMeasure(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return formatValue.MISSING
  if (Number.isInteger(value)) return formatValue.formatCount(value)
  const abs = Math.abs(value)
  return formatValue.formatPlain(value, abs >= 100 ? 2 : abs >= 1 ? 4 : 6)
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
