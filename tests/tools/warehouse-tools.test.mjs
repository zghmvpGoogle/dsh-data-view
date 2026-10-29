// Data tools and compute tools against a synthetic warehouse. The warehouse is injected, so process.env is left alone
// except in the tests that deliberately read it (those restore it).
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { runCity } from '../../engine/src/run.ts'
import { catalogDescribe as fixtureDescribe, dataProfile as fixtureProfile, sqlQuery as fixtureQuery } from '../../fixtures/src/payloads.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { metricCompute, scoreCompute } from '../../tools/src/compute.ts'
import { batchHealth, catalogDescribe, catalogList, catalogListTool, dataProfile, dataProfileTool, literalSql, sqlQuery, sqlQueryTool } from '../../tools/src/data-tools.ts'
import { median } from '../../tools/src/run-util.ts'
import { exportFromRuns, renderFromRuns } from '../../tools/src/run-cards.ts'
import { cityInputFor, openWarehouseFromEnv, resetWarehouseCache } from '../../tools/src/warehouse.ts'
import { GZ, REPO, tempHost } from '../host/temp-library.mjs'

const PERIOD = '2026-10'
const CITY = '广州'
const STATIONS = 60
const LABEL = '合成数仓'
const TABLE = 'report_灯塔_订单_站点'

