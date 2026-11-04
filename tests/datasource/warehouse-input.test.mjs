// Synthetic warehouse -> mapping -> engine input. Fixed seed so the run is repeatable.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test, before, after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildCityInput, measureSql, openDataSource, windowFor } from '../../datasource/src/index.ts'
import { runCity } from '../../engine/src/run.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'

const SEED = 20261018
const PERIOD = '2026-10'
const CITY = '广州'
const STATIONS = 60
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const TOL = 1e-9
const SUMMARY_TOL = 1e-4

function assertClose(actual, expected, label) {
  if (typeof expected === 'number') {
    assert.equal(typeof actual, 'number', label)
    if (Number.isInteger(expected)) assert.equal(actual, expected, label)
    else assert.ok(Math.abs(actual - expected) <= TOL, `${label}: ${actual} vs ${expected}`)
    return
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), label)
    assert.equal(actual.length, expected.length, label)
    expected.forEach((item, index) => assertClose(actual[index], item, `${label}[${index}]`))
    return
  }
  if (expected && typeof expected === 'object') {
    assert.equal(typeof actual, 'object', label)
    assert.ok(actual, label)
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), `${label} keys`)
    for (const key of Object.keys(expected)) assertClose(actual[key], expected[key], `${label}.${key}`)
    return
  }
  assert.equal(actual, expected, label)
}

function daysEqual(actual, expected) {
  if (actual.length !== expected.length) return false
  for (let i = 0; i < actual.length; i++) {
    if (actual[i].date !== expected[i].date) return false
    const got = actual[i].measures
    const want = expected[i].measures
    if (Object.keys(got).length !== Object.keys(want).length) return false
    for (const key of Object.keys(want)) if (got[key] !== want[key]) return false
  }
  return true
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pickIds(ids, seed, n) {
  const rng = mulberry32(seed)
  const copy = ids.slice()
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = copy[i]
    copy[i] = copy[j]
    copy[j] = tmp
  }
  return copy.slice(0, n)
}

