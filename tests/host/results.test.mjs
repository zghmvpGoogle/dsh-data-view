// Assessment results: sample city when no data service is registered, warehouse input when one is.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { RunStore, sampleDataStatus } from '../../library-host/src/runs.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { batchHealth, libraryDataService } from '../../tools/src/data-tools.ts'
import { GZ, REPO, tempLibrary } from './temp-library.mjs'

const PERIOD = '2026-10'
const CITY = '广州'
const STATIONS = 60
const LABEL = '合成数仓'

function host() {
  const t = tempLibrary()
  const runs = new RunStore(t.store, {
    pipeline: () => t.service.pipeline(),
    sample: () => t.service.sample(),
    engineVersion: () => t.service.engineVersion(),
    dir: join(t.dir, 'data/runs'),
  })
  return { ...t, runs }
}

describe('考核结果', { timeout: 180_000 }, () => {
test('没有数据服务时 dataSource 是样例，compute 走样例城市', async () => {
  const t = host()
  try {
    const status = await t.runs.dataSource()
    assert.equal(status.kind, 'sample')
    assert.equal(status.label, '样例数据')
    assert.equal(status.synthetic, false)
    assert.equal(status.error, null)
    assert.deepEqual(status, sampleDataStatus())
    assert.deepEqual(await t.runs.mappings(), t.store.mappings(), 'no source: the library mapping file')
    assert.equal(await t.runs.health(GZ), null)
    const run = await t.runs.compute(GZ)
    assert.equal(run.source, 'sample')
    assert.equal(run.stations, 20)
    assert.match(run.label, /样例数据 · 广州 · 20 个站点/)
    const view = t.runs.results(run.id)
    assert.equal(view.source, 'sample')
    assert.equal(view.synthetic, false)
    assert.equal(view.stations.length, 20)
    assert.equal(view.summary.stations, 20)
    const gradeSum = Object.values(view.summary.grades).reduce((n, c) => n + c, 0)
    assert.equal(gradeSum, view.summary.graded)
    assert.equal(gradeSum, view.stations.filter(s => s.grade).length)
    assert.equal(t.runs.results('run-000000000000'), null)
    assert.equal(t.runs.results('not-a-run'), null)
    assert.equal(t.runs.results('../../etc/passwd'), null)
  } finally { t.cleanup() }
})

test('注册合成数仓后 compute 走数仓，results 与体检可用', async () => {
  const t = host()
  const dir = mkdtempSync(join(tmpdir(), 'dsa-results-'))
  let ds
  try {
    const dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { city: CITY, period: PERIOD, stations: STATIONS, seed: 20261018 })
    const mappingsPath = join(REPO, 'fixtures/synthetic/mappings.json')
    const mappings = JSON.parse(readFileSync(mappingsPath, 'utf8')).mappings
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: LABEL })
    const wh = {
      id: 'ds-synthetic', label: LABEL, synthetic: true, ds, mappings, mappingsPath,
      buildCityInput, inputs: new Map(),
    }
    const verified = row => {
      const v = row.verification
      return v === 'verified' || (v && typeof v === 'object' && (v.state === 'verified' || v.verified === true))
    }
    const service = {
      async status() {
        return {
          kind: 'warehouse', label: LABEL, synthetic: true,
          note: '合成数仓数据（不是真实经营数据），只用于测试和演示',
          mappings: {
            total: mappings.length,
            measures: mappings.filter(row => row.kind === 'measure').length,
            verified: mappings.filter(verified).length,
            file: mappingsPath,
          },
          error: null,
        }
      },
      async input(entry, doc) {
        const city = entry.scope.values[0]
        const built = await buildCityInput({
          ds, mappings, lib: doc, city, period: entry.period, versionId: entry.versionId, synthetic: true,
        })
        return { input: built.input, report: { stations: built.report.stations, missing: built.report.missing.length } }
      },
      async health(entry) {
        return (await batchHealth(wh, { period: entry.period, versionId: entry.versionId }, t.store)).meta
      },
      async mappings() { return mappings },
    }
    t.runs.setDataService(service)

    assert.equal((await t.runs.mappings()).length, mappings.length, 'the page reads the mappings the source uses')
    const status = await t.runs.dataSource()
    assert.equal(status.kind, 'warehouse')
    assert.equal(status.label, LABEL)
    assert.equal(status.synthetic, true)
    assert.equal(status.error, null)

    const run = await t.runs.compute(GZ)
    assert.equal(run.source, 'warehouse')
    assert.equal(run.stations, STATIONS)
    assert.equal(run.label, `${LABEL} · ${CITY} · ${STATIONS} 个站点`)
    assert.equal(/样例/.test(run.label), false)
    const again = await t.runs.compute(GZ)
    assert.equal(again.id, run.id, 'the same warehouse input reuses the run')

    const entry = t.store.entry(GZ)
    const doc = t.store.doc(GZ)
    const built = await buildCityInput({
      ds, mappings, lib: doc, city: CITY, period: PERIOD, versionId: GZ, synthetic: true,
    })
    const explicit = await t.runs.compute(GZ, built.input)
    assert.equal(explicit.id, run.id, 'an explicit copy of the same warehouse input hashes to the same run')

    const factory = libraryDataService({ warehouse: wh, store: t.store, proposalService: t.service })
    const produced = await factory.input(entry, doc)
    assert.equal(JSON.stringify(produced.input), JSON.stringify(built.input), 'the tools data service fetches the same input')
    assert.equal((await t.runs.compute(GZ, produced.input)).id, run.id)
    assert.equal((await factory.mappings()).length, mappings.length)
    const idle = libraryDataService({ warehouse: null, store: t.store, proposalService: t.service })
    assert.equal(await idle.mappings(), null)
    assert.deepEqual(await idle.status(), sampleDataStatus())
    assert.equal(await idle.input(entry, doc), null)
    assert.equal(await idle.health(entry), null)

    const view = t.runs.results(run.id)
    assert.equal(view.runId, run.id)
    assert.equal(view.source, 'warehouse')
    assert.equal(view.synthetic, true)
    assert.equal(view.city, CITY)
    assert.equal(view.summary.stations, STATIONS)
    assert.equal(view.stations.length, STATIONS)
    const gradeSum = Object.values(view.summary.grades).reduce((n, c) => n + c, 0)
    assert.equal(gradeSum, view.summary.graded)
    assert.equal(gradeSum, view.stations.filter(s => s.grade).length)
    const stored = t.runs.get(run.id)
    const payoutBonus = stored.result.payout.stations.reduce((n, p) => n + p.bonus, 0)
    const payoutPenalty = stored.result.payout.stations.reduce((n, p) => n + p.penalty, 0)
    assert.equal(view.summary.bonus, payoutBonus)
    assert.equal(view.stations.reduce((n, s) => n + s.bonus, 0), payoutBonus)
    assert.equal(view.summary.penalty, payoutPenalty)
    // F2.2: paid says whether the run has a payout row, so the page writes “—” instead of 0 for the rest
    const paidIds = new Set(stored.result.payout.stations.map(p => String(p.station)))
    for (const station of view.stations) {
      assert.equal(station.paid, paidIds.has(station.id))
      assert.ok(station.excluded === null || typeof station.excluded === 'string')
    }
    const weights = view.rules.filter(r => r.kind === 'weight')
    assert.ok(view.rules.some(r => r.unit === 'ratio'), 'rate items carry their unit')
    assert.equal(weights.length, 9)
    assert.ok(view.rules.slice(0, 9).every(r => r.kind === 'weight'))
    assert.ok(view.rules.slice(9).every(r => r.kind === 'adjust'))
    for (const station of view.stations) {
      for (const rule of weights) assert.ok(station.items[rule.id], `${station.id} 缺少 ${rule.id}`)
      assert.ok(Array.isArray(station.notes))
    }
    // every station with a total has a rank; within a region ranks start at 1 and follow the total
    for (const [region, list] of Object.entries(Object.groupBy(view.stations.filter(s => s.total !== null), s => s.region ?? ''))) {
      const sorted = [...list].sort((a, b) => b.total - a.total)
      assert.equal(sorted[0].rank, 1, region)
      for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].rank >= sorted[i - 1].rank, `${region} ${sorted[i].id}`)
    }
    // a new station's exempt items are not counted as missing data
    const fresh = view.stations.find(s => Object.values(s.items).some(i => i.exempt))
    assert.ok(fresh, 'the synthetic city has a new station with exempt items')
    for (const item of Object.values(fresh.items)) if (item.exempt) assert.equal(item.score, null)
    const gaps = view.stations.filter(s => s.total === null || weights.some(r => s.items[r.id].score === null && !s.items[r.id].exempt)).length
    assert.equal(view.summary.missing, gaps)
    // the tools pass the warehouse input explicitly; it carries facts.source, so the run is still a warehouse run
    const rerun = await t.runs.compute(GZ, t.runs.get(run.id).input)
    assert.equal(rerun.id, run.id)
    assert.equal(rerun.source, 'warehouse')
    const health = await t.runs.health(GZ)
    assert.equal(health.kind, 'dsa/health')
    assert.equal((await factory.health(entry)).kind, 'dsa/health')
    assert.equal(t.runs.results('run-000000000000'), null)
    assert.equal(t.runs.results('../../etc/passwd'), null)
  } finally {
    if (ds) await ds.close()
    rmSync(dir, { recursive: true, force: true })
    t.cleanup()
  }
})
})
