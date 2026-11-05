// 数据体检的重复行、站点键、整段查询三项（Phase 3.3 后续，合成数据）。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { openDataSource } from '../../datasource/src/index.ts'
import { batchHealth } from '../../tools/src/data-tools.ts'

const ENTITY = { kind: 'entity', target: 'station', sql: 'select cd as key, nm as name from dim where city = {city}', verification: 'verified' }
const v = { verification: 'verified' }

describe('体检：重复行、站点键、整段查询', () => {
  let dir, ds
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-health-keys-'))
    const db = new DatabaseSync(join(dir, 'w.db'))
    db.exec(`create table dim (sk integer, cd text, nm text, city text);
      insert into dim values (11, 'G1', '一站', '广州'), (12, 'G2', '二站', '广州');
      create table daily (cd text, dt text, kpi text, v integer, load_seq integer);
      insert into daily values ('G1', '2026-10-01', 'push', 5, 1), ('G1', '2026-10-01', 'push', 5, 1),
        ('G2', '2026-10-01', 'push', 3, 1), ('G2', '2026-10-01', 'push', 4, 2), ('G2', '2026-10-01', 'late', 1, 1);
      create table att (cd text, dt text, v integer, rest text, gap integer);
      insert into att values ('G1', '2026-10-01', 5, null, -2), ('G2', '2026-10-01', 3, null, -1);
      create table sk_fact (sk integer, m text, v integer);
      insert into sk_fact values (11, '2026-10', 7), (12, '2026-10', 8);`)
    db.close()
    ds = openDataSource({ id: 't', driver: 'sqlite', path: join(dir, 'w.db'), label: '合成' })
  })
  after(async () => { await ds.close(); rmSync(dir, { recursive: true, force: true }) })

  const health = async mappings => {
    const wh = { id: 't', label: '合成', synthetic: true, ds, mappings, mappingsPath: '', inputs: new Map() }
    return new Map((await batchHealth(wh, { period: '2026-10', city: '广州' })).meta.checks.map(c => [c.name, c]))
  }

  test('整行重复和同站同日同编码的多个版本分开报，版本列点名', async () => {
    const checks = await health([ENTITY, { kind: 'measure', target: 'push', table: 'daily', keyColumn: 'cd', dateColumn: 'dt', value: 'sum("v")', ...v }])
    const repeat = checks.get('重复行')
    assert.equal(repeat.state, 'warning')
    assert.match(repeat.detail, /daily：1 行整行重复（一站），直接 sum 会多算/)
    assert.match(repeat.detail, /1 组同站同期同编码有多行且取值不同（二站），像是多次入库的版本，按 load_seq 取最新一版/)
    assert.equal(checks.has('站点键'), false)
  })

  test('空值和负值只看映射读的列：表里别的列为空、为负不报（真实库冒烟：休息开始时间）', async () => {
    // 合成数据
    const checks = await health([ENTITY, { kind: 'measure', target: 'x', table: 'att', keyColumn: 'cd', dateColumn: 'dt', value: 'sum("v")', ...v }])
    assert.equal(checks.get('空值')?.state ?? 'pass', 'pass')
    assert.equal(checks.get('负值')?.state ?? 'pass', 'pass')
    const read = await health([ENTITY, { kind: 'measure', target: 'x', table: 'att', keyColumn: 'cd', dateColumn: 'dt', value: 'count("rest")', ...v }])
    assert.notEqual(read.get('空值').state, 'pass')
  })

  test('站点键全对不上名单：报站点键，不算名单外站点', async () => {
    const checks = await health([ENTITY, { kind: 'measure', target: 'x', table: 'sk_fact', keyColumn: 'sk', monthColumn: 'm', value: 'sum("v")', ...v }])
    assert.equal(checks.get('站点键').state, 'fail')
    assert.match(checks.get('站点键').detail, /sk_fact\.sk 的值和站点名单的站点ID一个都对不上（例如 11、12；名单是 G1、G2）/)
    assert.equal(checks.get('名单外站点').state, 'pass')
  })

  test('整段查询映射按查询结果核对名单外、缺值和空值', async () => {
    const good = { kind: 'measure', target: 'x', sql: 'select d.cd as key, f.v as value from sk_fact f join dim d on d.sk = f.sk where f.m = {period}', ...v }
    const bad = { kind: 'measure', target: 'y', sql: "select 'G1' as key, null as value union all select 'Z9', 1", ...v }
    const ok = await health([ENTITY, good])
    assert.equal(ok.get('整段查询').state, 'pass')
    assert.match(ok.get('本期数据').detail, /整段查询/)
    const warn = (await health([ENTITY, good, bad])).get('整段查询')
    assert.equal(warn.state, 'warning')
    assert.match(warn.detail, /2 条整段查询映射里 1 条结果有问题：y：1 个站点不在名单，1 个站点没有值（二站），1 个值为空/)
  })
})
