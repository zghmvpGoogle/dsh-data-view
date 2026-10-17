// B1/B3: the 8 scoring templates, the structured result, and the 119 executable source cases through the engine.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { EVALUATED, gradeAdjustOf, missingParams, sameScore, score, scoreTemplate } from '../../engine/src/templates.ts'
import { gz, sz } from './score-helpers.mjs'

const rule = (lib, id) => lib.scoringRules.find(r => r.id === id)

describe('engine · templates', () => {
  test('piecewise_linear: anchors, interpolation, clamp, params', () => {
    const r = rule(gz, 'score_delivery_on_time_rate')
    assert.equal(scoreTemplate(r, 0.88).value, 0)
    assert.equal(scoreTemplate(r, 0.94).value, 80)
    assert.equal(scoreTemplate(r, 0.9604).value, 100)
    assert.ok(Math.abs(scoreTemplate(r, 0.91).value - 40) < 1e-9)
    assert.equal(scoreTemplate(r, 0.5).value, 0, 'below the lowest anchor')
    assert.equal(scoreTemplate(r, 0.99).value, 100, 'above the highest anchor')
    const lower = rule(gz, 'score_delivery_duration_2_1km')
    assert.equal(scoreTemplate(lower, 21, { X: 20 }).value, 80)
    assert.equal(scoreTemplate(lower, 30, { X: 20 }).value, 0)
  })

  test('piecewise_linear with attendance allows 120', () => {
    const r = rule(gz, 'score_schedule_attendance_rate')
    const p = { a: 0.9, b: 0.93, c: 0.95, d: 0.97 }
    assert.equal(scoreTemplate(r, 0.97, p).value, 120)
    assert.equal(scoreTemplate(r, 0.99, p).value, 120)
  })

  test('range_to_adjust: adjust score between -5 and 5', () => {
    const r = rule(gz, 'score_behavior_complaint_rate')
    assert.equal(scoreTemplate(r, 0.00016).value, 5)
    assert.equal(scoreTemplate(r, 0.00024).value, 0)
    assert.equal(scoreTemplate(r, 0.001).value, -5)
    assert.ok(Math.abs(scoreTemplate(r, 0.0002).value - 2.5) < 1e-9)
  })

  test('ratio_to_target: capped at 100', () => {
    const r = rule(gz, 'score_a_rider_order_share')
    assert.equal(scoreTemplate(r, 0.2, { A: 0.4 }).value, 50)
    assert.equal(scoreTemplate(r, 0.6, { A: 0.4 }).value, 100)
    assert.equal(scoreTemplate(r, 0.2, { A: 0 }).missing.kind, 'divide-by-zero')
  })

  test('daily_breach_penalty: -2 per day above threshold, floor -10', () => {
    const r = rule(gz, 'score_delivery_reason_cancel_rate')
    assert.equal(scoreTemplate(r, [0.0005, 0.001, 0.0011]).value, -2, 'equal to the threshold is not a breach')
    assert.equal(scoreTemplate(r, Array(8).fill(0.01)).value, -10)
    assert.equal(scoreTemplate(r, []).value, 0)
  })

  test('per_event_penalty: -1 per event, floor -10', () => {
    const r = rule(gz, 'score_invalid_salary_close')
    assert.equal(scoreTemplate(r, 3).value, -3)
    assert.equal(scoreTemplate(r, 30).value, -10)
    assert.equal(scoreTemplate(r, 0).value, 0)
  })

  test('volume_incentive: gate 30, +0.1 per 30, cap 2', () => {
    const r = rule(gz, 'score_ground_promotion')
    assert.equal(scoreTemplate(r, 29).value, 0)
    assert.ok(Math.abs(scoreTemplate(r, 60).value - 0.2) < 1e-9)
    assert.equal(scoreTemplate(r, 6000).value, 2)
  })

  test('rule_table with itemClamp: each sub-item counts at most once (decision safety-stacking)', () => {
    const r = rule(gz, 'score_safety')
    assert.equal(scoreTemplate(r, { matched: [0, 3] }).value, 1.25, 'challenge and improvement of one item do not stack')
    assert.equal(scoreTemplate(r, { matched: [0, 6, 12, 18] }).value, 5)
    assert.equal(scoreTemplate(r, { matched: [5, 11, 17, 23] }).value, -5)
    assert.equal(scoreTemplate(r, { matched: [] }).value, 0)
  })

  test('grade_adjust: downgrade by band', () => {
    const r = rule(gz, 'score_brush_orders')
    assert.equal(gradeAdjustOf(r, 49), null)
    assert.equal(gradeAdjustOf(r, 50), 1)
    assert.equal(gradeAdjustOf(r, 99), 1)
    assert.equal(gradeAdjustOf(r, 100), 'to_worst')
    assert.equal(scoreTemplate(r, 120).value, 'to_worst')
  })

  test('unresolved params and unusable x give missing, not NaN', () => {
    const r = rule(gz, 'score_delivery_duration_2_1km')
    assert.deepEqual(missingParams(r, {}), ['X'])
    const m = scoreTemplate(r, 21, {})
    assert.equal(m.value, null)
    assert.equal(m.missing.kind, 'missing-param')
    assert.equal(scoreTemplate(rule(gz, 'score_delivery_on_time_rate'), null).missing.kind, 'missing-measure')
    assert.equal(scoreTemplate(rule(gz, 'score_delivery_on_time_rate'), Number.NaN).missing.kind, 'missing-measure')
  })

  test('never returns -0', () => {
    assert.ok(Object.is(scoreTemplate(rule(gz, 'score_invalid_salary_close'), 0).value, 0))
  })

  test('all 8 templates are covered by EVALUATED', () => {
    const used = new Set(gz.scoringRules.map(r => r.template))
    assert.deepEqual([...used].sort(), [...EVALUATED].sort())
  })

  for (const [city, lib] of [['广州', gz], ['深圳', sz]]) {
    test(`${city}: every executable source test case passes through the engine`, () => {
      const rules = new Map(lib.scoringRules.map(r => [r.id, r]))
      const cases = lib.testCases.filter(tc => EVALUATED.has(rules.get(tc.rule)?.template))
      assert.ok(cases.length >= 119, `executable cases: ${cases.length}`)
      const failed = cases.filter(tc => !sameScore(score(rules.get(tc.rule), tc.input), tc.expected)).map(tc => tc.id)
      assert.deepEqual(failed, [])
    })
  }
})
