// B3: scoring all 17 rules for a station; target resolution.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { resolveRuleParams, stationTargets, tierValue } from '../../engine/src/targets.ts'
import { scoreStation } from '../../engine/src/aggregate.ts'
import { approx, gz, items, makeSink, monthDays, station, sz } from './score-helpers.mjs'

const days = () => monthDays(31, () => ({ pushed_delivery_orders: 300, delivery_reason_cancel_orders: 0 }))
const run = (over = {}, lib = gz) => { const sink = makeSink(); const s = scoreStation(lib, station('s', { days: days(), ...over }), sink); return { s, by: items(s), sink } }
const rule = id => gz.scoringRules.find(r => r.id === id)

describe('engine · target resolution', () => {
  test('constant targets are grouped by 新老城: the station group picks the set', () => {
    assert.equal(tierValue(gz, station('a', { group: { 新老城: '老城' } }), 'schedule_capacity_rate', 100).value, 1.05)
    assert.equal(tierValue(gz, station('a', { group: { 新老城: '新城' } }), 'schedule_capacity_rate', 100).value, 1.1)
    assert.equal(tierValue(gz, station('a'), 'delivery_on_time_rate', 80).value, 0.94, 'ungrouped targets apply to everyone')
  })

  test('a group-specific target beats an ungrouped one for the same tier', () => {
    const lib = structuredClone(gz)
    lib.targets.push({ id: 'x', metric: 'delivery_on_time_rate', tier: 80, valueKind: 'constant', value: 0.95, group: { 站点难度: 'A' } })
    assert.equal(tierValue(lib, station('a', { group: { 站点难度: 'A' } }), 'delivery_on_time_rate', 80).value, 0.95)
    assert.equal(tierValue(lib, station('a', { group: { 站点难度: 'B' } }), 'delivery_on_time_rate', 80).value, 0.94)
    assert.equal(stationTargets(lib, station('a'), 'delivery_on_time_rate').filter(t => t.tier === 80).length, 1)
  })

  test('constant anchors bind to targets by tier; issued params come from the station', () => {
    const cap = resolveRuleParams(gz, station('a', { group: { 新老城: '新城' } }), rule('score_schedule_capacity_rate'))
    assert.deepEqual(cap.params, { a: 0.95, b: 1.05, c: 1.1 })
    assert.deepEqual(cap.lacking, [])
    const dur = resolveRuleParams(gz, station('a'), rule('score_delivery_duration_2_1km'))
    assert.deepEqual(dur.params, { X: 20 })
    assert.equal(dur.sources.X, 'issued')
  })

  test("params['*'] applies to every rule; a rule's own params win", () => {
    const st = station('a', { params: { '*': { X: 10, A: 0.5 }, score_a_rider_efficiency: { X: 99 } } })
    assert.equal(resolveRuleParams(gz, st, rule('score_delivery_duration_2_1km')).params.X, 10)
    assert.equal(resolveRuleParams(gz, st, rule('score_a_rider_efficiency')).params.X, 99)
    assert.equal(resolveRuleParams(gz, st, rule('score_a_rider_order_share')).params.A, 0.5)
  })

  test('unresolvable params are lacking: no issued value, or a station without the group', () => {
    const noGroup = station('a', { group: { 新老城: undefined } })
    delete noGroup.group.新老城
    assert.deepEqual(resolveRuleParams(gz, noGroup, rule('score_schedule_capacity_rate')).lacking, ['a', 'b', 'c'])
    assert.deepEqual(resolveRuleParams(gz, station('a', { params: {} }), rule('score_delivery_duration_2_1km')).lacking, ['X'])
  })
})

