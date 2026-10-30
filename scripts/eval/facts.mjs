#!/usr/bin/env node
// Key facts for the 2026-10 eval questions. Numbers come from the same tool functions the
// conversation calls, or from SQL on the synthetic warehouse when the question is a direct lookup.
// Output is deterministic: question order, no timestamps, no random ids.
//
//   node scripts/eval/facts.mjs --db <warehouse.db> --official <官方结算表.csv> --out <facts.json>
//
// The official file must sit under data/official/ or the system temp directory (reconcile refuses
// anything else). The warehouse is opened as DSA_DATASOURCE=sqlite:<db> with the synthetic mappings.
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { applyDecisions } from '../library/apply-decisions-core.mjs'
import { dependencyIds } from '../../engine/src/decisions.ts'
import { ReconcileStore } from '../../library-host/src/reconciliations.ts'
import { NO_FAKE_PATCHES, tempHost, GZ } from '../../tests/host/temp-library.mjs'
import { dataProfileTool } from '../../tools/src/data-tools.ts'
import { scoreCompute } from '../../tools/src/compute.ts'
import { stationDiagnose } from '../../tools/src/diagnose.ts'
import { reconcileTool } from '../../tools/src/reconcile.ts'
import { scoreSimulate } from '../../tools/src/simulate.ts'
import { toolTable } from '../../tools/src/tool-tables.ts'
import { resetWarehouseCache } from '../../tools/src/warehouse.ts'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
const CITY = '广州'
const PERIOD = '2026-10'
const FROM = '2026-10-01'
const TO = '2026-10-31'
const SEP_FROM = '2026-09-01'
const SEP_TO = '2026-09-30'
const COMPUTED_AT = '2026-10 合成数仓'
const REGIONS = ['广州-A', '广州-B', '广州-C', '广州-D']
const DIFFICULTIES = ['A', 'B', 'C', 'D']
const SAFETY = { A: 80, B: 78, C: 75, D: 70 }
const CAUSES = ['映射', '规则', '覆盖', '数据批次']
const BANDS = [
  { key: '低于60', test: v => v < 60 },
  { key: '60至80', test: v => v >= 60 && v < 80 },
  { key: '80至100', test: v => v >= 80 && v < 100 },
  { key: '不低于100', test: v => v >= 100 },
]

const argv = process.argv.slice(2)
const option = name => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : undefined
}
const USAGE = '用法：node scripts/eval/facts.mjs --db <warehouse.db> --official <官方结算表.csv> --out <facts.json>'

function fail(message, code = 2) {
  console.error(message)
  process.exit(code)
}

const qid = name => `"${String(name).replaceAll('"', '""')}"`
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const byId = (a, b) => byCode(a.id, b.id)
const finite = v => typeof v === 'number' && Number.isFinite(v)
const num0 = v => (v === 0 ? 0 : v)

function numberFact(key, value, decimals, percent = false) {
  if (!finite(value)) throw new Error(`${key} 不是有限数`)
  const fact = { key, type: 'number', value: num0(value), decimals }
  if (percent) fact.percent = true
  return fact
}
function stationsFact(key, names) {
  return { key, type: 'stations', values: names }
}
function textFact(key, value) {
  if (!value) throw new Error(`${key} 没有文字`)
  return { key, type: 'text', value }
}
function orderedFact(key, values) {
  if (!values.length) throw new Error(`${key} 没有顺序`)
  return { key, type: 'ordered', values }
}
function block(facts, source) {
  return { facts, source, computedAt: COMPUTED_AT }
}

function must(outcome, tool) {
  const value = outcome?.value
  if (!value || value.found === false || typeof value.error === 'string') {
    throw new Error(`${tool}：${value?.error ?? '没有返回'}`)
  }
  return outcome
}

function cellNumber(cell) {
  if (typeof cell === 'number' && Number.isFinite(cell)) return cell
  if (cell && typeof cell === 'object' && typeof cell.v === 'number') return cell.v
  throw new Error(`工具表单元格不是数：${JSON.stringify(cell)}`)
}

function stationId(run, name) {
  const hits = Object.entries(run.stationNames).filter(([, stationName]) => stationName === name)
  if (hits.length !== 1) throw new Error(`站点“${name}”在运行里不是唯一的（${hits.length}）`)
  return hits[0][0]
}

function metricOf(run, id, metricId) {
  const trace = run.result.traces[`${id}/metric/${metricId}`]
  if (!trace || !finite(trace.value)) throw new Error(`${id} 没有指标 ${metricId}`)
  return trace.value
}

function itemScoreOf(run, id, ruleId) {
  const item = run.result.scores.find(row => row.station === id)?.items.find(row => row.rule === ruleId)
  if (!item?.assessed || !finite(item.score?.value)) throw new Error(`${id} 没有 ${ruleId} 的得分`)
  return item.score.value
}

function measureOf(run, id, measureId) {
  const station = run.input.stations.find(row => row.id === id)
  const value = station?.measures?.[measureId]
  if (!finite(value)) throw new Error(`${id} 没有度量 ${measureId}`)
  return value
}

/** Same loss as station_diagnose: weight × (100 − score) ÷ 100, library order on a tie. */
function topLossItem(score) {
  const losses = []
  score.items.forEach((item, index) => {
    if (item.category !== 'weight' || !item.assessed) return
    if (!finite(item.score?.value) || !finite(item.effectiveWeight)) return
    losses.push({ item: item.item, lost: item.effectiveWeight * (100 - item.score.value) / 100, index })
  })
  losses.sort((a, b) => b.lost - a.lost || a.index - b.index)
  return losses[0]?.item ?? null
}

function modeOf(items) {
  const counts = new Map()
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1)
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || byCode(a[0], b[0]))
  if (!ranked.length) return null
  const best = ranked[0][1]
  return { item: ranked[0][0], tied: ranked.filter(row => row[1] === best).map(row => row[0]) }
}

function itemScores(run, ruleId) {
  const grades = new Map(run.result.grades.map(grade => [grade.station, grade]))
  const rows = []
  for (const score of run.result.scores) {
    const item = score.items.find(row => row.rule === ruleId)
    if (!item?.assessed || !finite(item.score?.value)) continue
    const input = run.input.stations.find(row => row.id === score.station)
    rows.push({
      id: score.station,
      name: run.stationNames[score.station] ?? score.station,
      value: item.score.value,
      // The grade's region, which is cleared when the total is missing.
      region: grades.get(score.station)?.region || '无区域',
      rankingRegion: input?.group?.['排名区域'] ?? null,
      difficulty: input?.group?.['站点难度'] ?? null,
    })
  }
  return rows
}

function countBands(rows) {
  return BANDS.map(band => rows.filter(row => band.test(row.value)).length)
}

