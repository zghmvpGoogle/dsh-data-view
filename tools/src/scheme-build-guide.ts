// The format guide scheme_build gives the model (action "guide"): field structure of every section of a
// dsa-assessment/1 spec and the expression language. Format only: the examples use placeholder names
// (项目甲、度量甲…) and no assessment content (docs/scheme-build.md section 6).

const META = '每个对象都带 meta：{ "source": ["b22r4c4", "b31"], "confidence": 0.9, "status": "pending", "decisions": [] }。source 是原文地址（read 返回的 address），confidence 0–1（写不清 ≤ 0.7 并开疑点），status 先写 pending。'

export const GUIDE_SECTIONS: Record<string, string> = {
  scheme: `scheme（对象，start 已填好，通常只需补 range）：
{ "versionId": "…", "label": "…", "title": "原文标题", "city": "…", "period": "YYYY-MM",
  "range": { "from": "YYYY-MM-DD", "to": "YYYY-MM-DD" },   // 考核周期，按原文
  "scope": { "entity": "…", "values": ["…"] }, "source": { "tree": "…", "sha256": "…" } }
scope.values 是这份方案覆盖的全部城市：原文写了几个城市就写几个（start 只填了文件名里的城市）。多个城市时取数层把这些城市的对象都读进来，组内函数不写 by 就在全部城市里算，要按城市分开时 by 写城市属性。`,

  outline: `outline（对象，先写，给人审）：
{ "items": [ { "name": "项目甲", "label": "原文里的类别名", "weight": 10, "scoreRange": [0, 100],
               "method": "一句话写清怎么计分，带关键数字", "source": ["b22r4c1", "b22r4c4"] } ],
  "exceptions": [ { "name": "例外名称", "effect": "对谁、改了什么", "source": ["b40"] } ],
  "total":  { "method": "总分怎么合", "source": ["…"] },
  "grade":  { "method": "评级怎么定", "source": ["…"] },        // 原文有才写
  "payout": { "method": "奖惩怎么算", "source": ["…"] },        // 原文有才写
  "changesFromPrevious": [ { "kind": "added|removed|changed", "what": "…", "detail": "…", "source": ["…"] } ] }
weight 只写原文单独写出的数字；没有权重的项不写 weight。`,

  entity: `entity（对象）：考核对象和它的属性。
{ "id": "<对象编号，字母>", "name": "原文里对象的叫法",
  "attributes": [ { "id": "分组甲", "type": "text", "values": ["A", "B"], "meta": {…} },
                  { "id": "分组乙", "type": "text", "default": "concat(\\"前缀-\\", 分组甲)", "meta": {…} } ],
  "include": "类型 != \\"不参加的类型\\"",   // 可选：参加本方案的对象（布尔表达式）
  "excludeReason": "原文理由",               // 写了 include 就要写
  "meta": {…} }
属性由取数层读出。default 只在原文规定了默认值或推算方法时写（如“名单下发前按城市×难度划分”），原文没说就不写，不要自己定默认值。${META}`,

  inputs: `inputs（对象，三个数组）：
{ "measures": [ { "id": "度量甲", "name": "原文名称", "unit": "单", "definition": "原文口径",
                  "grain": "month",                // month | day（按日的度量月值默认是逐日之和）
                  "monthly": "sum",                // grain=day 时可写 sum | avg | last | none
                  "window": { "from": "period.start", "to": "period.day(28)" },   // 原文统计周期与考核周期不同时写；可用 prev_month.day(29)
                  "previous": false,               // 要上期值（prev()）时 true
                  "meta": {…} } ],
  "params": [ { "id": "参数甲", "name": "…", "origin": "scheme", "value": 0.95, "meta": {…} },          // 原文常量
              { "id": "参数乙", "name": "…", "origin": "scheme", "value": { "by": "分组甲", "map": { "A": 100, "B": 98 } }, "meta": {…} },
              { "id": "参数丙", "name": "…", "origin": "issued", "per": "entity", "issuer": "下发方", "meta": {…} },   // 外部按对象下发，不写 value
              { "id": "参数丁", "name": "…", "origin": "pending", "note": "原文写另行通知", "meta": {…} } ],      // 尚未给出
  "facts": [ { "id": "事实甲", "name": "…", "grain": "day", "type": "text", "values": ["…"], "origin": "data", "meta": {…} },
             { "id": "事实乙", "name": "…", "grain": "month", "type": "number", "origin": "manual", "meta": {…} } ] }
id 用原文里的中文叫法（原文叫“某某单量”就写“某某单量”），不要用 m1、p1 这类编号：表达式要让人不查表也读得懂。度量是取数层要读的数，只写数据库能直接给的原始口径（计数、合计）；率、占比、加权折算的量由几个数算出来，写成节点，分子分母各写一个度量；事实是名单、标签、人工录入的金额这类不是度量的输入。只在某类日子才计入的量（“某标签当天的某某单量”“除某类日子外的某某时长”），不要另立度量：写成按日度量加按日事实（当天的标签），在 day 节点里按标签筛选再汇总。上月库里同一口径的度量沿用它的 id。${META}`,

  scales: `scales（数组）：有序等级，从好到差。
[ { "id": "等级", "values": ["一档", "二档", "三档"], "meta": {…} } ]`,

  nodes: `nodes（数组）：每次 put 最多 20 条，多了分批（第一批 replace，之后 mode: "merge" 追加）。每一步计算一个节点，依赖可以写在任何位置（执行器按依赖排序），不能成环。
{ "id": "项目甲得分", "name": "显示名", "over": "entity",   // entity：每个对象一个值；day：每个对象每天一个值；all：全体一个值
  "expr": "interp(项目甲, [88% -> 0, 94% -> 80, 96% -> 100])", "unit": "分", "label": "原文类别名（可选）", "meta": {…} }
id 用中文、字母、数字、下划线，不能以数字开头，不能含 % 和空格；表达式里的每个常量数字都要能在 meta.source 指的原文里找到（0、1、100 除外；PP、个百分点按百分数；正负号不比）。${META}

表达式语言：
- 名字：节点、度量、参数、事实、属性的 id；period.start、period.end、period.days；day 节点里 date 是当天。
- 字面量：12、0.961、96.1%（=0.961）、"文字"、true、false、null、列表 [1, 2]、点列 [x -> y, …]、映射 {"A": 100}。
- 运算：+ - * /、< <= > >= = !=、and or not（三值：一边能定结果就定，算不出的一边不影响）。除以 0 算不出。
- 基本：min(a, b, …)、max(…)、clamp(x, lo, hi)、abs(x)、round(x, n)、floor(x)、ceil(x)
- 条件：if(c, a, b)、case(c1, v1, c2, v2, …, 否则)、coalesce(x, 默认)、known(x)、fail("算不出的原因")
- 分段：interp(x, [x1 -> y1, x2 -> y2, …])（点间线性，两端取端点值）；step(x, [t1 -> v1, …], "le"|"lt"|"ge"|"gt")（找第一个满足 x 比较 t 的档）
- 查表：lookup(key, {"A": 100, …})、in(x, [..])；文字 concat(a, b, …)；日期 days_between(d1, d2)
- 逐日（只在 entity 节点里）：sum_days(e, where?)、count_days(where?)、avg_days(e, where?)、min_days(e, where?)、max_days(e, where?)，e 和 where 按每天求值
- 上期：prev(x)（度量要 previous: true，或节点的上期值）
- 组内（只在 entity 节点里）：group_sum(e, by?, where?)、group_count(where?, by?)、group_avg / group_min / group_max(e, by?, where?)；by 是属性名，不分组但要写 where 时 by 写 null
- 排名：rank(e, "desc"|"asc", by?, where?)（1 起，同分按对象编号）、cum_before(w, e, "desc"|"asc", by?, where?)（排在本对象之前的 w 之和）、share_rank(e, 顺序, by?, where?)
- 等级：shift(g, n, 刻度id)（n 为负是降级，越界停在两端）、index(g, 刻度id)、worst(刻度id)、best(刻度id)
- 分摊：apportion(总额, 权重, by?, where?)（按权重分到分，尾差按余数大小）
- 条件里可能缺值时写 coalesce(条件, false)；组内函数的成员有一个算不出，整个函数就算不出。`,

  roles: `roles（对象）：工具和页面只通过角色找节点。
{ "total": "总分节点", "grade": "等级节点", "scale": "等级（scales 的 id）",
  "money": [ { "node": "奖励节点", "label": "原文叫法" }, { "node": "扣款节点", "label": "原文叫法", "sign": -1 } ],
  "items": [ { "score": "项目甲得分", "weight": "项目甲权重节点（有权重才写）", "metric": "项目甲", "label": "原文项目名", "max": 100 } ],
  "lines": [ { "node": "阈值节点", "label": "原文叫法" } ],
  "groupBy": "默认对比分组的属性名", "basis": "按量计算时的度量 id（可选）" }
原文没有的角色不写（没有等级就不写 grade、scale；没有奖惩就不写 money）。`,

  testCases: `testCases（数组）：原文举的例子、每个分段的端点各一条。只给被测节点表达式直接读的名字；原文常量参数（origin 为 scheme）不用给，自动用它的 value（按属性映射的要给那个属性）。按日节点的用例 inputs 写某一天的值。
{ "id": "tc_1", "node": "项目甲得分", "inputs": { "项目甲": 0.95 }, "expected": 87.5, "tolerance": 0.001, "note": "原文举例", "meta": {…} }
组内、排名、分摊的用例写 entities：
{ "id": "tc_2", "node": "名次", "entities": [ { "id": "o1", "values": { "总分": 90, "分组甲": "A" } }, { "id": "o2", "values": { "总分": 80, "分组甲": "A" } } ], "entity": "o2", "expected": 2, "meta": {…} }
expected 写 null 表示期望算不出。`,

  notInvolved: `notInvolved（数组）：原文里不参与计算的段落、单元格、列表项（背景、适用范围、名词解释里不影响计算的、Q&A 的说明等），每条写理由。标题本身不用写。整节都不参与计算时，写这一节标题的地址，一条就盖住这一节（到下一个同级或更高级标题为止）；整张表不参与时写表的地址。
[ { "source": "b2", "reason": "“背景”一节，不涉及计算" }, { "source": "b31", "reason": "举例说明，不影响计算" } ]`,

  validationIssues: `validationIssues（数组）：疑点。原文有歧义、缺数值、前后矛盾、另行通知的地方都写，不要猜。
{ "id": 1, "kind": "ambiguity|missing|conflict|pending", "severity": "error|warning", "location": "原文位置描述", "problem": "哪里不清楚", "refs": ["b40"], "status": "open" }
被 error 疑点引用的对象 confidence ≤ 0.7。`,
}

export const GUIDE_ORDER = ['scheme', 'outline', 'entity', 'inputs', 'scales', 'nodes', 'roles', 'testCases', 'notInvolved', 'validationIssues']

/** The guide for one section, or all of them with the writing order. */
export function guideText(section?: string): string {
  if (section) return GUIDE_SECTIONS[section] ?? `没有「${section}」这一节；可选：${GUIDE_ORDER.join('、')}`
  return [`计算说明 dsa-assessment/1：按这个顺序 put：${GUIDE_ORDER.slice(1).join(' → ')}（scheme 由 start 填好，缺 range 时补）。`, ...GUIDE_ORDER.map(name => GUIDE_SECTIONS[name])].join('\n\n')
}
