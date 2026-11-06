---
name: monthly-migration
description: 月度迁移：旧路线，把上月按旧格式导入的指标库和决策表迁移到本月。只有用户明确说“迁移”“沿用上月决策”时才加载；新月份方案到了、要生成指标库，用 scheme-build，不要加载本技能。
---

# 月度迁移

每个月方案会改几处阈值、权重、条款。目标：新月份的库**每个值都来自新月份原文**，上月的代确认决策能复用的复用，条款变了的决策重新审，上月库归档但仍可查、可算、可对比。整个流程由一条命令完成，你要做的是读报告、处理“需重审”的决策。

## 前提

- 新月份各城市的方案解析树已放进 `reference/<新期间>/<城市>.json`（解析由外部工具完成，直接使用结果）。方案身份：`scheme.versionId` 是 `xiaoxiang_partner_station:<城市>:<新期间>`，`range` 以原文“考核周期”为准。
- 上月的库和决策表在：`data/library/<上期间>/<城市>/library.json`、`data/library/decisions/<上期间>.json`。
- 不要手改任何库文件；口径变化一律走决策表。

## 步骤

1. **先预演。** `node scripts/library/new-month.mjs <新期间> --dry-run`：全部在仓库的临时副本里进行，真实仓库不变，只出报告。可用 `--from <上期间>` 指定上月（默认取 index.json 里早于新期间的最新期间），`--cities 广州,深圳` 只处理几个城市。
2. **读报告，判断每一处差异。** 报告按城市列出：测试通过数、沿用的决策数、需重审的决策、新出现的疑点、与上月方案的差异（城市名、年月已遮盖）。每处差异判断是真实变化还是解析噪音；真实变化要在库里有对应体现（数值由流水线从新原文重读）。单独看某城市的两月差异：`node tests/library/scheme-diff.mjs <城市> --from-period <上期间> --to-period <新期间>`。
3. **正式运行。** `node scripts/library/new-month.mjs <新期间>`。它依次做：
   - 生成 `tests/library/golden-<新期间>.json`（也可单独运行 `npm run golden -- --period <新期间>`）；
   - 每个城市比较上月与本月方案；
   - 复制 `data/library/decisions/<上期间>.json` 为 `data/library/decisions/<新期间>.json`：决策匹配的疑点原文，或决策补丁所改对象引用的原文，在新方案里变了的，标 `review: "需重审"`，附 `reviewCities` 和 `reviewDiff`（差异片段）；没变的原样沿用；引擎口径（`interpretations`）整体沿用；
   - 逐城市导入（`scripts/library/import-city.mjs`，参照同一城市的上月库，没有上月库时参照新期间的广州）。规则阈值变了，原文用例跟着新阈值重算，`note` 里留下上月的输入和期望；
   - 打印报告。已有决策表或库时拒绝覆盖，确要重来加 `--force`。
4. **处理“需重审”的决策。** 有需重审决策的城市，这些决策**不应用**，对应疑点保持 open，库是 draft，上月库仍是 current。逐条按“疑点处理”技能重新决定：读 `reviewDiff` 里的新旧原文，改决策表里该条的 `match.originalIncludes`（对准新原文）、`decision`、`rationale`、`patches`，再删掉 `review`、`reviewCities`、`reviewDiff`。也可以用 `decision_propose` 提案，应用提案时会自动去掉标记。
5. **应用并验收。** `node scripts/library/apply-decisions.mjs <城市> --period <新期间>`：匹配不到、匹配到多条、缺对象都为 0，疑点全部解决后库变为 current，**同时上月库自动归档**。再运行 `npm test`，0 失败。
6. **用新旧口径各算一次。** 在指标库页面的 变更 → 版本对比 里选两个月份（Remote 方法 `dsaLibrary.compare`），同一批数据各跑一遍，看哪些站点总分、评级、奖金变了；数据是样例城市时先向用户标明“样例数据，不是真实数据”。命令行里也可以用 `scheme_diff` 看对象和字段差异、`score_compute` 在两个版本上各算。把影响向用户汇报。

## 归档

- 新月份的库成为 current 时，同一城市更早月份的库：`index.json` 条目 `state: "archived"`，库内 `scheme.state` 同步，变更日志记一条（`origin: "system"`）。库的其他内容不动。
- 归档版本在页面上只读：不能提出异议、不能提案、不能记录核对；版本选择器把它们放在“历史”下；它们仍能计算、对比、查看计算过程。
- 新月份的库还是 draft 时，上月库保持 current；重审完成、`scripts/library/apply-decisions.mjs` 让库变成 current 的那一刻才归档。

## 容易踩的坑

- 阈值只改了一处，其他值照旧：照旧的值也要逐个回原文核对，流水线重读了数值，但措辞里的数字（疑点叙述、决策文字）不会自动改，需重审时一并检查。
- 决策里写死的数字（如目标线）随原文变了，决策却没变——报告会标出“疑点原文”变了的决策；决策补丁里写死的数则要读 `reviewDiff` 才能发现，别只看标记。
- 块序号在月份之间也会偏移，引用按文字重新定位，不要沿用上月的块序号。
- 测试写死了上月的数字：让它们读库，而不是改数字。
- 只导入了一部分城市：`coverage` 测试会报没有库的城市。要么全部导入，要么只在预演里用 `--cities`。

## 验收

- 新期间每个值都有新原文引用；golden 对照通过；
- 每条决策都有“沿用 / 需重审 / 不适用”的结论，需重审的都已处理或明确留作 draft；
- `npm test` 0 失败；差异和影响向用户汇报过；
- 上月库没有被修改（只改状态和变更日志）；真实库里只有 `data/library` 和 `tests/library/golden-<新期间>.json` 的预期改动。
