// B3: score every scoring rule of the library for one station.
import { decisionKeysOf, dependencyIds, tid } from './decisions.ts'
import { evalMetrics } from './metrics.ts'
import { evalExpr, exprText } from './expr.ts'
import { resolveRuleParams, stationTargets, tierValue } from './targets.ts'
import { scoreTemplate } from './templates.ts'
import { gradeRuleOf, periodDays } from './executors.ts'
import type { Computed, ItemScore, LibraryDoc, Missing, StationInput, Trace, TraceSink } from './types.ts'

/** Weight plan from the weight overrides: base and effective weight per weight rule, and items taken out of scoring. */
export interface WeightPlan {
  weight: Record<string, number>
  effective: Record<string, number>
  unassessed: Record<string, { reason: string; by: string }>
  /** Override ids that changed the plan, in execution order. */
  applied: string[]
}

/** Grade steps of "to_worst": the ladder has this many steps below the top grade. */
export function worstSteps(lib: LibraryDoc): number {
  const grades = gradeRuleOf(lib, 'monthly')?.grades
  return Math.max(1, (grades?.length ?? 4) - 1)
}

export const noScore = (kind: Missing['kind'], detail: string): { value: null; missing: Missing } => ({ value: null, missing: { kind, detail } })

/** Ids of every target of a metric (any group), for decision lookup. */
export function targetIdsOf(lib: LibraryDoc, metricId: string): string[] {
  return lib.targets.filter(t => t.metric === metricId).map(t => t.id)
}

/**
 * Last month's value of an improvement metric: given directly in `previous.improvement`, else computed from last
 * month's measures against the month before (`previous.previous`); null when neither is there.
 */
function previousImprovement(lib: LibraryDoc, station: StationInput, impId: string): number | null {
  const given = station.previous?.improvement?.[impId]
  if (given !== undefined) return given
  const last = station.previous?.measures
  const before = station.previous?.previous?.measures
  if (!last || !before) return null
  return evalMetrics(lib, last, {}, before)[impId]?.value ?? null
}

/** The improvement metric of a metric (本月对比上月), if the library has one. */
export function improvementMetric(lib: LibraryDoc, metricId: string): any | undefined {
  return lib.metrics.find(m => m.timeScope === '本月对比上月' && (m.dependencies ?? []).length === 1 && m.dependencies[0] === metricId)
}

interface Input { x: any; missing?: Missing; inputs: Trace['inputs']; extraIds: string[]; note?: string }

const IMPROVE_IDX = { challenge: 0, target: 1, threshold: 2, improve10: 3, improve5: 4, penalty: 5 }

/** Which rules of the safety rule_table match, as indexes into the flat list (6 per sub-item: challenge, target, threshold, improve 10%, improve 5%, penalty). */
function matchSafety(lib: LibraryDoc, station: StationInput, rule: any, metrics: Record<string, Computed>): Input {
  const matched: number[] = []
  const inputs: Trace['inputs'] = []
  const extraIds: string[] = []
  const notes: string[] = []
  for (const [i, item] of rule.params.items.entries()) {
    const base = i * 6
    const m = metrics[item.metric]
    extraIds.push(...dependencyIds(lib, item.metric), ...targetIdsOf(lib, item.metric))
    if (item.rules.length !== 6) return { x: null, missing: { kind: 'no-evaluator', detail: `${item.name}规则数不是 6，无法匹配` }, inputs, extraIds }
    if (m?.value == null) return { x: null, missing: m?.missing ?? { kind: 'missing-measure', detail: `${item.name}不可用` }, inputs, extraIds }
    const v = m.value
    const lower = lib.metrics.find(x => x.id === item.metric)?.direction !== 'higher'
    const challenge = tierValue(lib, station, item.metric, 'challenge').value
    const threshold = tierValue(lib, station, item.metric, 'threshold').value
    const target = tierValue(lib, station, item.metric, 'target').value
    if (challenge === null || threshold === null) return { x: null, missing: { kind: 'missing-param', detail: `${item.name}缺少挑战值或门槛值` }, inputs, extraIds }
    const better = (a: number, b: number) => lower ? a <= b : a >= b
    const imp = improvementMetric(lib, item.metric)
    const impValue = imp ? metrics[imp.id]?.value ?? null : null
    if (imp) extraIds.push(...dependencyIds(lib, imp.id), ...targetIdsOf(lib, imp.id))
    const steps = stationTargets(lib, station, item.metric).filter(t => t.tier === 'improvement').map(t => t.value as number).sort((a, b) => b - a)
    if (steps.length < 2) return { x: null, missing: { kind: 'missing-param', detail: `${item.name}缺少两档改善幅度目标（improvement）` }, inputs, extraIds }
    const [big, small] = steps as [number, number]
    // decision improvement-sign: a 10% drop is a result <= -10%, a 10% rise is >= +10%
    const improved = (size: number) => impValue !== null && (lower ? impValue <= -size : impValue >= size)
    const direction = (value: number | null) => value !== null && (lower ? value < 0 : value > 0)
    if (better(v, challenge)) matched.push(base + IMPROVE_IDX.challenge)
    if (target !== null && better(v, target)) matched.push(base + IMPROVE_IDX.target)
    const metThreshold = better(v, threshold)
    if (metThreshold) matched.push(base + IMPROVE_IDX.threshold)
    if (improved(big)) matched.push(base + IMPROVE_IDX.improve10)
    if (improved(small)) matched.push(base + IMPROVE_IDX.improve5)
    let penalty = !metThreshold && !improved(small)
    const lastImp = imp ? previousImprovement(lib, station, imp.id) : null
    if (penalty && imp && direction(impValue) && direction(lastImp)) {
      penalty = false
      notes.push(`${item.name}连续两个月朝改善方向，本月不扣分`)
      inputs.push({ name: `${item.name}上月改善值`, value: lastImp })
    }
    // interpretation improvement-no-history: a station with no last month cannot be judged on improvement;
    // new or first-month stations are not deducted, any other station lacks data
    if (penalty && impValue === null) {
      const fresh = station.facts?.firstMonth === true || (station.facts?.newStationDays ?? Infinity) <= periodDays(lib)
      if (!fresh) return { x: null, missing: { kind: 'missing-measure', detail: `${item.name}未达门槛，需要上月数据判断改善幅度` }, inputs, extraIds }
      penalty = false
      notes.push(`${item.name}无上月数据（新站或首月），不按改善不足扣分`)
    }
    if (penalty) matched.push(base + IMPROVE_IDX.penalty)
    inputs.push({ name: item.name, value: v, from: m.trace })
    inputs.push({ name: `${item.name}改善值`, value: impValue, ...(imp ? { from: metrics[imp.id]?.trace } : {}) })
  }
  return { x: { matched }, inputs, extraIds, note: notes.join('；') || undefined }
}

