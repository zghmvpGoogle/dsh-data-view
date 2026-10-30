// B5: total = Σ score x effective weight ÷ weightScale + adjust items (clamped); 调级 items give grade steps.
// scoreStation composes metrics (B2), scoring (B3), overrides (B4) and aggregation.
import { decisionKeysOf, tid } from './decisions.ts'
import { computeMetrics, refreshMetricPlan } from './metrics.ts'
import { applyApproved, applyWeather, flushOverrideTraces, newCityGate, planWeights, prepareMetricOverrides, startRun } from './overrides.ts'
import type { OverrideRun } from './overrides.ts'
import { scoreRules, worstSteps } from './score.ts'
import type { Computed, ItemScore, LibraryDoc, Missing, StationInput, StationScore, Trace, TraceSink } from './types.ts'

const fmt = (n: number): string => String(Math.round(n * 1e6) / 1e6)

/** adjustCap as [lo, hi]: a number n means [-n, n]; null means no cap. */
function capRange(cap: unknown): [number, number] | null {
  if (typeof cap === 'number') return [-Math.abs(cap), Math.abs(cap)]
  if (Array.isArray(cap) && cap.length === 2) return [cap[0], cap[1]]
  return null
}

function mergedKeys(lib: LibraryDoc, sink: TraceSink, items: ItemScore[], own: string[]): string[] {
  const keys = new Set<string>(decisionKeysOf(lib, own))
  for (const item of items) for (const k of sink.get(item.score.trace)?.decisionKeys ?? []) keys.add(k)
  return [...keys].sort()
}

/**
 * Aggregate item scores into a StationScore. Items that are assessed but have no score make the total null (with the reason);
 * items not assessed are left out. Adjust items are clamped to their scoreRange, then the sum to aggregation.adjustCap.
 */
