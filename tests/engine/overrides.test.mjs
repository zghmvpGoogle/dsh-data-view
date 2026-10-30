// B4: override executors (scoring level). Each one applied and not applied; skipped list; traces.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { scoreStation } from '../../engine/src/aggregate.ts'
import { OVERRIDE_OWNER, skippedOverrides, specialDayScore } from '../../engine/src/overrides.ts'
import { approx, gz, items, makeSink, monthDays, station } from './score-helpers.mjs'

/** Plain days: 300 orders, no cancels; `over` replaces day i (0-based) measures, `extra` merges fields into the day. */
function days(over = {}, extra = {}) {
  return monthDays(31, i => ({ pushed_delivery_orders: 300, delivery_reason_cancel_orders: 0, ...(over[i] ?? {}) })).map((d, i) => ({ ...d, ...(extra[i] ?? {}) }))
}
const run = (over = {}, lib = gz) => { const sink = makeSink(); const s = scoreStation(lib, station('s', { days: days(), ...over }), sink); return { s, by: items(s), sink } }
const wsum = s => s.items.filter(i => i.category === 'weight').reduce((sum, i) => sum + i.effectiveWeight, 0)

describe('engine · override status', () => {
  test('every library override has an owner layer', () => {
    assert.deepEqual(gz.overrides.filter(o => !OVERRIDE_OWNER[o.kind]).map(o => o.id), [])
  })

  test('overrides not applicable this month are in the skipped list with reason', () => {
    const skipped = skippedOverrides(gz)
    assert.deepEqual(skipped.map(s => s.object).sort(), ['override_must_day', 'override_new_city_effective_capacity'])
    assert.match(skipped.find(s => s.object === 'override_must_day').reason, /必达日/)
    assert.match(skipped.find(s => s.object === 'override_new_city_effective_capacity').reason, /不在新城名单/)
    const s = run().s
    // the sample has no daily forecast, so the low-achievement days cannot be judged: skipped, not silently not met
    assert.deepEqual(s.skipped.map(x => x.object).sort(), ['override_low_achievement_as_met', 'override_must_day', 'override_new_city_effective_capacity'], 'each station result explains itself')
    assert.match(s.skipped.find(x => x.object === 'override_low_achievement_as_met').reason, /逐日数据算不出 order_achievement_rate/)
  })
})

