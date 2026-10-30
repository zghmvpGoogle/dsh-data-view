// 整段 SQL 的映射行（Phase 3.3 后续，合成数据）：事实表只存代理键时，度量、按日度量、参数、事实都能用关联查询取数。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { buildCityInput, measureSql, openDataSource } from '../../datasource/src/index.ts'

const JOIN = 'join dim s on s.sk = f.sk'
const ENTITY = { kind: 'entity', target: 'station', sql: 'select cd as key, nm as name from dim where city = {city}' }
const MONTH = { kind: 'measure', target: 'pushed_delivery_orders', sql: `select s.cd as key, sum(f.v) as value from fact f ${JOIN} where f.dt between {from} and {to} group by s.cd`, dailySql: `select s.cd as key, f.dt as date, sum(f.v) as value from fact f ${JOIN} where f.dt between {from} and {to} group by s.cd, f.dt` }
const LIB = { measures: [{ id: 'pushed_delivery_orders' }, { id: 'travel_distance' }] }

describe('整段 SQL 映射', () => {
  let dir, ds
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-loader-sql-'))
    const db = new DatabaseSync(join(dir, 'w.db'))
    db.exec(`create table dim (sk integer, cd text, nm text, city text);
      insert into dim values (11, 'G1', '一站', '广州'), (12, 'G2', '二站', '广州'), (13, 'S1', '深站', '深圳');
      create table fact (sk integer, dt text, v integer);
      insert into fact values (11, '2026-10-01', 5), (11, '2026-10-02', 7), (12, '2026-10-01', 3), (13, '2026-10-01', 9), (11, '2026-09-30', 100);
      create table mth (sk integer, m text, km real, tgt real);
      insert into mth values (11, '2026-10', 1.5, 0.9), (12, '2026-10', 2.0, 0.8), (11, '2026-09', 1.0, 0.7);`)
    db.close()
    ds = openDataSource({ id: 't', driver: 'sqlite', path: join(dir, 'w.db'), label: '合成' })
  })
  after(async () => { await ds.close(); rmSync(dir, { recursive: true, force: true }) })

  const mappings = [
    ENTITY, MONTH,
    { kind: 'measure', target: 'travel_distance', sql: `select s.cd as key, f.km * 1000 as value from mth f ${JOIN} where f.m = {period}` },
    { kind: 'param', target: 'r.target', rule: 'score_r', name: 'target', sql: `select s.cd as key, f.tgt as value from mth f ${JOIN} where f.m = {period}` },
  ]

  test('月度、按日、上月、参数都按关联查询取数，期间外和别的城市不进来', async () => {
    const { input, report } = await buildCityInput({ ds, mappings, lib: LIB, city: '广州', period: '2026-10', dailyMeasures: ['pushed_delivery_orders'], previousMeasures: ['travel_distance'] })
    const g1 = input.stations.find(s => s.id === 'G1')
    assert.deepEqual(input.stations.map(s => s.id), ['G1', 'G2'])
    assert.deepEqual(g1.measures, { pushed_delivery_orders: 12, travel_distance: 1500 })
    assert.deepEqual(g1.days.map(d => [d.date, d.measures.pushed_delivery_orders]), [['2026-10-01', 5], ['2026-10-02', 7]])
    assert.equal(g1.previous.measures.travel_distance, 1000)
    assert.equal(g1.params.score_r.target, 0.9)
    assert.equal(report.missing.length, 0)
  })

  test('按日要读的度量只有 sql 没有 dailySql 时点名报错', async () => {
    const noDaily = mappings.map(r => (r === MONTH ? { ...MONTH, dailySql: undefined } : r))
    await assert.rejects(buildCityInput({ ds, mappings: noDaily, lib: LIB, city: '广州', period: '2026-10', dailyMeasures: ['pushed_delivery_orders'] }), /pushed_delivery_orders 没有 dailySql/)
    assert.equal(measureSql(MONTH), MONTH.sql)
    assert.equal(measureSql(MONTH, { daily: true }), MONTH.dailySql)
  })

  test('按日期段试算：读 {from}/{to} 的查询按段取，只读 {period} 的列为整月', async () => {
    const { input, report } = await buildCityInput({ ds, mappings, lib: LIB, city: '广州', period: '2026-10', range: { from: '2026-10-01', to: '2026-10-01' }, dailyMeasures: ['pushed_delivery_orders'] })
    assert.equal(input.stations.find(s => s.id === 'G1').measures.pushed_delivery_orders, 5)
    assert.deepEqual(report.wholeMonth.sort(), ['score_r.target', 'travel_distance'])
  })
})
