import test from 'node:test'
import assert from 'node:assert/strict'
import { computePayout, rankPenaltyRates, apportionCents, toCents } from '../../engine/src/payout.ts'
import { createTraceSink } from '../../engine/src/trace.ts'
import { lib, st, sc } from './helpers.mjs'

const grade = (station, g) => ({ station, grade: g, baseGrade: g, line: null, rankPosition: null, trace: `${station}/grade/grade_monthly` })
const P = { frontShare: 0.3, frontRate: 0.05, backRate: 0.1, frontIfAtLeast: 0.5 }
const sumCents = xs => xs.reduce((a, x) => a + toCents(x), 0)

// Stations: orders and grade
//   a1 优秀 1000, a2 优秀 500, g1 良好 800, p1 合格 700, p2 合格 300  (eligible orders 3300)
//   w1 极差 total 79 orders 400, w2 极差 77 / 300, w3 极差 70 / 600     (worst orders 1300)
function scenario(extra = {}) {
  const rows = [['a1', '优秀', 1000, 100], ['a2', '优秀', 500, 99], ['g1', '良好', 800, 90], ['p1', '合格', 700, 85], ['p2', '合格', 300, 82],
    ['w1', '极差', 400, 79], ['w2', '极差', 300, 77], ['w3', '极差', 600, 70]]
  const stations = rows.map(([id, , o]) => st(id, 'A', 'R', o, extra[id]))
  return { grades: rows.map(([id, g]) => grade(id, g)), scores: rows.map(([id, , , t]) => sc(id, t)), stations }
}

test('rank penalty: front 30% of 极差 orders pay 0.05, rest 0.1', () => {
  // worst orders 1300, cut 390. w1 occupies [0,400]: 390/400 = 0.975 in front -> 0.05. w2 [400,700], w3 [700,1300] -> 0.1
  const r = rankPenaltyRates([{ id: 'w1', total: 79, orders: 400 }, { id: 'w2', total: 77, orders: 300 }, { id: 'w3', total: 70, orders: 600 }], P)
  assert.deepEqual([r.w1.rate, r.w2.rate, r.w3.rate], [0.05, 0.1, 0.1])
  assert.equal(r.w1.boundary, true)
  assert.equal(r.w2.boundary, false)
})

test('penalty boundary: a straddling station goes front only if at least half of its orders are in the front 30%', () => {
  // total 1000, cut 300.
  const rate = (o1, o2, o3) => rankPenaltyRates([{ id: 'x1', total: 80, orders: o1 }, { id: 'x2', total: 75, orders: o2 }, { id: 'x3', total: 70, orders: o3 }], P)
  // x2 [200,600]: 100/400 = 0.25 in front -> back 0.1
  assert.equal(rate(200, 400, 400).x2.rate, 0.1)
  // x2 [200,350]: 100/150 = 0.667 -> front 0.05
  assert.equal(rate(200, 150, 650).x2.rate, 0.05)
  // x2 [200,400]: exactly 0.5 -> front (one half or more)
  assert.equal(rate(200, 200, 600).x2.rate, 0.05)
  // x2 [200,402]: 100/202 < 0.5 -> back
  assert.equal(rate(200, 202, 598).x2.rate, 0.1)
  // x1 fully inside front
  assert.equal(rate(200, 400, 400).x1.rate, 0.05)
})

test('penalty ties are decided as a block', () => {
  // totals tie for x1/x2 (orders 200 each) and x3 behind; total 600, cut 180. block [0,400]: 180/400 = 0.45 < 0.5 -> both 0.1
  const r = rankPenaltyRates([{ id: 'x1', total: 80, orders: 200 }, { id: 'x2', total: 80, orders: 200 }, { id: 'x3', total: 70, orders: 200 }], P)
  assert.equal(r.x1.rate, 0.1)
  assert.equal(r.x2.rate, 0.1)
})

