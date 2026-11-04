// PostgreSQL read-only source: gate, timeout, row cap, placeholders, types, catalog.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import pg from 'pg'
import { DataSourceError, bindPlaceholders, loadDataSourceConfig, openDataSource } from '../../datasource/src/index.ts'
import { createSchema, dropSchema, quoteIdent, randomSchema, skipWithoutPostgres, startTestPostgres } from './pg-helper.mjs'

function isError(error, code, pattern) {
  assert.equal(error instanceof DataSourceError, true)
  assert.equal(error.code, code)
  if (pattern) assert.match(error.message, pattern)
  return true
}

function q(name) {
  return quoteIdent(name)
}

describe('postgres 配置与占位符', () => {
  test('缺 host/database/user 时说明缺哪些字段', () => {
    assert.throws(() => openDataSource({ id: 'pg', driver: 'postgres', host: 'h' }), error => isError(error, 'driver', /缺少 database、user/))
    assert.throws(() => openDataSource({ id: 'pg', driver: 'postgres', host: 'h', database: 'd' }), error => isError(error, 'driver', /user/))
    assert.equal(openDataSource({ id: 'lazy', driver: 'postgres', host: '127.0.0.1', port: 1, database: 'none', user: 'none' }).dialect, 'postgres')
  })

  test('配置校验支持连接字段，类型错误报 driver', () => {
    assert.deepEqual(
      loadDataSourceConfig({
        DSA_DATASOURCE: JSON.stringify({
          id: 'p',
          driver: 'postgres',
          host: '127.0.0.1',
          port: 5432,
          database: 'd',
          user: 'u',
          password: 'pw',
          schema: 'app',
          ssl: 'verify-full',
        }),
      }),
      { id: 'p', driver: 'postgres', host: '127.0.0.1', port: 5432, database: 'd', user: 'u', password: 'pw', schema: 'app', ssl: 'verify-full' },
    )
    assert.throws(() => loadDataSourceConfig({ DSA_DATASOURCE: JSON.stringify({ id: 'p', driver: 'postgres', host: 1 }) }), error => isError(error, 'driver', /host/))
    assert.throws(() => loadDataSourceConfig({ DSA_DATASOURCE: JSON.stringify({ id: 'p', driver: 'postgres', port: '5432' }) }), error => isError(error, 'driver', /port/))
    assert.throws(() => loadDataSourceConfig({ DSA_DATASOURCE: JSON.stringify({ id: 'p', driver: 'postgres', database: 1 }) }), error => isError(error, 'driver', /database/))
    assert.throws(() => loadDataSourceConfig({ DSA_DATASOURCE: JSON.stringify({ id: 'p', driver: 'postgres', user: 1 }) }), error => isError(error, 'driver', /user/))
    assert.throws(() => loadDataSourceConfig({ DSA_DATASOURCE: JSON.stringify({ id: 'p', driver: 'postgres', password: 1 }) }), error => isError(error, 'driver', /password/))
    assert.throws(() => loadDataSourceConfig({ DSA_DATASOURCE: JSON.stringify({ id: 'p', driver: 'postgres', schema: 1 }) }), error => isError(error, 'driver', /schema/))
    assert.throws(() => loadDataSourceConfig({ DSA_DATASOURCE: JSON.stringify({ id: 'p', driver: 'postgres', ssl: 'prefer' }) }), error => isError(error, 'driver', /ssl/))
  })

  test('PostgreSQL 占位符同名复用 $n，SQLite 仍是 ?', () => {
    const bound = bindPlaceholders('select {b}, {a}, {b} from t -- {from}\n where name <> \'{from}\' and label <> "{to}"', { a: 1, b: 'x' }, 'postgres')
    assert.equal(bound.sql, 'select $1, $2, $1 from t -- {from}\n where name <> \'{from}\' and label <> "{to}"')
    assert.deepEqual(bound.values, ['x', 1])
    const sqlite = bindPlaceholders('select {b}, {a}, {b}', { a: 1, b: 'x' })
    assert.equal(sqlite.sql, 'select ?, ?, ?')
    assert.deepEqual(sqlite.values, ['x', 1, 'x'])
  })

  test('sqlite 数据源标 dialect', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dsa-ds-dialect-'))
    const file = path.join(dir, 't.sqlite')
    const db = new DatabaseSync(file)
    db.exec('create table t (id integer)')
    db.close()
    const ds = openDataSource({ id: 'sq', driver: 'sqlite', path: file })
    try {
      assert.equal(ds.dialect, 'sqlite')
      assert.equal((await ds.query('select 1 as n')).rows[0].n, 1)
    } finally {
      await ds.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('postgres 数据源', { timeout: 120_000 }, () => {
  let ctx
  let schema

  before(async () => {
    ctx = await startTestPostgres()
    if (!ctx) return
    schema = randomSchema()
    await createSchema(ctx, schema)
  })

  after(async () => {
    if (ctx && schema) await dropSchema(ctx, schema).catch(() => undefined)
    await ctx?.stop()
  })

  function open(extra = {}) {
    return openDataSource({
      id: 'pg',
      driver: 'postgres',
      host: ctx.reader.host,
      port: ctx.reader.port,
      database: ctx.reader.database,
      user: ctx.reader.user,
      password: ctx.reader.password,
      schema,
      label: '合成库',
      ...extra,
    })
  }

  function openAdmin() {
    return openDataSource({
      id: 'pg-admin',
      driver: 'postgres',
      host: ctx.admin.host,
      port: ctx.admin.port,
      database: ctx.admin.database,
      user: ctx.admin.user,
      password: ctx.admin.password,
      schema,
      label: '管理',
    })
  }

  test('只读：insert/update/DDL 被拒，set transaction read write 也写不进', async (t) => {
    if (skipWithoutPostgres(t, ctx)) return
    const table = `${q(schema)}.${q('guard')}`
    await ctx.exec(`create table ${table} (id bigint)`)
    await ctx.exec(`insert into ${table} values (1)`)
    await ctx.exec(`create function ${q(schema)}.write_row() returns bigint language sql as $fn$ insert into ${q(schema)}.${q('guard')} values (99) returning id $fn$`)
    const ds = openAdmin()
    try {
      assert.equal(ds.dialect, 'postgres')
      assert.equal(ds.label, '管理')
      const before = Number((await ctx.exec(`select count(*)::int as n from ${table}`)).rows[0].n)
      await assert.rejects(() => ds.query('insert into guard values (2)'), error => isError(error, 'readonly', /INSERT/))
      await assert.rejects(() => ds.query('update guard set id = 3'), error => isError(error, 'readonly', /UPDATE/))
      await assert.rejects(() => ds.query('delete from guard'), error => isError(error, 'readonly', /DELETE/))
      await assert.rejects(() => ds.query('drop table guard'), error => isError(error, 'readonly', /DROP/))
      await assert.rejects(() => ds.query('create table extra (id int)'), error => isError(error, 'readonly', /CREATE/))
      await assert.rejects(() => ds.query('set transaction read write'), error => isError(error, 'readonly', /SELECT|WITH/))
      await assert.rejects(() => ds.query("select set_config('default_transaction_read_only', 'off', false) as v"), error => isError(error, 'readonly', /不允许的函数：set_config/))
      await assert.rejects(() => ds.query('select pg_terminate_backend(pg_backend_pid()) as v'), error => isError(error, 'readonly', /pg_terminate_backend/))
      await assert.rejects(() => ds.query("select pg_read_file('/etc/passwd') as v"), error => isError(error, 'readonly', /pg_read_file/))
      const mode = await ds.query("select current_setting('transaction_read_only') as mode")
      assert.equal(mode.rows[0].mode, 'on')
      await assert.rejects(() => ds.query("select set_config('transaction_read_only', 'off', true) as v"), error => isError(error, 'readonly'))
      await assert.rejects(() => ds.query('select write_row() as n'), error => isError(error, 'readonly'))
      const after = Number((await ctx.exec(`select count(*)::int as n from ${table}`)).rows[0].n)
      assert.equal(after, before)
      assert.equal(after, 1)
    } finally {
      await ds.close()
    }
  })

  test('一次查询只发 3 条语句，超时后下一次仍用默认 statement_timeout', async (t) => {
    if (skipWithoutPostgres(t, ctx)) return
    const timeoutMs = 8_000
    const ds = open({ timeoutMs })
    const original = pg.Client.prototype.query
    const statements = []
    let record = false
    let sessionAfterCommit = null
    pg.Client.prototype.query = function (config, values, callback) {
      const text = typeof config === 'string' ? config : config && typeof config.text === 'string' ? config.text : null
      if (record && text) statements.push(text)
      const pending = original.call(this, config, values, callback)
      // COMMIT has finished and SET LOCAL is gone. Read the session timeout before the client returns to the pool.
      if (text && text.endsWith('; COMMIT') && pending && typeof pending.then === 'function') {
        return pending.then(async result => {
          const shown = await original.call(this, "select setting as ms from pg_catalog.pg_settings where name = 'statement_timeout'")
          sessionAfterCommit = shown.rows[0].ms
          return result
        })
      }
      return pending
    }
    try {
      assert.equal((await ds.query('select 1 as n')).rows[0].n, 1)

      statements.length = 0
      sessionAfterCommit = null
      record = true
      const once = await ds.query('select 2 as n', {}, { maxRows: 4, timeoutMs: 300 })
      record = false
      assert.equal(once.rows[0].n, 2)
      assert.equal(once.truncated, false)
      assert.deepEqual(statements, [
        'BEGIN READ ONLY; SET LOCAL statement_timeout = 300',
        'DECLARE dsa_c NO SCROLL CURSOR FOR select 2 as n',
        'FETCH 5 FROM dsa_c; COMMIT',
      ])
      assert.equal(sessionAfterCommit, String(timeoutMs))

      statements.length = 0
      record = true
      const started = Date.now()
      await assert.rejects(
        () => ds.query('select count(*) as n from generate_series(1, 2000000000) as g', {}, { timeoutMs: 300, maxRows: 1 }),
        error => isError(error, 'timeout', /300/),
      )
      record = false
      assert.ok(Date.now() - started < 4_000, `超时花了 ${Date.now() - started} ms`)
      assert.deepEqual(statements, [
        'BEGIN READ ONLY; SET LOCAL statement_timeout = 300',
        'DECLARE dsa_c NO SCROLL CURSOR FOR select count(*) as n from generate_series(1, 2000000000) as g',
        'FETCH 2 FROM dsa_c; COMMIT',
        'ROLLBACK',
      ])

      statements.length = 0
      record = true
      const next = await ds.query("select setting as ms from pg_catalog.pg_settings where name = 'statement_timeout'")
      record = false
      assert.equal(next.rows[0].ms, String(timeoutMs))
      assert.equal(ds.log().at(-1).ok, true)
      const begin = statements.find(sql => sql.startsWith('BEGIN'))
      assert.equal(begin, `BEGIN READ ONLY; SET LOCAL statement_timeout = ${timeoutMs}`)
      assert.equal(statements.some(sql => sql.includes('statement_timeout = 300')), false)
    } finally {
      pg.Client.prototype.query = original
      await ds.close()
    }
  })

  test('超时后下一次查询仍成功，语法错误和未知表有对应 code', async (t) => {
    if (skipWithoutPostgres(t, ctx)) return
    const ds = open({ timeoutMs: 10_000 })
    try {
      const warm = await ds.query('select 1 as n')
      assert.equal(warm.rows[0].n, 1)
      const started = Date.now()
      await assert.rejects(() => ds.query('select count(*) as n from generate_series(1, 2000000000) as g', {}, { timeoutMs: 300 }), error => isError(error, 'timeout', /超时/))
      assert.ok(Date.now() - started < 4_000, `超时花了 ${Date.now() - started} ms`)
      const again = await ds.query('select 1 as n')
      assert.equal(again.rows[0].n, 1)
      assert.equal(ds.log().at(-1).ok, true)
      assert.equal(ds.log().at(-2).ok, false)
      assert.match(ds.log().at(-2).error, /超时/)
      await assert.rejects(() => ds.query('select ('), error => isError(error, 'syntax', /语法/))
      await assert.rejects(() => ds.query('select * from "没有这张表"'), error => isError(error, 'unknown-table', /没有这张表/))
      await assert.rejects(() => ds.query('select {period} as p'), error => isError(error, 'missing-param', /period/))
      assert.equal((await ds.query('select 7 as n;')).rows[0].n, 7)
    } finally {
      await ds.close()
    }
  })

  test('行数上限、同名占位符、类型转换', async (t) => {
    if (skipWithoutPostgres(t, ctx)) return
    const table = `${q(schema)}.${q('typed')}`
    await ctx.exec(`create table ${table} (
      id int,
      n8 int8,
      num numeric,
      flag boolean,
      d date,
      ts timestamp,
      tstz timestamptz,
      j json,
      jb jsonb
    )`)
    await ctx.exec(
      `insert into ${table} (id, n8, num, flag, d, ts, tstz, j, jb) values
        (1, 42, 1.50, true, '2024-06-01', '2024-06-01 12:30:45.5', '2024-06-01 20:30:45.5+08', '{"a":1}', '{"b":2}'),
        (2, 9223372036854775807, 9007199254740993, false, '2024-06-02', null, null, 'null', null),
        (3, null, null, null, null, null, null, null, null),
        (4, 7, 3, true, '2024-06-03', null, null, null, null)`,
    )
    const dateParser = pg.types.getTypeParser(1082, 'text')
    const ds = open()
    try {
      const exact = await ds.query('select id from typed order by id', {}, { maxRows: 4 })
      assert.equal(exact.rows.length, 4)
      assert.equal(exact.truncated, false)
      const cut = await ds.query('select id from typed order by id', {}, { maxRows: 2 })
      assert.equal(cut.rows.length, 2)
      assert.equal(cut.truncated, true)
      assert.deepEqual(cut.rows.map(row => row.id), [1, 2])
      const limited = open({ maxRows: 1 })
      try {
        const capped = await limited.query('select id from typed order by id')
        assert.equal(capped.rows.length, 1)
        assert.equal(capped.truncated, true)
      } finally {
        await limited.close()
      }

      const bound = await ds.query('select {b} as b, {a} as a, {b} as b2', { a: 1, b: 'x' })
      assert.equal(bound.sql, 'select $1 as b, $2 as a, $1 as b2')
      assert.equal(bound.rows[0].b, 'x')
      assert.equal(String(bound.rows[0].a), '1')
      assert.equal(bound.rows[0].b2, 'x')
      assert.equal(ds.log().at(-1).sql, 'select {b} as b, {a} as a, {b} as b2')
      const filtered = await ds.query('select id from typed where id = {id}', { id: 2 })
      assert.equal(filtered.rows[0].id, 2)
      assert.equal(typeof filtered.rows[0].id, 'number')

      const row = (await ds.query('select n8, num, flag, d, ts, tstz, j, jb from typed where id = 1')).rows[0]
      assert.equal(row.n8, 42)
      assert.equal(typeof row.n8, 'number')
      assert.equal(row.num, 1.5)
      assert.equal(typeof row.num, 'number')
      assert.equal(row.flag, 1)
      assert.equal(typeof row.flag, 'number')
      assert.equal(row.d, '2024-06-01')
      assert.equal(typeof row.d, 'string')
      assert.equal(row.ts, '2024-06-01T12:30:45.500Z')
      assert.equal(row.tstz, '2024-06-01T12:30:45.500Z')
      assert.equal(typeof row.j, 'string')
      assert.match(row.j, /"a"/)
      assert.equal(typeof row.jb, 'string')
      assert.match(row.jb, /"b"/)
      const big = (await ds.query('select n8, num, flag from typed where id = 2')).rows[0]
      assert.equal(big.n8, '9223372036854775807')
      assert.equal(typeof big.n8, 'string')
      assert.equal(big.num, '9007199254740993')
      assert.equal(typeof big.num, 'string')
      assert.equal(big.flag, 0)
      const summed = await ds.query('select sum(id) as n, count(*) as c from typed')
      assert.equal(summed.rows[0].n, 10)
      assert.equal(typeof summed.rows[0].n, 'number')
      assert.equal(summed.rows[0].c, 4)
      assert.equal(typeof summed.rows[0].c, 'number')
      assert.equal(pg.types.getTypeParser(1082, 'text'), dateParser)
      assert.equal(dateParser('2024-06-01') instanceof Date, true)
    } finally {
      await ds.close()
    }
  })

  test('tables / describe / profile，表不存在报错，估计行数', async (t) => {
    if (skipWithoutPostgres(t, ctx)) return
    const site = `${q(schema)}.${q('站点')}`
    await ctx.exec(`create table ${site} ("站点ID" bigint, "名称" text, "停用时间" date, "更新时间" text)`)
    await ctx.exec(
      `insert into ${site} values (1, 'a', null, '2024-01-01'), (2, 'b', '2024-01-01', '2024-02-01'), (3, 'a', '2024-06-01', null), (null, null, null, null)`,
    )
    await ctx.exec(`create table ${q(schema)}.${q('a_t')} (id int)`)
    await ctx.exec(`create table ${q(schema)}.${q('m_t')} (id int)`)
    await ctx.exec(`create table ${q(schema)}.${q('b_t')} (id int, name text)`)
    await ctx.exec(`insert into ${q(schema)}.${q('b_t')} values (1, 'z')`)
    await ctx.exec(`create view ${q(schema)}.${q('v_demo')} as select 1 as n`)
    await ctx.exec(`grant select on ${q(schema)}.${q('v_demo')} to ${q(ctx.reader.user)}`)
    const other = randomSchema()
    await createSchema(ctx, other)
    await ctx.exec(`create table ${q(other)}.${q('visible')} (id int)`)
    await ctx.exec(`create table ${q(schema)}.${q('wide')} (id int)`)
    await ctx.exec(`insert into ${q(schema)}.${q('wide')} values (1), (2)`)
    await ctx.exec('update pg_class set reltuples = 1500000 where oid = $1::regclass', [`${q(schema)}.${q('wide')}`])
    const ds = open()
    try {
      const tables = await ds.tables()
      const names = tables.map(table => table.name)
      assert.equal(names.includes('visible'), false)
      assert.equal(names.includes('v_demo'), true)
      assert.equal(names.includes('站点'), true)
      const ascii = names.filter(name => name === 'a_t' || name === 'b_t' || name === 'm_t')
      assert.deepEqual(ascii, ['a_t', 'b_t', 'm_t'])
      const found = tables.find(table => table.name === '站点')
      assert.equal(found.columns, 4)
      assert.equal(found.rows, 4)
      assert.equal(found.rowsEstimated, undefined)
      const orders = tables.find(table => table.name === 'b_t')
      assert.equal(orders.columns, 2)
      assert.equal(orders.rows, 1)
      const wide = tables.find(table => table.name === 'wide')
      assert.equal(wide.rows, 1500000)
      assert.equal(wide.rowsEstimated, true)
      const view = tables.find(table => table.name === 'v_demo')
      assert.equal(view.columns, 1)
      assert.equal(view.rows, 1)
      assert.deepEqual(await ds.describe('站点'), [
        { name: '站点ID', type: 'bigint' },
        { name: '名称', type: 'text' },
        { name: '停用时间', type: 'date' },
        { name: '更新时间', type: 'text' },
      ])
      assert.deepEqual(await ds.describe('v_demo'), [{ name: 'n', type: 'integer' }])
      await assert.rejects(() => ds.describe('没有这张表'), error => isError(error, 'unknown-table', /没有这张表/))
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
      assert.equal(byName['停用时间'].type, 'date')
      assert.deepEqual(byName['停用时间'].samples, ['2024-01-01', '2024-06-01'])
      const only = await ds.profile('站点', ['名称'])
      assert.deepEqual(only.columns.map(column => column.name), ['名称'])
      await assert.rejects(() => ds.profile('站点', ['名称', 'nope"; drop table "站点']), error => isError(error, 'unknown-table', /nope/))
      const viaPath = await ds.query('select count(*) as n from "站点"')
      assert.equal(viaPath.rows[0].n, 4)
    } finally {
      await ds.close()
      await dropSchema(ctx, other).catch(() => undefined)
    }
  })

  test('密码不出现在 log 和错误信息里', async (t) => {
    if (skipWithoutPostgres(t, ctx)) return
    const secret = ctx.reader.password
    const ds = open()
    try {
      await assert.rejects(() => ds.query('select ('), error => {
        assert.equal(error.message.includes(secret), false)
        assert.equal(JSON.stringify(ds.log()).includes(secret), false)
        return isError(error, 'syntax')
      })
      assert.equal(JSON.stringify(ds.log()).includes(secret), false)
    } finally {
      await ds.close()
    }
    const fake = `super-secret-pw-${schema}`
    const bad = openDataSource({
      id: 'bad',
      driver: 'postgres',
      host: ctx.reader.host,
      port: ctx.reader.port,
      database: ctx.reader.database,
      user: ctx.reader.user,
      password: fake,
      schema,
    })
    try {
      await assert.rejects(() => bad.query('select 1 as n'), error => {
        assert.equal(error.message.includes(fake), false)
        assert.equal(error.message.includes(secret), false)
        assert.equal(JSON.stringify(bad.log()).includes(fake), false)
        return isError(error, 'driver')
      })
    } finally {
      await bad.close()
    }
  })

  test('日志保留最近 500 条；close 之后抛 closed', async (t) => {
    if (skipWithoutPostgres(t, ctx)) return
    const logged = open({ id: 'log' })
    try {
      await logged.query('select 1 as n')
      const ok = logged.log().at(-1)
      assert.equal(ok.ok, true)
      assert.equal(ok.rows, 1)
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
    const ds = open({ id: 'c' })
    assert.equal((await ds.query('select 1 as n')).rows[0].n, 1)
    await ds.close()
    await ds.close()
    await assert.rejects(() => ds.query('select 1'), error => isError(error, 'closed'))
    await assert.rejects(() => ds.tables(), error => isError(error, 'closed'))
    await assert.rejects(() => ds.describe('t'), error => isError(error, 'closed'))
    await assert.rejects(() => ds.profile('t'), error => isError(error, 'closed'))
    assert.throws(() => ds.log(), error => isError(error, 'closed'))
  })
})
