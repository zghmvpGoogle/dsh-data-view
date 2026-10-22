// Station loss analysis: invariant, sort, exemptions, and a hand-checked region median.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { diagnose, runCity } from '../../engine/src/index.ts'
import { ROOT, gz } from './score-helpers.mjs'

const city = JSON.parse(readFileSync(join(ROOT, 'engine/fixtures/sample-city.json'), 'utf8'))
const result = runCity(gz, city)
const EPS = 1e-6

function sumLost(d) {
  return d.items.reduce((sum, item) => sum + item.lost, 0)
}

function assertClosed(d, label) {
  if (d.total == null || d.adjustment == null) {
    assert.equal(d.gap, null, `${label} null total should not invent a gap number`)
    assert.ok(d.gapReason, `${label} null total needs gapReason`)
    return
  }
  const rhs = d.fullMark - d.total + d.adjustment
  assert.ok(Math.abs(sumLost(d) - rhs) < EPS, `${label} Σlost ${sumLost(d)} vs ${rhs} (${d.gapReason ?? ''})`)
  assert.ok(Math.abs(d.gap) < EPS, `${label} gap ${d.gap}`)
  assert.equal(d.gapReason, undefined, label)
}

describe('diagnose · sample city', () => {
  test('G01: invariant, sort, complaint loss is 20 × (100 − 40) ÷ 100 = 12, exempt item lost 0', () => {
    const d = diagnose(result, 'G01')
    assert.equal(d.station, 'G01')
    assert.equal(d.fullMark, 100)
    assert.equal(d.grade, '极差')
    assert.equal(d.region, '广州-A')
    assert.ok(Math.abs(d.total - 66.77058823529411) < 1e-9)
    assertClosed(d, 'G01')
    for (let i = 1; i < d.items.length; i++) assert.ok(d.items[i - 1].lost >= d.items[i].lost)
    const complaint = d.items.find(item => item.rule === 'score_main_effort_complaint_rate')
    assert.equal(complaint.weight, 20)
    assert.equal(complaint.score, 40)
    assert.equal(complaint.lost, 12)
    assert.equal(complaint.traceId, 'G01/score/score_main_effort_complaint_rate')
    assert.ok(result.traces[complaint.traceId])
    const promo = d.items.find(item => item.rule === 'score_ground_promotion')
    assert.equal(promo.assessed, false)
    assert.equal(promo.lost, 0)
    assert.match(promo.reason, /试点|不考核|不参评/)
    // adjustment is total − Σ(score × weight ÷ 100), not a hidden clamp
    let contrib = 0
    for (const item of d.items) {
      if (item.assessed && item.weight != null && item.score != null) contrib += item.score * item.weight / 100
    }
    assert.ok(Math.abs(d.adjustment - (d.total - contrib)) < 1e-9)
    assert.ok(Math.abs(d.adjustment - (-7.5)) < 1e-9)
  })

  test('G12: new-station exemption lost 0 with a reason; loss uses the redistributed weight', () => {
    const d = diagnose(result, 'G12')
    assertClosed(d, 'G12')
    const cap = d.items.find(item => item.rule === 'score_schedule_capacity_rate')
    assert.equal(cap.assessed, false)
    assert.equal(cap.lost, 0)
    assert.equal(cap.weight, 0)
    assert.match(cap.reason, /免考/)
    const duration = d.items.find(item => item.rule === 'score_delivery_duration_2_1km')
    assert.ok(duration.weight > 10, 'exemption redistributes weight onto the items that remain')
    assert.ok(Math.abs(duration.lost - duration.weight * (100 - duration.score) / 100) < 1e-9)
    assert.ok(duration.overrides.some(o => o.id === 'override_new_station_exam_exemption' && /免考|新开站/.test(o.note)))
  })

  test('G01 配送准时率 region median and best match a hand sort of 广州-A', () => {
    const rule = 'score_delivery_on_time_rate'
    const peers = result.grades.filter(g => g.region === '广州-A').map(g => g.station)
    assert.deepEqual(peers, ['G01', 'G03', 'G09', 'G15', 'G19'])
    const scores = peers.map(id => {
      const item = result.scores.find(s => s.station === id).items.find(i => i.rule === rule)
      assert.equal(item.assessed, true)
      assert.equal(typeof item.score.value, 'number')
      return item.score.value
    }).sort((a, b) => a - b)
    // five stations, odd count: the middle of the sorted scores. G01's own 80 is the lowest, not the median.
    assert.equal(scores.length, 5)
    assert.equal(scores[0], 80)
    const handMedian = scores[2]
    const handBest = scores[4]
    const item = diagnose(result, 'G01').items.find(row => row.rule === rule)
    assert.equal(item.regionMedian, handMedian)
    assert.equal(item.regionBest, handBest)
    assert.ok(item.regionMedian > item.score)
    const cityScores = result.scores.map(s => s.items.find(i => i.rule === rule)).filter(i => i.assessed && typeof i.score.value === 'number').map(i => i.score.value).sort((a, b) => a - b)
    const mid = cityScores.length >> 1
    const cityMedian = cityScores.length % 2 ? cityScores[mid] : (cityScores[mid - 1] + cityScores[mid]) / 2
    assert.equal(item.cityMedian, cityMedian)
  })

  test('G20 has no region in the result, so only city figures; the missing item loses 0 and the gap is stated', () => {
    const d = diagnose(result, 'G20')
    assert.equal(d.total, null)
    assert.equal(d.region, null)
    assert.equal(d.gap, null)
    assert.match(d.gapReason, /总分缺失/)
    assert.match(d.gapReason, /配送准时率/)
    const ontime = d.items.find(item => item.rule === 'score_delivery_on_time_rate')
    assert.equal(ontime.assessed, true)
    assert.equal(ontime.score, null)
    assert.equal(ontime.lost, 0)
    assert.equal(ontime.regionMedian, null)
    assert.equal(ontime.regionBest, null)
    assert.equal(typeof ontime.cityMedian, 'number')
    assert.match(ontime.reason, /不可计算|缺少/)
  })

  test('every sample station closes, or says why the total is missing', () => {
    for (const station of city.stations) assertClosed(diagnose(result, station.id), station.id)
  })

  test('a weight sum other than 100 is a gap, not folded into lost or adjustment', () => {
    const trace = { id: 'S/score/r', kind: 'score', object: 'r', inputs: [], rule: '', overrides: [], decisionKeys: [], value: 50 }
    const built = {
      versionId: 'gap',
      scores: [{
        station: 'S', items: [{
          rule: 'r', item: '项', category: 'weight', weight: 80, effectiveWeight: 80, assessed: true,
          metric: { value: 1, trace: 'S/metric/m' }, score: { value: 50, trace: 'S/score/r' },
        }],
        weighted: { value: 40, trace: 'S/total/w' }, adjust: { value: 0, trace: 'S/total/a' },
        total: { value: 40, trace: 'S/total/aggregation_total' }, gradeSteps: 0, appliedOverrides: [],
      }],
      grades: [{ station: 'S', grade: '合格', baseGrade: '合格', line: null, rankPosition: null, region: 'R', trace: 'S/grade/g' }],
      payout: { pool: { value: 0, trace: 'p' }, stations: [], penaltyIntoPool: 0 },
      traces: { 'S/score/r': trace },
      skipped: [],
    }
    const d = diagnose(built, 'S')
    assert.equal(d.items[0].lost, 40)
    assert.equal(d.adjustment, 0)
    // Σ lost 40, fullMark − total + adjustment = 60, residual −20 = scored weight − full mark
    assert.equal(d.gap, -20)
    assert.match(d.gapReason, /80/)
    assert.match(d.gapReason, /差额/)
  })

  test('an excluded station is 整体不参评, not a zero total', () => {
    const built = {
      versionId: 'ex', scores: [], grades: [],
      payout: { pool: { value: 0, trace: 'p' }, stations: [], penaltyIntoPool: 0 },
      traces: {}, skipped: [],
      excluded: [{ station: 'T', override: 'override_test_sites_excluded', reason: '测试站点不参加本方案', decisionKeys: [], trace: 'T/override/override_test_sites_excluded' }],
    }
    const d = diagnose(built, 'T')
    assert.equal(d.total, null)
    assert.equal(d.items.length, 0)
    assert.equal(d.gap, null)
    assert.match(d.gapReason, /整体不参评/)
    assert.equal(d.traceId, 'T/override/override_test_sites_excluded')
    assert.throws(() => diagnose(built, 'nope'), /没有站点/)
  })
})
