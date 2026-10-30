// Scope clauses of the schemes that cover more than the usual station set:
//   上海  override_test_sites_excluded (decision test-sites-excluded): test sites take no part in scoring, grading, the bonus pool or penalties.
//   岳阳  override_new_city_effective_capacity.change.cities (decision effective-capacity-new-city-stations): stations of 湘潭 (on the new-city list)
//         get no total, because the scheme gives no scoring rule for the 有效运力 item the clause keeps.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { runCity } from '../../engine/src/index.ts'
import { OVERRIDE_OWNER, skippedOverrides } from '../../engine/src/overrides.ts'

const read = path => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'))
const sample = read('engine/fixtures/sample-city.json')
const gz = read('data/library/2026-10/广州/library.json')
const sh = read('data/library/2026-10/上海/library.json')
const yy = read('data/library/2026-10/岳阳/library.json')
const clone = x => structuredClone(x)

/** The sample stations re-labelled for another city's ranking regions. */
function cityInput(city, mutate = () => {}) {
  const input = clone(sample)
  input.versionId = `sample-${city}-2026-10`
  for (const st of input.stations) st.group['排名区域'] = st.group['排名区域'].replace('广州', city)
  mutate(input)
  return input
}
const orders = st => st.measures.completed_delivery_orders

describe('engine · 上海 test sites', () => {
  const input = cityInput('上海', i => {
    i.stations[0].group['站点类型'] = '测试站点'          // by group
    i.stations[4].facts = { ...i.stations[4].facts, testSite: true }  // by fact
  })
  const testIds = [input.stations[0].id, input.stations[4].id]
  const res = runCity(sh, clone(input))

  test('the library records the exclusion as a scope override with its decision', () => {
    const o = sh.overrides.find(x => x.id === 'override_test_sites_excluded')
    assert.ok(o)
    assert.equal(OVERRIDE_OWNER[o.kind], 'scope')
    assert.deepEqual(sh.overrides.filter(x => !OVERRIDE_OWNER[x.kind]).map(x => x.id), [])
    const issue = sh.validationIssues.find(i => i.resolution?.decisionKey === 'test-sites-excluded')
    assert.ok(issue.refs.includes(o.id))
    assert.equal(o.meta.confidence, 0.95)
  })

  test('test sites are in no score, grade or payout list', () => {
    for (const list of [res.scores.map(s => s.station), res.grades.map(g => g.station), res.payout.stations.map(p => p.station)]) {
      assert.equal(list.length, input.stations.length - 2)
      for (const id of testIds) assert.ok(!list.includes(id), id)
    }
  })

  test('their orders are not in the bonus pool: the pool equals the run without them', () => {
    const rest = input.stations.filter(st => !testIds.includes(st.id))
    const without = runCity(sh, { ...clone(input), stations: clone(rest) })
    assert.equal(res.payout.pool.value, without.payout.pool.value)
    assert.deepEqual(res.payout.stations.map(p => [p.station, p.net]), without.payout.stations.map(p => [p.station, p.net]))
    // the exclusion is real: counting them would raise the pool by 0.3 yuan per order
    const sumAll = input.stations.reduce((a, st) => a + orders(st), 0)
    const sumRest = rest.reduce((a, st) => a + orders(st), 0)
    assert.ok(sumAll > sumRest)
    assert.ok(res.payout.pool.value < 0.3 * sumAll)
  })

  test('each test site is recorded in skipped and excluded with the decision key, and has a trace', () => {
    assert.deepEqual(res.excluded.map(e => e.station), testIds)
    for (const id of testIds) {
      const skipped = res.skipped.find(s => s.object === `${id}/override_test_sites_excluded`)
      assert.ok(skipped, `${id} is in skipped`)
      assert.match(skipped.reason, /test-sites-excluded/)
      const trace = res.traces[`${id}/override/override_test_sites_excluded`]
      assert.deepEqual(trace.decisionKeys, ['test-sites-excluded'])
      assert.equal(trace.value, 'excluded')
    }
  })

  test('the other stations are unaffected, and a city without the override keeps its test sites', () => {
    const plain = runCity(sh, clone(cityInput('上海')))
    for (const s of res.scores) assert.equal(s.total.value, plain.scores.find(x => x.station === s.station).total.value)
    const other = runCity(gz, clone(cityInput('广州', i => { i.stations[0].group['站点类型'] = '测试站点' })))
    assert.equal(other.scores.length, sample.stations.length)
    assert.equal(other.excluded, undefined)
  })
})

