// mapping_propose 按取值认站点列和日期列，事实表只有代理键时关联站点维表出整段查询草案（Phase 3.3 后续，合成数据）。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { mappingPropose } from '../../tools/src/mapping-propose.ts'
import { tempHost } from '../host/temp-library.mjs'

const ENTITY = { kind: 'entity', target: 'station', sql: 'select cd as key, nm as name from dim_st where city = {city} and cur = 1' }

describe('mapping_propose：代理键关联', { concurrency: 1, timeout: 120_000 }, () => {
  let dir, ds, host
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-propose-join-'))
    const db = new DatabaseSync(join(dir, 'w.db'))
    db.exec(`create table dim_st (sk integer, cd text, nm text, city text, cur integer);
      create table f_ord (sk integer, biz text, "推配单量" integer);
      create table noise (grp integer, "推配单量" integer);`)
    const st = db.prepare('insert into dim_st values (?, ?, ?, ?, ?)')
    const ord = db.prepare('insert into f_ord values (?, ?, ?)')
    for (let i = 1; i <= 25; i++) {
      st.run(100 + i, `G${String(i).padStart(3, '0')}`, `站${i}`, '广州', 1)
      for (const day of ['2026-10-01', '2026-10-02']) ord.run(100 + i, day, i)
      ord.run(100 + i, '2026-09-30', 1000)
    }
    st.run(200, 'S001', '深站', '深圳', 1)
    ord.run(200, '2026-10-01', 77)
    db.prepare('insert into noise values (1, 5)').run()
    db.close()
    ds = openDataSource({ id: 't', driver: 'sqlite', path: join(dir, 'w.db'), label: '合成' })
    host = tempHost()
  })
  after(async () => { await ds.close(); host.cleanup(); rmSync(dir, { recursive: true, force: true }) })

  const warehouse = mappings => ({ id: 't', label: '合成', synthetic: true, ds, mappings, mappingsPath: '', inputs: new Map(), buildCityInput: async () => { throw new Error('不应按映射取数') } })

  test('有站点映射时：认出 biz 是日期列、sk 关联 dim_st.sk 取 cd，草案是整段查询，取数与真值一致', async () => {
    host.svc.warehouse = warehouse([ENTITY])
    const { value } = await mappingPropose(host.svc, { measures: ['推配送订单'], city: '广州', period: '2026-10' })
    const p = value.proposals[0]
    assert.equal(p.found, true, p.error)
    assert.equal(p.candidates[0].table, 'f_ord')
    assert.match(p.draft.sql, /join "dim_st" d on d\."sk" = f\."sk"/)
    assert.match(p.draft.dailySql, /f\."biz" as date/)
    assert.equal(p.draft.keyColumn, undefined)
    const lib = { measures: [{ id: 'pushed_delivery_orders' }] }
    const { input, report } = await buildCityInput({ ds, mappings: [ENTITY, p.draft], lib, city: '广州', period: '2026-10' })
    assert.equal(report.missing.length, 0)
    assert.equal(input.stations.length, 25)
    for (const s of input.stations) assert.equal(s.measures.pushed_delivery_orders, Number(s.id.slice(1)) * 2, s.id)
    assert.equal(input.stations[0].days.length, 2)
  })

  test('没有站点映射时不猜站点列：没有候选', async () => {
    host.svc.warehouse = warehouse([])
    const { value } = await mappingPropose(host.svc, { measures: ['推配送订单'], city: '广州', period: '2026-10' })
    assert.equal(value.found, false)
  })
})
