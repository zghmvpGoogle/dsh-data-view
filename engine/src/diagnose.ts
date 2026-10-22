// Station loss analysis. Pure: a city run plus a station id, no library and no I/O.
//
// Total (aggregate.ts) is Σ(score × effectiveWeight ÷ weightScale) + clamped 调分.
// Every shipped library has weightScale = weightSum = 100, and the loss formula below
// uses that same 100. A score of 100 earns the item's whole effective weight; a score
// above 100 (排班出勤准确率 can reach 120) is a negative loss — the item contributed
// more than its weight.
import type { CityResult, ItemScore, StationGrade, StationScore } from './types.ts'

/** Score that earns an item's full weight. Contribution = score × weight ÷ LOSS_DIVISOR. */
export const SCORE_FULL = 100
/** Divisor in `lost = weight × (SCORE_FULL − score) ÷ LOSS_DIVISOR`. Matches weightScale in every shipped library. */
export const LOSS_DIVISOR = 100
/**
 * Nominal full mark of the weighted total: every weight item scoring SCORE_FULL, 调分 = 0.
 * Not the theoretical maximum (some items score above 100, and 调分 can be positive).
 */
export const FULL_MARK = 100

const GAP_EPS = 1e-6

export interface DiagnosisOverride {
  /** Override id, e.g. `override_new_station_exam_exemption`. */
  id: string
  /** Rule text of that station's override trace, or the id when the trace was not recorded. */
  note: string
}

export interface DiagnosisItem {
  rule: string
  /** 考核项名. */
  item: string
  /**
   * Effective weight after reweighting (新开站免考, 权重迁移).
   * 0 when a weight item was taken out and its weight moved elsewhere.
   * Null for 调分 / 调级 items — they have no weight; their effect on the total is `adjustment`.
   */
  weight: number | null
  score: number | null
  /**
   * Points this item costs against the full mark: `weight × (SCORE_FULL − score) ÷ LOSS_DIVISOR`.
   * 0 when the item is not assessed (免考 / 不参评), has no score, or is not a weight item.
   * Negative when the score is above SCORE_FULL.
   */
  lost: number
  /** Median score of assessed peers in the same 排名区域. Null when the result has no region, or no peer score. */
  regionMedian: number | null
  /** Highest peer score in that region (item scores are oriented so higher is better). Null when there is no region. */
  regionBest: number | null
  cityMedian: number | null
  /** Overrides that hit this item, from the score trace's `overrides` list. */
  overrides: DiagnosisOverride[]
  traceId: string
  assessed: boolean
  /** Why `lost` is 0: 不参评 / 免考, or an assessed weight item with no score. Absent when the item was scored. */
  reason?: string
}

export interface Diagnosis {
  station: string
  total: number | null
  grade: string | null
  fullMark: number
  /** Every scoring item, largest `lost` first. Ties keep library order. */
  items: DiagnosisItem[]
  /**
   * The engine's 调分 (`StationScore.adjust`): adjust items clamped to their ranges, the sum clamped to adjustCap.
   * Taken from the engine, not derived from the total, so `gap` independently checks the weighted part.
   * Null when `total` is null.
   */
  adjustment: number | null
  /**
   * `Σ lost − (fullMark − total + adjustment)`.
   *
   * 0 (within 1e-6, reported as 0) when item losses plus adjustment account for every point
   * below the full mark. That is the invariant. It holds whenever `total` is a number and the
   * effective weights of the scored weight items sum to `fullMark` (100), which is what
   * reweighting does in every shipped library.
   *
   * Non-zero when those weights do not sum to `fullMark` (a scheme whose weight sum is not 100,
   * or a scored item whose weight was not passed into the loss formula). The value is the
   * residual; it is not folded back into `lost` or `adjustment`.
   *
   * Null when `total` is null, so the right-hand side is undefined. Two engine cases:
   * - 缺数据 / 新城条款没有有效运力的计分规则: the total is missing, unscored weight is not treated as 0;
   * - 整体不参评 (测试站点排除): the station is not in `scores` at all.
   * `gapReason` is set in both, and whenever `gap` is non-zero. It is absent when the invariant holds.
   */
  gap: number | null
  gapReason?: string
  /**
   * 排名区域 from `grades[].region`. Null when the result does not carry one
   * (ungraded stations have `region` cleared). Then only city figures are filled.
   */
  region: string | null
  /** Trace of the total, or of the exclusion. */
  traceId?: string
}

const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

const fmt = (n: number): string => String(Math.round(n * 1e6) / 1e6)

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  const hi = sorted[mid]
  if (hi === undefined) return null
  if (sorted.length % 2 === 1) return hi
  const lo = sorted[mid - 1]
  return lo === undefined ? hi : (lo + hi) / 2
}

function best(values: number[]): number | null {
  let max: number | null = null
  for (const value of values) if (max === null || value > max) max = value
  return max
}

function regionOf(grade: StationGrade | undefined): string | null {
  const region = grade?.region
  return typeof region === 'string' && region.length > 0 ? region : null
}

/** Effective weight of a weight item; null for 调分 / 调级. */
function weightOf(item: ItemScore): number | null {
  if (item.category !== 'weight') return null
  return finite(item.effectiveWeight)
}

function lostOf(item: ItemScore): number {
  if (!item.assessed || item.category !== 'weight') return 0
  const weight = weightOf(item)
  const score = finite(item.score.value)
  if (weight === null || score === null) return 0
  return weight * (SCORE_FULL - score) / LOSS_DIVISOR
}

function reasonOf(item: ItemScore): string | undefined {
  if (!item.assessed) return item.score.missing?.detail || '不参评'
  if (item.category === 'weight' && finite(item.score.value) === null) return item.score.missing?.detail || '不可计算'
  return undefined
}

