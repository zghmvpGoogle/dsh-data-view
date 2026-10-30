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