export function aggregate(lib: LibraryDoc, station: StationInput, items: ItemScore[], sink: TraceSink, run: OverrideRun): StationScore {
  const agg = lib.aggregation
  const aggId: string = agg?.id ?? 'aggregation_total'
  const scale: number = agg?.weightScale ?? 100
  const rules = new Map(lib.scoringRules.map(r => [r.id, r]))
  const worst = worstSteps(lib)
  let firstMissing: Missing | null = null
  const miss = (item: ItemScore): void => {
    firstMissing ??= { kind: item.score.missing?.kind ?? 'missing-measure', detail: `「${item.item}」不可计算：${item.score.missing?.detail ?? '无得分'}` }
  }

  // Weighted part.
  let weighted: number | null = 0
  const wInputs: Trace['inputs'] = []
  for (const item of items.filter(i => i.category === 'weight' && i.assessed)) {
    if (item.score.value === null) { miss(item); weighted = null; continue }
    wInputs.push({ name: `${item.item}得分`, value: item.score.value, from: item.score.trace }, { name: `${item.item}权重`, value: item.effectiveWeight })
    if (weighted !== null) weighted += item.score.value * (item.effectiveWeight ?? 0) / scale
  }
  const weightedMissing = weighted === null ? firstMissing : null

  // Adjust part: clamp each item to its scoreRange, then the sum to adjustCap.
  let adjust: number | null = 0
  const aInputs: Trace['inputs'] = []
  for (const item of items.filter(i => i.category === 'adjust' && i.assessed)) {
    if (item.score.value === null) { miss(item); adjust = null; continue }
    const range: [number, number] | null = rules.get(item.rule)?.scoreRange ?? null
    let v = item.score.value
    if (range && (v < range[0] || v > range[1])) {
      const clamped = Math.min(range[1], Math.max(range[0], v))
      const t = sink.get(item.score.trace)
      if (t) { t.rule += `；夹取到 [${range.join(', ')}]：${fmt(v)} → ${fmt(clamped)}`; t.value = clamped }
      item.score.value = v = clamped
    }
    aInputs.push({ name: `${item.item}`, value: v, from: item.score.trace })
    if (adjust !== null) adjust += v
  }
  const cap = capRange(agg?.adjustCap)
  let adjustNote = ''
  if (adjust !== null && cap && (adjust < cap[0] || adjust > cap[1])) {
    const clamped = Math.min(cap[1], Math.max(cap[0], adjust))
    adjustNote = `；合计 ${fmt(adjust)} 夹取到调分上限 [${cap.join(', ')}]：${fmt(clamped)}`
    adjust = clamped
  }
  const adjustMissing = adjust === null ? firstMissing : null

  // Grade steps from 调级 items.
  const gradeAdjust: NonNullable<StationScore['gradeAdjust']> = []
  let gradeSteps = 0
  let gradesOk = true
  for (const item of items.filter(i => i.category === 'grade' && i.assessed)) {
    if (item.score.value === null) { miss(item); gradesOk = false; continue }
    if (item.score.value < 0) {
      gradeSteps += item.score.value
      gradeAdjust.push({ rule: item.rule, steps: item.score.value <= -worst ? 'to_worst' : 1 })
    }
  }

  // A station of a new city (change.cities) needs the 有效运力 item the scheme gives no scoring rule for: no total, never an estimate from nine items.
  const newCity = newCityGate(lib, station, run)
  const total = newCity || weighted === null || adjust === null || !gradesOk ? null : weighted + adjust
  const totalMissing = total === null ? newCity ?? firstMissing ?? { kind: 'missing-measure' as const, detail: '汇总项缺失' } : null
  const wPath = tid(station.id, 'total', 'weighted'), aPath = tid(station.id, 'total', 'adjust'), tPath = tid(station.id, 'total', aggId)
  const keys = mergedKeys(lib, sink, items, [aggId, ...run.applied])
  sink.add({
    id: wPath, kind: 'total', object: aggId, inputs: wInputs, rule: `权重项得分 = Σ(单项得分 × 有效权重 ÷ ${scale})`,
    overrides: run.applied.filter(o => run.notes.get(o) && ['weight_migration', 'new_station_exemption'].includes(lib.overrides.find(x => x.id === o)?.kind)),
    decisionKeys: keys, value: weighted, ...(weightedMissing ? { missing: weightedMissing } : {}),
  })
  sink.add({
    id: aPath, kind: 'total', object: aggId, inputs: aInputs, rule: `调分 = Σ调分项（各项夹取到分值区间）${adjustNote}`,
    overrides: [], decisionKeys: keys, value: adjust, ...(adjustMissing ? { missing: adjustMissing } : {}),
  })
  sink.add({
    id: tPath, kind: 'total', object: aggId, inputs: [{ name: '权重项得分', value: weighted, from: wPath }, { name: '调分', value: adjust, from: aPath }, { name: '调级步数', value: gradeSteps }],
    rule: agg?.formulaDecided ?? '总得分 = 权重项得分 + 调分项', overrides: [...run.applied], decisionKeys: keys, value: total, ...(totalMissing ? { missing: totalMissing } : {}),
  })
  const c = (value: number | null, path: string, missing: Missing | null): Computed => ({ value, ...(missing ? { missing } : {}), trace: path })
  return {
    station: station.id, items,
    weighted: c(weighted, wPath, weightedMissing), adjust: c(adjust, aPath, adjustMissing), total: c(total, tPath, totalMissing),
    gradeSteps, gradeAdjust, appliedOverrides: [...run.applied], skipped: run.skipped, approvedGrade: run.approvedGrade, trace: tPath,
  }
}

/** Score one station for one month: metrics, scoring rules, scoring-level overrides, aggregation. */
export function scoreStation(lib: LibraryDoc, station: StationInput, sink: TraceSink): StationScore {
  refreshMetricPlan(lib)
  const run = startRun(lib)
  const plan = planWeights(lib, station, run)
  const opts = prepareMetricOverrides(lib, station, run)
  const metrics = computeMetrics(lib, station, sink, opts)
  const items = scoreRules(lib, station, metrics, sink, plan)
  // Weight overrides appear on every weight item whose effective weight they changed.
  for (const item of items) {
    if (item.category !== 'weight') continue
    const t = sink.get(item.score.trace)
    if (t && (!item.assessed || item.effectiveWeight !== item.weight)) for (const id of plan.applied) if (!t.overrides.includes(id)) t.overrides.push(id)
  }
  applyWeather(lib, station, items, sink, run)
  applyApproved(lib, station, items, sink, run)
  const result = aggregate(lib, station, items, sink, run)
  flushOverrideTraces(lib, station, sink, run)
  return result
}
