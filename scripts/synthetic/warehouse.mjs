// Deterministic synthetic warehouse for stage E mapping checks.
// Truth is engine city-input JSON; the SQLite file is the daily/monthly breakdown.
import { existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SAMPLE_PATH = join(dirname(fileURLToPath(import.meta.url)), '../../engine/fixtures/sample-city.json')

/** Library measure ids (data/library/2026-10/广州/library.json), fixed order. */
export const MEASURE_IDS = [
  'pushed_delivery_orders',
  'late_delivery_orders',
  'severe_late_8_30_orders',
  'severe_late_30_60_orders',
  'severe_late_60_orders',
  'fake_supplement_orders',
  'fake_click_delivered_orders',
  'brush_orders',
  'duration_2_1km_minutes',
  'main_effort_complaint_tickets',
  'completed_delivery_orders',
  'a_rider_completed_orders',
  'station_completed_orders',
  'a_rider_attendance_person_days',
  'red_light_passes',
  'signalized_intersection_passes',
  'wrong_way_distance',
  'travel_distance',
  'speeding_intersection_passes',
  'intersection_passes',
  'helmet_qualified_riders',
  'helmet_sampled_riders',
  'delivery_reason_cancel_orders',
  'effective_scheduled_riders',
  'estimated_orders',
  'station_safety_efficiency',
  'normal_attendance_riders',
  'scheduled_riders',
  'behavior_complaint_orders',
  'duration_all_minutes',
  'road_area_recruits',
  'new_customer_orders',
  'invalid_salary_closes',
  'complaint_orders',
  'riders_with_20_orders',
  'actual_demand_headcount',
  'fake_orders_not_late',
]

const EXTRA_IDS = ['road_area_recruits', 'new_customer_orders', 'riders_with_20_orders', 'actual_demand_headcount']
const DECIMAL_IDS = new Set(['duration_2_1km_minutes', 'duration_all_minutes', 'station_safety_efficiency'])
const TEMPLATE_IDS = MEASURE_IDS.filter(id => !EXTRA_IDS.includes(id))
const TIER_IDS = ['severe_late_8_30_orders', 'severe_late_30_60_orders', 'severe_late_60_orders']
/** Last day of the 4.17 salary-ticket window in the first month (decision salary-ticket-period). */
export const SALARY_CUTOFF_DAY = 28
const NEW_STATION_DAY_IDS = [
  'pushed_delivery_orders',
  'late_delivery_orders',
  'fake_orders_not_late',
  'severe_late_8_30_orders',
  'severe_late_30_60_orders',
  'severe_late_60_orders',
  'delivery_reason_cancel_orders',
]
const NORMAL_DAY_IDS = ['pushed_delivery_orders', 'delivery_reason_cancel_orders']

const DEACTIVATED_ID = 'Z001'
const FOREIGN_ID = 'Z002'
const BOUNDARY_INT = 999

/** Safety pairs: [numerator, denominator, lower-is-better]. Previous month only stores these eight measures. */
const SAFETY_PAIRS = [
  ['red_light_passes', 'signalized_intersection_passes', true],
  ['wrong_way_distance', 'travel_distance', true],
  ['speeding_intersection_passes', 'intersection_passes', true],
  ['helmet_qualified_riders', 'helmet_sampled_riders', false],
]
const PREVIOUS_MEASURE_IDS = SAFETY_PAIRS.flatMap(([num, den]) => [num, den])
const PREVIOUS_DAILY_TABLES = ['report_安全驾驶', 'report_护航头盔']
const GRADE_NAMES = ['优秀', '良好', '合格', '极差']

const SCHEMA = {
  base_城市: {
    columns: [['城市ID', 'TEXT NOT NULL'], ['城市名称', 'TEXT NOT NULL']],
    unique: ['城市ID'],
  },
  base_站点: {
    columns: [
      ['站点ID', 'TEXT NOT NULL'],
      ['站点名称', 'TEXT NOT NULL'],
      ['城市ID', 'TEXT NOT NULL'],
      ['站点难度', 'TEXT'],
      ['新老城', 'TEXT'],
      ['站点类型', 'TEXT'],
      ['排名区域', 'TEXT'],
      ['开站时间', 'TEXT'],
      ['停用时间', 'TEXT'],
    ],
    unique: ['站点ID'],
  },
  report_灯塔_订单_站点: {
    columns: [
      ['日期', 'TEXT NOT NULL'],
      ['站点ID', 'TEXT NOT NULL'],
      ['推配单量', 'INTEGER'],
      ['超时单量', 'INTEGER'],
      ['未计入超时虚假单量', 'INTEGER'],
      ['超时8至30分钟单量', 'INTEGER'],
      ['超时30至60分钟单量', 'INTEGER'],
      ['超时60分钟以上单量', 'INTEGER'],
      ['虚假补时单量', 'INTEGER'],
      ['虚假点送达单量', 'INTEGER'],
      ['刷单量', 'INTEGER'],
      ['配送完成单量', 'INTEGER'],
      ['配送原因取消单量', 'INTEGER'],
      ['预估单量', 'INTEGER'],
    ],
    unique: ['日期', '站点ID'],
    daily: true,
  },
  report_配送时长考核: {
    columns: [
      ['日期', 'TEXT NOT NULL'],
      ['站点ID', 'TEXT NOT NULL'],
      ['二点一公里以内单均配送时长_分子', 'REAL'],
      ['二点一公里以内单均配送时长_分母', 'REAL'],
      ['全距离段单均配送时长_分子', 'REAL'],
      ['全距离段单均配送时长_分母', 'REAL'],
    ],
    unique: ['日期', '站点ID'],
    daily: true,
  },
  report_kpi考核目标: {
    columns: [
      ['月份', 'TEXT NOT NULL'],
      ['站点ID', 'TEXT NOT NULL'],
      ['短距离段单均配送时长目标', 'REAL'],
      ['全距离段单均配送时长目标', 'REAL'],
      ['主做功客诉X', 'REAL'],
      ['主做功客诉Y', 'REAL'],
      ['主做功客诉Z', 'REAL'],
      ['A类骑手完单占比目标', 'REAL'],
      ['A类骑手人效目标', 'REAL'],
    ],
    unique: ['月份', '站点ID'],
  },
  report_核心数据: {
    columns: [
      ['日期', 'TEXT NOT NULL'],
      ['站点ID', 'TEXT NOT NULL'],
      ['配送准时率', 'REAL'],
    ],
    unique: ['日期', '站点ID'],
    daily: true,
  },
  report_骑手出勤: {
    columns: [
      ['日期', 'TEXT NOT NULL'],
      ['站点ID', 'TEXT NOT NULL'],
      ['A类骑手完成单量', 'INTEGER'],
      ['A类骑手出勤人天', 'INTEGER'],
      ['站点总完单', 'INTEGER'],
    ],
    unique: ['日期', '站点ID'],
    daily: true,
  },
  report_骑手月度: {
    columns: [
      ['月份', 'TEXT NOT NULL'],
      ['站点ID', 'TEXT NOT NULL'],
      ['有效排班骑手数', 'INTEGER'],
      ['有排班骑手数', 'INTEGER'],
      ['有排班且考勤正常骑手数', 'INTEGER'],
      ['站点20单骑手数', 'INTEGER'],
      ['实际需求人数', 'INTEGER'],
      ['站点安全人效', 'REAL'],
      ['路区拉新人数', 'INTEGER'],
    ],
    unique: ['月份', '站点ID'],
  },
  report_安全驾驶: {
    columns: [
      ['日期', 'TEXT NOT NULL'],
      ['站点ID', 'TEXT NOT NULL'],
      ['闯红灯通过路口次数', 'INTEGER'],
      ['通过有灯路口次数', 'INTEGER'],
      ['逆行距离米', 'INTEGER'],
      ['行驶距离米', 'INTEGER'],
      ['路口超速次数', 'INTEGER'],
      ['通过路口次数', 'INTEGER'],
    ],
    unique: ['日期', '站点ID'],
    daily: true,
  },
  report_护航头盔: {
    columns: [
      ['日期', 'TEXT NOT NULL'],
      ['站点ID', 'TEXT NOT NULL'],
      ['合格骑手数', 'INTEGER'],
      ['采集骑手数', 'INTEGER'],
    ],
    unique: ['日期', '站点ID'],
    daily: true,
  },
  report_客诉工单: {
    columns: [
      ['日期', 'TEXT NOT NULL'],
      ['站点ID', 'TEXT NOT NULL'],
      ['主做功工单量', 'INTEGER'],
      ['行为类客诉单量', 'INTEGER'],
      ['客诉单量', 'INTEGER'],
      ['薪资工单无效关单次数', 'INTEGER'],
    ],
    unique: ['日期', '站点ID'],
    daily: true,
  },
  report_蓄客: {
    columns: [
      ['日期', 'TEXT NOT NULL'],
      ['站点ID', 'TEXT NOT NULL'],
      ['蓄客新客下单量', 'INTEGER'],
    ],
    unique: ['日期', '站点ID'],
    daily: true,
  },
  report_站点月度汇总: {
    columns: [
      ['月份', 'TEXT NOT NULL'],
      ['站点ID', 'TEXT NOT NULL'],
      ['配送准时率', 'REAL'],
      ['配送超时率', 'REAL'],
      ['二点一公里单均配送时长', 'REAL'],
      ['全距离单均配送时长', 'REAL'],
      ['主做功客诉率', 'REAL'],
      ['头盔合格率', 'REAL'],
    ],
    unique: ['月份', '站点ID'],
  },
  report_站点月度评级: {
    columns: [
      ['月份', 'TEXT NOT NULL'],
      ['站点ID', 'TEXT NOT NULL'],
      ['评级', 'TEXT NOT NULL'],
    ],
    unique: ['月份', '站点ID'],
  },
}

/**
 * Integer columns that may be NULLed (amount moved to another day of the same month). Columns that feed the
 * truth's `days` are left out, so the daily values read back equal `truth.days` exactly.
 */
const NULLABLE = {
  report_灯塔_订单_站点: ['虚假补时单量', '虚假点送达单量', '刷单量', '配送完成单量', '预估单量'],
  report_骑手出勤: ['A类骑手完成单量', 'A类骑手出勤人天', '站点总完单'],
  report_安全驾驶: ['闯红灯通过路口次数', '通过有灯路口次数', '逆行距离米', '行驶距离米', '路口超速次数', '通过路口次数'],
  report_护航头盔: ['合格骑手数', '采集骑手数'],
  report_客诉工单: ['主做功工单量', '行为类客诉单量', '客诉单量', '薪资工单无效关单次数'],
  report_蓄客: ['蓄客新客下单量'],
}

let sampleCache
function loadSample() {
  if (!sampleCache) sampleCache = JSON.parse(readFileSync(SAMPLE_PATH, 'utf8'))
  return sampleCache
}

function mulberry32(seed) {
  let a = seed >>> 0
  return function rng() {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function hashSeed(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function pad(n, width = 2) {
  return String(n).padStart(width, '0')
}

function parsePeriod(period) {
  const match = /^(\d{4})-(\d{2})$/.exec(period)
  if (!match) throw new Error(`bad period ${period}`)
  const year = Number(match[1])
  const month = Number(match[2])
  if (month < 1 || month > 12) throw new Error(`bad period ${period}`)
  return { year, month }
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function formatDate(year, month, day) {
  return `${year}-${pad(month)}-${pad(day)}`
}

function formatUTC(date) {
  return formatDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
}

function previousMonth(period) {
  const { year, month } = parsePeriod(period)
  const end = new Date(Date.UTC(year, month - 1, 0))
  const y = end.getUTCFullYear()
  const m = end.getUTCMonth() + 1
  const dim = end.getUTCDate()
  const dates = []
  for (let day = 1; day <= dim; day++) dates.push(formatDate(y, m, day))
  return { period: `${y}-${pad(m)}`, year: y, month: m, dim, dates, start: dates[0], end: dates[dim - 1] }
}

function periodBounds(period) {
  const { year, month } = parsePeriod(period)
  const prev = previousMonth(period)
  return {
    year,
    month,
    dim: daysInMonth(year, month),
    monthStart: formatDate(year, month, 1),
    monthEnd: formatDate(year, month, daysInMonth(year, month)),
    prevLast: prev.end,
    nextFirst: formatUTC(new Date(Date.UTC(year, month, 1))),
    deactivatedOn: formatUTC(new Date(Date.UTC(year, month - 2, 15))),
    previous: prev,
  }
}

function monthDates(period) {
  const { year, month, dim } = periodBounds(period)
  const dates = []
  for (let day = 1; day <= dim; day++) dates.push(formatDate(year, month, day))
  return dates
}

function quote(name) {
  return `"${String(name).replaceAll('"', '""')}"`
}

function factor(rng) {
  return 0.7 + rng() * 0.6
}

function round2(value) {
  return Math.round(value * 100) / 100
}

function round4(value) {
  if (!Number.isFinite(value)) return null
  return Number(value.toFixed(4))
}

function splitInt(total, n, rng) {
  if (!Number.isInteger(total) || total < 0) throw new Error(`splitInt bad total ${total}`)
  if (n < 0) throw new Error('splitInt bad length')
  if (n === 0) return []
  const out = Array(n).fill(0)
  if (total === 0) return out
  const weights = Array.from({ length: n }, () => 0.05 + rng())
  const sumW = weights.reduce((a, b) => a + b, 0)
  const exact = weights.map(w => (total * w) / sumW)
  for (let i = 0; i < n; i++) out[i] = Math.floor(exact[i])
  let rem = total - out.reduce((a, b) => a + b, 0)
  const order = exact
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i)
  let guard = 0
  while (rem > 0) {
    out[order[guard % n].i] += 1
    rem -= 1
    if (++guard > total + n + 5) throw new Error('splitInt did not converge')
  }
  while (rem < 0) {
    const i = order[guard % n].i
    if (out[i] > 0) {
      out[i] -= 1
      rem += 1
    }
    if (++guard > total + n * 4) throw new Error('splitInt negative remainder')
  }
  return out
}

function splitAtLeastOne(total, n, rng) {
  if (total < n) return splitInt(total, n, rng)
  return splitInt(total - n, n, rng).map(v => v + 1)
}

function splitCapped(total, caps, rng) {
  const n = caps.length
  if (!Number.isInteger(total) || total < 0) throw new Error(`splitCapped bad total ${total}`)
  const capSum = caps.reduce((a, b) => a + b, 0)
  if (total > capSum) throw new Error(`splitCapped infeasible ${total} > ${capSum}`)
  if (n === 0) return []
  if (total === 0) return Array(n).fill(0)
  const weights = caps.map(cap => (cap > 0 ? cap * (0.25 + rng()) : 0))
  const sumW = weights.reduce((a, b) => a + b, 0)
  const exact = sumW === 0 ? caps.map(() => 0) : weights.map(w => (total * w) / sumW)
  const out = exact.map((x, i) => Math.min(caps[i], Math.floor(x)))
  let rem = total - out.reduce((a, b) => a + b, 0)
  const order = exact
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i)
  let guard = 0
  while (rem > 0) {
    let progressed = false
    for (const item of order) {
      if (rem === 0) break
      if (out[item.i] < caps[item.i]) {
        out[item.i] += 1
        rem -= 1
        progressed = true
      }
    }
    if (!progressed) throw new Error(`splitCapped stuck remainder ${rem}`)
    if (++guard > total + 2) throw new Error('splitCapped spin')
  }
  return out
}

function assertSum(values, total, label) {
  const sum = values.reduce((a, b) => a + b, 0)
  if (sum !== total) throw new Error(`${label} split ${sum} != ${total}`)
}

function withCity(region, city) {
  if (!region) return city
  const dash = region.indexOf('-')
  return dash >= 0 ? city + region.slice(dash) : city
}

function enforceConstraints(m) {
  m.late_delivery_orders = Math.min(m.late_delivery_orders, m.pushed_delivery_orders)
  let overflow = TIER_IDS.reduce((sum, id) => sum + m[id], 0) - m.late_delivery_orders
  if (overflow > 0) {
    for (const id of TIER_IDS) {
      const cut = Math.min(m[id], Math.max(0, overflow))
      m[id] -= cut
      overflow -= cut
    }
  }
  m.helmet_qualified_riders = Math.min(m.helmet_qualified_riders, m.helmet_sampled_riders)
  m.normal_attendance_riders = Math.min(m.normal_attendance_riders, m.scheduled_riders)
  m.red_light_passes = Math.min(m.red_light_passes, m.signalized_intersection_passes)
  m.speeding_intersection_passes = Math.min(m.speeding_intersection_passes, m.intersection_passes)
  m.wrong_way_distance = Math.min(m.wrong_way_distance, m.travel_distance)
  m.a_rider_completed_orders = Math.min(m.a_rider_completed_orders, m.station_completed_orders)
}

function buildMeasures(templateMeasures, rng) {
  const m = {}
  for (const id of TEMPLATE_IDS) {
    const base = templateMeasures[id]
    const f = factor(rng)
    if (base == null) continue
    m[id] = DECIMAL_IDS.has(id) ? round2(base * f) : Math.max(0, Math.round(base * f))
  }
  // Sample G20 leaves late null; keep it >= the timeout tiers and <= pushed.
  if (m.late_delivery_orders == null) {
    const tiers = TIER_IDS.reduce((sum, id) => sum + (m[id] || 0), 0)
    const pushed = m.pushed_delivery_orders || 0
    const guess = Math.round(pushed * (0.03 + rng() * 0.05))
    m.late_delivery_orders = Math.min(pushed, Math.max(tiers, guess))
  }
  for (const id of TEMPLATE_IDS) {
    if (m[id] == null) m[id] = DECIMAL_IDS.has(id) ? round2(15 + rng() * 10) : Math.floor(rng() * 20)
  }
  if (m.pushed_delivery_orders < 1) m.pushed_delivery_orders = 1
  enforceConstraints(m)
  const scheduled = Math.max(1, m.scheduled_riders)
  m.road_area_recruits = 10 + Math.floor(rng() * 51)
  m.new_customer_orders = Math.floor(rng() * 11) * 30
  m.riders_with_20_orders = Math.max(1, Math.min(scheduled, Math.round(scheduled * (0.35 + rng() * 0.55))))
  m.actual_demand_headcount = Math.max(1, Math.round(scheduled * (0.8 + rng() * 0.5)))
  // Keep safety rates in (0, 1) so last month can move either way without a zero denominator.
  for (const [numId, denId] of SAFETY_PAIRS) keepRateOpen(m, numId, denId)
  for (const id of MEASURE_IDS) {
    if (!Number.isFinite(m[id])) throw new Error(`missing measure ${id}`)
    if (!DECIMAL_IDS.has(id) && !Number.isInteger(m[id])) throw new Error(`non-integer ${id}`)
  }
  return m
}

function keepRateOpen(m, numId, denId) {
  if (m[denId] < 2) m[denId] = 2
  if (m[numId] < 1) m[numId] = 1
  if (m[numId] >= m[denId]) m[numId] = m[denId] - 1
}

function pairImprovement(curNum, curDen, prevNum, prevDen) {
  if (!curDen || !prevDen || !prevNum) return null
  const prevRate = prevNum / prevDen
  return (curNum / curDen - prevRate) / prevRate
}

function matchesBucket(imp, lower, bucket) {
  if (imp == null || !Number.isFinite(imp)) return false
  if (bucket === 'improve') return lower ? imp <= -0.1 : imp >= 0.1
  if (bucket === 'small') return Math.abs(imp) < 0.05
  return lower ? imp >= 0.1 : imp <= -0.1
}

function numsForBucket(curRate, den, lower, bucket) {
  const good = []
  for (let num = 1; num <= den; num++) {
    const imp = (curRate - num / den) / (num / den)
    if (matchesBucket(imp, lower, bucket)) good.push(num)
  }
  return good
}

function pickNear(good, target, rng) {
  const ranked = [...good].sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b)
  const pool = ranked.slice(0, Math.max(1, Math.min(5, ranked.length)))
  return pool[Math.floor(rng() * pool.length)]
}

function pickSmallPair(curNum, curDen, rng) {
  const scale = 1 + Math.floor(rng() * 3)
  let den = Math.max(2, curDen * scale)
  let num = curNum * scale
  if (num < 1) num = 1
  if (num > den) num = den
  const imp = pairImprovement(curNum, curDen, num, den)
  if (!matchesBucket(imp, true, 'small') && !matchesBucket(imp, false, 'small')) {
    den = Math.max(2, curDen)
    num = Math.min(den, Math.max(1, curNum))
  }
  return { num, den }
}

function pickMovedPair(curNum, curDen, lower, bucket, rng) {
  const curRate = curDen > 0 ? curNum / curDen : 0
  const factor = 0.85 + rng() * 0.3
  const dens = [
    Math.max(2, Math.round((curDen || 100) * factor)),
    Math.max(2, curDen || 100),
    Math.max(200, (curDen || 100) * 2),
  ]
  const mag = 0.12 + rng() * 0.13
  for (const den of dens) {
    const good = numsForBucket(curRate, den, lower, bucket)
    if (!good.length) continue
    const prevRate = bucket === 'improve'
      ? (lower ? curRate / (1 - mag) : curRate / (1 + mag))
      : (lower ? curRate / (1 + mag) : curRate / (1 - mag))
    return { num: pickNear(good, prevRate * den, rng), den }
  }
  const den = dens[0]
  return bucket === 'improve'
    ? { num: lower ? den : 1, den }
    : { num: lower ? 1 : den, den }
}

function buildPreviousMeasures(measures, bucket, rng) {
  const out = {}
  for (const [numId, denId, lower] of SAFETY_PAIRS) {
    const picked = bucket === 'small'
      ? pickSmallPair(measures[numId], measures[denId], rng)
      : pickMovedPair(measures[numId], measures[denId], lower, bucket, rng)
    out[numId] = picked.num
    out[denId] = picked.den
  }
  return out
}

function assertPreviousBucket(station, bucket) {
  const prev = station.previous.measures
  for (const id of PREVIOUS_MEASURE_IDS) {
    if (!Number.isInteger(prev[id]) || prev[id] < 0) throw new Error(`${station.id} previous ${id} is not a non-negative integer`)
  }
  for (const [numId, denId, lower] of SAFETY_PAIRS) {
    if (prev[numId] < 1 || prev[numId] > prev[denId]) throw new Error(`${station.id} previous ${numId} not in 1..${denId}`)
    if (!lower && bucket === 'worse') continue
    const imp = pairImprovement(station.measures[numId], station.measures[denId], prev[numId], prev[denId])
    if (!matchesBucket(imp, lower, bucket)) throw new Error(`${station.id} ${bucket} ${numId} improvement ${imp}`)
  }
}

function stampPreviousGrades(nonNew, seed) {
  const rng = mulberry32(hashSeed(`prev-grade|${seed}|${nonNew.length}`))
  let count = Math.round(nonNew.length / 4)
  if (nonNew.length >= 2) count = Math.max(count, 2)
  count = Math.min(nonNew.length, count)
  if (!count) return
  const order = nonNew.map((station, index) => ({ station, index, rank: rng() }))
  order.sort((a, b) => a.rank - b.rank || a.index - b.index)
  const grades = Array(count).fill('极差')
  for (let i = 2; i < count; i++) grades[i] = GRADE_NAMES[Math.floor(rng() * GRADE_NAMES.length)]
  for (let i = grades.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = grades[i]
    grades[i] = grades[j]
    grades[j] = tmp
  }
  for (let i = 0; i < count; i++) order[i].station.facts.previousGrade = grades[i]
}

/**
 * Chain onto an earlier month: a station that is not new this month takes its previous safety measures from the
 * earlier truth and its previous grade from `grades` (the engine's grades for that month). Stations absent from the
 * earlier truth, or ungraded there, get no previous grade.
 */
function stampPreviousFrom(stations, prior) {
  const before = new Map(prior.truth.stations.map(station => [station.id, station]))
  for (const station of stations) {
    if (station.facts?.newStationDays != null) continue
    const old = before.get(station.id)
    if (!old) continue
    station.previous = { measures: Object.fromEntries(PREVIOUS_MEASURE_IDS.map(id => [id, old.measures[id]])) }
    // the earlier month's own last month becomes the month before last (last month's improvement)
    if (old.previous?.measures) station.previous.previous = { measures: structuredClone(old.previous.measures) }
    const grade = prior.grades?.[station.id]
    if (grade) station.facts.previousGrade = grade
  }
}

function stampPrevious(stations, seed) {
  const nonNew = stations.filter(s => s.facts?.newStationDays == null)
  nonNew.forEach((station, index) => {
    const bucket = ['improve', 'small', 'worse'][index % 3]
    const rng = mulberry32(hashSeed(`previous|${seed}|${station.id}`))
    station.previous = { measures: buildPreviousMeasures(station.measures, bucket, rng) }
    assertPreviousBucket(station, bucket)
  })
  stampPreviousGrades(nonNew, seed)
}

function buildDays(measures, dates, isNew, rng) {
  const n = dates.length
  const columns = {}
  columns.pushed_delivery_orders = splitAtLeastOne(measures.pushed_delivery_orders, n, rng)
  columns.delivery_reason_cancel_orders = splitInt(measures.delivery_reason_cancel_orders, n, rng)
  if (isNew) {
    columns.late_delivery_orders = splitCapped(measures.late_delivery_orders, columns.pushed_delivery_orders, rng)
    columns.fake_orders_not_late = splitInt(measures.fake_orders_not_late, n, rng)
    let room = columns.late_delivery_orders.slice()
    for (const id of TIER_IDS) {
      columns[id] = splitCapped(measures[id], room, rng)
      room = room.map((left, i) => left - columns[id][i])
    }
  }
  const keys = isNew ? NEW_STATION_DAY_IDS : NORMAL_DAY_IDS
  for (const id of keys) assertSum(columns[id], measures[id], id)
  return dates.map((date, i) => {
    const dayMeasures = {}
    for (const id of keys) dayMeasures[id] = columns[id][i]
    return { date, measures: dayMeasures }
  })
}

const LIBRARY_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../data/library')
const libraryCache = new Map()
const decisionCache = new Map()

function loadCityLibrary(city, period) {
  const path = join(LIBRARY_ROOT, period, city, 'library.json')
  if (libraryCache.has(path)) return libraryCache.get(path)
  const lib = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  libraryCache.set(path, lib)
  return lib
}

function loadDecisions(period) {
  const path = join(LIBRARY_ROOT, 'decisions', `${period}.json`)
  if (decisionCache.has(path)) return decisionCache.get(path)
  const decisions = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')).decisions ?? []) : []
  decisionCache.set(path, decisions)
  return decisions
}

function stationAttrs(lib) {
  return lib?.entities?.find(entity => entity.id === 'station')?.groupAttributes ?? []
}

function attrByName(lib, name) {
  return stationAttrs(lib).find(attr => attr.name === name) ?? null
}

/** Non-empty enumerated values, or null when the attribute is free-form (排名区域). */
function allowedValues(lib, name) {
  const values = attrByName(lib, name)?.values
  return Array.isArray(values) && values.length ? values : null
}

function scopeCities(city, period) {
  const scope = loadCityLibrary(city, period)?.scheme?.scope
  const values = scope?.entity === 'city' && Array.isArray(scope.values) ? scope.values.filter(Boolean) : []
  if (!values.length) return [city]
  return values.includes(city) ? values.slice() : [city, ...values]
}

function currentNewCities(lib) {
  const attr = lib?.entities?.find(entity => entity.id === 'city')?.groupAttributes?.find(item => item.name === '新老城')
  return Array.isArray(attr?.currentNewCities) ? attr.currentNewCities : []
}

/** City encoded in group.城市, else the prefix of 排名区域 (`城市-难度`). */
function stationOwnCity(station, fallback) {
  const named = station.group?.['城市']
  if (named) return named
  const region = station.group?.['排名区域'] || ''
  const dash = region.indexOf('-')
  return dash > 0 ? region.slice(0, dash) : fallback
}

function rankingRegion(lib, ownCity, difficulty) {
  const attr = attrByName(lib, '排名区域')
  if (attr?.values?.length) {
    return attr.values.find(value => value === `${ownCity}-${difficulty}`)
      ?? attr.values.find(value => value.startsWith(`${ownCity}-`) && value.endsWith(String(difficulty)))
      ?? attr.values[0]
  }
  return `${ownCity}-${difficulty}`
}

function setOwnCity(station, ownCity, lib) {
  const region = rankingRegion(lib, ownCity, station.group['站点难度'])
  if (station.group['排名区域'] !== region) station.group['排名区域'] = region
  if (Object.prototype.hasOwnProperty.call(station.group, '城市') && station.group['城市'] !== ownCity) station.group['城市'] = ownCity
  const ages = allowedValues(lib, '新老城')
  if (currentNewCities(lib).includes(ownCity) && (!ages || ages.includes('新城')) && station.group['新老城'] !== '新城') {
    station.group['新老城'] = '新城'
  }
}

function ensureOwnCity(stations, name, lib, fallback) {
  if (!stations.length || stations.some(station => stationOwnCity(station, fallback) === name)) return
  const counts = new Map()
  for (const station of stations) {
    const owned = stationOwnCity(station, fallback)
    counts.set(owned, (counts.get(owned) || 0) + 1)
  }
  const donor = [...stations].reverse().find(station => (counts.get(stationOwnCity(station, fallback)) || 0) > 1) ?? stations.at(-1)
  setOwnCity(donor, name, lib)
}

function legalizeGroup(station, lib, fallback) {
  const group = station.group
  for (const name of ['站点难度', '新老城', '站点类型']) {
    const allowed = allowedValues(lib, name)
    if (allowed && !allowed.includes(group[name])) group[name] = allowed[0]
  }
  const cityAttr = attrByName(lib, '城市')
  if (!cityAttr) return
  const allowed = allowedValues(lib, '城市')
  const own = stationOwnCity(station, fallback)
  const value = !allowed ? own : (allowed.includes(own) ? own : allowed[0])
  if (value) group['城市'] = value
}

function assignScopeCities(stations, scope, lib) {
  if (scope.length <= 1) return
  for (let i = 0; i < stations.length; i++) setOwnCity(stations[i], scope[i % scope.length], lib)
  if (stations.length >= scope.length) {
    for (const name of scope) ensureOwnCity(stations, name, lib, scope[0])
  }
}

function restoreNonA(stations, types) {
  const nonA = '非A类项目覆盖站点'
  if (!types?.includes(nonA) || stations.some(station => station.group['站点类型'] === nonA) || stations.length < 2) return
  const other = stations.find(station => station.group['站点类型'] !== '测试站点')
  if (other) other.group['站点类型'] = nonA
}

/** Shanghai schemes list 测试站点; keep exactly one so the exclusion override has a subject. */
function ensureTestSite(stations, lib) {
  const types = allowedValues(lib, '站点类型')
  const label = '测试站点'
  if (!types?.includes(label) || !stations.length) return
  const tests = stations.filter(station => station.group['站点类型'] === label)
  if (tests.length > 1) {
    const fallback = types.find(type => type !== label && type !== '非A类项目覆盖站点') ?? types.find(type => type !== label)
    for (const station of tests.slice(1)) station.group['站点类型'] = fallback
  }
  if (!stations.some(station => station.group['站点类型'] === label)) {
    const candidate = [...stations].reverse().find(station => station.group['站点类型'] !== '非A类项目覆盖站点') ?? stations[0]
    candidate.group['站点类型'] = label
  }
  restoreNonA(stations, types)
}

function ensureDifficulties(stations, lib, wanted, fallbackCity) {
  const allowed = allowedValues(lib, '站点难度')
  const need = (wanted ?? []).filter(difficulty => !allowed || allowed.includes(difficulty))
  if (need.length > stations.length) return
  for (const difficulty of need) {
    if (stations.some(station => station.group['站点难度'] === difficulty)) continue
    const donor = stations.find(station => stations.filter(other => other.group['站点难度'] === station.group['站点难度']).length > 1) ?? stations[0]
    donor.group['站点难度'] = difficulty
    const region = rankingRegion(lib, stationOwnCity(donor, fallbackCity), difficulty)
    if (donor.group['排名区域'] !== region) donor.group['排名区域'] = region
  }
}

function syntheticExtra(measure, station, rng) {
  const id = String(measure.id)
  const unit = String(measure.unit ?? '')
  if (unit === 'ratio' || id.endsWith('_rate')) return round4(rng() * 0.2) ?? 0
  if (DECIMAL_IDS.has(id) || /minute|duration|efficiency/i.test(`${id}${unit}`)) return round2(8 + rng() * 20)
  const cap = station.measures.pushed_delivery_orders
  const hi = Number.isFinite(cap) && cap > 1 ? Math.min(cap, 40) : 20
  return Math.floor(rng() * hi)
}

/** Library measure ids absent from the Guangzhou template. Separate rng so the main stream is unchanged. */
function fillExtraMeasures(stations, lib, seed) {
  const known = new Set(MEASURE_IDS)
  const extras = (lib.measures ?? []).filter(measure => !known.has(measure.id))
  if (!extras.length) return
  for (const station of stations) {
    const rng = mulberry32(hashSeed(`extra-measure|${seed}|${station.id}`))
    for (const measure of extras) {
      if (station.measures[measure.id] != null) continue
      station.measures[measure.id] = syntheticExtra(measure, station, rng)
    }
  }
}

/**
 * Fit groups to the city library. No-op when the library is missing, and a no-op write for 广州
 * (template groups are already legal). Does not touch the measure rng.
 */
function adaptCityProfile(stations, { city, period, seed }) {
  const lib = loadCityLibrary(city, period)
  if (!lib || !stations.length) return
  const scope = scopeCities(city, period)
  for (const station of stations) legalizeGroup(station, lib, city)
  assignScopeCities(stations, scope, lib)
  const keys = new Set(loadDecisions(period).filter(decision => decision.appliesTo?.includes(city)).map(decision => decision.key))
  const forced = lib.overrides?.find(override => override.id === 'override_new_city_effective_capacity')?.change?.cities
  if (Array.isArray(forced)) {
    for (const name of forced) ensureOwnCity(stations, name, lib, city)
  }
  if (keys.has('test-sites-excluded') || allowedValues(lib, '站点类型')?.includes('测试站点')) ensureTestSite(stations, lib)
  if (keys.has('grade-lines-b-only')) {
    const fallback = lib.gradeRules?.find(rule => rule.id === 'grade_monthly')?.lineFallback?.['站点难度']
    const others = (allowedValues(lib, '站点难度') ?? []).filter(difficulty => difficulty !== fallback)
    if (fallback && others.length) ensureDifficulties(stations, lib, [fallback, others[0]], city)
  }
  if (keys.has('low-safety-lines')) {
    const lines = lib.gradeRules?.find(rule => rule.id === 'grade_monthly')?.lines ?? []
    ensureDifficulties(stations, lib, lines.map(line => line.group?.['站点难度']).filter(Boolean), city)
  }
  if (keys.has('bonus-pool-full-area') && stations.length >= scope.length) {
    for (const name of scope) ensureOwnCity(stations, name, lib, city)
  }
  fillExtraMeasures(stations, lib, seed)
}

function foreignCityName(used) {
  const taken = new Set(used)
  if (!taken.has('深圳')) return '深圳'
  if (!taken.has('广州')) return '广州'
  return '北京'
}

/** Primary city is C001, the noise city is C002, other scope cities follow. Matches the single-city layout. */
function cityCatalog(primary, scope, extras = []) {
  const members = []
  for (const name of [primary, ...scope, ...extras]) {
    if (name && !members.includes(name)) members.push(name)
  }
  const foreign = foreignCityName(members)
  const names = [primary, foreign, ...members.filter(name => name !== primary)]
  const idOf = new Map(names.map((name, index) => [name, `C${pad(index + 1, 3)}`]))
  return {
    foreign,
    idOf,
    rows: names.map(name => ({ 城市ID: idOf.get(name), 城市名称: name })),
  }
}

function catalogFromTruth(truth, period) {
  const primary = cityOf(truth)
  const scope = scopeCities(primary, period)
  return cityCatalog(primary, scope, truth.stations.map(station => stationOwnCity(station, primary)))
}

export function generateTruth(opts = {}) {
  const city = opts.city ?? '广州'
  const period = opts.period ?? '2026-10'
  const stationCount = opts.stations ?? 60
  const seed = (opts.seed ?? 20261018) >>> 0
  if (!city) throw new Error('city is required')
  if (!Number.isInteger(stationCount) || stationCount < 0) throw new Error('stations must be a non-negative integer')
  parsePeriod(period)
  const sample = loadSample()
  const templates = sample.stations
  if (!templates?.length) throw new Error('sample city has no stations')
  const rng = mulberry32(seed)
  const bounds = periodBounds(period)
  const stations = []
  for (let i = 0; i < stationCount; i++) {
    const template = templates[i % templates.length]
    const isNew = (template.facts?.newStationDays ?? 0) > 0
    if (isNew && template.facts.newStationDays > bounds.dim) {
      throw new Error(`newStationDays ${template.facts.newStationDays} exceeds ${period}`)
    }
    const dates = isNew ? monthDates(period).slice(-template.facts.newStationDays) : monthDates(period)
    const measures = buildMeasures(template.measures, rng)
    const days = buildDays(measures, dates, isNew, rng)
    const group = { ...template.group, 排名区域: withCity(template.group['排名区域'], city) }
    const station = {
      id: `G${pad(i + 1, 3)}`,
      name: `${template.name.slice(0, 2)}${pad(i + 1, 3)}站`,
      group,
      measures,
      params: structuredClone(template.params),
      days,
    }
    station.facts = isNew
      ? { newStationDays: template.facts.newStationDays, newStationFirstDate: dates[0] }
      : {}
    stations.push(station)
  }
  if (stations.length && !stations.some(s => s.group['站点类型'] === '非A类项目覆盖站点')) {
    stations[stations.length - 1].group['站点类型'] = '非A类项目覆盖站点'
  }
  adaptCityProfile(stations, { city, period, seed })
  if (opts.previous) stampPreviousFrom(stations, opts.previous)
  else stampPrevious(stations, seed)
  return {
    versionId: `synthetic-${city}-${period}`,
    facts: {
      note: `合成数据：${city} ${period}，${stationCount} 个站点；由确定性生成器构造，不是真实经营数据`,
      city,
      period,
      seed,
    },
    stations,
  }
}

function emptyRows() {
  return Object.fromEntries(Object.keys(SCHEMA).map(name => [name, []]))
}

function seriesFromDays(station, id, n, rng, caps) {
  if (Object.prototype.hasOwnProperty.call(station.days[0].measures, id)) {
    return station.days.map(day => day.measures[id])
  }
  return caps ? splitCapped(station.measures[id], caps, rng) : splitInt(station.measures[id], n, rng)
}

function buildStationDaily(station, seed) {
  const dates = station.days.map(day => day.date)
  const n = dates.length
  if (!n) throw new Error(`${station.id} has no days`)
  const rng = mulberry32(hashSeed(`split|${seed}|${station.id}`))
  const pushed = station.days.map(day => day.measures.pushed_delivery_orders)
  const cancel = station.days.map(day => day.measures.delivery_reason_cancel_orders)
  const late = seriesFromDays(station, 'late_delivery_orders', n, rng, pushed)
  const fakeNotLate = seriesFromDays(station, 'fake_orders_not_late', n, rng)
  let tiers
  if (Object.prototype.hasOwnProperty.call(station.days[0].measures, TIER_IDS[0])) {
    tiers = TIER_IDS.map(id => station.days.map(day => day.measures[id]))
  } else {
    tiers = []
    let room = late.slice()
    for (const id of TIER_IDS) {
      const series = splitCapped(station.measures[id], room, rng)
      tiers.push(series)
      room = room.map((left, i) => left - series[i])
    }
  }
  const free = id => {
    const series = splitInt(station.measures[id], n, rng)
    assertSum(series, station.measures[id], `${station.id} ${id}`)
    return series
  }
  assertSum(late, station.measures.late_delivery_orders, `${station.id} late`)
  assertSum(fakeNotLate, station.measures.fake_orders_not_late, `${station.id} fake`)
  TIER_IDS.forEach((id, index) => assertSum(tiers[index], station.measures[id], `${station.id} ${id}`))
  const fakeSupp = free('fake_supplement_orders')
  const fakeClick = free('fake_click_delivered_orders')
  const brush = free('brush_orders')
  const completed = free('completed_delivery_orders')
  const estimated = free('estimated_orders')
  const aCompleted = free('a_rider_completed_orders')
  const aAttend = free('a_rider_attendance_person_days')
  const stationCompleted = free('station_completed_orders')
  const red = free('red_light_passes')
  const signalized = free('signalized_intersection_passes')
  const wrong = free('wrong_way_distance')
  const travel = free('travel_distance')
  const speeding = free('speeding_intersection_passes')
  const intersections = free('intersection_passes')
  const helmetQ = free('helmet_qualified_riders')
  const helmetS = free('helmet_sampled_riders')
  const mainEffort = free('main_effort_complaint_tickets')
  const behavior = free('behavior_complaint_orders')
  const complaints = free('complaint_orders')
  const salary = free('invalid_salary_closes')
  // 4.17 counts invalid salary closes on days 1-28 of the first month (decision salary-ticket-period): the truth
  // stays inside the window, and tickets after the 28th are the ones a whole-month sum would wrongly count
  const inWindow = dates.map(date => Number(date.slice(8)) <= SALARY_CUTOFF_DAY)
  const lastIn = inWindow.lastIndexOf(true)
  if (lastIn >= 0) {
    const lateRng = mulberry32(hashSeed(`salary-after-cutoff|${seed}|${station.id}`))
    for (let i = 0; i < n; i++) {
      if (inWindow[i]) continue
      salary[lastIn] += salary[i]
      salary[i] = Math.floor(lateRng() * 3)
    }
  }
  const recruits = free('new_customer_orders')
  const cents21 = Math.round(station.measures.duration_2_1km_minutes * 100)
  const centsAll = Math.round(station.measures.duration_all_minutes * 100)
  return dates.map((date, i) => ({
    date,
    orders: {
      推配单量: pushed[i],
      超时单量: late[i],
      未计入超时虚假单量: fakeNotLate[i],
      超时8至30分钟单量: tiers[0][i],
      超时30至60分钟单量: tiers[1][i],
      超时60分钟以上单量: tiers[2][i],
      虚假补时单量: fakeSupp[i],
      虚假点送达单量: fakeClick[i],
      刷单量: brush[i],
      配送完成单量: completed[i],
      配送原因取消单量: cancel[i],
      预估单量: estimated[i],
    },
    duration: {
      二点一公里以内单均配送时长_分子: (cents21 * pushed[i]) / 100,
      二点一公里以内单均配送时长_分母: pushed[i],
      全距离段单均配送时长_分子: (centsAll * pushed[i]) / 100,
      全距离段单均配送时长_分母: pushed[i],
    },
    rate: pushed[i] > 0 ? Number((1 - late[i] / pushed[i]).toFixed(4)) : 0,
    attendance: {
      A类骑手完成单量: aCompleted[i],
      A类骑手出勤人天: aAttend[i],
      站点总完单: stationCompleted[i],
    },
    safety: {
      闯红灯通过路口次数: red[i],
      通过有灯路口次数: signalized[i],
      逆行距离米: wrong[i],
      行驶距离米: travel[i],
      路口超速次数: speeding[i],
      通过路口次数: intersections[i],
    },
    helmet: {
      合格骑手数: helmetQ[i],
      采集骑手数: helmetS[i],
    },
    complaint: {
      主做功工单量: mainEffort[i],
      行为类客诉单量: behavior[i],
      客诉单量: complaints[i],
      薪资工单无效关单次数: salary[i],
    },
    acquire: { 蓄客新客下单量: recruits[i] },
  }))
}

function pushDaily(rows, table, sid, date, fields) {
  rows[table].push({ 日期: date, 站点ID: sid, ...fields })
}

function appendStationDaily(rows, sid, daily) {
  for (const day of daily) {
    pushDaily(rows, 'report_灯塔_订单_站点', sid, day.date, day.orders)
    pushDaily(rows, 'report_配送时长考核', sid, day.date, day.duration)
    pushDaily(rows, 'report_核心数据', sid, day.date, { 配送准时率: day.rate })
    pushDaily(rows, 'report_骑手出勤', sid, day.date, day.attendance)
    pushDaily(rows, 'report_安全驾驶', sid, day.date, day.safety)
    pushDaily(rows, 'report_护航头盔', sid, day.date, day.helmet)
    pushDaily(rows, 'report_客诉工单', sid, day.date, day.complaint)
    pushDaily(rows, 'report_蓄客', sid, day.date, day.acquire)
  }
}

function param(station, rule, key) {
  const value = station.params?.[rule]?.[key]
  if (value == null) throw new Error(`missing param ${station.id} ${rule}.${key}`)
  return value
}

function rate(num, den) {
  if (!den) return null
  return round4(num / den)
}

function appendMonthly(rows, station, period) {
  const m = station.measures
  rows.report_kpi考核目标.push({
    月份: period,
    站点ID: station.id,
    短距离段单均配送时长目标: param(station, 'score_delivery_duration_2_1km', 'X'),
    全距离段单均配送时长目标: param(station, 'score_delivery_duration_all', 'X'),
    主做功客诉X: param(station, 'score_main_effort_complaint_rate', 'X'),
    主做功客诉Y: param(station, 'score_main_effort_complaint_rate', 'Y'),
    主做功客诉Z: param(station, 'score_main_effort_complaint_rate', 'Z'),
    A类骑手完单占比目标: param(station, 'score_a_rider_order_share', 'A'),
    A类骑手人效目标: param(station, 'score_a_rider_efficiency', 'X'),
  })
  rows.report_骑手月度.push({
    月份: period,
    站点ID: station.id,
    有效排班骑手数: m.effective_scheduled_riders,
    有排班骑手数: m.scheduled_riders,
    有排班且考勤正常骑手数: m.normal_attendance_riders,
    站点20单骑手数: m.riders_with_20_orders,
    实际需求人数: m.actual_demand_headcount,
    站点安全人效: m.station_safety_efficiency,
    路区拉新人数: m.road_area_recruits,
  })
  rows.report_站点月度汇总.push({
    月份: period,
    站点ID: station.id,
    配送准时率: rate(m.pushed_delivery_orders - m.late_delivery_orders, m.pushed_delivery_orders),
    配送超时率: rate(m.late_delivery_orders, m.pushed_delivery_orders),
    二点一公里单均配送时长: round4(m.duration_2_1km_minutes),
    全距离单均配送时长: round4(m.duration_all_minutes),
    主做功客诉率: rate(m.main_effort_complaint_tickets, m.completed_delivery_orders),
    头盔合格率: rate(m.helmet_qualified_riders, m.helmet_sampled_riders),
  })
}

function boundaryFields(table) {
  const fields = {}
  for (const [name] of SCHEMA[table].columns) {
    if (name === '日期' || name === '站点ID') continue
    if (name.endsWith('分母')) fields[name] = 1
    else if (name === '配送准时率') fields[name] = 0.5
    // last month's 29th-31st belong to the 4.17 window after the first month, so the boundary row carries no tickets
    else if (name === '薪资工单无效关单次数') fields[name] = 0
    else fields[name] = BOUNDARY_INT
  }
  return fields
}

function appendBoundary(rows, sid, prevLast, nextFirst, skipPrev = []) {
  const skip = new Set(skipPrev)
  for (const [table, spec] of Object.entries(SCHEMA)) {
    if (!spec.daily) continue
    const fields = boundaryFields(table)
    if (!skip.has(table)) pushDaily(rows, table, sid, prevLast, fields)
    pushDaily(rows, table, sid, nextFirst, fields)
  }
}

/** Safety rows of an earlier month (`m`: last month's or the month before last's measures) over `dates`. */
function appendPreviousDaily(rows, station, dates, seed, m, tag) {
  if (!m) return
  const rng = mulberry32(hashSeed(`${tag}|${seed}|${station.id}`))
  const series = {}
  for (const id of PREVIOUS_MEASURE_IDS) {
    const total = m[id]
    if (!Number.isInteger(total) || total < 0) throw new Error(`${station.id} previous.measures.${id} must be a non-negative integer`)
    series[id] = splitInt(total, dates.length, rng)
    assertSum(series[id], total, `${station.id} previous ${id}`)
  }
  for (let i = 0; i < dates.length; i++) {
    pushDaily(rows, 'report_安全驾驶', station.id, dates[i], {
      闯红灯通过路口次数: series.red_light_passes[i],
      通过有灯路口次数: series.signalized_intersection_passes[i],
      逆行距离米: series.wrong_way_distance[i],
      行驶距离米: series.travel_distance[i],
      路口超速次数: series.speeding_intersection_passes[i],
      通过路口次数: series.intersection_passes[i],
    })
    pushDaily(rows, 'report_护航头盔', station.id, dates[i], {
      合格骑手数: series.helmet_qualified_riders[i],
      采集骑手数: series.helmet_sampled_riders[i],
    })
  }
}

function appendPreviousGrade(rows, station, prevPeriod) {
  const grade = station.facts?.previousGrade
  if (typeof grade !== 'string' || !grade) return
  rows.report_站点月度评级.push({ 月份: prevPeriod, 站点ID: station.id, 评级: grade })
}

function noiseFields(date) {
  const pushed = 100
  const late = 5
  return {
    date,
    orders: {
      推配单量: pushed,
      超时单量: late,
      未计入超时虚假单量: 0,
      超时8至30分钟单量: 2,
      超时30至60分钟单量: 1,
      超时60分钟以上单量: 0,
      虚假补时单量: 1,
      虚假点送达单量: 1,
      刷单量: 0,
      配送完成单量: 90,
      配送原因取消单量: 1,
      预估单量: 110,
    },
    duration: {
      二点一公里以内单均配送时长_分子: 21 * pushed,
      二点一公里以内单均配送时长_分母: pushed,
      全距离段单均配送时长_分子: 26 * pushed,
      全距离段单均配送时长_分母: pushed,
    },
    rate: Number((1 - late / pushed).toFixed(4)),
    attendance: { A类骑手完成单量: 40, A类骑手出勤人天: 8, 站点总完单: 90 },
    safety: {
      闯红灯通过路口次数: 1,
      通过有灯路口次数: 20,
      逆行距离米: 30,
      行驶距离米: 800,
      路口超速次数: 1,
      通过路口次数: 20,
    },
    helmet: { 合格骑手数: 7, 采集骑手数: 8 },
    complaint: { 主做功工单量: 1, 行为类客诉单量: 0, 客诉单量: 1, 薪资工单无效关单次数: 0 },
    acquire: { 蓄客新客下单量: 3 },
  }
}

function appendNoiseMonth(rows, sid, dates) {
  appendStationDaily(rows, sid, dates.map(noiseFields))
}

function inMonth(date, monthStart, nextFirst) {
  return date >= monthStart && date < nextFirst
}

function injectZeroRates(rateRows, rng, monthStart, nextFirst) {
  const byStation = new Map()
  for (const row of rateRows) {
    if (!inMonth(row.日期, monthStart, nextFirst)) continue
    if (!byStation.has(row.站点ID)) byStation.set(row.站点ID, [])
    byStation.get(row.站点ID).push(row)
  }
  for (const monthRows of byStation.values()) {
    const count = Math.min(monthRows.length, 1 + Math.floor(rng() * 2))
    const picked = new Set()
    let guard = 0
    while (picked.size < count && guard < 20) {
      picked.add(Math.floor(rng() * monthRows.length))
      guard += 1
    }
    for (const index of picked) monthRows[index].配送准时率 = 0
  }
}

function injectNulls(rows, rng, monthStart, nextFirst) {
  for (const [table, columns] of Object.entries(NULLABLE)) {
    const byStation = new Map()
    for (const row of rows[table]) {
      if (!inMonth(row.日期, monthStart, nextFirst)) continue
      if (row.站点ID === DEACTIVATED_ID || row.站点ID === FOREIGN_ID) continue
      if (!byStation.has(row.站点ID)) byStation.set(row.站点ID, [])
      byStation.get(row.站点ID).push(row)
    }
    const stationIds = [...byStation.keys()].filter(id => byStation.get(id).length >= 2)
    if (!stationIds.length) continue
    const used = new Set()
    const attempts = Math.min(6, stationIds.length * columns.length)
    for (let i = 0; i < attempts; i++) {
      const sid = stationIds[Math.floor(rng() * stationIds.length)]
      const column = columns[i % columns.length]
      const key = `${sid}|${column}`
      if (used.has(key)) continue
      const monthRows = byStation.get(sid)
      const src = monthRows[Math.floor(rng() * monthRows.length)]
      let dst = monthRows[Math.floor(rng() * monthRows.length)]
      if (dst === src) dst = monthRows[(monthRows.indexOf(src) + 1) % monthRows.length]
      if (src[column] == null || dst[column] == null) continue
      dst[column] += src[column]
      src[column] = null
      used.add(key)
    }
  }
}

function cityOf(truth) {
  if (truth.facts?.city) return truth.facts.city
  const region = truth.stations?.[0]?.group?.['排名区域'] || ''
  const dash = region.indexOf('-')
  if (dash > 0) return region.slice(0, dash)
  throw new Error('cannot determine city from truth')
}

function buildRows(truth, period) {
  const bounds = periodBounds(period)
  for (const station of truth.stations) {
    for (const day of station.days) {
      if (day.date < bounds.monthStart || day.date >= bounds.nextFirst) {
        throw new Error(`${station.id} day ${day.date} is outside ${period}`)
      }
    }
  }
  const city = cityOf(truth)
  const catalog = catalogFromTruth(truth, period)
  const otherCity = catalog.foreign
  const seed = (truth.facts?.seed ?? 20261018) >>> 0
  const rows = emptyRows()
  rows.base_城市.push(...catalog.rows)
  for (const station of truth.stations) {
    const isNew = station.facts?.newStationDays != null
    const cityId = catalog.idOf.get(stationOwnCity(station, city))
    if (!cityId) throw new Error(`${station.id} has no city id`)
    rows.base_站点.push({
      站点ID: station.id,
      站点名称: station.name ?? station.id,
      城市ID: cityId,
      站点难度: station.group['站点难度'],
      新老城: station.group['新老城'],
      站点类型: station.group['站点类型'],
      排名区域: station.group['排名区域'],
      开站时间: isNew ? station.days[0].date : '2019-01-01',
      停用时间: null,
    })
    appendStationDaily(rows, station.id, buildStationDaily(station, seed))
    appendMonthly(rows, station, period)
    appendPreviousDaily(rows, station, bounds.previous.dates, seed, station.previous?.measures, 'prev-split')
    appendPreviousDaily(rows, station, previousMonth(bounds.previous.period).dates, seed, station.previous?.previous?.measures, 'prev2-split')
    appendPreviousGrade(rows, station, bounds.previous.period)
    appendBoundary(rows, station.id, bounds.prevLast, bounds.nextFirst, PREVIOUS_DAILY_TABLES)
  }
  rows.base_站点.push(
    {
      站点ID: DEACTIVATED_ID,
      站点名称: '已停用站',
      城市ID: 'C001',
      站点难度: 'C',
      新老城: '老城',
      站点类型: 'A类站点',
      排名区域: `${city}-C`,
      开站时间: '2018-01-01',
      停用时间: bounds.deactivatedOn,
    },
    {
      站点ID: FOREIGN_ID,
      站点名称: '外城站',
      城市ID: 'C002',
      站点难度: 'B',
      新老城: '新城',
      站点类型: 'A类站点',
      排名区域: `${otherCity}-B`,
      开站时间: '2021-04-01',
      停用时间: null,
    },
  )
  const dates = monthDates(period)
  for (const sid of [DEACTIVATED_ID, FOREIGN_ID]) {
    appendNoiseMonth(rows, sid, dates)
    appendBoundary(rows, sid, bounds.prevLast, bounds.nextFirst)
  }
  injectZeroRates(rows.report_核心数据, mulberry32(hashSeed(`zero|${seed}|${period}`)), bounds.monthStart, bounds.nextFirst)
  injectNulls(rows, mulberry32(hashSeed(`null|${seed}|${period}`)), bounds.monthStart, bounds.nextFirst)
  return rows
}

function createTable(db, name, spec) {
  const defs = spec.columns.map(([col, type]) => `${quote(col)} ${type}`).join(', ')
  const unique = spec.unique?.length ? `, UNIQUE(${spec.unique.map(quote).join(', ')})` : ''
  db.exec(`CREATE TABLE ${quote(name)} (${defs}${unique})`)
}

function insertAll(db, name, spec, tableRows) {
  if (!tableRows.length) return
  const names = spec.columns.map(([col]) => col)
  const sql = `INSERT INTO ${quote(name)} (${names.map(quote).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
  const stmt = db.prepare(sql)
  for (const row of tableRows) stmt.run(...names.map(col => (row[col] === undefined ? null : row[col])))
}

export function writeWarehouse(truth, dbPath, opts = {}) {
  const period = opts.period ?? truth.facts?.period
  if (!period) throw new Error('writeWarehouse requires period')
  if (!truth?.stations) throw new Error('truth.stations is required')
  const rows = buildRows(truth, period)
  mkdirSync(dirname(resolve(dbPath)), { recursive: true })
  if (existsSync(dbPath)) unlinkSync(dbPath)
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('BEGIN')
    for (const [name, spec] of Object.entries(SCHEMA)) {
      createTable(db, name, spec)
      insertAll(db, name, spec, rows[name])
    }
    db.exec('COMMIT')
    const tables = {}
    for (const name of Object.keys(SCHEMA)) {
      tables[name] = db.prepare(`SELECT COUNT(*) AS n FROM ${quote(name)}`).get().n
    }
    return { tables }
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw err
  } finally {
    db.close()
  }
}

export function generateWarehouse(dbPath, opts = {}) {
  const truth = generateTruth(opts)
  const { tables } = writeWarehouse(truth, dbPath, { period: opts.period ?? '2026-10' })
  return { truth, tables }
}

function parseArgs(argv) {
  const positional = []
  const opts = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    if (eq !== -1) {
      opts[arg.slice(2, eq)] = arg.slice(eq + 1)
      continue
    }
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next == null || next.startsWith('--')) opts[key] = 'true'
    else {
      opts[key] = next
      i += 1
    }
  }
  return { positional, opts }
}

function asInt(value, label) {
  if (value == null) return undefined
  if (!/^-?\d+$/.test(value)) throw new Error(`${label} must be an integer`)
  return Number(value)
}

function main(argv) {
  const { positional, opts } = parseArgs(argv)
  const dir = positional[0]
  if (!dir) {
    console.error('用法: node scripts/synthetic/warehouse.mjs <输出目录> [--city 广州] [--period 2026-10] [--stations 60] [--seed N]')
    process.exit(1)
  }
  const city = opts.city ?? '广州'
  const period = opts.period ?? '2026-10'
  const stations = asInt(opts.stations, 'stations') ?? 60
  const seed = asInt(opts.seed, 'seed') ?? 20261018
  mkdirSync(dir, { recursive: true })
  const dbPath = join(dir, 'warehouse.db')
  const truthPath = join(dir, 'truth.json')
  const { truth, tables } = generateWarehouse(dbPath, { city, period, stations, seed })
  writeFileSync(truthPath, `${JSON.stringify(truth, null, 2)}\n`)
  console.log(JSON.stringify({ dbPath, truthPath, tables }, null, 2))
}

function invokedDirectly() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href
  } catch {
    return false
  }
}

if (invokedDirectly()) main(process.argv.slice(2))