/** Daily values of a metric over the station's days; days that cannot be computed are skipped and counted. */
function dailyValues(lib: LibraryDoc, station: StationInput, metricId: string): { values: number[]; skippedDays: number } | null {
  if (!station.days?.length) return null
  const values: number[] = []
  let skippedDays = 0
  for (const day of station.days) {
    const r = evalMetrics(lib, day.measures)[metricId]
    if (r?.value == null) skippedDays++
    else values.push(r.value)
  }
  return values.length ? { values, skippedDays } : null
}

/** Ground-promotion order volume that counts: road areas under the recruit gate do not count (decision ground-promotion-gate). */
function groundVolume(rule: any, station: StationInput, metrics: Record<string, Computed>): Input {
  const gate = rule.params.precondition?.min ?? 0
  const areas = station.facts?.roadAreas
  if (areas) {
    const x = areas.filter(a => a.recruits >= gate).reduce((sum, a) => sum + a.orders, 0)
    return { x, inputs: [{ name: '达标路区单量', value: x }], extraIds: [], note: `${areas.filter(a => a.recruits < gate).length} 个路区拉新未满 ${gate} 人，不计单量` }
  }
  const recruits = station.measures.road_area_recruits
  const orders = metrics[rule.metric]
  if (recruits == null) return { x: null, missing: { kind: 'missing-measure', detail: '缺少路区拉新人数' }, inputs: [], extraIds: [] }
  return { x: recruits >= gate ? orders?.value ?? null : 0, missing: orders?.missing, inputs: [{ name: '路区拉新人数', value: recruits }, { name: '蓄客新客下单量', value: orders?.value ?? null, from: orders?.trace }], extraIds: [] }
}

/** The scoring rule in words, as the trace shows it; params resolve parameter anchors (empty leaves them as names). */
export function ruleText(rule: any, params: Record<string, number>): string {
  const p = rule.params ?? {}
  switch (rule.template) {
    case 'ratio_to_target': return `得分 = min(${p.cap}, 达成值 ÷ ${exprText(p.target)} × ${p.scale})，目标 ${exprText(p.target)} = ${params[p.target.param]}`
    case 'daily_breach_penalty': return `按日考核：某日占比高于 ${p.threshold} 扣 ${-p.perDay} 分，月度最多扣 ${-p.monthlyCap} 分`
    case 'per_event_penalty': return `每次扣 ${-p.perEvent} 分，月度最多扣 ${-p.cap} 分`
    case 'volume_incentive': return `达到 ${p.gate} 单起，每 ${p.step} 单加 ${p.perStep} 分，最多 ${p.cap} 分`
    case 'rule_table': return `按规则表计分：每个子项最多加或扣一次，合计夹取到 [${p.range.join(', ')}]`
    case 'grade_adjust': return `按${rule.item}调级：${p.bands.map((b: any) => `${b.min}${b.max === null ? '以上' : `~${b.max}`}单${b.downgrade === 'to_worst' ? '降至极差' : `降 ${b.downgrade} 级`}`).join('；')}`
    default: {
      const anchors = (p.anchors ?? []).map((a: any) => `${exprText(a.value)}${Number.isFinite(evalExpr(a.value, params)) && typeof a.value !== 'number' ? `(=${evalExpr(a.value, params)})` : ''}→${a.score}分`).join('，')
      return `分段线性插值：${anchors}；得分夹取到 [${(p.range ?? [p.min, p.max]).join(', ')}]`
    }
  }
}