test('pool and 3/2/1 allocation with penalties flowing into the pool (hand computed)', () => {
  const { grades, scores, stations } = scenario()
  const sink = createTraceSink()
  const res = computePayout(lib, grades, scores, stations, sink)
  // orders 1000+500+800+700+300+400+300+600 = 4600 -> base 1380.00
  // penalties: w1 0.05*400 = 20, w2 0.1*300 = 30, w3 0.1*600 = 60 -> 110 ; pool 1490.00
  assert.equal(res.pool.value, 1490)
  assert.equal(res.penaltyIntoPool, 110)
  // D = 3*1500 + 2*800 + 1*1000 = 7100. per-station exact = 1490 * mult * orders / 7100:
  //   a1 629.5775, a2 314.7887, g1 335.7746, p1 146.9014, p2 62.9577 -> cents by largest remainder: 629.58, 314.79, 335.77, 146.90, 62.96
  const net = Object.fromEntries(res.stations.map(s => [s.station, s]))
  assert.deepEqual([net.a1.bonus, net.a2.bonus, net.g1.bonus, net.p1.bonus, net.p2.bonus], [629.58, 314.79, 335.77, 146.9, 62.96])
  assert.deepEqual([net.w1.penalty, net.w2.penalty, net.w3.penalty], [20, 30, 60])
  assert.deepEqual([net.w1.bonus, net.w1.multiple], [0, null])
  assert.equal(net.a1.multiple, 3)
  assert.equal(net.w3.net, -60)
  // conservation: allocations sum to the pool exactly (in cents)
  assert.equal(sumCents(res.stations.map(s => s.bonus)), toCents(res.pool.value))
  assert.equal(sumCents(res.stations.map(s => s.penalty)), toCents(res.penaltyIntoPool))
  // per-order standards keep the 3:2:1 ratio before rounding: 优秀 per order is 3x 合格 per order within a cent per order
  assert.ok(Math.abs(net.a1.bonus / 1000 - 3 * net.p1.bonus / 700) < 0.0002)
  assert.deepEqual(res.undistributed, 0)
})

test('new station within 15 days pays no rank penalty but stays in the ranking and the order base', () => {
  const { grades, scores, stations } = scenario({ w3: { newStationDays: 10 } })
  const sink = createTraceSink()
  const res = computePayout(lib, grades, scores, stations, sink)
  const w3 = res.stations.find(s => s.station === 'w3')
  assert.equal(w3.penalty, 0)
  // pool = 1380 + 20 + 30 = 1430; w1/w2 rates unchanged because w3 still occupies rank positions
  assert.equal(res.pool.value, 1430)
  assert.equal(res.penaltyIntoPool, 50)
  assert.equal(sumCents(res.stations.map(s => s.bonus)), 143000)
  assert.deepEqual(sink.get('w3/payout/payout_penalty').overrides, ['override_new_station_no_penalty'])
  // day 16 is not exempt
  const r16 = computePayout(lib, grades, scores, scenario({ w3: { newStationDays: 16 } }).stations, createTraceSink())
  assert.equal(r16.stations.find(s => s.station === 'w3').penalty, 60)
})

test('violation surcharge: a 极差 station with brush/fake-supplement downgrade pays 0.1/order extra, flowing into the pool', () => {
  const { grades, scores, stations } = scenario()
  scores[6].items = [{ rule: 'score_brush_orders', item: '配送刷单量', category: 'grade', weight: null, effectiveWeight: null, assessed: true, metric: { value: 60, trace: 'm' }, score: { value: 1, trace: 's' } }]
  const res = computePayout(lib, grades, scores, stations, createTraceSink())
  // w2: 30 + 0.1*300 = 60
  assert.equal(res.stations.find(s => s.station === 'w2').penalty, 60)
  assert.equal(res.penaltyIntoPool, 140)
  assert.equal(res.pool.value, 1520)
  assert.equal(sumCents(res.stations.map(s => s.bonus)), 152000)
})

test('zero eligible stations: pool stays undistributed and is reported', () => {
  const rows = [['w1', 400, 79], ['w2', 300, 77]]
  const grades = rows.map(([id]) => grade(id, '极差'))
  const res = computePayout(lib, grades, rows.map(([id, , t]) => sc(id, t)), rows.map(([id, o]) => st(id, 'A', 'R', o)), createTraceSink())
  // base 0.3*700 = 210; worst orders 700 cut 210: w1 [0,400] 210/400 = 0.525 -> 0.05 -> 20 ; w2 0.1*300 = 30 -> pool 260
  assert.equal(res.pool.value, 260)
  assert.equal(res.undistributed, 260)
  assert.equal(sumCents(res.stations.map(s => s.bonus)), 0)
  assert.ok(res.skipped.some(s => s.object === 'payout_allocation'))
})

test('no stations at all gives an empty pool', () => {
  const res = computePayout(lib, [], [], [], createTraceSink())
  assert.equal(res.pool.value, 0)
  assert.equal(res.stations.length, 0)
})