describe('engine · scoring rules', () => {
  test('all 17 rules produce an item, in library order, with trace ids', () => {
    const { s, sink } = run()
    assert.equal(s.items.length, 17)
    assert.deepEqual(s.items.map(i => i.rule), gz.scoringRules.map(r => r.id))
    for (const i of s.items) assert.ok(sink.get(i.score.trace), i.rule)
    assert.equal(s.items[0].score.trace, 's/score/score_delivery_duration_2_1km')
  })

  test('weight items: the 9 weight rules and their library weights', () => {
    const { by } = run()
    const w = Object.values(by).filter(i => i.category === 'weight')
    assert.equal(w.length, 9)
    assert.equal(w.reduce((sum, i) => sum + i.weight, 0), 100)
    assert.ok(w.every(i => i.effectiveWeight === i.weight && i.assessed))
  })

  test('piecewise items (duration, on-time, severe, capacity, attendance, efficiency, main effort, fake click)', () => {
    const { by } = run({ measures: { pushed_delivery_orders: 10000, late_delivery_orders: 600, severe_late_8_30_orders: 125, duration_2_1km_minutes: 21, fake_click_delivered_orders: 18, main_effort_complaint_tickets: 15 } })
    assert.ok(approx(by.score_delivery_on_time_rate.score.value, 80))
    assert.ok(approx(by.score_severe_timeout_rate.score.value, 64.70588235294117))
    assert.ok(approx(by.score_delivery_duration_2_1km.score.value, 80))
    assert.ok(approx(by.score_fake_click_delivered_rate.score.value, 90))
    assert.ok(approx(by.score_main_effort_complaint_rate.score.value, 40))
    assert.equal(by.score_main_effort_complaint_rate.weight, 20)
  })

  test('capacity and attendance use the 新老城 targets', () => {
    const m = { effective_scheduled_riders: 103, normal_attendance_riders: 92 }
    const old = run({ measures: m }).by
    const fresh = run({ measures: m, group: { 新老城: '新城' } }).by
    assert.ok(approx(old.score_schedule_capacity_rate.score.value, 80 + 20 * 0.03 / 0.05), '1.03 between 老城 1.0 (80) and 1.05 (100)')
    assert.ok(approx(fresh.score_schedule_capacity_rate.score.value, 80 * (1.03 - 0.95) / 0.10), '1.03 between 新城 0.95 (0) and 1.05 (80)')
    assert.ok(approx(old.score_schedule_attendance_rate.score.value, 80 * (0.92 - 0.9) / 0.03), '0.92 between 老城 0.90 (0) and 0.93 (80)')
    assert.ok(approx(fresh.score_schedule_attendance_rate.score.value, 100 + 20 * (0.92 - 0.90) / 0.03), '0.92 between 新城 0.90 (100) and 0.93 (120)')
  })

  test('A-rider share is capped at 100 (decision a-rider-share-scoring)', () => {
    assert.equal(run({ measures: { a_rider_completed_orders: 9000 } }).by.score_a_rider_order_share.score.value, 100)
    assert.ok(approx(run({ measures: { a_rider_completed_orders: 2000 } }).by.score_a_rider_order_share.score.value, 50))
  })

  test('adjust items: range_to_adjust, per-event, daily breach', () => {
    const d = monthDays(31, i => ({ pushed_delivery_orders: 1000, delivery_reason_cancel_orders: i < 3 ? 2 : 1 }))
    const { by } = run({ days: d, measures: { duration_all_minutes: 25, behavior_complaint_orders: 3, invalid_salary_closes: 4 } })
    assert.ok(approx(by.score_delivery_duration_all.score.value, 5))
    assert.ok(approx(by.score_behavior_complaint_rate.score.value, -3.75))
    assert.equal(by.score_invalid_salary_close.score.value, -4)
    assert.equal(by.score_delivery_reason_cancel_rate.score.value, -6, '3 days at 0.2% > 0.1%; 28 days at 0.1% are not a breach (decision cancel-threshold)')
  })

  test('cancel rule needs daily data: without days it is missing-measure', () => {
    const sink = makeSink()
    const s = scoreStation(gz, station('nd'), sink)
    assert.equal(items(s).score_delivery_reason_cancel_rate.score.missing.kind, 'missing-measure')
    assert.equal(s.total.value, null)
  })

  test('ground promotion only for pilot stations; road areas under 10 recruits do not count (decision ground-promotion-gate)', () => {
    assert.equal(run().by.score_ground_promotion.assessed, false)
    assert.equal(run().by.score_ground_promotion.score.missing.kind, 'not-assessed')
    const roadAreas = [{ recruits: 12, orders: 90 }, { recruits: 9, orders: 900 }]
    const { by } = run({ facts: { groundPromotion: true, roadAreas } })
    assert.ok(approx(by.score_ground_promotion.score.value, 0.3))
    const whole = run({ facts: { groundPromotion: true }, measures: { new_customer_orders: 60, road_area_recruits: 10 } }).by
    assert.ok(approx(whole.score_ground_promotion.score.value, 0.2))
    const few = run({ facts: { groundPromotion: true }, measures: { new_customer_orders: 600, road_area_recruits: 3 } }).by
    assert.equal(few.score_ground_promotion.score.value, 0)
  })

  test('grade items: brush 50..100 is one step, 100+ is to the worst; value is negative steps', () => {
    assert.equal(run().by.score_brush_orders.score.value, 0)
    const one = run({ measures: { brush_orders: 60 } })
    assert.equal(one.by.score_brush_orders.score.value, -1)
    assert.equal(one.s.gradeSteps, -1)
    assert.deepEqual(one.s.gradeAdjust, [{ rule: 'score_brush_orders', steps: 1 }])
    const worst = run({ measures: { brush_orders: 120, fake_supplement_orders: 120 } })
    assert.equal(worst.by.score_brush_orders.score.value, -3)
    assert.equal(worst.s.gradeSteps, -4)
    assert.deepEqual(worst.s.gradeAdjust.map(g => g.steps), ['to_worst', 1])
  })

  test('missing params give missing-param on that item only', () => {
    const { by, s } = run({ params: { score_delivery_duration_all: { X: 25 } } })
    assert.equal(by.score_delivery_duration_2_1km.score.missing.kind, 'missing-param')
    assert.match(by.score_delivery_duration_2_1km.score.missing.detail, /X/)
    assert.ok(by.score_delivery_on_time_rate.score.value !== null)
    assert.equal(s.total.value, null)
    assert.equal(s.total.missing.kind, 'missing-param')
  })

  test('a station without 新老城 cannot resolve capacity targets', () => {
    const st = station('g'); delete st.group.新老城; st.days = days()
    const s = scoreStation(gz, st, makeSink())
    assert.equal(items(s).score_schedule_capacity_rate.score.missing.kind, 'missing-param')
    assert.match(items(s).score_schedule_capacity_rate.score.missing.detail, /分组/)
  })

  test('a missing measure gives a null score with missing-measure and a null total', () => {
    const { by, s } = run({ measures: { late_delivery_orders: null } })
    assert.equal(by.score_delivery_on_time_rate.score.value, null)
    assert.equal(by.score_delivery_on_time_rate.score.missing.kind, 'missing-measure')
    assert.equal(by.score_delivery_on_time_rate.metric.missing.kind, 'missing-measure')
    assert.equal(s.total.value, null)
    assert.equal(s.weighted.value, null)
    assert.match(s.total.missing.detail, /配送准时率/)
  })

  test('scores are never NaN or Infinity', () => {
    const { s } = run({ measures: { pushed_delivery_orders: 0, completed_delivery_orders: 0, travel_distance: 0, helmet_sampled_riders: 0 } })
    for (const i of s.items) assert.ok(i.score.value === null || Number.isFinite(i.score.value), i.rule)
  })

  // Every sub-item between target and threshold: neither challenge value nor deduction.
  const NEUTRAL = { red_light_passes: 22, signalized_intersection_passes: 100, wrong_way_distance: 440, travel_distance: 10000, speeding_intersection_passes: 44, intersection_passes: 1000, helmet_qualified_riders: 80, helmet_sampled_riders: 100 }
  const safety = (over, previous) => run({ measures: { ...NEUTRAL, ...over }, ...(previous ? { previous } : {}) }).by.score_safety.score.value
  const prevOf = over => ({ measures: { ...NEUTRAL, ...over } })

  test('safety (rule_table): challenge value, threshold, no previous month (decisions safety-stacking, improvement-sign)', () => {
    assert.equal(safety({}), 0, 'all between target and threshold')
    assert.equal(safety({ red_light_passes: 15 }), 1.25, 'challenge value')
    // interpretation improvement-no-history: no last month cannot be judged, unless the station is new or in its first month
    assert.equal(safety({ red_light_passes: 35 }), null, 'over the threshold, no last month: missing data')
    assert.equal(run({ measures: { ...NEUTRAL, red_light_passes: 35 }, facts: { firstMonth: true } }).by.score_safety.score.value, 0, 'first month: no deduction')
    assert.equal(safety({ red_light_passes: 15, wrong_way_distance: 300, speeding_intersection_passes: 30, helmet_qualified_riders: 95 }), 5, 'four sub-items reach the +5 limit')
    const worst = { red_light_passes: 35, wrong_way_distance: 600, speeding_intersection_passes: 80, helmet_qualified_riders: 50 }
    assert.equal(safety(worst, prevOf(worst)), -5, 'four sub-items over the threshold, no improvement')
  })

  test('safety: improvement of 10% earns +1.25, 5% only avoids the deduction, getting worse does not help', () => {
    // red light 0.35 is over the threshold 0.29
    assert.equal(safety({ red_light_passes: 35 }, prevOf({ red_light_passes: 40 })), 1.25, '-12.5%: a drop of at least 10%')
    assert.equal(safety({ red_light_passes: 35 }, prevOf({ red_light_passes: 37 })), 0, '-5.4%: at least 5%, no deduction')
    assert.equal(safety({ red_light_passes: 35 }, prevOf({ red_light_passes: 36 })), -1.25, '-2.8%: under 5%')
    assert.equal(safety({ red_light_passes: 35 }, prevOf({ red_light_passes: 30 })), -1.25, 'getting worse')
  })

  test('safety: helmet improvement is a rise (decision improvement-sign)', () => {
    // helmet 0.70 is under the threshold 0.75
    assert.equal(safety({ helmet_qualified_riders: 70 }, prevOf({ helmet_qualified_riders: 62 })), 1.25, '+12.9%: a rise of at least 10%')
    assert.equal(safety({ helmet_qualified_riders: 70 }, prevOf({ helmet_qualified_riders: 70 })), -1.25)
    assert.equal(safety({ helmet_qualified_riders: 70 }, prevOf({ helmet_qualified_riders: 80 })), -1.25, 'a drop is not an improvement')
  })

  test('safety: two consecutive months of improvement waive the deduction', () => {
    const previous = prevOf({ red_light_passes: 36 })
    assert.equal(safety({ red_light_passes: 35 }, previous), -1.25, '-2.8%, last month unknown')
    const waived = run({ measures: { ...NEUTRAL, red_light_passes: 35 }, previous: { ...previous, improvement: { red_light_improvement: -0.03 } } })
    assert.equal(waived.by.score_safety.score.value, 0)
    assert.match(waived.sink.get(waived.by.score_safety.score.trace).rule, /连续两个月/)
    const worse = run({ measures: { ...NEUTRAL, red_light_passes: 35 }, previous: { ...previous, improvement: { red_light_improvement: 0.03 } } })
    assert.equal(worse.by.score_safety.score.value, -1.25, 'last month got worse: no waiver')
  })

  test('safety: last month\'s improvement is computed from the month before when not given', () => {
    // last month 36 vs the month before 38: -5.3%, improving; this month 35 vs 36: -2.8%, improving but under 5%
    const chained = { ...prevOf({ red_light_passes: 36 }), previous: { measures: { ...NEUTRAL, red_light_passes: 38 } } }
    const waived = run({ measures: { ...NEUTRAL, red_light_passes: 35 }, previous: chained })
    assert.equal(waived.by.score_safety.score.value, 0)
    assert.ok(waived.sink.get(waived.by.score_safety.score.trace).inputs.some(i => /上月改善值/.test(i.name) && i.value < 0))
    // last month 36 vs 34: +5.9%, got worse, so no waiver
    const worse = { ...prevOf({ red_light_passes: 36 }), previous: { measures: { ...NEUTRAL, red_light_passes: 34 } } }
    assert.equal(run({ measures: { ...NEUTRAL, red_light_passes: 35 }, previous: worse }).by.score_safety.score.value, -1.25)
    // a given improvement wins over the computed one
    const given = { ...worse, improvement: { red_light_improvement: -0.03 } }
    assert.equal(run({ measures: { ...NEUTRAL, red_light_passes: 35 }, previous: given }).by.score_safety.score.value, 0)
  })

  test('score traces: inputs, rule text, decision keys of the rule, its metric and its targets', () => {
    const { by, sink } = run()
    const t = sink.get(by.score_delivery_duration_2_1km.score.trace)
    assert.equal(t.kind, 'score')
    assert.equal(t.object, 'score_delivery_duration_2_1km')
    assert.ok(t.decisionKeys.includes('duration-2.1km-direction'))
    assert.ok(t.inputs.some(i => i.name === 'delivery_duration_2_1km' && i.from === 's/metric/delivery_duration_2_1km'))
    assert.ok(t.inputs.some(i => i.name === '参数 X' && i.value === 20))
    assert.match(t.rule, /分段线性/)
    const safety = sink.get(by.score_safety.score.trace)
    assert.ok(safety.decisionKeys.includes('improvement-sign'), 'through the improvement targets')
    assert.ok(safety.decisionKeys.includes('safety-stacking'))
    assert.ok(sink.get(by.score_delivery_on_time_rate.score.trace).decisionKeys.includes('ontime-fake-orders'), 'through its metric')
    assert.ok(sink.get(by.score_delivery_on_time_rate.score.trace).decisionKeys.includes('denominator-exclusions'))
    assert.ok(sink.get(by.score_main_effort_complaint_rate.score.trace).decisionKeys.includes('main-effort-target-tier'))
  })

  test('Shenzhen library scores the same station the same way', () => {
    const a = run().s.total.value
    const b = run({}, sz).s.total.value
    assert.equal(a, b)
  })
})
