// B4, grade level: worst-ratio exemption, consecutive downgrade, approved grade.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { applyApprovedGrades, applyConsecutiveDowngrade, applyWorstRatioExemption } from '../../engine/src/overrides-grade.ts'
import { gz, makeSink } from './score-helpers.mjs'

const item = (rule, value, category = 'weight') => ({ rule, item: rule, category, weight: 10, effectiveWeight: 10, assessed: true, metric: { value: null, trace: '' }, score: { value, trace: '' } })
const RANK = ['score_delivery_on_time_rate', 'score_severe_timeout_rate', 'score_main_effort_complaint_rate']

/** Hand-built score: three exemption-ranking items, optional triggered 调级 items. */
function score(id, parts, adjust = [], total = 70) {
  return {
    station: id, items: [...RANK.map((r, i) => item(r, parts[i])), ...adjust.map(a => item(a.rule, a.steps === 'to_worst' ? -3 : -1, 'grade'))],
    weighted: { value: total, trace: '' }, adjust: { value: 0, trace: '' }, total: { value: total, trace: `${id}/total/aggregation_total` },
    gradeSteps: adjust.reduce((s, a) => s + (a.steps === 'to_worst' ? -3 : -1), 0), gradeAdjust: adjust, appliedOverrides: [],
  }
}
function grade(sink, id, g, region = 'R1', baseGrade = g) {
  const trace = `${id}/grade/grade_monthly`
  sink.add({ id: trace, kind: 'grade', object: 'grade_monthly', inputs: [], rule: '', overrides: [], decisionKeys: [], value: g })
  return { station: id, grade: g, baseGrade, line: null, rankPosition: null, region, trace }
}

/** Region of n stations; the first `worstN` are 极差 with decreasing rank scores (s0 best). */
function region(sink, name, n, worstN, mk = {}) {
  const grades = [], scores = []
  for (let i = 0; i < n; i++) {
    const id = `${name}-${String(i).padStart(2, '0')}`
    const worst = i < worstN
    grades.push(grade(sink, id, worst ? '极差' : '合格', name))
    scores.push(score(id, worst ? [90 - i, 80 - i, 70 - i] : [95, 95, 95], mk[id] ?? []))
  }
  return { grades, scores }
}

describe('engine · worst-ratio exemption', () => {
  test('share above 20%: floor(20% x region size) worst stations stay worst, the ones ranked above them (on-time + severe + complaint score) become 合格', () => {
    const sink = makeSink()
    const { grades, scores } = region(sink, 'R1', 10, 4)
    const r = applyWorstRatioExemption(gz, grades, scores, [], sink)
    assert.deepEqual(r.grades.slice(0, 4).map(g => g.grade), ['合格', '合格', '极差', '极差'])
    assert.deepEqual(r.applied, ['override_worst_ratio_exemption'])
    assert.equal(grades[0].grade, '极差', 'inputs are not mutated')
    const t = sink.get('R1-00/grade/grade_monthly')
    assert.deepEqual(t.overrides, ['override_worst_ratio_exemption'])
    assert.ok(t.decisionKeys.includes('worst-ratio-equal'))
    assert.equal(t.value, '合格')
    const o = sink.get('R1-00/override/override_worst_ratio_exemption')
    assert.equal(o.kind, 'override')
    assert.ok(o.inputs.some(i => i.name === '名额' && i.value === 2))
  })

  test('the scheme example of 5.6: 20 stations, 6 worst, the top 2 are exempt and the last 4 stay worst', () => {
    const sink = makeSink()
    const { grades, scores } = region(sink, 'R1', 20, 6)
    const r = applyWorstRatioExemption(gz, grades, scores, [], sink)
    assert.deepEqual(r.grades.slice(0, 6).map(g => g.grade), ['合格', '合格', '极差', '极差', '极差', '极差'])
    assert.ok(sink.get('R1-00/override/override_worst_ratio_exemption').inputs.some(i => i.name === '名额' && i.value === 2))
  })

  test('exactly 20% does not trigger (decision worst-ratio-equal) and is recorded', () => {
    const sink = makeSink()
    const { grades, scores } = region(sink, 'R1', 10, 2)
    const r = applyWorstRatioExemption(gz, grades, scores, [], sink)
    assert.deepEqual(r.grades.map(g => g.grade), grades.map(g => g.grade))
    assert.deepEqual(r.applied, [])
    assert.match(r.skipped[0].reason, /worst-ratio-equal/)
  })

  test('below 20%: nothing', () => {
    const sink = makeSink()
    const { grades, scores } = region(sink, 'R1', 10, 1)
    const r = applyWorstRatioExemption(gz, grades, scores, [], sink)
    assert.deepEqual(r.grades.map(g => g.grade), grades.map(g => g.grade))
    assert.deepEqual(r.skipped, [])
  })

  test('regions are judged separately', () => {
    const sink = makeSink()
    const a = region(sink, 'R1', 10, 4), b = region(sink, 'R2', 10, 1)
    const r = applyWorstRatioExemption(gz, [...a.grades, ...b.grades], [...a.scores, ...b.scores], [], sink)
    assert.equal(r.grades.filter(g => g.grade === '极差').length, 2 + 1, 'R1: 4 worst, 2 exempt; R2 untouched')
    assert.equal(r.grades.find(g => g.station === 'R2-00').grade, '极差')
  })

  test('violation downgrade is never exempt, even with the best score (override_violation_no_exemption)', () => {
    const sink = makeSink()
    const { grades, scores } = region(sink, 'R1', 10, 4, { 'R1-00': [{ rule: 'score_brush_orders', steps: 'to_worst' }] })
    grades[0].baseGrade = '合格' // fell to worst through the downgrade
    const r = applyWorstRatioExemption(gz, grades, scores, [], sink)
    assert.equal(r.grades[0].grade, '极差')
    assert.deepEqual(r.grades.slice(1, 4).map(g => g.grade), ['合格', '合格', '极差'], 'the next two take the places')
  })

  test('a violator that was already worst by score is not exempt either (interpretation violator-never-exempt)', () => {
    const sink = makeSink()
    const { grades, scores } = region(sink, 'R1', 10, 4, { 'R1-00': [{ rule: 'score_brush_orders', steps: 1 }] })
    const r = applyWorstRatioExemption(gz, grades, scores, [], sink)
    assert.equal(r.grades[0].grade, '极差')
    assert.deepEqual(r.grades.slice(1, 4).map(g => g.grade), ['合格', '合格', '极差'], 'the exempt places go to the next ones')
  })

  test('stations missing one of the three scores cannot be ranked and stay worst', () => {
    const sink = makeSink()
    const { grades, scores } = region(sink, 'R1', 10, 4)
    scores[0].items[0].score.value = null
    const r = applyWorstRatioExemption(gz, grades, scores, [], sink)
    assert.equal(r.grades[0].grade, '极差')
    assert.deepEqual(r.grades.slice(1, 4).map(g => g.grade), ['合格', '合格', '极差'])
  })

  test('region falls back to station.group when the grade has none', () => {
    const sink = makeSink()
    const { grades, scores } = region(sink, 'R1', 10, 4)
    const stations = grades.map(g => ({ id: g.station, group: { 排名区域: 'X' }, measures: {} }))
    const bare = grades.map(g => ({ ...g, region: undefined }))
    const r = applyWorstRatioExemption(gz, bare, scores, stations, sink)
    assert.equal(r.grades.filter(g => g.grade === '合格').length, 6 + 2)
  })
})