/** Score one rule. Exported for override executors that rescore with different targets. */
export function scoreOne(lib: LibraryDoc, station: StationInput, rule: any, metrics: Record<string, Computed>, sink: TraceSink, plan?: WeightPlan): ItemScore {
  const metricC = metrics[rule.metric]
  const weight = rule.category === 'weight' ? rule.weight : null
  const effective = rule.category === 'weight' ? plan?.effective[rule.id] ?? rule.weight : null
  const path = tid(station.id, 'score', rule.id)
  const metric: Computed = metricC ? { value: metricC.value, ...(metricC.missing ? { missing: metricC.missing } : {}), trace: metricC.trace } : { value: null, missing: { kind: 'missing-measure', detail: `没有指标 ${rule.metric}` }, trace: '' }
  const baseKeys = [rule.id, ...dependencyIds(lib, rule.metric), ...targetIdsOf(lib, rule.metric)]
  const finish = (assessed: boolean, scoreV: { value: number | null; missing?: Missing }, trace: Partial<Trace>): ItemScore => {
    const t: Trace = {
      id: path, kind: 'score', object: rule.id, inputs: [], rule: '', overrides: [], decisionKeys: decisionKeysOf(lib, baseKeys),
      value: scoreV.value, ...(scoreV.missing ? { missing: scoreV.missing } : {}), ...trace,
    }
    sink.add(t)
    return { rule: rule.id, item: rule.item, category: rule.category, weight, effectiveWeight: effective, assessed, metric, score: { value: scoreV.value, ...(scoreV.missing ? { missing: scoreV.missing } : {}), trace: path } }
  }

  const skip = plan?.unassessed[rule.id]
  if (skip) return finish(false, noScore('not-assessed', skip.reason), { rule: `${rule.item}不计分：${skip.reason}`, overrides: [skip.by], decisionKeys: decisionKeysOf(lib, [...baseKeys, skip.by]) })
  if (rule.groundPromotionGate === true && station.facts?.groundPromotion !== true) {
    return finish(false, noScore('not-assessed', '非地推试点站点'), { rule: `${rule.item}只考核新开拉新需求的站点` })
  }

  const resolved = resolveRuleParams(lib, station, rule)
  let input: Input
  if (rule.template === 'rule_table') input = matchSafety(lib, station, rule, metrics)
  else if (rule.template === 'daily_breach_penalty') {
    const d = dailyValues(lib, station, rule.metric)
    input = d ? { x: d.values, inputs: [{ name: '逐日占比', value: d.values }], extraIds: [], note: d.skippedDays ? `${d.skippedDays} 天无法计算，未计入` : undefined }
      : { x: null, missing: { kind: 'missing-measure', detail: '缺少逐日数据' }, inputs: [], extraIds: [] }
  } else if (rule.template === 'volume_incentive') input = groundVolume(rule, station, metrics)
  else input = { x: metric.value, missing: metric.missing, inputs: [{ name: rule.metric, value: metric.value, from: metric.trace }], extraIds: [] }

  const inputs: Trace['inputs'] = [...input.inputs, ...Object.entries(resolved.params).map(([name, value]) => ({ name: `参数 ${name}`, value, from: resolved.sources[name] === 'issued' ? undefined : resolved.sources[name] }))]
  const keys = decisionKeysOf(lib, [...baseKeys, ...input.extraIds])
  const text = ruleText(rule, resolved.params) + (input.note ? `（${input.note}）` : '')
  if (input.missing) return finish(true, { value: null, missing: input.missing }, { inputs, rule: text, decisionKeys: keys })
  if (resolved.lacking.length) {
    const grouped = lib.targets.some(t => t.metric === rule.metric && t.group)
    const detail = `缺少目标参数 ${resolved.lacking.join('、')}${grouped ? '（目标按分组取值，检查站点分组）' : '（灯塔下发）'}`
    return finish(true, noScore('missing-param', detail), { inputs, rule: text, decisionKeys: keys })
  }
  const r = scoreTemplate(rule, input.x, resolved.params)
  let value: number | null
  if (rule.template === 'grade_adjust') value = r.value === null ? 0 : r.value === 'to_worst' ? -worstSteps(lib) : -(r.value as number)
  else value = r.value as number | null
  return finish(true, { value, ...(r.missing ? { missing: r.missing } : {}) }, { inputs, rule: text, decisionKeys: keys })
}

/** Score all scoring rules of the library for a station (before score-level overrides). */
export function scoreRules(lib: LibraryDoc, station: StationInput, metrics: Record<string, Computed>, sink: TraceSink, plan?: WeightPlan): ItemScore[] {
  return lib.scoringRules.map(rule => scoreOne(lib, station, rule, metrics, sink, plan))
}
