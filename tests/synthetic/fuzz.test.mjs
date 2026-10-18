// Guangzhou fuzz and boundary runs. 合成数据，不是真实经营数据。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { runCity } from '../../engine/src/index.ts'
import { generateTruth, generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import {
  PERIOD,
  SEED,
  assertEngineInvariants,
  assertSameStations,
  assertSameTotals,
  assertStationMatches,
  hasBadNumber,
  readJson,
} from './helpers.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const CITY = '广州'
const STATIONS = 20
const SEEDS = Array.from({ length: 20 }, (_, index) => (20261018 + index * 17) >>> 0)
const WAREHOUSE_SEEDS = SEEDS.slice(0, 3)
const lib = readJson(ROOT, 'data/library/2026-10/广州/library.json')
const mappings = readJson(ROOT, 'fixtures/synthetic/mappings.json').mappings

function runTwice(input) {
  const first = runCity(lib, input)
  const second = runCity(lib, input)
  assert.deepEqual(first, second)
  return first
}

function assertBounded(input, label) {
  const result = runTwice(input)
  for (const trace of Object.values(result.traces)) assert.equal(hasBadNumber(trace), false, `${label} ${trace.id}`)
  for (const score of result.scores) {
    if (score.total.value == null) {
      assert.ok(score.total.missing?.kind && score.total.missing?.detail, `${label} ${score.station} null total without reason`)
    } else {
      assert.equal(Number.isFinite(score.total.value), true, `${label} ${score.station}`)
    }
  }
  assertSameTotals(input, result, label)
  return result
}

/** Copy one station onto every id so only the id differs. */
function cloneOntoAll(truth) {
  const input = structuredClone(truth)
  const source = input.stations[0]
  for (const station of input.stations) {
    station.measures = structuredClone(source.measures)
    station.params = structuredClone(source.params)
    station.group = structuredClone(source.group)
    station.facts = structuredClone(source.facts)
    station.days = structuredClone(source.days)
    if (source.previous) station.previous = structuredClone(source.previous)
    else delete station.previous
  }
  return input
}

describe('合成数据：广州随机与边界', { concurrency: 1, timeout: 60_000 }, () => {
  test('小样本：1–11 个站点（名额向下取整为 0、全员极差、奖金包不分配）', () => {
    let undistributed = 0
    for (const n of [1, 2, 3, 4, 5, 7, 11]) {
      for (const seed of SEEDS.slice(0, 3)) {
        const truth = generateTruth({ city: CITY, period: PERIOD, stations: n, seed })
        const result = runTwice(truth)
        assertEngineInvariants(lib, truth, result, `n=${n} seed ${seed}`)
        if (result.payout.stations.every(p => p.bonus === 0) && result.payout.pool.value > 0) undistributed += 1
      }
    }
    assert.ok(undistributed > 0, 'small samples should include an undistributed pool')
  })

  test('20 个 seed × 20 站不变量', () => {
    for (const seed of SEEDS) {
      const truth = generateTruth({ city: CITY, period: PERIOD, stations: STATIONS, seed })
      const input = structuredClone(truth)
      const result = runTwice(input)
      assertEngineInvariants(lib, input, result, `seed ${seed}`)
      assertSameStations(input, result, `seed ${seed}`)
    }
  })

  test('至少 3 个 seed 走数仓全链路', async () => {
    for (const seed of WAREHOUSE_SEEDS) {
      const dir = mkdtempSync(join(tmpdir(), 'dsa-fuzz-'))
      const dbPath = join(dir, 'warehouse.db')
      let ds
      try {
        const { truth } = generateWarehouse(dbPath, { city: CITY, period: PERIOD, stations: STATIONS, seed })
        ds = openDataSource({ id: `ds-fuzz-${seed}`, driver: 'sqlite', path: dbPath, label: '合成数仓' })
        const built = await buildCityInput({
          ds,
          mappings,
          lib,
          city: CITY,
          period: PERIOD,
          versionId: truth.versionId,
          synthetic: true,
        })
        assert.equal(built.report.missing.length, 0, String(seed))
        assert.deepEqual(built.input.stations.map(station => station.id), truth.stations.map(station => station.id))
        for (const station of truth.stations) {
          assertStationMatches(built.input.stations.find(item => item.id === station.id), station, `${seed} ${station.id}`)
        }
        const result = runTwice(built.input)
        assertEngineInvariants(lib, built.input, result, `warehouse ${seed}`)
      } finally {
        if (ds) await ds.close()
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  test('边界：推配单量为 0、超时为 0、度量相同、1 站、新站 1 天、超时率 50%', () => {
    const base = generateTruth({ city: CITY, period: PERIOD, stations: STATIONS, seed: SEED })

    const zeroPushed = structuredClone(base)
    const pushed = zeroPushed.stations[0]
    pushed.measures.pushed_delivery_orders = 0
    pushed.measures.late_delivery_orders = 0
    pushed.measures.severe_late_8_30_orders = 0
    pushed.measures.severe_late_30_60_orders = 0
    pushed.measures.severe_late_60_orders = 0
    pushed.measures.fake_orders_not_late = 0
    for (const day of pushed.days) {
      for (const key of Object.keys(day.measures)) day.measures[key] = 0
    }
    const zeroPushedResult = assertBounded(zeroPushed, 'pushed 0')
    assert.equal(zeroPushedResult.scores[0].total.value, null)
    assert.ok(zeroPushedResult.scores[0].total.missing?.detail)

    const zeroLate = structuredClone(base)
    const late = zeroLate.stations[1]
    late.measures.late_delivery_orders = 0
    late.measures.severe_late_8_30_orders = 0
    late.measures.severe_late_30_60_orders = 0
    late.measures.severe_late_60_orders = 0
    late.measures.fake_orders_not_late = 0
    const zeroLateResult = assertBounded(zeroLate, 'late 0')
    assert.equal(Number.isFinite(zeroLateResult.scores.find(score => score.station === late.id).total.value), true)

    const identical = cloneOntoAll(base)
    const identicalResult = assertBounded(identical, 'identical')
    assert.equal(new Set(identicalResult.scores.map(score => score.total.value)).size, 1)

    const single = generateTruth({ city: CITY, period: PERIOD, stations: 1, seed: 3 })
    assert.equal(single.stations.length, 1)
    const singleResult = assertBounded(single, 'one station')
    assert.equal(Number.isFinite(singleResult.scores[0].total.value), true)

    const oneDay = structuredClone(base)
    const fresh = oneDay.stations[2]
    const date = fresh.days.at(-1).date
    fresh.facts = { newStationDays: 1, newStationFirstDate: date }
    fresh.days = [{
      date,
      measures: {
        pushed_delivery_orders: fresh.measures.pushed_delivery_orders,
        late_delivery_orders: fresh.measures.late_delivery_orders,
        fake_orders_not_late: fresh.measures.fake_orders_not_late,
        severe_late_8_30_orders: fresh.measures.severe_late_8_30_orders,
        severe_late_30_60_orders: fresh.measures.severe_late_30_60_orders,
        severe_late_60_orders: fresh.measures.severe_late_60_orders,
        delivery_reason_cancel_orders: fresh.measures.delivery_reason_cancel_orders,
      },
    }]
    delete fresh.previous
    assertBounded(oneDay, 'one day')

    const extreme = structuredClone(base)
    const slow = extreme.stations[3]
    const half = Math.floor(slow.measures.pushed_delivery_orders * 0.5)
    assert.ok(half > 0)
    slow.measures.late_delivery_orders = half
    slow.measures.severe_late_8_30_orders = half
    slow.measures.severe_late_30_60_orders = 0
    slow.measures.severe_late_60_orders = 0
    const extremeResult = assertBounded(extreme, '50% late')
    assert.equal(Number.isFinite(extremeResult.scores.find(score => score.station === slow.id).total.value), true)
  })

  // Regression: tied stations across the worst-ratio quota line used to be split by station id.
  test('相同站点同级：极差占比豁免不应按站点 ID 拆开并列', () => {
    const input = cloneOntoAll(generateTruth({ city: CITY, period: PERIOD, stations: STATIONS, seed: SEED }))
    const result = runCity(lib, input)
    assertSameStations(input, result, 'identical grades')
  })
})
