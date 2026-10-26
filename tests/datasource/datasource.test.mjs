// Read-only data source: gate, placeholders, SQLite worker, catalog, config.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DataSourceError, bindPlaceholders, checkReadOnly, loadDataSourceConfig, openDataSource } from '../../datasource/src/index.ts'
import { executeStatement, openReadOnly } from '../../datasource/src/sqlite.ts'

const FORBIDDEN = ['insert', 'update', 'delete', 'drop', 'alter', 'create', 'replace', 'attach', 'detach', 'pragma', 'vacuum', 'reindex', 'truncate', 'grant', 'copy']

function isError(error, code, pattern) {
  assert.equal(error instanceof DataSourceError, true)
  assert.equal(error.code, code)
  if (pattern) assert.match(error.message, pattern)
  return true
}

describe('checkReadOnly', () => {
  test('放行单条 SELECT / WITH，包括引号里的关键字和末尾分号', () => {
    const allowed = [
      'select 1',
      'SELECT * FROM "站点"',
      'select 1;',
      'select 1;   ',
      'with c as (select 1 as x) select * from c',
      'WITH c AS (SELECT 1 AS x) SELECT * FROM c;',
      'select "更新时间", \'delete\' as x from "drop"',
      'select s."站点ID" as key from base_站点 s where s."停用时间" is null or s."停用时间" >= {from}',
      'select \';drop table t\' as x',
      'select "a;b" as x',
      '/* 说明 */ select 1',
      'select 1 -- 只是注释',
      'select 1; -- 只是注释',
      'select replace("站点名称", \'站\', \'\') as n from base_站点',
      'select REPLACE (x, 1, 2) from t',
    ]
    for (const sql of allowed) assert.equal(checkReadOnly(sql).ok, true, sql)
  })

  test('拒绝写关键字、多语句、注释里藏语句、WITH + INSERT', () => {
    for (const keyword of FORBIDDEN) {
      const verdict = checkReadOnly(`${keyword} something`)
      assert.equal(verdict.ok, false, keyword)
      assert.match(verdict.reason, new RegExp(keyword, 'i'))
    }
    assert.equal(checkReadOnly('DeLeTe from t').ok, false)
    assert.equal(checkReadOnly('select 1; select 2').ok, false)
    assert.equal(checkReadOnly('select 1; drop table t').ok, false)
    assert.match(checkReadOnly('select 1; drop table t').reason, /单条语句/)
    assert.equal(checkReadOnly('with c as (select 1 as id) insert into t select id from c').ok, false)
    assert.match(checkReadOnly('with c as (select 1 as id) insert into t select id from c').reason, /INSERT/)
    assert.match(checkReadOnly('select 1 -- drop table t').reason, /注释/)
    assert.match(checkReadOnly('select 1 /* ; delete from t */').reason, /注释/)
    assert.match(checkReadOnly('select 1; /*\ndelete from t\n*/').reason, /注释/)
    assert.equal(checkReadOnly('explain select 1').ok, false)
    assert.equal(checkReadOnly('   ').ok, false)
    assert.equal(checkReadOnly('select 1;;').ok, false)
    assert.equal(checkReadOnly('replace into t select 1').ok, false)
  })
})

describe('bindPlaceholders', () => {
  test('按出现顺序换成 ?，引号和注释里的不替换', () => {
    const bound = bindPlaceholders('select {b}, {a}, {b} from t -- {from}\n where name <> \'{from}\' and label <> "{to}"', { a: 1, b: 'x' })
    assert.equal(bound.sql, 'select ?, ?, ? from t -- {from}\n where name <> \'{from}\' and label <> "{to}"')
    assert.deepEqual(bound.values, ['x', 1, 'x'])
  })

  test('缺参数点名抛 missing-param，null 可以绑定', () => {
    assert.throws(() => bindPlaceholders('select {period}, {from}', { from: '2026-01-01' }), error => isError(error, 'missing-param', /period/))
    assert.deepEqual(bindPlaceholders('select {from}', { from: null }).values, [null])
    assert.deepEqual(bindPlaceholders("select '{from}' as a", {}).values, [])
  })
})

