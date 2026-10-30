// B4: override executors for the scoring layers, in the order of the plan:
// weight migration -> new-station exemption (proportional reweight) -> low achievement as met -> must-day factor
// -> bad-weather target adjust and score blend -> special day -> approved adjustment.
// Grade-level overrides (worst-ratio exemption, consecutive downgrade) live in overrides-grade.ts.
import { decisionKeysOf, tid } from './decisions.ts'
import { astRefs, evalExpr } from './expr.ts'
import { evalMetrics } from './metrics.ts'
import type { MetricOptions } from './metrics.ts'
import { param } from './params.ts'
import { overrideOf, periodDays } from './executors.ts'
import type { OverrideKind } from './executors.ts'
import { resolveRuleParams, tierValue } from './targets.ts'
import { scoreTemplate } from './templates.ts'
import type { WeightPlan } from './score.ts'
import type { Computed, ItemScore, LibraryDoc, Missing, StationInput, Trace, TraceSink } from './types.ts'

export interface Skipped { object: string; reason: string }

/** What the executors did for one station: applied overrides in order, skipped ones with reason, and per-override notes for the trace. */
export interface OverrideRun {
  applied: string[]
  skipped: Skipped[]
  notes: Map<string, { lines: string[]; inputs: Trace['inputs']; value: unknown }>
  approvedGrade: string | null
}

export function newRun(): OverrideRun {
  return { applied: [], skipped: [], notes: new Map(), approvedGrade: null }
}

const find = (lib: LibraryDoc, id: string): any | undefined => lib.overrides.find(o => o.id === id)
const ruleById = (lib: LibraryDoc, id: string): any | undefined => lib.scoringRules.find(r => r.id === id)

function apply(run: OverrideRun, id: string, line: string, inputs: Trace['inputs'] = [], value: unknown = true): void {
  if (!run.applied.includes(id)) run.applied.push(id)
  const n = run.notes.get(id) ?? { lines: [], inputs: [], value }
  n.lines.push(line)
  n.inputs.push(...inputs)
  n.value = value
  run.notes.set(id, n)
}

function skip(run: OverrideRun, object: string, reason: string): void {
  if (!run.skipped.some(s => s.object === object && s.reason === reason)) run.skipped.push({ object, reason })
}

/** Write one trace per applied override: `<station>/override/<id>`. */
export function flushOverrideTraces(lib: LibraryDoc, station: StationInput, sink: TraceSink, run: OverrideRun): void {
  for (const id of run.applied) {
    const o = find(lib, id)
    const n = run.notes.get(id)
    sink.add({
      id: tid(station.id, 'override', id), kind: 'override', object: id, inputs: n?.inputs ?? [],
      rule: `${o?.name ?? id}：${(n?.lines ?? []).join('；')}`, overrides: [], decisionKeys: decisionKeysOf(lib, [id, ...(o?.targets ?? [])]), value: n?.value ?? true,
    })
  }
}

/** Add override ids to the trace of an item and set its new value/rule text. */
function touch(lib: LibraryDoc, sink: TraceSink, item: ItemScore, overrideIds: string[], patch: { value?: number | null; rule?: string; inputs?: Trace['inputs'] }): void {
  const t = sink.get(item.score.trace)
  if (!t) return
  for (const id of overrideIds) if (!t.overrides.includes(id)) t.overrides.push(id)
  if (patch.value !== undefined) t.value = patch.value
  if (patch.rule) t.rule += `；${patch.rule}`
  if (patch.inputs) t.inputs.push(...patch.inputs)
  t.decisionKeys = [...new Set([...t.decisionKeys, ...decisionKeysOf(lib, overrideIds)])].sort()
}

/**
 * Overrides that never run in the scoring executors for a library, with reason: not applicable this month or not executable.
 * The city runner adds them to CityResult.skipped.
 */
