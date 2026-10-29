---
name: scheme-import
description: 方案导入：把一个城市的考核方案导入指标库（迁移、应用代确认决策、跑测试、出审核报告、通过后入库）。用户说“导入某城市”“新增城市”“加载方案”时先加载。
---

# 方案导入

目标：从 `reference/<期间>/<城市>.json`（方案解析树，唯一事实来源）产出该城市的指标库，每个字段都能回到本城市原文得到证明。导入由 `scheme_import` 完成；你的工作是读懂审核报告、逐处判断差异、向用户交代清楚，再决定是否入库。

## 步骤

1. **确认范围。** 城市、期间（默认 2026-10）、结构参照城市（默认广州）。用 `metric_search` 或 `scheme_diff` 看这个城市是否已导入；已导入的不能覆盖重导（会丢掉决策痕迹和变更日志），直接告诉用户当前版本，想改什么走 `decision_propose`。方案文件和库文件都由工具自己读，不要用 bash、glob、grep、read 去找。
2. **预演。** `scheme_import`，`city` 填城市名，不传 `dryRun`（默认预演，什么都不写）。它在临时副本里迁移 → 应用决策表 → 跑该城市的库测试 → 出审核报告。
3. **读审核报告，逐项过：**
   - `tests`：失败必须为 0，失败项写明原因，不要绕过；
   - `decisions.unmatched / ambiguous / missing`：非空说明本城市原文与参照城市不同，要补城市特有的决策（见 issue-triage）；
   - `newOpenIssues`：决策表没覆盖的新疑点，每条都向用户说明；
   - `lowConfidence`：低于 0.7 的对象必须被某条 open 疑点引用，否则是缺陷；
   - `diffAgainstBase`：与参照城市的逐处差异，每一处判断是真实差异（等级线、条款增删、措辞变化）还是解析噪音（跨页断句、单元格合并），并说明库里如何体现；
   - `transfer.needsManualWork`：迁移做不了的项，读本城市原文人工核对。
4. **城市特有的检查**（对照 `tests/library/golden-2026-10.json` 的 `cities.<城市>`）：南昌、太原、岳阳的奖金包公式城市范围与适用区域不一致（补决策，不写 `scopeNote`），等级线只填了 B 级（`lines` 只写有值的等级，其余留疑点）；宁波原文没有 5.6 补充规则，“极差占比超过 20% 豁免”要删除；东莞 C/D 安全线 35/33 偏低、表头写作“难度等级”，都开疑点。
5. **向用户汇报。** 预演卡片（scheme_import 自己的卡片）就是答复：测试数、差异、新疑点、低置信度对象都在卡片里。正文写 1–3 句：测试结果、你没有把握的地方、要用户确认的事，并明确这是“代确认”的暂定口径，不是发布方的答复。
6. **入库。** 用户同意后再调 `scheme_import`，`dryRun: false`。dsh 弹出审批；批准且测试 0 失败才写入并登记（还有 open 疑点为 `draft`，否则 `current`）。命令行等价：`node scripts/library/import-city.mjs <城市> [--dry-run]`。
7. **入库后。** 城市特有的决策写进 `data/library/decisions/<期间>.json`，运行 `node scripts/library/apply-decisions.mjs <城市>`；`npm test` 0 失败。

## 规则

- `sourceBlocks[].text` 是原文逐字摘录，所有 `meta.source` 地址都登记在 `sourceBlocks` 里，每个对象至少引用一处原文。
- 数值一律从本城市原文重新读，不沿用参照城市；块序号会偏移，按引用文字重新定位。
- 所有对象 `meta.status` 为 `pending`；`validationIssues` 全部 open、不带 `resolution`，编号从 1 连续；`changeLog` 只有一条 import 记录；`scheme.extractedBy` 写 `dsa-subagent`，不写模型名称。
- 计权单量按原文；覆盖规则只保留本城市原文里有的条款；`formula.display` 由 `formula.ast` 生成，不手写。

## 容易踩的坑

1. 目标树把几行合并成一个单元格时整格引用，不只截一段。
2. 疑点的 `problem`、`draft`、`suggestion` 里的城市名和数值按本城市重写。
3. 置信度只有原文逐字相同才能沿用参照库；被 open error 疑点引用的上限 0.7，open warning 的上限 0.85。
4. 生成的展示式要读一遍是否还表达原意；不对就改度量的名称或结构，不手写展示式。
5. 原文写在别处的限定条件（如“剔除自提单、取消单”）不能当本对象的事实，要写明并开疑点。
6. 疑点结论是“确认前不得使用”时，在 `suggestion` 里写明哪些规则不得执行，并把规则加进 `refs`。
7. 别名不和其他对象重名；示例参数在 `note` 里写明“示例参数，不是原文数值”；平均值类度量名写成“单均…”。
8. 差异清单可能有遗漏，等级线这类表格要逐格对照 golden。

## 验收

- `node --test --test-name-pattern=<城市> "tests/library/*.test.mjs"` 0 失败；
- 审核报告里每一处差异、每条新疑点、每个低置信度对象都有交代；
- 没有手改过库、`index.json`、`reference/`、其他城市的目录。