describe('sqlite 数据源', () => {
  let dir
  let file
  let ds

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsa-ds-'))
    file = path.join(dir, '仓.sqlite')
    const db = new DatabaseSync(file)
    db.exec(`
      create table "站点" ("站点ID" integer, "名称" text, "停用时间" text, "更新时间" text);
      create table "订单" ("订单ID" integer);
      create table "sqliteXbug" (a integer);
      create view "站点视图" as select "站点ID" from "站点";
    `)
    const insert = db.prepare('insert into "站点" ("站点ID", "名称", "停用时间", "更新时间") values (?, ?, ?, ?)')
    insert.run(1, 'a', null, '2024-01-01')
    insert.run(2, 'b', '2024-01-01', '2024-02-01')
    insert.run(3, 'a', '2024-06-01', null)
    insert.run(null, null, null, null)
    db.prepare('insert into "订单" ("订单ID") values (?)').run(10)
    db.prepare('insert into "sqliteXbug" (a) values (?)').run(1)
    db.close()
    ds = openDataSource({ id: 'wh', driver: 'sqlite', path: file, label: '合成仓' })
  })

  after(async () => {
    if (ds) await ds.close()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  test('中文表列、占位符绑定、声明类型和表达式类型', async () => {
    assert.equal(ds.id, 'wh')
    assert.equal(ds.label, '合成仓')
    const sql = 'select s."站点ID" as key from "站点" s where s."停用时间" is null or s."停用时间" >= {from}'
    const result = await ds.query(sql, { from: '2024-06-01' })
    assert.equal(result.sql.includes('{from}'), false)
    assert.match(result.sql, /\?/)
    assert.equal(result.truncated, false)
    const keys = result.rows.map(row => row.key).sort((a, b) => (a ?? -1) - (b ?? -1))
    assert.deepEqual(keys, [null, 1, 3])
    assert.equal(result.columns[0].name, 'key')
    assert.equal(result.columns[0].type, 'INTEGER')
    const counted = await ds.query('select count(*) as n from "站点"')
    assert.equal(counted.columns[0].type, null)
    assert.equal(counted.rows[0].n, 4)
    const injected = await ds.query('select {name} as name', { name: 'a\'; drop table "站点"; --' })
    assert.equal(injected.rows[0].name, 'a\'; drop table "站点"; --')
    assert.equal(injected.sql, 'select ? as name')
    const big = await ds.query('select 42 as n, 9223372036854775807 as big')
    assert.equal(big.rows[0].n, 42)
    assert.equal(typeof big.rows[0].n, 'number')
    assert.equal(typeof big.rows[0].big, 'number')
  })

  test('行数上限：刚好不截断，多一行则截断', async () => {
    const exact = await ds.query('select "站点ID" as id from "站点"', {}, { maxRows: 4 })
    assert.equal(exact.rows.length, 4)
    assert.equal(exact.truncated, false)
    const cut = await ds.query('select "站点ID" as id from "站点"', {}, { maxRows: 2 })
    assert.equal(cut.rows.length, 2)
    assert.equal(cut.truncated, true)
    const limited = openDataSource({ id: 'lim', driver: 'sqlite', path: file, maxRows: 1 })
    try {
      const result = await limited.query('select "站点ID" as id from "站点"')
      assert.equal(result.rows.length, 1)
      assert.equal(result.truncated, true)
    } finally {
      await limited.close()
    }
  })

  test('门禁拒绝写操作；语法错误和未知表有对应 code，且记日志', async () => {
    const before = (await ds.query('select count(*) as n from "站点"')).rows[0].n
    await assert.rejects(() => ds.query('delete from "站点"'), error => isError(error, 'readonly', /不允许的关键字：DELETE/))
    await assert.rejects(() => ds.query('select ('), error => isError(error, 'syntax', /语法/))
    await assert.rejects(() => ds.query('select * from "没有这张表"'), error => isError(error, 'unknown-table', /没有这张表/))
    await assert.rejects(() => ds.query('select {period} as p'), error => isError(error, 'missing-param', /period/))
    const after = (await ds.query('select count(*) as n from "站点"')).rows[0].n
    assert.equal(after, before)
    const failed = ds.log().filter(entry => entry.ok === false)
    assert.ok(failed.length >= 4)
    assert.equal(failed.at(-1).source, 'wh')
    assert.match(failed.at(-1).error, /period/)
    assert.equal(failed.at(-1).rows, 0)
  })

  test('绕过门禁的写操作仍被只读连接拒绝', () => {
    const db = openReadOnly(file)
    try {
      assert.equal(db.prepare('pragma query_only').get().query_only, 1)
      assert.throws(() => executeStatement(db, 'insert into "站点" ("站点ID") values (99)', [], 10), error => isError(error, 'readonly', /只读/))
      assert.throws(() => executeStatement(db, 'update "站点" set "名称" = \'z\'', [], 10), error => isError(error, 'readonly', /只读/))
      assert.equal(executeStatement(db, 'select count(*) as n from "站点"', [], 1).rows[0].n, 4)
    } finally {
      db.close()
    }
  })

  test('tables / describe / profile', async () => {
    const tables = await ds.tables()
    assert.equal(tables.some(table => table.name.startsWith('sqlite_') || table.name === '站点视图'), false)
    assert.ok(tables.some(table => table.name === 'sqliteXbug'))
    const site = tables.find(table => table.name === '站点')
    const orders = tables.find(table => table.name === '订单')
    assert.equal(site.columns, 4)
    assert.equal(site.rows, 4)
    assert.equal(orders.columns, 1)
    assert.equal(orders.rows, 1)
    const columns = await ds.describe('站点')
    assert.deepEqual(columns, [
      { name: '站点ID', type: 'INTEGER' },
      { name: '名称', type: 'TEXT' },
      { name: '停用时间', type: 'TEXT' },
      { name: '更新时间', type: 'TEXT' },
    ])
    await assert.rejects(() => ds.describe('没有'), error => isError(error, 'unknown-table', /没有/))
    await assert.rejects(() => ds.describe('站点"; drop table "站点'), error => isError(error, 'unknown-table'))
    const profile = await ds.profile('站点')
    assert.equal(profile.table, '站点')
    assert.equal(profile.rows, 4)
    const byName = Object.fromEntries(profile.columns.map(column => [column.name, column]))
    assert.equal(byName['站点ID'].nulls, 1)
    assert.equal(byName['站点ID'].distinct, 3)
    assert.equal(byName['站点ID'].min, 1)
    assert.equal(byName['站点ID'].max, 3)
    assert.deepEqual(byName['站点ID'].samples, [1, 2, 3])
    assert.equal(byName['名称'].nulls, 1)
    assert.equal(byName['名称'].distinct, 2)
    assert.equal(byName['名称'].min, 'a')
    assert.equal(byName['名称'].max, 'b')
    assert.deepEqual(byName['名称'].samples, ['a', 'a', 'b'])
    assert.equal(byName['停用时间'].nulls, 2)
    assert.deepEqual(byName['停用时间'].samples, ['2024-01-01', '2024-06-01'])
    const only = await ds.profile('站点', ['名称'])
    assert.deepEqual(only.columns.map(column => column.name), ['名称'])
    await assert.rejects(() => ds.profile('站点', ['名称', 'nope"; drop table "站点']), error => isError(error, 'unknown-table', /nope/))
    assert.equal((await ds.tables()).find(table => table.name === '站点').rows, 4)
  })

  test('日志保留最近 500 条，成功和失败都记', async () => {
    const logged = openDataSource({ id: 'log', driver: 'sqlite', path: file })
    try {
      await logged.query('select 1 as n')
      const ok = logged.log().at(-1)
      assert.equal(ok.ok, true)
      assert.equal(ok.rows, 1)
      assert.equal(ok.sql, 'select 1 as n')
      assert.deepEqual(ok.params, {})
      assert.equal(ok.source, 'log')
      assert.match(ok.at, /^\d{4}-\d{2}-\d{2}T/)
      assert.equal(typeof ok.elapsedMs, 'number')
      for (let i = 0; i < 500; i++) await logged.query(`select ${i} as n`)
      const entries = logged.log()
      assert.equal(entries.length, 500)
      assert.equal(entries[0].sql, 'select 0 as n')
      assert.equal(entries.at(-1).sql, 'select 499 as n')
    } finally {
      await logged.close()
    }
  })
})

