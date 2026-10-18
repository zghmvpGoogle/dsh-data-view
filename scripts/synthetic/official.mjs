// Synthetic official settlement for a warehouse truth file.
// plant:false writes the engine's own result. plant:true writes a second settlement with known differences
// (映射 / 规则 / 覆盖 / 数据批次) and a manifest of the expected cause.
//
// The reconcile tool attributes 映射 only when the engine could not score an assessed item. A different official
// measure value alone is read as 规则. --plant therefore also nulls that measure in warehouse.db so the engine
// side is missing it; makeOfficial simulates the same gap on a copy of truth.
//
// CLI: node scripts/synthetic/official.mjs <数仓目录（含 truth.json）> [--plant] [--city 广州] [--period 2026-10]
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseOfficial, reconcile, runCity } from '../../engine/src/index.ts'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')

export const MAPPING_MEASURE = 'normal_attendance_riders'
export const MAPPING_TABLE = 'report_骑手月度'
export const MAPPING_COLUMN = '有排班且考勤正常骑手数'
const RULE_ID = 'score_severe_timeout_rate'
const OVERRIDE_ID = 'override_worst_ratio_exemption'
const EXTRA_ID = 'Z900'
const MAP_COUNT = 2
const RULE_COUNT = 3

const round2 = v => (v === null || v === undefined || Number.isNaN(v) ? null : Math.round(v * 100) / 100)

function rowsOf(result, names) {
  const grades = new Map(result.grades.map(g => [g.station, g]))
  const pay = new Map(result.payout.stations.map(p => [p.station, p]))
  return result.scores.map(s => ({
    station: s.station,
    name: names[s.station] ?? s.station,
    total: round2(typeof s.total.value === 'number' ? s.total.value : null),
    grade: grades.get(s.station)?.grade ?? null,
    bonus: round2(pay.get(s.station)?.bonus ?? 0),
    penalty: round2(pay.get(s.station)?.penalty ?? 0),
  }))
}

export const toCsv = rows => ['站点ID,站点名称,总分,评级,奖金,扣罚', ...rows.map(r => [r.station, r.name, r.total ?? '', r.grade ?? '', r.bonus, r.penalty].join(','))].join('\n') + '\n'

function touchedIds(result) {
  const ids = new Set()
  for (const score of result.scores ?? []) for (const id of score.appliedOverrides ?? []) ids.add(score.station)
  for (const grade of result.grades ?? []) {
    const trace = result.traces[grade.trace]
    if (trace?.overrides?.some(id => String(id).startsWith('override_'))) ids.add(grade.station)
  }
  for (const pay of result.payout?.stations ?? []) {
    const trace = result.traces[pay.trace]
    if (trace?.overrides?.some(id => String(id).startsWith('override_'))) ids.add(pay.station)
  }
  return ids
}

// Stations whose score, grade or payout trace carries the override.
function touchedBy(result, id) {
  const ids = new Set()
  for (const score of result.scores ?? []) if ((score.appliedOverrides ?? []).includes(id)) ids.add(score.station)
  for (const grade of result.grades ?? []) if (result.traces[grade.trace]?.overrides?.includes(id)) ids.add(grade.station)
  for (const pay of result.payout?.stations ?? []) if (result.traces[pay.trace]?.overrides?.includes(id)) ids.add(pay.station)
  return ids
}

// A different official caliber. Keep it distinct so the planted total cannot collapse back to the engine value.
function otherCaliber(value) {
  const next = Math.round(Number(value) * 0.5)
  return next === value ? value + 1 : next
}

function withoutMeasure(truth, stations) {
  const input = structuredClone(truth)
  const drop = new Set(stations)
  for (const station of input.stations) if (drop.has(station.id)) delete station.measures[MAPPING_MEASURE]
  return input
}

function withTweakedRule(lib) {
  const tweaked = structuredClone(lib)
  const rule = tweaked.scoringRules.find(item => item.id === RULE_ID)
  if (!rule?.params?.anchors?.every(anchor => typeof anchor.value === 'number')) throw new Error(`找不到可调整锚点的计分规则 ${RULE_ID}`)
  rule.params.anchors = rule.params.anchors.map(anchor => ({ ...anchor, value: anchor.value * 1.5 }))
  return tweaked
}

