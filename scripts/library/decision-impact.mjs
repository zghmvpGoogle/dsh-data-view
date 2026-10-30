#!/usr/bin/env node
// 决策影响（docs/review-2026-10-29.md §6.7）：每条决策的每个备选理解，在合成数仓上和现行决策各算一遍，
// 得出评级变化的站数、总分变化的站数、奖惩总变化和单站最大变化，按影响分级（高 / 中 / 低）。
// 结果写进 data/library/decisions/<period>.impact.json，审核队列按它排序，高影响的决策不再按置信度自动通过。
// 数是合成数据算的，只用于排序，不是真实经营影响。
//
// 备选从哪来
//   决策表里写了 alternatives：[{label, decision, patches}]，patches 写法同 decisions[].patches（另有
//     {op: 'remove', target} 删掉一个对象）
//   没写但决策有 patches：默认备选“不采用这条决策”，按库的 changeLog 把这条决策改过的字段退回抽取时的值
//   两者都没有：没有可计算的备选，影响记为“无备选”，审核仍按置信度
//
// 用法
//   node scripts/library/decision-impact.mjs [--period 2026-10] [--check]
//   --check 只核对影响文件和当前的决策表、库、引擎是否对得上，对不上退出码 1
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getPath, KINDS, setPath } from './apply-decisions-core.mjs'
import { runCity } from '../../engine/src/index.ts'
import { engineVersion } from '../../library-host/src/runs.ts'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../synthetic/warehouse.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
export const IMPACT_FORMAT = 'dsa-decision-impact/1'
/** The synthetic month the impact is computed on (the eval warehouse's generator settings). */
export const IMPACT_WAREHOUSE = { city: '广州', stations: 60, seed: 20261018 }
/** Levels (review §6.7, adjustable): high needs a person, low (no alternative changes anything) passes. */
export const IMPACT_THRESHOLDS = { gradeStations: 3, payout: 1000 }

const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex').slice(0, 16)
const read = rel => JSON.parse(readFileSync(join(REPO, rel), 'utf8'))

/** What the impact file was computed from; a change in any of them makes it stale. */
export function impactInputs(period, repo = REPO) {
  const index = JSON.parse(readFileSync(join(repo, 'data/library/index.json'), 'utf8')).filter(e => e.period === period)
  return {
    table: hash(readFileSync(join(repo, 'data/library/decisions', `${period}.json`), 'utf8')),
    libraries: Object.fromEntries(index.map(e => [e.versionId, hash(readFileSync(join(repo, 'data/library', e.dir, 'library.json'), 'utf8'))])),
    engine: engineVersion(repo),
    warehouse: IMPACT_WAREHOUSE,
  }
}

const objects = lib => [...KINDS.flatMap(kind => lib[kind] ?? []), ...(lib.aggregation ? [lib.aggregation] : [])]

/** The decision has been applied to this library (an issue it resolved). */
function appliedTo(lib, key) {
  return (lib.validationIssues ?? []).some(i => i.resolution?.decisionKey === key)
}

/** The default alternative: the fields this decision changed, back to the values the extraction had. */
export function derivedAlternative(lib, decision) {
  const tag = `（${decision.key}）`
  const log = (lib.changeLog ?? []).filter(c => String(c.reason ?? '').includes(tag))
  const patches = []
  for (const patch of decision.patches ?? []) {
    if (patch.op === 'addObject') {
      if (log.some(c => c.target === patch.value.id && c.field === '*')) patches.push({ op: 'remove', target: patch.value.id })
      continue
    }
    const first = log.find(c => c.target === patch.target && c.field === patch.path)
    if (first) patches.push({ op: 'set', target: patch.target, path: patch.path, value: first.before })
  }
  return patches.length ? { label: '不采用这条决策（字段退回抽取时的值）', derived: true, patches } : null
}

/** Apply alternative patches to a copy of the library. */
export function applyAlternative(lib, patches) {
  const copy = structuredClone(lib)
  for (const patch of patches) {
    if (patch.op === 'remove') {
      for (const kind of KINDS) if (Array.isArray(copy[kind])) copy[kind] = copy[kind].filter(o => o.id !== patch.target)
      continue
    }
    const target = objects(copy).find(o => o.id === patch.target)
    if (!target) throw new Error(`对象 ${patch.target} 不存在`)
    if (patch.op === 'set') setPath(target, patch.path, structuredClone(patch.value))
    else if (patch.op === 'append') setPath(target, patch.path, `${getPath(target, patch.path) ?? ''}${patch.value}`)
    else throw new Error(`备选不支持 ${patch.op}`)
  }
  return copy
}

