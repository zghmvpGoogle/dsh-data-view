// Two months in a row: November's warehouse carries October's measures and engine grades as last month, and
// October's own last month as the month before last. 合成数据，不是真实经营数据。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { runCity } from '../../engine/src/index.ts'
import { generateTruth, writeWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { assertEngineInvariants, readJson } from './helpers.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const lib = readJson(ROOT, 'data/library/2026-10/广州/library.json')
const mappings = readJson(ROOT, 'fixtures/synthetic/mappings.json').mappings

test('10 月接 11 月：上月数据、上月评级、持续改善豁免从数仓取到，与真值一致', { timeout: 120_000 }, async () => {
  const oct = generateTruth({ city: '广州', period: '2026-10', stations: 60, seed: 1 })
  const grades = Object.fromEntries(runCity(lib, oct).grades.filter(g => g.grade).map(g => [g.station, g.grade]))
  const nov = generateTruth({ city: '广州', period: '2026-11', stations: 60, seed: 101, previous: { truth: oct, grades } })
  const dir = mkdtempSync(join(tmpdir(), 'dsa-chain-'))
  const ds = (() => {
    writeWarehouse(nov, join(dir, 'warehouse.db'), { period: '2026-11' })
    return openDataSource({ id: 'ds-chain', driver: 'sqlite', path: join(dir, 'warehouse.db'), label: '合成数仓' })
  })()
  try {
    // the October library stands in for November: same rules, the loader reads the 2026-11 windows
    const built = await buildCityInput({ ds, mappings, lib, city: '广州', period: '2026-11', versionId: nov.versionId, synthetic: true })
    assert.equal(built.report.missing.length, 0)
    assert.equal(built.report.previousMissing.length, 0)
    let chained = 0
    for (const station of built.input.stations) {
      const truth = nov.stations.find(s => s.id === station.id)
      if (truth.facts.newStationDays != null) continue
      const before = oct.stations.find(s => s.id === station.id)
      for (const [id, value] of Object.entries(station.previous.measures)) assert.equal(value, before.measures[id], `${station.id} 上月 ${id}`)
      assert.deepEqual(station.previous.previous.measures, before.previous.measures, `${station.id} 前月`)
      assert.equal(station.facts.previousGrade ?? null, grades[station.id] ?? null, `${station.id} 上月评级`)
      chained += 1
    }
    assert.ok(chained >= 50, `${chained} 个站点接上了 10 月`)

    const fromWarehouse = runCity(lib, built.input)
    const direct = runCity(lib, nov)
    assertEngineInvariants(lib, built.input, fromWarehouse, '11 月')
    for (const score of direct.scores) {
      const got = fromWarehouse.scores.find(s => s.station === score.station)
      assert.equal(got.total.value, score.total.value, score.station)
    }
    assert.deepEqual(fromWarehouse.grades.map(g => [g.station, g.grade]), direct.grades.map(g => [g.station, g.grade]))
    const waived = Object.values(fromWarehouse.traces).filter(t => /连续两个月朝改善方向/.test(t.rule ?? ''))
    assert.ok(waived.length > 0, '有站点因连续两个月改善不扣分')
  } finally {
    await ds.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
