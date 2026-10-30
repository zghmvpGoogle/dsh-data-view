// What-if scoring: change station measures, re-run the whole city (forced ranking and the bonus pool
// are city-wide, so other stations move), and search the smallest measure change that lifts one station
// one grade. Pure: no file IO. Metrics are computed from measures; CityInput has no metric override.

import { dependencyIds } from './decisions.ts'
import { astRefs } from './expr.ts'
import { evalMetrics } from './metrics.ts'
import { runCity } from './run.ts'
import { gradeRuleOf } from './executors.ts'
import type { CityInput, CityResult, LibraryDoc, StationInput } from './types.ts'

/** Absolute step of the binary search. Moving `to` this far back toward the original value misses `gradeAfter`. */
export const NEXT_GRADE_PRECISION = 1e-4

const DEFAULT_ITERATIONS = 40
const SCORE_EPS = 1e-6
const TOTAL_EPS = 1e-6

/**
 * One edit to a station's monthly measures.
 * `metric` is accepted in the shape but rejected: the engine input cannot override a metric value.
 * `value` wins when both `value` and `delta` are set.
 */
export interface MeasureChange {
  station: string
  measure?: string
  metric?: string
  value?: number
  delta?: number
}

export interface SimulateOptions {
  /** Result of `runCity(library, input)`. Skips the baseline run; the caller must pass that input's result. */
  baseline?: CityResult
}

export interface StationChange {
  station: string
  total: { before: number | null; after: number | null; delta: number | null }
  grade: { before: string | null; after: string | null }
  bonus: { before: number; after: number; delta: number }
  penalty: { before: number; after: number; delta: number }
}

export interface SimulateResult {
  baseline: CityResult
  scenario: CityResult
  /** Stations whose total, grade, bonus or penalty moved, plus every station named in `changes` (even if nothing moved). Sorted by |total delta|. */
  changed: StationChange[]
  pool: { before: number | null; after: number | null }
}

export interface NextGradeOptions {
  baseline?: CityResult
  /** Binary-search iterations. Default 40. */
  maxIterations?: number
  /** Absolute precision of the measure. Default {@link NEXT_GRADE_PRECISION}. */
  precision?: number
}

export interface NextGradeResult {
  reachable: boolean
  measure: string | null
  from: number | null
  to: number | null
  gradeBefore: string | null
  gradeAfter: string | null
  totalAfter: number | null
  /** One step of the measure in the worse direction from `to` misses `gradeAfter`: 1 for a whole-number measure (counts), else the search precision. Null when unreachable. */
  step: number | null
  note: string
}

/** Programmer-facing failure (unknown station, metric override, bad number). Unreachable grades are results, not throws. */
export class SimulateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SimulateError'
  }
}

const cents = (n: number): number => Math.round(n * 100)
const moneyDelta = (before: number, after: number): number => (cents(after) - cents(before)) / 100

function numDelta(before: number | null, after: number | null): number | null {
  if (before == null || after == null) return null
  return after - before
}

function changedNumber(before: number | null, after: number | null): boolean {
  if (before == null || after == null) return before !== after
  return Math.abs(after - before) > TOTAL_EPS
}

/** Best grade first, from the monthly grade rule (falls back to the standard four names). */
export function gradeLadder(lib: LibraryDoc): string[] {
  const rule = gradeRuleOf(lib, 'monthly')
  const p = rule?.machine?.params ?? {}
  const named = [p.above, p.rankTop, p.rankRest, p.below].filter((x: unknown): x is string => typeof x === 'string' && x.length > 0)
  if (named.length >= 2) return named
  const fromList = (rule?.grades ?? []).map((g: any) => g?.name).filter((x: unknown): x is string => typeof x === 'string' && x.length > 0)
  return fromList.length >= 2 ? fromList : ['优秀', '良好', '合格', '极差']
}

function gradeIndex(ladder: string[], grade: string | null): number {
  if (!grade) return ladder.length
  const i = ladder.indexOf(grade)
  return i < 0 ? ladder.length : i
}

