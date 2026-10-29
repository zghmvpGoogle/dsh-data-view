// The 数据源 page's primary PostgreSQL source feeds the tools: the same synthetic warehouse in SQLite and in PostgreSQL
// gives the same scores, grades and payouts station by station, and the tools say which dialect they read. 合成数据.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { importSqliteToPostgres } from '../../scripts/synthetic/to-postgres.mjs'
import { scoreCompute } from '../../tools/src/compute.ts'
import { batchHealth, catalogList, libraryDataService, sqlQuery } from '../../tools/src/data-tools.ts'
import { DataSourceRegistry, memorySecrets } from '../../tools/src/datasources.ts'
import { activeWarehouse, resetWarehouseCache, sourceProbe, useRegistry } from '../../tools/src/warehouse.ts'
import { dropSchema, randomSchema, skipWithoutPostgres, startTestPostgres } from '../datasource/pg-helper.mjs'
import { REPO, tempHost } from '../host/temp-library.mjs'

const CITY = '广州'
const PERIOD = '2026-10'
const STATIONS = 24
const MAPPINGS = 'fixtures/synthetic/mappings.json'

describe('PostgreSQL 主数据库', { concurrency: 1, timeout: 300_000 }, () => {
  let ctx
  let schema
  let dir
  let sqliteDs
  let sqliteHost
  let pgHost
  let registry
  let primaryId

  before(async () => {
    ctx = await startTestPostgres()
    if (!ctx) return
    schema = randomSchema()
    dir = mkdtempSync(join(tmpdir(), 'dsa-pg-primary-'))
    const dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { city: CITY, period: PERIOD, stations: STATIONS, seed: 20261018 })
    const { admin, reader } = ctx
    await importSqliteToPostgres(dbPath, { schema, grant: reader.user, connection: { host: admin.host, port: admin.port, user: admin.user, password: admin.password, database: admin.database } })

    const mappings = JSON.parse(readFileSync(join(REPO, MAPPINGS), 'utf8')).mappings
    sqliteDs = openDataSource({ id: 'ds-sqlite', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    sqliteHost = tempHost()
    sqliteHost.svc.warehouse = { id: 'ds-sqlite', label: '合成数仓', synthetic: true, dialect: 'sqlite', ds: sqliteDs, mappings, mappingsPath: join(REPO, MAPPINGS), buildCityInput, inputs: new Map() }

    registry = new DataSourceRegistry({ file: join(dir, 'datasources.json'), repoRoot: REPO, secrets: memorySecrets(), env: () => null, probe: sourceProbe(REPO, {}) })
    const saved = await registry.save({ label: '合成 PG 库', host: reader.host, port: reader.port, database: reader.database, user: reader.user, password: reader.password, schema, mappings: MAPPINGS })
    primaryId = saved.id
    pgHost = tempHost()
    pgHost.svc.sourceRegistry = registry
  })

  after(async () => {
    await resetWarehouseCache()
    await sqliteDs?.close()
    sqliteHost?.cleanup()
    pgHost?.cleanup()
    if (ctx && schema) await dropSchema(ctx, schema).catch(() => undefined)
    await ctx?.stop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  test('the primary source is the PostgreSQL connection and the tools say so', async t => {
    if (skipWithoutPostgres(t, ctx)) return
    const looked = await activeWarehouse(pgHost.svc, {})
    assert.equal(looked.error, undefined)
    assert.equal(looked.warehouse.dialect, 'postgres')
    assert.equal(looked.warehouse.origin, 'page')
    assert.equal(looked.warehouse.synthetic, true, 'the synthetic mapping file marks the data synthetic')
    const status = await libraryDataService(pgHost.svc, registry).status()
    assert.equal(status.kind, 'warehouse')
    assert.equal(status.dialect, 'postgres')
    assert.equal(status.sourceId, primaryId)
    assert.equal(status.label, '合成 PG 库')
    const listed = await catalogList(looked.warehouse)
    assert.equal(listed.value.dialect, 'PostgreSQL')
    assert.ok(listed.value.tables.some(table => table.name === 'report_灯塔_订单_站点'))
    assert.match(JSON.stringify(listed.meta.preview.columns[0]), /information_schema/)
  })

  test('in the host the tools read the registry the bundle installed, not the Host\'s dataSources() Remote method', async t => {
    if (skipWithoutPostgres(t, ctx)) return
    // ctx.dsaLibrary is the LibraryHost: it has a dataSources() Remote for the page, which is not the registry
    const { sourceRegistry: _, ...svc } = pgHost.svc
    const hostLike = { ...svc, dataSources: async () => registry.list() }
    useRegistry(registry)
    try {
      const looked = await activeWarehouse(hostLike, {})
      assert.equal(looked.error, undefined, looked.error)
      assert.equal(looked.warehouse.dialect, 'postgres')
      assert.equal(looked.warehouse.id, primaryId)
    } finally {
      useRegistry(null)
    }
  })

  test('score_compute gives the same scores, grades and payouts on PostgreSQL as on SQLite (合成数据)', async t => {
    if (skipWithoutPostgres(t, ctx)) return
    const onSqlite = await scoreCompute(sqliteHost.svc, { rule: '配送准时率', city: CITY })
    const onPg = await scoreCompute(pgHost.svc, { rule: '配送准时率', city: CITY })
    assert.equal(onPg.value.stations, STATIONS)
    assert.equal(onPg.value.dataSource, '合成 PG 库')
    assert.equal(onPg.value.synthetic, true)
    const a = sqliteHost.runStore.get(onSqlite.value.runId).result
    const b = pgHost.runStore.get(onPg.value.runId).result
    const byStation = scores => Object.fromEntries(scores.map(s => [s.station, s.total?.value ?? null]))
    assert.deepEqual(byStation(b.scores), byStation(a.scores))
    assert.deepEqual(b.grades, a.grades)
    assert.deepEqual(b.payouts ?? null, a.payouts ?? null)
    assert.deepEqual(b.scores, a.scores)
  })

  test('data_profile and sql_query read the same rows from PostgreSQL', async t => {
    if (skipWithoutPostgres(t, ctx)) return
    const pgWh = (await activeWarehouse(pgHost.svc, {})).warehouse
    const sqliteWh = sqliteHost.svc.warehouse
    const [pgHealth, sqliteHealth] = await Promise.all([batchHealth(pgWh, { period: PERIOD, city: CITY }), batchHealth(sqliteWh, { period: PERIOD, city: CITY })])
    assert.equal(pgHealth.value.stations, sqliteHealth.value.stations)
    assert.deepEqual(pgHealth.value.tables, sqliteHealth.value.tables)
    const sql = 'select "站点ID" as 站点, sum("推配单量") as 推配 from "report_灯塔_订单_站点" group by "站点ID" order by "站点ID"'
    const [p, s] = await Promise.all([sqlQuery(pgWh, { sql }), sqlQuery(sqliteWh, { sql })])
    assert.deepEqual(p.value.data, s.value.data)
    assert.equal(p.value.dialect, 'PostgreSQL')
  })

  test('switching the primary source to a broken connection is an error, never a fallback', async t => {
    if (skipWithoutPostgres(t, ctx)) return
    const broken = await registry.save({ label: '错误密码', host: ctx.reader.host, port: ctx.reader.port, database: ctx.reader.database, user: ctx.reader.user, password: 'wrong-password', schema, mappings: MAPPINGS })
    const probe = await registry.test(broken.id)
    assert.equal(probe.ok, false)
    assert.ok(!probe.message.includes('wrong-password'))
    const good = await registry.test(primaryId)
    assert.equal(good.ok, true)
    assert.match(good.message, /PostgreSQL/)
    assert.ok(good.tables >= 10)
    await registry.setPrimary(broken.id)
    try {
      const outcome = await scoreCompute(pgHost.svc, { rule: '配送准时率', city: CITY })
      const text = JSON.stringify(outcome.value)
      assert.match(text, /password authentication failed|无法连接|连接/, text.slice(0, 300))
      assert.ok(!text.includes('wrong-password'))
      assert.notEqual(outcome.value.stations, STATIONS)
    } finally {
      await registry.setPrimary(primaryId)
      await registry.remove(broken.id)
    }
    const tables = await registry.tables(primaryId)
    const orders = tables.find(table => table.name === 'report_灯塔_订单_站点')
    assert.ok(orders.columns.some(column => column.name === '日期' && column.type === 'date'))
  })
})
