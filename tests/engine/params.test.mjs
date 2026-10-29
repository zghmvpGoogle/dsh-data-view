// Scheme parameters without built-in defaults (engine/src/params.ts): a library that lacks one stops the run with
// MissingParamError naming the object and the field; the day counts come from the library, not the code.
// Figures are 样例数据 (engine/fixtures/sample-city.json), not a real assessment.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { runCity } from '../../engine/src/index.ts'
import { MissingParamError } from '../../engine/src/params.ts'
import { gz, ROOT } from './score-helpers.mjs'

const sample = JSON.parse(readFileSync(join(ROOT, 'engine/fixtures/sample-city.json'), 'utf8'))
const KINDS = ['scoringRules', 'gradeRules', 'payoutRules', 'overrides']

/** The 广州 library with `edit(object)` applied to object `id`. */
function libWith(id, edit) {
  const lib = structuredClone(gz)
  const object = KINDS.flatMap(kind => lib[kind]).find(o => o.id === id)
  assert.ok(object, id)
  edit(object)
  return lib
}

/** The sample city with `station` (G12 is the sample's new station; G01 is a worst one) opened `days` days ago. */
function cityWithNewStation(days, station = 'G12') {
  const input = structuredClone(sample)
  const st = input.stations.find(s => s.id === station)
  st.facts = { ...st.facts, newStationDays: days }
  return input
}

const unset = (path) => object => {
  const keys = path.split('.')
  const holder = keys.slice(0, -1).reduce((node, key) => node[key], object)
  delete holder[keys.at(-1)]
}

describe('engine · scheme parameters', () => {
  // read on every run of the sample city: deleting one must stop the run, never fall back to a number in the code
  const REQUIRED = [
    ['payout_bonus_pool', 'machine.params.perUnit'],
    ['payout_bonus_pool', 'machine.weight'],
    ['payout_allocation', 'machine.params.multiples'],
    ['payout_penalty', 'machine.params.frontRate'],
    ['payout_penalty', 'machine.params.grade'],
    ['grade_monthly', 'machine.params.rankShare'],
    ['grade_monthly', 'machine.params.below'],
    ['override_worst_ratio_exemption', 'change.cut'],
    ['override_new_station_exam_exemption', 'change.withinDays'],
    ['override_new_station_exam_exemption', 'change.firstDayOrdersOver'],
    ['override_weight_migration', 'change.newStationDaysUnder'],
    ['override_new_station_no_penalty', 'change.withinDays'],
    ['override_new_station_7day_independent', 'change.days'],
  ]
  for (const [id, path] of REQUIRED) {
    test(`without ${id}.${path} the run stops with MissingParamError`, () => {
      assert.throws(() => runCity(libWith(id, unset(path)), structuredClone(sample)), error => {
        assert.ok(error instanceof MissingParamError, String(error))
        assert.equal(error.object, id)
        assert.equal(error.path, path)
        assert.match(error.message, new RegExp(`缺少方案参数 ${id}\\.${path.replaceAll('.', '\\.')}`))
        return true
      })
    })
  }

  test('a parameter of the wrong type is refused too', () => {
    const lib = libWith('payout_bonus_pool', rule => { rule.machine.params.perUnit = '0.3' })
    assert.throws(() => runCity(lib, structuredClone(sample)), /payout_bonus_pool\.machine\.params\.perUnit（需要数/)
  })

  test('the exemption window is change.withinDays: a station opened 18 days ago is exempt at 21 days, not at 14', () => {
    const at = days => runCity(libWith('override_new_station_exam_exemption', o => { o.change.withinDays = days }), cityWithNewStation(18)).scores.find(s => s.station === 'G12')
    const fourteen = at(14)
    const twentyOne = at(21)
    assert.ok(!fourteen.appliedOverrides.includes('override_new_station_exam_exemption'))
    assert.ok(twentyOne.appliedOverrides.includes('override_new_station_exam_exemption'))
    assert.notEqual(twentyOne.total.value, fourteen.total.value)
    const exempt = twentyOne.items.filter(i => /新开站免考/.test(i.score.missing?.detail ?? ''))
    assert.ok(exempt.length > 0)
    assert.ok(exempt.every(i => i.score.missing.kind === 'not-assessed' && /首日（订单量大于 50 单）起第 18 天，21 天内不考核/.test(i.score.missing.detail)), JSON.stringify(exempt.map(i => i.score)))
    assert.ok(!fourteen.items.some(i => /新开站免考/.test(i.score.missing?.detail ?? '')))
  })

  test('the no-penalty window is change.withinDays of override_new_station_no_penalty; without the override nothing is waived', () => {
    // G01 stays worst as a new station; opened 20 days ago it pays the rank penalty under the scheme's 15 days, not under 30
    const g01 = (lib, days) => {
      const result = runCity(lib, cityWithNewStation(days, 'G01'))
      assert.equal(result.grades.find(g => g.station === 'G01').grade, '极差')
      return result.payout.stations.find(s => s.station === 'G01')
    }
    assert.ok(g01(structuredClone(gz), 20).penalty > 0)
    assert.equal(g01(libWith('override_new_station_no_penalty', o => { o.change.withinDays = 30 }), 20).penalty, 0)
    assert.equal(g01(structuredClone(gz), 10).penalty, 0)
    const without = structuredClone(gz)
    without.overrides = without.overrides.filter(o => o.id !== 'override_new_station_no_penalty')
    assert.ok(g01(without, 10).penalty > 0, 'no override, no waiver: the days alone do not exempt')
  })
})