// Same mapping status backtest passes into reconcileText (data/library/mappings.json, not the synthetic file).
function libraryMappingOf() {
  const doc = JSON.parse(readFileSync(join(REPO, 'data/library/mappings.json'), 'utf8'))
  const measures = (doc.mappings ?? []).filter(row => row.kind === 'measure')
  return id => {
    const row = measures.find(item => item.target === id)
    return !row ? 'unmapped' : row.verification || row.state === 'verified' ? 'verified' : 'mapped'
  }
}

function assertAttributed(lib, engineInput, engineResult, csv, manifest, names) {
  const official = parseOfficial(csv)
  const overrideNames = Object.fromEntries((lib.overrides ?? []).map(item => [item.id, item.name ?? item.id]))
  const probe = overrideId => {
    if (!(lib.overrides ?? []).some(item => item.id === overrideId)) return null
    const next = structuredClone(lib)
    next.overrides = next.overrides.filter(item => item.id !== overrideId)
    return runCity(next, structuredClone(engineInput))
  }
  const report = reconcile({
    result: engineResult, official, names, tolerance: 0.01, mappingOf: libraryMappingOf(), probe, overrideNames,
  })
  const byStation = new Map(report.diffs.map(diff => [diff.station, diff]))
  const planted = new Set(manifest.map(item => item.station))
  const problems = []
  for (const item of manifest) {
    const diff = byStation.get(item.station)
    const preferred = diff?.candidates?.[0]?.cause
    if (!diff || (diff.cause !== item.cause && preferred !== item.cause)) {
      problems.push(`${item.station} 期望 ${item.cause}，实际 ${diff ? `${diff.cause}（首选 ${preferred ?? '—'}）` : '无差异'}`)
    }
  }
  for (const diff of report.diffs) if (!planted.has(diff.station)) problems.push(`${diff.station} 未植入却有差异（${diff.cause}）`)
  if (problems.length) throw new Error(`植入差异未能按预期归因：${problems.join('；')}`)
}

/**
 * Official CSV (and, when plant is true, the manifest) for one city-month truth.
 * Planted 映射 rows assume the caller also nulls `MAPPING_COLUMN` for those stations (`applyMappingGap`);
 * the CLI does that. Without the gap the engine still has the measure and reconcile attributes 规则.
 * @param {{ truth: any, lib: any, plant?: boolean }} args
 * @returns {{ csv: string, manifest: Array<{ station: string, cause: string, how: string }> }}
 */
