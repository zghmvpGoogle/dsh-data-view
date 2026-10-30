// 对抗式合成数仓 v2 生成器（Phase 3.3，合成数据；pi 后端岗写，Claude 验收）。只认广州的真值（站点编码 G0xx、城市 GZ）。
// 数据完全来自真值（warehouse-v2-truth.mjs 的 regionsApart）；本文件只把真值“翻译”成难取数的库结构：代理键、编码字段、
// 长表、单位陷阱、重复行与修正版、期间外行、改名、停用、外城站点、空值、统计窗口。answers 是每个度量的标准取数 SQL 和脏数据清单。
// 只用 Node 22 内置模块。
import { rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

// ---------- 确定性随机数 ----------
function mulberry32(a) {
  return function next() {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ---------- 维表编码 ----------
const DIFF_CODE = { A: '1', B: '2', C: '3', D: '4' }
const URBAN_CODE = { 老城: '0', 新城: '1' }
const STTYPE_CODE = { A类站点: 'A', '非A类项目覆盖站点': 'N' }
const GRADE_CODE = { 优秀: '1', 良好: '2', 合格: '3', 极差: '4' }

// ---------- 度量 -> (表, 列) ----------
// A 表：配送/单量宽表；列名故意用缩写
const A_COLS = {
  pushed_delivery_orders: 'push_ord_qty',
  late_delivery_orders: 'late_ord_qty',
  severe_late_8_30_orders: 'late_8_30_qty',
  severe_late_30_60_orders: 'late_30_60_qty',
  severe_late_60_orders: 'late_60_qty',
  fake_supplement_orders: 'fake_supp_qty',
  fake_click_delivered_orders: 'fake_clk_qty',
  brush_orders: 'brush_qty',
  duration_2_1km_minutes: 'rcp_2k1_sec', // 秒
  completed_delivery_orders: 'cmpl_ord_qty',
  a_rider_completed_orders: 'a_rd_cmpl_qty',
  station_completed_orders: 'st_cmpl_qty',
  delivery_reason_cancel_orders: 'cancel_ord_qty',
  fake_orders_not_late: 'fake_not_late_qty',
}

// B 表：安全宽表
const B_COLS = {
  red_light_passes: 'rl_times',
  signalized_intersection_passes: 'sig_itx_times',
  wrong_way_distance: 'wrong_way_m',
  travel_distance: 'travel_km', // 公里
  speeding_intersection_passes: 'spd_itx_times',
  intersection_passes: 'itx_times',
  helmet_qualified_riders: 'hlm_ok_rd',
  helmet_sampled_riders: 'hlm_smp_rd',
}

// C 表：运营宽表
const C_COLS = {
  effective_scheduled_riders: 'eff_sch_rd',
  estimated_orders: 'est_ord_qty',
  station_safety_efficiency: 'safe_eff_pct', // 百分数
  normal_attendance_riders: 'norm_att_rd',
  scheduled_riders: 'sch_rd',
  duration_all_minutes: 'rcp_all_min',
}

// 长表（指标代码 + 指标值）
const LONG_CODES = {
  main_effort_complaint_tickets: 'MEF_CM',
  behavior_complaint_orders: 'BEH_CS',
  road_area_recruits: 'RD_NEW',
  new_customer_orders: 'NEW_CUST',
  complaint_orders: 'CS_ORD',
  riders_with_20_orders: 'RD20',
  actual_demand_headcount: 'DEM_HC',
}

// 逐日表指标代码
const DAILY_CODES = {
  pushed_delivery_orders: 'push_ord_qty',
  late_delivery_orders: 'late_ord_qty',
  severe_late_8_30_orders: 'late_8_30_qty',
  severe_late_30_60_orders: 'late_30_60_qty',
  severe_late_60_orders: 'late_60_qty',
  fake_orders_not_late: 'fake_not_late_qty',
  delivery_reason_cancel_orders: 'cancel_ord_qty',
}

const INSTALL_COLS = {
  dwd_station_delivery_mth: A_COLS,
  dws_station_safety_mth: B_COLS,
  dws_station_ops_mth: C_COLS,
}

// ---------- 小工具 ----------
const pad2 = n => String(n).padStart(2, '0')
const lastDayOfMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate()
const prevPeriodOf = period => {
  const [y, m] = period.split('-').map(Number)
  const pm = m === 1 ? 12 : m - 1
  const py = m === 1 ? y - 1 : y
  return `${py}-${pad2(pm)}`
}
const nextPeriodOf = period => {
  const [y, m] = period.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${pad2(m + 1)}`
}
const splitInt = (total, days) => {
  const base = Math.floor(total / days)
  const rem = total - base * days
  return Array.from({ length: days }, (_, i) => base + (i < rem ? 1 : 0))
}

// ---------- 答案 SQL ----------
const WIDE_SQL = (table, expr) => `SELECT s.station_cd AS key, ${expr} AS value
FROM ${table} f
JOIN dim_station s ON s.station_sk = f.station_sk AND s.is_current = 1
JOIN dim_city c ON c.city_sk = f.city_sk
WHERE c.city_name = {city} AND f.stat_mth = {period} AND s.status_cd = 1`

const LONG_SQL = code => `SELECT s.station_cd AS key, l.kpi_val AS value
FROM dws_station_kpi_long l
JOIN dim_station s ON s.station_sk = l.station_sk AND s.is_current = 1
JOIN dim_city c ON c.city_sk = l.city_sk
WHERE c.city_name = {city} AND l.stat_mth = {period} AND l.kpi_cd = '${code}' AND s.status_cd = 1`

const DAILY_SQL = code => `SELECT DISTINCT s.station_cd AS key, d.biz_dt AS date, d.kpi_val AS value
FROM dwd_station_daily_kpi d
JOIN dim_station s ON s.station_sk = d.station_sk AND s.is_current = 1
JOIN dim_city c ON c.city_sk = d.city_sk
WHERE c.city_name = {city} AND d.biz_dt BETWEEN {from} AND {to} AND d.kpi_cd = '${code}' AND s.status_cd = 1
  AND d.load_seq = (SELECT MAX(d2.load_seq) FROM dwd_station_daily_kpi d2
                    WHERE d2.station_sk = d.station_sk AND d2.biz_dt = d.biz_dt AND d2.kpi_cd = d.kpi_cd)`

const ATT_SQL = `SELECT s.station_cd AS key, SUM(a.att_pd) AS value
FROM dwd_station_att_daily a
JOIN dim_station s ON s.station_sk = a.station_sk AND s.is_current = 1
JOIN dim_city c ON c.city_sk = a.city_sk
WHERE c.city_name = {city} AND a.biz_dt BETWEEN {from} AND {to} AND s.status_cd = 1
GROUP BY s.station_sk`

const SALARY_SQL = `SELECT s.station_cd AS key, COUNT(t.ticket_id) AS value
FROM dim_station s
JOIN dim_city c ON c.city_sk = s.city_sk
LEFT JOIN dwd_station_salary_ticket t
  ON t.station_sk = s.station_sk AND t.is_valid_close = 1 AND t.close_dt BETWEEN {from} AND {to}
WHERE c.city_name = {city} AND s.is_current = 1 AND s.status_cd = 1
GROUP BY s.station_sk`

const ENTITY_SQL = `SELECT s.station_cd AS key, s.station_nm AS name,
  cd.code_name AS "站点难度", cu.code_name AS "新老城",
  ct.code_name AS "站点类型", cr.code_name AS "排名区域",
  s.open_dt AS opened
FROM dim_station s
JOIN dim_city c ON c.city_sk = s.city_sk
JOIN dim_code cd ON cd.code_type = 'diffculty' AND cd.code_val = s.dffclt_cd
JOIN dim_code cu ON cu.code_type = 'urban' AND cu.code_val = s.urban_cd
JOIN dim_code ct ON ct.code_type = 'st_type' AND ct.code_val = s.st_typ_cd
JOIN dim_code cr ON cr.code_type = 'rank_area' AND cr.code_val = s.rank_area_cd
WHERE c.city_name = {city} AND s.is_current = 1 AND s.status_cd = 1`

const PARAM_SQL = (rule, param) => `SELECT s.station_cd AS key, t.param_val AS value
FROM dws_station_score_target t
JOIN dim_station s ON s.station_sk = t.station_sk AND s.is_current = 1
JOIN dim_city c ON c.city_sk = t.city_sk
WHERE c.city_name = {city} AND t.stat_mth = {period} AND t.rule_cd = '${rule}' AND t.param_cd = '${param}' AND s.status_cd = 1`

const GRADE_SQL = `SELECT s.station_cd AS key, cd.code_name AS value
FROM dws_station_rating_mth r
JOIN dim_station s ON s.station_sk = r.station_sk AND s.is_current = 1
JOIN dim_city c ON c.city_sk = r.city_sk
JOIN dim_code cd ON cd.code_type = 'grade' AND cd.code_val = r.grade_cd
WHERE c.city_name = {city} AND r.stat_mth = {period}`

// ---------- 主函数 ----------
export function writeWarehouseV2(truth, dbPath, opts = {}) {
  const period = opts.period ?? truth.facts?.period ?? '2026-10'
  const seed = opts.seed ?? truth.facts?.seed ?? 7
  const rnd = mulberry32(seed >>> 0)

  const cityName = truth.facts?.city ?? '广州'
  const prevPeriod = prevPeriodOf(period)
  const nextPeriod = nextPeriodOf(period)
  const dimCity = [
    { sk: 1, cd: 'GZ', nm: cityName },
    { sk: 2, cd: 'SZ', nm: '深圳' },
  ]

  rmSync(dbPath, { force: true })
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = OFF')
  db.exec('PRAGMA synchronous = OFF')
  db.exec(`
    CREATE TABLE dim_city (
      city_sk INTEGER PRIMARY KEY,
      city_cd TEXT NOT NULL,
      city_name TEXT NOT NULL
    );
    CREATE TABLE dim_code (
      code_type TEXT NOT NULL,
      code_val TEXT NOT NULL,
      code_name TEXT NOT NULL,
      sort_no INTEGER,
      PRIMARY KEY (code_type, code_val)
    );
    CREATE TABLE dim_station (
      station_sk INTEGER PRIMARY KEY,
      station_cd TEXT NOT NULL,
      station_nm TEXT NOT NULL,
      city_sk INTEGER NOT NULL,
      dffclt_cd TEXT NOT NULL,
      urban_cd TEXT NOT NULL,
      st_typ_cd TEXT NOT NULL,
      rank_area_cd TEXT NOT NULL,
      open_dt TEXT,
      status_cd INTEGER NOT NULL,
      valid_from TEXT,
      valid_to TEXT,
      is_current INTEGER NOT NULL
    );
    CREATE TABLE dwd_station_delivery_mth (
      station_sk INTEGER NOT NULL,
      city_sk INTEGER NOT NULL,
      stat_mth TEXT NOT NULL,
      push_ord_qty INTEGER,
      late_ord_qty INTEGER,
      late_8_30_qty INTEGER,
      late_30_60_qty INTEGER,
      late_60_qty INTEGER,
      fake_supp_qty INTEGER,
      fake_clk_qty INTEGER,
      brush_qty INTEGER,
      cmpl_ord_qty INTEGER,
      a_rd_cmpl_qty INTEGER,
      st_cmpl_qty INTEGER,
      cancel_ord_qty INTEGER,
      fake_not_late_qty INTEGER,
      rcp_2k1_sec REAL,
      PRIMARY KEY (station_sk, stat_mth)
    );
    CREATE TABLE dws_station_safety_mth (
      station_sk INTEGER NOT NULL,
      city_sk INTEGER NOT NULL,
      stat_mth TEXT NOT NULL,
      rl_times INTEGER,
      sig_itx_times INTEGER,
      wrong_way_m INTEGER,
      travel_km REAL,
      spd_itx_times INTEGER,
      itx_times INTEGER,
      hlm_ok_rd INTEGER,
      hlm_smp_rd INTEGER,
      PRIMARY KEY (station_sk, stat_mth)
    );
    CREATE TABLE dws_station_ops_mth (
      station_sk INTEGER NOT NULL,
      city_sk INTEGER NOT NULL,
      stat_mth TEXT NOT NULL,
      eff_sch_rd INTEGER,
      est_ord_qty INTEGER,
      safe_eff_pct REAL,
      norm_att_rd INTEGER,
      sch_rd INTEGER,
      rcp_all_min REAL,
      PRIMARY KEY (station_sk, stat_mth)
    );
    CREATE TABLE dws_station_kpi_long (
      station_sk INTEGER NOT NULL,
      city_sk INTEGER NOT NULL,
      stat_mth TEXT NOT NULL,
      kpi_cd TEXT NOT NULL,
      kpi_val REAL,
      PRIMARY KEY (station_sk, stat_mth, kpi_cd)
    );
    -- 故意不设唯一约束：允许整行重复入库
    CREATE TABLE dwd_station_daily_kpi (
      station_sk INTEGER NOT NULL,
      city_sk INTEGER NOT NULL,
      biz_dt TEXT NOT NULL,
      kpi_cd TEXT NOT NULL,
      kpi_val INTEGER,
      load_seq INTEGER NOT NULL,
      upd_ts TEXT,
      src_batch TEXT
    );
    CREATE TABLE dwd_station_att_daily (
      station_sk INTEGER NOT NULL,
      city_sk INTEGER NOT NULL,
      biz_dt TEXT NOT NULL,
      att_pd INTEGER,
      load_seq INTEGER NOT NULL,
      PRIMARY KEY (station_sk, biz_dt)
    );
    CREATE TABLE dwd_station_salary_ticket (
      ticket_id TEXT PRIMARY KEY,
      station_sk INTEGER NOT NULL,
      city_sk INTEGER NOT NULL,
      close_dt TEXT NOT NULL,
      close_type_cd TEXT,
      is_valid_close INTEGER NOT NULL,
      upd_ts TEXT
    );
    CREATE TABLE dws_station_score_target (
      station_sk INTEGER NOT NULL,
      city_sk INTEGER NOT NULL,
      stat_mth TEXT NOT NULL,
      rule_cd TEXT NOT NULL,
      param_cd TEXT NOT NULL,
      param_val REAL,
      PRIMARY KEY (station_sk, stat_mth, rule_cd, param_cd)
    );
    CREATE TABLE dws_station_rating_mth (
      station_sk INTEGER NOT NULL,
      city_sk INTEGER NOT NULL,
      stat_mth TEXT NOT NULL,
      grade_cd TEXT NOT NULL,
      PRIMARY KEY (station_sk, stat_mth)
    );
  `)

  db.exec('BEGIN')

  // 城市维
  const insCity = db.prepare('INSERT INTO dim_city VALUES (?, ?, ?)')
  for (const c of dimCity) insCity.run(c.sk, c.cd, c.nm)

  // 码表
  const insCode = db.prepare('INSERT INTO dim_code VALUES (?, ?, ?, ?)')
  const addCode = (type, val, name, sort) => insCode.run(type, val, name, sort)
  Object.entries(DIFF_CODE).forEach(([name, val], i) => addCode('diffculty', val, name, i))
  Object.entries(URBAN_CODE).forEach(([name, val], i) => addCode('urban', val, name, i))
  Object.entries(STTYPE_CODE).forEach(([name, val], i) => addCode('st_type', val, name, i))
  const rankLetters = [...new Set(truth.stations.map(s => s.group.排名区域.slice(-1)))].sort()
  rankLetters.forEach((l, i) => addCode('rank_area', l, `广州-${l}`, i))
  Object.entries(GRADE_CODE).forEach(([name, val], i) => addCode('grade', val, name, i))

  // 站点维：station_sk 是内部代理键，与站点编码无对应关系
  const insStation = db.prepare(
    'INSERT INTO dim_station VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
  const stationSk = new Map() // 站点编码 -> 事实表使用的当前代理键
  const citySkOf = new Map() // 站点编码 -> city_sk
  const extraStations = []

  const renameAt = 19 // G019 月中改名
  truth.stations.forEach((st, i) => {
    const sk = i + 1
    const diff = DIFF_CODE[st.group.站点难度]
    const urban = URBAN_CODE[st.group.新老城]
    const stType = STTYPE_CODE[st.group.站点类型]
    const rank = st.group.排名区域.slice(-1)
    const openDt =
      st.facts?.newStationFirstDate ??
      `${2016 + (i % 7)}-${pad2(1 + ((i * 5) % 12))}-${pad2(1 + ((i * 7) % 28))}`
    const row = [sk, st.id, st.name, 1, diff, urban, stType, rank, openDt, 1, '1900-01-01', '9999-12-31', 1]
    if (i + 1 === renameAt) {
      // 同名站的历史名称行：有效期到月中，is_current = 0
      const oldSk = 9000 + sk
      insStation.run(
        oldSk,
        st.id,
        st.name.replace(/站$/, '临时站'),
        1,
        diff,
        urban,
        stType,
        rank,
        openDt,
        1,
        '1900-01-01',
        `${period}-14`,
        0,
      )
      insStation.run(...row)
    } else {
      insStation.run(...row)
    }
    stationSk.set(st.id, sk)
    citySkOf.set(st.id, 1)
  })

  // 停用站（同城，有事实数据，但 status_cd = 0，不进本期名单）
  const deadSk = 10001
  insStation.run(deadSk, 'G061', '白云061站（已停用）', 1, '2', '0', 'A', 'A', '2018-06-01', 0, '1900-01-01', `${period}-09`, 1)
  extraStations.push({ sk: deadSk, city: 1, status: 0 })
  // 外城站（深圳，城市编码 2）
  const foreignSk = 10002
  insStation.run(foreignSk, 'SZ101', '福田101站', 2, '3', '1', 'A', 'B', '2020-01-01', 1, '1900-01-01', '9999-12-31', 1)
  extraStations.push({ sk: foreignSk, city: 2, status: 1 })

  // ---------- 月表写入 ----------
  const insA = db.prepare(`INSERT INTO dwd_station_delivery_mth VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const insB = db.prepare(`INSERT INTO dws_station_safety_mth VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const insC = db.prepare(`INSERT INTO dws_station_ops_mth VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const insLong = db.prepare(`INSERT INTO dws_station_kpi_long VALUES (?, ?, ?, ?, ?)`)
  const insTicket = db.prepare(`INSERT INTO dwd_station_salary_ticket VALUES (?, ?, ?, ?, ?, ?, ?)`)
  const insTarget = db.prepare(`INSERT INTO dws_station_score_target VALUES (?, ?, ?, ?, ?, ?)`)
  const insGrade = db.prepare(`INSERT INTO dws_station_rating_mth VALUES (?, ?, ?, ?)`)
  const insDaily = db.prepare(`INSERT INTO dwd_station_daily_kpi VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  const insAtt = db.prepare(`INSERT INTO dwd_station_att_daily VALUES (?, ?, ?, ?, ?)`)

  const insertA = (sk, city, mth, m, secConv = false) => {
    insA.run(
      sk,
      city,
      mth,
      m.pushed_delivery_orders,
      m.late_delivery_orders,
      m.severe_late_8_30_orders,
      m.severe_late_30_60_orders,
      m.severe_late_60_orders,
      m.fake_supplement_orders,
      m.fake_click_delivered_orders,
      m.brush_orders,
      m.completed_delivery_orders,
      m.a_rider_completed_orders,
      m.station_completed_orders,
      m.delivery_reason_cancel_orders,
      m.fake_orders_not_late,
      secConv ? m.duration_2_1km_minutes * 60 : m.duration_2_1km_minutes,
    )
  }
  const insertB = (sk, city, mth, m, km = false) => {
    insB.run(
      sk,
      city,
      mth,
      m.red_light_passes,
      m.signalized_intersection_passes,
      m.wrong_way_distance,
      km ? m.travel_distance / 1000 : m.travel_distance,
      m.speeding_intersection_passes,
      m.intersection_passes,
      m.helmet_qualified_riders,
      m.helmet_sampled_riders,
    )
  }
  const insertC = (sk, city, mth, m) => {
    insC.run(
      sk,
      city,
      mth,
      m.effective_scheduled_riders,
      m.estimated_orders,
      m.station_safety_efficiency * 100,
      m.normal_attendance_riders,
      m.scheduled_riders,
      m.duration_all_minutes,
    )
  }

  truth.stations.forEach((st, i) => {
    const sk = stationSk.get(st.id)
    insertA(sk, 1, period, st.measures, true)
    insertB(sk, 1, period, st.measures, true)
    insertC(sk, 1, period, st.measures)
    for (const [id, code] of Object.entries(LONG_CODES)) insLong.run(sk, 1, period, code, st.measures[id])

    // 上月安全度量：只有老站有
    if (st.previous?.measures) insertB(sk, 1, prevPeriod, st.previous.measures, true)

    // 灯塔参数
    for (const [rule, ps] of Object.entries(st.params ?? {})) {
      for (const [p, v] of Object.entries(ps)) insTarget.run(sk, 1, period, rule, p, v)
    }

    // 上月评级
    const g = st.facts?.previousGrade
    if (g) insGrade.run(sk, 1, prevPeriod, GRADE_CODE[g])

    // 薪资工单：真值窗口是 1—28 日
    const invalid = st.measures.invalid_salary_closes ?? 0
    for (let k = 0; k < invalid; k++) {
      const day = 1 + ((i * 3 + k * 7) % 28)
      insTicket.run(`T${st.id}-${k}`, sk, 1, `${period}-${pad2(day)}`, 'INVALID', 1, `${period}-${pad2(day)} 18:00:00`)
    }
    // 29—31 日也有关单行，但不是“无效关单”，不该计入
    for (let d = 29; d <= 31; d++) {
      if ((i + d) % 3 === 0) {
        insTicket.run(`T${st.id}-X${d}`, sk, 1, `${period}-${pad2(d)}`, 'NORMAL', 0, `${period}-${pad2(d)} 18:00:00`)
      }
    }
    // 上月月末与下月月初的关单行（期间外）
    if (i % 10 === 0) {
      insTicket.run(`T${st.id}-P`, sk, 1, `${prevPeriod}-28`, 'INVALID', 1, `${prevPeriod}-28 18:00:00`)
    }
    if (i % 10 === 5) {
      insTicket.run(`T${st.id}-N`, sk, 1, `${nextPeriod}-01`, 'INVALID', 1, 'late')
    }
  })

  // 停用站/外城站也放月表数据（会被 status_cd / city 过滤掉）
  const dummies = [
    { sk: deadSk, city: 1, name: '停机' },
    { sk: foreignSk, city: 2, name: '外城' },
  ]
  for (const d of dummies) {
    const m = truth.stations[0].measures
    insertA(d.sk, d.city, period, m, true)
    insertB(d.sk, d.city, period, m, true)
    insertC(d.sk, d.city, period, m)
    for (const [id, code] of Object.entries(LONG_CODES)) insLong.run(d.sk, d.city, period, code, m[id])
  }

  // 期间外的月行（上一月/下一月）
  insB.run(9101, 1, prevPeriodOf(prevPeriod), 1, 1, 100, 1.2, 1, 1, 10, 12)

  // ---------- 逐日表 ----------
  const dailyKpiRows = [] // {sk, city, date, code, val, stationId}
  truth.stations.forEach(st => {
    const sk = stationSk.get(st.id)
    for (const d of st.days ?? []) {
      for (const [id, val] of Object.entries(d.measures)) {
        if (val === undefined || val === null) continue
        const code = DAILY_CODES[id]
        if (code) dailyKpiRows.push({ sk, city: 1, date: d.date, code, val, stationId: st.id })
      }
    }
  })

  // 用 seed 决定哪些站放修正/重复（同一 seed 结果完全一致）
  const pickIds = (pool, n) => {
    const out = []
    while (out.length < n && out.length < pool.length) {
      const id = pool[Math.floor(rnd() * pool.length)]
      if (!out.includes(id)) out.push(id)
    }
    return out
  }
  const regularIds = truth.stations.filter(s => s.previous?.measures).map(s => s.id)
  const newIds = truth.stations.filter(s => s.facts?.newStationFirstDate).map(s => s.id)
  const correctionStations = [...pickIds(regularIds, 4), newIds[1] ?? newIds[0]]
  const duplicateStations = [...pickIds(regularIds, 4), newIds[0]]
  const corrDate = `${period}-08`
  const dupDates = ['04', '12', '19', '06', '23'].map(d => `${period}-${d}`)

  // 迟到修正：先入库一版错误值，再入库修正版（load_seq 更大）
  const correctionTargets = new Set([
    ...correctionStations.slice(0, 4).map(id => `${id}|${corrDate}|push_ord_qty`),
    `${correctionStations[4]}|${period}-24|late_8_30_qty`,
  ])
  // 整行重复入库（同批次重复）
  const duplicateTargets = new Set([
    ...duplicateStations.slice(0, 4).map((id, k) => `${id}|${dupDates[k]}|push_ord_qty`),
    `${duplicateStations[4]}|${dupDates[4]}|push_ord_qty`,
  ])

  for (const r of dailyKpiRows) {
    const key = `${r.stationId}|${r.date}|${r.code}`
    const ts = `${r.date} 02:00:00`
    if (correctionTargets.has(key)) {
      const wrong = r.val + 17
      insDaily.run(r.sk, r.city, r.date, r.code, wrong, 1, ts, 'b1')
      insDaily.run(r.sk, r.city, r.date, r.code, r.val, 2, `${r.date} 15:30:00`, 'b2')
    } else if (duplicateTargets.has(key)) {
      insDaily.run(r.sk, r.city, r.date, r.code, r.val, 1, ts, 'b1')
      insDaily.run(r.sk, r.city, r.date, r.code, r.val, 1, ts, 'b1')
    } else {
      insDaily.run(r.sk, r.city, r.date, r.code, r.val, 1, ts, 'b1')
    }
  }

  // 期间外的日行（上月末、下月初）
  insDaily.run(stationSk.get('G002'), 1, `${prevPeriod}-30`, 'push_ord_qty', 9999, 1, `${prevPeriod}-30 02:00:00`, 'b0')
  insDaily.run(stationSk.get('G002'), 1, `${nextPeriod}-01`, 'push_ord_qty', 8888, 1, `${nextPeriod}-01 02:00:00`, 'b0')
  insDaily.run(stationSk.get('G014'), 1, `${prevPeriod}-29`, 'cancel_ord_qty', 777, 1, `${prevPeriod}-29 02:00:00`, 'b0')
  insDaily.run(stationSk.get('G014'), 1, `${nextPeriod}-02`, 'late_ord_qty', 666, 1, `${nextPeriod}-02 02:00:00`, 'b0')

  // 停用站/外城站的逐日事实（有数据但不该进名单）
  insDaily.run(deadSk, 1, `${period}-10`, 'push_ord_qty', 321, 1, `${period}-10 02:00:00`, 'b1')
  insDaily.run(foreignSk, 2, `${period}-10`, 'push_ord_qty', 654, 1, `${period}-10 02:00:00`, 'b1')

  // ---------- 出勤人天：逐日有 NULL，量挪到同月另一天，月合计不变 ----------
  const monthDays = lastDayOfMonth(Number(period.slice(0, 4)), Number(period.slice(5, 7)))
  truth.stations.forEach(st => {
    const sk = stationSk.get(st.id)
    const startDay = st.facts?.newStationFirstDate ? Number(st.facts.newStationFirstDate.slice(8, 10)) : 1
    const days = monthDays - startDay + 1
    const values = splitInt(st.measures.a_rider_attendance_person_days, days)
    let maxIdx = 0
    for (let i = 1; i < values.length; i++) if (values[i] > values[maxIdx]) maxIdx = i
    const moved = values[maxIdx]
    let target = (maxIdx + 3) % values.length
    if (target === maxIdx) target = (target + 1) % values.length
    values[target] += moved
    values[maxIdx] = null
    values.forEach((v, i) => {
      const day = startDay + i
      insAtt.run(sk, 1, `${period}-${pad2(day)}`, v, 1)
    })
  })

  db.exec('COMMIT')

  // ---------- answers ----------
  const answers = {
    entity: { sql: ENTITY_SQL },
    measures: {},
    previous: {},
    params: {},
    facts: { previousGrade: { sql: GRADE_SQL, table: 'dws_station_rating_mth', column: 'grade_cd' } },
    daily: {},
    dirt: [],
  }

  for (const [id, col] of Object.entries(A_COLS)) {
    const expr = id === 'duration_2_1km_minutes' ? `f.${col} / 60.0` : `f.${col}`
    answers.measures[id] = {
      sql: WIDE_SQL('dwd_station_delivery_mth', expr),
      table: 'dwd_station_delivery_mth',
      column: col,
    }
  }
  for (const [id, col] of Object.entries(B_COLS)) {
    const expr = id === 'travel_distance' ? `f.${col} * 1000.0` : `f.${col}`
    answers.measures[id] = {
      sql: WIDE_SQL('dws_station_safety_mth', expr),
      table: 'dws_station_safety_mth',
      column: col,
    }
  }
  for (const [id, col] of Object.entries(C_COLS)) {
    const expr = id === 'station_safety_efficiency' ? `f.${col} / 100.0` : `f.${col}`
    answers.measures[id] = {
      sql: WIDE_SQL('dws_station_ops_mth', expr),
      table: 'dws_station_ops_mth',
      column: col,
    }
  }
  for (const [id, code] of Object.entries(LONG_CODES)) {
    answers.measures[id] = { sql: LONG_SQL(code), table: 'dws_station_kpi_long', column: 'kpi_val' }
  }
  answers.measures.a_rider_attendance_person_days = {
    sql: ATT_SQL,
    table: 'dwd_station_att_daily',
    column: 'att_pd',
  }
  answers.measures.invalid_salary_closes = {
    sql: SALARY_SQL,
    table: 'dwd_station_salary_ticket',
    column: 'is_valid_close',
  }

  for (const id of Object.keys(B_COLS)) answers.previous[id] = answers.measures[id]
  for (const [id, code] of Object.entries(DAILY_CODES)) answers.daily[id] = { sql: DAILY_SQL(code) }

  const paramKeys = new Set()
  for (const st of truth.stations) {
    for (const [rule, ps] of Object.entries(st.params ?? {})) {
      for (const p of Object.keys(ps)) paramKeys.add(`${rule}.${p}`)
    }
  }
  for (const key of [...paramKeys].sort()) {
    const idx = key.indexOf('.')
    const rule = key.slice(0, idx)
    const p = key.slice(idx + 1)
    answers.params[key] = {
      sql: PARAM_SQL(rule, p),
      table: 'dws_station_score_target',
      column: 'param_val',
    }
  }

  answers.dirt = [
    {
      kind: 'surrogate_key',
      table: 'dwd_station_delivery_mth',
      detail:
        '事实表只存内部整数 station_sk，没有任何站点编码；必须经 dim_station 关联出 station_cd，且代理键与编码无规律。',
    },
    {
      kind: 'coded_field',
      table: 'dim_station',
      detail:
        '站点难度(dffclt_cd=1/2/3/4)、新老城(urban_cd=0/1)、站点类型(st_typ_cd=A/N)、排名区域(rank_area_cd=A/B/C/D) 都是代码，要再用 dim_code(code_type,code_val) 翻译成中文；城市也存 city_sk。',
    },
    {
      kind: 'long_table',
      table: 'dws_station_kpi_long',
      detail:
        '7 个度量放在 kpi_cd + kpi_val 的窄表里：主做功工单、行为类客诉、路区拉新、蓄客新客、客诉单量、20 单骑手数、实际需求人数；取数必须按 kpi_cd 过滤再透视。',
    },
    {
      kind: 'unit_trap',
      table: 'dwd_station_delivery_mth',
      detail: 'rcp_2k1_sec 存的是秒（真值单位分钟），答案要 /60。',
    },
    {
      kind: 'unit_trap',
      table: 'dws_station_safety_mth',
      detail: 'travel_km 存的是公里（真值单位米），答案要 *1000；其余安全指标是原单位。',
    },
    {
      kind: 'unit_trap',
      table: 'dws_station_ops_mth',
      detail: 'safe_eff_pct 存的是百分数 ×100（真值 88.53 存 8853），答案要 /100。',
    },
    {
      kind: 'duplicate_rows',
      table: 'dwd_station_daily_kpi',
      detail:
        '部分站/日/指标整行重复入库（同 load_seq、同 upd_ts、同值），答案必须先取最新批次再去重，否则会翻倍。',
      stations: duplicateStations,
    },
    {
      kind: 'outside_period',
      table: 'dwd_station_daily_kpi',
      detail:
        '日表里有上月 09-29/09-30 和下月 11-01/11-02 的行；安全月表里也有上一月/上上月的行。答案必须用 {from}/{to}/{period} 卡住期间。',
    },
    {
      kind: 'late_correction',
      table: 'dwd_station_daily_kpi',
      detail:
        '部分站/日先入库一版错误值（load_seq=1），之后入库修正版（load_seq=2），只有最新 load_seq 才是真值。',
      stations: correctionStations,
    },
    {
      kind: 'renamed_station',
      table: 'dim_station',
      detail:
        'G019 在 10-14 前叫“番禺019临时站”，10-15 起改名；维表里同一 station_cd 两条有效期不同，is_current=1 的才是期末名称。',
      stations: ['G019'],
    },
    {
      kind: 'deactivated_station',
      table: 'dim_station',
      detail:
        'G061（白云061站（已停用））status_cd=0，在月表/日表里都有事实数据，但本期名单必须排除。',
      stations: ['G061'],
    },
    {
      kind: 'foreign_city',
      table: 'dim_city',
      detail:
        'SZ101（福田101站）属于深圳（city_sk=2），事实表有数据；城市要关联 dim_city 后才不会算进广州。',
      stations: ['SZ101'],
    },
    {
      kind: 'null_values',
      table: 'dwd_station_att_daily',
      detail:
        'A 类骑手出勤人天按日拆分，个别日期 att_pd 为 NULL，当天量挪到同月另一天；月合计 SUM 仍等于真值。',
    },
    {
      kind: 'period_window',
      table: 'dwd_station_salary_ticket',
      detail:
        'invalid_salary_closes 的统计窗口是 10-01 至 10-28：29—31 日也放工单行但 is_valid_close=0（不该计入）；另有上月月末的无效关单行，靠 {from}/{to} 排除。',
    },
    {
      kind: 'partial_period',
      table: 'dwd_station_daily_kpi',
      detail:
        '3 个新站（G012/G032/G052）2026-10-22 才开站，逐日数据只从开站日起有，且比老站多 5 个超时相关逐日指标。',
      stations: ['G012', 'G032', 'G052'],
    },
  ]

  // ---------- 表行数 ----------
  const tableNames = [
    'dim_city',
    'dim_code',
    'dim_station',
    'dwd_station_delivery_mth',
    'dws_station_safety_mth',
    'dws_station_ops_mth',
    'dws_station_kpi_long',
    'dwd_station_daily_kpi',
    'dwd_station_att_daily',
    'dwd_station_salary_ticket',
    'dws_station_score_target',
    'dws_station_rating_mth',
  ]
  const tables = {}
  for (const t of tableNames) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()
    tables[t] = Number(row.n)
  }

  db.close()
  return { tables, answers }
}
