import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runCity } from '../../engine/src/index.ts'
import { MEASURE_IDS, SALARY_CUTOFF_DAY, generateTruth, generateWarehouse, writeWarehouse } from './warehouse.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'warehouse.mjs')
const sample = JSON.parse(readFileSync(join(ROOT, 'engine/fixtures/sample-city.json'), 'utf8'))
const library = JSON.parse(readFileSync(join(ROOT, 'data/library/2026-10/广州/library.json'), 'utf8'))

const ADDITIVE = {
  report_灯塔_订单_站点: {
    推配单量: 'pushed_delivery_orders',
    超时单量: 'late_delivery_orders',
    未计入超时虚假单量: 'fake_orders_not_late',
    超时8至30分钟单量: 'severe_late_8_30_orders',
    超时30至60分钟单量: 'severe_late_30_60_orders',
    超时60分钟以上单量: 'severe_late_60_orders',
    虚假补时单量: 'fake_supplement_orders',
    虚假点送达单量: 'fake_click_delivered_orders',
    刷单量: 'brush_orders',
    配送完成单量: 'completed_delivery_orders',
    配送原因取消单量: 'delivery_reason_cancel_orders',
    预估单量: 'estimated_orders',
  },
  report_骑手出勤: {
    A类骑手完成单量: 'a_rider_completed_orders',
    A类骑手出勤人天: 'a_rider_attendance_person_days',
    站点总完单: 'station_completed_orders',
  },
  report_安全驾驶: {
    闯红灯通过路口次数: 'red_light_passes',
    通过有灯路口次数: 'signalized_intersection_passes',
    逆行距离米: 'wrong_way_distance',
    行驶距离米: 'travel_distance',
    路口超速次数: 'speeding_intersection_passes',
    通过路口次数: 'intersection_passes',
  },
  report_护航头盔: {
    合格骑手数: 'helmet_qualified_riders',
    采集骑手数: 'helmet_sampled_riders',
  },
  report_客诉工单: {
    主做功工单量: 'main_effort_complaint_tickets',
    行为类客诉单量: 'behavior_complaint_orders',
    客诉单量: 'complaint_orders',
    薪资工单无效关单次数: 'invalid_salary_closes',
  },
  report_蓄客: {
    蓄客新客下单量: 'new_customer_orders',
  },
}

const DAILY_TABLES = [
  'report_灯塔_订单_站点',
  'report_配送时长考核',
  'report_核心数据',
  'report_骑手出勤',
  'report_安全驾驶',
  'report_护航头盔',
  'report_客诉工单',
  'report_蓄客',
]

const PREVIOUS_IDS = [
  'red_light_passes',
  'signalized_intersection_passes',
  'wrong_way_distance',
  'travel_distance',
  'speeding_intersection_passes',
  'intersection_passes',
  'helmet_qualified_riders',
  'helmet_sampled_riders',
]
const SAFETY_PAIRS = [
  ['red_light_passes', 'signalized_intersection_passes', true],
  ['wrong_way_distance', 'travel_distance', true],
  ['speeding_intersection_passes', 'intersection_passes', true],
  ['helmet_qualified_riders', 'helmet_sampled_riders', false],
]
const GRADE_NAMES = ['优秀', '良好', '合格', '极差']
const FULL_PREV_TABLES = new Set(['report_安全驾驶', 'report_护航头盔'])

function q(name) {
  return `"${name}"`
}