export function skippedOverrides(lib: LibraryDoc): Skipped[] {
  const out: Skipped[] = []
  const must = overrideOf(lib, 'must_day')
  if (must && (must.change?.applicable === false || !(must.change?.dates ?? []).length)) out.push({ object: must.id, reason: must.change?.note ?? '本月没有必达日，不执行' })
  const city = overrideOf(lib, 'new_city_capacity')
  if (city && !lib.scoringRules.some(r => r.metric === 'effective_capacity_rate')) {
    const cities = newCityStations(city)
    out.push({
      object: city.id,
      reason: cities
        ? `新城条款只适用于${cities.join('、')}的站点；有效运力考核没有计分规则，无法执行，这些站点的总分记为缺数据，其他城市的站点不受影响`
        : '本城市不在新城名单内，本月不适用；有效运力考核没有计分规则，无法执行',
    })
  }
  return out
}

/** Cities the new-city clause applies to when the scheme covers several cities (change.cities), or null when the library does not say. */
function newCityStations(override: any): string[] | null {
  const cities = override?.change?.cities
  return Array.isArray(cities) && cities.length ? cities : null
}

/**
 * New-city clause for a station of a listed city (override_new_city_effective_capacity.change.cities, decision effective-capacity-new-city-stations):
 * the scheme keeps the 有效运力 assessment at 20% weight for new cities but gives no scoring rule for it, so the total cannot be computed.
 * Records the override on the station and returns the reason the total is missing; null when the clause does not apply to the station.
 */
export function newCityGate(lib: LibraryDoc, station: StationInput, run: OverrideRun): Missing | null {
  const override = overrideOf(lib, 'new_city_capacity')
  const cities = newCityStations(override)
  const city = station.group?.['城市']
  if (!override || !cities || !city || !cities.includes(city)) return null
  if (lib.scoringRules.some(r => r.metric === 'effective_capacity_rate')) return null
  const detail = `${city}在新城名单内，新开城条款要求保留有效运力考核（20% 权重），其余九项按比例缩为 80%；方案没有有效运力的计分规则，总分记为缺数据，不按九项估算`
  apply(run, override.id, detail, [{ name: '站点所在城市', value: city }], 'no-evaluator')
  return { kind: 'no-evaluator', detail }
}

/** Which layer executes each override: scoring (here), grade (overrides-grade.ts / grade.ts), payout (payout.ts), scope (run.ts: which stations take part at all), or none (a principle). */
export const OVERRIDE_OWNER: Record<OverrideKind, 'scoring' | 'grade' | 'payout' | 'principle' | 'scope'> = {
  new_station_exemption: 'scoring', low_achievement_as_met: 'scoring', weight_migration: 'scoring',
  new_city_capacity: 'scoring', first_month_grade: 'grade', new_station_no_penalty: 'payout',
  new_station_independent: 'scoring', must_day: 'scoring', bad_weather_target: 'scoring',
  bad_weather_blend: 'scoring', bad_weather_no_exclusion: 'principle', special_day: 'scoring',
  worst_ratio_exemption: 'grade', violation_no_exemption: 'grade', consecutive_downgrade: 'grade',
  approved_adjustment: 'scoring', test_sites_excluded: 'scope',
}

/** Library-level skips, copied onto each station so its result explains itself. */
export function startRun(lib: LibraryDoc): OverrideRun {
  const run = newRun()
  for (const s of skippedOverrides(lib)) run.skipped.push(s)
  return run
}

// ---------------------------------------------------------------- weights

/**
 * Weight migration (new station under change.newStationDaysUnder days / non-A station), then new-station exemption for
 * change.withinDays days from the first day over change.firstDayOrdersOver orders, with proportional reweight
 * (decision new-station-reweight). The day counts are decision-table parameters read from the scheme text.
 */