describe('engine · weight migration and new-station exemption', () => {
  test('migration not applied for an ordinary A-class station', () => {
    const { s, by } = run()
    assert.deepEqual(s.appliedOverrides, [])
    assert.equal(by.score_a_rider_order_share.assessed, true)
    assert.equal(wsum(s), 100)
  })

  test('non-A station: A-rider weights (10+10) move to capacity and attendance (5+5 each) and the items are not scored', () => {
    const { s, by, sink } = run({ group: { 站点类型: '非A类项目覆盖站点' } })
    assert.deepEqual(s.appliedOverrides, ['override_weight_migration'])
    assert.equal(by.score_a_rider_order_share.assessed, false)
    assert.equal(by.score_a_rider_order_share.score.missing.kind, 'not-assessed')
    assert.equal(by.score_a_rider_efficiency.effectiveWeight, 0)
    assert.equal(by.score_schedule_capacity_rate.weight, 10, 'library weight stays')
    assert.equal(by.score_schedule_capacity_rate.effectiveWeight, 20)
    assert.equal(by.score_schedule_attendance_rate.effectiveWeight, 20)
    assert.equal(wsum(s), 100)
    assert.ok(sink.get(by.score_schedule_capacity_rate.score.trace).overrides.includes('override_weight_migration'))
    assert.ok(sink.get(by.score_a_rider_order_share.score.trace).overrides.includes('override_weight_migration'))
    assert.ok(sink.get('s/override/override_weight_migration').rule.includes('权重迁移'))
    assert.ok(s.total.value !== null)
  })

  test('migration total: the moved weight scores with capacity and attendance', () => {
    const m = { effective_scheduled_riders: 100 }
    const base = run({ measures: m }).s
    const moved = run({ measures: m, group: { 站点类型: '非A类项目覆盖站点' } }).s
    const want = moved.items.filter(i => i.category === 'weight' && i.assessed).reduce((sum, i) => sum + i.score.value * i.effectiveWeight / 100, 0)
    assert.ok(approx(moved.weighted.value, want))
    assert.ok(moved.weighted.value < base.weighted.value, 'capacity scores 80, so more weight on it lowers the total')
  })

  test('new station under 60 days migrates; 60 does not; facts.weightMigration forces it', () => {
    assert.deepEqual(run({ facts: { newStationDays: 59 } }).s.appliedOverrides.includes('override_weight_migration'), true)
    assert.deepEqual(run({ facts: { newStationDays: 60 } }).s.appliedOverrides, [])
    assert.deepEqual(run({ facts: { newStationDays: null } }).s.appliedOverrides, [])
    assert.deepEqual(run({ facts: { weightMigration: true } }).s.appliedOverrides, ['override_weight_migration'])
  })

  test('exemption within 14 days: capacity and attendance not scored, other weights scaled to 100 (decision new-station-reweight)', () => {
    const { s, by, sink } = run({ facts: { newStationDays: 14 } })
    assert.deepEqual(s.appliedOverrides.slice(0, 2), ['override_weight_migration', 'override_new_station_exam_exemption'], 'migration runs first')
    for (const id of ['score_schedule_capacity_rate', 'score_schedule_attendance_rate', 'score_a_rider_order_share', 'score_a_rider_efficiency']) {
      assert.equal(by[id].assessed, false, id)
      assert.equal(by[id].effectiveWeight, 0)
    }
    assert.ok(approx(by.score_delivery_duration_2_1km.effectiveWeight, 100 / 6), 'participating 60 -> x100/60')
    assert.ok(approx(by.score_main_effort_complaint_rate.effectiveWeight, 100 / 3))
    assert.ok(approx(wsum(s), 100))
    const want = s.items.filter(i => i.category === 'weight' && i.assessed).reduce((sum, i) => sum + i.score.value * i.weight, 0) / 60
    assert.ok(approx(s.weighted.value, want), 'Σ score × weight ÷ participating weight')
    assert.ok(sink.get(by.score_delivery_duration_2_1km.score.trace).overrides.includes('override_new_station_exam_exemption'))
    assert.match(sink.get(by.score_schedule_capacity_rate.score.trace).rule, /不计分/)
  })

  test('exemption day 15 is over: not applied', () => {
    const s = run({ facts: { newStationDays: 15 } }).s
    assert.ok(!s.appliedOverrides.includes('override_new_station_exam_exemption'))
    assert.equal(wsum(s), 100)
  })

  test('exempt station with a missing capacity measure still gets a total (exempt items are not read)', () => {
    const s = run({ facts: { newStationDays: 10 }, measures: { effective_scheduled_riders: null, normal_attendance_riders: null } }).s
    assert.ok(s.total.value !== null)
  })
})

describe('engine · low achievement as met', () => {
  const lowDay = { pushed_delivery_orders: 240, estimated_orders: 320, effective_scheduled_riders: 2, station_safety_efficiency: 100 }

  test('a day with order achievement <= 80% counts as the 80 tier for capacity (decision low-achievement-as-met)', () => {
    // month riders 110, efficiency 100, estimate 10000 -> capacity 1.1. Day: demand 240, needs 2.4 riders, has 2 -> becomes 2.4 (+0.4).
    const without = run({ measures: { effective_scheduled_riders: 100 } })
    const withLow = run({ measures: { effective_scheduled_riders: 100 }, days: days({ 4: lowDay }) })
    assert.ok(approx(without.by.score_schedule_capacity_rate.metric.value, 1.0))
    assert.ok(approx(withLow.by.score_schedule_capacity_rate.metric.value, 1.004), '(100 - 2 + 1.0*240/100) / 100')
    assert.ok(withLow.s.appliedOverrides.includes('override_low_achievement_as_met'))
    const t = withLow.sink.get(withLow.by.score_schedule_capacity_rate.metric.trace)
    assert.deepEqual(t.overrides, ['override_low_achievement_as_met'])
    assert.ok(t.decisionKeys.includes('low-achievement-as-met'))
    assert.ok(approx(withLow.by.score_schedule_capacity_rate.score.value, 80 + 20 * 0.004 / 0.05))
  })

  test('new city uses its own 80 tier (1.05)', () => {
    const r = run({ group: { 新老城: '新城' }, measures: { effective_scheduled_riders: 100 }, days: days({ 4: lowDay }) })
    assert.ok(approx(r.by.score_schedule_capacity_rate.metric.value, (100 - 2 + 1.05 * 240 / 100) / 100))
  })

  test('not applied when no day reaches the threshold (85% achievement), or without day data', () => {
    const near = run({ days: days({ 4: { ...lowDay, pushed_delivery_orders: 272 } }) })
    assert.ok(!near.s.appliedOverrides.includes('override_low_achievement_as_met'))
    assert.ok(!run({ days: days() }).s.appliedOverrides.includes('override_low_achievement_as_met'))
  })

  test('a flagged day with no rider data is left alone and recorded', () => {
    const { s } = run({ days: days({ 4: { pushed_delivery_orders: 240, estimated_orders: 320 } }) })
    assert.ok(!s.appliedOverrides.includes('override_low_achievement_as_met'))
    assert.ok(s.skipped.some(x => x.object === 'override_low_achievement_as_met' && /2026-10-05/.test(x.reason)))
  })
})