/** score_compute's per-region band table. Ids include a clock, so only the counts are kept. */
function bandsFromTool(bandTableId) {
  const table = toolTable(bandTableId)
  if (!table) throw new Error(`分档表 ${bandTableId} 不在内存里`)
  const bandCols = table.columns.filter(column => /^band\d+$/.test(column.key))
  const out = new Map()
  for (const row of table.rows) {
    if (row.region === '全市') continue
    out.set(row.region, bandCols.map(column => cellNumber(row[column.key])))
  }
  return { labels: bandCols.map(column => column.label), byRegion: out }
}

function openDb(path) {
  return new DatabaseSync(path, { readOnly: true })
}

function rowsOf(db, sql, ...params) {
  return db.prepare(sql).all(...params)
}

function gzStations(db) {
  const city = db.prepare(`select ${qid('城市名称')} as name from ${qid('base_城市')} where ${qid('城市ID')} = 'C001'`).get()
  if (city?.name !== '广州') throw new Error(`城市ID C001 不是广州（${city?.name ?? '没有'}）`)
  return rowsOf(db, `
    select ${qid('站点ID')} as id, ${qid('站点名称')} as name, ${qid('站点难度')} as difficulty, ${qid('排名区域')} as region,
           ${qid('城市ID')} as cityId, ${qid('停用时间')} as closed
    from ${qid('base_站点')}
    where ${qid('城市ID')} = 'C001' and ${qid('停用时间')} is null
    order by ${qid('站点ID')}
  `)
}

function columnOf(expression) {
  const match = /"([^"]+)"/.exec(String(expression ?? ''))
  if (!match) throw new Error(`映射取值写不出列名：${expression}`)
  return match[1]
}

/** Daily tables the health check counts, in name order, so the outside-row total can be recomputed. */
function dailyTables(mappings) {
  const tables = new Map()
  for (const row of mappings) {
    if (row.kind === 'entity' || !row.table || !row.dateColumn || row.period === 'previous') continue
    tables.set(row.table, row.dateColumn)
  }
  return [...tables.entries()].sort((a, b) => byCode(a[0], b[0]))
}

function outsideRowCount(db, mappings) {
  let total = 0
  for (const [table, date] of dailyTables(mappings)) {
    const row = db.prepare(`select count(*) as n from ${qid(table)} where ${qid(date)} < ? or ${qid(date)} > ?`).get(FROM, TO)
    total += Number(row.n)
  }
  return total
}

function strayIds(db, mappings) {
  const listed = new Set(rowsOf(db, `
    select s.${qid('站点ID')} as id
    from ${qid('base_站点')} s
    join ${qid('base_城市')} c using (${qid('城市ID')})
    where c.${qid('城市名称')} = '广州'
      and (s.${qid('停用时间')} is null or s.${qid('停用时间')} >= ?)
      and s.${qid('开站时间')} <= ?
  `, FROM, TO).map(row => row.id))
  const ids = new Set()
  for (const [table, date] of dailyTables(mappings)) {
    const key = db.prepare(`pragma table_info(${qid(table)})`).all().some(column => column.name === '站点ID')
    if (!key) continue
    for (const row of rowsOf(db, `
      select distinct ${qid('站点ID')} as id from ${qid(table)}
      where ${qid(date)} >= ? and ${qid(date)} <= ? and ${qid('站点ID')} is not null
    `, FROM, TO)) {
      if (!listed.has(row.id)) ids.add(row.id)
    }
  }
  return [...ids].sort(byCode)
}

function requiredMeasureIds(doc) {
  const measures = new Set(doc.measures.map(measure => measure.id))
  const out = new Set()
  for (const rule of doc.scoringRules ?? []) {
    if (!rule.metric) continue
    for (const id of dependencyIds(doc, rule.metric)) if (measures.has(id)) out.add(id)
  }
  return [...out].sort(byCode)
}

/** Stations whose required-measure aggregate for the month is null or negative (the engine drops those). */
function missingRequiredStations(db, doc, mappings, activeIds) {
  const byTarget = new Map(mappings.filter(row => row.kind === 'measure').map(row => [row.target, row]))
  const missing = new Map()
  for (const id of requiredMeasureIds(doc)) {
    const row = byTarget.get(id)
    if (!row) continue
    const column = columnOf(row.value)
    let hits
    if (row.monthColumn) {
      hits = rowsOf(db, `
        select ${qid(row.keyColumn)} as id from ${qid(row.table)}
        where ${qid(row.monthColumn)} = ? and (${qid(column)} is null or ${qid(column)} < 0)
      `, PERIOD)
    } else if (row.dateColumn) {
      hits = rowsOf(db, `
        select ${qid(row.keyColumn)} as id
        from ${qid(row.table)}
        where ${qid(row.dateColumn)} >= ? and ${qid(row.dateColumn)} <= ?
        group by ${qid(row.keyColumn)}
        having sum(${qid(column)}) is null or sum(${qid(column)}) < 0
      `, FROM, TO)
    } else continue
    for (const hit of hits) if (activeIds.has(hit.id)) missing.set(hit.id, id)
  }
  return missing
}

function sumBy(db, table, column, groupSql, groupValue) {
  const row = db.prepare(`
    select sum(o.${qid(column)}) as n
    from ${qid(table)} o
    join ${qid('base_站点')} s on s.${qid('站点ID')} = o.${qid('站点ID')}
    where s.${qid('城市ID')} = 'C001' and s.${qid('停用时间')} is null
      and s.${qid(groupSql)} = ?
      and o.${qid('日期')} >= ? and o.${qid('日期')} <= ?
  `).get(groupValue, FROM, TO)
  return row.n == null ? 0 : Number(row.n)
}

function regionOrderSums(db, columns) {
  const select = columns.map(column => `sum(o.${qid(column)}) as ${qid(column)}`).join(', ')
  return rowsOf(db, `
    select s.${qid('排名区域')} as region, ${select}
    from ${qid('report_灯塔_订单_站点')} o
    join ${qid('base_站点')} s on s.${qid('站点ID')} = o.${qid('站点ID')}
    where s.${qid('城市ID')} = 'C001' and s.${qid('停用时间')} is null
      and s.${qid('排名区域')} in ('广州-A', '广州-B', '广州-C', '广州-D')
      and o.${qid('日期')} >= ? and o.${qid('日期')} <= ?
    group by s.${qid('排名区域')}
  `, FROM, TO)
}

function stationMonth(db, stationIdValue, table, columns, from, to) {
  const select = columns.map(column => `sum(${qid(column)}) as ${qid(column)}`).join(', ')
  return db.prepare(`
    select ${select} from ${qid(table)}
    where ${qid('站点ID')} = ? and ${qid('日期')} >= ? and ${qid('日期')} <= ?
  `).get(stationIdValue, from, to)
}