function nextMonth(period) {
  const [year, month] = period.split('-').map(Number)
  const date = new Date(Date.UTC(year, month, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-01`
}

function prevLast(period) {
  const [year, month] = period.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, 0))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

function shiftMonth(period, delta) {
  const [year, month] = period.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1 + delta, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

function daysIn(period) {
  const [year, month] = period.split('-').map(Number)
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function pairImp(station, numId, denId) {
  const prevRate = station.previous.measures[numId] / station.previous.measures[denId]
  return (station.measures[numId] / station.measures[denId] - prevRate) / prevRate
}

function bucketOf(imp, lower) {
  if (lower ? imp <= -0.1 : imp >= 0.1) return 'improve'
  if (lower ? imp >= 0.1 : imp <= -0.1) return 'worse'
  if (Math.abs(imp) < 0.05) return 'small'
  return 'other'
}

function withDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'synthetic-wh-'))
  const dbPath = join(dir, 'warehouse.db')
  let db
  try {
    return fn(dbPath, opened => {
      db = opened
      return opened
    })
  } finally {
    db?.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('generateTruth', () => {
  test('same seed is deep-equal and a different seed changes measures', () => {
    const a = generateTruth({ seed: 20261018, stations: 24 })
    const b = generateTruth({ seed: 20261018, stations: 24 })
    const c = generateTruth({ seed: 7, stations: 24 })
    assert.deepEqual(a, b)
    assert.notDeepEqual(a, c)
    const sig = truth => truth.stations.map(s => MEASURE_IDS.map(id => s.measures[id]).join(',')).join('|')
    assert.notEqual(sig(a), sig(c))
  })

  test('follows the sample template, constraints, and day totals', () => {
    const period = '2026-10'
    const truth = generateTruth({ city: '广州', period, stations: 60, seed: 20261018 })
    assert.equal(truth.stations.length, 60)
    assert.match(truth.facts.note, /合成数据/)
    assert.deepEqual(Object.keys(truth.stations[0].measures).sort(), [...library.measures.map(m => m.id)].sort())
    assert.equal(truth.stations[0].id, 'G001')
    assert.equal(truth.stations[0].name, '天河001站')
    assert.equal(truth.stations[11].name, '南沙012站')
    assert.equal(truth.stations[0].group['排名区域'], '广州-A')
    assert.equal(truth.stations[0].group['站点难度'], sample.stations[0].group['站点难度'])
    assert.deepEqual(truth.stations[0].params, sample.stations[0].params)
    assert.deepEqual(truth.stations[1].params, sample.stations[1].params)
    assert.ok(truth.stations.some(s => s.group['站点类型'] === '非A类项目覆盖站点'))
    assert.equal(truth.stations[13].group['站点类型'], '非A类项目覆盖站点')
    const tiny = generateTruth({ stations: 1, seed: 3 })
    assert.equal(tiny.stations[0].group['站点类型'], '非A类项目覆盖站点')
    const other = generateTruth({ city: '深圳', stations: 2, seed: 3 })
    assert.equal(other.stations[0].group['排名区域'], '深圳-A')

    for (const station of truth.stations) {
      const m = station.measures
      assert.equal(Object.keys(m).length, 37)
      for (const id of MEASURE_IDS) assert.equal(Number.isFinite(m[id]), true, id)
      assert.ok(m.late_delivery_orders <= m.pushed_delivery_orders, station.id)
      assert.ok(m.severe_late_8_30_orders + m.severe_late_30_60_orders + m.severe_late_60_orders <= m.late_delivery_orders, station.id)
      assert.ok(m.helmet_qualified_riders <= m.helmet_sampled_riders, station.id)
      assert.ok(m.normal_attendance_riders <= m.scheduled_riders, station.id)
      assert.ok(m.red_light_passes <= m.signalized_intersection_passes, station.id)
      assert.ok(m.speeding_intersection_passes <= m.intersection_passes, station.id)
      assert.ok(m.wrong_way_distance <= m.travel_distance, station.id)
      assert.ok(m.a_rider_completed_orders <= m.station_completed_orders, station.id)
      assert.ok(Number.isInteger(m.road_area_recruits) && m.road_area_recruits >= 10)
      assert.ok(Number.isInteger(m.new_customer_orders) && m.new_customer_orders % 30 === 0)
      assert.ok(m.riders_with_20_orders <= m.scheduled_riders)
      assert.ok(m.actual_demand_headcount >= 1)
      for (const id of ['duration_2_1km_minutes', 'duration_all_minutes', 'station_safety_efficiency']) {
        assert.ok(Math.abs(m[id] * 100 - Math.round(m[id] * 100)) < 1e-6, `${station.id} ${id}`)
      }

      const sums = {}
      for (const day of station.days) {
        assert.ok(day.date >= `${period}-01` && day.date <= `${period}-31`)
        for (const [key, value] of Object.entries(day.measures)) sums[key] = (sums[key] || 0) + value
      }
      for (const [key, value] of Object.entries(sums)) assert.equal(value, m[key], `${station.id} ${key}`)
      if (station.facts?.newStationDays) {
        assert.equal(station.days.length, station.facts.newStationDays)
        assert.equal(station.days[0].date, station.facts.newStationFirstDate)
        assert.equal(station.days.at(-1).date, `${period}-31`)
        assert.ok(station.days[0].date >= `${period}-01`)
        for (const key of ['late_delivery_orders', 'fake_orders_not_late', 'severe_late_8_30_orders', 'severe_late_30_60_orders', 'severe_late_60_orders']) {
          assert.equal(Object.hasOwn(station.days[0].measures, key), true)
        }
      } else {
        assert.equal(station.days.length, 31)
        assert.deepEqual(Object.keys(station.days[0].measures), ['pushed_delivery_orders', 'delivery_reason_cancel_orders'])
      }
    }
    assert.equal(truth.stations[11].facts.newStationDays, 10)
    assert.equal(truth.stations[11].days[0].date, '2026-10-22')
  })

  test('new-station days follow the month length', () => {
    const truth = generateTruth({ period: '2026-02', stations: 12, seed: 9 })
    const fresh = truth.stations[11]
    assert.equal(fresh.facts.newStationDays, 10)
    assert.equal(fresh.days.length, 10)
    assert.equal(fresh.days[0].date, '2026-02-19')
    assert.equal(fresh.days.at(-1).date, '2026-02-28')
    assert.equal(truth.stations[0].days.length, 28)
  })

  test('non-new stations carry previous safety measures and a quarter of last grades', () => {
    const truth = generateTruth()
    const nonNew = truth.stations.filter(s => s.facts?.newStationDays == null)
    const fresh = truth.stations.filter(s => s.facts?.newStationDays != null)
    assert.equal(nonNew.length, 57)
    assert.equal(fresh.length, 3)
    const counts = { improve: 0, small: 0, worse: 0, mixed: 0 }
    const imps = []
    for (const station of nonNew) {
      assert.deepEqual(Object.keys(station.previous.measures), PREVIOUS_IDS)
      assert.equal(station.previous.improvement, undefined)
      for (const [numId, denId] of SAFETY_PAIRS) {
        const num = station.previous.measures[numId]
        const den = station.previous.measures[denId]
        assert.equal(Number.isInteger(num), true)
        assert.equal(Number.isInteger(den), true)
        assert.ok(num >= 1 && num <= den, `${station.id} ${numId}`)
        imps.push(pairImp(station, numId, denId))
      }
      const labels = SAFETY_PAIRS.filter(pair => pair[2]).map(([numId, denId, lower]) => bucketOf(pairImp(station, numId, denId), lower))
      const label = new Set(labels).size === 1 ? labels[0] : 'mixed'
      counts[label] += 1
      const helmet = pairImp(station, 'helmet_qualified_riders', 'helmet_sampled_riders')
      if (label === 'improve') assert.equal(bucketOf(helmet, false), 'improve', station.id)
      if (label === 'small') assert.equal(bucketOf(helmet, false), 'small', station.id)
      if (label === 'worse') assert.ok(helmet <= 1e-9, station.id)
    }
    assert.equal(counts.mixed, 0)
    for (const name of ['improve', 'small', 'worse']) {
      assert.ok([Math.floor(nonNew.length / 3), Math.ceil(nonNew.length / 3)].includes(counts[name]), `${name} ${counts[name]}`)
    }
    assert.ok(imps.some(v => v > 0) && imps.some(v => v < 0))
    for (const station of fresh) {
      assert.equal(station.previous, undefined)
      assert.equal(Object.hasOwn(station.facts, 'previousGrade'), false)
    }
    const graded = nonNew.filter(s => Object.hasOwn(s.facts, 'previousGrade'))
    assert.equal(graded.length, Math.max(2, Math.round(nonNew.length / 4)))
    assert.ok(graded.filter(s => s.facts.previousGrade === '极差').length >= 2)
    for (const station of nonNew) {
      if (Object.hasOwn(station.facts, 'previousGrade')) assert.ok(GRADE_NAMES.includes(station.facts.previousGrade))
      else assert.deepEqual(station.facts, {})
    }
    const other = generateTruth({ seed: 7, stations: 24 })
    const otherNew = other.stations.filter(s => s.facts?.newStationDays == null)
    assert.equal(otherNew.filter(s => s.facts.previousGrade).length, Math.max(2, Math.round(otherNew.length / 4)))
  })

  test('default truth grades are never null', () => {
    const truth = generateTruth()
    const res = runCity(structuredClone(library), truth)
    assert.equal(res.grades.length, truth.stations.length)
    const missing = res.grades.filter(g => !GRADE_NAMES.includes(g.grade))
    const lines = missing.map(g => {
      const score = res.scores.find(s => s.station === g.station)
      const items = score.items.filter(i => i.assessed && i.score.value == null).map(i => `${i.item}:${i.score.missing?.detail}`)
      return `${g.station} grade=${g.grade} total=${score.total.missing?.detail ?? score.total.value} ${items.join(' | ')}`
    })
    assert.equal(missing.length, 0, lines.join('\n'))
  })
})

describe('writeWarehouse', () => {
  test('daily sums match truth and interference rows exist', () => {
    withDb(dbPath => {
      const period = '2026-10'
      const { truth, tables } = generateWarehouse(dbPath, { city: '广州', period, stations: 24, seed: 20261018 })
      const db = new DatabaseSync(dbPath, { readOnly: true })
      try {
        assert.equal(Object.keys(tables).length, 14)
        assert.ok(tables.report_站点月度评级 > 0)
        for (const count of Object.values(tables)) assert.ok(count > 0)
        const start = `${period}-01`
        const end = nextMonth(period)
        for (const [table, columns] of Object.entries(ADDITIVE)) {
          // 4.17 salary tickets are summed over days 1-28 (SALARY_CUTOFF_DAY); the rest over the whole month
          const select = Object.entries(columns).map(([col, id]) => id === 'invalid_salary_closes'
            ? `SUM(CASE WHEN ${q('日期')} <= '${period}-${SALARY_CUTOFF_DAY}' THEN ${q(col)} ELSE 0 END) AS ${q(id)}`
            : `SUM(${q(col)}) AS ${q(id)}`).join(', ')
          const grouped = db.prepare(`SELECT ${q('站点ID')} AS id, ${select} FROM ${q(table)} WHERE ${q('日期')} >= ? AND ${q('日期')} < ? GROUP BY ${q('站点ID')}`).all(start, end)
          const byId = new Map(grouped.map(row => [row.id, row]))
          for (const station of truth.stations) {
            const row = byId.get(station.id)
            assert.ok(row, `${table} missing ${station.id}`)
            for (const id of Object.values(columns)) {
              assert.equal(row[id] ?? 0, station.measures[id], `${station.id} ${table} ${id}`)
            }
          }
        }
        const duration = db.prepare(`
          SELECT ${q('站点ID')} AS id,
            SUM(${q('二点一公里以内单均配送时长_分子')}) AS n21,
            SUM(${q('二点一公里以内单均配送时长_分母')}) AS d21,
            SUM(${q('全距离段单均配送时长_分子')}) AS nall,
            SUM(${q('全距离段单均配送时长_分母')}) AS dall
          FROM ${q('report_配送时长考核')}
          WHERE ${q('日期')} >= ? AND ${q('日期')} < ?
          GROUP BY ${q('站点ID')}
        `).all(start, end)
        const durationById = new Map(duration.map(row => [row.id, row]))
        for (const station of truth.stations) {
          const row = durationById.get(station.id)
          assert.equal(row.d21, station.measures.pushed_delivery_orders)
          assert.equal(row.dall, station.measures.pushed_delivery_orders)
          assert.ok(Math.abs(row.n21 / row.d21 - station.measures.duration_2_1km_minutes) < 1e-9, station.id)
          assert.ok(Math.abs(row.nall / row.dall - station.measures.duration_all_minutes) < 1e-9, station.id)
        }

        const cities = db.prepare(`SELECT ${q('城市名称')} AS name FROM ${q('base_城市')}`).all().map(row => row.name)
        assert.ok(cities.includes('广州') && cities.length >= 2)
        const deactivated = db.prepare(`
          SELECT s.${q('站点ID')} AS id, s.${q('停用时间')} AS closed
          FROM ${q('base_站点')} s JOIN ${q('base_城市')} c USING (${q('城市ID')})
          WHERE c.${q('城市名称')} = '广州' AND s.${q('停用时间')} IS NOT NULL AND s.${q('停用时间')} < ?
        `).all(start)
        assert.equal(deactivated.length, 1)
        const foreign = db.prepare(`
          SELECT s.${q('站点ID')} AS id FROM ${q('base_站点')} s
          JOIN ${q('base_城市')} c USING (${q('城市ID')})
          WHERE c.${q('城市名称')} != '广州'
        `).all()
        assert.equal(foreign.length, 1)
        const active = db.prepare(`
          SELECT s.${q('站点ID')} AS id FROM ${q('base_站点')} s
          JOIN ${q('base_城市')} c USING (${q('城市ID')})
          WHERE c.${q('城市名称')} = '广州' AND (s.${q('停用时间')} IS NULL OR s.${q('停用时间')} >= ?)
        `).all(start)
        assert.equal(active.length, truth.stations.length)
        for (const table of DAILY_TABLES) {
          const noise = db.prepare(`SELECT COUNT(*) AS n FROM ${q(table)} WHERE ${q('站点ID')} IN (?, ?)`).get(deactivated[0].id, foreign[0].id)
          assert.ok(noise.n > 0, table)
          if (FULL_PREV_TABLES.has(table)) {
            const next = db.prepare(`SELECT COUNT(*) AS n FROM ${q(table)} WHERE ${q('日期')} = ?`).get(end)
            assert.ok(next.n >= truth.stations.length, table)
          } else {
            const edges = db.prepare(`SELECT COUNT(*) AS n FROM ${q(table)} WHERE ${q('日期')} IN (?, ?)`).get(prevLast(period), end)
            assert.ok(edges.n >= truth.stations.length * 2, table)
          }
        }
        const nulls = db.prepare(`
          SELECT COUNT(*) AS n FROM ${q('report_灯塔_订单_站点')}
          WHERE ${q('推配单量')} IS NULL OR ${q('超时单量')} IS NULL OR ${q('配送完成单量')} IS NULL
             OR ${q('预估单量')} IS NULL OR ${q('虚假点送达单量')} IS NULL OR ${q('刷单量')} IS NULL
        `).get()
        assert.ok(nulls.n > 0)
        const zeros = db.prepare(`
          SELECT ${q('站点ID')} AS id, COUNT(*) AS n FROM ${q('report_核心数据')}
          WHERE ${q('配送准时率')} = 0 AND ${q('日期')} >= ? AND ${q('日期')} < ?
          GROUP BY ${q('站点ID')}
        `).all(start, end)
        const zeroById = new Map(zeros.map(row => [row.id, row.n]))
        for (const station of truth.stations) {
          const n = zeroById.get(station.id) || 0
          assert.ok(n >= 1 && n <= 2, `${station.id} zero rates ${n}`)
        }
        const open = db.prepare(`SELECT ${q('开站时间')} AS opened FROM ${q('base_站点')} WHERE ${q('站点ID')} = ?`).get('G012')
        assert.equal(open.opened, '2026-10-22')

        const kpi = db.prepare(`SELECT * FROM ${q('report_kpi考核目标')} WHERE ${q('站点ID')} = ? AND ${q('月份')} = ?`).get('G001', period)
        assert.equal(kpi['短距离段单均配送时长目标'], truth.stations[0].params.score_delivery_duration_2_1km.X)
        assert.equal(kpi['全距离段单均配送时长目标'], truth.stations[0].params.score_delivery_duration_all.X)
        assert.equal(kpi['主做功客诉X'], truth.stations[0].params.score_main_effort_complaint_rate.X)
        assert.equal(kpi['A类骑手完单占比目标'], truth.stations[0].params.score_a_rider_order_share.A)
        const monthly = db.prepare(`SELECT * FROM ${q('report_骑手月度')} WHERE ${q('站点ID')} = ?`).get('G001')
        assert.equal(monthly['有效排班骑手数'], truth.stations[0].measures.effective_scheduled_riders)
        assert.equal(monthly['站点安全人效'], truth.stations[0].measures.station_safety_efficiency)
        assert.equal(monthly['路区拉新人数'], truth.stations[0].measures.road_area_recruits)
        const summary = db.prepare(`SELECT * FROM ${q('report_站点月度汇总')} WHERE ${q('站点ID')} = ?`).get('G001')
        const m = truth.stations[0].measures
        assert.ok(Math.abs(summary['配送超时率'] - Number((m.late_delivery_orders / m.pushed_delivery_orders).toFixed(4))) < 1e-9)
        assert.ok(Math.abs(summary['头盔合格率'] - Number((m.helmet_qualified_riders / m.helmet_sampled_riders).toFixed(4))) < 1e-9)
        assert.ok(Math.abs(summary['主做功客诉率'] - Number((m.main_effort_complaint_tickets / m.completed_delivery_orders).toFixed(4))) < 1e-9)
      } finally {
        db.close()
      }
    })
  })

  test('overwrites an existing database and keeps February boundaries out of the month', () => {
    withDb(dbPath => {
      const first = generateTruth({ period: '2026-02', stations: 12, seed: 4 })
      writeWarehouse(first, dbPath, { period: '2026-02' })
      const second = writeWarehouse(first, dbPath, { period: '2026-02' })
      assert.ok(second.tables.report_灯塔_订单_站点 > 0)
      const db = new DatabaseSync(dbPath, { readOnly: true })
      try {
        const edges = db.prepare(`SELECT DISTINCT ${q('日期')} AS d FROM ${q('report_蓄客')} WHERE ${q('日期')} IN ('2026-01-31', '2026-03-01')`).all()
        assert.deepEqual(edges.map(row => row.d).sort(), ['2026-01-31', '2026-03-01'])
        const inMonth = db.prepare(`SELECT SUM(${q('蓄客新客下单量')}) AS n FROM ${q('report_蓄客')} WHERE ${q('站点ID')} = 'G001' AND ${q('日期')} >= '2026-02-01' AND ${q('日期')} < '2026-03-01'`).get()
        assert.equal(inMonth.n ?? 0, first.stations[0].measures.new_customer_orders)
      } finally {
        db.close()
      }
    })
  })

  test('previous month safety totals equal previous.measures and grades match', () => {
    withDb(dbPath => {
      const period = '2026-10'
      const { truth } = generateWarehouse(dbPath, { city: '广州', period, stations: 24, seed: 20261018 })
      const db = new DatabaseSync(dbPath, { readOnly: true })
      try {
        const prevPeriod = shiftMonth(period, -1)
        const prevStart = `${prevPeriod}-01`
        const monthStart = `${period}-01`
        const dim = daysIn(prevPeriod)
        assert.equal(prevPeriod, '2026-09')
        assert.equal(dim, 30)
        for (const station of truth.stations) {
          for (const table of ['report_安全驾驶', 'report_护航头盔']) {
            const n = db.prepare(`SELECT COUNT(*) AS n FROM ${q(table)} WHERE ${q('站点ID')} = ? AND ${q('日期')} >= ? AND ${q('日期')} < ?`).get(station.id, prevStart, monthStart).n
            assert.equal(n, station.previous ? dim : 0, `${station.id} ${table}`)
          }
          if (!station.previous) continue
          const safety = db.prepare(`
            SELECT SUM(${q('闯红灯通过路口次数')}) AS red_light_passes,
              SUM(${q('通过有灯路口次数')}) AS signalized_intersection_passes,
              SUM(${q('逆行距离米')}) AS wrong_way_distance,
              SUM(${q('行驶距离米')}) AS travel_distance,
              SUM(${q('路口超速次数')}) AS speeding_intersection_passes,
              SUM(${q('通过路口次数')}) AS intersection_passes,
              SUM(CASE WHEN ${q('闯红灯通过路口次数')} IS NULL OR ${q('行驶距离米')} IS NULL THEN 1 ELSE 0 END) AS nulls
            FROM ${q('report_安全驾驶')}
            WHERE ${q('站点ID')} = ? AND ${q('日期')} >= ? AND ${q('日期')} < ?
          `).get(station.id, prevStart, monthStart)
          const helmet = db.prepare(`
            SELECT SUM(${q('合格骑手数')}) AS helmet_qualified_riders,
              SUM(${q('采集骑手数')}) AS helmet_sampled_riders
            FROM ${q('report_护航头盔')}
            WHERE ${q('站点ID')} = ? AND ${q('日期')} >= ? AND ${q('日期')} < ?
          `).get(station.id, prevStart, monthStart)
          assert.equal(safety.nulls, 0, station.id)
          for (const id of PREVIOUS_IDS.slice(0, 6)) assert.equal(safety[id], station.previous.measures[id], `${station.id} ${id}`)
          for (const id of PREVIOUS_IDS.slice(6)) assert.equal(helmet[id], station.previous.measures[id], `${station.id} ${id}`)
          const other = db.prepare(`SELECT COUNT(*) AS n FROM ${q('report_灯塔_订单_站点')} WHERE ${q('站点ID')} = ? AND ${q('日期')} >= ? AND ${q('日期')} < ?`).get(station.id, prevStart, monthStart)
          assert.equal(other.n, 1, station.id)
        }
        const boundary = db.prepare(`SELECT ${q('闯红灯通过路口次数')} AS n FROM ${q('report_安全驾驶')} WHERE ${q('站点ID')} = 'G001' AND ${q('日期')} = ?`).get(nextMonth(period))
        assert.equal(boundary.n, 999)
        const noise = db.prepare(`SELECT COUNT(*) AS n FROM ${q('report_安全驾驶')} WHERE ${q('站点ID')} = 'Z001' AND ${q('日期')} = ?`).get(prevLast(period))
        assert.equal(noise.n, 1)

        const grades = db.prepare(`SELECT ${q('月份')} AS month, ${q('站点ID')} AS id, ${q('评级')} AS grade FROM ${q('report_站点月度评级')} ORDER BY ${q('站点ID')}`).all()
          .map(row => ({ month: row.month, id: row.id, grade: row.grade }))
        const expected = truth.stations.filter(s => s.facts?.previousGrade).map(s => ({ month: prevPeriod, id: s.id, grade: s.facts.previousGrade }))
        assert.deepEqual(grades, expected.sort((a, b) => (a.id < b.id ? -1 : 1)))
        for (const station of truth.stations) {
          assert.equal(grades.some(row => row.id === station.id), Boolean(station.facts?.previousGrade))
        }
      } finally {
        db.close()
      }
    })
  })

  test('January rolls the previous safety month into the prior year', () => {
    withDb(dbPath => {
      const truth = generateTruth({ period: '2026-01', stations: 4, seed: 3 })
      writeWarehouse(truth, dbPath, { period: '2026-01' })
      const db = new DatabaseSync(dbPath, { readOnly: true })
      try {
        const row = db.prepare(`SELECT COUNT(*) AS n, SUM(${q('行驶距离米')}) AS travel FROM ${q('report_安全驾驶')} WHERE ${q('站点ID')} = 'G001' AND ${q('日期')} >= '2025-12-01' AND ${q('日期')} < '2026-01-01'`).get()
        assert.equal(row.n, 31)
        assert.equal(row.travel, truth.stations[0].previous.measures.travel_distance)
        const gradeMonth = db.prepare(`SELECT DISTINCT ${q('月份')} AS month FROM ${q('report_站点月度评级')}`).all()
        assert.deepEqual(gradeMonth.map(r => r.month), ['2025-12'])
      } finally {
        db.close()
      }
    })
  })
})

describe('cli', () => {
  test('writes warehouse.db and truth.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'synthetic-cli-'))
    try {
      const run = spawnSync(process.execPath, [SCRIPT, dir, '--city', '广州', '--period', '2026-10', '--stations', '4', '--seed', '11'], { encoding: 'utf8' })
      assert.equal(run.status, 0, run.stderr)
      const truth = JSON.parse(readFileSync(join(dir, 'truth.json'), 'utf8'))
      assert.match(truth.facts.note, /合成数据/)
      assert.equal(truth.stations.length, 4)
      const db = new DatabaseSync(join(dir, 'warehouse.db'), { readOnly: true })
      try {
        assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${q('base_城市')}`).get().n, 2)
      } finally {
        db.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