describe('engine · must-day factor', () => {
  const lib = structuredClone(gz)
  const must = lib.overrides.find(o => o.id === 'override_must_day')
  must.change.applicable = true
  must.change.dates = ['2026-10-05']
  const mustDay = { pushed_delivery_orders: 400, late_delivery_orders: 80, fake_orders_not_late: 0, severe_late_8_30_orders: 0, severe_late_30_60_orders: 0, severe_late_60_orders: 0 }

  test('this month there is no must-day: skipped with reason, nothing changes', () => {
    const r = run({ facts: { mustDayFactor: 3 }, days: days({ 4: mustDay }, { 4: { flags: { mustDay: true } } }) })
    assert.ok(!r.s.appliedOverrides.includes('override_must_day'))
    assert.ok(r.s.skipped.some(x => x.object === 'override_must_day'))
  })

  test('when applicable, numerator and denominator of the day are multiplied by n for the listed metrics only', () => {
    const r = run({ measures: { pushed_delivery_orders: 10000, late_delivery_orders: 400 }, facts: { mustDayFactor: 3 }, days: days({ 4: mustDay }, { 4: { flags: { mustDay: true } } }) }, lib)
    assert.deepEqual(r.s.appliedOverrides, ['override_must_day'])
    // pushed 10000 + 2*400, late 400 + 2*80
    assert.ok(approx(r.by.score_delivery_on_time_rate.metric.value, 1 - 560 / 10800))
    assert.ok(approx(r.by.score_main_effort_complaint_rate.metric.value, 0.001), 'main-effort complaint rate is not a must-day metric')
    assert.deepEqual(r.sink.get('s/metric/delivery_on_time_rate').overrides, ['override_must_day'])
    assert.deepEqual(r.sink.get('s/metric/main_effort_complaint_rate').overrides, [])
    assert.ok(r.sink.get(r.by.score_delivery_on_time_rate.metric.trace).decisionKeys.length > 0)
  })

  test('a missing or out-of-range factor is skipped, not guessed', () => {
    const r = run({ days: days({ 4: mustDay }, { 4: { flags: { mustDay: true } } }) }, lib)
    assert.ok(!r.s.appliedOverrides.includes('override_must_day'))
    assert.ok(r.s.skipped.some(x => x.object === 'override_must_day' && /系数/.test(x.reason)))
    const big = run({ facts: { mustDayFactor: 9 }, days: days({ 4: mustDay }, { 4: { flags: { mustDay: true } } }) }, lib)
    assert.ok(big.s.skipped.some(x => /系数/.test(x.reason)))
  })
})

