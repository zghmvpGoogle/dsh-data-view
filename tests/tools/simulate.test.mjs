// score_simulate: sample-city labels, and a synthetic warehouse label. 合成数据不是真实经营数据。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { renderReply } from '../../tools/src/render-reply.ts'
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

  test('the station before and after is a tool table a reply cites by 场景 rows', async () => {
    const t = tempHost()
    try {
      const { value } = await scoreSimulate(t.svc, {
        station: 'G01', city: '广州', changes: [{ measure: 'late_delivery_orders', delta: -50 }],
      })
      const id = value.compareTableId
      assert.match(id, /^tb_[0-9a-f]{12}$/)
      assert.match(value.cite, new RegExp(`${id}:列名`))
      const conclusion = { type: 'conclusion', text: '改动后总分上升（样例数据）。' }
      const cols = [{ name: '场景' }, { name: '总分', from: `${id}:总分` }, { name: '评级', from: `${id}:评级` }, { name: '奖金', from: `${id}:奖金` }, { name: '扣罚', from: `${id}:扣罚` }]
      const ok = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: 'G01 前后', columns: cols, rows: [{ 场景: '现行' }, { 场景: '改动后' }] }] })
      assert.equal(ok.value.found, undefined, JSON.stringify(ok.value.error ?? ok.value))
      const [before, after] = ok.meta.evidence[0].rows
      assert.equal(before.总分.v, value.total.before)
      assert.equal(after.总分.v, value.total.after)
      assert.equal(after.总分.run, value.scenarioRunId)
      assert.equal(before.总分.run, value.baselineRunId)
      assert.equal(after.奖金.v, value.bonus.after)
      assert.equal(before.评级, value.grade.before)
      // a number the model changes is refused
      const wrong = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: 'G01 前后', columns: cols, rows: [
        { 场景: '现行', 总分: value.total.before + 5 }, { 场景: '改动后' },
      ] }] })
      assert.ok(wrong.value.error, '改过的总分被退回')

      // this station's moved items, before and after, each score on its own run
      assert.match(value.itemTableId, /^tb_[0-9a-f]{12}$/)
      const items = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: 'G01 考核项前后', columns: [
        { name: '考核项' }, { name: '现行得分', from: `${value.itemTableId}:现行得分` }, { name: '改动后得分', from: `${value.itemTableId}:改动后得分` },
        { name: '现行失分', from: `${value.itemTableId}:现行失分` }, { name: '改动后失分', from: `${value.itemTableId}:改动后失分` },
      ], rows: [{ 考核项: '配送准时率' }] }] })
      assert.equal(items.value.found, undefined, JSON.stringify(items.value.error ?? items.value))
      const [moved] = items.meta.evidence[0].rows
      assert.equal(moved.现行得分.run, value.baselineRunId)
      assert.equal(moved.改动后得分.run, value.scenarioRunId)
      assert.ok(moved.改动后得分.v > moved.现行得分.v, '超时单少了，准时率得分上升')
      assert.ok(moved.改动后失分.v < moved.现行失分.v)
      // the stations the change moved, with the current side beside the changed one
      const stations = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: '受影响站点', columns: [
        { name: '站点', from: `${value.tableId}:站点` }, { name: '现行总分', from: `${value.tableId}:现行总分` }, { name: '改动后总分', from: `${value.tableId}:改动后总分` },
      ] }] })
      assert.equal(stations.value.found, undefined, JSON.stringify(stations.value.error ?? stations.value))
      const g01 = stations.meta.evidence[0].rows.find(row => String(row.站点).includes('G01') || row.站点 === t.runStore.get(value.baselineRunId).stationNames.G01)
      assert.equal(g01.现行总分.v, value.total.before)
      assert.equal(g01.改动后总分.v, value.total.after)

      const top = await scoreSimulate(t.svc, { station: 'G02', nextGrade: '配送准时率', city: '广州' })
      assert.equal(top.value.compareTableId, undefined, '没有场景运行就没有前后对比表')
      assert.equal(top.value.itemTableId, undefined)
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
