import test from 'node:test'
import assert from 'node:assert/strict'
import { runCity } from '../../engine/src/index.ts'
import { explain, collectDecisionKeys } from '../../engine/src/trace.ts'
import { toCents } from '../../engine/src/payout.ts'
import { gz, sz, station, monthDays } from './score-helpers.mjs'

const LINES = { A: [100, 80], B: [98, 78], C: [95, 75], D: [92, 70] }
const PARAMS = {
  score_delivery_duration_2_1km: { X: 20 }, score_a_rider_order_share: { A: 0.4 }, score_a_rider_efficiency: { X: 40 },
  score_main_effort_complaint_rate: { Z: 0.0005, Y: 0.001, X: 0.002 }, score_delivery_duration_all: { X: 25 },
}
// 16 stations; late orders drive the totals (10000 pushed orders each), orders vary so ranking weights differ.
const late = [0, 60, 150, 250, 350, 450, 600, 800, 1000, 1300, 1700, 2200, 3000, 4000, 5000, 6500]
function city() {
  return late.map((l, i) => station(`s${String(i).padStart(2, '0')}`, {
    group: { 站点难度: 'ABCD'[i % 4], 排名区域: i % 2 === 0 ? 'R1' : 'R2' },
    params: PARAMS,
    days: monthDays(30, () => ({ pushed_delivery_orders: 300, delivery_reason_cancel_orders: 1 })),
    measures: { late_delivery_orders: l, completed_delivery_orders: 12000 - i * 500 },
    ...(i === 15 ? { facts: { newStationDays: 9 } } : {}),
  }))
}

test('runCity: scores, grades, payout, traces for a 16-station two-region city', () => {
  const input = { versionId: 'v-test', stations: city() }
  const res = runCity(gz, input)
  assert.equal(res.versionId, 'v-test')
  assert.equal(res.scores.length, 16)
  assert.equal(res.grades.length, 16)
  assert.equal(res.payout.stations.length, 16)
  // totals are valid numbers and more late orders never score higher within the same level of everything else
  assert.ok(res.scores.every(s => typeof s.total.value === 'number'))
  for (let i = 1; i < 16; i++) assert.ok(res.scores[i].total.value <= res.scores[i - 1].total.value + 1e-9, `monotone at ${i}`)

  // independent oracle for the monthly grade: lines + order-weighted midpoint position, per region
  const grades = Object.fromEntries(res.grades.map(g => [g.station, g]))
  const totals = Object.fromEntries(res.scores.map(s => [s.station, s.total.value]))
  const ords = Object.fromEntries(input.stations.map(s => [s.id, s.measures.completed_delivery_orders]))
  const base = {}
  const pending = { R1: [], R2: [] }
  for (const s of input.stations) {
    const [hi, lo] = LINES[s.group['站点难度']]
    const t = totals[s.id]
    if (t >= hi) base[s.id] = '优秀'
    else if (t < lo) base[s.id] = '极差'
    else pending[s.group['排名区域']].push(s.id)
  }
  for (const ids of Object.values(pending)) {
    ids.sort((a, b) => totals[b] - totals[a])
    const sum = ids.reduce((a, id) => a + ords[id], 0)
    let before = 0
    for (const id of ids) {
      const pos = (before + ords[id] / 2) / sum
      base[id] = pos <= 0.4 + 1e-9 ? '良好' : '合格'
      before += ords[id]
    }
  }
  for (const [id, g] of Object.entries(base)) assert.equal(grades[id].baseGrade, g, `base grade of ${id}`)
  // the fixture reaches every grade
  assert.equal(new Set(Object.values(base)).size, 4)

  // payout invariants
  const sumBonus = res.payout.stations.reduce((a, s) => a + toCents(s.bonus), 0)
  assert.equal(sumBonus, toCents(res.payout.pool.value))
  const worstIds = res.grades.filter(g => g.grade === '极差').map(g => g.station)
  assert.ok(worstIds.length > 0)
  const orderSum = input.stations.reduce((a, s) => a + s.measures.completed_delivery_orders, 0)
  assert.equal(toCents(res.payout.pool.value), toCents(0.3 * orderSum) + toCents(res.payout.penaltyIntoPool))
  for (const p of res.payout.stations) {
    const g = grades[p.station].grade
    if (g === '极差') assert.equal(p.bonus, 0)
    else assert.ok(p.bonus > 0)
  }
  // the new station (9 days) pays no rank penalty when it is 极差
  const last = res.payout.stations.find(s => s.station === 's15')
  if (grades.s15.grade === '极差') assert.equal(last.penalty, 0)
})

test('runCity: skipped lists unexecuted rules; trace chain reaches measures', () => {
  const res = runCity(gz, { versionId: 'v', stations: city() })
  const objs = res.skipped.map(s => s.object)
  assert.ok(objs.includes('payout_accident_waiver'))
  assert.ok(objs.includes('override_must_day'))
  assert.equal(new Set(res.skipped.map(s => s.object + s.reason)).size, res.skipped.length)
  const payoutTrace = res.payout.stations[0].trace
  const tree = explain(res.traces, payoutTrace)
  assert.equal(tree.kind, 'payout')
  const kinds = new Set()
  const walk = n => { kinds.add(n.kind); n.children.forEach(walk) }
  walk(tree)
  // payout -> grade -> total -> (score ->) metric
  for (const k of ['payout', 'grade', 'total', 'score', 'metric']) assert.ok(kinds.has(k), `chain has ${k}`)
  assert.ok(collectDecisionKeys(tree).includes('qualified-line'))
  assert.ok(Object.values(res.traces).every(t => typeof t.rule === 'string'))
})

test('runCity: deterministic and independent of input order', () => {
  const a = runCity(gz, { versionId: 'v', stations: city() })
  const b = runCity(gz, { versionId: 'v', stations: [...city()].reverse() })
  assert.deepEqual(a.grades.map(g => g.grade), [...b.grades].reverse().map(g => g.grade))
  assert.equal(a.payout.pool.value, b.payout.pool.value)
  const bonusA = Object.fromEntries(a.payout.stations.map(s => [s.station, s.bonus]))
  const bonusB = Object.fromEntries(b.payout.stations.map(s => [s.station, s.bonus]))
  assert.deepEqual(bonusA, bonusB)
})

test('runCity: accident deductions in city facts activate the waiver', () => {
  const facts = { accidentDeductions: [{ station: 's00', amount: 100, specialDayGrade: '优秀', capacityRate: 0.9 }] }
  const res = runCity(gz, { versionId: 'v', stations: city(), facts })
  assert.ok(!res.skipped.some(s => s.object === 'payout_accident_waiver'))
  assert.equal(res.payout.accidentDeducted, 0)
})

test('runCity: 深圳 library runs too, and an empty city is fine', () => {
  const res = runCity(sz, { versionId: 'v', stations: city() })
  assert.equal(res.grades.length, 16)
  const empty = runCity(gz, { versionId: 'v', stations: [] })
  assert.equal(empty.payout.pool.value, 0)
  assert.equal(empty.grades.length, 0)
})
