// Synthetic "official" settlement for a city, built from the engine's own run with known perturbations, to verify the
// reconcile tool before real official results exist. Not data: nothing here may be mistaken for a settlement.
//   rule     3 stations' totals come from a run with a tweaked scoring rule (severe-timeout anchors)  -> expected cause 规则
//   missing  1 station is absent from the official file                                              -> expected cause 数据批次
//   override 1 station's grade / payout come from a run without the worst-ratio exemption override    -> expected cause 覆盖
// With `perturb: false` the file is the engine's own result and must reconcile at 100%.
// CLI: node tests/reconcile/synthetic.mjs <out.csv> [city=广州] [--perturb]
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runCity } from '../../engine/src/index.ts'
import { adaptSample } from '../../library-host/src/runs.ts'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
export const OVERRIDE = 'override_worst_ratio_exemption'
export const RULE = 'score_severe_timeout_rate'
export const MISSING = 'G15'
export const OVERRIDE_STATION = 'G06'

const round2 = v => (v === null || v === undefined ? null : Math.round(v * 100) / 100)

/** Station rows of a run: id, name, total, grade, bonus, penalty. */
export function rowsOf(result, names) {
  const grades = new Map(result.grades.map(g => [g.station, g]))
  const pay = new Map(result.payout.stations.map(p => [p.station, p]))
  return result.scores.map(s => ({
    station: s.station, name: names[s.station] ?? s.station, total: round2(s.total.value),
    grade: grades.get(s.station)?.grade ?? null, bonus: round2(pay.get(s.station)?.bonus ?? 0), penalty: round2(pay.get(s.station)?.penalty ?? 0),
  }))
}

export const toCsv = rows => ['站点ID,站点名称,总分,评级,奖金,扣罚', ...rows.map(r => [r.station, r.name, r.total ?? '', r.grade ?? '', r.bonus, r.penalty].join(','))].join('\n') + '\n'

/** The library and sample input of a city-month, as the host's run store would use them. */
export function loadCity(entry, doc, sample) {
  return { doc, input: adaptSample(sample, entry) }
}

/**
 * @param doc - library document of the city (dsa-metric-library/2)
 * @param input - city-month input (the engine side of the reconciliation runs on exactly this)
 * @param perturb - false: the engine's own result
 */
export function syntheticOfficial(doc, input, { perturb = true } = {}) {
  const names = Object.fromEntries(input.stations.map(s => [s.id, s.name ?? s.id]))
  const base = runCity(structuredClone(doc), structuredClone(input))
  const rows = rowsOf(base, names)
  if (!perturb) return { rows, csv: toCsv(rows), expected: {} }

  // rule: tighten the severe-timeout anchors; the three stations whose total moves most take the new total.
  const tweaked = structuredClone(doc)
  const rule = tweaked.scoringRules.find(r => r.id === RULE)
  rule.params.anchors = rule.params.anchors.map(a => ({ ...a, value: a.value * 1.5 }))
  const tweakedRows = new Map(rowsOf(runCity(tweaked, structuredClone(input)), names).map(r => [r.station, r]))
  const byId = new Map(rows.map(r => [r.station, r]))
  const moved = rows
    .filter(r => ![MISSING, OVERRIDE_STATION].includes(r.station) && r.total !== null && tweakedRows.get(r.station).total !== null)
    .map(r => ({ id: r.station, delta: Math.abs(tweakedRows.get(r.station).total - r.total) }))
    .sort((a, b) => b.delta - a.delta || a.id.localeCompare(b.id)).slice(0, 3).map(m => m.id)
  for (const id of moved) byId.get(id).total = tweakedRows.get(id).total

  // override: grade and payout of one station as without the exemption override.
  const without = structuredClone(doc)
  without.overrides = without.overrides.filter(o => o.id !== OVERRIDE)
  const noOverride = new Map(rowsOf(runCity(without, structuredClone(input)), names).map(r => [r.station, r]))
  const target = byId.get(OVERRIDE_STATION)
  Object.assign(target, { total: noOverride.get(OVERRIDE_STATION).total, grade: noOverride.get(OVERRIDE_STATION).grade, bonus: noOverride.get(OVERRIDE_STATION).bonus, penalty: noOverride.get(OVERRIDE_STATION).penalty })

  const out = rows.filter(r => r.station !== MISSING)
  return { rows: out, csv: toCsv(out), expected: { rule: moved, missing: [MISSING], override: [OVERRIDE_STATION], ruleId: RULE, overrideId: OVERRIDE } }
}

// CLI: write the file the demo reconciles against.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [out, city = '广州'] = process.argv.slice(2).filter(a => !a.startsWith('--'))
  if (!out) { console.error('usage: node tests/reconcile/synthetic.mjs <out.csv> [city] [--perturb]'); process.exit(2) }
  const index = JSON.parse(readFileSync(join(REPO, 'data/library/index.json'), 'utf8'))
  const entry = index.find(e => e.scope.values[0] === city)
  const doc = JSON.parse(readFileSync(join(REPO, 'data/library', entry.dir, 'library.json'), 'utf8'))
  const sample = JSON.parse(readFileSync(join(REPO, 'engine/fixtures/sample-city.json'), 'utf8'))
  const { input } = loadCity(entry, doc, sample)
  writeFileSync(out, syntheticOfficial(doc, input, { perturb: process.argv.includes('--perturb') }).csv)
  console.log(`wrote ${out}`)
}