export function planWeights(lib: LibraryDoc, station: StationInput, run: OverrideRun): WeightPlan {
  const rules = lib.scoringRules.filter(r => r.category === 'weight')
  const weight: Record<string, number> = Object.fromEntries(rules.map(r => [r.id, r.weight]))
  const unassessed: WeightPlan['unassessed'] = {}
  const applied: string[] = []
  const nd = station.facts?.newStationDays ?? null

  const mig = overrideOf(lib, 'weight_migration')
  if (mig) {
    const kind = station.group?.['站点类型']
    const reasons: string[] = []
    if (kind !== undefined && kind !== 'A类站点') reasons.push(`站点类型为「${kind}」，无核心运力目标`)
    const migrationDays = param(mig, mig.id, 'change.newStationDaysUnder', 'number')
    if (nd !== null && nd < migrationDays) reasons.push(`新开站 ${nd} 天，不满 ${migrationDays} 天`)
    if (station.facts?.weightMigration) reasons.push('月中切换站或替换站')
    if (reasons.length) {
      const split: Record<string, number> = mig.change.perItemSplit ?? {}
      const recipients = rules.filter(r => r.metric in split)
      const sources = rules.filter(r => (mig.targets ?? []).includes(r.id) && !(r.metric in split))
      const total = recipients.reduce((sum, r) => sum + split[r.metric], 0)
      if (recipients.length && total > 0) {
        let moved = 0
        for (const src of sources) {
          for (const r of recipients) weight[r.id] += weight[src.id] * split[r.metric] / total
          moved += weight[src.id]
          weight[src.id] = 0
          unassessed[src.id] = { reason: `权重迁移：${reasons.join('，')}`, by: mig.id }
        }
        applied.push(mig.id)
        apply(run, mig.id, `${reasons.join('，')}；${sources.map(s => s.item).join('、')}不计分，权重 ${moved} 按 ${recipients.map(r => `${r.item} ${split[r.metric]}`).join('、')} 的比例迁入`, [{ name: '迁移权重', value: moved }])
      }
    }
  }

  const ex = overrideOf(lib, 'new_station_exemption')
  const exemptDays = ex ? param(ex, ex.id, 'change.withinDays', 'number') : null
  let effective = { ...weight }
  if (ex && exemptDays !== null && nd !== null && nd >= 1 && nd <= exemptDays) {
    const firstDay = param(ex, ex.id, 'change.firstDayOrdersOver', 'number')
    const names: string[] = []
    for (const id of ex.targets ?? []) {
      if (!(id in weight)) continue
      unassessed[id] ??= { reason: `新开站免考：首日（订单量大于 ${firstDay} 单）起第 ${nd} 天，${exemptDays} 天内不考核`, by: ex.id }
      if (unassessed[id].by === ex.id) names.push(ruleById(lib, id)?.item ?? id)
    }
    const live = rules.filter(r => !unassessed[r.id])
    const sum = live.reduce((s, r) => s + weight[r.id], 0)
    const scale = lib.aggregation?.weightSum ?? rules.reduce((s, r) => s + r.weight, 0)
    effective = Object.fromEntries(rules.map(r => [r.id, unassessed[r.id] || sum === 0 ? 0 : weight[r.id] * scale / sum]))
    applied.push(ex.id)
    apply(run, ex.id, `首日起第 ${nd} 天，${names.join('、')}不考核；其余权重按比例放大到合计 ${scale}（×${(scale / sum).toFixed(4)}）`, [{ name: '参与计分权重合计', value: sum }])
  } else {
    for (const id of Object.keys(unassessed)) effective[id] = 0
  }
  return { weight, effective, unassessed, applied }
}

// ---------------------------------------------------------------- measure-level overrides

const utc = (date: string): number => Date.parse(`${date}T00:00:00Z`)
const addDays = (date: string, n: number): string => new Date(utc(date) + n * 86400000).toISOString().slice(0, 10)

/** Count measures a metric formula reads directly; null when it also reads other metrics (cannot be re-weighted by measure). */
function directMeasures(lib: LibraryDoc, metricId: string): string[] | null {
  const m = lib.metrics.find(x => x.id === metricId)
  if (!m?.formula?.ast) return null
  const refs = [...new Set<string>(astRefs(m.formula.ast))]
  return refs.some(r => lib.metrics.some(x => x.id === r)) ? null : refs
}

const compare = (a: number, op: string, b: number): boolean => op === '<=' ? a <= b : op === '<' ? a < b : op === '>=' ? a >= b : op === '>' ? a > b : false

/**
 * Overrides that change measure values before metrics are computed: new-station 7-day independence, must-day factor,
 * low achievement as met. Returns the overlay for computeMetrics.
 */