/** Copy `input` and write measure changes. Day arrays are left as given (see simulate JSDoc). */
export function applyMeasureChanges(input: CityInput, changes: readonly MeasureChange[]): CityInput {
  const next = structuredClone(input)
  for (const [i, change] of changes.entries()) {
    const stationId = change.station?.trim?.() ? change.station.trim() : ''
    if (!stationId) throw new SimulateError(`changes[${i}] 缺少 station`)
    const station = next.stations.find(s => s.id === stationId)
    if (!station) throw new SimulateError(`站点 ${stationId} 不在输入里`)
    const measure = change.measure?.trim()
    const metric = change.metric?.trim()
    if (!measure) {
      if (metric) throw new SimulateError(`引擎输入不能直接覆盖指标值（指标由度量算出），只支持改度量。请改指标「${metric}」依赖的度量，而不是指标本身`)
      throw new SimulateError(`changes[${i}] 缺少 measure`)
    }
    if (change.value === undefined && change.delta === undefined) throw new SimulateError(`changes[${i}] 需要 value 或 delta`)
    if (change.value !== undefined && !Number.isFinite(change.value)) throw new SimulateError(`度量 ${measure} 的 value 不是有限数`)
    if (change.delta !== undefined && !Number.isFinite(change.delta)) throw new SimulateError(`度量 ${measure} 的 delta 不是有限数`)
    const current = station.measures[measure]
    let value: number
    if (change.value !== undefined) value = change.value
    else {
      if (typeof current !== 'number' || !Number.isFinite(current)) throw new SimulateError(`站点 ${stationId} 的度量 ${measure} 没有当前值，不能用 delta`)
      value = current + (change.delta as number)
    }
    if (!Number.isFinite(value)) throw new SimulateError(`度量 ${measure} 的结果不是有限数`)
    station.measures[measure] = value
  }
  return next
}

function snapshot(result: CityResult, station: string): { total: number | null; grade: string | null; bonus: number; penalty: number } {
  const score = result.scores.find(s => s.station === station)
  const grade = result.grades.find(g => g.station === station)
  const pay = result.payout.stations.find(p => p.station === station)
  return {
    total: score?.total.value ?? null,
    grade: grade?.grade ?? null,
    bonus: pay?.bonus ?? 0,
    penalty: pay?.penalty ?? 0,
  }
}

/**
 * Re-score the city after measure edits and compare with the baseline.
 *
 * Only monthly `station.measures` are written. Day-level `days[].measures` stay as in the input: overrides that
 * recompute from days (bad-weather blend, new-station 7 days) still see the original days, so a monthly edit can be
 * diluted. There is no way to override a metric value on the engine input; pass the measure the metric is built from.
 */
function assertKnownMeasures(library: LibraryDoc, input: CityInput, changes: readonly MeasureChange[]): void {
  const ids = new Set(library.measures.map(m => m.id as string))
  for (const [i, change] of changes.entries()) {
    const measure = change.measure?.trim()
    if (!measure || ids.has(measure)) continue
    const station = input.stations.find(s => s.id === change.station)
    if (station && Object.prototype.hasOwnProperty.call(station.measures, measure)) continue
    throw new SimulateError(`度量 ${measure} 不在指标库里（changes[${i}]）`)
  }
}

