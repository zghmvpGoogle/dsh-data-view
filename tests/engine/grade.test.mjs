import test from 'node:test'
import assert from 'node:assert/strict'
import { gradeStations, gradeSpecialDay, rankPositions, stepGrade } from '../../engine/src/grade.ts'
import { createTraceSink } from '../../engine/src/trace.ts'
import { lib, st, sc, byId } from './helpers.mjs'

// Lines (广州): A 100/80, B 98/78, C 95/75, D 92/70. Ranking region R1 holds A and B stations, R2 holds C and D.
// station: [id, difficulty, region, orders, total]
const rows = [
  ['s01', 'A', 'R1', 1000, 100],   // exactly target line -> 优秀
  ['s02', 'A', 'R1', 400, 99],     // between
  ['s03', 'A', 'R1', 600, 90],     // between
  ['s04', 'B', 'R1', 500, 98],     // exactly B target -> 优秀 (would be between under A)
  ['s05', 'B', 'R1', 1000, 85],    // between
  ['s06', 'B', 'R1', 500, 78],     // exactly safety line -> not 极差, between
  ['s07', 'A', 'R1', 300, 79.99],  // below A safety -> 极差
  ['s08', 'C', 'R2', 800, 95],     // 优秀
  ['s09', 'C', 'R2', 500, 94.9],   // between
  ['s10', 'C', 'R2', 500, 80],     // between
  ['s11', 'D', 'R2', 700, 92],     // 优秀
  ['s12', 'D', 'R2', 1000, 70],    // exactly D safety -> between
  ['s13', 'D', 'R2', 400, 69.9],   // 极差
  ['s14', 'C', 'R2', 600, 74.99],  // 极差
]
const stations = rows.map(([id, d, r, o]) => st(id, d, r, o))
const scores = rows.map(([id, , , , t]) => sc(id, t))

test('lines and forced ranking across two regions and four difficulty levels', () => {
  const skipped = []
  const grades = byId(gradeStations(lib, scores, stations, createTraceSink(), { skipped }))
  // R1 pending (desc): s02 99/400, s03 90/600, s05 85/1000, s06 78/500; total 2500 orders
  //   s02 (0+200)/2500 = 0.08 良好; s03 (400+300)/2500 = 0.28 良好; s05 (1000+500)/2500 = 0.60 合格; s06 (2000+250)/2500 = 0.90 合格
  // R2 pending (desc): s09 94.9/500, s10 80/500, s12 70/1000; total 2000 orders
  //   s09 250/2000 = 0.125 良好; s10 750/2000 = 0.375 良好; s12 1500/2000 = 0.75 合格
  const expected = {
    s01: '优秀', s02: '良好', s03: '良好', s04: '优秀', s05: '合格', s06: '合格', s07: '极差',
    s08: '优秀', s09: '良好', s10: '良好', s11: '优秀', s12: '合格', s13: '极差', s14: '极差',
  }
  for (const [id, grade] of Object.entries(expected)) assert.equal(grades[id].grade, grade, id)
  const positions = { s02: 0.08, s03: 0.28, s05: 0.6, s06: 0.9, s09: 0.125, s10: 0.375, s12: 0.75 }
  for (const [id, p] of Object.entries(positions)) assert.ok(Math.abs(grades[id].rankPosition - p) < 1e-9, `${id} ${grades[id].rankPosition}`)
  assert.equal(grades.s01.rankPosition, null)
  assert.deepEqual(grades.s04.line, { targetLine: 98, safetyLine: 78 })
  assert.equal(grades.s02.region, 'R1')
  assert.deepEqual(skipped, [])
})

test('regions rank independently: the same score is judged within its own region', () => {
  // Two pending stations with identical totals and orders in different regions each rank first in their region.
  const sts = [st('x1', 'A', 'RX', 100), st('x2', 'A', 'RY', 100), st('x3', 'A', 'RY', 100)]
  const sco = [sc('x1', 90), sc('x2', 90), sc('x3', 85)]
  const g = byId(gradeStations(lib, sco, sts, createTraceSink()))
  assert.equal(g.x1.rankPosition, 0.5)      // alone in RX: (0+50)/100... block midpoint 0.5
  assert.equal(g.x1.grade, '合格')
  assert.equal(g.x2.rankPosition, 0.25)     // RY: 50/200
  assert.equal(g.x2.grade, '良好')
  assert.equal(g.x3.rankPosition, 0.75)
})