describe('engine · 岳阳 new-city stations', () => {
  const input = cityInput('岳阳', i => {
    i.stations.forEach((st, k) => { st.group['城市'] = k === 1 ? '湘潭' : '岳阳' })
  })
  const res = runCity(yy, clone(input))
  const xt = input.stations[1].id

  test('the library names the cities the clause applies to, and the skip reason says so', () => {
    const o = yy.overrides.find(x => x.id === 'override_new_city_effective_capacity')
    assert.deepEqual(o.change.cities, ['湘潭'])
    assert.ok(!/本城市不在新城名单/.test(o.change.text))
    const reason = skippedOverrides(yy).find(s => s.object === o.id).reason
    assert.match(reason, /湘潭/)
    assert.doesNotMatch(reason, /本城市不在新城名单/)
    assert.deepEqual(yy.overrides.filter(x => !OVERRIDE_OWNER[x.kind]).map(x => x.id), [])
  })

  test('a 湘潭 station has no total: missing kind no-evaluator, the override and the decision key in the trace', () => {
    const score = res.scores.find(s => s.station === xt)
    assert.equal(score.total.value, null)
    assert.equal(score.total.missing.kind, 'no-evaluator')
    assert.match(score.total.missing.detail, /湘潭/)
    assert.ok(score.appliedOverrides.includes('override_new_city_effective_capacity'))
    const trace = res.traces[score.total.trace]
    assert.equal(trace.value, null)
    assert.equal(trace.missing.kind, 'no-evaluator')
    assert.ok(trace.decisionKeys.includes('effective-capacity-new-city-stations'))
    assert.ok(trace.overrides.includes('override_new_city_effective_capacity'))
    assert.ok(res.traces[`${xt}/override/override_new_city_effective_capacity`].decisionKeys.includes('effective-capacity-new-city-stations'))
  })

  test('the 湘潭 station is not graded or paid a bonus, but its orders stay in the pool', () => {
    const grade = res.grades.find(g => g.station === xt)
    assert.equal(grade.grade, null)
    assert.equal(res.payout.stations.find(p => p.station === xt).bonus, 0)
    const sumAll = input.stations.reduce((a, st) => a + orders(st), 0)
    const penalty = res.payout.penaltyIntoPool
    assert.equal(Math.round(res.payout.pool.value * 100), Math.round((0.3 * sumAll + penalty) * 100))
  })

  test('stations of the other cities are scored as before', () => {
    const plain = runCity(yy, clone(cityInput('岳阳')))
    for (const s of res.scores.filter(s => s.station !== xt)) {
      const before = plain.scores.find(x => x.station === s.station)
      assert.equal(s.total.value, before.total.value) // the sample's G20 lacks data in both runs; every other station keeps its total
      assert.equal(s.total.missing?.kind, before.total.missing?.kind)
      assert.ok(!s.appliedOverrides.includes('override_new_city_effective_capacity'))
    }
    // a station without a 城市 attribute is not a new-city station either
    assert.notEqual(plain.scores.find(s => s.station === xt).total.value, null)
    assert.equal(res.scores.filter(s => s.total.missing?.kind === 'no-evaluator').length, 1, 'only the 湘潭 station')
  })

  test('a library without change.cities (广州) never gates a station on its city', () => {
    const r = runCity(gz, clone(cityInput('广州', i => { i.stations[1].group['城市'] = '湘潭' })))
    assert.notEqual(r.scores[1].total.value, null)
  })
})
