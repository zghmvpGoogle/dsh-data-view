// What-if scoring on the sample city: empty edit, bonus-pool conservation, monotone improvement, next-grade round trip.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { nextGrade, simulate } from '../../engine/src/index.ts'
import { ROOT, gz } from './score-helpers.mjs'

const city = JSON.parse(readFileSync(join(ROOT, 'engine/fixtures/sample-city.json'), 'utf8'))
const cents = n => Math.round(n * 100)

function assertPool(result, label) {
  const pool = cents(result.payout.pool.value)
  const bonus = result.payout.stations.reduce((sum, p) => sum + cents(p.bonus), 0)
  const undistributed = cents(result.payout.undistributed ?? 0)
  assert.equal(bonus + undistributed, pool, `${label}: 奖金分配 ${bonus} + 未分配 ${undistributed} ≠ 奖金包 ${pool}`)
  assert.equal(undistributed, 0, `${label}: 样例城市奖金包应分完`)
  assert.equal(bonus, pool, `${label}: 各级分配之和应等于奖金包`)
}

describe('simulate · sample city', () => {
  test('empty changes leave every station and the pool untouched, and do not mutate the input', () => {
    const fresh = JSON.parse(readFileSync(join(ROOT, 'engine/fixtures/sample-city.json'), 'utf8'))
    const out = simulate(gz, city, [])
    assert.equal(out.changed.length, 0)
    assert.equal(out.pool.before, out.pool.after)
    assert.deepEqual(out.scenario.scores.map(s => [s.station, s.total.value]), out.baseline.scores.map(s => [s.station, s.total.value]))
    assert.deepEqual(out.scenario.grades.map(g => [g.station, g.grade]), out.baseline.grades.map(g => [g.station, g.grade]))
    assertPool(out.baseline, '基线')
    assertPool(out.scenario, '空场景')
    assert.deepEqual(city, fresh)
  })

  test('improving a higher-is-better metric does not lower that station total; the pool still adds up', () => {
    const station = city.stations.find(s => s.id === 'G01')
    const before = station.measures.late_delivery_orders
    assert.ok(before > 0)
    const out = simulate(gz, city, [{ station: 'G01', measure: 'late_delivery_orders', value: Math.floor(before * 0.8) }])
    const row = out.changed.find(c => c.station === 'G01')
    assert.ok(row, '被改的站点要列出')
    assert.ok(row.total.after >= row.total.before - 1e-9, `${row.total.before} → ${row.total.after}`)
    assert.ok(row.total.delta > 0, '准时率变好，总分应上升')
    assert.equal(row.grade.before, '极差')
    assertPool(out.scenario, '改善后')
    assert.equal(city.stations.find(s => s.id === 'G01').measures.late_delivery_orders, before, '输入不被改写')
    for (const other of out.changed) {
      const moved = other.grade.before !== other.grade.after
        || (other.total.delta != null && Math.abs(other.total.delta) > 1e-6)
        || other.bonus.delta !== 0
        || other.penalty.delta !== 0
      assert.ok(moved || other.station === 'G01', `${other.station} 没有变化却被列出`)
    }
  })

  test('a metric override is rejected: the input has no metric values, only measures', () => {
    assert.throws(
      () => simulate(gz, city, [{ station: 'G01', metric: 'delivery_on_time_rate', value: 1 }]),
      /只支持改度量/,
    )
  })
})

describe('nextGrade · sample city', () => {
  test('the returned measure, plugged back in, reaches gradeAfter; one precision step worse does not', () => {
    const found = nextGrade(gz, city, 'G07', '复合严重超时率')
    assert.equal(found.reachable, true, found.note)
    assert.equal(found.gradeBefore, '合格')
    assert.ok(found.gradeAfter && found.gradeAfter !== found.gradeBefore, found.note)
    assert.equal(found.measure, 'severe_late_8_30_orders')
    assert.ok(found.to < found.from, '越小越好，应减少分子度量')
    assert.match(found.note, /分子/)
    assert.match(found.note, /取整/)
    assert.equal(found.step, 1, '订单数按整数给出')
    assert.ok(Number.isInteger(found.to))

    const hit = simulate(gz, city, [{ station: 'G07', measure: found.measure, value: found.to }])
    assert.equal(hit.scenario.grades.find(g => g.station === 'G07').grade, found.gradeAfter)
    assert.equal(hit.changed.find(c => c.station === 'G07').grade.after, found.gradeAfter)
    assertPool(hit.scenario, '升档后')

    const worse = found.to + found.step
    const miss = simulate(gz, city, [{ station: 'G07', measure: found.measure, value: worse }])
    assert.notEqual(miss.scenario.grades.find(g => g.station === 'G07').grade, found.gradeAfter)
  })

  test('a higher-is-better item raises the numerator, and the boundary is sharp', () => {
    const found = nextGrade(gz, city, 'G04', 'A类骑手人效')
    assert.equal(found.reachable, true, found.note)
    assert.equal(found.gradeBefore, '合格')
    assert.equal(found.gradeAfter, '良好')
    assert.ok(found.to > found.from, found.note)
    assert.match(found.note, /分子/)
    const hit = simulate(gz, city, [{ station: 'G04', measure: found.measure, value: found.to }])
    assert.equal(hit.scenario.grades.find(g => g.station === 'G04').grade, '良好')
    const worse = found.to - found.step
    const miss = simulate(gz, city, [{ station: 'G04', measure: found.measure, value: worse }])
    assert.notEqual(miss.scenario.grades.find(g => g.station === 'G04').grade, '良好')
  })

  test('already the top grade is not reachable', () => {
    const found = nextGrade(gz, city, 'G02', '配送准时率')
    assert.equal(found.reachable, false)
    assert.equal(found.gradeBefore, '优秀')
    assert.match(found.note, /已是最高级/)
    assert.equal(found.to, null)
  })

  test('a station with no total is not assessed', () => {
    const found = nextGrade(gz, city, 'G20', 'score_delivery_on_time_rate')
    assert.equal(found.reachable, false)
    assert.match(found.note, /不参评/)
  })
})