describe('engine · new-station 7-day independence', () => {
  // 10 days, 22..31 October; day i<7 is the independent window.
  const newDays = monthDays(31, i => ({ pushed_delivery_orders: 300, late_delivery_orders: i >= 21 && i < 28 ? 60 : 10, fake_orders_not_late: 0, delivery_reason_cancel_orders: 0 })).filter((_, i) => i >= 21)

  test('the first 7 days leave the monthly cumulative of the on-time rate (decision new-station-7day)', () => {
    const r = run({ facts: { newStationDays: 10 }, measures: { pushed_delivery_orders: 3000, late_delivery_orders: 7 * 60 + 3 * 10 }, days: newDays })
    assert.ok(r.s.appliedOverrides.includes('override_new_station_7day_independent'))
    assert.ok(approx(r.by.score_delivery_on_time_rate.metric.value, 1 - 30 / 900), 'days 8..10 only')
    assert.deepEqual(r.sink.get('s/metric/delivery_on_time_rate').overrides, ['override_new_station_7day_independent'])
    assert.deepEqual(r.sink.get('s/metric/severe_timeout_rate').overrides, [], 'only on-time (and effective capacity) are independent')
    assert.ok(r.sink.get('s/metric/delivery_on_time_rate').decisionKeys.includes('new-station-7day'))
  })

  test('explicit first date wins over the derived one', () => {
    const r = run({ facts: { newStationDays: 10, newStationFirstDate: '2026-10-25' }, measures: { pushed_delivery_orders: 3000, late_delivery_orders: 450 }, days: newDays })
    // window is 25..31: late days 25..28 (4 x 60) and 29..31 (3 x 10) leave the cumulative
    assert.ok(approx(r.by.score_delivery_on_time_rate.metric.value, 1 - (450 - 270) / (3000 - 2100)))
  })

  test('without day data it is skipped with reason; for a station past the window it does not apply', () => {
    const noDays = run({ facts: { newStationDays: 10 }, days: [] })
    assert.ok(noDays.s.skipped.some(x => x.object === 'override_new_station_7day_independent'))
    const old = run({ facts: { newStationDays: 90 } })
    assert.ok(!old.s.appliedOverrides.includes('override_new_station_7day_independent'))
    assert.ok(!old.s.skipped.some(x => x.object === 'override_new_station_7day_independent'))
    assert.ok(!run().s.appliedOverrides.includes('override_new_station_7day_independent'))
  })
})