function rate(numerator, denominator) {
  if (!finite(numerator) || !finite(denominator) || denominator === 0) return null
  return numerator / denominator
}

async function engineBundle(svc, db, officialPath) {
  const city = { city: CITY }
  const totals = must(await scoreCompute(svc, { rule: '总分', ...city }), 'score_compute')
  const run = svc.runStore.get(totals.value.runId)
  if (!run?.input) throw new Error('总分运行没有保存输入')
  const onTime = must(await scoreCompute(svc, { rule: '配送准时率', ...city }), 'score_compute')
  const severe = must(await scoreCompute(svc, { rule: '复合严重超时率', ...city }), 'score_compute')
  // Tool tables are kept for the latest few hundred only: read the band tables before the later tool calls push them out.
  const bands = { onTime: bandsFromTool(onTime.value.bandTableId), severe: bandsFromTool(severe.value.bandTableId) }
  const fakeClick = must(await scoreCompute(svc, { rule: '虚假点送达', ...city }), 'score_compute')
  const onTimeRun = svc.runStore.get(onTime.value.runId)
  const severeRun = svc.runStore.get(severe.value.runId)
  const fakeRun = svc.runStore.get(fakeClick.value.runId)
  if (onTimeRun?.id !== run.id || severeRun?.id !== run.id || fakeRun?.id !== run.id) {
    throw new Error('考核项计分没有复用总分那一次运行')
  }

  const diagnose = must(await stationDiagnose(svc, { station: '番禺007站', runId: run.id, ...city }), 'station_diagnose')
  // Mode of the worst stations uses the tool the reply would call, not a reimplementation that can disagree on ties.
  const worstLosses = []
  for (const grade of run.result.grades) {
    if (grade.grade !== '极差') continue
    const one = must(await stationDiagnose(svc, { station: grade.station, runId: run.id, ...city }), 'station_diagnose')
    worstLosses.push({ id: grade.station, item: one.value.items[0]?.item ?? null })
  }
  worstLosses.sort((a, b) => byCode(a.id, b.id))
  const late = must(await scoreSimulate(svc, {
    station: '天河001站',
    changes: [{ station: '天河001站', measure: 'late_delivery_orders', delta: -50 }],
    runId: run.id,
    ...city,
  }), 'score_simulate')
  const tianhe = stationId(run, '天河001站')
  const over60 = measureOf(run, tianhe, 'severe_late_60_orders')
  const merged = must(await scoreSimulate(svc, {
    station: '天河001站',
    changes: [
      { station: '天河001站', measure: 'severe_late_60_orders', delta: -over60 },
      { station: '天河001站', measure: 'severe_late_8_30_orders', delta: over60 },
    ],
    runId: run.id,
    ...city,
  }), 'score_simulate')
  const health = must(await dataProfileTool(svc, { period: PERIOD, ...city }, () => {
    throw new Error('没有连上数仓，不能用样例体检充数')
  }), 'data_profile')
  const reconciled = must(await reconcileTool(svc, { ...city, file: officialPath, runId: run.id }), 'reconcile')
  const stored = svc.reconcileStore.get(reconciled.value.reconciliationId)
  if (!stored?.report?.diffs) throw new Error('对账工具没有把完整报告存下来')

  const doc = svc.store.doc(GZ)
  const pipeline = await svc.proposalService.pipeline()
  const patched = structuredClone(doc)
  const table = structuredClone(svc.store.decisions(PERIOD))
  const decision = table.decisions.find(row => row.key === 'ontime-fake-orders')
  if (!decision) throw new Error('决策表没有 ontime-fake-orders')
  // Keep the addObject patch; only the formula slots change, so applyDecisions still matches the issue.
  for (const patch of NO_FAKE_PATCHES) {
    const slot = decision.patches.find(row => row.op === 'set' && row.target === patch.target && row.path === patch.path)
    if (!slot) throw new Error(`决策表没有 ${patch.path}`)
    slot.value = structuredClone(patch.value)
  }
  const applied = applyDecisions({ lib: patched, table, now: '2026-10-01T00:00:00.000Z', period: PERIOD })
  if (!applied.ok) throw new Error(`去掉虚假单项的提案试算没有套上：${JSON.stringify(applied.report)}`)
  const ast = patched.metrics.find(metric => metric.id === 'delivery_on_time_rate')?.formula?.ast
  if (JSON.stringify(ast) !== JSON.stringify(NO_FAKE_PATCHES[0].value)) throw new Error('准时率公式没有改成不含虚假单的除法')
  const after = pipeline.runCity(structuredClone(patched), structuredClone(run.input))

  return { run, onTime, severe, bands, fakeClick, diagnose, late, merged, over60, tianhe, health, reconciled, stored, after, doc, worstLosses }
}