export function prepareMetricOverrides(lib: LibraryDoc, station: StationInput, run: OverrideRun): MetricOptions {
  const overlay: Record<string, Record<string, number>> = {}
  const overlayBy: Record<string, string[]> = {}
  const cur = (metric: string, measure: string): number | null => overlay[metric]?.[measure] ?? station.measures[measure] ?? null
  const set = (metric: string, measure: string, value: number, by: string): void => {
    (overlay[metric] ??= {})[measure] = value
    const list = (overlayBy[metric] ??= [])
    if (!list.includes(by)) list.push(by)
  }
  const days = station.days ?? []
  const skipWindow = new Set<string>()

  // New-station independence (decision new-station-7day): the first change.days days (7 in the 2026-10 schemes) leave
  // the monthly cumulative of on-time rate. A station opened more than a month before that window has none in the month.
  const seven = overrideOf(lib, 'new_station_independent')
  const nd = station.facts?.newStationDays ?? null
  const span = seven ? param(seven, seven.id, 'change.days', 'number') : 0
  if (seven && nd !== null && nd >= 1 && nd < span + periodDays(lib)) {
    if (!days.length) skip(run, seven.id, `缺少逐日数据，无法把新开业前 ${span} 天移出月累计`)
    else {
      const first = station.facts?.newStationFirstDate ?? addDays(days.map(d => d.date).sort().at(-1)!, -(nd - 1))
      const window = days.filter(d => utc(d.date) >= utc(first) && utc(d.date) < utc(first) + span * 86400000)
      if (window.length) {
        const done: string[] = []
        for (const id of seven.targets ?? []) {
          const measures = directMeasures(lib, id)
          if (!measures) continue
          const bad = measures.find(m => cur(id, m) === null || window.some(d => d.measures[m] == null))
          if (bad) { skip(run, seven.id, `${id}：度量 ${bad} 缺少月值或逐日值，无法剔除前 ${span} 天`); continue }
          for (const m of measures) set(id, m, cur(id, m)! - window.reduce((sum, d) => sum + d.measures[m]!, 0), seven.id)
          done.push(id)
        }
        for (const d of window) skipWindow.add(d.date)
        if (done.length) apply(run, seven.id, `首日 ${first}，前 ${span} 天（${window.length} 天有数据）单独核算，不计入 ${done.join('、')} 的月累计`, [{ name: '剔除天数', value: window.length }])
      }
    }
  }

  // Must-day factor: numerator and denominator of the day multiplied by n (n-1 extra copies of the day).
  const must = overrideOf(lib, 'must_day')
  if (must && must.change?.applicable !== false && (must.change?.dates ?? []).length) {
    const n = station.facts?.mustDayFactor ?? null
    const dates = new Set<string>(must.change.dates)
    const mustDays = days.filter(d => (d.flags?.mustDay || dates.has(d.date)) && !skipWindow.has(d.date))
    if (mustDays.length) {
      const factorMin = param(must, must.id, 'change.factorMin', 'number')
      const factorMax = param(must, must.id, 'change.factorMax', 'number')
      if (n === null || n < factorMin || n > factorMax) skip(run, must.id, `必达日系数 n 缺失或不在 ${factorMin}~${factorMax}`)
      else {
        const done: string[] = []
        for (const id of must.targets ?? []) {
          const measures = directMeasures(lib, id)
          if (!measures) continue
          if (measures.some(m => cur(id, m) === null || mustDays.some(d => d.measures[m] == null))) { skip(run, must.id, `${id}：必达日缺少逐日度量`); continue }
          for (const m of measures) set(id, m, cur(id, m)! + (n - 1) * mustDays.reduce((s, d) => s + d.measures[m]!, 0), must.id)
          done.push(id)
        }
        if (done.length) apply(run, must.id, `${mustDays.length} 个必达日，分子分母乘以 ${n} 后计入 ${done.join('、')}`, [{ name: '系数 n', value: n }])
      }
    }
  }

  // Low achievement as met (decision low-achievement-as-met): such a day counts as exactly the 80 tier for capacity.
  const low = overrideOf(lib, 'low_achievement_as_met')
  const cond = low?.when?.daily
  if (low && cond && days.length) {
    const capRule = ruleById(lib, (low.targets ?? [])[0])
    const daily = days.map(d => evalMetrics(lib, d.measures)[cond.metric]?.value ?? null)
    const flagged = days.filter((_, i) => daily[i] !== null && compare(daily[i]!, cond.op, cond.value))
    // no day has the inputs of the condition (e.g. no daily forecast): the override cannot be judged, which is not the
    // same as no day meeting it
    if (daily.every(v => v === null)) skip(run, low.id, `逐日数据算不出 ${cond.metric}（缺逐日度量），无法判断哪些天${cond.op} ${cond.value}，本月未替换`)
    if (capRule && flagged.length) {
      const substitute = param(low, low.id, 'effect.substituteTier', 'number')
      const tier = tierValue(lib, station, capRule.metric, substitute)
      const monthly = cur(capRule.metric, 'effective_scheduled_riders')
      if (tier.value === null) skip(run, low.id, `无法取 ${substitute} 分档目标：${tier.reason}`)
      else if (monthly === null) skip(run, low.id, '缺少月度有效排班骑手数')
      else {
        let delta = 0
        const used: string[] = []
        for (const d of flagged) {
          const demand = evalMetrics(lib, d.measures)['demand_orders']?.value
          const eff = d.measures.station_safety_efficiency ?? station.measures.station_safety_efficiency
          const riders = d.measures.effective_scheduled_riders
          if (demand == null || eff == null || eff === 0 || riders == null) { skip(run, low.id, `${d.date} 缺少逐日需求单量、安全人效或有效排班骑手数，该日未替换`); continue }
          delta += tier.value * demand / eff - riders
          used.push(d.date)
        }
        if (used.length) {
          set(capRule.metric, 'effective_scheduled_riders', monthly + delta, low.id)
          apply(run, low.id, `${used.length} 天订单达成率 ${cond.op} ${cond.value}（${used.join('、')}），当日有效排班骑手数按 ${substitute} 分档 ${tier.value} 折算`, [{ name: '有效排班骑手数调整量', value: delta }])
        }
      }
    }
  }
  return { overlay, overlayBy }
}

