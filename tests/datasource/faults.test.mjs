// Fault injection on the synthetic warehouse: the loader reports what is wrong, the engine never invents a number.
// 合成数据，不是真实经营数据。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { runCity } from '../../engine/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { batchHealth } from '../../tools/src/data-tools.ts'
import { hasBadNumber } from '../synthetic/helpers.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const lib = JSON.parse(readFileSync(join(ROOT, 'data/library/2026-10/广州/library.json'), 'utf8'))
const mappings = JSON.parse(readFileSync(join(ROOT, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings

async function withFault(fault) {
  const dir = mkdtempSync(join(tmpdir(), 'dsa-fault-'))
  const path = join(dir, 'warehouse.db')
  const { truth } = generateWarehouse(path, { city: '广州', period: '2026-10', stations: 20, seed: 5 })
  const db = new DatabaseSync(path)
  try { db.exec(fault) } finally { db.close() }
  const ds = openDataSource({ id: 'ds-fault', driver: 'sqlite', path, label: '合成数仓' })
  try {
    const built = await buildCityInput({ ds, mappings, lib, city: '广州', period: '2026-10', versionId: truth.versionId, synthetic: true })
    const result = runCity(lib, built.input)
    for (const trace of Object.values(result.traces)) assert.equal(hasBadNumber(trace), false, trace.id)
    for (const score of result.scores) if (score.total.value == null) assert.ok(score.total.missing?.detail, `${score.station} 总分为空却没有原因`)
    const wh = { id: 'ds-fault', label: '合成数仓', synthetic: true, ds, mappings, mappingsPath: '', buildCityInput, inputs: new Map() }
    const health = (await batchHealth(wh, { period: '2026-10', city: '广州' })).meta
    return { truth, report: built.report, result, health }
  } finally {
    await ds.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

const totalOf = (result, id) => result.scores.find(score => score.station === id).total

describe('数仓数据故障', { timeout: 120_000 }, () => {
  test('站点在订单表里整站缺失：记缺值，该站总分为空', async () => {
    const { report, result } = await withFault(`delete from "report_灯塔_订单_站点" where "站点ID" = 'G003'`)
    assert.ok(report.missing.some(m => m.station === 'G003'))
    assert.ok(report.missing.every(m => m.station === 'G003'))
    assert.equal(totalOf(result, 'G003').value, null)
  })

  test('整列为空：每个站点都记缺值，没有站点被评级', async () => {
    const { report, result } = await withFault(`update "report_配送时长考核" set "二点一公里以内单均配送时长_分子" = NULL`)
    assert.equal(new Set(report.missing.map(m => m.station)).size, 20)
    assert.equal(result.grades.filter(g => g.grade != null).length, 0)
  })

  test('上月安全数据缺失：报告列出非新站的上月缺值', async () => {
    const { truth, report, result } = await withFault(`delete from "report_安全驾驶" where "日期" < '2026-10-01'`)
    assert.equal(report.missing.length, 0, '本月数据完整')
    const old = truth.stations.filter(station => station.facts?.newStationDays == null).map(station => station.id)
    const flagged = new Set(report.previousMissing.map(m => m.station))
    assert.deepEqual([...flagged].sort(), old.sort())
    assert.ok(report.previousMissing.every(m => !truth.stations.find(s => s.id === m.station).facts?.newStationDays))
    assert.ok(result.scores.some(score => score.total.value == null))
  })

  test('月合计为负的单量：丢弃并记为无效值和缺值，不参与计分', async () => {
    const { report, result, health } = await withFault(`update "report_灯塔_订单_站点" set "超时单量" = -5 where "站点ID" = 'G007'`)
    const negative = health.checks.find(check => check.name === '负值')
    assert.equal(negative.state, 'fail')
    assert.match(negative.detail, /report_灯塔_订单_站点 31 个/)
    const bad = report.invalid.find(item => item.station === 'G007')
    assert.ok(bad, JSON.stringify(report.invalid))
    assert.ok(bad.value < 0)
    assert.ok(report.missing.some(m => m.station === 'G007' && m.measure === bad.measure))
    assert.equal(totalOf(result, 'G007').value, null)
  })

  test('只有一天为负：取数看不出（月合计仍为正），数据体检报出', async () => {
    const { report, health } = await withFault(`update "report_灯塔_订单_站点" set "超时单量" = -1 where "站点ID" = 'G007' and "日期" = '2026-10-03'`)
    assert.deepEqual(report.invalid, [])
    const negative = health.checks.find(check => check.name === '负值')
    assert.equal(negative.state, 'fail')
    assert.match(negative.detail, /report_灯塔_订单_站点 1 个/)
  })

  test('数据完整时两个新列表都是空的，体检没有负值', async () => {
    const { report, health } = await withFault('select 1')
    assert.equal(health.checks.find(check => check.name === '负值').state, 'pass')
    assert.deepEqual(report.previousMissing, [])
    assert.deepEqual(report.invalid, [])
    // the generator writes a stopped station (Z001) and one of another city (Z002) into the daily tables
    const strays = health.checks.find(check => check.name === '名单外站点')
    assert.equal(strays.state, 'warning')
    assert.match(strays.detail, /2 个站点不在本期站点名单/)
    assert.match(strays.detail, /已停用站（Z001，\d{4}-\d{2}-\d{2} 停用）、外城站（Z002，别的城市：深圳）/, strays.detail)
  })

  test('月表里一个站的度量为空：体检点名站点和列，写明整月缺值，排在其余空值前面', async () => {
    const { truth, result, health } = await withFault(`update "report_骑手月度" set "有排班且考勤正常骑手数" = NULL where "站点ID" = 'G004'`)
    const name = truth.stations.find(station => station.id === 'G004').name
    const nulls = health.checks.find(check => check.name === '空值')
    assert.equal(nulls.state, 'warning')
    assert.match(nulls.detail, new RegExp(`^\\d+ 处空值，其中整月为空 1 处：report_骑手月度：${name}·有排班且考勤正常骑手数 本月为空：该度量缺值`), nulls.detail)
    assert.equal(totalOf(result, 'G004').value, null, 'the engine has no total for it either')
  })

  test('按日表里一个站整月为空：写“整月 N 天为空”，不说按其余天合计', async () => {
    const { truth, health } = await withFault(`update "report_配送时长考核" set "二点一公里以内单均配送时长_分子" = NULL where "站点ID" = 'G005'`)
    const name = truth.stations.find(station => station.id === 'G005').name
    const detail = health.checks.find(check => check.name === '空值').detail
    assert.match(detail, new RegExp(`report_配送时长考核：${name}·二点一公里以内单均配送时长_分子(?:（[^）]+）)? 整月 \\d+ 天为空：该度量缺值`), detail)
    assert.match(detail, /其中整月为空 1 处/)
  })

  test('名单外站点的行删掉后，体检这一项通过', async () => {
    const { health } = await withFault(`delete from "report_灯塔_订单_站点" where "站点ID" in ('Z001','Z002'); delete from "report_安全驾驶" where "站点ID" in ('Z001','Z002'); delete from "report_客诉工单" where "站点ID" in ('Z001','Z002'); delete from "report_护航头盔" where "站点ID" in ('Z001','Z002'); delete from "report_骑手出勤" where "站点ID" in ('Z001','Z002'); delete from "report_配送时长考核" where "站点ID" in ('Z001','Z002'); delete from "report_蓄客" where "站点ID" in ('Z001','Z002')`)
    assert.equal(health.checks.find(check => check.name === '名单外站点').state, 'pass')
  })
})