describe('超时', () => {
  let dir
  let file

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsa-ds-timeout-'))
    file = path.join(dir, 'slow.sqlite')
    const db = new DatabaseSync(file)
    db.exec('create table t (id integer)')
    db.prepare('insert into t values (?)').run(7)
    db.close()
  })

  after(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  test('递归 CTE 超时后，下一次查询仍成功', async () => {
    const ds = openDataSource({ id: 'slow', driver: 'sqlite', path: file, timeoutMs: 10_000 })
    try {
      const warm = await ds.query('select id from t')
      assert.equal(warm.rows[0].id, 7)
      // Large enough that a realistic CPU cannot finish inside 200ms; the worker is unref'd so the process need not wait it out.
      const slow = 'with recursive c(x) as (select 1 union all select x + 1 from c where x < 25000000) select count(*) as n from c'
      await assert.rejects(() => ds.query(slow, {}, { timeoutMs: 200 }), error => isError(error, 'timeout', /超时/))
      const again = await ds.query('select id from t')
      assert.equal(again.rows[0].id, 7)
      assert.equal(ds.log().at(-1).ok, true)
      assert.equal(ds.log().at(-2).ok, false)
      assert.match(ds.log().at(-2).error, /超时/)
    } finally {
      await ds.close()
    }
  })
})