describe('合成数仓映射取数', { timeout: 120_000 }, () => {
  let dir
  let ds
  let truth
  let input
  let report
  let lib
  let doc

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-wh-input-'))
    const dbPath = join(dir, 'warehouse.db')
    truth = generateWarehouse(dbPath, { city: CITY, period: PERIOD, stations: STATIONS, seed: SEED }).truth
    lib = JSON.parse(readFileSync(join(ROOT, 'data/library/2026-10/广州/library.json'), 'utf8'))
    doc = JSON.parse(readFileSync(join(ROOT, 'fixtures/synthetic/mappings.json'), 'utf8'))
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    const built = await buildCityInput({
      ds,
      mappings: doc.mappings,
      lib,
      city: CITY,
      period: PERIOD,
      versionId: truth.versionId,
      synthetic: true,
    })
    input = built.input
    report = built.report
  })

  after(async () => {
    if (ds) await ds.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  test('measureSql 生成按日和按月的聚合', () => {
    const daily = doc.mappings.find(row => row.target === 'pushed_delivery_orders')
    const sql = measureSql(daily, { daily: true })
    assert.match(sql, /as key/)
    assert.match(sql, /as date/)
    assert.match(sql, /as value/)
    assert.match(sql, /\{from\}/)
    assert.match(sql, /\{to\}/)
    assert.match(sql, /group by/)
    assert.equal(sql.includes("'2026"), false)
    const monthly = measureSql(doc.mappings.find(row => row.target === 'effective_scheduled_riders'))
    assert.match(monthly, /\{period\}/)
    assert.equal(monthly.includes('as date'), false)
    const filtered = measureSql({ ...daily, filter: '"推配单量" > 0' }, { daily: false })
    assert.match(filtered, /and \("推配单量" > 0\)/)
  })

  test('统计窗口：首月 1–28 日，次月起上月 29 日至本月 28 日，跨年也对', () => {
    const row = { kind: 'measure', target: 'x', table: 't', value: 'sum(v)', keyColumn: 'k', dateColumn: 'd', window: { cutoffDay: 28, firstPeriod: '2026-10' } }
    const at = period => windowFor(row, { from: `${period}-01`, to: `${period}-31`, period })
    assert.deepEqual(at('2026-10'), { from: '2026-10-01', to: '2026-10-28' })
    assert.deepEqual(at('2026-11'), { from: '2026-10-29', to: '2026-11-28' })
    assert.deepEqual(at('2027-01'), { from: '2026-12-29', to: '2027-01-28' })
    assert.deepEqual(at('2027-03'), { from: '2027-03-01', to: '2027-03-28' }, '2 月只有 28 天，窗口从 3 月 1 日开始')
    assert.deepEqual(windowFor({ ...row, window: undefined }, { from: 'a', to: 'b', period: '2026-10' }), { from: 'a', to: 'b' })
    assert.throws(() => windowFor({ ...row, dateColumn: undefined, monthColumn: 'm' }, { from: 'a', to: 'b', period: '2026-10' }), /dateColumn/)
    assert.throws(() => windowFor({ ...row, window: { cutoffDay: 31 } }, { from: 'a', to: 'b', period: '2026-10' }), /1–28/)
  })

  test('4.17 薪资工单只取 1–28 日：29 日以后的工单不计入', async () => {
    const sql = 'select "站点ID" as key, sum("薪资工单无效关单次数") as value from "report_客诉工单" where "日期" >= {from} and "日期" <= {to} group by "站点ID"'
    const whole = new Map((await ds.query(sql, { from: `${PERIOD}-01`, to: `${PERIOD}-31` })).rows.map(r => [r.key, r.value]))
    const real = truth.stations.filter(station => !station.id.startsWith('Z'))
    const after = real.filter(station => whole.get(station.id) > station.measures.invalid_salary_closes)
    assert.ok(after.length >= real.length / 2, `只有 ${after.length} 个站点在 28 日后有工单，不足以检验窗口`)
    for (const station of real) {
      assert.equal(input.stations.find(item => item.id === station.id).measures.invalid_salary_closes, station.measures.invalid_salary_closes, station.id)
    }
  })

  test('站点集合、分组和名称与真值一致，干扰站不在内', () => {
    assert.equal(input.versionId, truth.versionId)
    assert.equal(input.facts.note, '合成数仓取数（不是真实经营数据）')
    assert.equal(input.facts.source, '合成数仓')
    assert.equal(input.facts.period, PERIOD)
    assert.deepEqual(input.stations.map(station => station.id), truth.stations.map(station => station.id))
    assert.equal(input.stations.some(station => station.id === 'Z001' || station.id === 'Z002'), false)
    for (const station of truth.stations) {
      const got = input.stations.find(item => item.id === station.id)
      assert.equal(got.name, station.name, station.id)
      assert.deepEqual(got.group, station.group, station.id)
    }
    const ids = input.stations.map(station => station.id)
    assert.deepEqual(ids, [...ids].sort())
  })

  test('37 个度量、参数、日明细、事实和上月与真值一致', () => {
    assert.equal(lib.measures.length, 37)
    const byId = new Map(input.stations.map(station => [station.id, station]))
    for (const station of truth.stations) {
      const got = byId.get(station.id)
      assert.equal(Object.keys(got.measures).length, 37, station.id)
      for (const measure of lib.measures) assertClose(got.measures[measure.id], station.measures[measure.id], `${station.id} ${measure.id}`)
      assertClose(got.params, station.params, `${station.id} params`)
      assertClose(got.facts, station.facts, `${station.id} facts`)
      if (station.previous == null) assert.equal(got.previous, undefined, station.id)
      else assertClose(got.previous, station.previous, `${station.id} previous`)
      // 26.4: the low-achievement override reads 预估单量 per day too; the truth's days hold only the default set, so
      // the extra measure is checked against the month (sum of days = monthly value) and left out of the comparison
      const extra = got.days.filter(day => day.measures.estimated_orders !== undefined)
      if (extra.length) assertClose(extra.reduce((n, day) => n + day.measures.estimated_orders, 0), got.measures.estimated_orders, `${station.id} 逐日预估单量之和`)
      const plain = got.days.map(day => { const { estimated_orders: _e, ...measures } = day.measures; return { ...day, measures } })
        .filter(day => Object.keys(day.measures).length > 0 || day.flags || day.peakBadOrderShare != null)
      assert.ok(daysEqual(plain, station.days), `${station.id} days`)
      for (let i = 1; i < got.days.length; i++) assert.ok(got.days[i].date > got.days[i - 1].date, station.id)
    }
  })

  test('报告：无缺映射、37 个度量都已映射', () => {
    assert.equal(report.stations, STATIONS)
    assert.equal(report.missing.length, 0)
    assert.equal(report.measures.length, 37)
    assert.equal(report.measures.every(item => item.mapped && item.nulls === 0), true)
    assert.equal(report.params, STATIONS * 7)
    assert.equal(report.queries, 70, '61 + 8 previous measures for the month before last + 预估单量 per day (26.4)')
    assert.deepEqual(report.notDaily, ['effective_scheduled_riders', 'station_safety_efficiency'], '只有月列的按日需求记进 notDaily，不报错')
    assert.equal(typeof report.elapsedMs, 'number')
    assert.ok(report.elapsedMs >= 0)
  })

  test('权重项有数值得分，且与真值跑分的总分、评级、奖金、扣罚一致', () => {
    const weighted = lib.scoringRules.filter(rule => rule.weight != null)
    assert.equal(weighted.length, 9)
    const fromInput = runCity(lib, input)
    const fromTruth = runCity(lib, truth)
    const aRider = new Set(['score_a_rider_order_share', 'score_a_rider_efficiency'])
    for (const score of fromInput.scores) {
      const station = truth.stations.find(item => item.id === score.station)
      const fresh = station.facts?.newStationDays != null
      const nonA = station.group['站点类型'] !== 'A类站点'
      for (const rule of weighted) {
        const item = score.items.find(entry => entry.rule === rule.id)
        assert.ok(item, `${score.station} ${rule.id}`)
        if (item.assessed) {
          assert.equal(typeof item.score.value, 'number', `${score.station} ${rule.id}`)
          assert.equal(item.score.value == null, false)
          continue
        }
        assert.equal(item.score.missing?.kind, 'not-assessed', `${score.station} ${rule.id} ${item.score.missing?.detail}`)
        const allowed = fresh || (nonA && aRider.has(rule.id))
        assert.equal(allowed, true, `${score.station} ${rule.id} 不应免考`)
      }
    }
    for (const station of truth.stations) {
      const got = fromInput.scores.find(score => score.station === station.id)
      const want = fromTruth.scores.find(score => score.station === station.id)
      assert.equal(got.total.value, want.total.value, `${station.id} total`)
      assert.equal(
        fromInput.grades.find(grade => grade.station === station.id).grade,
        fromTruth.grades.find(grade => grade.station === station.id).grade,
        `${station.id} grade`,
      )
      const payGot = fromInput.payout.stations.find(pay => pay.station === station.id)
      const payWant = fromTruth.payout.stations.find(pay => pay.station === station.id)
      assert.equal(payGot.bonus, payWant.bonus, `${station.id} bonus`)
      assert.equal(payGot.penalty, payWant.penalty, `${station.id} penalty`)
    }
  })

  test('抽 10 站，把 trace 指标和站点月度汇总核对', async () => {
    const metricIds = new Set(lib.metrics.map(metric => metric.id))
    for (const id of ['delivery_duration_2_1km', 'delivery_duration_all', 'helmet_rate', 'delivery_on_time_rate', 'main_effort_complaint_rate']) {
      assert.equal(metricIds.has(id), true, id)
    }
    const picked = pickIds(truth.stations.map(station => station.id), SEED, 10)
    assert.equal(new Set(picked).size, 10)
    const result = runCity(lib, input)
    const summary = await ds.query(
      'select "站点ID" as key, "配送准时率" as on_time, "配送超时率" as late_rate, "二点一公里单均配送时长" as d21, "全距离单均配送时长" as dall, "头盔合格率" as helmet, "主做功客诉率" as complaint from "report_站点月度汇总" where "月份" = {period}',
      { period: PERIOD },
    )
    const byKey = new Map(summary.rows.map(row => [row.key, row]))
    // 汇总表保留 4 位。配送准时率对汇总表（独立于 report_核心数据 的日均口径）。
    // 主做功客诉率汇总分母是配送完成单量，引擎指标分母是推配送订单，不在这里当通过条件。
    const compared = ['delivery_duration_2_1km', 'delivery_duration_all', 'helmet_rate', 'delivery_on_time_rate', '配送超时率']
    assert.ok(compared.length >= 3)
    for (const id of picked) {
      const row = byKey.get(id)
      assert.ok(row, id)
      const trace = metric => result.traces[`${id}/metric/${metric}`]
      const check = (actual, expected, label) => {
        assert.equal(typeof actual, 'number', `${id} ${label}`)
        assert.ok(Math.abs(actual - expected) <= SUMMARY_TOL, `${id} ${label}: ${actual} vs ${expected}`)
      }
      check(trace('delivery_duration_2_1km').value, row.d21, '2.1km时长')
      check(trace('delivery_duration_all').value, row.dall, '全距离时长')
      check(trace('helmet_rate').value, row.helmet, '头盔合格率')
      check(trace('delivery_on_time_rate').value, row.on_time, '配送准时率')
      const late = result.traces[`${id}/measure/late_delivery_orders`].value
      const pushed = result.traces[`${id}/measure/pushed_delivery_orders`].value
      check(late / pushed, row.late_rate, '配送超时率')
    }
  })

  test('映射文件每行都已验证', () => {
    assert.equal(doc.connection, 'ds-synthetic')
    assert.equal(doc.mappings.length, 46)
    assert.equal(doc.mappings.filter(row => row.kind === 'measure').length, 37)
    assert.equal(doc.mappings.filter(row => row.kind === 'param').length, 7)
    for (const row of doc.mappings) {
      assert.equal(row.state, 'confirmed', row.target)
      assert.equal(row.verification?.state, 'verified', row.target)
      assert.equal(row.verification.matchesTruth, true, row.target)
      assert.equal(row.verification.dataset, 'synthetic-warehouse')
      assert.equal(row.verification.at, '2026-10')
      assert.equal(row.verification.seed, SEED)
    }
  })
})