test('rounding remainder: cents are apportioned so the sum is exact', () => {
  // three equal shares of 100.00 -> 33.34 + 33.33 + 33.33
  const c = apportionCents([100 / 3, 100 / 3, 100 / 3])
  assert.deepEqual(c, [3334, 3333, 3333])
  assert.equal(c.reduce((a, b) => a + b), 10000)
  const rows = [['a', '优秀', 1], ['b', '优秀', 1], ['c', '优秀', 1]]
  // 3 orders * 0.3 = 0.9 yuan into three equal stations -> 0.30 each
  const res = computePayout(lib, rows.map(([id, g]) => grade(id, g)), rows.map(([id]) => sc(id, 100)), rows.map(([id, , o]) => st(id, 'A', 'R', o)), createTraceSink())
  assert.deepEqual(res.stations.map(s => s.bonus), [0.3, 0.3, 0.3])
  // 7 orders = 2.10 yuan over 3 stations of 1,2,4 orders -> 0.30, 0.60, 1.20
  const r2 = computePayout(lib, [grade('a', '合格'), grade('b', '合格'), grade('c', '合格')], [sc('a', 80), sc('b', 80), sc('c', 80)],
    [st('a', 'A', 'R', 1), st('b', 'A', 'R', 2), st('c', 'A', 'R', 4)], createTraceSink())
  assert.equal(sumCents(r2.stations.map(s => s.bonus)), 210)
  // 1 order: pool 0.30 yuan, stations with 1 order each => rounding must not create or lose cents
  const r3 = computePayout(lib, [grade('a', '优秀'), grade('b', '良好'), grade('c', '合格')], [sc('a', 100), sc('b', 90), sc('c', 80)],
    [st('a', 'A', 'R', 1), st('b', 'A', 'R', 1), st('c', 'A', 'R', 1)], createTraceSink())
  // exact: 0.9 * 3/6, 2/6, 1/6 = 0.45, 0.30, 0.15
  assert.deepEqual(r3.stations.map(s => s.bonus), [0.45, 0.3, 0.15])
})

test('abnormal and 大网 orders are subtracted when the data carries them', () => {
  const { grades, scores, stations } = scenario()
  stations[0].measures.big_net_orders = 100   // a1 1000 -> 900
  const res = computePayout(lib, grades, scores, stations, createTraceSink())
  assert.equal(res.pool.value, 0.3 * 4500 + 110 + 0)   // 1350 + penalties (w orders unchanged)
})

test('missing orders count as 0 and are reported', () => {
  const { grades, scores, stations } = scenario()
  stations[3].measures.completed_delivery_orders = null
  const res = computePayout(lib, grades, scores, stations, createTraceSink())
  assert.ok(res.skipped.some(s => s.object === 'p1/completed_delivery_orders'))
  assert.equal(res.stations.find(s => s.station === 'p1').bonus, 0)
})

test('accident waiver: skipped with a reason when no facts, applied by grade when facts exist', () => {
  const { grades, scores, stations } = scenario()
  const none = computePayout(lib, grades, scores, stations, createTraceSink())
  assert.ok(none.skipped.some(s => s.object === 'payout_accident_waiver'))
  assert.equal(none.accidentDeducted, undefined)
  // zero line 85%, full line 100% (decision accident-waiver-lines)
  //  优秀 rate 0.9 >= 0.85 -> waive 100% ; 良好 rate 0.925 -> 0.5*(0.075/0.15) = 0.25 ; 极差 rate 1.0 -> 0.5 ; 合格 rate 0.8 -> 0
  const facts = { accidentDeductions: [
    { station: 'a1', amount: 100, specialDayGrade: '优秀', capacityRate: 0.9 },
    { station: 'g1', amount: 100, specialDayGrade: '良好', capacityRate: 0.925 },
    { station: 'w1', amount: 100, specialDayGrade: '极差', capacityRate: 1.0 },
    { station: 'p1', amount: 100, specialDayGrade: '合格', capacityRate: 0.8 },
  ] }
  const res = computePayout(lib, grades, scores, stations, createTraceSink(), facts)
  const by = Object.fromEntries(res.stations.map(s => [s.station, s]))
  assert.equal(by.a1.penalty, 0)
  assert.equal(by.g1.penalty, 75)
  assert.equal(by.w1.penalty, 20 + 50)
  assert.equal(by.p1.penalty, 100)
  assert.equal(res.accidentDeducted, 0 + 75 + 50 + 100)
  assert.ok(!res.skipped.some(s => s.object === 'payout_accident_waiver'))
  // accident deductions are not part of the pool
  assert.equal(res.pool.value, 1490)
})

test('payout traces link the grade and the pool and carry decision keys', () => {
  const { grades, scores, stations } = scenario()
  const sink = createTraceSink()
  const res = computePayout(lib, grades, scores, stations, sink)
  const t = sink.get(res.stations[0].trace)
  assert.equal(t.id, 'a1/payout/payout_allocation')
  assert.deepEqual(t.inputs.filter(i => i.from).map(i => i.from), ['a1/grade/grade_monthly', 'city/payout/payout_bonus_pool'])
  assert.ok(sink.get('city/payout/payout_bonus_pool').decisionKeys.includes('big-net-orders'))
  const w1 = sink.get('w1/payout/payout_penalty')
  assert.ok(w1.overrides.includes('payout_penalty_boundary'))   // w1 straddles the 30% cut
})
