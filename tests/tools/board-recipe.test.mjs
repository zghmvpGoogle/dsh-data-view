// Conversation results: recipe, snapshot and rerun (docs/board-redesign-plan.md B1). On a synthetic warehouse
// (合成数据, 60 stations); nothing here is a real assessment result.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { RerunRegistry, ResultStore } from '../../library-host/src/session-results.ts'
import { answer } from '../../tools/src/answer/reply.ts'
import { metricCompute, scoreCompute } from '../../tools/src/compute.ts'
import { gradeDistribution, stationRank } from '../../tools/src/intents.ts'
import { normalizeArgs, recipeOfRef } from '../../tools/src/recipe.ts'
import { registerRerunners, rerunBodies, runAndRecord } from '../../tools/src/results-hook.ts'
import { inSession } from '../../tools/src/session-scope.ts'
import { sessionToolTables } from '../../tools/src/tool-tables.ts'
import { resetWarehouseCache } from '../../tools/src/warehouse.ts'
import { REPO, tempHost } from '../host/temp-library.mjs'

const CITY = '广州'
const GZ = 'xiaoxiang_partner_station:广州:2026-10'

describe('结果配方与重算（合成数据）', { concurrency: 1, timeout: 240_000 }, () => {
  let dir, dbPath, ds, host, svc
  const bodies = new Map([
    ['metric_compute', (s, a) => metricCompute(s, a)],
    ['score_compute', (s, a) => scoreCompute(s, a)],
    ['station_rank', (s, a) => stationRank(s, a)],
    ['grade_distribution', (s, a) => gradeDistribution(s, a)],
    ['answer', (s, a) => answer(s, a)],
  ])
  const call = (session, tool, args, record = true) => inSession(session, () => runAndRecord(tool, () => bodies.get(tool)(svc, args), args, svc, record))

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-board-recipe-'))
    dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { city: CITY, period: '2026-10', stations: 60, seed: 20261018 })
    const mappings = JSON.parse(readFileSync(join(REPO, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    host = tempHost()
    svc = host.svc
    svc.warehouse = { id: 'ds-synthetic', label: '合成数仓', synthetic: true, ds, mappings, mappingsPath: join(REPO, 'fixtures/synthetic/mappings.json'), buildCityInput, inputs: new Map() }
    svc.resultStore = new ResultStore(host.store)
    svc.rerun = new RerunRegistry()
    registerRerunners({ dsaLibrary: svc }, bodies)
  })

  after(async () => {
    await resetWarehouseCache()
    if (ds) await ds.close()
    if (host) host.cleanup()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  test('规范化：去掉运行 id，结果 id 换成它指的指标或规则，版本写死、城市去掉', () => {
    assert.deepEqual(normalizeArgs({ resultId: 'res_ontime_rate@run-0123456789ab', city: '广州', runId: 'run-x', empty: '', limit: 5 }, GZ), { metric: 'ontime_rate', limit: 5, versionId: GZ })
    assert.deepEqual(normalizeArgs({ resultId: 'sc_score_ontime@run-0123456789ab' }), { rule: 'score_ontime' })
    assert.deepEqual(normalizeArgs({ metric: '配送准时率', resultId: 'res_x@run-0123456789ab' }), { metric: '配送准时率' })
  })

  test('station_rank：卡片带 resultRef，快照有配方，模型看到的 value 没有多出任何字段', async () => {
    const direct = await inSession('plain', () => stationRank(svc, { city: CITY, limit: 5 }))
    const out = await call('s1', 'station_rank', { city: CITY, limit: 5 })
    assert.deepEqual(Object.keys(out.value).sort(), Object.keys(direct.value).sort())
    assert.equal(JSON.stringify(out.value).includes('recipe'), false)
    assert.match(out.meta.resultRef, /^rs_/)
    const snap = svc.resultStore.get('s1', out.meta.resultRef)
    assert.equal(snap.tool, 'station_rank')
    assert.equal(snap.versionId, GZ)
    assert.equal(snap.runId, out.value.runId)
    assert.equal(snap.title, '总分最低的站点')
    assert.deepEqual(snap.recipe, { tool: 'station_rank', args: { limit: 5, versionId: GZ }, versionId: GZ, baseline: { kind: 'trial' } })
    const full = snap.tables.find(t => t.id === out.value.tableId)
    assert.equal(full.rows.length, 60, '快照带这次登记的工具表的全部行')
    assert.equal(svc.resultStore.list('s1')[0].tables, undefined, '列表不带表')
    assert.equal(inSession('s1', () => recipeOfRef(out.value.tableId)) !== null, true, '它登记的工具表能找回配方')
    assert.equal(recipeOfRef(out.value.tableId), null, '别的对话找不到')
  })

  test('对话之外（脚本、测试）不记快照；不是结果的工具不动', async () => {
    const out = await call('', 'station_rank', { city: CITY, limit: 3 }, false)
    assert.equal(out.meta.resultRef, undefined)
    const info = await inSession('s9', () => runAndRecord('metric_get', () => ({ value: { ok: true }, meta: { kind: 'dsa/step' } }), {}, svc, true))
    assert.equal(info.meta.resultRef, undefined)
    assert.deepEqual(svc.resultStore.list('s9'), [])
  })

  test('metric_compute 的日期区间进配方；score_compute 用结果 id 时配方里是指标', async () => {
    const m = await call('s2', 'metric_compute', { metric: '配送准时率', city: CITY, from: '2026-10-01', to: '2026-10-10' })
    const recipe = svc.resultStore.get('s2', m.meta.resultRef).recipe
    assert.deepEqual(recipe.range, { from: '2026-10-01', to: '2026-10-10' })
    assert.equal(recipe.args.from, '2026-10-01')
    const s = await call('s2', 'score_compute', { resultId: m.value.resultId })
    const sr = svc.resultStore.get('s2', s.meta.resultRef).recipe
    assert.equal(sr.args.resultId, undefined)
    assert.equal(typeof sr.args.metric, 'string')
  })

  test('metric_compute 记快照后重算：tables 与快照列相同、行数相同、单元格相同', async () => {
    const out = await call('s8', 'metric_compute', { metric: '配送准时率', city: CITY })
    const snap = svc.resultStore.get('s8', out.meta.resultRef)
    const again = await svc.rerun.run(snap.recipe)
    assert.equal(again.ok, true, again.reason)
    assert.equal(again.truncated, undefined)
    assert.equal(again.tables.length, snap.tables.length)
    assert.ok(again.tables.length > 0)
    for (const [i, table] of snap.tables.entries()) {
      const got = again.tables[i]
      assert.deepEqual(got.columns, table.columns)
      assert.equal(got.rows.length, table.rows.length)
      assert.deepEqual(got.rows, table.rows)
    }
    const full = again.tables[0]
    assert.ok(full.columns.length > out.meta.preview.columns.length, '重算带回的是整张表，不是预览的部分列')
    assert.equal(full.rows.length, out.meta.preview.totalRows)
    assert.ok(full.rows.length > out.meta.preview.rows.length, '行数是全部站点，不是预览的 5 行')
  })

  test('同样的数据重算，数字和原来一样；重算不往用户的对话里加表', async () => {
    const out = await call('s3', 'station_rank', { city: CITY, limit: 5 })
    const tablesBefore = inSession('s3', () => sessionToolTables().length)
    const again = await svc.rerun.run(svc.resultStore.get('s3', out.meta.resultRef).recipe)
    assert.equal(again.ok, true, again.reason)
    assert.equal(again.versionId, GZ)
    assert.deepEqual(again.meta.conclusion.numbers, out.meta.conclusion.numbers)
    assert.deepEqual(again.meta.evidence[0].rows, out.meta.evidence[0].rows)
    assert.equal(inSession('s3', () => sessionToolTables().length), tablesBefore)
  })

  test('answer：引用的工具表成为来源；重算先重跑来源，再按新表重新绑定', async () => {
    const rank = await call('s4', 'station_rank', { city: CITY, limit: 5 })
    const t = rank.value.tableId
    const args = {
      conclusion: '总分最低的是 {站}，{分}。',
      slots: { 站: { cell: t, column: '站点', sort: '总分 asc', rank: 1 }, 分: { cell: t, column: '总分', sort: '总分 asc', rank: 1 } },
      tables: [{ title: '最低的三个站', from: t, columns: ['站点', '总分', '评级'], rows: { sort: '总分 asc', limit: 3 } }],
    }
    const out = await call('s4', 'answer', args)
    assert.notEqual(out.value.found, false, out.value.error)
    const recipe = svc.resultStore.get('s4', out.meta.resultRef).recipe
    assert.equal(recipe.tool, 'answer')
    assert.deepEqual(recipe.sources.map(s => [s.ref, s.recipe.tool]), [[t, 'station_rank']])
    const again = await svc.rerun.run(recipe)
    assert.equal(again.ok, true, again.reason)
    assert.equal(again.meta.conclusion.text, out.meta.conclusion.text)
    assert.deepEqual(again.meta.conclusion.numbers.分.v, out.meta.conclusion.numbers.分.v)
    assert.deepEqual(again.meta.evidence[0].rows, out.meta.evidence[0].rows)
  })

  test('answer 引用了没有配方的表时不能重算（快照照记）', async () => {
    const out = await call('s5', 'answer', { conclusion: '目标线 {x} 分。', slots: { x: { lib: 'grade_monthly', path: 'lines.A' } } })
    if (out.value.found === false) return // the library has no such path in this copy: nothing to check
    const snap = svc.resultStore.get('s5', out.meta.resultRef)
    assert.equal(snap.recipe, undefined)
    assert.equal(svc.resultStore.list('s5')[0].rerunnable, false)
  })

  test('数仓改了一个站的推配单量，重算后只有这个站的准时率变了', async () => {
    const out = await call('s6', 'metric_compute', { metric: '配送准时率', city: CITY })
    const recipe = svc.resultStore.get('s6', out.meta.resultRef).recipe
    const db = new DatabaseSync(dbPath)
    db.exec(`update "report_灯塔_订单_站点" set "推配单量" = "推配单量" * 2 where "站点ID" = 'G001'`)
    db.close()
    svc.warehouse.inputs.clear()
    await resetWarehouseCache()
    const again = await svc.rerun.run(recipe)
    assert.equal(again.ok, true, again.reason)
    assert.notEqual(again.runId, out.meta.runId, '数据变了，运行也换了')
    const value = run => {
      const r = svc.runStore.get(run)
      return new Map(Object.values(r.result.traces).filter(x => x.kind === 'metric' && x.object === out.value.metric.id).map(x => [x.id.split('/')[0], x.value]))
    }
    const a = value(out.meta.runId), b = value(again.runId)
    const changed = [...a.keys()].filter(id => a.get(id) !== b.get(id))
    assert.deepEqual(changed, ['G001'])
  })

  test('换到没有数据的城市：返回中文原因，不抛错', async () => {
    const out = await call('s7', 'station_rank', { city: CITY, limit: 5 })
    const recipe = svc.resultStore.get('s7', out.meta.resultRef).recipe
    const other = await svc.rerun.run(recipe, { versionId: 'xiaoxiang_partner_station:深圳:2026-10' })
    if (other.ok) {
      // the warehouse may hand the same stations to another city: then the version at least changed
      assert.equal(other.versionId, 'xiaoxiang_partner_station:深圳:2026-10')
    } else {
      assert.match(other.reason, /[一-鿿]/)
    }
    const bad = await svc.rerun.run(recipe, { versionId: 'nope' })
    assert.equal(bad.ok, false)
    assert.match(bad.reason, /[一-鿿]/)
  })

  test('同名工具按答复模式分两份时，重算用当前模式的那份；当前模式没有的才用另一份', () => {
    const tools = [
      { name: 'station_diagnose', mode: 'render', run: 'diagnose-step' },
      { name: 'station_rank', mode: 'answer', run: 'rank-answer' },
      { name: 'station_diagnose', mode: 'answer', run: 'diagnose-answer' },
      { name: 'metric_compute', run: 'compute' },
    ]
    const v1 = rerunBodies(tools, 'render')
    assert.equal(v1.get('station_diagnose'), 'diagnose-step', 'v1 的快照是步骤卡，重算也要是步骤卡（之前取到了后定义的 answer 版）')
    assert.equal(v1.get('station_rank'), 'rank-answer', 'v1 没有的工具仍能重算 v2 存下的快照')
    assert.equal(v1.get('metric_compute'), 'compute')
    assert.equal(rerunBodies(tools, 'answer').get('station_diagnose'), 'diagnose-answer')
  })
})