test('rank boundary at 40% is inclusive', () => {
  // orders [300, 200, 500], totals desc: second station (300+100)/1000 = 0.4 exactly -> 良好
  const p = rankPositions([{ id: 'a', total: 95, orders: 300 }, { id: 'b', total: 90, orders: 200 }, { id: 'c', total: 85, orders: 500 }])
  assert.ok(Math.abs(p.get('b') - 0.4) < 1e-12)
  const sts = [st('a', 'A', 'R', 300), st('b', 'A', 'R', 200), st('c', 'A', 'R', 500)]
  const g = byId(gradeStations(lib, [sc('a', 95), sc('b', 90), sc('c', 85)], sts, createTraceSink()))
  assert.equal(g.b.grade, '良好')
  // 202 orders: (300+101)/1002 = 0.4002 -> 合格
  const sts2 = [st('a', 'A', 'R', 300), st('b', 'A', 'R', 202), st('c', 'A', 'R', 500)]
  const g2 = byId(gradeStations(lib, [sc('a', 95), sc('b', 90), sc('c', 85)], sts2, createTraceSink()))
  assert.equal(g2.b.grade, '合格')
  assert.ok(g2.b.rankPosition > 0.4)
})

test('ties share the block midpoint so equal scores get equal grades', () => {
  // totals 95/100 orders, then two stations at 90 with 400 orders each, then 80/700 orders; total 1600
  // tie block: before 100, block 800 -> (100+400)/1600 = 0.3125 -> both 良好 (an arbitrary split would give 0.4375 to one of them)
  const sts = [st('t0', 'A', 'R', 100), st('t1', 'A', 'R', 400), st('t2', 'A', 'R', 400), st('t3', 'A', 'R', 700)]
  const g = byId(gradeStations(lib, [sc('t0', 95), sc('t1', 90), sc('t2', 90), sc('t3', 80)], sts, createTraceSink()))
  assert.equal(g.t1.grade, '良好')
  assert.equal(g.t2.grade, '良好')
  assert.equal(g.t1.rankPosition, g.t2.rankPosition)
  assert.ok(Math.abs(g.t1.rankPosition - 0.3125) < 1e-12)
  assert.equal(g.t3.grade, '合格')   // (900+350)/1600 = 0.78
})

test('first-month station is graded with the B lines', () => {
  // difficulty A but first month: B target 98 -> 98 is 优秀; the A line (100) would leave it between
  const sts = [st('n1', 'A', 'R', 100, { firstMonth: true }), st('n2', 'A', 'R', 100)]
  const g = byId(gradeStations(lib, [sc('n1', 98), sc('n2', 98)], sts, createTraceSink()))
  assert.equal(g.n1.grade, '优秀')
  assert.deepEqual(g.n1.line, { targetLine: 98, safetyLine: 78 })
  assert.notEqual(g.n2.grade, '优秀')
  const sink = createTraceSink()
  gradeStations(lib, [sc('n1', 98)], [sts[0]], sink)
  assert.deepEqual(sink.get('n1/grade/grade_monthly').overrides, ['override_first_month_grade_b'])
})

test('a station opened inside the period is a first-month station without facts.firstMonth; firstMonth false wins', () => {
  // the loader writes newStationDays (opening day to month end), not firstMonth
  const sts = [st('n1', 'A', 'R', 100, { newStationDays: 10 }), st('n2', 'A', 'R', 100, { newStationDays: 10, firstMonth: false }), st('n3', 'A', 'R', 100, { newStationDays: 45 })]
  const g = byId(gradeStations(lib, [sc('n1', 98), sc('n2', 98), sc('n3', 98)], sts, createTraceSink()))
  assert.deepEqual(g.n1.line, { targetLine: 98, safetyLine: 78 })
  assert.deepEqual(g.n2.line, { targetLine: 100, safetyLine: 80 })
  assert.deepEqual(g.n3.line, { targetLine: 100, safetyLine: 80 })
})

test('grade steps move the grade and clamp at both ends', () => {
  assert.equal(stepGrade('优秀', -1), '良好')
  assert.equal(stepGrade('合格', -2), '极差')
  assert.equal(stepGrade('极差', -3), '极差')
  assert.equal(stepGrade('良好', 1), '优秀')
  assert.equal(stepGrade('优秀', 2), '优秀')
  const sts = [st('u', 'A', 'R', 100), st('v', 'A', 'R', 100), st('w', 'A', 'R', 100), st('z', 'A', 'R', 100)]
  const sco = [sc('u', 100, -1), sc('v', 100, 1), sc('w', 85, -2), sc('z', 50, -1)]
  const g = byId(gradeStations(lib, sco, sts, createTraceSink()))
  assert.equal(g.u.grade, '良好'); assert.equal(g.u.baseGrade, '优秀')
  assert.equal(g.v.grade, '优秀')
  assert.equal(g.w.grade, '极差'); assert.equal(g.w.baseGrade, '合格')   // single pending station: 0.5 -> 合格, -2 -> clamped at 极差
  assert.equal(g.z.grade, '极差')
})

