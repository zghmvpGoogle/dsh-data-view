// Known, explained failures. A check listed here still runs but is reported as
// TODO instead of failing the suite. Delete the entry once the cause is fixed:
// node then reports the TODO as passing, and any new failure fails the run.

// 尚未导入指标库的城市；10 个城市已全部导入，所以为空。
const NOT_IMPORTED = []

export const KNOWN = {
  // Scheme text itself: questions for the scheme publisher, not library bugs.
  // 方案文本本身不一致（仍是 TODO，需发布方澄清）；库里已由决策 bonus-pool-full-area 按适用区域全部城市处理。
  'scheme:南昌:bonus-pool-scope': '方案原文：适用区域含上饶、九江、抚州，奖金包公式只写“南昌”。方案文本本身不一致，库里由决策 bonus-pool-full-area 处理（按适用区域全部城市）',
  'scheme:太原:bonus-pool-scope': '方案原文：适用区域为太原、晋中，奖金包公式只写“太原”。方案文本本身不一致，库里由决策 bonus-pool-full-area 处理（按适用区域全部城市）',
  'scheme:岳阳:bonus-pool-scope': '方案原文：适用区域含湘潭，奖金包公式的城市列表里没有湘潭。方案文本本身不一致，库里由决策 bonus-pool-full-area 处理（按适用区域全部城市）',

  ...Object.fromEntries(NOT_IMPORTED.map(city => [`coverage:${city}`, '尚未导入指标库；golden-2026-10.json 里已有该城市的标准答案，导入后即可对照测试'])),
}

/** The TODO reason for a check, or undefined when the check must pass. */
export const known = (...key) => KNOWN[key.join(':')]