// ---------------------------------------------------------------- weather

function inInterval(text: string, x: number): boolean {
  const m = /^([(\[])\s*([\d.]+)%\s*,\s*([\d.]+)%\s*([)\]])$/.exec(text)
  if (!m) return false
  const lo = Number(m[2]) / 100, hi = Number(m[3]) / 100
  return (m[1] === '(' ? x > lo : x >= lo) && (m[4] === ')' ? x < hi : x <= hi)
}

/** Anchors must get better strictly as the score rises. */
function monotone(anchors: Array<{ value: number; score: number }>, direction: string): boolean {
  const by = [...anchors].sort((a, b) => a.score - b.score)
  return by.every((a, i) => i === 0 || (direction === 'lower' ? a.value < by[i - 1].value : a.value > by[i - 1].value))
}

const camel = (id: string): string => id.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())
const WEATHER = { bad: '比较恶劣天气', severe: '非常恶劣天气' } as const

/** Special-day score (decision special-day-negative-formula): positive Y/X*100 capped at `cap` (change.scoreCap, 120 in the 2026-10 schemes); negative 100+(1-Y/X)*100, capped at `cap` when Y<=X, floored at 0 when Y>X. */
export function specialDayScore(direction: 'higher' | 'lower', y: number, x: number, cap: number): { value: number | null; missing?: Trace['missing'] } {
  if (x === 0) return { value: null, missing: { kind: 'divide-by-zero', detail: '特殊日目标值为 0' } }
  if (direction === 'higher') return { value: Math.min(cap, y / x * 100) }
  const v = 100 + (1 - y / x) * 100
  return { value: y <= x ? Math.min(cap, v) : Math.max(0, v) }
}