test('steps do not change who is ranked: ranking uses base totals only', () => {
  const sts = [st('a', 'A', 'R', 100), st('b', 'A', 'R', 100)]
  const g = byId(gradeStations(lib, [sc('a', 90, -1), sc('b', 85)], sts, createTraceSink()))
  assert.equal(g.a.rankPosition, 0.25)
  assert.equal(g.b.rankPosition, 0.75)
})

test('missing total or line is reported and graded null', () => {
  const skipped = []
  const sts = [st('m1', 'A', 'R', 10), st('m2', 'Z', 'R', 10)]
  const noTotal = { ...sc('m1', 0), total: { value: null, trace: 'm1/total/x', missing: { kind: 'missing-measure', detail: 'x' } } }
  const sink = createTraceSink()
  const g = byId(gradeStations(lib, [noTotal, sc('m2', 99)], sts, sink, { skipped }))
  assert.equal(g.m1.grade, null)
  assert.equal(g.m2.grade, null)
  assert.equal(skipped.length, 2)
  assert.equal(sink.get('m1/grade/grade_monthly').missing.kind, 'not-assessed')
})

test('grade trace links the total, lists decision keys', () => {
  const sink = createTraceSink()
  gradeStations(lib, [sc('s02', 99)], [st('s02', 'A', 'R', 100)], sink)
  const t = sink.get('s02/grade/grade_monthly')
  assert.equal(t.kind, 'grade')
  assert.equal(t.inputs[0].from, 's02/total/aggregation_total')
  assert.ok(t.decisionKeys.includes('qualified-line'))
  assert.ok(t.decisionKeys.includes('ranking-regions'))
})

test('special day: left-open right-closed bands, ties, and the 0.8 x average downgrade', () => {
  // 10 stations, totals 100,95,...: rank/N = 0.1 ... 1.0
  const days = Array.from({ length: 10 }, (_, i) => ({ station: `d${i + 1}`, total: 100 - i }))
  const g = byId(gradeSpecialDay(lib, days, createTraceSink(), '2026-10-05'))
  // ratios: 0.1,0.2,0.3 -> 优秀 (0.3 inclusive); 0.4 -> 良好 (<=0.46); 0.5,0.6,0.7 -> 合格 (0.7 inclusive); 0.8,0.9,1.0 -> 极差
  assert.deepEqual(['d1', 'd2', 'd3'].map(k => g[k].grade), ['优秀', '优秀', '优秀'])
  assert.equal(g.d4.grade, '良好')
  assert.deepEqual(['d5', 'd6', 'd7'].map(k => g[k].grade), ['合格', '合格', '合格'])
  assert.deepEqual(['d8', 'd9', 'd10'].map(k => g[k].grade), ['极差', '极差', '极差'])
  assert.ok(Math.abs(g.d3.ratio - 0.3) < 1e-12)
  // exactly 46%: 50 stations, rank 23 -> 0.46 -> 良好 (inclusive); rank 24 -> 0.48 -> 合格
  const fifty = Array.from({ length: 50 }, (_, i) => ({ station: `f${i + 1}`, total: 100 - i * 0.1 }))
  const f = byId(gradeSpecialDay(lib, fifty, createTraceSink()))
  assert.equal(f.f23.grade, '良好')
  assert.equal(f.f24.grade, '合格')
  assert.equal(f.f15.grade, '优秀')   // 15/50 = 0.30
  assert.equal(f.f16.grade, '良好')
})

test('special day: low score drops one level; ties share the best rank of their block', () => {
  // totals: six at 100 (tied), one at 40, three at 0 (tied); average 64, threshold 64*0.8 = 51.2
  const days = [
    ...['a', 'b', 'c', 'd', 'e', 'f'].map(station => ({ station, total: 100 })),
    { station: 'm', total: 40 },
    ...['x', 'y', 'z'].map(station => ({ station, total: 0 })),
  ]
  const g = byId(gradeSpecialDay(lib, days, createTraceSink()))
  // tied top block takes rank 1 -> ratio 0.1 -> all six 优秀 (competition ranking, not 1..6)
  assert.ok(['a', 'b', 'c', 'd', 'e', 'f'].every(k => g[k].grade === '优秀' && Math.abs(g[k].ratio - 0.1) < 1e-12))
  // m: rank 7 -> 0.7 -> 合格 (right-closed), 40 <= 51.2 -> one level down -> 极差
  assert.equal(g.m.baseGrade, '合格'); assert.equal(g.m.grade, '极差'); assert.equal(g.m.lowScoreDowngrade, true)
  // zeros: rank 8 -> 0.8 -> 极差, downgrade clamps at 极差
  assert.equal(g.x.grade, '极差')
  assert.equal(g.a.lowScoreDowngrade, false)
})

