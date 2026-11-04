// 第 26.4 节：按日读的度量 = 默认两项 + 指标库里低达成覆盖用到的度量；只有月列的记进 notDaily，不报错；
// 显式传 dailyMeasures 时缺按日写法照旧报错。临时 SQLite，数据是构造的。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { libraryDailyMeasures } from '../../datasource/src/loader.ts'

const lib = {
  measures: [{ id: 'pushed_delivery_orders' }, { id: 'estimated_orders' }, { id: 'effective_scheduled_riders' }, { id: 'delivery_reason_cancel_orders' }],
  metrics: [
    { id: 'order_achievement_rate', formula: { ast: { op: 'div', args: [{ ref: 'pushed_delivery_orders' }, { ref: 'forecast' }] } } },
    { id: 'forecast', formula: { ast: { ref: 'estimated_orders' } } },
  ],
  overrides: [{ id: 'o1', kind: 'low_achievement_as_met', when: { daily: { metric: 'order_achievement_rate', op: '<=', value: 0.8 } } }],
}

let dir, ds
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'dsa-daily-lib-'))
  const db = new DatabaseSync(join(dir, 'w.db'))
  db.exec(`create table st (id text, name text); insert into st values ('S1','一站');
    create table d (id text, day text, pushed real, est real); insert into d values ('S1','2026-10-01',80,100),('S1','2026-10-02',90,100);
    create table m (id text, month text, riders real); insert into m values ('S1','2026-10',12);`)
  db.close()
  ds = openDataSource({ id: 't', driver: 'sqlite', path: join(dir, 'w.db') })
})
after(async () => { await ds?.close(); rmSync(dir, { recursive: true, force: true }) })

const mappings = [
  { kind: 'entity', target: 'station', sql: 'select id as key, name from st' },
  { kind: 'measure', target: 'pushed_delivery_orders', table: 'd', value: 'sum(pushed)', keyColumn: 'id', dateColumn: 'day' },
  { kind: 'measure', target: 'estimated_orders', table: 'd', value: 'sum(est)', keyColumn: 'id', dateColumn: 'day' },
  { kind: 'measure', target: 'effective_scheduled_riders', table: 'm', value: 'sum(riders)', keyColumn: 'id', monthColumn: 'month' },
]

test('从指标库读出按日度量：条件指标经由其他指标引用的度量，加有效排班', () => {
  assert.deepEqual(libraryDailyMeasures(lib).sort(), ['effective_scheduled_riders', 'estimated_orders', 'pushed_delivery_orders'])
  assert.deepEqual(libraryDailyMeasures({ measures: [], metrics: [], overrides: [] }), [])
})

test('库里有低达成覆盖时预估单量按日读出，只有月列的有效排班记进 notDaily', async () => {
  const { input, report } = await buildCityInput({ ds, mappings, lib, city: '', period: '2026-10' })
  const days = input.stations[0].days
  assert.deepEqual(days.map(d => d.measures), [{ pushed_delivery_orders: 80, estimated_orders: 100 }, { pushed_delivery_orders: 90, estimated_orders: 100 }])
  assert.deepEqual(report.notDaily, ['effective_scheduled_riders'])
  assert.equal(input.stations[0].measures.effective_scheduled_riders, 12)
})

test('显式 dailyMeasures 缺按日写法照旧报错', async () => {
  await assert.rejects(buildCityInput({ ds, mappings, lib, city: '', period: '2026-10', dailyMeasures: ['effective_scheduled_riders'] }), /没有 dateColumn|dailySql/)
})
