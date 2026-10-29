---
name: metric-change
description: 口径变更：需要改某个指标、度量、规则的口径（公式、定义、过滤条件、范围、目标、权重、方向等）时，选对路径并写出正确的修改操作。用户说“把某某公式改成”“口径改一下”“换个算法”时先加载。
---

# 口径变更

口径字段不能用 `metric_update` 直接改：公式、定义、过滤条件、范围、目标、锚点、权重、方向等决定数字含义的字段会被门禁拒绝。`metric_update` 只改别名（`aliases`）、备注（`notes`）和展示名（`displayName`），写进注释文件，不改库、不影响计算。口径变更一律走提案：有依据、能回滚、由用户确认。

## 先判断是哪种变更

- 用户认为之前代确认的理解不对（“不该再扣虚假单”）→ decision-feedback：`decision_get` → `decision_propose`；
- 方案原文本身变了（新月份、新版本）→ monthly-migration；
- 某个疑点第一次要定口径 → issue-triage；
- 只补别名、备注或展示名 → `metric_update`。别名的 value 可以是逗号或顿号分隔的字符串或 JSON 数组：`+别名` 追加，`-别名` 从注释里删除，没有加减号则整体替换注释里的别名（库里原有别名不动）。名称在多个城市都有时用 city、versionId，或把 target 写成“城市/名称”。

## 步骤

1. **看现状和影响。** `metric_get` 读对象的公式、原文、疑点和变更历史；`metric_lineage` 看它依赖什么、被哪些目标、计分规则、覆盖规则、评级、奖惩使用。
2. **找管它的决策。** `decision_get`（指标名、疑点编号或关键词）。已有决策管着这个对象时，改的是那条决策；没有就说明这是第一次定口径。
3. **写修改操作。** `decision_propose` 的 `patches` 用决策表格式，同一对象同一路径的操作替换原有的，其余追加：
   - `{op:"set", target, path, value}`：改字段，例如 `path: "formula.ast"`；
   - `{op:"append", target, path, value}`：往数组里加；
   - `{op:"copy", target, path, from:{target, path}}`：从另一个对象复制；
   - `{op:"addObject", kind, value, sourceTextIncludes}`：新增对象，`sourceTextIncludes` 是支撑它的原文片段（必填，找不到会被拒绝）。
   公式用公式树（`ref`、`const`、`add`、`sub`、`mul`、`div`、`min`），改 `formula.ast` 时同步改 `dependencies`；`formula.display` 由公式树生成，不手写。新增度量时 `mapping` 为 `null`，映射另走 mapping-verify。
4. **看干跑结果。** 提案卡片列出每个城市变了哪些对象、样例城市总分 / 评级 / 奖金前后对比、提到这条决策的测试文件。有测试写死了旧口径时，让它读库里的公式再断言，否则应用时会因测试失败被回退。
5. **偏离原文要说明。** 改了原文里写着的数字、引入原文没有的数字、新增对象找不到原文，提案会标“偏离原文”，审批界面逐条列出。向用户说明为什么要偏离。
6. **等用户确认。** 见 decision-feedback；用户确认前不要调用 `decision_apply`。提案卡片就是答复，正文 1–3 句说改了什么、影响多大。

## 禁止

- 不用 `metric_update` 改口径字段，也不换字段名绕过（门禁对不认识的字段同样拒绝）。
- 不直接改 `data/library/**/library.json`：下次应用决策表会被覆盖。
- 不手写 `meta.status: confirmed`；确认状态只由决策表流程产生。

## 验收

- 提案校验通过（补丁合格、对象存在、公式引用的度量都存在）；
- 影响清单和用户预期一致，没有意外变化的对象；
- 应用后库校验 0 失败。