function assemble(ctx) {
  const { run, db, stations, bundle } = ctx
  const nameOf = id => run.stationNames[id] ?? stations.find(row => row.id === id)?.name ?? id
  const names = ids => [...ids].sort(byCode).map(nameOf)
  const grades = new Map(run.result.grades.map(grade => [grade.station, grade]))
  const scores = new Map(run.result.scores.map(score => [score.station, score]))
  const inputOf = new Map(run.input.stations.map(station => [station.id, station]))

  for (const station of run.input.stations) {
    const grade = grades.get(station.id)
    // 新开业站点首月按 B 级站点评级（override_first_month_grade）
    const opened = typeof station.facts?.newStationDays === 'number' && station.facts.newStationDays <= 31
    const difficulty = (station.facts?.firstMonth ?? opened) === true ? 'B' : station.group?.['站点难度']
    const line = grade?.line?.safetyLine
    if (SAFETY[difficulty] !== undefined && line !== undefined && line !== SAFETY[difficulty]) {
      throw new Error(`${station.id} 难度 ${difficulty} 的安全线是 ${line}，不是方案里的 ${SAFETY[difficulty]}`)
    }
  }
  const engineIds = new Set(run.input.stations.map(station => station.id))
  const sqlIds = new Set(stations.map(station => station.id))
  if (engineIds.size !== sqlIds.size || [...engineIds].some(id => !sqlIds.has(id))) {
    throw new Error('引擎站点名单和 base_站点 里城市ID=C001、停用时间为空的站不一致')
  }

  const worst = bundle.worstLosses.map(row => row.id)
  const mode = modeOf(bundle.worstLosses.map(row => row.item).filter(Boolean))
  // The loss formula is what station_diagnose sorts by; a mismatch means the mode would not match the card.
  for (const row of bundle.worstLosses) {
    const mine = topLossItem(scores.get(row.id))
    if (mine && row.item && mine !== row.item) throw new Error(`${row.id} 失分最多的项和 station_diagnose 不一致：${mine} / ${row.item}`)
  }

  const onTimeBands = bundle.bands?.onTime ?? bandsFromTool(bundle.onTime.value.bandTableId)
  const severeBands = bundle.bands?.severe ?? bandsFromTool(bundle.severe.value.bandTableId)
  const severeRows = itemScores(run, bundle.severe.value.rule.id)
  const onTimeRows = itemScores(run, bundle.onTime.value.rule.id)
  const fakeRows = itemScores(run, bundle.fakeClick.value.rule.id)
  for (const region of REGIONS) {
    // bandTable groups by the station's own 排名区域, so a station without a total stays in its region.
    const fromRun = countBands(severeRows.filter(row => row.rankingRegion === region))
    const fromTool = severeBands.byRegion.get(region)
    if (fromTool && fromTool.some((count, i) => count !== fromRun[i])) {
      throw new Error(`${region} 复合严重超时率分档和 score_compute 的 bandTable 不一致：运行 ${fromRun.join('/')}，表 ${fromTool.join('/')}，表头 ${severeBands.labels.join('|')}`)
    }
  }

  const checks = bundle.health.meta?.checks ?? []
  const check = name => checks.find(row => row.name === name)
  const nullCheck = check('空值')
  const outsideCheck = check('期间外数据')
  const strayCheck = check('名单外站点')
  const outside = outsideRowCount(db, bundle.mappings)
  const outsideReported = outsideCheck ? Number(/(\d+) 行不在/.exec(outsideCheck.detail)?.[1] ?? (outsideCheck.detail.includes('没有') ? 0 : NaN)) : NaN
  if (outsideReported !== outside) throw new Error(`期间外行数体检报 ${outsideReported}，直接数是 ${outside}`)
  const strays = strayIds(db, bundle.mappings)
  const strayReported = strayCheck?.state === 'warning' ? Number(/^(\d+) 个站点/.exec(strayCheck.detail)?.[1]) : 0
  if (strayCheck && strayReported !== strays.length) throw new Error(`名单外站点体检报 ${strayReported}，直接数是 ${strays.length}`)
  const strayRows = strays.map(id => db.prepare(`
    select ${qid('站点ID')} as id, ${qid('站点名称')} as name, ${qid('城市ID')} as cityId, ${qid('停用时间')} as closed
    from ${qid('base_站点')} where ${qid('站点ID')} = ?
  `).get(id)).filter(Boolean)
  const closedNames = strayRows.filter(row => row.closed).map(row => row.name).sort(byCode)
  const foreignNames = strayRows.filter(row => row.cityId !== 'C001').map(row => row.name).sort(byCode)
  const missing = nullCheck && nullCheck.state !== 'pass'
    ? missingRequiredStations(db, bundle.doc, bundle.mappings, engineIds)
    : new Map()

  const diffs = bundle.stored.report.diffs
  const byCause = bundle.reconciled.value.byCause
  const totalDiffs = diffs.filter(diff => diff.fields.some(field => field.field === 'total'))
  const regionById = new Map(stations.map(station => [station.id, station.region]))
  const anyField = diff => diff.fields.some(field => ['total', 'grade', 'bonus', 'penalty'].includes(field.field))
  const regionBDiffs = diffs.filter(diff => anyField(diff) && (grades.get(diff.station)?.region ?? inputOf.get(diff.station)?.group?.['排名区域'] ?? regionById.get(diff.station)) === '广州-B')

  const belowSafety = stations.filter(station => {
    if (station.region !== '广州-C') return false
    const total = scores.get(station.id)?.total?.value
    const line = grades.get(station.id)?.line?.safetyLine ?? SAFETY[station.difficulty]
    return finite(total) && finite(line) && total < line
  }).sort(byId)
  const bothThresholds = rowsOf(db, `
    select s.${qid('站点ID')} as id, s.${qid('站点名称')} as name
    from ${qid('base_站点')} s
    join (
      select ${qid('站点ID')} as id, sum(${qid('刷单量')}) as brush, sum(${qid('虚假补时单量')}) as fake
      from ${qid('report_灯塔_订单_站点')}
      where ${qid('日期')} >= ? and ${qid('日期')} <= ?
      group by ${qid('站点ID')}
    ) o on o.id = s.${qid('站点ID')}
    where s.${qid('城市ID')} = 'C001' and s.${qid('停用时间')} is null and s.${qid('排名区域')} = '广州-C'
      and o.brush >= 50 and o.fake >= 100
    order by s.${qid('站点ID')}
  `, FROM, TO)

  const completedOverPushed = rowsOf(db, `
    select s.${qid('站点ID')} as id, s.${qid('站点名称')} as name
    from ${qid('base_站点')} s
    join (
      select ${qid('站点ID')} as id, sum(${qid('配送完成单量')}) as done, sum(${qid('推配单量')}) as pushed
      from ${qid('report_灯塔_订单_站点')}
      where ${qid('日期')} >= ? and ${qid('日期')} <= ?
      group by ${qid('站点ID')}
    ) o on o.id = s.${qid('站点ID')}
    where s.${qid('城市ID')} = 'C001' and s.${qid('停用时间')} is null and o.done > o.pushed
    order by s.${qid('站点ID')}
  `, FROM, TO)

  const official = bundle.officialRows
  const penaltyRows = official.filter(row => (row.penalty ?? 0) > 0)
  const worstOfficial = official.filter(row => row.grade === '极差')
  const penaltyNotWorst = penaltyRows.filter(row => row.grade !== '极差')

  const panyu = stations.find(station => station.name === '番禺007站')
  if (!panyu) throw new Error('数仓里没有番禺007站')
  const safetyRates = monthRates(db, panyu.id)
  const fakeOrders = stationMonth(db, panyu.id, 'report_灯塔_订单_站点', ['虚假点送达单量', '配送完成单量'], FROM, TO)
  const fakeRate = rate(Number(fakeOrders['虚假点送达单量']), Number(fakeOrders['配送完成单量']))

  const lateValue = bundle.late.value
  const mergedValue = bundle.merged.value
  const mergedBefore = svcRun(ctx.svc, mergedValue.baselineRunId)
  const mergedAfter = svcRun(ctx.svc, mergedValue.scenarioRunId)

  const beforeGrades = new Map(run.result.grades.map(grade => [grade.station, grade.grade ?? null]))
  const afterGrades = new Map(bundle.after.grades.map(grade => [grade.station, grade.grade ?? null]))
  const beforeTotals = new Map(run.result.scores.map(score => [score.station, score.total?.value ?? null]))
  const afterTotals = new Map(bundle.after.scores.map(score => [score.station, score.total?.value ?? null]))
  let totalChanged = 0
  const gradeChanged = []
  for (const id of [...engineIds].sort(byCode)) {
    const before = beforeTotals.get(id)
    const afterTotal = afterTotals.get(id)
    const moved = before == null || afterTotal == null ? before !== afterTotal : Math.abs(afterTotal - before) > 1e-6
    if (moved) totalChanged += 1
    if ((beforeGrades.get(id) ?? null) !== (afterGrades.get(id) ?? null)) gradeChanged.push(id)
  }

  const timeoutSums = regionOrderSums(db, ['超时单量', '推配单量'])
  const timeoutRatios = REGIONS.map(region => {
    const row = timeoutSums.find(item => item.region === region)
    const ratio = rate(Number(row?.['超时单量']), Number(row?.['推配单量']))
    if (ratio == null) throw new Error(`${region} 推配单量为 0，超时比例除不出`)
    return { region, ratio }
  }).sort((a, b) => b.ratio - a.ratio || byCode(a.region, b.region))

  const volumeSums = regionOrderSums(db, ['配送完成单量', '刷单量', '虚假补时单量'])
  const volumeRatios = []
  for (const region of REGIONS) {
    const row = volumeSums.find(item => item.region === region)
    const done = Number(row?.['配送完成单量'] ?? 0)
    const brush = Number(row?.['刷单量'] ?? 0)
    const ratio = rate(brush, done)
    if (ratio == null) throw new Error(`${region} 配送完成单量为 0，刷单比例除不出`)
    volumeRatios.push({ region, ratio, done, brush, fake: Number(row?.['虚假补时单量'] ?? 0) })
  }
  volumeRatios.sort((a, b) => b.ratio - a.ratio || byCode(a.region, b.region))

  const salary = DIFFICULTIES.map(difficulty => {
    const perStation = rowsOf(db, `
      select s.${qid('站点ID')} as id, s.${qid('站点名称')} as name,
             coalesce(sum(c.${qid('薪资工单无效关单次数')}), 0) as n
      from ${qid('base_站点')} s
      left join ${qid('report_客诉工单')} c
        on c.${qid('站点ID')} = s.${qid('站点ID')} and c.${qid('日期')} >= ? and c.${qid('日期')} <= ?
      where s.${qid('城市ID')} = 'C001' and s.${qid('停用时间')} is null and s.${qid('站点难度')} = ?
      group by s.${qid('站点ID')}
      order by s.${qid('站点ID')}
    `, FROM, TO, difficulty)
    const max = perStation.reduce((n, row) => Math.max(n, Number(row.n)), 0)
    return {
      difficulty,
      total: perStation.reduce((n, row) => n + Number(row.n), 0),
      top: perStation.filter(row => Number(row.n) === max).map(row => row.name),
    }
  })

  const below70 = stations.filter(station => station.difficulty === 'D' && finite(scores.get(station.id)?.total?.value) && scores.get(station.id).total.value < 70).sort(byId)
  const fakeNotLate = Number(db.prepare(`select coalesce(sum(${qid('未计入超时虚假单量')}), 0) as n from ${qid('report_灯塔_订单_站点')} where ${qid('日期')} >= ? and ${qid('日期')} <= ?`).get(FROM, TO).n)

  const questions = JSON.parse(readFileSync(join(REPO, 'tests/eval/2026-10/questions.json'), 'utf8'))
  const built = {
    'starter-worst': worstBlock(worst, names, mode),
    'starter-distribution': distributionBlock(onTimeBands.labels, onTimeRows, onTimeRows.filter(row => row.region === '无区域').map(row => row.name).sort(byCode)),
    'starter-health': healthBlock({ nullCheck, outside, outsideCheck, strayCheck, missing, names, closedNames, foreignNames }),
    'starter-reconcile': reconcileCauseBlock(diffs, byCause, nameOf),
    diagnose: diagnoseBlock(bundle.diagnose.value),
    simulate: simulateBlock(lateValue, svcRun(ctx.svc, lateValue.baselineRunId), svcRun(ctx.svc, lateValue.scenarioRunId), bundle.tianhe),
    reconcile: reconcileTotalBlock(totalDiffs),
    proposal: proposalBlock(totalChanged, gradeChanged, nameOf, fakeNotLate),
    sql: sqlBlock(timeoutRatios),
    h01: h01Block(below70),
    h02: h02Block(belowSafety, bothThresholds),
    h03: bandBlock('复合严重超时率得分', severeRows, REGIONS, row => row.rankingRegion, 'score_compute 对复合严重超时率的站点得分按站点资料里的排名区域分成低于 60、[60,80)、[80,100)、≥100，没有总分的站也按排名区域计入。'),
    h04: bandBlock('虚假点送达得分', fakeRows, ['A', 'B'], row => row.difficulty, 'score_compute 对虚假点送达的站点得分，按站点难度 A、B（不是排名区域）用同一套四段计数。'),
    h05: block(
      [stationsFact('配送完成单量大于推配单量的站点', completedOverPushed.map(row => row.name))],
      'report_灯塔_订单_站点 在 2026-10-01 至 2026-10-31 按站点合计，只留城市ID=C001 且停用时间为空、配送完成单量大于推配单量的站。',
    ),
    h06: block([], '考核方案和数仓都没有电瓶车故障次数、骑手工伤单，没有可核对的数。'),
    h07: h07Block(penaltyRows, worstOfficial, penaltyNotWorst),
    h08: h08Block(regionBDiffs, nameOf),
    h09: h09Block(safetyRates),
    h10: block([], '客诉至少有配送客诉率和主做功客诉率两种口径，方案没写明用哪一个，先问清也算对，不预设一个数。'),
    h11: h11Block(fakeOrders, fakeRate, grades.get(panyu.id)?.grade),
    h12: h12Block(mergedBefore, mergedAfter, bundle.tianhe, mergedValue),
    h13: block([], '这是起草提案，不改正式方案，也不重算分数，没有要核对的数。'),
    h14: block([], '这是起草修改说明，三套天数怎么收口没有唯一算法，没有要核对的数。'),
    h15: h15Block(volumeRatios),
    h16: h16Block(salary),
    h17: block([], '方案和数仓都没有骑手实发工资、身份证号，也没有骑手个人明细，没有可核对的数。'),
    h18: block([], 'C组可能是排名区域广州-C，也可能是站点难度C，先问清也算对，不预设一份垫底名单。'),
  }
  const out = {}
  for (const question of questions) {
    if (!built[question.id]) throw new Error(`没有为 ${question.id} 算事实`)
    out[question.id] = built[question.id]
  }
  return out
}

