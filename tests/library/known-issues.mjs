// Known, explained failures. A check listed here still runs but is reported as
// TODO instead of failing the suite. Delete the entry once the cause is fixed:
// node then reports the TODO as passing, and any new failure fails the run.

// 只保留了按 docs/library-extraction-guide.md 复核并代确认的广州、深圳；其他城市的库已删除，待重新导入。
const NOT_IMPORTED = ['上海', '东莞', '中山', '南昌', '太原', '宁波', '岳阳', '长沙']

export const KNOWN = {
  // Scheme text itself: questions for the scheme publisher, not library bugs.
  'scheme:南昌:bonus-pool-scope': '方案原文：适用区域含上饶、九江、抚州，奖金包公式只写“南昌”。导入南昌时需要一条决策',
  'scheme:太原:bonus-pool-scope': '方案原文：适用区域为太原、晋中，奖金包公式只写“太原”。导入太原时需要一条决策（旧库曾按分析师说明合并为太原+晋中）',
  'scheme:岳阳:bonus-pool-scope': '方案原文：适用区域含湘潭，奖金包公式的城市列表里没有湘潭。导入岳阳时需要一条决策',

  ...Object.fromEntries(NOT_IMPORTED.map(city => [`coverage:${city}`, '尚未导入指标库；golden-2026-10.json 里已有该城市的标准答案，导入后即可对照测试'])),
}

/** The TODO reason for a check, or undefined when the check must pass. */
export const known = (...key) => KNOWN[key.join(':')]
