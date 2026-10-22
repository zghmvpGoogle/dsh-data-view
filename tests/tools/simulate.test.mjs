// score_simulate: sample-city labels, and a synthetic warehouse label. 合成数据不是真实经营数据。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { scoreSimulate } from '../../tools/src/simulate.ts'
import { GZ, SZ, REPO, tempHost } from '../host/temp-library.mjs'

describe('score_simulate · 样例城市', () => {
  test('a measure change is labelled 样例数据 / 假设 and keeps a run id', async () => {
    const t = tempHost()
    try {
      const { value, meta } = await scoreSimulate(t.svc, {
        station: 'G01',
        city: '广州',
        changes: [{ measure: 'late_delivery_orders', delta: -50 }],
      })
      assert.equal(value.found, undefined, JSON.stringify(value))
      assert.equal(value.versionId, GZ)
      assert.equal(value.label, 'assumed')
      assert.equal(value.dataSource, 'sample')
      assert.equal(value.dataLabel, '样例数据')
      assert.match(value.summary, /样例数据/)
      assert.match(value.note, /样例/)
      assert.match(value.runId, /^run-[0-9a-f]{12}$/)
      assert.match(value.baselineRunId, /^run-[0-9a-f]{12}$/)
      assert.match(value.scenarioRunId, /^run-[0-9a-f]{12}$/)
      assert.notEqual(value.scenarioRunId, value.baselineRunId)
      assert.equal(value.runId, value.scenarioRunId)
      assert.ok(value.total.after > value.total.before, `${value.total.before} → ${value.total.after}`)
      assert.equal(value.grade.before, '极差')
      assert.ok(t.runStore.get(value.runId), '场景运行已保存')
      assert.equal(meta.tool, 'score_simulate')
      assert.equal(meta.status, 'assumption')
      assert.equal(meta.runId, value.runId)
      assert.ok(meta.facts.some(f => f.label === '标签' && /样例数据/.test(f.value) && /假设/.test(f.value)))
      assert.ok(meta.facts.some(f => f.label === '数据来源' && /sample-city/.test(String(f.value))))
      assert.equal(meta.preview.rows[0].name.includes('G01') || meta.preview.rows.some(r => String(r.grade).includes('极差')), true)
    } finally { t.cleanup() }
  })

  test('nextGrade on the top grade is unreachable; a lower station returns a sharp boundary; city selects the library', async () => {
    const t = tempHost()
    try {
      const top = await scoreSimulate(t.svc, { station: 'G02', nextGrade: '配送准时率', city: '广州' })
      assert.equal(top.value.nextGrade.reachable, false)
      assert.match(top.value.nextGrade.note, /已是最高级/)
      assert.match(top.value.summary, /样例数据/)
      assert.equal(top.value.scenarioRunId, undefined, '达不到就不另存场景')
      assert.equal(top.value.runId, top.value.baselineRunId)

      const lift = await scoreSimulate(t.svc, { station: 'G07', nextGrade: '复合严重超时率', versionId: GZ })
      assert.equal(lift.value.nextGrade.reachable, true, lift.value.nextGrade.note)
      assert.equal(lift.value.grade.after, lift.value.nextGrade.gradeAfter)
      assert.equal(lift.value.runId, lift.value.scenarioRunId)
      assert.match(lift.value.summary, /样例数据/)

      const name = t.runStore.get(lift.value.baselineRunId).stationNames.G07
      const byName = await scoreSimulate(t.svc, { station: name, nextGrade: '复合严重超时率', versionId: GZ, changes: [{ station: name, measure: 'late_delivery_orders', delta: 0 }] })
      assert.equal(byName.value.found, undefined, JSON.stringify(byName.value))
      assert.equal(byName.value.nextGrade.to, lift.value.nextGrade.to, '站点名称与站点 ID 结果相同')

      const sz = await scoreSimulate(t.svc, { station: 'G02', nextGrade: '配送准时率', city: '深圳' })
      assert.equal(sz.value.versionId, SZ)
      assert.equal(sz.value.label, 'assumed')
      assert.match(sz.value.summary, /样例数据/)

      const again = await scoreSimulate(t.svc, { station: 'G02', nextGrade: '配送准时率', runId: top.value.baselineRunId })
      assert.equal(again.value.baselineRunId, top.value.baselineRunId)
      assert.equal(again.value.versionId, GZ)
    } finally { t.cleanup() }
  })

  test('missing station, missing edit, and an unknown station are refused', async () => {
    const t = tempHost()
    try {
      assert.equal((await scoreSimulate(t.svc, { changes: [{ measure: 'late_delivery_orders', value: 1 }] })).value.found, false)
      assert.equal((await scoreSimulate(t.svc, { station: 'G01' })).value.found, false)
      assert.equal((await scoreSimulate(t.svc, { station: 'NOPE', nextGrade: '配送准时率' })).value.found, false)
      assert.equal((await scoreSimulate(t.svc, { station: 'G01', nextGrade: '没有这项', city: '广州' })).value.found, false)
      assert.equal((await scoreSimulate(t.svc, { station: 'G01', changes: [{ metric: 'delivery_on_time_rate', value: 1 }] })).value.found, false)
    } finally { t.cleanup() }
  })
})

describe('score_simulate · 合成数仓', () => {
  test('a warehouse run is labelled 合成数据 / 假设', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsa-sim-tool-'))
    const dbPath = join(dir, 'warehouse.db')
    const t = tempHost()
    let ds
    try {
      generateWarehouse(dbPath, { city: '广州', period: '2026-10', stations: 8, seed: 7 })
      const mappings = JSON.parse(readFileSync(join(REPO, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings
      ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
      t.svc.warehouse = {
        id: 'ds-synthetic', label: '合成数仓', synthetic: true, ds, mappings,
        mappingsPath: join(REPO, 'fixtures/synthetic/mappings.json'), buildCityInput, inputs: new Map(),
      }
      const { value, meta } = await scoreSimulate(t.svc, {
        station: 'G001',
        city: '广州',
        changes: [{ measure: 'late_delivery_orders', value: 1 }],
      })
      assert.equal(value.found, undefined, JSON.stringify(value.error ?? value))
      assert.equal(value.label, 'assumed')
      assert.equal(value.synthetic, true)
      assert.equal(value.dataLabel, '合成数据')
      assert.match(value.summary, /合成数据/)
      assert.match(value.note, /合成/)
      assert.match(value.runId, /^run-[0-9a-f]{12}$/)
      assert.equal(meta.status, 'assumption')
      assert.ok(meta.facts.some(f => f.label === '标签' && /合成数据/.test(f.value) && /假设/.test(f.value)))
    } finally {
      if (ds) await ds.close()
      t.cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
