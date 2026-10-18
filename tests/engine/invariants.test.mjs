// Reviewer invariants for the engine (plan B9). They check properties that must hold for any
// correct implementation, independent of the implementers' own expectations.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runCity, gradeStations, createTraceSink } from '../../engine/src/index.ts'

const read = path => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'))
const gz = read('data/library/2026-10/广州/library.json')
const nc = read('data/library/2026-10/南昌/library.json')
const sample = read('engine/fixtures/sample-city.json')
const DECISIONS = read('data/library/decisions/2026-10.json').decisions.map(d => d.key)
const clone = x => structuredClone(x)
const cents = n => Math.round(n * 100)
const ORDER = ['极差', '合格', '良好', '优秀']

const run = (lib = gz, input = sample) => runCity(lib, clone(input))
const base = run()

test('payout: Σ station bonus equals the pool to the cent', () => {
  const sum = base.payout.stations.reduce((a, s) => a + cents(s.bonus), 0)
  assert.equal(sum, cents(base.payout.pool.value))
})

// The pool counts the whole city's completed orders (原文“该城市配送完成单量”), graded or not.
test('payout: pool = 0.3 × Σ completed orders of the city + penalties of 极差 stations', () => {
  const orders = sample.stations.reduce((a, s) => a + (s.measures.completed_delivery_orders ?? 0), 0)
  const worstPenalty = base.payout.stations
    .filter(p => base.grades.find(g => g.station === p.station)?.grade === '极差')
    .reduce((a, p) => a + cents(p.penalty), 0)
  assert.equal(cents(base.payout.penaltyIntoPool), worstPenalty)
  assert.equal(cents(base.payout.pool.value), cents(0.3 * orders) + worstPenalty)
})

test('payout: only 优秀/良好/合格 get a bonus, only 极差 pay a rank penalty', () => {
  for (const p of base.payout.stations) {
    const grade = base.grades.find(g => g.station === p.station)?.grade
    if (p.bonus > 0) assert.ok(['优秀', '良好', '合格'].includes(grade), `${p.station} ${grade} bonus`)
    if (p.penalty > 0) assert.equal(grade, '极差', `${p.station} penalty`)
  }
})

test('no NaN or Infinity anywhere in traces', () => {
  for (const t of Object.values(base.traces)) {
    const bad = JSON.stringify(t.value, (_k, v) => typeof v === 'number' && !Number.isFinite(v) ? '__BAD__' : v)
    assert.ok(!bad?.includes('__BAD__'), t.id)
    if (typeof t.value === 'number') assert.ok(Number.isFinite(t.value), t.id)
  }
})

test('trace decision keys exist in the decision table', () => {
  for (const t of Object.values(base.traces)) for (const k of t.decisionKeys) assert.ok(DECISIONS.includes(k), `${t.id}: ${k}`)
})

test('every scoring trace carries the decisions of the issues that reference its rule', () => {
  for (const t of Object.values(base.traces).filter(t => t.kind === 'score')) {
    const expected = gz.validationIssues.filter(i => i.resolution?.decisionKey && i.refs?.includes(t.object)).map(i => i.resolution.decisionKey)
    for (const k of expected) assert.ok(t.decisionKeys.includes(k), `${t.id} misses ${k}`)
  }
})

// Decisions that the sample city cannot exercise this month, with the reason.
const NOT_EXERCISED = {
  'must-day-numbering': '本月必达日为“暂无”，覆盖规则不执行（见 skipped）',
}

// A small 南昌 city: the sample stations (difficulty A, B, C and D all present) re-labelled into 南昌 ranking regions.
// 南昌 carries the two city-specific decisions (bonus-pool-full-area, grade-lines-b-only) that 广州 cannot exercise.
const ncInput = (() => {
  const input = clone(sample)
  input.versionId = 'sample-nanchang-2026-10'
  for (const st of input.stations) st.group['排名区域'] = st.group['排名区域'].replace('广州', '南昌')
  return input
})()
const ncRun = run(nc, ncInput)

// Decisions that only one city's scheme has (appliesTo) are exercised by that city's library on the same sample stations:
// 上海 (test-sites-excluded), 东莞 (low-safety-lines, big-net-orders-no-station-other-items), 宁波 (delivery-complaint-rate-no-5.6),
// 岳阳 (effective-capacity-new-city-stations, with one station in 湘潭).
const cityRun = city => {
  const input = clone(sample)
  input.versionId = `sample-${city}-2026-10`
  input.stations.forEach((st, i) => {
    st.group['排名区域'] = st.group['排名区域'].replace('广州', city)
    if (city === '上海' && i === 0) st.group['站点类型'] = '测试站点'
    if (city === '岳阳') st.group['城市'] = i === 1 ? '湘潭' : '岳阳'
  })
  return run(read(`data/library/2026-10/${city}/library.json`), input)
}
const cityRuns = ['上海', '东莞', '宁波', '岳阳'].map(cityRun)

