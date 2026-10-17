// B5: total = Σ score x weight ÷ weightScale + clamped adjust items; 调级 steps.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { aggregate, scoreStation } from '../../engine/src/aggregate.ts'
import { approx, gz, items, makeSink, monthDays, station } from './score-helpers.mjs'

const days = () => monthDays(31, () => ({ pushed_delivery_orders: 300, delivery_reason_cancel_orders: 0 }))
const run = (over = {}, lib = gz) => { const sink = makeSink(); const s = scoreStation(lib, station('s', { days: days(), ...over }), sink); return { s, by: items(s), sink } }

describe('engine · aggregation', () => {
  test('total = Σ score × effective weight ÷ 100 + Σ adjust', () => {
    const { s, by } = run({ measures: { late_delivery_orders: 600, severe_late_8_30_orders: 125, duration_2_1km_minutes: 21 } })
    const weights = Object.values(by).filter(i => i.category === 'weight')
    const weighted = weights.reduce((sum, i) => sum + i.score.value * i.effectiveWeight / 100, 0)
    const adjust = Object.values(by).filter(i => i.category === 'adjust').reduce((sum, i) => sum + (i.score.value ?? 0), 0)
    assert.ok(approx(s.weighted.value, weighted))
    assert.ok(approx(s.adjust.value, adjust))
    assert.ok(approx(s.total.value, weighted + adjust))
  })

  test('a station at the top of every weight item loses only what its complaint rate costs', () => {
    const { s, by } = run({ measures: { late_delivery_orders: 0, severe_late_8_30_orders: 0, duration_2_1km_minutes: 20 } })
    assert.equal(by.score_main_effort_complaint_rate.score.value, 80, '10 tickets / 10000 = Y, the 80 tier')
    assert.ok(approx(s.weighted.value, 96), '100 - 20 x 20 / 100')
  })

  test('weightScale divides the weighted part (decision total-score-weighting)', () => {
    const lib = structuredClone(gz)
    lib.aggregation.weightScale = 200
    const a = run().s.weighted.value, b = run({}, lib).s.weighted.value
    assert.ok(approx(b, a / 2))
  })

  test('adjust items are clamped to their scoreRange; the sum to adjustCap', () => {
    const lib = structuredClone(gz)
    lib.aggregation.adjustCap = 3
    const { s } = run({ measures: { red_light_passes: 10, wrong_way_distance: 100, speeding_intersection_passes: 2, helmet_qualified_riders: 95, behavior_complaint_orders: 0, duration_all_minutes: 20 } }, lib)
    assert.equal(s.adjust.value, 3, '5 + 5 + 5 capped to the city cap')
    const uncapped = run({ measures: { red_light_passes: 10, wrong_way_distance: 100, speeding_intersection_passes: 2, helmet_qualified_riders: 95, behavior_complaint_orders: 0, duration_all_minutes: 20 } }).s
    assert.equal(uncapped.adjust.value, 15, 'no cap in the library: items are already within their own ranges')
  })

  test('adjustCap as a range', () => {
    const lib = structuredClone(gz)
    lib.aggregation.adjustCap = [-2, 4]
    const down = run({ measures: { invalid_salary_closes: 10, behavior_complaint_orders: 10 } }, lib).s
    assert.equal(down.adjust.value, -2)
    assert.match(lib.aggregation.adjustCap.join(), /-2,4/)
  })

  test('a null adjustCap (the library) means no cap', () => {
    assert.equal(gz.aggregation.adjustCap, null)
  })

  test('adjust score of an item outside its scoreRange is clamped and the trace says so', () => {
    const r = run({ facts: { approvedAdjustments: [{ rule: 'score_invalid_salary_close', score: -50, note: 'x' }] } })
    assert.equal(r.by.score_invalid_salary_close.score.value, -10)
    assert.match(r.sink.get(r.by.score_invalid_salary_close.score.trace).rule, /夹取到/)
  })

  test('调级 items give gradeSteps and do not touch the score', () => {
    const plain = run().s
    const one = run({ measures: { brush_orders: 55 } }).s
    assert.equal(one.gradeSteps, -1)
    assert.equal(one.total.value, plain.total.value)
    const both = run({ measures: { brush_orders: 55, fake_supplement_orders: 150 } }).s
    assert.equal(both.gradeSteps, -2)
    const worst = run({ measures: { brush_orders: 500 } }).s
    assert.equal(worst.gradeSteps, -3)
    assert.equal(plain.gradeSteps, 0)
  })

  test('items not assessed are left out; a failing assessed item makes the total null with the reason', () => {
    const exempt = run({ facts: { newStationDays: 5 }, measures: { effective_scheduled_riders: null } }).s
    assert.ok(exempt.total.value !== null)
    const failing = run({ measures: { brush_orders: null } }).s
    assert.equal(failing.total.value, null)
    assert.equal(failing.weighted.value !== null, true, 'the weighted part itself is fine')
    assert.equal(failing.total.missing.kind, 'missing-measure')
  })

  test('total traces: weighted, adjust, total, with item traces as inputs and decision keys', () => {
    const { s, sink, by } = run({ facts: { newStationDays: 10 } })
    assert.equal(s.total.trace, 's/total/aggregation_total')
    assert.equal(s.weighted.trace, 's/total/weighted')
    assert.equal(s.adjust.trace, 's/total/adjust')
    const w = sink.get(s.weighted.trace)
    assert.equal(w.kind, 'total')
    assert.ok(w.inputs.some(i => i.from === by.score_delivery_on_time_rate.score.trace))
    assert.ok(w.overrides.includes('override_new_station_exam_exemption'))
    const t = sink.get(s.total.trace)
    assert.equal(t.value, s.total.value)
    assert.ok(t.decisionKeys.includes('total-score-weighting'))
    assert.ok(t.decisionKeys.includes('new-station-reweight'))
    assert.ok(t.decisionKeys.includes('ontime-fake-orders'), 'union of the item keys')
    assert.deepEqual(t.overrides, s.appliedOverrides)
    assert.ok(sink.get('s/override/override_new_station_exam_exemption').decisionKeys.includes('new-station-reweight'))
  })

  test('aggregate() works from hand-built items', () => {
    const sink = makeSink()
    const mk = (rule, category, score, w) => ({ rule, item: rule, category, weight: w, effectiveWeight: w, assessed: true, metric: { value: 1, trace: '' }, score: { value: score, trace: `t/${rule}` } })
    for (const r of ['a', 'b', 'c']) sink.add({ id: `t/${r}`, kind: 'score', object: r, inputs: [], rule: '', overrides: [], decisionKeys: [], value: 0 })
    const run0 = { applied: [], skipped: [], notes: new Map(), approvedGrade: null }
    const s = aggregate(gz, { id: 'h', group: {}, measures: {} }, [mk('a', 'weight', 80, 60), mk('b', 'weight', 100, 40), mk('c', 'adjust', 2, null)], sink, run0)
    assert.ok(approx(s.weighted.value, 88))
    assert.ok(approx(s.total.value, 90))
  })
})
