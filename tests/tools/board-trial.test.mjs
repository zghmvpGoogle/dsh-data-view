// 按当前数据试算 (docs/board-redesign-plan.md §3.4, B4): a conversation result whose baseline is the month's published
// settlement reruns on the frozen input (same numbers after the warehouse changes); the trial reads the warehouse now.
// On a synthetic warehouse (合成数据, 60 stations); nothing here is a real assessment result.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { RerunRegistry, ResultStore } from '../../library-host/src/session-results.ts'
import { SettlementStore } from '../../library-host/src/settlements.ts'
import { stationRank } from '../../tools/src/intents.ts'
import { registerRerunners, runAndRecord } from '../../tools/src/results-hook.ts'
import { inSession } from '../../tools/src/session-scope.ts'
import { settlementCreate, settlementPublish } from '../../tools/src/settlement.ts'
import { resetWarehouseCache } from '../../tools/src/warehouse.ts'
import { REPO, tempHost } from '../host/temp-library.mjs'

const CITY = '广州'

describe('按当前数据试算（合成数据）', { concurrency: 1, timeout: 240_000 }, () => {
  let dir, dbPath, ds, host, svc
  const bodies = new Map([['station_rank', (s, a) => stationRank(s, a)]])

  const connect = async () => {
    await resetWarehouseCache()
    if (ds) await ds.close()
    const mappings = JSON.parse(readFileSync(join(REPO, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    svc.warehouse = { id: 'ds-synthetic', label: '合成数仓', synthetic: true, ds, mappings, mappingsPath: join(REPO, 'fixtures/synthetic/mappings.json'), buildCityInput, inputs: new Map() }
  }

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-board-trial-'))
    dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { city: CITY, period: '2026-10', stations: 60, seed: 20261018 })
    host = tempHost()
    svc = host.svc
    svc.settlementStore = new SettlementStore(host.store, join(host.dir, 'data/settlements'))
    svc.resultStore = new ResultStore(host.store)
    svc.rerun = new RerunRegistry()
    await connect()
    registerRerunners({ dsaLibrary: svc }, bodies)
  })

  after(async () => {
    await resetWarehouseCache()
    if (ds) await ds.close()
    if (host) host.cleanup()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  test('结算基线：重算读冻结数据不变，试算读数仓现在的数据', async () => {
    const draft = (await settlementCreate(svc, { city: CITY }, 'owner')).value
    assert.equal(settlementPublish(svc, { id: draft.id }, 'owner').value.state, 'published')
    const args = { city: CITY, limit: 60 }
    const out = await inSession('t1', () => runAndRecord('station_rank', () => stationRank(svc, args), args, svc, true))
    assert.equal(out.value.runId, draft.runId)
    const recipe = svc.resultStore.get('t1', out.meta.resultRef).recipe
    assert.deepEqual(recipe.baseline, { kind: 'settlement', id: draft.id })

    const db = new DatabaseSync(dbPath)
    db.exec(`UPDATE "report_灯塔_订单_站点" SET "超时单量" = "超时单量" + 40 WHERE "站点ID" = 'G007'`)
    db.close()
    await connect()

    const again = await svc.rerun.run(recipe)
    assert.equal(again.ok, true, again.reason)
    assert.equal(again.runId, draft.runId, '按原条件重算仍是已发布的结算')

    const trial = await svc.rerun.run(recipe, { live: true })
    assert.equal(trial.ok, true, trial.reason)
    assert.notEqual(trial.runId, draft.runId, '试算读的是改过的数仓')
    const text = JSON.stringify(trial.meta)
    assert.doesNotMatch(text, new RegExp(`基于已发布的结算批次 ${draft.id}`))

    // the live scope ends with the trial: the next plain rerun is the settlement again
    assert.equal((await svc.rerun.run(recipe)).runId, draft.runId)
  })
})