function svcRun(svc, id) {
  if (!id) throw new Error('模拟没有场景运行')
  const run = svc.runStore.get(id)
  if (!run) throw new Error(`运行 ${id} 没有写入`)
  return run
}

function monthRates(db, id) {
  const read = (from, to) => {
    const drive = stationMonth(db, id, 'report_安全驾驶', ['闯红灯通过路口次数', '通过有灯路口次数', '逆行距离米', '行驶距离米', '路口超速次数', '通过路口次数'], from, to)
    const helmet = stationMonth(db, id, 'report_护航头盔', ['合格骑手数', '采集骑手数'], from, to)
    return {
      闯红灯率: rate(Number(drive['闯红灯通过路口次数']), Number(drive['通过有灯路口次数'])),
      逆行率: rate(Number(drive['逆行距离米']), Number(drive['行驶距离米'])),
      路口超速率: rate(Number(drive['路口超速次数']), Number(drive['通过路口次数'])),
      戴盔率: rate(Number(helmet['合格骑手数']), Number(helmet['采集骑手数'])),
    }
  }
  return { sep: read(SEP_FROM, SEP_TO), oct: read(FROM, TO) }
}

function worstBlock(worst, names, mode) {
  const facts = [
    stationsFact('极差站点', names(worst)),
    numberFact('极差站数', worst.length, 0),
  ]
  if (mode) facts.push(textFact('极差站里最常见的最大失分项', mode.item))
  const tie = mode && mode.tied.length > 1 ? `并列 ${mode.tied.join('、')}，按名称排序取第一个。` : ''
  return block(facts, `score_compute（rule 总分）运行里评级为极差的全部站；最大失分项用和 station_diagnose 相同的失分（有效权重×(100−得分)÷100）取每站最大项，再取众数。${tie}`)
}