describe('engine · bad weather: target adjustment and score blend', () => {
  const badDay = { pushed_delivery_orders: 400, late_delivery_orders: 40, fake_orders_not_late: 0, severe_late_8_30_orders: 4, severe_late_30_60_orders: 0, severe_late_60_orders: 0 }
  const meas = { pushed_delivery_orders: 10000, late_delivery_orders: 400, severe_late_8_30_orders: 100 }
  const withDay = (d, extra) => run({ measures: meas, days: days({ 9: d }, { 9: extra }) })

  test('no bad-weather days: the monthly score stands and nothing is applied', () => {
    const r = run({ measures: meas })
    assert.ok(!r.s.appliedOverrides.includes('override_bad_weather_blend'))
    assert.ok(approx(r.by.score_delivery_on_time_rate.score.value, 99.60784313725489))
  })

  test('adjusted day: capacity ok and share in a band -> targets move (-0.005 on-time, +0.0025 severe), then blend by order weights', () => {
    const r = withDay(badDay, { flags: { badWeather: 'bad' }, peakBadOrderShare: 0.15, capacityRate: 1.1 })
    const monthly = 80 + 20 * 0.02 / 0.0204
    const day = 80 * (0.90 - 0.875) / 0.06
    const want = monthly * 10000 / 10400 + day * 400 / 10400
    assert.ok(approx(r.by.score_delivery_on_time_rate.score.value, want), `${r.by.score_delivery_on_time_rate.score.value} vs ${want}`)
    const sev = (100 * (0.018 - 0.01) / 0.0085) * 10000 / 10400 + 100 * 400 / 10400
    assert.ok(approx(r.by.score_severe_timeout_rate.score.value, sev))
    assert.deepEqual(r.s.appliedOverrides.filter(x => x.startsWith('override_bad')), ['override_bad_weather_blend', 'override_bad_weather_target'])
    const t = r.sink.get(r.by.score_delivery_on_time_rate.score.trace)
    assert.deepEqual(t.overrides, ['override_bad_weather_blend', 'override_bad_weather_target'])
    assert.ok(t.decisionKeys.includes('bad-weather-blend') && t.decisionKeys.includes('bad-weather-terms'))
    assert.equal(t.value, r.by.score_delivery_on_time_rate.score.value)
    assert.ok(r.sink.get('s/override/override_bad_weather_blend'))
  })

  test('capacity below the 80 tier: the day is still scored but the target is not adjusted (decision bad-weather-terms)', () => {
    const r = withDay(badDay, { flags: { badWeather: 'bad' }, peakBadOrderShare: 0.15, capacityRate: 0.99 })
    const monthly = 80 + 20 * 0.02 / 0.0204
    const day = 80 * (0.90 - 0.88) / 0.06
    assert.ok(approx(r.by.score_delivery_on_time_rate.score.value, monthly * 10000 / 10400 + day * 400 / 10400))
    assert.ok(!r.s.appliedOverrides.includes('override_bad_weather_target'))
  })

  test('peak share up to 10% on a 比较恶劣 day: no band, target not adjusted', () => {
    const r = withDay(badDay, { flags: { badWeather: 'bad' }, peakBadOrderShare: 0.1, capacityRate: 1.1 })
    const day = 80 * (0.90 - 0.88) / 0.06
    assert.ok(approx(r.by.score_delivery_on_time_rate.score.value, (80 + 20 * 0.02 / 0.0204) * 10000 / 10400 + day * 400 / 10400))
    assert.ok(!r.s.appliedOverrides.includes('override_bad_weather_target'))
  })

  test('新城 needs 1.05 capacity, 老城 1.0', () => {
    const f = { flags: { badWeather: 'bad' }, peakBadOrderShare: 0.15, capacityRate: 1.02 }
    assert.ok(withDay(badDay, f).s.appliedOverrides.includes('override_bad_weather_target'))
    const fresh = run({ group: { 新老城: '新城' }, measures: meas, days: days({ 9: badDay }, { 9: f }) })
    assert.ok(!fresh.s.appliedOverrides.includes('override_bad_weather_target'))
  })

  test('day capacity is derived from the day measures when capacityRate is absent', () => {
    const d = { ...badDay, estimated_orders: 400, effective_scheduled_riders: 4.4, station_safety_efficiency: 100 }
    const r = withDay(d, { flags: { badWeather: 'bad' }, peakBadOrderShare: 0.15 })
    assert.ok(r.s.appliedOverrides.includes('override_bad_weather_target'), '4.4 / (400 / 100) = 1.1')
  })

  test('missing share or capacity: target not adjusted and recorded', () => {
    const r = withDay(badDay, { flags: { badWeather: 'bad' } })
    assert.ok(r.s.skipped.some(x => x.object === 'override_bad_weather_target' && /占比/.test(x.reason)))
    assert.ok(r.s.appliedOverrides.includes('override_bad_weather_blend'))
  })

  test('missing day data for a bad-weather day: blend skipped with reason, monthly score kept', () => {
    const r = withDay({ pushed_delivery_orders: 400 }, { flags: { badWeather: 'bad' }, peakBadOrderShare: 0.15, capacityRate: 1.1 })
    assert.ok(!r.s.appliedOverrides.includes('override_bad_weather_blend'))
    assert.ok(r.s.skipped.some(x => x.object === 'override_bad_weather_blend' && /缺少/.test(x.reason)))
    assert.ok(approx(r.by.score_delivery_on_time_rate.score.value, 99.60784313725489))
  })

  test('scheme bands that invert the anchors (非常恶劣 severe-timeout, 20-30%) are not applied and recorded', () => {
    const r = withDay({ ...badDay, severe_late_8_30_orders: 8 }, { flags: { badWeather: 'severe' }, peakBadOrderShare: 0.25, capacityRate: 1.2 })
    assert.ok(r.s.skipped.some(x => x.object === 'override_bad_weather_target' && /颠倒/.test(x.reason)))
    // on-time band is fine, so the target override still applied for that rule
    assert.ok(r.s.appliedOverrides.includes('override_bad_weather_target'))
    const sev = r.by.score_severe_timeout_rate.score.value
    assert.ok(Number.isFinite(sev) && sev >= 0 && sev <= 100)
    // unadjusted target: the day's 0.02 is over 0.018, so it scores 0
    assert.ok(approx(sev, (100 * (0.018 - 0.01) / 0.0085) * 10000 / 10400))
  })
})

