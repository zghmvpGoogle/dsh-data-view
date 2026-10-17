# 指标库抽取指南

给负责抽取城市指标库的执行者（包括子代理）。目标：从一个城市的方案解析树产出 `dsa-metric-library/2` 格式的指标库，并且**每个字段都能回到本城市原文得到证明**。审核方按本文和 `tests/library/` 验收；每轮审核发现的新问题会补进本文。

## 输入与产出

| | 路径 |
|---|---|
| 本城市方案解析树（唯一事实来源） | `reference/2026-10/<城市>.json` |
| 结构参照（格式、对象粒度、命名） | `data/library/2026-10/广州/library.json`（另有中山、太原） |
| 本城市“标准答案” | `tests/library/golden-2026-10.json` 中的 `cities.<城市>` |
| 与广州原文的逐处差异 | `node tests/library/scheme-diff.mjs <城市>` |
| **产出：指标库** | `data/library/2026-10/<城市>/library.json` |
| **产出：解析树副本** | `data/library/2026-10/<城市>/source/tree.slim.json`（与 reference 下的文件逐字节相同） |

不要修改：`data/library/index.json`、其他城市的目录、`tests/`、`reference/`。不要 git commit 或 push。

## 方法：结构迁移 + 逐项回到原文核对

10 个城市的方案出自同一模板，所以可以沿用广州库的对象结构，但**任何值和引用都不能直接沿用**：

1. 先运行 `scheme-diff.mjs`，读完本城市与广州的每一处差异，判断每一处是真实差异（城市、等级线、条款增删、措辞变化）还是解析噪音（跨页断句、单元格合并方式不同）。
2. 用脚本把广州库的对象逐个迁移到本城市，迁移时：
   - **重新定位每个原文引用**：块序号在城市之间会偏移，按引用文字在本城市树里重新查找地址，绝不沿用广州的块序号。找不到原文的对象，必须人工读本城市原文后重新抽取或删除。
   - **数值一律从本城市原文重新读取**，再和 golden 对照。
3. 处理第 1 步列出的每一处真实差异，确保库里有对应的体现。
4. 运行自检（见下文），修到通过为止。

## 硬性规则

### 原文引用
- `sourceBlocks[].id` 的地址格式：`b<块>`、`b<块>r<行>c<列>`（表格单元格）、`b<块>i<项>`（列表项）；需要只引用单元的一部分时加后缀 `_<n>`。
- `sourceBlocks[].text` 必须是该地址原文的**逐字摘录**（忽略空白后为原文的子串），`section` 写本城市原文中的节号。
- 所有对象 `meta.source` 里的地址都必须登记在 `sourceBlocks` 里。每个对象至少引用一处原文。

### 方案身份与范围
- `scheme.versionId` = `xiaoxiang_partner_station:<城市>:2026-10`，`scheme.period` = `2026-10`，`scheme.range` = `{from: 2026-10-01, to: 2026-10-31}`（以原文“考核周期”为准）。
- `scheme.scope` = `{entity: "city", values: <原文“本方案适用于：”列出的城市>}`；`scheme.label` = `<values 用顿号连接>合作商站点考核 2026-10`。
- `scheme.source` = `{file: null, sha256: <tree.slim.json 的 sha256>, tree: "source/tree.slim.json", pdf: null}`。不写绝对路径。
- `scheme.extractedBy` = `"dsa-subagent"`，`scheme.extractedAt` = 抽取时间（ISO 8601）。不要写任何模型名称或模型 id。
- 奖金包的城市范围（`payout_bonus_pool.params.pool`）**按原文奖金包公式写**。和适用区域不一致时，不要自行合并，而是新增一个 `open` 疑点说明不一致，等分析师处理。不要写 `scopeNote`，那是分析师确认后才写的字段。

### 审核状态：抽取者不能替分析师确认
- 所有对象的 `meta.status` 一律为 `"pending"`，不得出现 `"confirmed"`。
- `meta.confidence` 按本城市原文的清晰程度重新评估，不要照抄广州的值。
- `validationIssues`：逐条检查广州库的疑点是否也存在于本城市原文，存在的重新定位 `refs`、`source` 后保留，不存在的删除，再补充本城市特有的疑点（例如奖金包范围不一致、等级线空白、条款缺失）。所有疑点 `status: "open"`，**不带 `resolution`**。疑点编号从 1 连续编号。
- `changeLog` 重新开始，只有一条：`{seq: 1, time, target: <versionId>, field: "*", before: null, after: "draft", reason: "从方案解析树抽取，参照广州库结构迁移并逐项核对原文", origin: "import"}`。

### 数值与规则
- 主考核表的类别、权重、分值区间、0/80/100 档，等级线，基础奖励、奖励倍数、强排扣罚参数，必须与本城市原文一致（golden 里有现成答案）。
- 只有一部分难度等级填了等级线时，`lines` 只写填了值的等级，并新增疑点说明其余等级空白。
- 月度评级与奖惩（`grade_monthly`、`payout_bonus_pool`、`payout_allocation`、`payout_penalty`）要有可执行模板 `machine`。计权单量**按原文**：原文写“配送完成单量”就用 `completed_delivery_orders`。广州库里的 `pushed_delivery_orders` 是一次未审批的偏离，不得沿用。
- 覆盖规则只保留本城市原文里有的条款。例如原文没有“5.6 补充规则”，就不能有“极差占比超过 20% 豁免”。

### 公式
- `formula.display` 由 `formula.ast` 生成：用度量和指标的 `name` 写出，运算符写 `+ − × ÷`，确保 AST 引用的每个度量名都出现在展示式里。不要手写一个和 AST 不一致的展示式。

### 用例
- `testCases` 的 `source` 重新定位到本城市原文；规则参数变化时同步更新输入和期望值。
- 可执行模板的用例必须全部通过；无法执行的用例在 `note` 里以 `不可执行：` 开头写明原因。

## 自检

```sh
node tests/library/scheme-diff.mjs <城市>                                   # 差异清单
node --test --test-name-pattern=<城市> "tests/library/*.test.mjs"           # 0 fail 才算完成
```

`coverage` 里“已登记到 index.json”一项会失败，这是预期的：登记由审核方完成。除此之外不允许任何失败。

## 交付说明（最后一条消息）

1. 测试结果：通过数、失败数（应只有 index 登记一项）。
2. 差异处理表：`scheme-diff` 列出的每一处差异 → 判断（真实差异 / 解析噪音）→ 库里如何体现。
3. 新增、删除的疑点和覆盖规则，以及理由。
4. 你没有把握、需要分析师判断的地方。

## 审核记录

每轮审核发现的问题记在这里，后续抽取必须避免。

- （暂无）
