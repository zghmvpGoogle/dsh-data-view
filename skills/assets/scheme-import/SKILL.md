---
name: scheme-import
description: 方案导入：把一个城市的考核方案导入指标库（迁移、应用代确认决策、跑测试、出审核报告、通过后入库）。用户说“导入某城市”“新增城市”“加载方案”时先加载。
---

# 方案导入

目标：从 `reference/<期间>/<城市>.json`（方案解析树，唯一事实来源）产出该城市的 `dsa-metric-library/2` 指标库，**每个字段都能回到本城市原文得到证明**。导入由工具 `scheme_import` 完成，你的工作是读懂审核报告、逐处判断差异、向用户交代清楚，再决定是否入库。

## 步骤

1. **确认范围。** 城市、期间（默认 2026-10）、结构参照城市（默认广州）。用 `metric_search` 或 `scheme_diff` 看这个城市是否已经导入；已导入的城市不能覆盖重导（会丢掉决策痕迹和变更日志），要修正走 `decision_propose`。
2. **预演。** 调用 `scheme_import`，`city` 填城市名，不传 `dryRun`（默认就是预演，什么都不写）。它在临时副本里依次做：迁移（`scripts/library/transfer.mjs`）→ 应用决策表（`scripts/library/apply-decisions.mjs` 同一模块）→ 跑该城市的库测试 → 出审核报告。
3. **读审核报告，逐项过：**
   - `tests`：失败必须为 0。失败项写明原因，不要绕过。
   - `decisions.unmatched / ambiguous / missing`：决策表里匹配不到、匹配到多条、缺对象的条目。非空说明本城市原文与参照城市不同，要补城市特有的决策（见“疑点处理”技能）。
   - `newOpenIssues`：决策表没有覆盖的新疑点。每条都要向用户说明，不能默默放过。
   - `lowConfidence`：置信度低于 0.85 的对象。低于 0.7 的对象必须被某条 open 疑点引用，否则是缺陷。
   - `diffAgainstBase`：与参照城市的逐处差异。**每一处都要判断**是真实差异（城市、等级线、条款增删、措辞变化）还是解析噪音（跨页断句、单元格合并方式不同），并说明库里如何体现。
   - `transfer.needsManualWork`：迁移脚本做不了的项，必须读本城市原文后人工核对。
4. **城市特有的检查**（逐格对照 `tests/library/golden-2026-10.json` 的 `cities.<城市>`）：
   - 南昌、太原、岳阳：奖金包公式的城市范围与适用区域不一致。不要自行合并，补一条决策，不写 `scopeNote`。
   - 南昌、太原、岳阳：等级线只填了 B 级。`lines` 只写填了值的等级，其余留疑点。
   - 宁波：原文没有 5.6 补充规则，“极差占比超过 20% 豁免”要删除，对应决策标为不适用。
   - 东莞：C/D 安全线 35/33 明显偏低，等级线表头写作“难度等级”，都要开疑点。
5. **向用户汇报。** 用 `render` 给出：测试数、差异处理表（差异 → 真实/噪音 → 库里体现）、新增疑点、低置信度对象、你没有把握的地方。**明确说这是“代确认”的暂定口径，不是发布方的答复。**
6. **入库。** 用户同意后再调用 `scheme_import`，`dryRun` 填 `false`。dsh 会弹出审批；批准且测试 0 失败才写 `data/library/<期间>/<城市>/`、登记 `index.json`（还有 open 疑点为 `draft`，否则 `current`）、删除 `tests/library/known-issues.mjs` 里该城市的 `coverage:` 条目。命令行等价：`node scripts/library/import-city.mjs <城市> [--dry-run]`。
7. **入库后。** 补城市特有的决策写进 `data/library/decisions/<期间>.json`，再运行 `node scripts/library/apply-decisions.mjs <城市>`；最后 `npm test` 必须 0 失败。

## 硬性规则（来自抽取指南）

- `sourceBlocks[].text` 必须是原文的逐字摘录；地址格式 `b<块>`、`b<块>r<行>c<列>`、`b<块>i<项>`，可加 `_<n>` 后缀。所有 `meta.source` 的地址都要登记在 `sourceBlocks` 里，每个对象至少引用一处原文。
- 数值一律从本城市原文重新读取，不沿用参照城市的值；块序号会偏移，按引用文字重新定位。
- 所有对象 `meta.status` 为 `pending`，抽取者不能替分析师确认；`validationIssues` 全部 open、不带 `resolution`，编号从 1 连续；`changeLog` 只有一条 import 记录。
- `scheme.extractedBy` 写 `dsa-subagent`，不写任何模型名称。
- 计权单量按原文：原文写“配送完成单量”就用 `completed_delivery_orders`，不沿用广州库里那次未审批的偏离。
- 覆盖规则只保留本城市原文里有的条款。
- `formula.display` 由 `formula.ast` 生成，不手写。

## 容易踩的坑（前两轮审核记录）

1. 目标树把几行合并成一个单元格时，要整格引用，不要只截一段。
2. 疑点的 `problem`、`draft`、`suggestion` 里的城市名和数值要按本城市重写，不能只替换城市名。
3. 置信度以参照库为先验，但只有原文逐字相同才能沿用；被 open error 疑点引用的上限 0.7，被 open warning 引用的上限 0.85。
4. 生成展示式后要读一遍，看是否还表达原意（例如“…时长”读起来像总量，要改度量的名称或结构，不能手写展示式）。
5. 原文写在别处的限定条件（如“剔除自提单、取消单”）不能当作本对象的事实，要写明并开疑点。
6. 疑点的建议是向发布方提问，不是替发布方下结论；有多种理解时列出每种的后果。
7. 疑点结论是“确认前不得使用”时，在 `suggestion` 里写明哪些规则不得执行，并把这些规则加进 `refs`（`score_compute` 会据此拒绝）。
8. 别名不能和其他对象的名称冲突；`scope` 只写指标自身的适用范围；示例参数要在 `note` 里写明“示例参数，不是原文数值”；平均值类度量名称要写成“单均…”。
9. 差异清单可能有遗漏，等级线这类表格要逐格对照 golden。

## 验收

- `node --test --test-name-pattern=<城市> "tests/library/*.test.mjs"` 0 失败（入库前“已登记”一项在预演里已按真实流程处理）。
- 审核报告里每一处差异、每条新疑点、每个低置信度对象都有交代。
- 没有手改过库、`index.json`、`reference/`、其他城市的目录。