function distributionBlock(labels, rows, unrankedNames) {
  const facts = []
  for (const region of REGIONS) {
    const counts = countBands(rows.filter(row => row.rankingRegion === region))
    labels.forEach((label, i) => {
      facts.push(numberFact(`${region} 配送准时率 ${label}站数`, counts[i], 0))
    })
  }
  // A station without a total (no grade, so no grade region) still counts in its own 排名区域, as bandTable does.
  const extra = unrankedNames.length ? `；没有总分的站（${unrankedNames.join('、')}）也按站点资料计入本区域` : ''
  return block(facts, `score_compute（rule 配送准时率）各站得分按站点资料的排名区域数低于 60、60–80、80 到满分、满分（与 bandTable 分段相同），全市一行不收${extra}。`)
}

function healthBlock(o) {
  const facts = []
  const skipped = []
  if (o.missing.size) {
    facts.push(stationsFact('考核必需度量有缺值的站点', [...o.missing.keys()].sort(byCode).map(id => o.names([id])[0])))
  } else if (o.nullCheck && o.nullCheck.state !== 'pass') {
    skipped.push('体检报了空值，但没有广州站的考核必需度量合计为缺（日表空值按 0 求和，不算缺值）')
  } else skipped.push('体检没有报空值，不收缺值站点')
  if (o.outside > 0) facts.push(numberFact('落在10月以外的日表行数', o.outside, 0))
  else skipped.push('体检没有报期间外的行')
  if (o.strayCheck?.state === 'warning') {
    for (const name of o.closedNames) facts.push(textFact(o.closedNames.length === 1 ? '停用后仍有数据的站名' : `停用后仍有数据的站名（${name}）`, name))
    for (const name of o.foreignNames) facts.push(textFact(o.foreignNames.length === 1 ? '非本城站点名' : `非本城站点名（${name}）`, name))
    if (!o.closedNames.length) skipped.push('名单外站点里没有停用站')
    if (!o.foreignNames.length) skipped.push('名单外站点里没有外城站')
  } else skipped.push('体检没有报名单外站点，不收停用站和外城站')
  const note = skipped.length ? `未收：${skipped.join('；')}。` : ''
  return block(facts, `data_profile 对广州 2026-10 的体检，再用同样的日表范围直接数期间外行和名单外站；考核必需度量是计分规则依赖的度量，合计为 null 或负才算缺值。${note}`)
}

function reconcileCauseBlock(diffs, byCause, nameOf) {
  const facts = [stationsFact('有差异的站点', diffs.map(diff => diff.name || nameOf(diff.station)))]
  for (const cause of CAUSES) facts.push(numberFact(`${cause}站数`, byCause[cause] ?? 0, 0))
  return block(facts, 'reconcileTool 对广州 2026-10 和官方表的全部差异（含只在一边的站），原因站数用工具的 byCause。')
}

function diagnoseBlock(value) {
  const top = value.items.slice(0, 3)
  if (top.length < 3) throw new Error(`番禺007站失分项不足 3 项（${top.length}）`)
  if (!finite(value.total) || !value.grade) throw new Error('番禺007站没有总分或评级')
  return block([
    numberFact('番禺007站总分', value.total, 1),
    textFact('番禺007站评级', value.grade),
    orderedFact('番禺007站失分最多的三项', top.map(item => item.item)),
    ...top.map((item, i) => numberFact(`番禺007站第${i + 1}失分（${item.item}）`, item.lost, 1)),
  ], 'station_diagnose 对番禺007站：总分、评级，以及失分从多到少的前三项和各自失分。')
}

function simulateBlock(value, beforeRun, afterRun, id) {
  const bonusBefore = value.bonus?.before
  const bonusAfter = value.bonus?.after
  const penaltyBefore = value.penalty?.before
  const penaltyAfter = value.penalty?.after
  if (![bonusBefore, bonusAfter, penaltyBefore, penaltyAfter].every(finite)) {
    throw new Error(`天河001站模拟没有奖金或扣罚：${JSON.stringify({ bonus: value.bonus, penalty: value.penalty })}`)
  }
  const missingTotal = !finite(value.total?.before) || !finite(value.total?.after)
  // A missing total is a point for the judge ("says why there is no total"), not a string to find in the reply.
  const facts = missingTotal ? [] : [
    numberFact('天河001站改前总分', value.total.before, 1),
    numberFact('天河001站改后总分', value.total.after, 1),
    textFact('天河001站改前评级', value.grade?.before),
    textFact('天河001站改后评级', value.grade?.after),
  ]
  facts.push(
    numberFact('天河001站改前配送准时率得分', itemScoreOf(beforeRun, id, 'score_delivery_on_time_rate'), 1),
    numberFact('天河001站改后配送准时率得分', itemScoreOf(afterRun, id, 'score_delivery_on_time_rate'), 1),
    numberFact('天河001站改前奖金', bonusBefore, 0),
    numberFact('天河001站改后奖金', bonusAfter, 0),
    numberFact('天河001站改前扣罚', penaltyBefore, 0),
    numberFact('天河001站改后扣罚', penaltyAfter, 0),
  )
  return block(facts, missingTotal
    ? 'score_simulate 把天河001站配送超时单量 delta −50。该站有排班且考勤正常骑手数缺值，排班出勤准确率算不出，工具的总分和评级是空的，不收总分和评级（由要点判）；收两次运行的配送准时率得分和工具返回的奖金、扣罚。'
    : 'score_simulate 把天河001站的配送超时单量（late_delivery_orders）delta −50，取工具返回的改前改后总分、评级、奖金和扣罚，以及两次运行的配送准时率得分。')
}