const totalOf = s => (typeof s?.total?.value === 'number' ? s.total.value : null)

/** How far two runs of the same input differ. */
export function compareRuns(base, alt) {
  const grade = new Map(alt.grades.map(g => [g.station, g.grade]))
  const total = new Map(alt.scores.map(s => [s.station, totalOf(s)]))
  const net = new Map(alt.payout.stations.map(p => [p.station, p.net]))
  let gradeStations = 0, totalStations = 0, payout = 0, maxStation = 0
  for (const g of base.grades) if ((grade.get(g.station) ?? null) !== g.grade) gradeStations++
  for (const s of base.scores) {
    const a = total.get(s.station) ?? null, b = totalOf(s)
    if ((a === null) !== (b === null) || (a !== null && Math.abs(a - b) > 1e-9)) totalStations++
  }
  const stations = new Set([...base.payout.stations.map(p => p.station), ...net.keys()])
  const baseNet = new Map(base.payout.stations.map(p => [p.station, p.net]))
  for (const station of stations) {
    const d = Math.abs((net.get(station) ?? 0) - (baseNet.get(station) ?? 0))
    payout += d
    maxStation = Math.max(maxStation, d)
  }
  return { gradeStations, totalStations, payout: Math.round(payout * 100) / 100, maxStation: Math.round(maxStation * 100) / 100 }
}

/**
 * The level from the largest effect of any alternative in any city: high at the thresholds (or an alternative the
 * engine cannot compute), medium below them, low when nothing moves for an alternative written in the table although
 * the month reaches the objects it changes, untested when nothing moves otherwise, none without alternatives.
 */
export function impactLevel(effects) {
  if (!effects.length) return 'none'
  if (effects.some(e => e.error)) return 'high'
  if (effects.some(e => e.gradeStations >= IMPACT_THRESHOLDS.gradeStations || e.payout >= IMPACT_THRESHOLDS.payout)) return 'high'
  if (effects.some(e => e.gradeStations || e.totalStations || e.payout)) return 'medium'
  // only an alternative someone wrote down shows the other reading gives the same result; the derived one (the patches
  // undone) often reverts wording only, so its zero says nothing about the interpretation
  return effects.some(e => e.exercised && !e.derived) ? 'low' : 'untested'
}

/** Objects the runs evaluated (trace objects), so a zero difference can be told from a rule the month never reached. */
function touched(...runs) {
  const out = new Set()
  for (const run of runs) for (const trace of Object.values(run.traces ?? {})) if (trace?.object) out.add(trace.object)
  return out
}

/** The objects an alternative changes, and the ones the decision's issues name. */
function changedObjects(lib, decision, alt) {
  const ids = new Set((alt.patches ?? []).map(p => p.target ?? p.value?.id).filter(Boolean))
  for (const issue of lib.validationIssues ?? []) if (issue.resolution?.decisionKey === decision.key) for (const ref of issue.refs ?? []) ids.add(ref)
  return ids
}

/** The synthetic city input, relabelled to another city the way the run store relabels the sample. */
function relabel(input, city, versionId) {
  const copy = structuredClone(input)
  copy.versionId = versionId
  for (const station of copy.stations) {
    const region = station.group?.['排名区域']
    if (typeof region === 'string') station.group['排名区域'] = region.replace(/^[^-]+-/, `${city}-`)
  }
  return copy
}

