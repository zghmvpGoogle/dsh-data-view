// Synthetic warehouse imported into PostgreSQL yields the same city input as SQLite. 合成数据.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { dropSchema, randomSchema, skipWithoutPostgres, startTestPostgres } from '../../tests/datasource/pg-helper.mjs'
import { generateWarehouse } from './warehouse.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'to-postgres.mjs')
const CITY = '广州'
const PERIOD = '2026-10'

function scrub(text, secrets) {
  let out = text ?? ''
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('***')
  }
  return out
}

describe('合成数仓导入 PostgreSQL', { timeout: 180_000 }, () => {
  let ctx
  let schema
  let dir

  before(async () => {
    ctx = await startTestPostgres()
    if (!ctx) return
    schema = randomSchema()
    dir = mkdtempSync(join(tmpdir(), 'dsa-pg-wh-'))
  })

  after(async () => {
    if (ctx && schema) await dropSchema(ctx, schema).catch(() => undefined)
    await ctx?.stop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  test('SQLite 与 PostgreSQL 上同一城市同一期间的 stations 深度相等（合成数据）', async (t) => {
    if (skipWithoutPostgres(t, ctx)) return
    const dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { city: CITY, period: PERIOD, stations: 8, seed: 20261018 })
    const secrets = [ctx.admin.password, ctx.reader.password]
    const imported = spawnSync(process.execPath, [SCRIPT, dbPath, '--schema', schema, '--grant', ctx.reader.user], {
      env: {
        ...process.env,
        PGHOST: ctx.admin.host,
        PGPORT: String(ctx.admin.port),
        PGUSER: ctx.admin.user,
        PGPASSWORD: ctx.admin.password,
        PGDATABASE: ctx.admin.database,
      },
      encoding: 'utf8',
    })
    assert.equal(imported.status, 0, scrub(`${imported.stderr}\n${imported.stdout}`, secrets))
    assert.match(imported.stdout, /合成数据/)
    assert.match(imported.stdout, /base_站点/)
    assert.equal(imported.stdout.includes(ctx.admin.password), false)
    const dateCol = await ctx.exec(
      `select data_type from information_schema.columns where table_schema = $1 and table_name = 'base_站点' and column_name = '开站时间'`,
      [schema],
    )
    assert.equal(dateCol.rows[0].data_type, 'date')
    const dayCol = await ctx.exec(
      `select data_type from information_schema.columns where table_schema = $1 and table_name = 'report_灯塔_订单_站点' and column_name = '日期'`,
      [schema],
    )
    assert.equal(dayCol.rows[0].data_type, 'date')
    const monthCol = await ctx.exec(
      `select data_type from information_schema.columns where table_schema = $1 and table_name = 'report_骑手月度' and column_name = '月份'`,
      [schema],
    )
    assert.equal(monthCol.rows[0].data_type, 'text')
    const intCol = await ctx.exec(
      `select data_type from information_schema.columns where table_schema = $1 and table_name = 'report_灯塔_订单_站点' and column_name = '推配单量'`,
      [schema],
    )
    assert.equal(intCol.rows[0].data_type, 'bigint')

    const lib = JSON.parse(readFileSync(join(ROOT, 'data/library/2026-10/广州/library.json'), 'utf8'))
    const doc = JSON.parse(readFileSync(join(ROOT, 'fixtures/synthetic/mappings.json'), 'utf8'))
    const sqlite = openDataSource({ id: 'sqlite', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    const postgres = openDataSource({
      id: 'pg',
      driver: 'postgres',
      host: ctx.reader.host,
      port: ctx.reader.port,
      database: ctx.reader.database,
      user: ctx.reader.user,
      password: ctx.reader.password,
      schema,
      label: '合成数仓',
    })
    try {
      const fromSqlite = await buildCityInput({ ds: sqlite, mappings: doc.mappings, lib, city: CITY, period: PERIOD, synthetic: true })
      const fromPg = await buildCityInput({ ds: postgres, mappings: doc.mappings, lib, city: CITY, period: PERIOD, synthetic: true })
      assert.deepEqual(fromPg.input.stations, fromSqlite.input.stations)
    } finally {
      await sqlite.close()
      await postgres.close()
    }
  })
})
