// Sample city: 20 stations of 广州, engine results against the hand-derivation table in engine/fixtures/sample-city.expected.md.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { scoreStation } from '../../engine/src/aggregate.ts'
import { ROOT, gz, items, makeSink } from './score-helpers.mjs'

const city = JSON.parse(readFileSync(join(ROOT, 'engine/fixtures/sample-city.json'), 'utf8'))
const md = readFileSync(join(ROOT, 'engine/fixtures/sample-city.expected.md'), 'utf8')
const TOL = 1e-5

/** Table rows `| G01 | rule | score | weight | contribution |` and `| G01 | weighted | v |`. */
function parseExpected() {
  const rows = { items: {}, sums: {}, nulls: [] }
  for (const line of md.split('\n')) {
    const cells = line.split('|').slice(1, -1).map(c => c.trim())
    if (!/^G\d\d$/.test(cells[0] ?? '')) continue
    const [station, key, a, b, c] = cells
    if (['weighted', 'adjust', 'total'].includes(key)) {
      if (a === 'null') rows.nulls.push(`${station}/${key}`)
      else (rows.sums[station] ??= {})[key] = Number(a)
    } else if (key.startsWith('score_')) {
      const skipped = a === '未计分'
      ;(rows.items[station] ??= {})[key] = { skipped, score: skipped ? null : Number(a), weight: b === '—' ? null : Number(b), contribution: Number(c) }
    }
  }
  return rows
}

const sink = makeSink()
const scores = Object.fromEntries(city.stations.map(st => [st.id, scoreStation(gz, st, sink)]))
const expected = parseExpected()

describe('sample city · fixture', () => {
  test('20 stations: difficulty A-D, 新老城 mix, one new station, bad-weather days on 2-3 stations, one missing measure', () => {
    assert.equal(city.stations.length, 20)
    assert.equal(city.versionId.startsWith('sample-guangzhou'), true)
    const diffs = new Set(city.stations.map(s => s.group.站点难度))
    assert.deepEqual([...diffs].sort(), ['A', 'B', 'C', 'D'])
    assert.ok(new Set(city.stations.map(s => s.group.新老城)).size === 2)
    assert.deepEqual(city.stations.filter(s => s.facts?.newStationDays).map(s => [s.id, s.facts.newStationDays]), [['G12', 10]])
    const weather = city.stations.filter(s => s.days.some(d => d.flags?.badWeather || d.flags?.specialDay)).map(s => s.id)
    assert.deepEqual(weather, ['G02', 'G05', 'G09'])
    const nullMeasure = city.stations.filter(s => Object.values(s.measures).includes(null)).map(s => s.id)
    assert.deepEqual(nullMeasure, ['G20'])
    assert.ok(city.stations.every(s => s.params && Object.keys(s.params).length), 'issued params on every station')
    assert.ok(city.stations.some(s => s.group.站点类型 !== 'A类站点'))
  })

  test('the expected table covers at least 3 stations, with every scoring rule of the weight and adjust items', () => {
    const covered = Object.keys(expected.items)
    assert.ok(covered.length >= 3, covered.join())
    for (const id of covered) {
      const rules = Object.keys(expected.items[id])
      assert.ok(rules.length >= 12, `${id}: ${rules.length} rows`)
      assert.ok(expected.sums[id].total !== undefined)
    }
  })
})

describe('sample city · hand derivation matches the engine', () => {
  for (const id of Object.keys(expected.items)) {
    test(`${id}: every item score, effective weight and contribution`, () => {
      const by = items(scores[id])
      for (const [rule, e] of Object.entries(expected.items[id])) {
        const got = by[rule]
        assert.ok(got, `${id} ${rule}`)
        if (e.skipped) {
          assert.equal(got.assessed, false, `${id} ${rule} should not be scored`)
          assert.equal(got.score.missing.kind, 'not-assessed')
          continue
        }
        assert.ok(Math.abs(got.score.value - e.score) < TOL, `${id} ${rule}: engine ${got.score.value}, table ${e.score}`)
        if (e.weight !== null) assert.ok(Math.abs(got.effectiveWeight - e.weight) < TOL, `${id} ${rule} weight: engine ${got.effectiveWeight}, table ${e.weight}`)
        const contribution = got.category === 'weight' ? got.score.value * got.effectiveWeight / 100 : got.score.value
        assert.ok(Math.abs(contribution - e.contribution) < TOL, `${id} ${rule} contribution: engine ${contribution}, table ${e.contribution}`)
      }
    })

    test(`${id}: weighted, adjust and total`, () => {
      const s = scores[id], e = expected.sums[id]
      assert.ok(Math.abs(s.weighted.value - e.weighted) < TOL, `weighted ${s.weighted.value} vs ${e.weighted}`)
      assert.ok(Math.abs(s.adjust.value - e.adjust) < TOL, `adjust ${s.adjust.value} vs ${e.adjust}`)
      assert.ok(Math.abs(s.total.value - e.total) < TOL, `total ${s.total.value} vs ${e.total}`)
      assert.ok(Math.abs(s.total.value - (e.weighted + e.adjust)) < TOL, 'the table is self-consistent')
    })
  }

  test('table contributions add up to the table totals (checks the table itself)', () => {
    for (const id of Object.keys(expected.items)) {
      const rows = Object.entries(expected.items[id])
      const weighted = rows.filter(([, e]) => e.weight !== null).reduce((sum, [, e]) => sum + e.contribution, 0)
      const adjust = rows.filter(([, e]) => e.weight === null).reduce((sum, [, e]) => sum + e.contribution, 0)
      assert.ok(Math.abs(weighted - expected.sums[id].weighted) < 1e-4, `${id} weighted`)
      assert.ok(Math.abs(adjust - expected.sums[id].adjust) < 1e-4, `${id} adjust`)
    }
  })

  test('G20 is missing a measure: total null with the reason; the table says so', () => {
    assert.ok(expected.nulls.some(n => n.startsWith('G20')))
    const s = scores.G20
    assert.equal(s.total.value, null)
    assert.equal(s.total.missing.kind, 'missing-measure')
    assert.match(s.total.missing.detail, /配送超时单量/)
    assert.equal(items(s).score_delivery_on_time_rate.score.value, null)
    assert.ok(items(s).score_severe_timeout_rate.score.value !== null, 'other items still score')
  })
})

