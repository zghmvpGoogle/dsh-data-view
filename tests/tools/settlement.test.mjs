// Settlement runs (Phase 2.1, review §6.5) on the synthetic warehouse (合成数据): a published settlement is the
// baseline of the computing tools, reads back the same bytes, and stays as it was after the warehouse changes.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { SettlementStore } from '../../library-host/src/settlements.ts'
import { stationRank } from '../../tools/src/intents.ts'
import { settlementCreate, settlementList, settlementPublish } from '../../tools/src/settlement.ts'
import { resetWarehouseCache } from '../../tools/src/warehouse.ts'
import { REPO, tempHost } from '../host/temp-library.mjs'

const CITY = '广州'

describe('结算批次（合成数据）', { concurrency: 1, timeout: 240_000 }, () => {
  let dir, dbPath, ds, host, store

  const connect = async () => {
    await resetWarehouseCache()
    if (ds) await ds.close()
    const mappings = JSON.parse(readFileSync(join(REPO, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    host.svc.warehouse = { id: 'ds-synthetic', label: '合成数仓', synthetic: true, ds, mappings, mappingsPath: join(REPO, 'fixtures/synthetic/mappings.json'), buildCityInput, inputs: new Map() }
  }

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-settlement-'))
    dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { city: CITY, period: '2026-10', stations: 60, seed: 20261018 })
    host = tempHost()
    store = new SettlementStore(host.store, join(host.dir, 'data/settlements'))
    host.svc.settlementStore = store
    await connect()
  })

  after(async () => {
    await resetWarehouseCache()
    if (ds) await ds.close()
    if (host) host.cleanup()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  const assumptions = out => out.meta.assumptions.map(a => a.text).join('\n')
  let first

  test('without a published settlement every card is a trial', async () => {
    const out = await stationRank(host.svc, { city: CITY, limit: 3 })
    assert.match(assumptions(out), /试算：本月还没有发布结算批次/)
    assert.equal(settlementList(host.svc, { city: CITY }).value.total, 0)
  })

  test('create freezes the month with its checks; the same data gives the same draft', async () => {
    const made = await settlementCreate(host.svc, { city: CITY }, 'owner')
    assert.equal(made.value.found, undefined, made.value.error)
    first = made.value
    assert.equal(first.state, 'draft')
    assert.match(first.id, /^stl-[0-9a-f]{12}$/)
    const checks = first.checks.join('\n')
    assert.match(checks, /注意 · 数据来源：合成数仓/)
    assert.match(checks, /通过 · 指标库/)
    assert.match(checks, /通过 · 总分：60 个站点都有总分/)
    assert.match(checks, /注意 · 待确认决策：结果依赖 \d+ 条还没人确认的决策/)
    assert.equal(first.input.stations, 60)
    const again = await settlementCreate(host.svc, { city: CITY }, 'owner')
    assert.equal(again.value.id, first.id)
  })

  test('published: the tools read it, the card says so, and it reads back the same bytes', async () => {
    const file = join(store.dir, `${first.id}.json`)
    const before = readFileSync(file)
    const published = settlementPublish(host.svc, { id: first.id }, 'owner')
    assert.equal(published.value.state, 'published', published.value.error)
    assert.deepEqual(readFileSync(file), before, 'publishing writes the state file only')
    const out = await stationRank(host.svc, { city: CITY, limit: 3 })
    assert.equal(out.value.runId, first.runId)
    assert.match(assumptions(out), new RegExp(`基于已发布的结算批次 ${first.id}`))
    assert.match(settlementPublish(host.svc, { id: first.id }, 'owner').value.error, /只有草稿能发布/)
  })

  test('a changed warehouse does not change the published month; a new draft supersedes it once published', async () => {
    const frozen = JSON.stringify(store.run(first.id).result)
    const db = new DatabaseSync(dbPath)
    db.exec(`UPDATE "report_灯塔_订单_站点" SET "超时单量" = "超时单量" + 40 WHERE "站点ID" = 'G007'`)
    db.close()
    await connect()
    const settled = await stationRank(host.svc, { city: CITY, limit: 60 })
    assert.equal(settled.value.runId, first.runId, 'the baseline is still the published run')
    assert.equal(JSON.stringify(store.run(first.id).result), frozen)

    // data/runs cleared: the frozen run is put back
    rmSync(join(host.dir, 'data/runs'), { recursive: true, force: true })
    assert.equal((await stationRank(host.svc, { city: CITY, limit: 3 })).value.runId, first.runId)

    const second = (await settlementCreate(host.svc, { city: CITY }, 'owner')).value
    assert.notEqual(second.id, first.id, 'new data, new settlement')
    assert.notEqual(second.runId, first.runId)
    assert.equal(settlementPublish(host.svc, { id: second.id }, 'owner').value.state, 'published')
    assert.equal(store.get(first.id).state, 'superseded')
    assert.equal(store.published(CITY, '2026-10').id, second.id)
    assert.equal((await stationRank(host.svc, { city: CITY, limit: 3 })).value.runId, second.runId)
    const listed = settlementList(host.svc, { city: CITY }).value
    assert.equal(listed.total, 2)
    assert.deepEqual(listed.settlements.map(s => s.state).sort(), ['published', 'superseded'])
  })

  test('a clause no executor was reviewed against: the check fails and the draft cannot be published (review §6.4.3)', async () => {
    const file = join(host.root, '2026-10/广州/library.json')
    const lib = JSON.parse(readFileSync(file, 'utf8'))
    const special = lib.overrides.find(o => o.kind === 'special_day')
    lib.sourceBlocks.find(b => b.id === special.meta.source[0]).text += '（另：当日停运站点不参与特殊日排名）'
    writeFileSync(file, JSON.stringify(lib, null, 2))
    host.store.invalidate()
    const made = (await settlementCreate(host.svc, { city: CITY }, 'owner')).value
    assert.match(made.checks.join('\n'), /不通过 · 执行器条款：执行器所依据的条款已变化，需工程复核：override_special_day（override:special_day）/)
    assert.match(settlementPublish(host.svc, { id: made.id }, 'owner').value.error, /检查不通过/)
  })

  test('the sample city cannot be published', async () => {
    const sample = tempHost()
    try {
      sample.svc.warehouse = null
      sample.svc.settlementStore = new SettlementStore(sample.store, join(sample.dir, 'data/settlements'))
      const made = (await settlementCreate(sample.svc, { city: CITY }, 'owner')).value
      assert.match(made.checks.join('\n'), /不通过 · 数据来源：样例数据/)
      assert.match(settlementPublish(sample.svc, { id: made.id }, 'owner').value.error, /检查不通过/)
    } finally { sample.cleanup() }
  })
})
