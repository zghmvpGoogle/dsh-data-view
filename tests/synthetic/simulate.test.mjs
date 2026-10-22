// 合成数据：三个城市的合成数仓上做改善模拟。不是真实经营数据，不能当作结算结论。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { nextGrade, simulate } from '../../engine/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { readJson } from './helpers.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const PERIOD = '2026-10'
const CITIES = ['广州', '深圳', '上海']
const STATIONS = 12
const SEED = 20261022
const mappings = readJson(ROOT, 'fixtures/synthetic/mappings.json').mappings

const cents = n => Math.round(Number(n) * 100)

function assertPool(result, label) {
  const pool = cents(result.payout.pool.value)
  const bonus = result.payout.stations.reduce((sum, p) => sum + cents(p.bonus), 0)
  const undistributed = cents(result.payout.undistributed ?? 0)
  assert.equal(bonus + undistributed, pool, `${label}: 分配 ${bonus} + 未分配 ${undistributed} ≠ 奖金包 ${pool}`)
}

function mulberry32(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6D2B79F5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle(list, rng) {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const swap = out[i]
    out[i] = out[j]
    out[j] = swap
  }
  return out
}

/** A measure edit that improves a higher-is-better weight metric, preferring a numerator bad-count. */
function improvingChange(lib, station) {
  const rule = lib.scoringRules.find(r => r.id === 'score_delivery_on_time_rate' && r.category === 'weight')
    ?? lib.scoringRules.find(r => r.category === 'weight' && lib.metrics.find(m => m.id === r.metric)?.direction === 'higher')
  if (!rule) return null
  const metric = lib.metrics.find(m => m.id === rule.metric)
  if (metric?.direction !== 'higher') return null
  const late = station.measures.late_delivery_orders
  if (typeof late === 'number' && late > 0 && rule.metric === 'delivery_on_time_rate') {
    return { station: station.id, measure: 'late_delivery_orders', value: Math.floor(late * 0.8) }
  }
  const orders = station.measures.a_rider_completed_orders
  if (typeof orders === 'number' && orders > 0 && lib.scoringRules.some(r => r.metric === 'a_rider_efficiency')) {
    return { station: station.id, measure: 'a_rider_completed_orders', value: Math.floor(orders * 1.1) }
  }
  return null
}

function gap(result, stationId) {
  const grade = result.grades.find(g => g.station === stationId)
  const total = result.scores.find(s => s.station === stationId)?.total.value
  if (!grade?.grade || grade.grade === '优秀' || total == null || !grade.line) return Infinity
  if (grade.grade === '极差') return Math.max(0, grade.line.safetyLine - total)
  return Math.max(0, grade.line.targetLine - total)
}

test('合成数据：三城数仓的改善模拟、奖金包守恒与距下一级往返', { timeout: 60_000 }, async () => {
  let roundtrips = 0
  let monotone = 0
  let tops = 0
  for (const city of CITIES) {
    const dir = mkdtempSync(join(tmpdir(), 'dsa-sim-syn-'))
    const dbPath = join(dir, 'warehouse.db')
    let ds
    try {
      const { truth } = generateWarehouse(dbPath, { city, period: PERIOD, stations: STATIONS, seed: SEED })
      assert.match(truth.facts.note, /合成数据/)
      const lib = readJson(ROOT, `data/library/${PERIOD}/${city}/library.json`)
      ds = openDataSource({ id: `ds-${city}`, driver: 'sqlite', path: dbPath, label: '合成数仓' })
      const built = await buildCityInput({
        ds, mappings, lib, city, period: PERIOD, versionId: truth.versionId, synthetic: true,
      })
      assert.match(built.input.facts.note, /合成/)
      assert.equal(built.input.stations.length, STATIONS)
      const input = built.input
      const empty = simulate(lib, input, [])
      assert.equal(empty.changed.length, 0, `${city} 空改动不应有变化`)
      assertPool(empty.baseline, `${city} 基线`)
      assertPool(empty.scenario, `${city} 空场景`)

      const rng = mulberry32(SEED + city.charCodeAt(0))
      const picked = shuffle(input.stations, rng).slice(0, 4)
      for (const station of picked.slice(0, 3)) {
        const change = improvingChange(lib, station)
        if (!change) continue
        const before = empty.baseline.scores.find(s => s.station === station.id)?.total.value
        if (before == null) continue
        const out = simulate(lib, input, [change], { baseline: empty.baseline })
        const after = out.scenario.scores.find(s => s.station === station.id)?.total.value
        assert.equal(after == null, false, `${city} ${station.id} 改善后总分变空`)
        assert.ok(after >= before - 1e-6, `${city} ${station.id} ${change.measure} ${before} → ${after}（合成数据）`)
        assertPool(out.scenario, `${city} ${station.id} 场景`)
        const listed = out.changed.some(row => row.station === station.id)
        assert.equal(listed, true, `${city} ${station.id} 被改站点应列出`)
        monotone++
      }

      const ranked = [...input.stations].sort((a, b) => gap(empty.baseline, a.id) - gap(empty.baseline, b.id))
      const rules = lib.scoringRules.filter(r => r.category === 'weight')
      let lifted = false
      for (const station of ranked.slice(0, 3)) {
        if (lifted) break
        const grade = empty.baseline.grades.find(g => g.station === station.id)?.grade
        if (!grade || grade === '优秀') continue
        for (const rule of rules.slice(0, 4)) {
          const found = nextGrade(lib, input, station.id, rule.item, { baseline: empty.baseline })
          if (!found.reachable) continue
          const hit = simulate(lib, input, [{ station: station.id, measure: found.measure, value: found.to }], { baseline: empty.baseline })
          const got = hit.scenario.grades.find(g => g.station === station.id)?.grade
          assert.equal(got, found.gradeAfter, `${city} ${station.id} ${rule.item}: ${found.note}`)
          const worse = found.to + (found.to < found.from ? found.step : -found.step)
          const miss = simulate(lib, input, [{ station: station.id, measure: found.measure, value: worse }], { baseline: empty.baseline })
          assert.notEqual(miss.scenario.grades.find(g => g.station === station.id)?.grade, found.gradeAfter, `${city} ${station.id} 精度内应达不到`)
          assertPool(hit.scenario, `${city} ${station.id} 升档`)
          roundtrips++
          lifted = true
          break
        }
      }
      const top = input.stations.find(s => empty.baseline.grades.find(g => g.station === s.id)?.grade === '优秀')
      if (top && rules[0]) {
        const found = nextGrade(lib, input, top.id, rules[0].id, { baseline: empty.baseline })
        assert.equal(found.reachable, false, `${city} ${top.id}`)
        assert.match(found.note, /已是最高级/)
        tops++
      }
    } finally {
      if (ds) await ds.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
  assert.ok(monotone >= 3, `单调性检查太少：${monotone}（合成数据）`)
  assert.ok(roundtrips >= 1, `距下一级往返太少：${roundtrips}（合成数据）`)
  assert.ok(tops >= 1, '至少一城应有最高级站点')
})
