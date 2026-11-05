// Known, explained failures. A check listed here still runs but is reported as
// TODO instead of failing the suite. Delete the entry once the cause is fixed:
// node then reports the TODO as passing, and any new failure fails the run.

// 尚未导入指标库的城市；10 个城市已全部导入，所以为空。
const NOT_IMPORTED = []

// 某个期间方案已到、库还没建的城市。2026-11：主考核表多了 6S异常率、绿荫检核不合格率（太原另有周活骑手满编率），
// 安全驾驶改成三档线性计分，迁移（new-month.mjs）建不出这些对象，库待建（docs/tree-library-plan.md）。
const NOT_IMPORTED_IN = { '2026-11': ['广州', '深圳', '东莞', '中山', '太原'] }

export const KNOWN = {
  // Scheme text itself: questions for the scheme publisher, not library bugs.
  // 方案文本本身不一致（仍是 TODO，需发布方澄清）；库里已由决策 bonus-pool-full-area 按适用区域全部城市处理。
  'scheme:南昌:bonus-pool-scope': '方案原文：适用区域含上饶、九江、抚州，奖金包公式只写“南昌”。方案文本本身不一致，库里由决策 bonus-pool-full-area 处理（按适用区域全部城市）',
  'scheme:太原:bonus-pool-scope': '方案原文：适用区域为太原、晋中，奖金包公式只写“太原”。方案文本本身不一致，库里由决策 bonus-pool-full-area 处理（按适用区域全部城市）',
  'scheme:岳阳:bonus-pool-scope': '方案原文：适用区域含湘潭，奖金包公式的城市列表里没有湘潭。方案文本本身不一致，库里由决策 bonus-pool-full-area 处理（按适用区域全部城市）',

  ...Object.fromEntries(NOT_IMPORTED.map(city => [`coverage:${city}`, '尚未导入指标库；golden-<期间>.json 里已有该城市的标准答案，导入后即可对照测试'])),
  ...Object.fromEntries(Object.entries(NOT_IMPORTED_IN).flatMap(([period, cities]) => cities.map(city => [`coverage:${period}:${city}`, `${period} 方案已到，库待建；golden-${period}.json 里已有标准答案`]))),
}

/** The TODO reason for a check, or undefined when the check must pass. */
export const known = (...key) => KNOWN[key.join(':')]