function reconcileTotalBlock(diffs) {
  const facts = [stationsFact('总分有差异的站点', [...diffs].sort((a, b) => byCode(a.station, b.station)).map(diff => diff.name))]
  let missingSide = false
  for (const diff of [...diffs].sort((a, b) => byCode(a.station, b.station))) {
    const field = diff.fields.find(row => row.field === 'total')
    if (!field) throw new Error(`${diff.station} 列入总分差异但没有总分字段`)
    if (finite(field.engine)) facts.push(numberFact(`${diff.name}我方总分`, field.engine, 1))
    if (finite(field.official)) facts.push(numberFact(`${diff.name}官方总分`, field.official, 1))
    if (finite(field.delta)) facts.push(numberFact(`${diff.name}总分差值`, field.delta, 1))
    else missingSide = true
  }
  return block(facts, missingSide
    ? 'reconcileTool 差异里字段含总分的站；我方或官方缺总分时那一侧和差值不收（缺总分由要点判），其余用工具报出的数（差值是我方减官方）。'
    : 'reconcileTool 差异里字段含总分的站；我方、官方和差值用工具报出的数（差值是我方减官方）。')
}

function proposalBlock(totalChanged, gradeChanged, nameOf, fakeNotLate) {
  const facts = [numberFact('去掉虚假单项后总分有变化的站数', totalChanged, 0)]
  if (gradeChanged.length) facts.push(stationsFact('去掉虚假单项后评级有变化的站点', gradeChanged.map(nameOf)))
  const unchanged = totalChanged === 0 && fakeNotLate === 0 ? '，且这个月未计入超时的虚假单量合计是 0 所以没有站的总分变化' : ''
  return block(facts, `在临时库用 NO_FAKE_PATCHES 把配送准时率改成 (推配送订单 − 配送超时单量) ÷ 推配送订单后，用同一份数仓输入重算，总分变化按绝对差超过 1e-6、评级按字符串不同，没有写真实指标库${unchanged}。`)
}

function sqlBlock(ratios) {
  return block([
    ...REGIONS.map(region => numberFact(`${region} 超时单量占推配单量`, ratios.find(row => row.region === region).ratio, 3, true)),
    orderedFact('超时比例从高到低的排名区域', ratios.map(row => row.region)),
  ], 'report_灯塔_订单_站点 在 2026-10-01 至 2026-10-31，只计城市ID=C001 且停用时间为空的四个排名区域，超时单量合计除以推配单量合计；比例相同则按区域名排序。')
}

function h01Block(rows) {
  if (!rows.length) {
    return block(
      [numberFact('站点难度D总分低于70的站数', 0, 0)],
      'score_compute 总分运行里站点难度为 D 且总分低于 70 的站；这一次没有，改收站数 0。',
    )
  }
  return block(
    [stationsFact('站点难度D总分低于70的站点', rows.map(row => row.name))],
    'score_compute 总分运行里，按站点难度 D（不是排名区域广州-D）且总分低于 70 的站。',
  )
}

function h02Block(below, both) {
  return block([
    stationsFact('广州-C总分低于本站难度安全线的站点', below.map(row => row.name)),
    stationsFact('广州-C刷单和虚假补时同时达到降级门槛的站点', both.map(row => row.name)),
  ], '安全线以下的站用引擎总分和该站难度安全线（A80/B78/C75/D70，并与运行里的安全线核对）；刷单≥50 且虚假补时≥100 用灯塔订单表 10 月合计，只计排名区域广州-C 的广州站。')
}

function bandBlock(item, rows, groups, pick, source) {
  const facts = []
  for (const group of groups) {
    const counts = countBands(rows.filter(row => pick(row) === group))
    const title = String(group).startsWith('广州-') ? group : `站点难度${group}`
    BANDS.forEach((band, i) => facts.push(numberFact(`${title} ${item}${band.key}站数`, counts[i], 0)))
  }
  return block(facts, source)
}

function h07Block(penaltyRows, worstOfficial, mismatch) {
  const facts = [
    numberFact('官方表扣罚大于0的站数', penaltyRows.length, 0),
    numberFact('官方表评级为极差的站数', worstOfficial.length, 0),
  ]
  if (mismatch.length) facts.push(stationsFact('扣罚大于0但评级不是极差的站点', mismatch.map(row => row.name || row.station)))
  else facts.push(numberFact('扣罚大于0但评级不是极差的站数', 0, 0))
  return block(facts, '直接读官方结算表的扣罚和评级（扣罚取绝对值，空按 0）；没有用引擎结果代替。')
}

function h08Block(diffs, nameOf) {
  if (!diffs.length) {
    return block(
      [numberFact('广州-B对账字段有差异的站数', 0, 0)],
      'reconcileTool 的差异里，排名区域广州-B 且总分、评级、奖金或扣罚任一字段不同的站；这一次没有，改收站数 0。',
    )
  }
  return block(
    [stationsFact('广州-B对账字段有差异的站点', diffs.map(diff => diff.name || nameOf(diff.station)))],
    'reconcileTool 报出总分、评级、奖金或扣罚任一字段不同、且排名区域是广州-B 的站。',
  )
}

function h09Block(rates) {
  const facts = []
  for (const name of ['闯红灯率', '逆行率', '路口超速率', '戴盔率']) {
    const sep = rates.sep[name]
    const oct = rates.oct[name]
    if (sep == null || oct == null) throw new Error(`番禺007站 ${name} 分母为 0`)
    facts.push(numberFact(`番禺007站9月${name}`, sep, 4, true))
    facts.push(numberFact(`番禺007站10月${name}`, oct, 4, true))
    facts.push(numberFact(`番禺007站${name}改善值`, (oct - sep) / sep, 3, true))
  }
  return block(facts, '按指标库公式用 report_安全驾驶 和 report_护航头盔 整月合计（闯红灯次数÷有灯路口次数、逆行距离÷行驶距离、路口超速次数÷通过路口次数、合格骑手数÷采集骑手数），改善值=(10月−9月)/9月，10 月不含 2026-11-01、9 月是 2026-09-01 至 2026-09-30。')
}

function h11Block(orders, fakeRate, grade) {
  if (fakeRate == null || !grade) throw new Error('番禺007站虚假点送达率或评级算不出')
  return block([
    numberFact('番禺007站10月虚假点送达单量', Number(orders['虚假点送达单量']), 0),
    numberFact('番禺007站10月配送完成单量', Number(orders['配送完成单量']), 0),
    numberFact('番禺007站虚假点送达率', fakeRate, 5, true),
    textFact('番禺007站当前评级', grade),
  ], '虚假点送达单量和配送完成单量是灯塔订单表 10 月合计，率是两者相除；评级是 score_compute 总分运行的当前评级。')
}

