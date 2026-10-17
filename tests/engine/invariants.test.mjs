// Reviewer invariants for the engine (plan B9). They check properties that must hold for any
// correct implementation, independent of the implementers' own expectations.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runCity, gradeStations, createTraceSink } from '../../engine/src/index.ts'

const read = path => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'))
const gz = read('data/library/2026-10/广州/library.json')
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

test('each decision is exercised by an end-to-end run (sample city, plus an approved adjustment)', () => {
  const input = clone(sample)
  input.stations[2].facts = { ...input.stations[2].facts, approvedAdjustments: [{ rule: 'score_safety', score: 0, note: '审批调整演练' }] }
  const keys = new Set([...Object.values(base.traces), ...Object.values(run(gz, input).traces)].flatMap(t => t.decisionKeys))
  const missing = DECISIONS.filter(k => !keys.has(k) && !NOT_EXERCISED[k])
  assert.deepEqual(missing, [])
  for (const k of Object.keys(NOT_EXERCISED)) assert.ok(base.skipped.some(s => s.object === 'override_must_day'), k)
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