describe('loadDataSourceConfig', () => {
  test('未设置返回 null；JSON 字符串、JSON 文件、sqlite: 简写', () => {
    assert.equal(loadDataSourceConfig({}), null)
    assert.equal(loadDataSourceConfig({ DSA_DATASOURCE: '   ' }), null)
    assert.deepEqual(
      loadDataSourceConfig({ DSA_DATASOURCE: JSON.stringify({ id: 'wh', driver: 'sqlite', path: '/tmp/a.db', label: '仓', timeoutMs: 1000 }) }),
      { id: 'wh', driver: 'sqlite', path: '/tmp/a.db', label: '仓', timeoutMs: 1000 },
    )
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsa-ds-cfg-'))
    const cfg = path.join(dir, 'ds.json')
    fs.writeFileSync(cfg, JSON.stringify({ id: 'file', driver: 'postgres', label: '库' }))
    try {
      assert.deepEqual(loadDataSourceConfig({ DSA_DATASOURCE: cfg }), { id: 'file', driver: 'postgres', label: '库' })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
    assert.deepEqual(loadDataSourceConfig({ DSA_DATASOURCE: 'sqlite:/tmp/仓.db' }), {
      id: 'ds-sqlite',
      driver: 'sqlite',
      path: '/tmp/仓.db',
      label: '仓.db',
    })
  })

  test('格式错误抛 driver', () => {
    assert.throws(() => loadDataSourceConfig({ DSA_DATASOURCE: '{not json' }), error => isError(error, 'driver'))
    assert.throws(() => loadDataSourceConfig({ DSA_DATASOURCE: '/tmp/dsa-ds-missing-config.json' }), error => isError(error, 'driver', /无法读取/))
    assert.throws(() => loadDataSourceConfig({ DSA_DATASOURCE: 'sqlite:' }), error => isError(error, 'driver'))
    assert.throws(() => loadDataSourceConfig({ DSA_DATASOURCE: '{"id":"x"}' }), error => isError(error, 'driver'))
  })
})

describe('postgres 与 close', () => {
  test('postgres 缺连接信息时说明缺哪些字段', () => {
    assert.throws(() => openDataSource({ id: 'pg', driver: 'postgres' }), error => isError(error, 'driver', /缺少 host、database、user/))
    try {
      openDataSource({ id: 'pg', driver: 'postgres' })
      assert.fail('should throw')
    } catch (error) {
      assert.match(error.message, /请在数据源页面填写连接信息/)
    }
    assert.throws(() => openDataSource({ id: 'x', driver: 'sqlite' }), error => isError(error, 'driver', /path/))
  })

  test('close 之后再调用抛 closed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsa-ds-close-'))
    const file = path.join(dir, 'c.sqlite')
    const db = new DatabaseSync(file)
    db.exec('create table t (id integer)')
    db.close()
    const ds = openDataSource({ id: 'c', driver: 'sqlite', path: file })
    try {
      assert.equal((await ds.query('select 1 as n')).rows[0].n, 1)
      await ds.close()
      await ds.close()
      await assert.rejects(() => ds.query('select 1'), error => isError(error, 'closed'))
      await assert.rejects(() => ds.tables(), error => isError(error, 'closed'))
      await assert.rejects(() => ds.describe('t'), error => isError(error, 'closed'))
      await assert.rejects(() => ds.profile('t'), error => isError(error, 'closed'))
      assert.throws(() => ds.log(), error => isError(error, 'closed'))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