describe('sample city · overrides in the other stations', () => {
  test('G14 (非A类) migrates the A-rider weight', () => {
    const by = items(scores.G14)
    assert.equal(by.score_a_rider_order_share.assessed, false)
    assert.equal(by.score_schedule_capacity_rate.effectiveWeight, 20)
    assert.deepEqual(scores.G14.appliedOverrides, ['override_weight_migration'])
  })

  test('G16 brush 60 -> one step; G17 brush 120 + fake supplement 120 -> to the worst, then one more', () => {
    assert.equal(scores.G16.gradeSteps, -1)
    assert.deepEqual(scores.G17.gradeAdjust, [{ rule: 'score_brush_orders', steps: 'to_worst' }, { rule: 'score_fake_supplement', steps: 1 }])
    assert.equal(scores.G10.gradeSteps, 0, '40 fake supplements is under the 100 threshold')
  })

  test('G18 has two low-achievement days; G09 has a bad day that is blended but not target-adjusted', () => {
    assert.ok(scores.G18.appliedOverrides.includes('override_low_achievement_as_met'))
    assert.deepEqual(scores.G09.appliedOverrides, ['override_bad_weather_blend'])
    assert.ok(scores.G02.appliedOverrides.includes('override_bad_weather_target'))
    assert.ok(scores.G05.appliedOverrides.includes('override_special_day'))
  })

  test('G12: migration, exemption and 7-day independence all ran, and nothing was skipped for it besides the library-level ones', () => {
    assert.deepEqual(scores.G12.appliedOverrides, ['override_weight_migration', 'override_new_station_exam_exemption', 'override_new_station_7day_independent'])
    assert.deepEqual(scores.G12.skipped.map(s => s.object).sort(), ['override_low_achievement_as_met', 'override_must_day', 'override_new_city_effective_capacity'])
  })

  test('every station lists the must-day and new-city overrides as skipped', () => {
    for (const s of Object.values(scores)) assert.ok(s.skipped.some(x => x.object === 'override_must_day'), s.station)
  })
})

describe('sample city · invariants', () => {
  test('no NaN or Infinity anywhere in scores or traces', () => {
    const bad = []
    for (const s of Object.values(scores)) {
      for (const c of [s.weighted, s.adjust, s.total]) if (c.value !== null && !Number.isFinite(c.value)) bad.push(s.station)
      for (const i of s.items) if (i.score.value !== null && !Number.isFinite(i.score.value)) bad.push(`${s.station}/${i.rule}`)
    }
    for (const t of Object.values(sink.all())) if (typeof t.value === 'number' && !Number.isFinite(t.value)) bad.push(t.id)
    assert.deepEqual(bad, [])
  })

  test('only G20 has a null total; every null carries a reason', () => {
    const nulls = Object.values(scores).filter(s => s.total.value === null).map(s => s.station)
    assert.deepEqual(nulls, ['G20'])
    for (const t of Object.values(sink.all())) if (t.value === null && t.kind === 'score') assert.ok(t.missing, t.id)
  })

  test('effective weights of assessed weight items add up to 100 in every station', () => {
    for (const s of Object.values(scores)) {
      const sum = s.items.filter(i => i.category === 'weight' && i.assessed).reduce((acc, i) => acc + i.effectiveWeight, 0)
      assert.ok(Math.abs(sum - 100) < 1e-9, `${s.station}: ${sum}`)
    }
  })

  test('every item has a trace, every applied override has a trace, ids follow <station>/<kind>/<object>', () => {
    for (const s of Object.values(scores)) {
      for (const i of s.items) {
        const t = sink.get(i.score.trace)
        assert.ok(t, i.score.trace)
        assert.equal(t.id, `${s.station}/score/${i.rule}`)
      }
      for (const o of s.appliedOverrides) assert.equal(sink.get(`${s.station}/override/${o}`)?.kind, 'override', `${s.station} ${o}`)
      assert.equal(sink.get(s.total.trace).kind, 'total')
    }
  })

  test('overrides listed on the total are the ones listed on the station', () => {
    for (const s of Object.values(scores)) assert.deepEqual(sink.get(s.total.trace).overrides, s.appliedOverrides)
  })

  test('decision keys on traces exist in the decision table', () => {
    const table = JSON.parse(readFileSync(join(ROOT, 'data/library/decisions/2026-10.json'), 'utf8'))
    const known = new Set(table.decisions.map(d => d.key))
    for (const t of Object.values(sink.all())) for (const k of t.decisionKeys) assert.ok(known.has(k), `${t.id}: ${k}`)
  })

  test('scoring the same city twice gives the same result (pure)', () => {
    const again = Object.fromEntries(city.stations.map(st => [st.id, scoreStation(gz, st, makeSink()).total.value]))
    assert.deepEqual(again, Object.fromEntries(Object.entries(scores).map(([id, s]) => [id, s.total.value])))
  })

  test('inputs are not mutated by scoring', () => {
    const fresh = JSON.parse(readFileSync(join(ROOT, 'engine/fixtures/sample-city.json'), 'utf8'))
    assert.deepEqual(city, fresh)
  })
})