describe('engine · consecutive downgrade', () => {
  const both = (brush, fake) => [{ rule: 'score_brush_orders', steps: brush }, { rule: 'score_fake_supplement', steps: fake }]
  const run = (base, adjust, current = base) => {
    const sink = makeSink()
    const g = grade(sink, 'a', current, 'R1', base)
    const r = applyConsecutiveDowngrade(gz, [g], [score('a', [1, 1, 1], adjust)], sink)
    return { g: r.grades[0], r, sink }
  }

  test('brush and fake supplement both triggered: one step each, two steps in all (decision consecutive-downgrade)', () => {
    assert.equal(run('优秀', both(1, 1)).g.grade, '合格')
    assert.equal(run('良好', both(1, 1)).g.grade, '极差')
    assert.equal(run('合格', both(1, 1)).g.grade, '极差', 'never below the worst grade')
  })

  test('"to worst" goes straight down whatever the order', () => {
    assert.equal(run('优秀', both('to_worst', 1)).g.grade, '极差')
    assert.equal(run('优秀', both(1, 'to_worst')).g.grade, '极差')
  })

  test('idempotent with a grade that gradeStations already stepped', () => {
    const r = run('优秀', both(1, 1), '合格')
    assert.equal(r.g.grade, '合格')
    assert.equal(r.g.steps, -2)
  })

  test('only one item triggered, or none: the grade is left to gradeStations', () => {
    assert.equal(run('优秀', [{ rule: 'score_brush_orders', steps: 1 }], '良好').g.grade, '良好')
    assert.equal(run('优秀', [], '优秀').g.grade, '优秀')
    assert.deepEqual(run('优秀', [{ rule: 'score_brush_orders', steps: 1 }]).r.applied, [])
  })

  test('applied: trace carries the override and decision key', () => {
    const { r, sink } = run('优秀', both(1, 1))
    assert.deepEqual(r.applied, ['override_consecutive_downgrade'])
    assert.deepEqual(sink.get('a/grade/grade_monthly').overrides, ['override_consecutive_downgrade'])
    assert.ok(sink.get('a/grade/grade_monthly').decisionKeys.includes('consecutive-downgrade'))
    assert.ok(sink.get('a/override/override_consecutive_downgrade'))
  })

  test('triggered items are read from the score items when gradeAdjust is absent', () => {
    const sink = makeSink()
    const sc = score('a', [1, 1, 1], both(1, 1))
    delete sc.gradeAdjust
    const r = applyConsecutiveDowngrade(gz, [grade(sink, 'a', '合格', 'R1', '优秀')], [sc], sink)
    assert.equal(r.grades[0].grade, '合格')
  })
})

describe('engine · approved grade', () => {
  test('replaces the grade; unknown names are skipped; without an approval nothing changes', () => {
    const sink = makeSink()
    const g = [grade(sink, 'a', '极差'), grade(sink, 'b', '极差'), grade(sink, 'c', '极差')]
    const sc = [{ ...score('a', [1, 1, 1]), approvedGrade: '合格' }, { ...score('b', [1, 1, 1]), approvedGrade: '不存在' }, score('c', [1, 1, 1])]
    const r = applyApprovedGrades(gz, g, sc, sink)
    assert.deepEqual(r.grades.map(x => x.grade), ['合格', '极差', '极差'])
    assert.equal(r.skipped.length, 1)
    assert.deepEqual(r.applied, ['override_approved_adjustment'])
    assert.deepEqual(sink.get('a/grade/grade_monthly').overrides, ['override_approved_adjustment'])
  })
})