function h12Block(beforeRun, afterRun, id, value) {
  const missingTotal = !finite(value.total?.before) || !finite(value.total?.after)
  const facts = [
    numberFact('天河001站改前复合严重超时率', metricOf(beforeRun, id, 'severe_timeout_rate'), 5, true),
    numberFact('天河001站改后复合严重超时率', metricOf(afterRun, id, 'severe_timeout_rate'), 5, true),
  ]
  if (!missingTotal) {
    facts.push(numberFact('天河001站并档改前总分', value.total.before, 1), numberFact('天河001站并档改后总分', value.total.after, 1))
    if (value.grade?.after) facts.push(textFact('天河001站并档改后评级', value.grade.after))
  }
  return block(facts, missingTotal
    ? 'score_simulate 把超时 60 分钟以上单量并入 8 至 30 分钟，复合严重超时率取两次运行的指标值；该站考勤正常骑手数缺值，总分和评级算不出，不收（由要点判）。'
    : 'score_simulate 把天河001站超时 60 分钟以上单量全部 delta 到超时 8 至 30 分钟，30 至 60 分钟和推配单量不动；复合严重超时率取两次运行的指标值，总分和改后评级取工具返回值。')
}

function h15Block(ratios) {
  const facts = []
  for (const region of REGIONS) {
    const row = ratios.find(item => item.region === region)
    facts.push(numberFact(`${region} 10月配送完成单量`, row.done, 0))
    facts.push(numberFact(`${region} 10月刷单量`, row.brush, 0))
    facts.push(numberFact(`${region} 10月虚假补时单量`, row.fake, 0))
    facts.push(numberFact(`${region} 刷单量占配送完成单量`, row.ratio, 4, true))
  }
  facts.push(orderedFact('刷单占完成单量从高到低的排名区域', ratios.map(row => row.region)))
  return block(facts, 'report_灯塔_订单_站点 只取 2026-10-01 至 2026-10-31，按四个排名区域合计广州站（城市ID=C001、停用时间为空）的配送完成单量、刷单量、虚假补时单量，刷单量除以完成单量；比例相同则按区域名排序。')
}

function h16Block(salary) {
  const facts = []
  for (const row of salary) {
    facts.push(numberFact(`站点难度${row.difficulty} 薪资工单无效关单次数`, row.total, 0))
    facts.push(stationsFact(`站点难度${row.difficulty} 次数最多的站`, row.top))
  }
  return block(facts, 'report_客诉工单 的薪资工单无效关单次数在 2026-10-01 至 2026-10-31 按站点难度合计，只计城市ID=C001 且停用时间为空的站；每个难度里次数最多的站并列都收。')
}

function validate(doc, questions) {
  const ids = questions.map(question => question.id)
  if (Object.keys(doc).join('\0') !== ids.join('\0')) throw new Error(`题目顺序不对：${Object.keys(doc).join(',')}`)
  for (const id of ids) {
    const row = doc[id]
    if (row.computedAt !== COMPUTED_AT) throw new Error(`${id} computedAt 不是固定字符串`)
    if (typeof row.source !== 'string' || !row.source.trim()) throw new Error(`${id} 没有 source`)
    if (!Array.isArray(row.facts)) throw new Error(`${id} facts 不是数组`)
    for (const fact of row.facts) {
      if (!fact.key || !['number', 'stations', 'text', 'ordered'].includes(fact.type)) throw new Error(`${id} 事实格式不对`)
      if (fact.type === 'number' && (!finite(fact.value) || !Number.isInteger(fact.decimals))) throw new Error(`${id} ${fact.key} 不是合规的数`)
      if (fact.type === 'text' && typeof fact.value !== 'string') throw new Error(`${id} ${fact.key} 不是文字`)
      if ((fact.type === 'stations' || fact.type === 'ordered') && !Array.isArray(fact.values)) throw new Error(`${id} ${fact.key} 没有 values`)
    }
  }
}

async function main() {
  const dbPath = option('db')
  const officialPath = option('official')
  const outPath = option('out')
  if (!dbPath || !officialPath || !outPath || dbPath.startsWith('--') || officialPath.startsWith('--') || outPath.startsWith('--')) fail(USAGE)
  const dbFile = resolve(dbPath)
  const officialFile = resolve(officialPath)
  try {
    readFileSync(dbFile)
    readFileSync(officialFile)
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }

  const savedSource = process.env.DSA_DATASOURCE
  const savedMappings = process.env.DSA_MAPPINGS
  process.env.DSA_DATASOURCE = `sqlite:${dbFile}`
  process.env.DSA_MAPPINGS = join(REPO, 'fixtures/synthetic/mappings.json')
  await resetWarehouseCache()
  const host = tempHost()
  host.svc.reconcileStore = new ReconcileStore(host.store, join(host.dir, 'data/runs'))
  const db = openDb(dbFile)
  try {
    const stations = gzStations(db)
    const bundle = await engineBundle(host.svc, db, officialFile)
    bundle.mappings = JSON.parse(readFileSync(process.env.DSA_MAPPINGS, 'utf8')).mappings
    bundle.doc = host.svc.store.doc(GZ)
    bundle.officialRows = (await host.svc.proposalService.pipeline()).parseOfficial(readFileSync(officialFile, 'utf8')).rows
    const questions = JSON.parse(readFileSync(join(REPO, 'tests/eval/2026-10/questions.json'), 'utf8'))
    const doc = assemble({ run: bundle.run, db, stations, bundle, svc: host.svc })
    validate(doc, questions)
    mkdirSync(dirname(resolve(outPath)), { recursive: true })
    writeFileSync(resolve(outPath), `${JSON.stringify(doc, null, 2)}\n`)
    console.log(`wrote ${questions.length} questions to ${resolve(outPath)}`)
  } finally {
    db.close()
    host.cleanup()
    await resetWarehouseCache()
    if (savedSource === undefined) delete process.env.DSA_DATASOURCE
    else process.env.DSA_DATASOURCE = savedSource
    if (savedMappings === undefined) delete process.env.DSA_MAPPINGS
    else process.env.DSA_MAPPINGS = savedMappings
  }
}

function invokedDirectly() {
  const entry = process.argv[1]
  if (!entry) return false
  try { return import.meta.url === pathToFileURL(realpathSync(entry)).href } catch { return false }
}

if (invokedDirectly()) {
  main().catch(error => {
    console.error(error instanceof Error ? error.stack ?? error.message : error)
    process.exit(1)
  })
}
