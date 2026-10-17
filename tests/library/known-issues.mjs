// Known, explained failures. A check listed here still runs but is reported as
// TODO instead of failing the suite. Delete the entry once the cause is fixed:
// node then reports the TODO as passing, and any new failure fails the run.

// 广州、深圳已按 docs/library-extraction-guide.md 复核过，不再列入。
const LIBRARY_CITIES = ['中山', '太原']
const NOT_IMPORTED = ['上海', '东莞', '南昌', '宁波', '岳阳', '长沙']

/** Findings shared by the libraries imported before the extraction guide (docs/metric-library-plan.md §1.2). */
const SHARED = {
  'low-confidence-confirmed': 'F2：导入后所有对象被批量标为已确认，其中置信度低于 0.7 的约 40 个',
  'low-confidence-explained': 'F2：疑点都已标为解决但没有写理由，低置信度对象没有任何说明',
  'issue-rationale': 'F2：疑点的“解决”只有一句照抄的机器建议，没有决策理由',
  'issue-copied': 'F2：疑点决策逐字等于机器建议，没有人工判断的痕迹',
  'issue-blocking': 'F2：疑点 #3 的决策写着“确认前不要用该式算分”，却被标为已解决',
  'formula-display': 'F5：展示公式是手写的，和执行用的公式树不一致；应改为由公式树生成',
  'source-tree': 'F7：scheme.source.tree 写的是作者本机的绝对路径',
}

export const KNOWN = {
  // Scheme text itself: questions for the scheme publisher, not library bugs.
  'scheme:南昌:bonus-pool-scope': '方案原文：适用区域含上饶、九江、抚州，奖金包公式只写“南昌”。需向发布方确认奖金包范围',
  'scheme:太原:bonus-pool-scope': '方案原文：适用区域为太原、晋中，奖金包公式只写“太原”。指标库已按分析师说明合并为太原+晋中',
  'scheme:岳阳:bonus-pool-scope': '方案原文：适用区域含湘潭，奖金包公式的城市列表里没有湘潭。需向发布方确认',

  ...Object.fromEntries(NOT_IMPORTED.map(city => [`coverage:${city}`, '尚未导入指标库；golden-2026-10.json 里已有该城市的标准答案，导入后即可对照测试'])),

  ...Object.fromEntries(LIBRARY_CITIES.flatMap(city => Object.entries(SHARED).map(([check, reason]) => [`${city}:${check}`, reason]))),

  '中山:payout-executable': '月度评级与奖惩只有文字描述，没有可执行模板（广州已由提案 lp-53c4ecd53bad 补上）',
  '太原:payout-executable': '月度评级与奖惩只有文字描述，没有可执行模板（广州已由提案 lp-53c4ecd53bad 补上）',
}

/** The TODO reason for a check, or undefined when the check must pass. */
export const known = (...key) => KNOWN[key.join(':')]