export function simulate(library: LibraryDoc, input: CityInput, changes: readonly MeasureChange[], options?: SimulateOptions): SimulateResult {
  assertKnownMeasures(library, input, changes)
  const baseline = options?.baseline ?? runCity(library, input)
  const scenario = changes.length === 0 ? baseline : runCity(library, applyMeasureChanges(input, changes))
  const touched = new Set(changes.map(c => c.station))
  const ids = new Set<string>([
    ...baseline.scores.map(s => s.station),
    ...scenario.scores.map(s => s.station),
    ...baseline.grades.map(g => g.station),
    ...scenario.grades.map(g => g.station),
    ...touched,
  ])
  const changed: StationChange[] = []
  for (const station of ids) {
    const before = snapshot(baseline, station)
    const after = snapshot(scenario, station)
    const totalMoved = changedNumber(before.total, after.total)
    const gradeMoved = before.grade !== after.grade
    const bonusMoved = cents(before.bonus) !== cents(after.bonus)
    const penaltyMoved = cents(before.penalty) !== cents(after.penalty)
    if (!totalMoved && !gradeMoved && !bonusMoved && !penaltyMoved && !touched.has(station)) continue
    changed.push({
      station,
      total: { before: before.total, after: after.total, delta: numDelta(before.total, after.total) },
      grade: { before: before.grade, after: after.grade },
      bonus: { before: before.bonus, after: after.bonus, delta: moneyDelta(before.bonus, after.bonus) },
      penalty: { before: before.penalty, after: after.penalty, delta: moneyDelta(before.penalty, after.penalty) },
    })
  }
  changed.sort((a, b) => {
    const da = a.total.delta == null ? 0 : Math.abs(a.total.delta)
    const db = b.total.delta == null ? 0 : Math.abs(b.total.delta)
    return db - da || (a.station < b.station ? -1 : a.station > b.station ? 1 : 0)
  })
  return {
    baseline,
    scenario,
    changed,
    pool: { before: baseline.payout.pool.value, after: scenario.payout.pool.value },
  }
}

function findRule(lib: LibraryDoc, name: string): any | null {
  const q = name.trim()
  if (!q) return null
  return (lib.scoringRules ?? []).find(r => r.id === q || r.item === q) ?? null
}

function directionOf(metric: any, rule: any): 'higher' | 'lower' | null {
  const raw = metric?.direction && metric.direction !== 'none' ? metric.direction : rule?.params?.direction
  return raw === 'higher' || raw === 'lower' ? raw : null
}

function leafMeasures(lib: LibraryDoc, metricId: string): string[] {
  const ids = new Set(lib.measures.map(m => m.id as string))
  return dependencyIds(lib, metricId).filter(id => ids.has(id))
}

function shareCount(lib: LibraryDoc, measureId: string, metricId: string): number {
  let n = 0
  for (const metric of lib.metrics) {
    if (metric.id === metricId) continue
    if (dependencyIds(lib, metric.id).includes(measureId)) n++
  }
  return n
}

interface Lever {
  measure: string
  name: string
  sense: 'up' | 'down'
  shared: number
  /** Metric movement on a 1% probe; used only to break ties. */
  gain: number
  /** Which side of the formula the measure sits on, for the note. */
  role: 'numerator' | 'denominator' | 'direct'
}

function formulaRole(metric: any, measureId: string): Lever['role'] {
  const ast = metric?.formula?.ast
  if (!ast || ast.op !== 'div') return 'direct'
  const den = new Set(astRefs(ast.args?.[1]))
  const num = new Set(astRefs(ast.args?.[0]))
  if (den.has(measureId) && !num.has(measureId)) return 'denominator'
  if (num.has(measureId)) return 'numerator'
  return 'direct'
}