/**
 * Bad-weather target adjustment, bad-weather score blend (decision bad-weather-blend) and special-day scoring (decision
 * special-day-negative-formula). A special day replaces that day's bad-weather treatment (decision special-day-vs-bad-weather).
 * Mutates the scores of the blended rules; the monthly score is the "regular" part.
 */
export function applyWeather(lib: LibraryDoc, station: StationInput, items: ItemScore[], sink: TraceSink, run: OverrideRun): void {
  const blend = overrideOf(lib, 'bad_weather_blend')
  const targetOv = overrideOf(lib, 'bad_weather_target')
  const special = overrideOf(lib, 'special_day')
  const days = (station.days ?? []).filter(d => d.flags?.badWeather || d.flags?.specialDay)
  if (!blend || !days.length) return
  const month = station.measures.pushed_delivery_orders
  if (month == null) { skip(run, blend.id, '缺少月度推配送订单，无法算恶劣天气权重'); return }
  if (days.some(d => d.measures.pushed_delivery_orders == null)) { skip(run, blend.id, '恶劣天气日缺少当日推配送订单'); return }
  const bad = days.reduce((s, d) => s + d.measures.pushed_delivery_orders!, 0)
  const wRegular = month / (month + bad), wBad = bad / (month + bad)
  const capRule = targetOv ? ruleById(lib, param(targetOv, targetOv.id, 'change.capacityRule', 'string')) : undefined
  const capTier = targetOv ? param(targetOv, targetOv.id, 'change.capacityTier', 'number') : null
  const t80 = capRule && capTier !== null ? tierValue(lib, station, capRule.metric, capTier).value : null

  for (const ruleId of blend.targets ?? []) {
    const rule = ruleById(lib, ruleId)
    const item = items.find(i => i.rule === ruleId)
    if (!rule || !item || item.score.value === null) continue
    const resolved = resolveRuleParams(lib, station, rule)
    if (resolved.lacking.length) continue
    const key = camel(rule.metric)
    const dayScores: number[] = []
    const adjustedDays: string[] = []
    const specialDays: string[] = []
    let failed: string | null = null
    for (const d of days) {
      const y = evalMetrics(lib, d.measures)[rule.metric]?.value
      if (y == null) { failed = `${d.date} 缺少当日 ${rule.item} 所需度量`; break }
      // special.change.overridesBadWeather (decision special-day-vs-bad-weather; absent = true): on a day that is both, the
      // special-day rule replaces the bad-weather treatment; false keeps the bad-weather treatment on such days
      if (d.flags?.specialDay && special && !(d.flags?.badWeather && special.change?.overridesBadWeather === false)) {
        const anchor100 = rule.params.anchors.find((a: any) => a.score === 100)
        const r = specialDayScore(rule.params.direction, y, evalExpr(anchor100.value, resolved.params), param(special, special.id, 'change.scoreCap', 'number'))
        if (r.value === null) { failed = `${d.date} 特殊日：${r.missing!.detail}`; break }
        dayScores.push(r.value)
        specialDays.push(d.date)
        continue
      }
      let delta: Record<string, number> = {}
      const weather = d.flags?.badWeather ? WEATHER[d.flags.badWeather] : null
      if (targetOv && weather) {
        const share = d.peakBadOrderShare ?? null
        const band = share === null ? null : (targetOv.change.bands ?? []).find((b: any) => b.weather === weather && inInterval(b.peakBadOrderShare, share))
        const capacity = d.capacityRate ?? evalMetrics(lib, { ...d.measures, station_safety_efficiency: d.measures.station_safety_efficiency ?? station.measures.station_safety_efficiency })['schedule_capacity_rate']?.value ?? null
        if (share === null) skip(run, targetOv.id, `${d.date} 缺少高峰期打标订单占比，目标未调整`)
        else if (capacity === null || t80 === null) skip(run, targetOv.id, `${d.date} 缺少当日排班产能满足率或 80 分档目标，目标未调整`)
        else if (band && capacity >= t80) { delta = band[key] ?? {}; adjustedDays.push(d.date) }
      }
      const build = (dl: Record<string, number>) => rule.params.anchors.map((a: any) => ({ value: evalExpr(a.value, resolved.params) + (dl[String(a.score)] ?? 0), score: a.score }))
      let anchors = build(delta)
      if (adjustedDays.at(-1) === d.date && !monotone(anchors, rule.params.direction)) {
        // some scheme bands move the 100 line past the 0 line; the ranking would invert, so keep the monthly target
        skip(run, targetOv.id, `${d.date} ${rule.item}：调整后的锚点顺序颠倒（方案数据疑点），目标未调整`)
        adjustedDays.pop()
        anchors = build({})
      }
      const r = scoreTemplate({ ...rule, params: { ...rule.params, anchors } }, y, {})
      if (r.value === null) { failed = `${d.date} ${r.missing?.detail}`; break }
      dayScores.push(r.value as number)
    }
    if (failed) { skip(run, blend.id, `${rule.item}：${failed}，未融合`); continue }
    const mean = dayScores.reduce((s, v) => s + v, 0) / dayScores.length
    const monthly = item.score.value
    const final = monthly * wRegular + mean * wBad
    item.score.value = final
    const ids = [blend.id, ...(adjustedDays.length ? [targetOv.id] : []), ...(specialDays.length ? [special.id] : [])]
    const text = `恶劣天气融合：常规 ${monthly.toFixed(4)}×${wRegular.toFixed(4)} + 恶劣日均分 ${mean.toFixed(4)}×${wBad.toFixed(4)}`
    touch(lib, sink, item, ids, {
      value: final, rule: text + (adjustedDays.length ? `；${adjustedDays.length} 天目标已调整` : '') + (specialDays.length ? `；${specialDays.length} 个特殊日按特殊日公式` : ''),
      inputs: [{ name: '常规得分', value: monthly }, { name: '常规权重', value: wRegular }, { name: '恶劣日均分', value: mean }, { name: '恶劣权重', value: wBad }],
    })
    apply(run, blend.id, `${rule.item}：${text}`, [{ name: '推配送订单（月）', value: month }, { name: '恶劣天气日推配送订单', value: bad }], final)
    if (adjustedDays.length) apply(run, targetOv.id, `${rule.item}：${adjustedDays.join('、')} 的目标按高峰期打标占比分档调整`)
    if (specialDays.length) apply(run, special.id, `${rule.item}：${specialDays.join('、')} 按特殊日公式计分，取代当日恶劣天气融合`)
  }
}

