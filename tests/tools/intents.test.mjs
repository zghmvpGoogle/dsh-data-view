// Intent tools of the answer mode (docs/review-2026-10-29.md §6.3, plan 1.3): on a synthetic warehouse (合成数据, 60
// stations) every number on the card equals the engine run it comes from. Nothing here is a real assessment result.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { diagnoseCard, gradeDistribution, simulateCard, stationRank } from '../../tools/src/intents.ts'
import { loadRun } from '../../tools/src/run-util.ts'
import { scoreCompute } from '../../tools/src/compute.ts'
import { toolTable } from '../../tools/src/tool-tables.ts'
import { resetWarehouseCache } from '../../tools/src/warehouse.ts'
import { reconcileTool } from '../../tools/src/reconcile.ts'
import { metricQuery } from '../../tools/src/metric-query.ts'
import { ReconcileStore } from '../../library-host/src/reconciliations.ts'
import { REPO, tempHost } from '../host/temp-library.mjs'

const CITY = '广州'

describe('意图工具（合成数据）', { concurrency: 1, timeout: 240_000 }, () => {
  let dir, ds, host

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-intents-'))
    const dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { city: CITY, period: '2026-10', stations: 60, seed: 20261018 })
    const mappings = JSON.parse(readFileSync(join(REPO, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    host = tempHost()
    host.svc.warehouse = { id: 'ds-synthetic', label: '合成数仓', synthetic: true, ds, mappings, mappingsPath: join(REPO, 'fixtures/synthetic/mappings.json'), buildCityInput, inputs: new Map() }
  })

  after(async () => {
    await resetWarehouseCache()
    if (ds) await ds.close()
    if (host) host.cleanup()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  const ok = out => {
    assert.notEqual(out.value.found, false, out.value.error)
    assert.equal(out.meta.kind, 'dsa/render')
    return out
  }
  const engine = out => {
    const { run, doc } = loadRun(host.svc, out.value.runId)
    const name = id => run.stationNames[id] ?? id
    const group = (id, field) => run.input.stations.find(s => s.id === id).group[field]
    const totals = run.result.scores.filter(s => typeof s.total.value === 'number').map(s => ({ id: s.station, name: name(s.station), total: s.total.value, trace: s.total.trace }))
    const gradeOf = new Map(run.result.grades.map(g => [g.station, g.grade]))
    return { run, doc, name, group, totals, gradeOf, ladder: doc.gradeRules[0].grades.map(g => g.name) }
  }
  const table = (out, title) => out.meta.evidence.find(e => e.type === 'table' && e.title.startsWith(title))
  const cells = (t, label) => t.rows.map(r => r[`c${t.columns.findIndex(c => c.label === label)}`])

  test('station_rank 最差：名单、总分、评级、极差数都等于引擎；卡片标“合成数据”', async () => {
    const out = ok(await stationRank(host.svc, { city: CITY, limit: 5 }))
    const e = engine(out)
    const lowest = [...e.totals].sort((a, b) => a.total - b.total).slice(0, 5)
    const listed = table(out, '总分最低的站点')
    assert.deepEqual(cells(listed, '站点'), lowest.map(s => s.name))
    assert.deepEqual(cells(listed, '总分').map(c => c.v), lowest.map(s => s.total))
    assert.deepEqual(cells(listed, '总分').map(c => c.trace), lowest.map(s => s.trace))
    assert.deepEqual(cells(listed, '评级'), lowest.map(s => e.gradeOf.get(s.id)))
    const n = out.meta.conclusion.numbers
    assert.equal(n.分.v, lowest[0].total)
    assert.ok(out.meta.conclusion.text.includes(lowest[0].name))
    const worst = e.ladder.at(-1)
    assert.equal(n.端数.v, [...e.gradeOf.values()].filter(g => g === worst).length)
    const grades = table(out, '评级分布')
    for (const [i, g] of cells(grades, '评级').entries()) {
      const expected = [...e.gradeOf.values()].filter(x => (x ?? '无评级') === g).length
      assert.equal(cells(grades, '站数')[i].v, expected, g)
    }
    // the items table counts the listed stations' two largest losses
    const items = table(out, '名单站点的主要失分项')
    const tops = [...cells(listed, '第一失分项'), ...cells(listed, '第二失分项')].filter(x => x !== '—')
    assert.equal(cells(items, '站数').reduce((a, c) => a + c.v, 0), tops.length)
    assert.ok(out.meta.risks.some(r => r.title === '合成数据，不是真实结果'))
    assert.match(out.value.reply, /1–3 句/)
  })

  test('station_rank 最好、带区域条件：只列该区域，第一名是区域最高分', async () => {
    const probe = engine(ok(await stationRank(host.svc, { city: CITY })))
    const region = probe.group(probe.totals[0].id, '排名区域')
    const out = ok(await stationRank(host.svc, { city: CITY, order: 'best', where: `排名区域 = ${region}`, limit: 3 }))
    const e = engine(out)
    const inRegion = e.totals.filter(s => e.group(s.id, '排名区域') === region).sort((a, b) => b.total - a.total)
    const listed = table(out, '总分最高的站点')
    assert.deepEqual(cells(listed, '站点'), inRegion.slice(0, 3).map(s => s.name))
    assert.ok(cells(listed, '排名区域').every(r => r === region))
    assert.equal(out.meta.conclusion.numbers.分.v, inRegion[0].total)
    assert.equal(out.meta.conclusion.numbers.端数?.v ?? 0, inRegion.filter(s => e.gradeOf.get(s.id) === e.ladder[0]).length)
  })

  test('station_rank 站点表：安全线、距安全线、权重项失分、调节项合计、调级等于引擎，where 和 columns 一次出名单', async () => {
    const out = ok(await stationRank(host.svc, { city: CITY, limit: 60, where: '站点难度 = D 且 距安全线 < 0', columns: ['安全线', '距安全线', '权重项失分', '调节项合计', '调级', '安全管理调分'] }))
    const e = engine(out)
    const gradeBy = new Map(e.run.result.grades.map(g => [g.station, g]))
    const below = e.totals.filter(s => e.group(s.id, '站点难度') === 'D' && s.total < gradeBy.get(s.id).line.safetyLine).sort((a, b) => a.total - b.total)
    assert.ok(below.length > 0)
    const listed = table(out, '总分最低的站点')
    assert.deepEqual(cells(listed, '站点'), below.map(s => s.name))
    // tableId is what an answer cites next: the kept stations only, the whole board beside it
    assert.equal(toolTable(out.value.tableId).rows.length, below.length)
    assert.equal(toolTable(out.value.allStationsTableId).rows.length, e.run.input.stations.length)
    assert.equal(ok(await stationRank(host.svc, { city: CITY, limit: 5 })).value.allStationsTableId, undefined)
    for (const [i, s] of below.entries()) {
      const g = gradeBy.get(s.id)
      const items = e.run.result.scores.find(x => x.station === s.id).items
      const weight = items.filter(it => it.category === 'weight' && it.assessed && typeof it.score.value === 'number').reduce((a, it) => a + it.effectiveWeight * (100 - it.score.value) / 100, 0)
      const adjust = items.filter(it => it.category === 'adjust' && typeof it.score.value === 'number').reduce((a, it) => a + it.score.value, 0)
      assert.equal(cells(listed, '安全线')[i].v, g.line.safetyLine)
      assert.ok(Math.abs(cells(listed, '距安全线')[i].v - (s.total - g.line.safetyLine)) < 1e-9)
      assert.ok(Math.abs(cells(listed, '权重项失分')[i].v - weight) < 1e-9)
      assert.ok(Math.abs(cells(listed, '调节项合计')[i].v - adjust) < 1e-9)
      assert.equal(cells(listed, '调级')[i].v, g.steps)
      assert.equal(cells(listed, '安全管理调分')[i].v, items.find(it => it.rule === 'score_safety').score.value)
    }
    // 调级 counts down in negatives; in (…) picks several regions
    const down = ok(await stationRank(host.svc, { city: CITY, limit: 60, where: '排名区域 in (广州-C, 广州-D) 且 调级 <= -1', columns: ['调级', '配送刷单量', '虚假补时单量'] }))
    const de = engine(down)
    const stepped = de.run.result.grades.filter(g => ['广州-C', '广州-D'].includes(de.group(g.station, '排名区域')) && g.steps <= -1 && typeof de.run.result.scores.find(x => x.station === g.station).total.value === 'number')
    assert.equal(cells(table(down, '总分最低的站点'), '站点').length, stepped.length)
  })

  test('station_rank 按指标：按指标方向排，值和中位数等于引擎 trace', async () => {
    for (const [metric, id, worstIsLow] of [['配送准时率', 'delivery_on_time_rate', true], ['复合严重超时率', 'severe_timeout_rate', false]]) {
      const out = ok(await stationRank(host.svc, { city: CITY, by: metric, limit: 3 }))
      const e = engine(out)
      const values = e.run.result.scores.map(s => ({ name: e.name(s.station), v: e.run.result.traces[`${s.station}/metric/${id}`]?.value })).filter(x => typeof x.v === 'number')
      values.sort((a, b) => (worstIsLow ? a.v - b.v : b.v - a.v))
      const listed = table(out, `${metric}最差的站点`)
      assert.deepEqual(cells(listed, metric).map(c => c.v), values.slice(0, 3).map(x => x.v), metric)
      assert.equal(out.meta.conclusion.numbers.值.v, values[0].v)
      const sorted = values.map(x => x.v).sort((a, b) => a - b)
      const mid = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
      assert.ok(Math.abs(out.meta.conclusion.numbers.中位.v - mid) < 1e-12)
    }
    assert.match((await stationRank(host.svc, { city: CITY, by: '需求单量' })).value.error, /没有好坏方向/)
  })

  test('grade_distribution：总数、各级站数、按区域交叉表和全市行都等于引擎', async () => {
    const out = ok(await gradeDistribution(host.svc, { city: CITY }))
    const e = engine(out)
    const all = e.run.result.scores.map(s => s.station)
    const n = out.meta.conclusion.numbers
    assert.equal(n.总数.v, all.length)
    const grades = [...e.ladder, ...(all.some(id => !e.gradeOf.get(id)) ? ['无评级'] : [])]
    const count = (ids, g) => ids.filter(id => (e.gradeOf.get(id) ?? '无评级') === g).length
    for (const [i, g] of grades.entries()) if (count(all, g)) assert.equal(n[`n${i}`].v, count(all, g), g)
    const cross = table(out, '各排名区域评级分布')
    for (const [r, region] of cells(cross, '排名区域').entries()) {
      const ids = region === '全市' ? all : all.filter(id => e.group(id, '排名区域') === region)
      assert.equal(cells(cross, '站数')[r].v, ids.length, region)
      for (const g of grades) assert.equal(cells(cross, g)[r].v, count(ids, g), `${region} ${g}`)
    }
    assert.equal(cells(cross, '排名区域').at(-1), '全市')
    const a = ok(await gradeDistribution(host.svc, { city: CITY, by: '站点难度', where: '站点难度 = A' }))
    assert.equal(a.meta.conclusion.numbers.总数.v, all.filter(id => e.group(id, '站点难度') === 'A').length)
    assert.deepEqual(cells(table(a, '各站点难度评级分布'), '站点难度'), ['A', '全市'])
  })

  test('grade_distribution 的得分分档按 by 分组，没有总分的站也算进自己的区域', async () => {
    const probe = engine(ok(await stationRank(host.svc, { city: CITY })))
    const input = structuredClone(probe.run.input)
    const gap = probe.totals[0].id
    delete input.stations.find(s => s.id === gap).measures.normal_attendance_riders
    const gapped = await host.svc.runStore.compute(probe.run.versionId, input)
    const sc = await scoreCompute(host.svc, { rule: '配送准时率', resultId: `res_delivery_on_time_rate@${gapped.id}` })
    assert.notEqual(sc.value.found, false, sc.value.error)
    const run = loadRun(host.svc, gapped.id).run
    const group = (id, f) => run.input.stations.find(s => s.id === id).group[f]
    const scored = run.result.scores.filter(s => s.items.some(i => i.rule === sc.value.rule.id && typeof i.score.value === 'number')).map(s => s.station)
    for (const [key, field] of [['bandTableId', '排名区域'], ['difficultyBandTableId', '站点难度']]) {
      const t = toolTable(sc.value[key])
      for (const row of t.rows.filter(r => r.region !== '全市')) assert.equal(row.stations.v, scored.filter(id => group(id, field) === row.region).length, `${field} ${row.region}`)
      assert.ok(!t.rows.some(r => /^无/.test(r.region)), 'the station without a total stays in its own group')
    }
    const byDifficulty = ok(await gradeDistribution(host.svc, { city: CITY, by: '站点难度', rule: '虚假点送达' }))
    assert.ok(table(byDifficulty, '虚假点送达 得分分档（各站点难度）'))
    // asked about an item, the card answers with its score bands, not the grade counts (真实库冒烟)
    assert.equal(byDifficulty.meta.evidence[0].title, '虚假点送达 得分分档（各站点难度）')
    assert.match(byDifficulty.meta.conclusion.text, /^虚假点送达 得分（全市 \{站数\} 个站点）：低于 60 分 \{b0\} 个，/)
    const bands = toolTable(byDifficulty.value.bandTableId)
    const all = bands.rows.find(r => r.region === '全市')
    assert.equal(byDifficulty.meta.conclusion.numbers.站数.v, all.stations.v)
  })

  test('station_diagnose 卡片：总分和失分等于引擎，评级过程列出覆盖或调级', async () => {
    const probe = engine(ok(await stationRank(host.svc, { city: CITY })))
    // a station whose grade an override or a 调级 item moved, else the lowest
    const moved = probe.run.result.grades.find(g => g.grade !== g.baseGrade || g.steps) ?? probe.run.result.grades.find(g => g.station === probe.totals[0].id)
    const out = ok(await diagnoseCard(host.svc, { station: moved.station, city: CITY }))
    const e = engine(out)
    const score = e.run.result.scores.find(s => s.station === moved.station)
    assert.ok(out.meta.conclusion.text.startsWith(e.name(moved.station)))
    assert.equal(out.meta.conclusion.numbers.总分.v, score.total.value)
    assert.equal(out.meta.conclusion.numbers.总分.trace, score.total.trace)
    const steps = table(out, '评级过程')
    assert.equal(cells(steps, '评级').at(-1), moved.grade)
    if (moved.grade !== moved.baseGrade) assert.ok(cells(steps, '步骤').length > 1, 'the step that moved the grade is listed')
    const losses = table(out, '失分最多的考核项')
    const lost = cells(losses, '失分').map(c => c.v)
    assert.deepEqual(lost, [...lost].sort((a, b) => b - a))
    assert.equal(out.meta.conclusion.numbers.失1.v, lost[0])
    // 第十轮发现 43: a station a 调级 item pushed down says so, instead of only its total against the safety line
    const down = probe.run.result.grades.find(g => g.steps < 0 && g.grade !== g.baseGrade)
    assert.ok(down, 'the synthetic city has a station a 调级 item moved down')
    const card = ok(await diagnoseCard(host.svc, { station: down.station, city: CITY }))
    assert.deepEqual(cells(table(card, '评级过程'), '步骤'), ['基础评级', '调级'])
    assert.match(card.meta.conclusion.text, new RegExp(`评级 ${down.grade}（调级：.+触发调级`))
  })

  test('score_simulate 卡片：度量改前改后、总分前后等于两次运行', async () => {
    const probe = engine(ok(await stationRank(host.svc, { city: CITY })))
    const station = probe.totals.sort((a, b) => a.total - b.total)[0].id
    const out = ok(await simulateCard(host.svc, { station, changes: [{ measure: 'late_delivery_orders', delta: -50 }], city: CITY }))
    const base = loadRun(host.svc, out.value.baselineRunId).run
    const scenario = loadRun(host.svc, out.value.scenarioRunId).run
    const n = out.meta.conclusion.numbers
    const measure = base.input.stations.find(s => s.id === station).measures.late_delivery_orders
    assert.equal(n.度前.v, measure)
    assert.equal(n.度后.v, measure - 50)
    assert.equal(scenario.input.stations.find(s => s.id === station).measures.late_delivery_orders, measure - 50)
    assert.equal(n.总前.v, base.result.scores.find(s => s.station === station).total.value)
    assert.equal(n.总后.v, scenario.result.scores.find(s => s.station === station).total.value)
    assert.ok(table(out, '改动的度量') && table(out, '本站前后对比'))
  })

  test('score_simulate 卡片：站点缺权重项的度量时，改动前后都没有总分，卡片说明缺什么', async () => {
    const probe = engine(ok(await stationRank(host.svc, { city: CITY })))
    const station = probe.totals.sort((a, b) => a.total - b.total)[0].id
    const input = structuredClone(probe.run.input)
    delete input.stations.find(s => s.id === station).measures.normal_attendance_riders
    const gapped = await host.svc.runStore.compute(probe.run.versionId, input)
    const out = ok(await simulateCard(host.svc, { station, changes: [{ measure: 'late_delivery_orders', delta: -50 }], runId: gapped.id, city: CITY }))
    assert.match(out.meta.conclusion.text, /改动前后都算不出总分和评级（排班出勤准确率：/)
    assert.equal(out.meta.conclusion.numbers.总前, undefined)
  })

  test('reconcile：合成数仓没有官方结算表时自动用合成结算，标合成数据，不停下来要文件', async () => {
    const svc = { ...host.svc, reconcileStore: new ReconcileStore(host.store, join(dir, 'runs')) }
    const out = await reconcileTool(svc, { city: CITY })
    assert.notEqual(out.value.found, false, out.value.error)
    assert.match(out.value.autoSynthetic, /合成/)
    assert.equal(out.value.dataLabel, '合成数据')
    assert.ok(out.value.differences > 0)
    // the settlement a synthetic warehouse keeps beside its database (scripts/synthetic/official.mjs) is used first
    const { makeOfficial } = await import('../../scripts/synthetic/official.mjs')
    const { run, doc } = loadRun(host.svc, out.value.runId)
    writeFileSync(join(dir, 'official.csv'), makeOfficial({ truth: run.input, lib: doc }).csv)
    const beside = await reconcileTool({ ...svc, warehouse: { ...host.svc.warehouse, path: join(dir, 'warehouse.db') } }, { city: CITY })
    assert.equal(beside.value.differences, 0, beside.value.summary)
    assert.match(beside.value.officialFile, /official\.csv/)
  })

  test('metric_query：度量按方案统计窗口取数时说明不是整月，并指向原始列（h16）', async () => {
    const out = await metricQuery(host.svc, { metrics: ['薪资工单无效关单次数'], by: '站点难度', city: CITY })
    assert.notEqual(out.value.found, false, out.value.error)
    const [note] = out.value.statisticsWindow
    assert.match(note, /invalid_salary_closes 按方案统计窗口 2026-10-01 至 2026-10-28 取数（考核口径），不是 2026-10-01 至 2026-10-31 整月/)
    assert.match(note, /sql_query 对 report_客诉工单 按 日期 在 2026-10-01 至 2026-10-31 取 sum\("薪资工单无效关单次数"\)/)
    assert.ok(out.meta.facts.some(f => f.label === '统计窗口'))
    const plain = await metricQuery(host.svc, { metrics: ['推配送订单'], city: CITY })
    assert.equal(plain.value.statisticsWindow, undefined)
  })

  test('拒绝：order、limit、日期区间写错时说明原因', async () => {
    assert.match((await stationRank(host.svc, { city: CITY, order: '中间' })).value.error, /worst/)
    assert.match((await stationRank(host.svc, { city: CITY, limit: 0 })).value.error, /1–60/)
    assert.match((await stationRank(host.svc, { city: CITY, from: '2026-10-01' })).value.error, /metric_query/)
    assert.match((await gradeDistribution(host.svc, { city: CITY, by: '城市' })).value.error, /排名区域 或 站点难度/)
    assert.match((await gradeDistribution(host.svc, { city: CITY, where: '站点难度 = Z' })).value.error, /没有站点/)
    assert.ok(toolTable)
  })
})
