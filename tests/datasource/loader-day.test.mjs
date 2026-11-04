// 按日标记（计划 26.2）：站点日级恶劣天气写入 days[].flags / peakBadOrderShare。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildCityInput, measureSql, openDataSource } from '../../datasource/src/index.ts'
import { runCity } from '../../engine/src/run.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const DEFAULT_DAILY = ['delivery_reason_cancel_orders', 'pushed_delivery_orders']
const NEW_EXTRAS = [
  'fake_orders_not_late',
  'late_delivery_orders',
  'severe_late_30_60_orders',
  'severe_late_60_orders',
  'severe_late_8_30_orders',
]
const ALL_DAILY = [...DEFAULT_DAILY, ...NEW_EXTRAS].sort()
const COLUMNS = {
  pushed_delivery_orders: 'pushed',
  delivery_reason_cancel_orders: 'cancel',
  late_delivery_orders: 'late',
  fake_orders_not_late: 'fake',
  severe_late_8_30_orders: 's830',
  severe_late_30_60_orders: 's3060',
  severe_late_60_orders: 's60',
}

const ENTITY = {
  kind: 'entity',
  target: 'station',
  sql: `select id as key, name as name, 'B' as "站点难度", '老城' as "新老城", 'A类站点' as "站点类型", '广州-B' as "排名区域" from station where city = {city}`,
}
const WEATHER = {
  kind: 'day',
  target: 'badWeather',
  // no date predicate: rows outside the month come back, and the loader has to drop them
  sql: 'select station_id as key, dt as date, weather as value from daily',
}
const SHARE = {
  kind: 'day',
  target: 'peakBadOrderShare',
  table: 'daily',
  value: 'max("share")',
  keyColumn: 'station_id',
  dateColumn: 'dt',
}

function baseMappings() {
  const measures = Object.entries(COLUMNS).map(([target, column]) => ({
    kind: 'measure',
    target,
    table: 'daily',
    value: `sum("${column}")`,
    keyColumn: 'station_id',
    dateColumn: 'dt',
  }))
  return [ENTITY, ...measures, WEATHER, SHARE]
}

function keysOf(day) {
  return Object.keys(day.measures).sort()
}