// ---------------------------------------------------------------- approved adjustment

/** Approved adjustments (decision approved-adjustment): only entries in facts.approvedAdjustments; `score` replaces the item's score, `grade` is handed to overrides-grade. */
export function applyApproved(lib: LibraryDoc, station: StationInput, items: ItemScore[], sink: TraceSink, run: OverrideRun): void {
  const ov = overrideOf(lib, 'approved_adjustment')
  const list = station.facts?.approvedAdjustments ?? []
  if (!ov || !list.length) return
  for (const adj of list) {
    let done = false
    if (adj.rule !== undefined && typeof adj.score === 'number') {
      const item = items.find(i => i.rule === adj.rule)
      if (!item) { skip(run, ov.id, `审批调整指向的规则 ${adj.rule} 不存在`); done = true }
      else {
        const before = item.score.value
        item.score.value = adj.score
        delete item.score.missing
        item.assessed = true
        touch(lib, sink, item, [ov.id], { value: adj.score, rule: `审批调整：${adj.note}，得分 ${before ?? '无'} 改为 ${adj.score}`, inputs: [{ name: '审批调整', value: adj.score }] })
        const t = sink.get(item.score.trace)
        if (t) delete t.missing
        apply(run, ov.id, `${item.item}：${adj.note}，得分改为 ${adj.score}`, [{ name: '审批说明', value: adj.note }])
        done = true
      }
    }
    if (typeof adj.grade === 'string') {
      run.approvedGrade = adj.grade
      apply(run, ov.id, `审批调整评级为「${adj.grade}」：${adj.note}`)
      done = true
    }
    if (!done) skip(run, ov.id, `审批调整「${adj.note}」缺少 (rule 与 score) 或 grade，无法执行`)
  }
}

