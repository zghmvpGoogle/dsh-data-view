// 独立复算全量比对（Phase 3.2，合成数据）：data/independent/<期间>/<城市>/ 里的 recompute.sql、grades.sql 是只看方案原文
// （材料包 scheme.txt + data.db，见 independent-pack.mjs）写的复算。对每个有复算的城市重新生成材料包、跑复算、和引擎逐站比，
// 按字段计数写 summary.json；conclusions.json 给每个有分歧的字段写结论（引擎错 / 复算错 / 原文歧义→决策表）。
// 改了引擎、库或决策表后重跑；--check 只比较不写，summary 过期或有字段没写结论时退出码非 0。
// 用法：node scripts/verify/independent-run.mjs [--period 2026-10] [--check]
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareCity, sqlDirOf } from './independent-compare.mjs'

const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '../..')
export const VERDICTS = ['引擎错', '复算错', '原文歧义', '数据缺列', '表示不同']

/** Counts by field of every city that has a recompute, in index order. */
export async function independentSummary(period) {
  const index = JSON.parse(readFileSync(join(REPO, 'data/library/index.json'), 'utf8')).filter(e => e.period === period)
  const cities = {}
  for (const entry of index) {
    const city = entry.versionId.split(':')[1]
    if (!existsSync(join(sqlDirOf(period, city), 'recompute.sql'))) continue
    const { full, graded } = await compareCity(entry, period)
    const round = o => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
    cities[city] = { stations: full.stations, differences: full.diffs.length, byField: round(full.byField), onEngineTotals: { differences: graded.diffs.length, byField: round(graded.byField) } }
  }
  return { period, note: '合成数据：引擎与独立复算（只看方案原文）逐站比对的分歧计数；onEngineTotals 是把复算的总分换成引擎总分后只比评级奖惩', cities }
}

/** Fields that differ in some city but have no conclusion, and conclusions with an unknown verdict. */
export function conclusionProblems(summary, conclusions) {
  const problems = []
  const fields = new Set(Object.values(summary.cities).flatMap(c => [...Object.keys(c.byField), ...Object.keys(c.onEngineTotals.byField)]))
  for (const field of fields) if (!conclusions.fields?.[field]?.length) problems.push(`${field}：有分歧但没有结论`)
  for (const [field, list] of Object.entries(conclusions.fields ?? {})) {
    for (const c of list) if (!VERDICTS.includes(c.verdict)) problems.push(`${field}：结论类型“${c.verdict}”不在 ${VERDICTS.join('、')} 里`)
  }
  return problems
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const k = args.indexOf('--period')
  const period = k >= 0 ? args[k + 1] : '2026-10'
  const file = join(REPO, 'data/independent', period, 'summary.json')
  const summary = await independentSummary(period)
  const text = `${JSON.stringify(summary, null, 2)}\n`
  const conclusionsFile = join(REPO, 'data/independent', period, 'conclusions.json')
  const problems = conclusionProblems(summary, existsSync(conclusionsFile) ? JSON.parse(readFileSync(conclusionsFile, 'utf8')) : {})
  for (const [city, c] of Object.entries(summary.cities)) console.log(`${city}：${c.stations} 站，分歧 ${c.differences} 处；总分取引擎后评级奖惩分歧 ${c.onEngineTotals.differences} 处`)
  for (const p of problems) console.log(`  缺结论 ${p}`)
  if (args.includes('--check')) {
    const stale = !existsSync(file) || readFileSync(file, 'utf8') !== text
    if (stale) console.log(`${file} 过期，重跑 node scripts/verify/independent-run.mjs --period ${period}`)
    process.exit(stale || problems.length ? 1 : 0)
  }
  writeFileSync(file, text)
  if (problems.length) process.exit(1)
}
