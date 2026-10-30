// 独立复算与引擎逐站比对（review §6.8.1，Phase 3.2，合成数据）：同一份材料包（independent-pack.mjs）上，
// 引擎的考核项得分、总分、评级、奖金、扣罚和复算 SQL 的结果逐站对照，列出每一处不一致。比两遍：一遍全用复算自己的结果；
// 一遍把复算的总分换成引擎的总分再跑 grades.sql，只看评级和奖惩，把“分算得不一样”和“评级奖惩规则读得不一样”分开。
// 复算 SQL 在 data/independent/<期间>/<城市>/；每次在新生成的材料包上跑，不依赖保存的 data.db。
// 用法：node scripts/verify/independent-compare.mjs <城市> [--sql <复算目录>] [--period 2026-10] [--json]
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { runCity } from '../../engine/src/index.ts'
import { cityInput, writePack } from './independent-pack.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
export const TOLERANCE = { score: 0.05, money: 0.05 }

const num = v => (v === null || v === undefined || v === '' ? null : Number(v))
const differs = (a, b, tol) => (a === null) !== (b === null) || (a !== null && Math.abs(a - b) > tol)

/**
 * Engine side: per station the item scores by item name, the total, the grade, the bonus and the penalty. 调级项
 * (category grade) have no score of their own; they show in the grade, so they are left out of the item comparison.
 */
export function engineSide(lib, input) {
  const result = runCity(structuredClone(lib), structuredClone(input))
  const grade = new Map(result.grades.map(g => [g.station, g.grade]))
  const pay = new Map(result.payout.stations.map(p => [p.station, p]))
  return new Map(result.scores.map(s => [s.station, {
    items: new Map(s.items.filter(i => i.category !== 'grade').map(i => [i.item, num(i.score.value)])),
    weights: new Map(s.items.map(i => [i.item, num(i.effectiveWeight ?? i.weight)])),
    total: num(s.total.value),
    grade: grade.get(s.station) ?? null,
    bonus: pay.has(s.station) ? num(pay.get(s.station).bonus) : null,
    penalty: pay.has(s.station) ? num(pay.get(s.station).penalty) : null,
  }]))
}

/** Recompute side, from the tables the SQL built (missing tables give nulls). */
export function recomputeSide(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  const rows = sql => { try { return db.prepare(sql).all() } catch { return [] } }
  const out = new Map()
  const at = id => out.get(id) ?? out.set(id, { items: new Map(), total: null, grade: null, bonus: null, penalty: null }).get(id)
  for (const r of rows('SELECT 站点编号, 考核项, 得分 FROM item_scores')) at(r['站点编号']).items.set(String(r['考核项']).trim(), num(r['得分']))
  for (const r of rows('SELECT 站点编号, 总分 FROM totals')) at(r['站点编号']).total = num(r['总分'])
  for (const r of rows('SELECT 站点编号, 评级 FROM grades')) at(r['站点编号']).grade = r['评级'] ?? null
  for (const r of rows('SELECT 站点编号, 奖金, 扣罚 FROM payout')) Object.assign(at(r['站点编号']), { bonus: num(r['奖金']), penalty: num(r['扣罚']) })
  db.close()
  return out
}

/**
 * Run the recompute SQL of a directory on a copy of its data.db. With `totals` (station → total), the totals table is
 * overwritten with them before grades.sql, so grades and payout follow from the engine's totals.
 */
