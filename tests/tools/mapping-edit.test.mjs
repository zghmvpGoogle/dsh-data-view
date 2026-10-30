// Field mapping editor (trial, save, remove) on a generated synthetic warehouse (合成数据). The mapping file is a
// temporary copy of fixtures/synthetic/mappings.json; the fixture itself is never written.
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { buildCityInput, measureSql, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { mappingEditorFor } from '../../tools/src/data-tools.ts'
import { checkDraft, removeMapping, saveMapping, trialMapping } from '../../tools/src/mapping-edit.ts'
import { mappingSave } from '../../tools/src/mapping-save.ts'
import { REPO, tempHost } from '../host/temp-library.mjs'

const PERIOD = '2026-10'
const CITY = '广州'
const GZ = `xiaoxiang_partner_station:${CITY}:${PERIOD}`
const FIXTURE = join(REPO, 'fixtures/synthetic/mappings.json')
const ID = 'pushed_delivery_orders'

describe('mapping editor', { concurrency: 1, timeout: 180_000 }, () => {
  let dir, ds, host, file, wh, doc, entry, original, fixtureBefore

  const read = () => JSON.parse(readFileSync(file, 'utf8')).mappings
  const draftOf = row => ({ table: row.table, value: row.value, keyColumn: row.keyColumn, ...(row.dateColumn ? { dateColumn: row.dateColumn } : { monthColumn: row.monthColumn }), ...(row.filter ? { filter: row.filter } : {}) })
  const values = async (mappings, id) => {
    const built = await buildCityInput({ ds, mappings, lib: doc, city: CITY, period: PERIOD, versionId: GZ, synthetic: true })
    return Object.fromEntries(built.input.stations.map(s => [s.id, s.measures[id] ?? null]))
  }

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-map-edit-'))
    const dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { city: CITY, period: PERIOD, stations: 20, seed: 20261018 })
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    file = join(dir, 'mappings.json')
    copyFileSync(FIXTURE, file)
    fixtureBefore = readFileSync(FIXTURE, 'utf8')
    wh = { id: 'ds-synthetic', label: '合成数仓', synthetic: true, dialect: 'sqlite', ds, mappings: read(), mappingsPath: file, buildCityInput, measureSql, inputs: new Map() }
    host = tempHost()
    host.svc.warehouse = wh
    entry = host.svc.store.resolveVersion(GZ)
    doc = host.svc.store.doc(GZ)
    original = read().find(r => r.kind === 'measure' && r.target === ID)
  })

  after(async () => {
    if (ds) await ds.close()
    if (host) host.cleanup()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  test('a draft copied from the verified mapping passes and reads the same values compute reads', async () => {
    const trial = await trialMapping(wh, doc, entry, '推配送订单', draftOf(original))
    assert.equal(trial.ok, true, trial.problems.join('；'))
    assert.equal(trial.target.id, ID)
    assert.equal(trial.stations, 20)
    assert.equal(trial.withValue, 20)
    assert.equal(trial.missingCount, 0)
    assert.equal(trial.sample.length, 20)
    assert.match(trial.sql, /sum\("推配单量"\) as value/)
    assert.ok(trial.warnings.some(w => /合成数据/.test(w)))
    const expected = await values(wh.mappings, ID)
    for (const row of trial.sample) assert.equal(row.value, expected[row.station], row.station)
  })

  test('a whole query (key and value) passes like a table draft and reads the same values; it needs dailySql for a daily measure', async () => {
    const sql = `select "${original.keyColumn}" as key, ${original.value} as value from "${original.table}" where "${original.dateColumn}" >= {from} and "${original.dateColumn}" <= {to}${original.filter ? ` and (${original.filter})` : ''} group by "${original.keyColumn}"`
    const dailySql = `select "${original.keyColumn}" as key, "${original.dateColumn}" as date, ${original.value} as value from "${original.table}" where "${original.dateColumn}" >= {from} and "${original.dateColumn}" <= {to}${original.filter ? ` and (${original.filter})` : ''} group by "${original.keyColumn}", "${original.dateColumn}"`
    const noDaily = await trialMapping(wh, doc, entry, ID, { sql })
    assert.equal(noDaily.ok, false)
    assert.match(noDaily.problems[0], /没有 dailySql/)
    const trial = await trialMapping(wh, doc, entry, ID, { sql, dailySql })
    assert.equal(trial.ok, true, trial.problems.join('；'))
    assert.equal(trial.sql, sql)
    const expected = await values(wh.mappings, ID)
    for (const row of trial.sample) assert.equal(row.value, expected[row.station], row.station)
    await assert.rejects(checkDraft(wh, { sql: 'select 1 as x' }), /key（站点ID）和 value/)
    await assert.rejects(checkDraft(wh, { sql, dailySql: 'select 1 as key, 2 as value' }), /key、date、value/)
  })

  test('malformed drafts are refused with what is missing', async () => {
    await assert.rejects(checkDraft(wh, { value: 'sum(1)', keyColumn: 'x', dateColumn: 'd' }), /要选一张表/)
    await assert.rejects(checkDraft(wh, { table: '没有这张表', value: 'sum(1)', keyColumn: '站点ID', dateColumn: '日期' }), /没有表 没有这张表/)
    await assert.rejects(checkDraft(wh, { ...draftOf(original), keyColumn: '不存在的列' }), /没有站点键列 不存在的列/)
    await assert.rejects(checkDraft(wh, { ...draftOf(original), monthColumn: '月份' }), /只选一个/)
    await assert.rejects(checkDraft(wh, { ...draftOf(original), value: 'sum(1); drop table x' }), /分号/)
    await assert.rejects(trialMapping(wh, doc, entry, '没有这个度量', draftOf(original)), /没有度量“没有这个度量”/)
  })

  test('a draft that reads nothing, or a broken expression, does not pass and cannot be saved', async () => {
    const empty = await trialMapping(wh, doc, entry, ID, { ...draftOf(original), filter: '1 = 0' })
    assert.equal(empty.ok, false)
    assert.match(empty.problems[0], /都没有取到值/)
    const broken = await trialMapping(wh, doc, entry, ID, { ...draftOf(original), value: 'sum("没有这列")' })
    assert.equal(broken.ok, false)
    assert.match(broken.problems[0], /查询报错/)
    await assert.rejects(saveMapping(wh, doc, entry, ID, { ...draftOf(original), filter: '1 = 0' }, 'user'), /试算没有通过，没有保存/)
    assert.deepEqual(read().find(r => r.target === ID), original, 'the file is unchanged')
  })

  test('remove, then save again from the page: the file row is verified by trial and compute reads it at once', async () => {
    const before = await values(wh.mappings, ID)
    const removed = removeMapping(wh, 'measure', ID)
    assert.equal(removed.removed, 1)
    assert.equal(read().some(r => r.kind === 'measure' && r.target === ID), false)
    assert.equal(wh.mappings.some(r => r.kind === 'measure' && r.target === ID), false)
    assert.equal(Object.values(await values(wh.mappings, ID)).every(v => v === null), true, 'unmapped after removal')
    assert.throws(() => removeMapping(wh, 'measure', ID), /没有 pushed_delivery_orders 的映射/)

    const saved = await saveMapping(wh, doc, entry, '推配送订单', { ...draftOf(original), note: '页面重建' }, 'user', { now: new Date('2026-10-26T08:00:00Z') })
    assert.equal(saved.replaced, false)
    const row = read().find(r => r.kind === 'measure' && r.target === ID)
    assert.equal(row.origin, 'user')
    assert.equal(row.state, 'confirmed')
    assert.equal(row.verification.state, 'verified')
    assert.equal(row.verification.by, 'trial')
    assert.equal(row.verification.rows, 20)
    assert.equal(row.verification.dataset, 'synthetic')
    assert.equal(row.note, '页面重建')
    assert.deepEqual(await values(wh.mappings, ID), before, 'same values as the original mapping, station by station')
    assert.equal(wh.inputs.size, 0)

    // saving again replaces the row instead of adding one
    const again = await saveMapping(wh, doc, entry, ID, draftOf(original), 'model', { sessionId: 'session-x' })
    assert.equal(again.replaced, true)
    const rows = read().filter(r => r.kind === 'measure' && r.target === ID)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].origin, 'model')
    assert.equal(rows[0].session, 'session-x')
  })

  test('the station list: a measure needs it, and it can be tried and saved like a measure', async () => {
    const entity = read().find(r => r.kind === 'entity' && r.target === 'station')
    const noEntity = { ...wh, mappings: wh.mappings.filter(r => r.kind !== 'entity'), inputs: new Map() }
    const blocked = await trialMapping(noEntity, doc, entry, ID, draftOf(original))
    assert.equal(blocked.ok, false)
    assert.match(blocked.problems[0], /还没有站点映射/)
    const trial = await trialMapping(wh, doc, entry, '', { kind: 'entity', sql: entity.sql })
    assert.equal(trial.ok, true, trial.problems.join('；'))
    assert.equal(trial.target.id, 'station')
    assert.equal(trial.stations, 20)
    const none = await trialMapping(wh, doc, entry, '', { kind: 'entity', sql: `${entity.sql} and 1 = 0` })
    assert.equal(none.ok, false)
    assert.match(none.problems[0], /没有返回 广州 2026-10 的站点/)
  })

  test('the data service editor resolves the version and reports the file relative to the repository', async () => {
    const editor = mappingEditorFor({ ...host.svc, warehouse: wh, proposalService: { repoRoot: dir } })
    const trial = await editor.trial(GZ, ID, draftOf(original))
    assert.equal(trial.ok, true)
    const saved = await editor.save(GZ, ID, draftOf(original), 'user')
    assert.equal(saved.file, 'mappings.json')
    await assert.rejects(editor.trial('没有这个版本', ID, draftOf(original)), /没有指标库版本/)
    const none = mappingEditorFor({ ...host.svc, warehouse: null })
    await assert.rejects(none.trial(GZ, ID, draftOf(original)), /还没有主数据库/)
  })

  test('mapping_save: dryRun only tries; a save writes as model; a failing draft writes nothing; every card column has lineage', async () => {
    const svc = { ...host.svc, warehouse: wh, proposalService: { repoRoot: dir } }
    const before = readFileSync(file, 'utf8')
    const dry = await mappingSave(svc, { measure: '推配送订单', city: CITY, ...draftOf(original), dryRun: true })
    assert.equal(dry.value.ok, true)
    assert.equal(dry.value.saved, false)
    assert.equal(readFileSync(file, 'utf8'), before, 'a dry run writes nothing')
    assert.equal(dry.meta.kind, 'dsa/step')
    assert.equal(dry.meta.status, 'assumption', 'synthetic data stays an assumption')
    assert.ok(dry.meta.facts.some(f => f.label === '试算' && f.value === '20 / 20 个站点有值'))
    for (const column of dry.meta.preview.columns) assert.ok(column.lineage, column.key)
    assert.equal(dry.meta.preview.rows.length, 20)

    const failed = await mappingSave(svc, { measure: ID, city: CITY, ...draftOf(original), filter: '1 = 0' }, 'session-y')
    assert.equal(failed.value.ok, false)
    assert.match(failed.value.error, /试算没有通过/)
    assert.equal(failed.meta.status, 'warning')
    assert.equal(readFileSync(file, 'utf8'), before)

    const saved = await mappingSave(svc, { measure: ID, city: CITY, ...draftOf(original), note: '助手重建' }, 'session-y')
    assert.equal(saved.value.saved, true)
    assert.equal(saved.value.file, 'mappings.json')
    const row = read().find(r => r.kind === 'measure' && r.target === ID)
    assert.deepEqual([row.origin, row.session, row.note, row.verification.by], ['model', 'session-y', '助手重建', 'trial'])
    assert.ok(saved.meta.facts.some(f => f.label === '映射文件' && /替换原映射/.test(f.value)))

    const missing = await mappingSave(svc, { city: CITY, ...draftOf(original) })
    assert.match(missing.value.error, /缺少 measure/)
  })

  test('the fixture mapping file is never written', () => {
    assert.equal(readFileSync(FIXTURE, 'utf8'), fixtureBefore)
  })
})