export function makeOfficial({ truth, lib, plant = false }) {
  if (!Array.isArray(truth?.stations) || truth.stations.length === 0) throw new Error('truth.stations 是空的')
  if (!Array.isArray(lib?.scoringRules)) throw new Error('指标库缺少 scoringRules')
  const names = Object.fromEntries(truth.stations.map(station => [station.id, station.name ?? station.id]))
  const own = runCity(structuredClone(lib), structuredClone(truth))
  if (!plant) return { csv: toCsv(rowsOf(own, names)), manifest: [] }

  const touched = touchedIds(own)
  const mapStations = truth.stations
    .filter(station => !touched.has(station.id) && station.facts?.newStationDays == null && station.measures?.[MAPPING_MEASURE] != null)
    .map(station => station.id)
    .sort()
    .slice(0, MAP_COUNT)
  if (mapStations.length < MAP_COUNT) throw new Error('没有足够的站点用来植入映射差异')

  const gapped = withoutMeasure(truth, mapStations)
  const engineResult = runCity(structuredClone(lib), structuredClone(gapped))
  for (const id of mapStations) {
    const score = engineResult.scores.find(item => item.station === id)
    const gaps = (score?.items ?? []).filter(item => item.assessed && item.score.value === null && (item.score.missing || item.metric?.missing))
    if (!gaps.length) throw new Error(`${id} 去掉 ${MAPPING_MEASURE} 后仍能算出考核项，无法归因到映射`)
  }

  const caliber = {}
  const altInput = structuredClone(truth)
  for (const station of altInput.stations) {
    if (!mapStations.includes(station.id)) continue
    const before = station.measures[MAPPING_MEASURE]
    station.measures[MAPPING_MEASURE] = otherCaliber(before)
    caliber[station.id] = { before, after: station.measures[MAPPING_MEASURE] }
  }
  const altRows = new Map(rowsOf(runCity(structuredClone(lib), altInput), names).map(row => [row.station, row]))
  const tweakedRows = new Map(rowsOf(runCity(withTweakedRule(lib), structuredClone(gapped)), names).map(row => [row.station, row]))
  const engineRows = new Map(rowsOf(engineResult, names).map(row => [row.station, row]))
  const gappedTouched = touchedIds(engineResult)
  const reserved = new Set(mapStations)
  const ruleStations = [...engineRows.values()]
    .filter(row => !reserved.has(row.station) && !gappedTouched.has(row.station) && row.total != null && tweakedRows.get(row.station)?.total != null)
    .map(row => ({ id: row.station, delta: Math.abs(tweakedRows.get(row.station).total - row.total) }))
    .filter(item => item.delta > 0.01)
    .sort((a, b) => b.delta - a.delta || a.id.localeCompare(b.id))
    .slice(0, RULE_COUNT)
    .map(item => item.id)
  if (ruleStations.length < RULE_COUNT) throw new Error('规则扰动没有影响到足够的站点')
  for (const id of ruleStations) reserved.add(id)

  // 覆盖: prefer the worst-ratio exemption; libraries without it (or where it changes nothing) use another override
  const candidates = [OVERRIDE_ID, ...(lib.overrides ?? []).map(item => item.id).filter(id => id !== OVERRIDE_ID)]
    .filter(id => (lib.overrides ?? []).some(item => item.id === id))
  let overrideId = null
  let overrideStation = null
  let noOverrideRows = null
  for (const id of candidates) {
    const without = structuredClone(lib)
    without.overrides = without.overrides.filter(item => item.id !== id)
    const rows = new Map(rowsOf(runCity(without, structuredClone(gapped)), names).map(row => [row.station, row]))
    const station = [...touchedBy(engineResult, id)].sort().find(sid => {
      if (reserved.has(sid)) return false
      const current = engineRows.get(sid)
      const alt = rows.get(sid)
      return current && alt && (current.grade !== alt.grade || current.total !== alt.total || current.bonus !== alt.bonus || current.penalty !== alt.penalty)
    })
    if (station) { overrideId = id; overrideStation = station; noOverrideRows = rows; break }
  }
  if (!overrideStation) throw new Error('没有站点能靠去掉某条覆盖规则复现官方结果')
  reserved.add(overrideStation)

  const missingStation = [...engineRows.keys()].filter(id => !reserved.has(id)).sort()[0]
  if (!missingStation) throw new Error('没有站点可以用来植入数据批次差异')
  if (engineRows.has(EXTRA_ID)) throw new Error(`${EXTRA_ID} 已在引擎站点里，不能当作官方多出的站`)

  const officialRows = [...engineRows.values()].filter(row => row.station !== missingStation).map(row => ({ ...row }))
  const byId = new Map(officialRows.map(row => [row.station, row]))
  for (const id of mapStations) Object.assign(byId.get(id), altRows.get(id))
  for (const id of ruleStations) byId.get(id).total = tweakedRows.get(id).total
  Object.assign(byId.get(overrideStation), noOverrideRows.get(overrideStation))
  officialRows.push({ station: EXTRA_ID, name: '官方多出站', total: 70, grade: '合格', bonus: 0, penalty: 0 })

  const manifest = [
    ...mapStations.map(id => ({
      station: id,
      cause: '映射',
      how: `官方对 ${MAPPING_MEASURE} 用另一口径（${caliber[id].before} → ${caliber[id].after}）重算；数仓「${MAPPING_TABLE}」的「${MAPPING_COLUMN}」被置空，引擎缺值算不出`,
    })),
    ...ruleStations.map(id => ({
      station: id,
      cause: '规则',
      how: `官方把 ${RULE_ID} 的锚点放大 1.5 倍后重算总分`,
    })),
    {
      station: overrideStation,
      cause: '覆盖',
      how: `官方未触发 ${overrideId}（${(lib.overrides ?? []).find(item => item.id === overrideId)?.name ?? overrideId}），评级和奖惩按去掉该覆盖后的结果`,
    },
    { station: missingStation, cause: '数据批次', how: '官方结果少了这个站' },
    { station: EXTRA_ID, cause: '数据批次', how: '官方多了引擎没有的站' },
  ]
  const csv = toCsv(officialRows)
  assertAttributed(lib, gapped, engineResult, csv, manifest, { ...names, [EXTRA_ID]: '官方多出站' })
  return { csv, manifest }
}