function metricAt(lib: LibraryDoc, measures: Record<string, number | null>, metricId: string): number | null {
  const value = evalMetrics(lib, measures)[metricId]?.value
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function betterMetric(direction: 'higher' | 'lower', next: number | null, prev: number | null): boolean {
  if (next == null || prev == null) return false
  return direction === 'higher' ? next > prev + 1e-12 : next < prev - 1e-12
}

/**
 * A measure the item's metric depends on, moved in the direction that improves the metric.
 * Numerator bad-counts (decrease toward 0) are preferred over denominator edits; a measure used by
 * fewer other metrics is preferred so the station total stays monotone in the lever.
 */
function pickLevers(lib: LibraryDoc, station: StationInput, metric: any, rule: any): Lever[] {
  const direction = directionOf(metric, rule)
  if (!direction || !metric) return []
  const leaves = leafMeasures(lib, metric.id)
  const currentMetric = metricAt(lib, station.measures, metric.id)
  const levers: Lever[] = []
  for (const measure of leaves) {
    const current = station.measures[measure]
    if (typeof current !== 'number' || !Number.isFinite(current)) continue
    const step = Math.max(Math.abs(current) * 0.01, 1e-3)
    const up = metricAt(lib, { ...station.measures, [measure]: current + step }, metric.id)
    const downValue = current - step
    const down = downValue < 0 ? null : metricAt(lib, { ...station.measures, [measure]: downValue }, metric.id)
    const upBetter = betterMetric(direction, up, currentMetric)
    const downBetter = betterMetric(direction, down, currentMetric)
    let sense: 'up' | 'down' | null = null
    if (upBetter && !downBetter) sense = 'up'
    else if (downBetter && !upBetter) sense = 'down'
    else if (upBetter && downBetter) {
      const upGain = gainOf(direction, up, currentMetric)
      const downGain = gainOf(direction, down, currentMetric)
      sense = upGain >= downGain ? 'up' : 'down'
    }
    if (!sense) continue
    if (sense === 'down' && current <= 0) continue
    const name = lib.measures.find(m => m.id === measure)?.name ?? measure
    const gain = sense === 'up' ? gainOf(direction, up, currentMetric) : gainOf(direction, down, currentMetric)
    levers.push({ measure, name, sense, shared: shareCount(lib, measure, metric.id), gain, role: formulaRole(metric, measure) })
  }
  // Cut a bad numerator before growing one, and before touching the denominator (do not shrink the base to game a ratio).
  levers.sort((a, b) => leverRank(a, direction) - leverRank(b, direction) || a.shared - b.shared || b.gain - a.gain || (a.measure < b.measure ? -1 : 1))
  return levers
}

function gainOf(direction: 'higher' | 'lower', next: number | null, prev: number | null): number {
  if (next == null || prev == null) return 0
  return direction === 'higher' ? next - prev : prev - next
}

function leverRank(lever: Lever, direction: 'higher' | 'lower'): number {
  if (direction === 'higher') {
    if (lever.role === 'numerator' && lever.sense === 'down') return 0
    if (lever.role === 'numerator' && lever.sense === 'up') return 1
    if (lever.role === 'direct') return lever.sense === 'up' ? 2 : 3
    return lever.sense === 'down' ? 4 : 5
  }
  if (lever.role === 'numerator' && lever.sense === 'down') return 0
  if (lever.role === 'direct' && lever.sense === 'down') return 1
  if (lever.role === 'denominator' && lever.sense === 'up') return 2
  return 3
}

function fallbackScale(station: StationInput, leaves: string[], measure: string): number {
  let scale = 1
  for (const id of leaves) {
    if (id === measure) continue
    const v = station.measures[id]
    if (typeof v === 'number' && v > scale) scale = v
  }
  return scale
}

/** Far end of the search: 0 when decreasing, otherwise current×3 extended while the metric is still improving, capped. */
function farValue(lib: LibraryDoc, station: StationInput, metricId: string, direction: 'higher' | 'lower', lever: Lever, leaves: string[]): number {
  const current = station.measures[lever.measure]
  if (typeof current !== 'number') return 0
  if (lever.sense === 'down') return 0
  const scale = current > 0 ? current : fallbackScale(station, leaves, lever.measure)
  let hi = scale * 3
  let prev = metricAt(lib, station.measures, metricId)
  for (let i = 0; i < 4 && hi < 1e6; i++) {
    const next = metricAt(lib, { ...station.measures, [lever.measure]: hi }, metricId)
    if (!betterMetric(direction, next, prev)) break
    prev = next
    hi = Math.min(hi * 3, 1e6)
  }
  return hi
}

function itemScore(result: CityResult, station: string, ruleId: string): number | null {
  const item = result.scores.find(s => s.station === station)?.items.find(i => i.rule === ruleId)
  const value = item?.score.value
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function scoreCap(rule: any): number | null {
  if (typeof rule?.params?.max === 'number') return rule.params.max
  if (typeof rule?.params?.cap === 'number') return rule.params.cap
  return null
}

function unreachable(partial: Partial<NextGradeResult> & { note: string }): NextGradeResult {
  return {
    reachable: false,
    measure: partial.measure ?? null,
    from: partial.from ?? null,
    to: partial.to ?? null,
    gradeBefore: partial.gradeBefore ?? null,
    gradeAfter: partial.gradeAfter ?? null,
    totalAfter: partial.totalAfter ?? null,
    step: null,
    note: partial.note,
  }
}

function roleText(lever: Lever): string {
  if (lever.role === 'numerator') return lever.sense === 'down' ? '减少分子度量' : '增加分子度量'
  if (lever.role === 'denominator') return lever.sense === 'down' ? '减少分母度量' : '增加分母度量'
  return lever.sense === 'down' ? '降低度量' : '提高度量'
}

/**
 * Smallest change of one measure, on the assessment item `rule` (rule id or item name), that lifts `station`
 * to the next grade (or better, when the grade jumps a step).
 *
 * The measure is chosen from the item metric's dependencies. Direction comes from `metric.direction`, else
 * `scoringRule.params.direction` (`higher` / `lower`). A numerator measure is preferred to a denominator one;
 * the choice is written into `note`. Search runs from the current value toward 0 or toward about 3× (extended
 * while the metric is still improving, physical floor 0). Not monotone across other stations' forced ranks only
 * in the sense that their grades may move; this station's grade is searched as a function of the lever.
 */
export function nextGrade(library: LibraryDoc, input: CityInput, stationId: string, ruleName: string, options?: NextGradeOptions): NextGradeResult {
  const station = input.stations.find(s => s.id === stationId)
  if (!station) throw new SimulateError(`站点 ${stationId} 不在输入里`)
  const rule = findRule(library, ruleName)
  if (!rule) throw new SimulateError(`找不到考核项或规则「${ruleName}」`)
  const metric = (library.metrics ?? []).find(m => m.id === rule.metric) ?? null
  const baseline = options?.baseline ?? runCity(library, input)
  const ladder = gradeLadder(library)
  const excluded = baseline.excluded?.find(e => e.station === stationId)
  if (excluded) return unreachable({ gradeBefore: null, note: `不参评：${excluded.reason}` })
  const grade = baseline.grades.find(g => g.station === stationId)?.grade ?? null
  if (!grade) {
    const missing = baseline.scores.find(s => s.station === stationId)?.total.missing
    return unreachable({ gradeBefore: null, note: `不参评：${missing?.detail ?? '无法评级'}` })
  }
  const index = ladder.indexOf(grade)
  if (index < 0) return unreachable({ gradeBefore: grade, note: `评级「${grade}」不在评级序列（${ladder.join('、')}）中，无法确定下一级` })
  if (index === 0) return unreachable({ gradeBefore: grade, note: `已是最高级（${grade}），没有下一级` })
  const nextName = ladder[index - 1] ?? ladder[0]
  if (!nextName) return unreachable({ gradeBefore: grade, note: '评级序列为空' })

  const scored = baseline.scores.find(s => s.station === stationId)
  const item = scored?.items.find(i => i.rule === rule.id)
  if (!item) return unreachable({ gradeBefore: grade, note: `考核项「${rule.item}」没有计分结果` })
  if (!item.assessed) return unreachable({ gradeBefore: grade, note: `不参评：考核项「${rule.item}」未计分（${item.score.missing?.detail ?? '不考核'}）` })
  if (scored?.approvedGrade) return unreachable({ gradeBefore: grade, note: `不参评：审批评级锁定为${scored.approvedGrade}，改度量不能升档` })

  const direction = directionOf(metric, rule)
  if (!direction) return unreachable({ gradeBefore: grade, note: `考核项「${rule.item}」的指标没有方向（higher / lower），无法判断该把度量调大还是调小` })
  const levers = pickLevers(library, station, metric, rule)
  if (!levers.length) return unreachable({ gradeBefore: grade, note: `考核项「${rule.item}」没有可改善的度量（依赖的度量已在边界，或改变它们不会让指标变好）` })

  const precision = options?.precision ?? NEXT_GRADE_PRECISION
  if (!(precision > 0) || !Number.isFinite(precision)) throw new SimulateError('precision 必须是正数')
  const maxIterations = options?.maxIterations ?? DEFAULT_ITERATIONS
  const leaves = metric ? leafMeasures(library, metric.id) : []

  let bestFail: NextGradeResult | null = null
  for (const lever of levers) {
    const attempt = searchLever({
      library, input, baseline, stationId, station, rule, metric, lever, leaves, direction,
      grade, nextName, ladder, precision, maxIterations,
    })
    if (attempt.reachable) return attempt
    // This measure already maxes the item score. Another measure of the same item cannot score higher.
    if (/满分/.test(attempt.note)) return attempt
    if (!bestFail || closer(attempt, bestFail, ladder)) bestFail = attempt
  }
  return bestFail ?? unreachable({ gradeBefore: grade, note: `考核项「${rule.item}」无法升到${nextName}` })
}

function closer(a: NextGradeResult, b: NextGradeResult, ladder: string[]): boolean {
  const ag = gradeIndex(ladder, a.gradeAfter)
  const bg = gradeIndex(ladder, b.gradeAfter)
  if (ag !== bg) return ag < bg
  return (a.totalAfter ?? -Infinity) > (b.totalAfter ?? -Infinity)
}

interface SearchArgs {
  library: LibraryDoc
  input: CityInput
  baseline: CityResult
  stationId: string
  station: StationInput
  rule: any
  metric: any
  lever: Lever
  leaves: string[]
  direction: 'higher' | 'lower'
  grade: string
  nextName: string
  ladder: string[]
  precision: number
  maxIterations: number
}

function searchLever(ctx: SearchArgs): NextGradeResult {
  const from = ctx.station.measures[ctx.lever.measure]
  if (typeof from !== 'number' || !Number.isFinite(from)) {
    return unreachable({ gradeBefore: ctx.grade, note: `度量 ${ctx.lever.measure} 没有当前值` })
  }
  const far = farValue(ctx.library, ctx.station, ctx.metric?.id ?? ctx.rule.metric, ctx.direction, ctx.lever, ctx.leaves)
  if (Math.abs(far - from) <= ctx.precision) {
    return unreachable({
      measure: ctx.lever.measure, from, to: from, gradeBefore: ctx.grade,
      note: `度量「${ctx.lever.name}」已在物理边界（${from}），没有可改善的空间，达不到${ctx.nextName}`,
    })
  }

  const cache = new Map<string, CityResult>()
  const at = (value: number): CityResult => {
    const key = Object.is(value, -0) ? '0' : value.toPrecision(12)
    const hit = cache.get(key)
    if (hit) return hit
    const scenario = simulate(ctx.library, ctx.input, [{ station: ctx.stationId, measure: ctx.lever.measure, value }], { baseline: ctx.baseline }).scenario
    cache.set(key, scenario)
    return scenario
  }
  const gradeOf = (result: CityResult): string | null => result.grades.find(g => g.station === ctx.stationId)?.grade ?? null
  const totalOf = (result: CityResult): number | null => result.scores.find(s => s.station === ctx.stationId)?.total.value ?? null
  const reached = (result: CityResult): boolean => gradeIndex(ctx.ladder, gradeOf(result)) <= gradeIndex(ctx.ladder, ctx.nextName)

  let achieving = far
  const farResult = at(far)
  if (!reached(farResult)) {
    let found: number | null = null
    for (const t of [0.25, 0.5, 0.75]) {
      const sample = from + (far - from) * t
      if (reached(at(sample))) { found = sample; break }
    }
    if (found == null) {
      const farGrade = gradeOf(farResult)
      const farTotal = totalOf(farResult)
      const cap = scoreCap(ctx.rule)
      const farItem = itemScore(farResult, ctx.stationId, ctx.rule.id)
      const atMax = cap != null && farItem != null && farItem >= cap - SCORE_EPS
      const steps = ctx.baseline.scores.find(s => s.station === ctx.stationId)?.gradeSteps ?? 0
      const bound = ctx.lever.sense === 'down' ? `降到 0` : `提高到 ${roundNote(far)}（约现值的 3 倍，指标不再变好或触及搜索上限）`
      let note = `将「${ctx.lever.name}」${bound}后，评级仍为${farGrade ?? '无'}，未升到${ctx.nextName}`
      if (atMax) note += `：该项满分（${roundNote(farItem as number)}）后也不够`
      else note += `：该项得分${farItem == null ? '仍不可用' : `升到 ${roundNote(farItem)}`}，在搜索范围内不够`
      if (steps < 0) note += `；调级 ${steps} 级，改善本项不能取消调级`
      return unreachable({
        measure: ctx.lever.measure, from, to: far, gradeBefore: ctx.grade, gradeAfter: farGrade, totalAfter: farTotal, note,
      })
    }
    achieving = found
  }

  let failing = from
  let iterations = 0
  while (Math.abs(achieving - failing) > ctx.precision / 2 && iterations < ctx.maxIterations) {
    const mid = (achieving + failing) / 2
    if (reached(at(mid))) achieving = mid
    else failing = mid
    iterations++
  }
  // A step of `precision` toward the original value must miss the grade. If the predicate is flat past
  // `achieving` (non-monotone pocket), walk back until it fails.
  const toward = Math.sign(failing - achieving) || Math.sign(from - achieving)
  let guard = 0
  while (guard < 8 && reached(at(achieving + toward * ctx.precision))) {
    const next = achieving + toward * ctx.precision
    if (Math.sign(from - next) !== Math.sign(from - achieving) && next !== from) break
    achieving = next
    guard++
  }
  // Whole-number measures (order counts) answer in whole units, rounded in the improving direction.
  let step = ctx.precision
  if (Number.isInteger(from)) {
    const snapped = ctx.lever.sense === 'up' ? Math.ceil(achieving - 1e-9) : Math.floor(achieving + 1e-9)
    if (reached(at(snapped))) { achieving = snapped; step = 1 }
  }
  const finalResult = at(achieving)
  const gradeAfter = gradeOf(finalResult)
  const dirWord = ctx.direction === 'higher' ? '越大越好' : '越小越好'
  const way = ctx.lever.sense === 'down' ? '降低' : '提高'
  return {
    reachable: true,
    measure: ctx.lever.measure,
    from,
    to: achieving,
    gradeBefore: ctx.grade,
    gradeAfter,
    totalAfter: totalOf(finalResult),
    step,
    note: `考核项「${ctx.rule.item}」${dirWord}。${roleText(ctx.lever)}「${ctx.lever.name}」（${ctx.lever.measure}），${way}到 ${roundNote(achieving)} 可升到${gradeAfter ?? ctx.nextName}（目标下一级 ${ctx.nextName}）。${step === 1 ? '整数度量按改善方向取整，往原值方向退 1 就达不到' : `二分精度 ${ctx.precision}：往原值方向退这么多就达不到`}。逐日数据未改，按日覆盖可能稀释月度改动。`,
  }
}

function roundNote(n: number): string {
  if (!Number.isFinite(n)) return String(n)
  const abs = Math.abs(n)
  const digits = abs >= 100 ? 2 : abs >= 1 ? 4 : 6
  return String(Math.round(n * 10 ** digits) / 10 ** digits)
}