describe('engine · special day', () => {
  test('formula (decision special-day-negative-formula): positive Y/X*100 capped at 120', () => {
    assert.equal(specialDayScore('higher', 0.9604, 0.9604, 120).value, 100)
    assert.ok(approx(specialDayScore('higher', 0.95, 0.9604, 120).value, 98.91711786755519))
    assert.equal(specialDayScore('higher', 2, 0.9604, 120).value, 120)
  })

  test('formula: negative Y<=X is 100+(1-Y/X)*100 capped at 120; Y>X floors at 0', () => {
    assert.equal(specialDayScore('lower', 0.0095, 0.0095, 120).value, 100)
    assert.ok(approx(specialDayScore('lower', 0.0076, 0.0095, 120).value, 120), '20% better')
    assert.equal(specialDayScore('lower', 0.001, 0.0095, 120).value, 120, 'capped')
    assert.ok(approx(specialDayScore('lower', 0.01, 0.0095, 120).value, 94.73684210526316))
    assert.equal(specialDayScore('lower', 0.1, 0.0095, 120).value, 0, 'floored')
  })

  test('X = 0 is divide-by-zero, not NaN', () => {
    assert.equal(specialDayScore('higher', 1, 0, 120).missing.kind, 'divide-by-zero')
    assert.equal(specialDayScore('lower', 1, 0, 120).value, null)
  })

  test('special day replaces that day\'s bad-weather treatment in the blend (decision special-day-vs-bad-weather)', () => {
    const d = { pushed_delivery_orders: 500, late_delivery_orders: 25, fake_orders_not_late: 0, severe_late_8_30_orders: 5, severe_late_30_60_orders: 0, severe_late_60_orders: 0 }
    const meas = { pushed_delivery_orders: 10000, late_delivery_orders: 600, severe_late_8_30_orders: 100, severe_late_30_60_orders: 5, severe_late_60_orders: 1 }
    const r = run({ measures: meas, days: days({ 14: d }, { 14: { flags: { badWeather: 'severe', specialDay: true }, peakBadOrderShare: 0.3, capacityRate: 1.2 } }) })
    const monthlyOntime = 80
    const special = 0.95 / 0.9604 * 100
    assert.ok(approx(r.by.score_delivery_on_time_rate.score.value, monthlyOntime * 10000 / 10500 + special * 500 / 10500))
    const sevMonthly = 100 * (0.018 - 0.0125) / 0.0085
    const sevSpecial = 100 + (1 - 0.01 / 0.0095) * 100
    assert.ok(approx(r.by.score_severe_timeout_rate.score.value, sevMonthly * 10000 / 10500 + sevSpecial * 500 / 10500))
    assert.ok(r.s.appliedOverrides.includes('override_special_day'))
    assert.ok(!r.s.appliedOverrides.includes('override_bad_weather_target'), 'the special day is not also target-adjusted')
    assert.ok(r.sink.get(r.by.score_delivery_on_time_rate.score.trace).decisionKeys.includes('special-day-negative-formula'))
  })
})

describe('engine · approved adjustment', () => {
  test('without approvals the library does nothing (decision approved-adjustment)', () => {
    const r = run()
    assert.ok(!r.s.appliedOverrides.includes('override_approved_adjustment'))
    assert.equal(r.s.approvedGrade, null)
  })

  test('an approved score replaces the item score, in the trace', () => {
    const r = run({ facts: { approvedAdjustments: [{ rule: 'score_delivery_duration_2_1km', score: 100, note: '邮件审批：新承接站点' }] } })
    assert.equal(r.by.score_delivery_duration_2_1km.score.value, 100)
    assert.deepEqual(r.s.appliedOverrides, ['override_approved_adjustment'])
    const t = r.sink.get(r.by.score_delivery_duration_2_1km.score.trace)
    assert.deepEqual(t.overrides, ['override_approved_adjustment'])
    assert.match(t.rule, /邮件审批/)
    assert.ok(t.decisionKeys.includes('approved-adjustment'))
  })

  test('an approval can fill a missing score', () => {
    const r = run({ measures: { late_delivery_orders: null }, facts: { approvedAdjustments: [{ rule: 'score_delivery_on_time_rate', score: 90, note: '数据补录前按审批值' }] } })
    assert.equal(r.by.score_delivery_on_time_rate.score.value, 90)
    assert.equal(r.sink.get(r.by.score_delivery_on_time_rate.score.trace).missing, undefined)
    assert.ok(r.s.total.value !== null)
  })

  test('an approved adjust-item score is clamped to the item range', () => {
    const r = run({ facts: { approvedAdjustments: [{ rule: 'score_behavior_complaint_rate', score: 50, note: '过大' }] } })
    assert.equal(r.by.score_behavior_complaint_rate.score.value, 5)
  })

  test('a grade is handed to the grade layer', () => {
    assert.equal(run({ facts: { approvedAdjustments: [{ grade: '合格', note: '审批评级' }] } }).s.approvedGrade, '合格')
  })

  test('entries that cannot be located are skipped with reason', () => {
    const r = run({ facts: { approvedAdjustments: [{ rule: 'score_nope', score: 1, note: 'a' }, { note: '只有说明' }] } })
    assert.equal(r.s.skipped.filter(x => x.object === 'override_approved_adjustment').length, 2)
    assert.ok(!r.s.appliedOverrides.includes('override_approved_adjustment'))
  })
})