/** Null the planted measure so buildCityInput matches the gapped truth makeOfficial scored. */
export function applyMappingGap(dbPath, stations, period) {
  if (!stations?.length) return
  const db = new DatabaseSync(dbPath)
  try {
    const stmt = db.prepare(`update "${MAPPING_TABLE}" set "${MAPPING_COLUMN}" = null where "站点ID" = ? and "月份" = ?`)
    for (const id of stations) {
      const info = stmt.run(id, period)
      if (!info.changes) throw new Error(`数仓里没有 ${id} 在 ${period} 的「${MAPPING_TABLE}」行，无法植入映射缺值`)
    }
  } finally {
    db.close()
  }
}

function loadLibrary(city, period) {
  const index = JSON.parse(readFileSync(join(REPO, 'data/library/index.json'), 'utf8'))
  const entry = index.find(item => item.period === period && (item.scope?.values ?? []).includes(city))
  if (!entry) throw new Error(`指标库里没有 ${period} 的 ${city}`)
  return JSON.parse(readFileSync(join(REPO, 'data/library', entry.dir, 'library.json'), 'utf8'))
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
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next == null || next.startsWith('--')) opts[key] = true
    else {
      opts[key] = next
      i += 1
    }
  }
  return { positional, opts }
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

function main(argv) {
  const { positional, opts } = parseArgs(argv)
  const dir = positional[0]
  if (!dir) {
    console.error('用法: node scripts/synthetic/official.mjs <数仓目录（含 truth.json）> [--plant] [--city 广州] [--period 2026-10]')
    process.exit(2)
  }
  const city = opts.city ?? '广州'
  const period = opts.period ?? '2026-10'
  const plant = opts.plant === true || opts.plant === 'true'
  const root = resolve(dir)
  const truthPath = join(root, 'truth.json')
  const dbPath = join(root, 'warehouse.db')
  if (!existsSync(truthPath)) {
    console.error(`找不到 ${truthPath}`)
    process.exit(2)
  }
  let truth
  try { truth = JSON.parse(readFileSync(truthPath, 'utf8')) } catch (error) {
    console.error(`truth.json 读不了：${error.message}`)
    process.exit(2)
  }
  if (truth.facts?.city && truth.facts.city !== city) {
    console.error(`truth.json 的城市是 ${truth.facts.city}，与 --city ${city} 不符`)
    process.exit(2)
  }
  if (truth.facts?.period && truth.facts.period !== period) {
    console.error(`truth.json 的期间是 ${truth.facts.period}，与 --period ${period} 不符`)
    process.exit(2)
  }
  if (plant && !existsSync(dbPath)) {
    console.error(`找不到 ${dbPath}，无法植入映射缺值`)
    process.exit(2)
  }
  let lib
  try { lib = loadLibrary(city, period) } catch (error) {
    console.error(error.message)
    process.exit(2)
  }
  let made
  try { made = makeOfficial({ truth, lib, plant }) } catch (error) {
    console.error(error.message)
    process.exit(2)
  }
  if (plant) {
    const gapStations = made.manifest.filter(item => item.cause === '映射').map(item => item.station)
    try { applyMappingGap(dbPath, gapStations, period) } catch (error) {
      console.error(error.message)
      process.exit(2)
    }
    writeFileSync(join(root, 'manifest.json'), `${JSON.stringify(made.manifest, null, 2)}\n`)
    writeFileSync(join(root, 'official.csv'), made.csv)
    console.log(`写出 ${join(root, 'official.csv')} 和 manifest.json（${made.manifest.length} 处差异）；已把 ${gapStations.join('、')} 的「${MAPPING_COLUMN}」置空`)
    return
  }
  writeFileSync(join(root, 'official.csv'), made.csv)
  console.log(`写出 ${join(root, 'official.csv')}（引擎在真值上的原样结果）`)
}

if (invokedDirectly()) main(process.argv.slice(2))