describe('数仓数据工具与计算', { concurrency: 1, timeout: 180_000 }, () => {
  let dir
  let dbPath
  let ds
  let wh
  let host
  let truth
  let tableRows

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-wh-tools-'))
    dbPath = join(dir, 'warehouse.db')
    const generated = generateWarehouse(dbPath, { city: CITY, period: PERIOD, stations: STATIONS, seed: 20261018 })
    truth = generated.truth
    tableRows = generated.tables
    const mappings = JSON.parse(readFileSync(join(REPO, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: LABEL })
    wh = { id: 'ds-synthetic', label: LABEL, synthetic: true, ds, mappings, mappingsPath: join(REPO, 'fixtures/synthetic/mappings.json'), buildCityInput, inputs: new Map() }
    host = tempHost()
    host.svc.warehouse = wh
  })

  after(async () => {
    await resetWarehouseCache()
    if (ds) await ds.close()
    if (host) host.cleanup()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  test('catalog_list 列出订单表，带列数和行数', async () => {
    const { value, meta } = await catalogList(wh)
    const table = value.tables.find(item => item.name === TABLE)
    assert.ok(table, value.tables.map(item => item.name).join(','))
    assert.equal(typeof table.columns, 'number')
    assert.ok(table.columns > 5)
    assert.equal(table.rows, Number(tableRows[TABLE]))
    assert.equal(value.dataSource, LABEL)
    assert.equal(value.synthetic, true)
    assert.equal(meta.kind, 'dsa/step')
    assert.equal(meta.tool, 'catalog_list')
    assert.ok(meta.preview.rows.some(row => row.name === TABLE))
    assert.ok(meta.facts.some(fact => fact.label === '数据来源' && fact.value === LABEL))
  })

  test('catalog_list 带每张表的列名，写查询不必逐表 catalog_describe', async () => {
    const { value } = await catalogList(wh)
    const table = value.tables.find(item => item.name === TABLE)
    const described = (await catalogDescribe(wh, { table: TABLE })).value.columns.map(column => column.name)
    assert.deepEqual(table.fields, described.slice(0, 40))
    assert.ok(value.tables.every(item => Array.isArray(item.fields) && item.fields.length === Math.min(item.columns, 40)))
    assert.match(value.next, /不必再逐表 catalog_describe/)
  })

  test('data_profile 给出本期站点名单的查询，sql_query 照抄就能跑，名单外站点不在里面', async () => {
    const { value } = await batchHealth(wh, { period: PERIOD, city: CITY })
    assert.equal(value.stationList.stations, value.stations)
    assert.doesNotMatch(value.stationList.sql, /\{\w+\}/)
    const listed = await sqlQuery(wh, { sql: value.stationList.sql })
    assert.equal(listed.value.found, undefined, JSON.stringify(listed.value))
    assert.equal(listed.value.rows, value.stations)
    // joined as a with clause, the daily table keeps only the listed stations
    const joined = await sqlQuery(wh, { sql: `with 名单 as (${value.stationList.sql}) select count(distinct o."站点ID") as n from "${TABLE}" o join 名单 on 名单.key = o."站点ID"` })
    assert.equal(joined.value.data[0].n, value.stations)
    assert.equal(literalSql("where a = {city} and b <= {to} and c = {n}", { city: "O'Hare", to: '2026-10-31', n: 3 }), "where a = 'O''Hare' and b <= '2026-10-31' and c = 3")
  })

  test('catalog_describe 返回列；不存在的表给出中文提示和相近表名', async () => {
    const { value, meta } = await catalogDescribe(wh, { table: TABLE })
    assert.equal(value.table, TABLE)
    assert.ok(value.columns.some(column => column.name === '推配单量' && /int/i.test(column.type)))
    assert.equal(value.rows, Number(tableRows[TABLE]))
    assert.equal(value.dataSource, LABEL)
    assert.equal(meta.kind, 'dsa/step')
    assert.equal(meta.tool, 'catalog_describe')
    assert.deepEqual(meta.preview.columns.map(column => column.key), ['field', 'type', 'sample'])
    assert.ok(meta.preview.rows.some(row => row.field === '站点ID'))

    const missing = await catalogDescribe(wh, { table: 'report_灯塔_订单' })
    assert.equal(missing.value.found, false)
    assert.match(missing.value.error, /表不存在：report_灯塔_订单/)
    assert.ok(missing.value.similar.includes(TABLE), missing.value.similar.join(','))
  })

  test('data_profile 行数正确，指定列带空值、去重、最小最大和样本', async () => {
    const { value, meta } = await dataProfile(wh, { table: TABLE, columns: '推配单量' })
    assert.equal(value.rows, Number(tableRows[TABLE]))
    assert.equal(value.columns.length, 1)
    const column = value.columns[0]
    assert.equal(column.name, '推配单量')
    assert.equal(typeof column.nulls, 'number')
    assert.equal(typeof column.distinct, 'number')
    assert.ok(column.distinct > 1)
    assert.equal(typeof column.min, 'number')
    assert.equal(typeof column.max, 'number')
    assert.ok(column.max >= column.min)
    assert.ok(Array.isArray(column.samples) && column.samples.length > 0)
    assert.equal(value.dataSource, LABEL)
    assert.equal(value.synthetic, true)
    assert.equal(meta.kind, 'dsa/health')
    assert.equal(meta.batch, LABEL)
    assert.equal(meta.tables[0].name, TABLE)
    assert.equal(meta.tables[0].rows, value.rows)
    assert.ok(meta.checks.some(check => check.name === '推配单量' && /空值/.test(check.detail) && /去重/.test(check.detail)))
  })

  test('sql_query 正常查询、写语句被拒、超过 200 行截断并标记', async () => {
    const ok = await sqlQuery(wh, { sql: 'select "城市名称" as name from "base_城市" order by "城市ID"' })
    assert.equal(ok.value.label, 'temporary')
    assert.equal(ok.value.truncated, false)
    assert.equal(ok.value.rows, 2)
    assert.equal(ok.value.dataSource, LABEL)
    assert.equal(ok.value.synthetic, true)
    assert.deepEqual(ok.value.data.map(row => row.name), ['广州', '深圳'])
    assert.equal(ok.meta.kind, 'dsa/step')
    assert.equal(ok.meta.tool, 'sql_query')
    assert.equal(ok.meta.facts[0].label, '结果标签')
    assert.match(ok.meta.facts[0].value, /临时口径/)
    const numbered = await sqlQuery(wh, { sql: 'select count(*) as n from "base_城市"' })
    assert.equal(numbered.meta.preview.rows[0].n.tag, 'temporary')

    const denied = await sqlQuery(wh, { sql: 'delete from "base_城市"' })
    assert.match(denied.value.error, /不允许|DELETE|只读/)
    assert.equal(denied.value.label, 'temporary')
    assert.equal(denied.value.dataSource, LABEL)
    assert.equal(denied.meta.status, 'warning')

    const wide = await sqlQuery(wh, { sql: `select * from "${TABLE}"` })
    assert.equal(wide.value.truncated, true)
    assert.equal(wide.value.rows, 200)
    assert.equal(wide.value.data.length, 200)
    assert.match(wide.meta.summary, /截断/)
    assert.ok(wide.meta.facts.some(fact => fact.label === '截断' && /200/.test(fact.value)))
  })

  test('score_compute 在数仓上算出 60 个站点，总分与 runCity(truth) 一致，重复调用复用同一次运行', async () => {
    const { value, meta } = await scoreCompute(host.svc, { rule: '配送准时率', city: CITY })
    assert.equal(value.stations, STATIONS)
    assert.equal(value.dataSource, LABEL)
    assert.equal(value.label, 'assumed')
    assert.match(value.note, /合成/)
    assert.equal(value.synthetic, true)
    assert.ok(Array.isArray(value.report.missing))
    assert.equal(meta.facts.find(fact => fact.label === '数据来源').value, LABEL)
    assert.match(meta.facts.find(fact => fact.label === '标签').value, /合成/)
    assert.match(meta.facts.find(fact => fact.label === '标签').value, /假设/)

    const lib = structuredClone(host.store.doc(GZ))
    const direct = runCity(lib, truth)
    const run = host.runStore.get(value.runId)
    assert.equal(run.stations, STATIONS)
    assert.match(run.label, /合成数仓/)
    const station = direct.scores.find(score => typeof score.total?.value === 'number')
    const got = run.result.scores.find(score => score.station === station.station)
    assert.equal(got.total.value, station.total.value, station.station)
    assert.equal((await scoreCompute(host.svc, { rule: '配送准时率', city: CITY })).value.runId, value.runId)
  })

  test('data_profile 按期间做数据体检：站点名单、日期覆盖、空值、期间外数据、映射', async () => {
    const { value, meta } = await dataProfileTool(host.svc, { period: PERIOD, city: CITY }, fixtureProfile)
    assert.equal(meta.kind, 'dsa/health')
    assert.match(meta.batch, new RegExp(`${LABEL} · ${PERIOD}`))
    assert.equal(value.stations, STATIONS)
    assert.equal(meta.coverage, '2026-10-01 至 2026-10-31')
    const check = name => meta.checks.find(c => c.name === name)
    assert.equal(check('站点名单').state, 'pass')
    assert.match(check('站点名单').detail, /60 个/)
    assert.equal(check('日期覆盖').state, 'pass')
    // A station that opened in the month has fewer days than the month; the check names it with its first day.
    const fresh = truth.stations.filter(station => station.facts?.newStationFirstDate)
    assert.ok(fresh.length > 0, 'the sample city has new stations')
    assert.equal(check('站点缺天').state, 'warning')
    assert.match(check('站点缺天').detail, new RegExp(`^${fresh.length} 个站点本期不满 31 天`))
    assert.match(check('站点缺天').detail, new RegExp(`${fresh[0].name}（${fresh[0].facts.newStationFirstDate.slice(5)} 起`))
    assert.equal(check('本期数据').state, 'pass', check('本期数据').detail)
    assert.ok(meta.tables.some(t => t.name === 'report_站点月度评级（上月）' && t.rows > 0), 'last month grades are checked on last month')
    const nulls = check('空值')
    assert.equal(nulls.state, 'warning', 'the generator writes NULLs')
    assert.doesNotMatch(nulls.detail, /按 0 计入/)
    assert.match(nulls.detail, /天为空/)
    assert.match(nulls.detail, /^\d+ 处空值，其中整月为空 \d+ 处：/)
    assert.match(nulls.detail, /天为空(?:：该度量缺值|，按其余天合计，可能少算)/)
    // each line is 表名：站名·列名（度量中文名）: the station of the station list, the measure of the library
    const measures = host.store.doc(GZ).measures.map(measure => measure.name)
    assert.ok(measures.some(name => nulls.detail.includes(`（${name}）`)), nulls.detail)
    assert.ok(truth.stations.some(station => nulls.detail.includes(`${station.name ?? station.id}·`)), nulls.detail)
    assert.equal(check('负值').state, 'pass', check('负值').detail)
    // rows outside the month name their table and the days, so the reader knows what the date filter drops
    const outside = check('期间外数据')
    assert.equal(outside.state, 'warning')
    assert.match(outside.detail, /^\d+ 行不在 2026-10：/, outside.detail)
    assert.match(outside.detail, /report_灯塔_订单_站点 \d+ 行（2026-09-30、2026-11-01）/, outside.detail)
    // last month's safety rows (history the consecutive-month rule reads) are one item, not a list of days
    assert.match(outside.detail, /report_安全驾驶 \d+ 行（上月 2026-09 整月，另有 2026-11-01）/, outside.detail)
    assert.match(outside.detail, /取数时按日期过滤，不计入$/)
    // stray stations carry their name and why the station list leaves them out (lookupSql of the entity mapping)
    const strays = check('名单外站点')
    assert.equal(strays.state, 'warning')
    assert.match(strays.detail, /已停用站（Z001，\d{4}-\d{2}-\d{2} 停用）/, strays.detail)
    assert.match(strays.detail, /外城站（Z002，别的城市：深圳）/, strays.detail)
    assert.equal(check('字段映射').state, 'pass')
    assert.equal(check('映射验证').state, 'pass')
    assert.equal(check('数据性质').state, 'warning')
    assert.ok(meta.tables.some(t => t.name === 'report_灯塔_订单_站点' && t.rows > 0))
    assert.ok(value.warnings.some(w => /空值/.test(w)))
    // the same without arguments uses the current library period; a table still gets the table profile
    assert.equal((await dataProfileTool(host.svc, {}, fixtureProfile)).meta.batch, meta.batch)
    assert.equal((await dataProfileTool(host.svc, { table: 'report_蓄客' }, fixtureProfile)).value.table, 'report_蓄客')
    assert.match(JSON.stringify((await dataProfileTool(host.svc, { period: '2026/10' }, fixtureProfile)).value), /YYYY-MM/)
  })

  test('render 和 export_excel 引用数仓运行时写合成数仓，不写样例数据', async () => {
    const s = await scoreCompute(host.svc, { rule: '配送准时率', city: CITY })
    const args = { components: [{ type: 'conclusion', refs: [s.value.resultId] }, { type: 'table', ref: s.value.resultId }] }
    const { meta } = await renderFromRuns(host.svc, args)
    assert.match(meta.batch, /合成数仓/)
    assert.match(meta.conclusion.text, /^合成数仓的/)
    assert.ok(meta.risks.some(r => /合成数据/.test(r.title)))
    assert.ok(meta.assumptions.some(a => /合成/.test(a.text)))
    assert.ok(!JSON.stringify(meta).includes('样例'), 'no 样例 wording on a warehouse run')
    const exported = exportFromRuns(host.svc, { resultIds: [s.value.resultId] })
    assert.ok(!JSON.stringify(exported).includes('样例数据'))
    assert.match(JSON.stringify(exported), /合成数仓\.xlsx/)
  })

  test('多城市版本逐城取数并合并站点', async () => {
    const calls = []
    const fake = {
      ...wh, inputs: new Map(),
      buildCityInput: async opts => {
        calls.push(opts.city)
        const ids = opts.city === '中山' ? ['Z2', 'Z1'] : ['H1']
        return {
          input: { versionId: opts.versionId, facts: { source: LABEL }, stations: ids.map(id => ({ id })) },
          report: { stations: ids.length, measures: [{ id: 'm', mapped: true, nulls: 1 }], params: 1, queries: 2, missing: [{ station: ids[0], measure: 'm' }], elapsedMs: 1 },
        }
      },
    }
    const entry = { versionId: '2026-10:中山', period: '2026-10', scope: { values: ['中山', '珠海'] } }
    const built = await cityInputFor(fake, {}, entry)
    assert.deepEqual(calls, ['中山', '珠海'])
    assert.deepEqual(built.input.stations.map(s => s.id), ['H1', 'Z1', 'Z2'])
    assert.equal(built.report.stations, 3)
    assert.equal(built.report.missing.length, 2)
    assert.equal(built.report.measures[0].nulls, 2)
    assert.equal(await cityInputFor(fake, {}, entry), built, 'the same version reuses the fetch')
    assert.equal(calls.length, 2)
  })

  test('metric_compute 核对一个指标的最低、中位、最高，并与计分共用同一次运行', async () => {
    const scored = await scoreCompute(host.svc, { rule: '配送准时率', city: CITY })
    const { value, meta } = await metricCompute(host.svc, { metric: '配送准时率', city: CITY })
    assert.equal(value.runId, scored.value.runId, 'same version and warehouse input reuse the run')
    assert.equal(value.dataSource, LABEL)
    assert.match(value.note, /合成/)
    assert.equal(meta.facts.find(fact => fact.label === '数据来源').value, LABEL)
    const lib = structuredClone(host.store.doc(GZ))
    const direct = runCity(lib, truth)
    const values = Object.values(direct.traces).filter(trace => trace.kind === 'metric' && trace.object === 'delivery_on_time_rate' && typeof trace.value === 'number').map(trace => trace.value)
    assert.equal(values.length, STATIONS)
    assert.equal(value.stats.min.value, Math.min(...values))
    assert.equal(value.stats.max.value, Math.max(...values))
    assert.equal(value.stats.median, median(values))
    assert.equal(value.stations, values.length)
    assert.ok(Array.isArray(value.report.missing))
  })

  test('metric_compute 按 from/to 只读那几天：上旬是单独的运行，标日期区间试算，月度列照整月并列出', async () => {
    const month = await metricCompute(host.svc, { metric: '配送准时率', city: CITY })
    const { value, meta } = await metricCompute(host.svc, { metric: '配送准时率', city: CITY, from: '2026-10-01', to: '2026-10-10' })
    assert.notEqual(value.runId, month.value.runId, 'a date range is its own run')
    assert.notEqual(value.resultId, month.value.resultId)
    assert.equal(value.range.from, '2026-10-01')
    assert.equal(value.range.to, '2026-10-10')
    assert.match(value.range.trial, /试算/)
    assert.match(meta.summary, /10-01 至 10-10（10 天）/)
    assert.match(meta.facts.find(fact => fact.label === '统计区间').value, /不是月度考核结果/)
    // The run's input holds the warehouse sums of those ten days, not the month.
    const run = host.svc.runStore.get(value.runId)
    assert.deepEqual(run.input.facts.range, { from: '2026-10-01', to: '2026-10-10' })
    const sums = await ds.query(`select "站点ID" as key, sum("推配单量") as value from "${TABLE}" where "日期" >= {from} and "日期" <= {to} group by "站点ID"`, { from: '2026-10-01', to: '2026-10-10' })
    const byStation = new Map(sums.rows.map(row => [String(row.key), Number(row.value)]))
    for (const station of run.input.stations) assert.equal(station.measures.pushed_delivery_orders, byStation.get(station.id), station.id)
    assert.ok(run.input.stations.every(station => station.days.every(day => day.date >= '2026-10-01' && day.date <= '2026-10-10')))
    // Month-column measures cannot be split; the fetch says which ones stayed whole-month.
    assert.ok(value.range.wholeMonth.includes('effective_scheduled_riders'), value.range.wholeMonth.join(','))
    assert.ok(!value.range.wholeMonth.includes('pushed_delivery_orders'))
    // score_compute on that result stays on the ten days and says so.
    const scored = await scoreCompute(host.svc, { resultId: value.resultId })
    assert.equal(scored.value.runId, value.runId)
    assert.equal(scored.value.range.to, '2026-10-10')
    assert.match(scored.meta.summary, /10 天/)
    // Score bands cover every assessed station; the stations below 80 come with their score traces.
    assert.equal(scored.value.bands.reduce((n, band) => n + band.stations, 0), scored.value.assessed)
    assert.equal(scored.value.bands[0].stations + scored.value.bands[1].stations, scored.value.stats.below80)
    assert.equal(scored.value.below80Stations.length, Math.min(30, scored.value.stats.below80))
    assert.ok(scored.value.below80Stations.every(row => row.score < 80 && /\/score\//.test(row.trace)))
    // The whole month written as dates is the month; a date outside the version's month is refused, not ignored.
    const whole = await metricCompute(host.svc, { metric: '配送准时率', city: CITY, from: '2026-10-01', to: '2026-10-31' })
    assert.equal(whole.value.runId, month.value.runId)
    assert.equal(whole.value.range, undefined)
    const outside = await metricCompute(host.svc, { metric: '配送准时率', city: CITY, from: '2026-09-25', to: '2026-10-05' })
    assert.match(JSON.stringify(outside.value), /不在这个方案版本的考核月 2026-10/)
    const backwards = await metricCompute(host.svc, { metric: '配送准时率', city: CITY, from: '2026-10-10', to: '2026-10-01' })
    assert.match(JSON.stringify(backwards.value), /晚于/)
  })

  test('未设置数据源时仍走样例：计算的 dataSource 是 sample，数据工具回落到 fixture', async () => {
    const savedSource = process.env.DSA_DATASOURCE
    const savedMappings = process.env.DSA_MAPPINGS
    delete process.env.DSA_DATASOURCE
    delete process.env.DSA_MAPPINGS
    await resetWarehouseCache()
    const plain = tempHost()
    try {
      const { value } = await metricCompute(plain.svc, { metric: '配送准时率', city: CITY })
      assert.equal(value.dataSource, 'sample')
      assert.equal(value.label, 'assumed')
      assert.match(value.note, /样例/)
      assert.equal(value.report, undefined)
      // The sample city is one month in total: a date range is reported as not applied, never silently dropped.
      const ranged = await metricCompute(plain.svc, { metric: '配送准时率', city: CITY, from: '2026-10-01', to: '2026-10-10' })
      assert.equal(ranged.value.runId, value.runId)
      assert.match(ranged.value.rangeNotApplied, /整月/)
      assert.match(ranged.meta.facts.find(fact => fact.label === '统计区间').value, /没有按 2026-10-01 至 2026-10-10 截取/)
      const listed = await catalogListTool(plain.svc, {}, () => fixtureDescribe('biz.orders'))
      assert.deepEqual(listed, fixtureDescribe('biz.orders'))
      const queried = await sqlQueryTool(plain.svc, { sql: 'select 1' }, a => fixtureQuery(a.sql))
      assert.equal(queried.value.rows, 12)
      assert.equal(queried.value.label, 'temporary')
    } finally {
      plain.cleanup()
      if (savedSource === undefined) delete process.env.DSA_DATASOURCE
      else process.env.DSA_DATASOURCE = savedSource
      if (savedMappings === undefined) delete process.env.DSA_MAPPINGS
      else process.env.DSA_MAPPINGS = savedMappings
      await resetWarehouseCache()
    }
  })

  test('DSA_DATASOURCE 未配映射时默认合成映射，并标 synthetic', async () => {
    const savedSource = process.env.DSA_DATASOURCE
    const savedMappings = process.env.DSA_MAPPINGS
    process.env.DSA_DATASOURCE = `sqlite:${dbPath}`
    delete process.env.DSA_MAPPINGS
    await resetWarehouseCache()
    try {
      const opened = await openWarehouseFromEnv(process.env, REPO)
      assert.ok(opened)
      assert.equal(opened.synthetic, true)
      assert.equal(opened.label, LABEL)
      assert.match(opened.mappingsPath, /fixtures\/synthetic\/mappings\.json$/)
      const names = (await opened.ds.tables()).map(table => table.name)
      assert.ok(names.includes(TABLE))
    } finally {
      await resetWarehouseCache()
      if (savedSource === undefined) delete process.env.DSA_DATASOURCE
      else process.env.DSA_DATASOURCE = savedSource
      if (savedMappings === undefined) delete process.env.DSA_MAPPINGS
      else process.env.DSA_MAPPINGS = savedMappings
    }
  })
})