function overrideNotes(result: CityResult, stationId: string, traceId: string): DiagnosisOverride[] {
  const ids = result.traces[traceId]?.overrides ?? []
  return ids.map(id => {
    const rule = result.traces[`${stationId}/override/${id}`]?.rule
    return { id, note: typeof rule === 'string' && rule.length > 0 ? rule : id }
  })
}

interface PeerScore { region: string | null; byRule: Map<string, number> }

function peerScores(result: CityResult): Map<string, PeerScore> {
  const grades = new Map(result.grades.map(grade => [grade.station, grade]))
  const out = new Map<string, PeerScore>()
  for (const score of result.scores) {
    const byRule = new Map<string, number>()
    for (const item of score.items) {
      if (!item.assessed) continue
      const value = finite(item.score.value)
      if (value !== null) byRule.set(item.rule, value)
    }
    out.set(score.station, { region: regionOf(grades.get(score.station)), byRule })
  }
  return out
}

function column(peers: Map<string, PeerScore>, rule: string, region: string | null): { regionScores: number[]; cityScores: number[] } {
  const regionScores: number[] = []
  const cityScores: number[] = []
  for (const peer of peers.values()) {
    const value = peer.byRule.get(rule)
    if (value === undefined) continue
    cityScores.push(value)
    if (region !== null && peer.region === region) regionScores.push(value)
  }
  return { regionScores, cityScores }
}

function excludedDiagnosis(station: string, excluded: NonNullable<CityResult['excluded']>[number]): Diagnosis {
  return {
    station,
    total: null,
    grade: null,
    fullMark: FULL_MARK,
    items: [],
    adjustment: null,
    gap: null,
    gapReason: `整体不参评：${excluded.reason}。没有逐项失分，不变量（Σ失分 = 满分 − 总分 + 调分）不闭合：总分缺失，不能把未参赛写成 0 分。`,
    region: null,
    traceId: excluded.trace,
  }
}

function scoredDiagnosis(result: CityResult, score: StationScore, grade: StationGrade | undefined): Diagnosis {
  const peers = peerScores(result)
  const region = regionOf(grade)
  const items: DiagnosisItem[] = score.items.map(item => {
    const { regionScores, cityScores } = column(peers, item.rule, region)
    const reason = reasonOf(item)
    const row: DiagnosisItem = {
      rule: item.rule,
      item: item.item,
      weight: weightOf(item),
      score: finite(item.score.value),
      lost: lostOf(item),
      regionMedian: region === null ? null : median(regionScores),
      regionBest: region === null ? null : best(regionScores),
      cityMedian: median(cityScores),
      overrides: overrideNotes(result, score.station, item.score.trace),
      traceId: item.score.trace,
      assessed: item.assessed,
      ...(reason ? { reason } : {}),
    }
    return row
  })
  items.sort((a, b) => b.lost - a.lost || score.items.findIndex(item => item.rule === a.rule) - score.items.findIndex(item => item.rule === b.rule))

  let scoredWeight = 0
  let unscoredWeight = 0
  for (const item of score.items) {
    if (item.category !== 'weight') continue
    const weight = weightOf(item) ?? 0
    const value = item.assessed ? finite(item.score.value) : null
    if (value === null) {
      if (item.assessed) unscoredWeight += weight
      continue
    }
    scoredWeight += weight
  }
  const total = finite(score.total.value)
  const adjustment = total === null ? null : finite(score.adjust.value)
  const sumLost = items.reduce((sum, item) => sum + item.lost, 0)
  let gap: number | null = null
  let gapReason: string | undefined
  if (total === null || adjustment === null) {
    const detail = score.total.missing?.detail ?? '总分缺失'
    gapReason = `总分缺失：${detail}。已得分数的失分之和为 ${fmt(sumLost)}；没有得分的权重 ${fmt(unscoredWeight)} 记失分 0（缺数不是 0 分）。不变量右侧需要总分，此处不闭合。`
  } else {
    gap = sumLost - (FULL_MARK - total + adjustment)
    if (Math.abs(gap) < GAP_EPS) gap = 0
    else gapReason = `参与计分的有效权重合计 ${fmt(scoredWeight)}，满分 ${FULL_MARK}，Σ失分 − (满分 − 总分 + 调分) = ${fmt(gap)}。失分按权重 × (100 − 得分) ÷ 100，权重合计不是满分时差额留在 gap，不摊进各项失分。`
  }
  return {
    station: score.station,
    total,
    grade: grade?.grade ?? null,
    fullMark: FULL_MARK,
    items,
    adjustment,
    gap,
    ...(gapReason ? { gapReason } : {}),
    region,
    traceId: score.trace ?? score.total.trace,
  }
}

/**
 * Explain one station's total as item losses.
 *
 * `station` is a station id (`CityResult` does not carry names). Throws when the id is neither
 * scored nor excluded. Region peers are stations whose `grades[].region` equals this station's;
 * an ungraded station has that field cleared, so it only gets city medians.
 *
 * @see Diagnosis.gap for when `Σ lost = fullMark − total + adjustment` does not hold.
 */
export function diagnose(result: CityResult, station: string): Diagnosis {
  const id = station.trim()
  const score = result.scores.find(entry => entry.station === id)
  if (!score) {
    const excluded = result.excluded?.find(entry => entry.station === id)
    if (excluded) return excludedDiagnosis(id, excluded)
    throw new Error(`没有站点 ${id}`)
  }
  return scoredDiagnosis(result, score, result.grades.find(entry => entry.station === id))
}