export function runRecompute(dir, totals = null) {
  const tmp = mkdtempSync(join(tmpdir(), 'dsa-recalc-'))
  const file = join(tmp, 'work.db')
  try {
    copyFileSync(join(dir, 'data.db'), file)
    const db = new DatabaseSync(file)
    db.exec(readFileSync(join(dir, 'recompute.sql'), 'utf8'))
    if (totals) {
      const update = db.prepare('UPDATE totals SET 总分 = ? WHERE 站点编号 = ?')
      for (const [id, total] of totals) update.run(total, id)
    }
    if (existsSync(join(dir, 'grades.sql'))) db.exec(readFileSync(join(dir, 'grades.sql'), 'utf8'))
    db.close()
    return recomputeSide(file)
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

/** Every difference: [{station, field, engine, recompute}], and counts by field. */
export function compareSides(engine, recompute, names = new Map()) {
  const diffs = []
  const fields = { total: 'score', bonus: 'money', penalty: 'money' }
  const norm = s => s.replace(/\s+/g, '')
  for (const [id, e] of engine) {
    const r = recompute.get(id) ?? { items: new Map(), total: null, grade: null, bonus: null, penalty: null }
    const station = names.get(id) ?? id
    const rItems = new Map([...r.items].map(([k, v]) => [norm(k), v]))
    for (const [item, value] of e.items) {
      if (!rItems.has(norm(item))) { diffs.push({ station, field: `考核项·${item}`, engine: value, recompute: '（复算没有这一项）' }); continue }
      const got = rItems.get(norm(item))
      // a weighted item written as its contribution to the total (score × weight ÷ 100) is the same score
      const weight = e.weights?.get(item) ?? null
      const asContribution = weight !== null && value !== null && got !== null && !differs(value * weight / 100, got, TOLERANCE.score)
      if (differs(value, got, TOLERANCE.score) && !asContribution) diffs.push({ station, field: `考核项·${item}`, engine: value, recompute: got })
    }
    for (const [field, kind] of Object.entries(fields)) if (differs(e[field], r[field], TOLERANCE[kind])) diffs.push({ station, field, engine: e[field], recompute: r[field] })
    if ((e.grade ?? null) !== (r.grade ?? null)) diffs.push({ station, field: 'grade', engine: e.grade, recompute: r.grade })
  }
  const byField = {}
  for (const d of diffs) byField[d.field] = (byField[d.field] ?? 0) + 1
  return { stations: engine.size, diffs, byField }
}

/** Where a city's recompute SQL is kept: data/independent/<period>/<城市>/ (recompute.sql, grades.sql, notes.md). */
export const sqlDirOf = (period, city) => join(REPO, 'data/independent', period, city)

/**
 * One city: a fresh pack on its synthetic warehouse, the recompute SQL of `sqlDir` run on it, compared with the engine
 * twice: `full` on the recompute's own totals, `graded` (grade, bonus, penalty only) on the engine's totals.
 */
export async function compareCity(entry, period, sqlDir = sqlDirOf(period, entry.versionId.split(':')[1])) {
  const data = await cityInput(entry, period)
  const names = new Map(data.input.stations.map(s => [s.id, s.name ?? s.id]))
  const work = mkdtempSync(join(tmpdir(), 'dsa-recalc-pack-'))
  try {
    writePack(work, data)
    for (const f of ['recompute.sql', 'grades.sql']) if (existsSync(join(sqlDir, f))) copyFileSync(join(sqlDir, f), join(work, f))
    const engine = engineSide(data.lib, data.input)
    const full = compareSides(engine, runRecompute(work), names)
    const onEngine = runRecompute(work, new Map([...engine].filter(([, e]) => e.total !== null).map(([id, e]) => [id, e.total])))
    const strip = side => new Map([...side].map(([id, v]) => [id, { ...v, items: new Map(), total: null }]))
    return { city: data.city, full, graded: compareSides(strip(engine), strip(onEngine), names) }
  } finally { rmSync(work, { recursive: true, force: true }) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const opt = name => { const k = args.indexOf(`--${name}`); return k >= 0 ? args[k + 1] : undefined }
  const city = args.find((a, k) => !a.startsWith('--') && !args[k - 1]?.startsWith('--'))
  if (!city) { console.error('用法：node scripts/verify/independent-compare.mjs <城市> [--sql <复算目录>] [--period 2026-10] [--json]'); process.exit(2) }
  const period = opt('period') ?? '2026-10'
  const entry = JSON.parse(readFileSync(join(REPO, 'data/library/index.json'), 'utf8')).find(e => e.period === period && e.scope.values.includes(city))
  const { full, graded } = await compareCity(entry, period, opt('sql') ?? sqlDirOf(period, city))
  if (args.includes('--json')) console.log(JSON.stringify({ full, graded }, null, 2))
  else {
    for (const [title, report] of [['复算自己的总分', full], ['总分取引擎，只比评级奖惩', graded]]) {
      console.log(`${city} ${period}（合成数据）· ${title}：${report.stations} 站，不一致 ${report.diffs.length} 处`)
      for (const [field, n] of Object.entries(report.byField).sort((a, b) => b[1] - a[1])) console.log(`  ${field}：${n}`)
    }
  }
}
