// 独立复算的材料包（review §6.8.1，Phase 3.2）：给“只看方案原文、不看引擎代码”的执行者用。每个城市一份：
//   scheme.txt     方案原文（解析树转成的文字，表格逐行列出），是唯一的口径来源
//   data.db        SQLite：stations（站点、分组、本月度量、上月度量、下发目标、站点事实）、days（逐日度量）、columns（列说明）
// 列名只用中文名，不带指标库的对象 id、公式或决策；数据来自合成数仓（scripts/synthetic/），和引擎读的是同一份输入。
// 用法：node scripts/verify/independent-pack.mjs <输出目录> [--period 2026-10] [--city 广州]
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../synthetic/warehouse.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
const read = rel => JSON.parse(readFileSync(join(REPO, rel), 'utf8'))
export const PACK_SEED = 20261018

/** Seed of a city's warehouse: fixed per city, different between cities. */
export const citySeed = city => [...city].reduce((s, ch) => (s * 31 + ch.codePointAt(0)) >>> 0, PACK_SEED)

const FACTS = { previousGrade: '上月评级', newStationDays: '新开业天数', newStationFirstDate: '首日订单量超过门槛的日期', firstMonth: '首月站', groundPromotion: '地推试点站', testSite: '测试站点', violation: '违规' }

/**
 * The scheme as plain text from its parse tree (every city has one; only some have the PDF): headings, paragraphs,
 * lists, and tables as rows of cells joined by " | " (a merged cell is repeated in every row it spans and marked 〃 in
 * the further columns it spans).
 */
export function schemeText(tree) {
  const clean = t => String(t ?? '').replace(/\s*\n\s*/g, '').trim()
  const lines = []
  for (const b of tree.blocks ?? []) {
    if (b.kind === 'heading') lines.push('', `${'#'.repeat(Math.min(b.level ?? 1, 4))} ${clean(b.text)}`)
    else if (b.kind === 'paragraph') lines.push(clean(b.text))
    else if (b.kind === 'list') for (const it of b.items ?? []) lines.push(`- ${clean(it.text)}`)
    else if (b.kind === 'table') {
      const grid = Array.from({ length: b.rows }, () => Array(b.cols).fill(''))
      // a cell spanning columns is written once and marked 〃 in the columns it covers; equal text in two cells stays as is
      for (const c of b.cells ?? []) for (let r = c.r; r < c.r + (c.rowSpan ?? 1); r++) for (let k = c.c; k < c.c + (c.colSpan ?? 1); k++) if (grid[r]) grid[r][k] = k > c.c ? '〃' : clean(c.text)
      lines.push('', '[表格]')
      for (const row of grid) lines.push(`| ${row.join(' | ')} |`)
      lines.push('[表格结束]', '')
    }
  }
  lines.unshift('（表格里的“〃”表示与左边同一个合并单元格）', '')
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`
}

/** The engine input of a city on its synthetic warehouse, and the library measure names. */
export async function cityInput(entry, period) {
  const city = entry.versionId.split(':')[1]
  const dir = mkdtempSync(join(tmpdir(), 'dsa-pack-'))
  try {
    generateWarehouse(join(dir, 'warehouse.db'), { city, period, stations: 60, seed: citySeed(city) })
    const ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: join(dir, 'warehouse.db'), label: '合成数仓' })
    const lib = read(`data/library/${entry.dir}/library.json`)
    const { input } = await buildCityInput({ ds, mappings: read('fixtures/synthetic/mappings.json').mappings, lib, city, period })
    await ds.close()
    return { city, dir: entry.dir, lib, input: { ...input, versionId: entry.versionId } }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

/** Write one city's pack. Column names are Chinese names only. */
export function writePack(out, { dir, lib, input }) {
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'scheme.txt'), schemeText(read(`data/library/${dir}/${lib.scheme.source.tree}`)))

  const measureName = new Map(lib.measures.map(m => [m.id, m.name]))
  const itemName = new Map(lib.scoringRules.map(r => [r.id, r.item ?? r.name ?? r.id]))
  const cols = new Map() // column name → description
  const add = (name, text) => { if (!cols.has(name)) cols.set(name, text) }
  const rows = input.stations.map(st => {
    const row = { 站点编号: st.id, 站点名称: st.name }
    for (const [k, v] of Object.entries(st.group ?? {})) { row[k] = v; add(k, '站点分组') }
    for (const [k, v] of Object.entries(st.facts ?? {})) { const n = FACTS[k] ?? k; row[n] = typeof v === 'boolean' ? (v ? 1 : 0) : v; add(n, '站点事实') }
    for (const [k, v] of Object.entries(st.measures ?? {})) { const n = measureName.get(k) ?? k; row[n] = v; add(n, '本月度量（整月合计或月度值）') }
    for (const [k, v] of Object.entries(st.previous?.measures ?? {})) { const n = `上月·${measureName.get(k) ?? k}`; row[n] = v; add(n, '上月度量') }
    for (const [rule, params] of Object.entries(st.params ?? {})) for (const [p, v] of Object.entries(params)) { const n = `下发目标·${itemName.get(rule) ?? rule}·${p}`; row[n] = v; add(n, `灯塔按站下发的目标（方案里的 ${p} 值）`) }
    return row
  })
  const days = input.stations.flatMap(st => (st.days ?? []).map(d => {
    const row = { 站点编号: st.id, 日期: d.date }
    for (const [k, v] of Object.entries(d.flags ?? {})) { row[`标记·${k}`] = v === true ? 1 : v === false ? 0 : v; add(`标记·${k}`, '逐日标记') }
    for (const [k, v] of Object.entries(d.measures ?? {})) { const n = measureName.get(k) ?? k; row[n] = v; add(`逐日·${n}`, '当日度量') }
    return row
  }))

  const dbFile = join(out, 'data.db')
  rmSync(dbFile, { force: true })
  const db = new DatabaseSync(dbFile)
  const table = (name, list) => {
    const keys = [...new Set(list.flatMap(r => Object.keys(r)))]
    db.exec(`CREATE TABLE "${name}" (${keys.map(k => `"${k}"`).join(', ')})`)
    const insert = db.prepare(`INSERT INTO "${name}" VALUES (${keys.map(() => '?').join(', ')})`)
    for (const r of list) insert.run(...keys.map(k => r[k] ?? null))
  }
  table('stations', rows)
  table('days', days)
  table('columns', [...cols].map(([列名, 说明]) => ({ 列名, 说明 })))
  db.close()
  return { stations: rows.length, days: days.length, columns: cols.size }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const out = args.find(a => !a.startsWith('--'))
  const opt = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
  if (!out) { console.error('用法：node scripts/verify/independent-pack.mjs <输出目录> [--period 2026-10] [--city 广州]'); process.exit(2) }
  const period = opt('period') ?? '2026-10'
  const only = opt('city')
  for (const entry of read('data/library/index.json').filter(e => e.period === period && (!only || e.scope.values.includes(only)))) {
    const data = await cityInput(entry, period)
    const n = writePack(join(out, data.city), data)
    console.log(`${data.city}：${n.stations} 站、${n.days} 行逐日、${n.columns} 列`)
  }
}
