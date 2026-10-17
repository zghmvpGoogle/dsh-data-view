// B2: measures -> metrics.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { computeMetrics, evalMetrics, topoOrder } from '../../engine/src/metrics.ts'
import { decisionKeysOf, dependencyIds } from '../../engine/src/decisions.ts'
import { approx, gz, makeSink, station } from './score-helpers.mjs'

// Decision ontime-fake-orders decides whether the on-time rate still takes the fake orders off; a decision
// proposal may change that (docs/library-extraction-guide.md, 代确认), so these cases follow the library.
const usesFake = JSON.stringify(gz.metrics.find(m => m.id === 'delivery_on_time_rate').formula.ast).includes('fake_orders_not_late')

describe('engine · metrics', () => {
  test('formulas evaluate: on-time rate, composite severe rate, demand orders (min)', () => {
    const st = station('m1', { measures: { pushed_delivery_orders: 10000, late_delivery_orders: 600, fake_orders_not_late: 100, severe_late_8_30_orders: 100, severe_late_30_60_orders: 5, severe_late_60_orders: 1, estimated_orders: 9000 } })
    const m = computeMetrics(gz, st, makeSink())
    assert.ok(approx(m.delivery_on_time_rate.value, usesFake ? 0.93 : 0.94), 'decision ontime-fake-orders: fake orders not yet late are taken off only while the formula says so')
    assert.ok(approx(m.severe_timeout_rate.value, 0.0125))
    assert.ok(approx(m.demand_orders.value, 9450), 'min(10000, 9000*1.05)')
  })

  test('metrics may reference metrics: capacity rate = riders / (demand / efficiency)', () => {
    const st = station('m2', { measures: { pushed_delivery_orders: 10000, estimated_orders: 10000, effective_scheduled_riders: 105, station_safety_efficiency: 100 } })
    assert.ok(approx(computeMetrics(gz, st, makeSink()).schedule_capacity_rate.value, 1.05))
  })

  test('a missing measure gives null with missing-measure, and dependents are null too', () => {
    const st = station('m3', { measures: { late_delivery_orders: null } })
    const m = computeMetrics(gz, st, makeSink())
    assert.equal(m.delivery_on_time_rate.value, null)
    assert.equal(m.delivery_on_time_rate.missing.kind, 'missing-measure')
    assert.match(m.delivery_on_time_rate.missing.detail, /配送超时单量/)
    assert.ok(m.severe_timeout_rate.value !== null, 'unrelated metrics still compute')
  })

  test('an absent measure key counts as missing', () => {
    const st = station('m4')
    delete st.measures.helmet_sampled_riders
    assert.equal(computeMetrics(gz, st, makeSink()).helmet_rate.missing.kind, 'missing-measure')
  })

  test('divide by zero gives null with divide-by-zero', () => {
    const st = station('m5', { measures: { pushed_delivery_orders: 0 } })
    const m = computeMetrics(gz, st, makeSink())
    assert.equal(m.delivery_on_time_rate.missing.kind, 'divide-by-zero')
    assert.equal(m.main_effort_complaint_rate.value, null)
  })

  test('no metric value is ever NaN or Infinity', () => {
    for (const measures of [{ pushed_delivery_orders: 0, travel_distance: 0, estimated_orders: 0, station_safety_efficiency: 0, scheduled_riders: 0 }, {}, { pushed_delivery_orders: null }]) {
      const m = computeMetrics(gz, station('m6', { measures }), makeSink())
      for (const [id, c] of Object.entries(m)) assert.ok(c.value === null || Number.isFinite(c.value), id)
    }
  })

  test('metrics without a single formula are no-evaluator (safety_management), not errors', () => {
    const m = computeMetrics(gz, station('m7'), makeSink())
    assert.equal(m.safety_management.missing.kind, 'no-evaluator')
    assert.equal(m.actual_capacity_rate.missing.kind, 'no-evaluator')
  })

  test('improvement metrics compare with last month; no last month is missing', () => {
    const none = computeMetrics(gz, station('i0'), makeSink())
    assert.equal(none.red_light_improvement.missing.kind, 'missing-measure')
    const st = station('i1', { measures: { red_light_passes: 15, signalized_intersection_passes: 100 }, previous: { measures: { red_light_passes: 20, signalized_intersection_passes: 100 } } })
    assert.ok(approx(computeMetrics(gz, st, makeSink()).red_light_improvement.value, -0.25), '(0.15-0.20)/0.20')
    const zero = station('i2', { previous: { measures: { red_light_passes: 0, signalized_intersection_passes: 100 } } })
    assert.equal(computeMetrics(gz, zero, makeSink()).red_light_improvement.missing.kind, 'divide-by-zero')
  })

  test('topological order puts dependencies first; the library has no cycle', () => {
    const { order, cyclic } = topoOrder(gz)
    assert.deepEqual(cyclic, [])
    assert.ok(order.indexOf('demand_orders') < order.indexOf('schedule_capacity_rate'))
    assert.equal(order.length, gz.metrics.length)
  })

  test('cycles are detected and give no-evaluator instead of recursing forever', () => {
    const lib = structuredClone(gz)
    const a = lib.metrics.find(m => m.id === 'demand_orders'), b = lib.metrics.find(m => m.id === 'schedule_capacity_rate')
    a.formula.ast = { op: 'add', args: [{ ref: 'schedule_capacity_rate' }, { const: 1 }] }
    a.dependencies = ['schedule_capacity_rate']
    const { cyclic } = topoOrder(lib)
    assert.ok(cyclic.includes('demand_orders') && cyclic.includes('schedule_capacity_rate'))
    const r = evalMetrics(lib, station('c1').measures)
    assert.equal(r.demand_orders.missing.kind, 'no-evaluator')
    assert.equal(r.schedule_capacity_rate.missing.kind, 'no-evaluator')
    assert.ok(r.delivery_on_time_rate.value !== null)
    void b
  })

  test('overlay replaces measure values for one metric only', () => {
    const st = station('o1', { measures: { pushed_delivery_orders: 10000, late_delivery_orders: 600 } })
    const r = evalMetrics(gz, st.measures, { overlay: { delivery_on_time_rate: { late_delivery_orders: 0 } } })
    assert.equal(r.delivery_on_time_rate.value, 1)
    assert.ok(approx(r.severe_timeout_rate.value, 0.01))
  })

  test('a trace per metric lists inputs with measure traces and decision keys', () => {
    const sink = makeSink()
    const m = computeMetrics(gz, station('t1'), sink)
    const t = sink.get(m.delivery_on_time_rate.trace)
    assert.equal(t.id, 't1/metric/delivery_on_time_rate')
    assert.equal(t.kind, 'metric')
    assert.equal(t.object, 'delivery_on_time_rate')
    assert.deepEqual(t.inputs.map(i => i.from).sort(), [...(usesFake ? ['t1/measure/fake_orders_not_late'] : []), 't1/measure/late_delivery_orders', 't1/measure/pushed_delivery_orders'])
    assert.equal(sink.get('t1/measure/late_delivery_orders').value, 400)
    assert.deepEqual(t.decisionKeys, ['denominator-exclusions', 'ontime-fake-orders'])
    assert.equal(t.value, m.delivery_on_time_rate.value)
    assert.ok(t.rule.includes('配送准时率'))
  })

  test('metric decision keys follow dependencies: capacity rate carries demand-headcount and estimate naming', () => {
    const sink = makeSink()
    const m = computeMetrics(gz, station('t2'), sink)
    const keys = sink.get(m.schedule_capacity_rate.trace).decisionKeys
    assert.ok(keys.includes('demand-headcount'))
    assert.ok(keys.includes('estimate-vs-forecast'), 'through estimated_orders')
    assert.ok(decisionKeysOf(gz, dependencyIds(gz, 'schedule_capacity_rate')).includes('demand-headcount'))
  })

  test('missing traces carry the reason', () => {
    const sink = makeSink()
    const m = computeMetrics(gz, station('t3', { measures: { late_delivery_orders: null } }), sink)
    const t = sink.get(m.delivery_on_time_rate.trace)
    assert.equal(t.value, null)
    assert.equal(t.missing.kind, 'missing-measure')
    assert.equal(sink.get('t3/measure/late_delivery_orders').missing.kind, 'missing-measure')
  })
})
