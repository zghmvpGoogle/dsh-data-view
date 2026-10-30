// 对抗式合成数仓 v2 的真值（Phase 3.3，合成数据）：在 v1 真值上把排名区域和站点难度错开。
// v1 的排名区域是“城市-难度”，广州-C 就是难度 C 的站，“C 组”的两种理解落在同一批站上（eval h18 的前提不成立）。
// v2 里站点的排名区域字母永远不等于它的难度：难度 X 的站轮流分到另外三个字母的区域，广州-C 里没有一个难度 C 的站。

const LETTERS = ['A', 'B', 'C', 'D']

/** A copy of the truth whose 排名区域 never matches the station's difficulty letter. Other fields are unchanged. */
export function regionsApart(truth) {
  const out = structuredClone(truth)
  out.stations.forEach((st, i) => {
    const d = LETTERS.indexOf(st.group?.['站点难度'])
    if (d < 0 || !st.group?.['排名区域']) return
    const prefix = st.group['排名区域'].replace(/-[^-]*$/, '')
    st.group['排名区域'] = `${prefix}-${LETTERS[(d + 1 + (i % 3)) % 4]}`
  })
  out.facts = { ...out.facts, note: `${out.facts?.note ?? '合成数据'}；v2：排名区域与站点难度错开` }
  return out
}

/** The v2 truth of a city (generateTruth, then regionsApart) and its adversarial warehouse at `dbPath`. */
export async function generateWarehouseV2(dbPath, { city = '广州', period = '2026-10', stations = 60, seed = 20261018, warehouseSeed = 7 } = {}) {
  const { generateTruth } = await import('./warehouse.mjs')
  const { writeWarehouseV2 } = await import('./warehouse-v2.mjs')
  const truth = regionsApart(generateTruth({ city, period, stations, seed }))
  const { tables, answers } = writeWarehouseV2(truth, dbPath, { period, seed: warehouseSeed })
  return { truth, tables, answers }
}

/**
 * A copy of a v2 warehouse at `outPath` whose tables carry column comments (`comments`: {表: {列: 注释}}), written as
 * `-- 注释` in the CREATE TABLE text the way SQLite keeps them. Data is copied as is; constraints are dropped.
 * The comments come from comments-v2.json, written by the pi data role from the column names and samples only.
 */
export async function withComments(dbPath, outPath, comments) {
  const { DatabaseSync } = await import('node:sqlite')
  const { rmSync } = await import('node:fs')
  rmSync(outPath, { force: true })
  const db = new DatabaseSync(outPath)
  db.exec(`ATTACH DATABASE '${dbPath.replaceAll("'", "''")}' AS src`)
  const q = name => `"${name.replaceAll('"', '""')}"`
  for (const { name } of db.prepare("SELECT name FROM src.sqlite_master WHERE type = 'table' ORDER BY name").all()) {
    const cols = db.prepare(`SELECT name, type FROM pragma_table_info(?, 'src') ORDER BY cid`).all(name)
    const lines = cols.map((c, i) => `  ${q(c.name)} ${c.type}${i < cols.length - 1 ? ',' : ''}${comments[name]?.[c.name] ? ` -- ${String(comments[name][c.name]).replace(/\s+/g, ' ')}` : ''}`)
    db.exec(`CREATE TABLE main.${q(name)} (\n${lines.join('\n')}\n)`)
    db.exec(`INSERT INTO main.${q(name)} SELECT * FROM src.${q(name)}`)
  }
  db.exec('DETACH DATABASE src')
  db.close()
}
