// F1.2（docs/foundation-plan.md）：取数带时间、10 分钟内复用、“重新计算”重新取数；数据没变时仍是同一次运行。
// 也覆盖 F1.5 的最新数据月份和 F2.4 的运行来源结构。数仓是合成数据，这里的数字不是真实考核结果。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { latestDataMonth, libraryDataService } from '../../tools/src/data-tools.ts'
import { cityInputFor, INPUT_TTL_MS, resetWarehouseCache, withFreshData } from '../../tools/src/warehouse.ts'
import { REPO, tempHost } from '../host/temp-library.mjs'

const GZ = 'xiaoxiang_partner_station:广州:2026-10'
const entry = { versionId: 'v', period: '2026-10', scope: { values: ['广州'] } }

describe('输入缓存：有效期与重新取数', () => {
  const fake = () => {
    let calls = 0
    const wh = { ds: {}, mappings: [], synthetic: true, inputs: new Map(), buildCityInput: async () => { calls++; return { input: { stations: [{ id: `S${calls}` }] }, report: { stations: 1, measures: [], missing: [], previousMissing: [], invalid: [], days: { badWeather: 0, peakBadOrderShare: 0 }, params: 0, queries: 1, elapsedMs: 1 } } } }
    return { wh, calls: () => calls }
  }

  test('10 分钟内复用同一次取数，并带取数时间；过期后重新取', async () => {
    const { wh, calls } = fake()
    const t0 = Date.parse('2026-11-04T08:00:00Z')
    const a = await cityInputFor(wh, {}, entry, null, { now: t0 })
    const b = await cityInputFor(wh, {}, entry, null, { now: t0 + INPUT_TTL_MS - 1 })
    assert.equal(calls(), 1)
    assert.equal(a, b)
    assert.equal(a.fetchedAt, '2026-11-04T08:00:00.000Z')
    const c = await cityInputFor(wh, {}, entry, null, { now: t0 + INPUT_TTL_MS + 1 })
    assert.equal(calls(), 2)
    assert.notEqual(c.fetchedAt, a.fetchedAt)
  })

  test('freshAfter：已完成的旧取数不复用，进行中的复用（看板全部刷新只取一次）', async () => {
    const { wh, calls } = fake()
    const t0 = Date.parse('2026-11-04T08:00:00Z')
    await cityInputFor(wh, {}, entry, null, { now: t0 })
    await cityInputFor(wh, {}, entry, null, { now: t0 + 1000, freshAfter: t0 + 1000 })
    assert.equal(calls(), 2)
    const a = cityInputFor(wh, {}, entry, null, { now: t0 + 2000, freshAfter: t0 + 2000 })
    const b = cityInputFor(wh, {}, entry, null, { now: t0 + 2001, freshAfter: t0 + 2001 })
    assert.equal(await a, await b)
    assert.equal(calls(), 3)
  })

  test('withFreshData：范围内第一次重新取，之后共用这一次', async () => {
    const { wh, calls } = fake()
    await cityInputFor(wh, {}, entry)
    await withFreshData(async () => {
      await cityInputFor(wh, {}, entry)
      await cityInputFor(wh, {}, entry)
    }, Date.now() + 60_000)
    assert.equal(calls(), 2)
  })
})

describe('页面“重新计算”在合成数仓上重新取数（合成数据）', { concurrency: 1, timeout: 240_000 }, () => {
  let dir, dbPath, ds, host, svc
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-fetch-fresh-'))
    dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { city: '广州', period: '2026-10', stations: 20, seed: 20261104 })
    const mappings = JSON.parse(readFileSync(join(REPO, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    host = tempHost()
    svc = host.svc
    svc.warehouse = { id: 'ds-synthetic', label: '合成数仓', synthetic: true, ds, mappings, mappingsPath: join(REPO, 'fixtures/synthetic/mappings.json'), buildCityInput, inputs: new Map() }
    svc.runStore.setDataService(libraryDataService(svc))
  })
  after(async () => {
    await resetWarehouseCache()
    if (ds) await ds.close()
    if (host) host.cleanup()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  test('不带 refresh 复用；带 refresh 读到改过的数据、换新运行；数据没变时是同一运行、取数时间前移', async () => {
    const first = await svc.runStore.compute(GZ)
    assert.match(first.fetchedAt, /^\d{4}-\d{2}-\d{2}T/)
    const view = svc.runStore.results(first.id)
    assert.equal(view.fetchedAt, first.fetchedAt)

    const db = new DatabaseSync(dbPath)
    db.exec('update "report_灯塔_订单_站点" set "超时单量" = "超时单量" + 50')
    db.close()

    const again = await svc.runStore.compute(GZ)
    assert.equal(again.id, first.id, '不带 refresh：10 分钟内复用上次取数')
    const fresh = await svc.runStore.compute(GZ, undefined, { refresh: true })
    assert.notEqual(fresh.id, first.id, '带 refresh：读到新数据，换一次运行')

    await new Promise(resolve => setTimeout(resolve, 5))
    const same = await svc.runStore.compute(GZ, undefined, { refresh: true })
    assert.equal(same.id, fresh.id, '数据没变：同一次运行')
    assert.ok(same.fetchedAt > fresh.fetchedAt, '取数时间前移')
    assert.equal(svc.runStore.get(same.id).fetchedAt, same.fetchedAt)
  })

  test('运行来源结构：合成、试算、带取数时间', () => {
    const run = svc.runStore.list()[0]
    const p = svc.runStore.provenance(run.id)
    assert.equal(p.kind, 'synthetic')
    assert.equal(p.baseline, 'trial')
    assert.equal(p.label, '合成数仓')
    assert.ok(p.fetchedAt)
  })

  test('最新数据月份取自映射的日期列', async () => {
    const db = new DatabaseSync(dbPath)
    const max = db.prepare('select max("日期") as v from "report_灯塔_订单_站点"').get().v
    db.close()
    assert.equal(await latestDataMonth(svc.warehouse), String(max).slice(0, 7))
    assert.equal(await latestDataMonth({ ds, mappings: [] }), null)
  })
})