test('each decision is exercised by an end-to-end run (sample city, plus an approved adjustment, plus a 南昌 city and the cities with their own decisions)', () => {
  const input = clone(sample)
  input.stations[2].facts = { ...input.stations[2].facts, approvedAdjustments: [{ rule: 'score_safety', score: 0, note: '审批调整演练' }] }
  const keys = new Set([...Object.values(base.traces), ...Object.values(run(gz, input).traces), ...Object.values(ncRun.traces), ...cityRuns.flatMap(r => Object.values(r.traces))].flatMap(t => t.decisionKeys))
  const missing = DECISIONS.filter(k => !keys.has(k) && !NOT_EXERCISED[k])
  assert.deepEqual(missing, [])
  for (const k of Object.keys(NOT_EXERCISED)) assert.ok(base.skipped.some(s => s.object === 'override_must_day'), k)
})

test('南昌: every station is graded on the B line whatever its difficulty, and the grade trace says why', () => {
  const bLine = nc.gradeRules[0].lines.find(l => l.group['站点难度'] === 'B')
  assert.deepEqual(nc.gradeRules[0].lines.map(l => l.group['站点难度']), ['B'], 'the library only has a B line')
  const gzA = gz.gradeRules[0].lines.find(l => l.group['站点难度'] === 'A')
  assert.notDeepEqual([gzA.targetLine, gzA.safetyLine], [bLine.targetLine, bLine.safetyLine], 'the 广州 A line differs, so the check below can tell the lines apart')
  const difficulties = new Set(ncInput.stations.map(s => s.group['站点难度']))
  for (const d of ['A', 'C', 'D']) assert.ok(difficulties.has(d), `input has a difficulty ${d} station`)
  for (const st of ncInput.stations.filter(s => s.group['站点难度'] !== 'B')) {
    const g = ncRun.grades.find(x => x.station === st.id)
    assert.deepEqual(g.line, { targetLine: bLine.targetLine, safetyLine: bLine.safetyLine }, `${st.id} (${st.group['站点难度']}) uses the B line`)
    const trace = ncRun.traces[g.trace]
    assert.ok(trace.decisionKeys.includes('grade-lines-b-only'), `${st.id} grade trace carries grade-lines-b-only`)
    assert.equal(trace.inputs.find(i => i.name === '目标线').value, bLine.targetLine)
    assert.equal(trace.inputs.find(i => i.name === '安全线').value, bLine.safetyLine)
  }
  // the same stations in 广州 are graded on their own difficulty line, without the decision
  const gzA01 = base.grades.find(g => g.station === 'G01')
  assert.deepEqual(gzA01.line, { targetLine: gzA.targetLine, safetyLine: gzA.safetyLine })
  assert.ok(!base.traces[gzA01.trace].decisionKeys.includes('grade-lines-b-only'))
})

test('南昌: the bonus pool covers every city of the scheme scope and its trace carries bonus-pool-full-area', () => {
  const pool = nc.payoutRules.find(r => r.id === 'payout_bonus_pool')
  assert.equal(pool.params.pool, nc.scheme.scope.values.join('+'))
  assert.ok(ncRun.traces[ncRun.payout.pool.trace].decisionKeys.includes('bonus-pool-full-area'))
})

test('grades do not depend on station order', () => {
  const shuffled = clone(sample)
  shuffled.stations.reverse()
  const again = Object.fromEntries(run(gz, shuffled).grades.map(g => [g.station, g.grade]))
  for (const g of base.grades) assert.equal(again[g.station], g.grade, g.station)
})

test('raising one station’s total never lowers its grade (others fixed)', () => {
  for (const target of base.scores.filter(s => s.total.value !== null)) {
    for (const delta of [0.5, 3, 10]) {
      const scores = base.scores.map(s => s.station === target.station ? { ...s, total: { ...s.total, value: s.total.value + delta } } : s)
      const before = base.grades.find(g => g.station === target.station).grade
      const after = gradeStations(gz, scores, clone(sample.stations), createTraceSink()).find(g => g.station === target.station).grade
      assert.ok(ORDER.indexOf(after) >= ORDER.indexOf(before), `${target.station} +${delta}: ${before} → ${after}`)
    }
  }
})

test('changing one scoring rule changes only that rule’s item scores', () => {
  const lib = clone(gz)
  const rule = lib.scoringRules.find(r => r.id === 'score_delivery_on_time_rate')
  rule.params.anchors = rule.params.anchors.map(a => ({ ...a, value: typeof a.value === 'number' ? a.value - 0.01 : a.value }))
  const changed = run(lib)
  let differs = 0
  for (const s of base.scores) {
    const other = changed.scores.find(x => x.station === s.station)
    for (const item of s.items) {
      const b = other.items.find(i => i.rule === item.rule)
      if (item.rule === 'score_delivery_on_time_rate') { if (b.score.value !== item.score.value) differs++; continue }
      assert.equal(b.score.value, item.score.value, `${s.station} ${item.rule}`)
    }
  }
  assert.ok(differs > 0, 'the edited rule changed at least one score')
})