test('special day: missing total gives null grade', () => {
  const g = byId(gradeSpecialDay(lib, [{ station: 'a', total: 90 }, { station: 'b', total: null }, { station: 'c', total: 80 }, { station: 'd', total: 70 }, { station: 'e', total: 60 }], createTraceSink()))
  assert.equal(g.b.grade, null)
  assert.equal(g.a.grade, '优秀')
})

// --- grade overrides (composed from overrides-grade.ts) ---
const item = (rule, value) => ({ rule, item: rule, category: 'weight', weight: 10, effectiveWeight: 10, assessed: true, metric: { value: 0, trace: 'm' }, score: { value, trace: 's' } })
const three = n => [item('score_delivery_on_time_rate', n / 2), item('score_severe_timeout_rate', n / 4), item('score_main_effort_complaint_rate', n / 4)]

function exemptionCity(worstCount) {
  // 10 stations in one region, difficulty A: the first (10 - worstCount) at 100 (优秀), then 极差 stations at 50
  const sts = [], sco = []
  for (let i = 0; i < 10; i++) {
    const id = `e${i}`
    const bad = i >= 10 - worstCount
    sts.push(st(id, 'A', 'R', 100))
    sco.push(sc(id, bad ? 50 : 100, 0, bad ? three(100 + (10 - i) * 10) : []))
  }
  return { sts, sco }
}

test('worst-ratio exemption: share above 20% turns the top floor(20%) 极差 stations into 合格', () => {
  // 4 of 10 are 极差 (40% > 20%) -> quota 2. Ranking score sums (higher first): e6 = 100+40, e7 = 130, e8 = 120, e9 = 110
  const { sts, sco } = exemptionCity(4)
  const applied = []
  const g = byId(gradeStations(lib, sco, sts, createTraceSink(), { applied }))
  assert.equal(g.e6.grade, '合格'); assert.equal(g.e7.grade, '合格')
  assert.equal(g.e8.grade, '极差'); assert.equal(g.e9.grade, '极差')
  assert.equal(g.e6.baseGrade, '极差')   // base grade stays the line result
  assert.ok(applied.includes('override_worst_ratio_exemption'))
})

test('worst-ratio exemption: exactly 20% is not above 20% so nothing is exempt (decision worst-ratio-equal)', () => {
  const { sts, sco } = exemptionCity(2)
  const skipped = []
  const g = byId(gradeStations(lib, sco, sts, createTraceSink(), { skipped }))
  assert.equal(g.e8.grade, '极差'); assert.equal(g.e9.grade, '极差')
  assert.ok(skipped.some(s => s.object === 'override_worst_ratio_exemption'))
})

test('violation downgrade into 极差 is never exempt, even with the best ranking score', () => {
  const { sts, sco } = exemptionCity(4)
  // e6 is replaced by a station that sits at 95 (pending), takes a to_worst brush downgrade (-3 steps) and has the highest ranking score
  sco[6] = { ...sc('e6', 100, -3, three(400)), gradeAdjust: [{ rule: 'score_brush_orders', steps: 'to_worst' }] }
  const g = byId(gradeStations(lib, sco, sts, createTraceSink()))
  // e6: total 100 -> 优秀 base, -3 -> 极差; excluded from the exemption quota, so e7 and e8 (130, 120) are exempt
  assert.equal(g.e6.baseGrade, '优秀')
  assert.equal(g.e6.grade, '极差')
  assert.equal(g.e7.grade, '合格'); assert.equal(g.e8.grade, '合格'); assert.equal(g.e9.grade, '极差')
})

test('consecutive downgrade: brush and fake-supplement both triggered, steps run one after the other and stop at 极差', () => {
  const sts = [st('c1', 'A', 'R', 100), st('c2', 'A', 'R', 100)]
  const sco = [
    { ...sc('c1', 100, -2), gradeAdjust: [{ rule: 'score_brush_orders', steps: 1 }, { rule: 'score_fake_supplement', steps: 1 }] },
    { ...sc('c2', 100, -3), gradeAdjust: [{ rule: 'score_brush_orders', steps: 'to_worst' }, { rule: 'score_fake_supplement', steps: 1 }] },
  ]
  const sink = createTraceSink()
  const g = byId(gradeStations(lib, sco, sts, sink))
  assert.equal(g.c1.grade, '合格')   // 优秀 -> 良好 -> 合格
  assert.equal(g.c2.grade, '极差')
  assert.ok(sink.get('c1/grade/grade_monthly').overrides.includes('override_consecutive_downgrade'))
  assert.ok(sink.get('c1/grade/grade_monthly').decisionKeys.includes('consecutive-downgrade'))
})