export async function computeImpact(period) {
  const table = read(`data/library/decisions/${period}.json`)
  const index = read('data/library/index.json').filter(e => e.period === period)
  const dir = mkdtempSync(join(tmpdir(), 'dsa-impact-'))
  try {
    const dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { ...IMPACT_WAREHOUSE, period })
    const ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    const home = index.find(e => e.scope.values.includes(IMPACT_WAREHOUSE.city))
    const mappings = read('fixtures/synthetic/mappings.json').mappings
    const { input } = await buildCityInput({ ds, mappings, lib: read(`data/library/${home.dir}/library.json`), city: IMPACT_WAREHOUSE.city, period })
    await ds.close()

    const libs = index.map(e => ({ entry: e, city: e.versionId.split(':')[1], lib: read(`data/library/${e.dir}/library.json`) }))
    const base = new Map(libs.map(({ entry, city, lib }) => [entry.versionId, runCity(lib, relabel(input, city, entry.versionId))]))
    const decisions = {}
    for (const decision of table.decisions) {
      const alternatives = []
      const given = decision.alternatives ?? null
      for (const { entry, city, lib } of libs) {
        if (!appliedTo(lib, decision.key)) continue
        const list = given ?? [derivedAlternative(lib, decision)].filter(Boolean)
        list.forEach((alt, i) => {
          let effect
          // a reading the engine cannot express (patches left empty, the reason in note) cannot be computed: it is not "no
          // change", and must stay for a person to review
          if (!alt.derived && !(alt.patches ?? []).length) effect = { error: `引擎表达不了这种读法，补丁为空${alt.note ? `：${alt.note}` : ''}` }
          else try {
            const before = base.get(entry.versionId)
            const after = runCity(applyAlternative(lib, alt.patches ?? []), relabel(input, city, entry.versionId))
            const seen = touched(before, after)
            effect = { ...compareRuns(before, after), exercised: [...changedObjects(lib, decision, alt)].some(id => seen.has(id)), ...(alt.derived ? { derived: true } : {}) }
          } catch (error) {
            effect = { error: error instanceof Error ? error.message : String(error) }
          }
          const row = alternatives[i] ??= { label: alt.label, ...(alt.decision ? { decision: alt.decision } : {}), source: given ? 'table' : 'derived', cities: {} }
          row.cities[city] = effect
        })
      }
      const effects = alternatives.flatMap(a => Object.values(a.cities))
      const worst = effects.filter(e => !e.error)
      decisions[decision.key] = {
        level: impactLevel(effects),
        gradeStations: Math.max(0, ...worst.map(e => e.gradeStations)),
        totalStations: Math.max(0, ...worst.map(e => e.totalStations)),
        payout: Math.max(0, ...worst.map(e => e.payout)),
        maxStation: Math.max(0, ...worst.map(e => e.maxStation)),
        alternatives,
        ...(effects.length ? {} : { note: '没有可计算的备选：决策表没写 alternatives，也没有补丁可以退回' }),
      }
    }
    return {
      format: IMPACT_FORMAT, period,
      basis: `合成数仓（${IMPACT_WAREHOUSE.city} ${IMPACT_WAREHOUSE.stations} 站，seed ${IMPACT_WAREHOUSE.seed}，其他城市沿用同一份输入、改排名区域城市名）：合成数据，仅用于排序`,
      thresholds: IMPACT_THRESHOLDS,
      inputs: impactInputs(period),
      decisions,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2)
  const period = args.includes('--period') ? args[args.indexOf('--period') + 1] : '2026-10'
  const file = join(REPO, 'data/library/decisions', `${period}.impact.json`)
  if (args.includes('--check')) {
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    const same = JSON.stringify(stored.inputs) === JSON.stringify(impactInputs(period))
    console.log(same ? `${period} 的决策影响是最新的` : `${period} 的决策影响过期了：重新运行 node scripts/library/decision-impact.mjs --period ${period}`)
    process.exit(same ? 0 : 1)
  }
  const impact = await computeImpact(period)
  writeFileSync(file, `${JSON.stringify(impact, null, 2)}\n`)
  const counts = { high: 0, medium: 0, low: 0, untested: 0, none: 0 }
  for (const d of Object.values(impact.decisions)) counts[d.level]++
  console.log(`${file}：高 ${counts.high}、中 ${counts.medium}、低 ${counts.low}、合成数据未触发 ${counts.untested}、无备选 ${counts.none}（合成数据，仅用于排序）`)
  for (const [key, d] of Object.entries(impact.decisions)) console.log(`  ${d.level.padEnd(6)} ${key}：评级变 ${d.gradeStations} 站，总分变 ${d.totalStations} 站，奖惩变 ${d.payout}，单站最大 ${d.maxStation}${d.alternatives.some(a => Object.values(a.cities).some(e => e.error)) ? '（有备选算不出）' : ''}`)
}
