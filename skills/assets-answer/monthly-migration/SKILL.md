---
name: monthly-migration
description: 月度迁移：旧路线，把上月按旧格式导入的指标库和决策表迁移到本月。只有用户明确说“迁移”“沿用上月决策”时才加载；新月份方案到了、要生成指标库，用 scheme-build，不要加载本技能。
---

# 月度迁移

目标：新月份的库每个值都来自新月份原文；上月的代确认决策能复用的复用，条款变了的重新审；上月库归档但仍可查、可算、可对比。流程由一条命令完成，你要读报告、处理“需重审”的决策。

## 前提

- 新月份各城市的方案解析树已放进 `reference/<新期间>/<城市>.json`。`scheme.versionId` 是 `xiaoxiang_partner_station:<城市>:<新期间>`，`range` 以原文“考核周期”为准。
- 上月的库和决策表：`data/library/<上期间>/<城市>/library.json`、`data/library/decisions/<上期间>.json`。不手改库文件，口径变化一律走决策表。

## 步骤

1. **预演。** `node scripts/library/new-month.mjs <新期间> --dry-run`：在临时副本里进行，只出报告。`--from <上期间>` 指定上月，`--cities 广州,深圳` 只处理几个城市。
2. **读报告。** 按城市列出测试通过数、沿用的决策数、需重审的决策、新疑点、与上月方案的差异。每处差异判断是真实变化还是解析噪音。单看某城市：`node tests/library/scheme-diff.mjs <城市> --from-period <上期间> --to-period <新期间>`。
3. **正式运行。** `node scripts/library/new-month.mjs <新期间>`：生成 `tests/library/golden-<新期间>.json`；复制决策表为 `decisions/<新期间>.json`，原文在新方案里变了的决策标 `review: "需重审"`（附 `reviewCities`、`reviewDiff`），没变的沿用，引擎口径整体沿用；逐城市导入（参照同城上月库），原文用例按新阈值重算。已有决策表或库时拒绝覆盖，确要重来加 `--force`。
4. **处理需重审的决策。** 这些决策不应用，对应疑点保持 open，新库是 draft，上月库仍是 current。逐条按 issue-triage 重新决定：读 `reviewDiff` 的新旧原文，改该条的 `match.originalIncludes`、`decision`、`rationale`、`patches`，再删掉 `review`、`reviewCities`、`reviewDiff`；也可以用 `decision_propose` 提案，应用时自动去掉标记。
5. **应用并验收。** `node scripts/library/apply-decisions.mjs <城市> --period <新期间>`：匹配不到、匹配多条、缺对象都为 0，疑点全部解决后库变 current，上月库同时自动归档。再 `npm test`，0 失败。
6. **新旧口径各算一次。** `scheme_diff` 看两个版本的对象和字段差异（它的卡片就是答复）；同一批数据在两个版本上各算 `score_compute`，再用 answer 引用两次的结果说哪些站点总分、评级变了。样例或合成数据由工具标注，答复里不说成真实结果。

## 归档

- 新月份的库成为 current 时，同城更早月份的库 `state: "archived"`，变更日志记一条（`origin: "system"`），其他内容不动。
- 归档版本只读：不能提异议、提案、记录核对；仍能计算、对比、查看计算过程。新库还是 draft 时上月库保持 current。

## 容易踩的坑

- 阈值只改了一处，其他值照旧：照旧的值也要回原文核对；措辞里的数字（疑点叙述、决策文字）不会自动改，需重审时一并检查。
- 决策补丁里写死的数字随原文变了，报告不一定标出，要读 `reviewDiff`，别只看标记。
- 块序号在月份之间也会偏移，引用按文字重新定位。
- 测试写死了上月的数字：让它们读库，而不是改数字。
- 只导入了一部分城市：`coverage` 测试会报没有库的城市。要么全部导入，要么只在预演里用 `--cities`。

## 验收

- 新期间每个值都有新原文引用，golden 对照通过；
- 每条决策都有“沿用 / 需重审 / 不适用”的结论，需重审的都已处理或明确留作 draft；
- `npm test` 0 失败，差异和影响向用户汇报过；
- 上月库内容没被修改（只改状态和变更日志）。