describe('按日标记：恶劣天气', () => {
  let dir
  let ds
  let lib

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-loader-day-'))
    const db = new DatabaseSync(join(dir, 'w.db'))
    db.exec(`
      create table station (id text, name text, city text);
      insert into station values ('A', '甲站', '广州'), ('B', '乙站', '广州'), ('S', '深站', '深圳');
      create table daily (
        station_id text, dt text, weather text, share real,
        pushed integer, cancel integer, late integer, fake integer, s830 integer, s3060 integer, s60 integer
      );
      insert into daily (station_id, dt, weather, share, pushed, cancel, late, fake, s830, s3060, s60) values
        ('A', '2026-10-01', '比较恶劣', 17, 400, 1, 40, 0, 4, 0, 0),
        ('A', '2026-10-02', '非常恶劣', 0.25, 300, 2, 30, 1, 3, 1, 0),
        ('A', '2026-10-03', '正常', null, 500, 3, 50, 2, 5, 1, 1),
        ('A', '2026-09-30', '非常恶劣', 80, 9999, 9, 9, 9, 9, 9, 9),
        ('B', '2026-10-01', 'bad', 17, 200, 1, 20, 0, 2, 0, 0),
        ('B', '2026-10-02', '非常恶劣天气', 25, 250, 1, 25, 0, 2, 1, 0),
        ('B', '2026-10-03', '一般恶劣', 1, 100, 1, 10, 0, 1, 0, 0),
        ('B', '2026-10-04', '  比较恶劣天气  ', null, null, null, null, null, null, null, null),
        ('B', '2026-10-05', '', null, null, null, null, null, null, null, null),
        ('B', '2026-10-06', 'severe', 100, 80, 1, 8, 0, 1, 0, 0),
        ('B', '2026-11-01', 'bad', 40, 8888, 8, 8, 8, 8, 8, 8),
        ('S', '2026-10-01', '比较恶劣', 17, 10, 1, 1, 0, 1, 0, 0);
    `)
    db.close()
    ds = openDataSource({ id: 'day', driver: 'sqlite', path: join(dir, 'w.db'), label: '日表' })
    lib = JSON.parse(readFileSync(join(ROOT, 'data/library/2026-10/广州/library.json'), 'utf8'))
  })

  after(async () => {
    if (ds) await ds.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  const build = (overrides = {}) => {
    const { mappings = baseMappings(), ...rest } = overrides
    return buildCityInput({ ds, mappings, lib, city: '广州', period: '2026-10', versionId: 'day-test', ...rest })
  }

  test('kind day 的 sql 按日返回，表映射用 measureSql 读出 date', () => {
    assert.equal(measureSql(WEATHER, { daily: true }), WEATHER.sql)
    const sql = measureSql(SHARE, { daily: true })
    assert.match(sql, /as key/)
    assert.match(sql, /as date/)
    assert.match(sql, /as value/)
    assert.match(sql, /"dt" >= \{from\}/)
    assert.match(sql, /"dt" <= \{to\}/)
    assert.match(sql, /group by/)
  })

  test('两站三天：标记、百分数、恶劣日全度量、正常日、只有标记的日子、范围外、report.days', async () => {
    const { input, report } = await build()
    assert.deepEqual(input.stations.map(station => station.id), ['A', 'B'])
    const a = input.stations.find(station => station.id === 'A')
    const b = input.stations.find(station => station.id === 'B')
    assert.deepEqual(a.days.map(day => day.date), ['2026-10-01', '2026-10-02', '2026-10-03'])
    assert.deepEqual(b.days.map(day => day.date), ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-06'])

    const aBad = a.days[0]
    const aSevere = a.days[1]
    const aNormal = a.days[2]
    assert.deepEqual(aBad.flags, { badWeather: 'bad' })
    assert.equal(aBad.peakBadOrderShare, 0.17)
    assert.deepEqual(keysOf(aBad), ALL_DAILY)
    assert.equal(aBad.measures.pushed_delivery_orders, 400)
    assert.equal(aBad.measures.late_delivery_orders, 40)
    assert.equal(aBad.measures.fake_orders_not_late, 0)
    assert.equal(aBad.measures.severe_late_8_30_orders, 4)
    assert.equal(aBad.measures.severe_late_60_orders, 0)

    assert.deepEqual(aSevere.flags, { badWeather: 'severe' })
    assert.equal(aSevere.peakBadOrderShare, 0.25)
    assert.deepEqual(keysOf(aSevere), ALL_DAILY)

    assert.equal(aNormal.flags, undefined)
    assert.equal(aNormal.peakBadOrderShare, undefined)
    assert.deepEqual(keysOf(aNormal), DEFAULT_DAILY)
    assert.equal(aNormal.measures.late_delivery_orders, undefined)
    assert.equal(aNormal.measures.pushed_delivery_orders, 500)
    assert.equal(aNormal.measures.delivery_reason_cancel_orders, 3)
    assert.equal(a.measures.pushed_delivery_orders, 1200, '9 月 30 日的单量不进月累计')

    const bBad = b.days[0]
    const bSevere = b.days[1]
    const bPlain = b.days[2]
    const bOnly = b.days[3]
    const bHundred = b.days[4]
    assert.deepEqual(bBad.flags, { badWeather: 'bad' })
    assert.equal(bBad.peakBadOrderShare, 0.17)
    assert.deepEqual(keysOf(bBad), ALL_DAILY)
    assert.deepEqual(bSevere.flags, { badWeather: 'severe' })
    assert.equal(bSevere.peakBadOrderShare, 0.25)
    assert.deepEqual(keysOf(bSevere), ALL_DAILY)
    assert.equal(bPlain.flags, undefined, '一般恶劣不打标记')
    assert.equal(bPlain.peakBadOrderShare, 1, '1 不是百分数')
    assert.deepEqual(keysOf(bPlain), DEFAULT_DAILY)
    assert.deepEqual(bOnly, { date: '2026-10-04', measures: {}, flags: { badWeather: 'bad' } })
    assert.deepEqual(bHundred.flags, { badWeather: 'severe' })
    assert.equal(bHundred.peakBadOrderShare, 1)
    assert.deepEqual(keysOf(bHundred), ALL_DAILY)
    assert.equal(b.days.some(day => day.date === '2026-10-05' || day.date === '2026-11-01'), false)
    assert.equal(b.measures.pushed_delivery_orders, 630, '11 月 1 日的单量不进月累计')

    assert.deepEqual(report.days, { badWeather: 6, peakBadOrderShare: 6 })
  })

  test('未知 target 报中文错误', async () => {
    const mappings = [...baseMappings(), { kind: 'day', target: 'specialDay', sql: 'select 1 as key, 1 as date, 1 as value' }]
    await assert.rejects(build({ mappings }), /按日标记 specialDay 无法识别，只认 badWeather 和 peakBadOrderShare/)
  })

  test('统计窗口之外的标记忽略，这些日子退回默认按日度量', async () => {
    const mappings = baseMappings().map(row => (row.kind === 'day' ? { ...row, window: { cutoffDay: 1, firstPeriod: '2026-10' } } : row))
    const { input, report } = await build({ mappings })
    const a = input.stations.find(station => station.id === 'A')
    const b = input.stations.find(station => station.id === 'B')
    const oct1 = a.days.find(day => day.date === '2026-10-01')
    const oct2 = a.days.find(day => day.date === '2026-10-02')
    assert.deepEqual(oct1.flags, { badWeather: 'bad' })
    assert.equal(oct1.peakBadOrderShare, 0.17)
    assert.deepEqual(keysOf(oct1), ALL_DAILY)
    assert.equal(oct2.flags, undefined)
    assert.equal(oct2.peakBadOrderShare, undefined)
    assert.deepEqual(keysOf(oct2), DEFAULT_DAILY)
    assert.equal(oct2.measures.pushed_delivery_orders, 300)
    assert.equal(b.days.some(day => day.date === '2026-10-04'), false, '窗口外、又没有度量的标记日不保留')
    const oct6 = b.days.find(day => day.date === '2026-10-06')
    assert.equal(oct6.flags, undefined)
    assert.equal(oct6.peakBadOrderShare, undefined)
    assert.deepEqual(keysOf(oct6), DEFAULT_DAILY)
    assert.equal(oct6.measures.pushed_delivery_orders, 80)
    assert.deepEqual(report.days, { badWeather: 2, peakBadOrderShare: 2 })
  })

  test('range 之外的日期忽略', async () => {
    const { input, report } = await build({ range: { from: '2026-10-01', to: '2026-10-01' } })
    const a = input.stations.find(station => station.id === 'A')
    const b = input.stations.find(station => station.id === 'B')
    assert.deepEqual(a.days.map(day => day.date), ['2026-10-01'])
    assert.deepEqual(b.days.map(day => day.date), ['2026-10-01'])
    assert.deepEqual(a.days[0].flags, { badWeather: 'bad' })
    assert.equal(a.days[0].peakBadOrderShare, 0.17)
    assert.deepEqual(keysOf(a.days[0]), ALL_DAILY)
    assert.equal(a.measures.pushed_delivery_orders, 400)
    assert.deepEqual(report.days, { badWeather: 2, peakBadOrderShare: 2 })
  })

  test('runCity 把恶劣天气融合写进得分', async () => {
    const { input } = await build()
    const blended = runCity(lib, input)
    const scoreA = blended.scores.find(score => score.station === 'A')
    assert.ok(scoreA.appliedOverrides.includes('override_bad_weather_blend'))
    const onTime = scoreA.items.find(item => item.rule === 'score_delivery_on_time_rate')
    assert.equal(typeof onTime.score.value, 'number')
    const trace = blended.traces[onTime.score.trace]
    assert.ok(trace.overrides.includes('override_bad_weather_blend'))
    assert.match(trace.rule, /恶劣天气融合/)
    assert.match(blended.traces['A/override/override_bad_weather_blend'].rule, /恶劣天气融合/)

    const stripped = structuredClone(input)
    for (const station of stripped.stations) {
      for (const day of station.days) {
        delete day.flags
        delete day.peakBadOrderShare
      }
    }
    const plain = runCity(lib, stripped)
    const plainOnTime = plain.scores.find(score => score.station === 'A').items.find(item => item.rule === 'score_delivery_on_time_rate')
    assert.notEqual(onTime.score.value, plainOnTime.score.value)
    assert.equal(plain.scores.find(score => score.station === 'A').appliedOverrides.includes('override_bad_weather_blend'), false)
  })
})
