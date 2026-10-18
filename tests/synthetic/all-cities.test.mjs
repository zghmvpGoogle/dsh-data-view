// Every 2026-10 library version, through the synthetic warehouse and the engine.
// 合成数据：固定 seed，不是真实经营数据。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { runCity } from '../../engine/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import {
  PERIOD,
  SEED,
  assertEngineInvariants,
  assertStationMatches,
  ownCity,
  readJson,
} from './helpers.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const STATIONS = 30
const index = readJson(ROOT, 'data/library/index.json').filter(version => version.period === PERIOD)
const mappings = readJson(ROOT, 'fixtures/synthetic/mappings.json').mappings
const decisions = readJson(ROOT, 'data/library/decisions/2026-10.json').decisions

function allowed(lib, name) {
  const values = lib.entities.find(entity => entity.id === 'station')?.groupAttributes?.find(attr => attr.name === name)?.values
  return Array.isArray(values) && values.length ? values : null
}

describe('合成数据：2026-10 全部城市', { concurrency: 1, timeout: 60_000 }, () => {
  for (const version of index) {
    const city = version.dir.split('/').at(-1)
    const scope = version.scope.values
    test(`${version.label}（${STATIONS} 站，seed ${SEED}）`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'dsa-all-cities-'))
      const dbPath = join(dir, 'warehouse.db')
      const lib = readJson(ROOT, `data/library/${version.dir}/library.json`)
      let ds
      try {
        const { truth } = generateWarehouse(dbPath, { city, period: PERIOD, stations: STATIONS, seed: SEED })
        assert.equal(truth.facts.city, city)
        assert.match(truth.facts.note, /合成数据/)
        assert.equal(truth.stations.length, STATIONS)

        for (const station of truth.stations) {
          assert.equal(Object.keys(station.measures).length, lib.measures.length, station.id)
          for (const measure of lib.measures) {
            assert.equal(Number.isFinite(station.measures[measure.id]), true, `${station.id} ${measure.id}`)
          }
          for (const name of ['站点难度', '新老城', '站点类型']) {
            const values = allowed(lib, name)
            if (values) assert.ok(values.includes(station.group[name]), `${station.id} ${name}=${station.group[name]}`)
          }
          const regionValues = allowed(lib, '排名区域')
          if (regionValues) assert.ok(regionValues.includes(station.group['排名区域']), station.id)
          else assert.equal(station.group['排名区域'], `${ownCity(station)}-${station.group['站点难度']}`, station.id)
          if (allowed(lib, '城市')) assert.ok(scope.includes(station.group['城市']), station.id)
        }
        for (const name of scope) assert.ok(truth.stations.some(station => ownCity(station) === name), `${city} 缺少 ${name} 的站点`)
        if (allowed(lib, '站点类型')?.includes('测试站点')) {
          assert.equal(truth.stations.filter(station => station.group['站点类型'] === '测试站点').length, 1)
        }
        const newbie = lib.entities.find(entity => entity.id === 'city')?.groupAttributes?.find(attr => attr.name === '新老城')?.currentNewCities ?? []
        const forced = lib.overrides.find(override => override.id === 'override_new_city_effective_capacity')?.change?.cities ?? []
        for (const name of forced) {
          const hits = truth.stations.filter(station => ownCity(station) === name)
          assert.ok(hits.length >= 1, `${city} 缺少 ${name} 站点`)
          if (newbie.includes(name)) {
            for (const station of hits) assert.equal(station.group['新老城'], '新城', station.id)
          }
        }
        const applied = decisions.filter(decision => decision.appliesTo?.includes(city))
        if (applied.some(decision => decision.key === 'grade-lines-b-only')) {
          const fallback = lib.gradeRules.find(rule => rule.id === 'grade_monthly')?.lineFallback?.['站点难度']
          const others = (allowed(lib, '站点难度') ?? []).filter(difficulty => difficulty !== fallback)
          if (fallback && others.length) assert.ok(truth.stations.some(station => station.group['站点难度'] !== fallback))
        }
        if (applied.some(decision => decision.key === 'low-safety-lines')) {
          const lines = lib.gradeRules.find(rule => rule.id === 'grade_monthly')?.lines ?? []
          for (const line of lines) {
            const difficulty = line.group?.['站点难度']
            if (difficulty) assert.ok(truth.stations.some(station => station.group['站点难度'] === difficulty), difficulty)
          }
        }

        const db = new DatabaseSync(dbPath, { readOnly: true })
        try {
          const names = db.prepare('SELECT "城市名称" AS name FROM "base_城市"').all().map(row => row.name)
          for (const name of scope) assert.ok(names.includes(name), name)
          assert.equal(names.filter(name => !scope.includes(name)).length, 1)
          const rows = db.prepare(`
            SELECT s."站点ID" AS id, c."城市名称" AS city, s."排名区域" AS region
            FROM "base_站点" s JOIN "base_城市" c USING ("城市ID")
            WHERE s."站点ID" NOT IN ('Z001', 'Z002')
          `).all()
          assert.equal(rows.length, STATIONS)
          for (const row of rows) assert.equal(row.city, String(row.region).split('-')[0], row.id)
        } finally {
          db.close()
        }

        ds = openDataSource({ id: `ds-${city}`, driver: 'sqlite', path: dbPath, label: '合成数仓' })
        const merged = []
        for (const name of scope) {
          const built = await buildCityInput({
            ds,
            mappings,
            lib,
            city: name,
            period: PERIOD,
            versionId: truth.versionId,
            synthetic: true,
          })
          assert.equal(built.report.missing.length, 0, `${name} ${JSON.stringify(built.report.missing[0] ?? '')}`)
          const wantIds = truth.stations.filter(station => ownCity(station) === name).map(station => station.id).sort()
          assert.deepEqual(built.input.stations.map(station => station.id), wantIds, name)
          assert.ok(wantIds.length > 0, name)
          for (const station of built.input.stations) {
            assertStationMatches(station, truth.stations.find(item => item.id === station.id), `${name} ${station.id}`)
            if (allowed(lib, '城市')) assert.equal(station.group['城市'], name, `${name} ${station.id} 的城市分组由加载器给出`)
            merged.push(station)
          }
        }
        merged.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        assert.deepEqual(merged.map(station => station.id), truth.stations.map(station => station.id))
        assert.equal(merged.some(station => station.id === 'Z001' || station.id === 'Z002'), false)

        // Entity SQL does not select 城市; the loader fills it from the {city} filter when the library groups by 城市.
        const input = { versionId: truth.versionId, facts: truth.facts, stations: merged }
        const first = runCity(lib, input)
        const second = runCity(lib, input)
        assert.deepEqual(first, second)
        assertEngineInvariants(lib, input, first, city)

        const seen = new Set(Object.values(first.traces).flatMap(trace => trace.decisionKeys))
        for (const decision of applied) assert.ok(seen.has(decision.key), `${city} 未行使 ${decision.key}`)

        const rule = lib.gradeRules.find(entry => entry.id === 'grade_monthly')
        if (rule?.lineFallback) {
          const line = rule.lines.find(entry => entry.group['站点难度'] === rule.lineFallback['站点难度'])
          for (const grade of first.grades) {
            if (!grade.grade) continue
            assert.equal(grade.line?.targetLine, line.targetLine, grade.station)
            assert.equal(grade.line?.safetyLine, line.safetyLine, grade.station)
          }
        }
        if (lib.overrides.some(override => override.id === 'override_test_sites_excluded')) {
          const tests = truth.stations.filter(station => station.group['站点类型'] === '测试站点')
          assert.equal(first.excluded?.length, 1)
          assert.equal(first.excluded[0].station, tests[0].id)
          assert.equal(first.grades.some(grade => grade.station === tests[0].id), false)
        }
        for (const name of forced) {
          for (const station of input.stations.filter(item => item.group['城市'] === name)) {
            const score = first.scores.find(item => item.station === station.id)
            assert.equal(score.total.value, null, station.id)
            assert.equal(score.total.missing?.kind, 'no-evaluator', station.id)
            assert.equal(first.grades.find(grade => grade.station === station.id)?.grade, null, station.id)
          }
        }
      } finally {
        if (ds) await ds.close()
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})
