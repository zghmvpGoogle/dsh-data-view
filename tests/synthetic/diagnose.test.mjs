// 合成数据：2026-10 全部城市，每个站点的失分分析满足不变量。
// 生成方式同 tests/synthetic/all-cities.test.mjs。数字是合成数据，不是真实经营结果。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { diagnose, runCity } from '../../engine/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { PERIOD, SEED, readJson } from './helpers.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const STATIONS = 30
const EPS = 1e-6
const index = readJson(ROOT, 'data/library/index.json').filter(version => version.period === PERIOD)
const mappings = readJson(ROOT, 'fixtures/synthetic/mappings.json').mappings

function assertInvariant(d, label) {
  for (const item of d.items) {
    if (!item.assessed || item.score == null) assert.equal(item.lost, 0, `${label} ${item.rule} 未计分却有失分`)
    if (item.assessed && item.weight != null && item.score != null) {
      assert.ok(Math.abs(item.lost - item.weight * (100 - item.score) / 100) < EPS, `${label} ${item.rule} 失分公式`)
    }
  }
  for (let i = 1; i < d.items.length; i++) assert.ok(d.items[i - 1].lost >= d.items[i].lost, `${label} 排序`)
  const sum = d.items.reduce((acc, item) => acc + item.lost, 0)
  if (d.total == null || d.adjustment == null) {
    // 总分缺失（新城条款、缺数据）或整体不参评：右侧无定义，差额写在 gapReason，不把缺数当成 0 分。
    assert.equal(d.gap, null, `${label} 总分缺失时不应编造 gap 数字`)
    assert.ok(d.gapReason, `${label} 应说明为何不变量不闭合`)
    return
  }
  const rhs = d.fullMark - d.total + d.adjustment
  assert.ok(Math.abs(sum - rhs) < EPS, `${label} Σ失分 ${sum} vs 满分−总分+调分 ${rhs}（${d.gapReason ?? ''}）`)
  assert.ok(Math.abs(d.gap) < EPS, `${label} gap ${d.gap}`)
}

describe('合成数据：失分分析不变量', { concurrency: 1, timeout: 120_000 }, () => {
  for (const version of index) {
    const city = version.dir.split('/').at(-1)
    test(`${version.label}（${STATIONS} 站，seed ${SEED}，合成数据）`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'dsa-diagnose-'))
      const dbPath = join(dir, 'warehouse.db')
      const lib = readJson(ROOT, `data/library/${version.dir}/library.json`)
      let ds
      try {
        const { truth } = generateWarehouse(dbPath, { city, period: PERIOD, stations: STATIONS, seed: SEED })
        ds = openDataSource({ id: `ds-${city}`, driver: 'sqlite', path: dbPath, label: '合成数仓' })
        const merged = []
        for (const name of version.scope.values) {
          const built = await buildCityInput({
            ds, mappings, lib, city: name, period: PERIOD, versionId: truth.versionId, synthetic: true,
          })
          assert.equal(built.report.missing.length, 0, `${name} ${JSON.stringify(built.report.missing[0] ?? '')}`)
          merged.push(...built.input.stations)
        }
        merged.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        const input = { versionId: truth.versionId, facts: truth.facts, stations: merged }
        const result = runCity(lib, input)
        assert.ok(input.stations.length > 0, city)
        for (const station of input.stations) {
          const d = diagnose(result, station.id)
          assert.equal(d.station, station.id)
          assert.equal(d.fullMark, 100)
          assertInvariant(d, `${city} ${station.id}`)
          if (d.region) {
            const peers = result.grades.filter(grade => grade.region === d.region).map(grade => grade.station)
            assert.ok(peers.includes(station.id) || d.total == null, `${station.id} 区域 ${d.region}`)
          }
        }
        // 合成数据里应至少有一个能闭合的站点，否则这个城市的库没有可核的总分。
        const closed = input.stations.filter(station => result.scores.find(score => score.station === station.id)?.total?.value != null)
        assert.ok(closed.length > 0, `${city} 没有总分可核的站点`)
      } finally {
        if (ds) await ds.close()
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})
