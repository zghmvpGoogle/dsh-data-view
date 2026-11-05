# 基础加固计划：真实数据、数据展示、一致性、交互

> **定稿，当前首要目标。** 2026-11-04 制定，同日用户确认第 6 节全部按推荐执行。代码基线：`main` 的 87f26ba。
> 范围：不新增大功能，把已有的页面、对话卡片、右侧结果、看板在**真实数据**上做对、做快、做一致。
> 与 `docs/next-optimization-plan.md` 第 26 节的分工：第 26 节管**取数层**（PostgreSQL 驱动、按日标记、按日度量、真实库映射），本计划管**展示、一致性、交互**，以及取数里直接影响展示的部分（取数时间、接入引导、结果不完整提示）。两边都要改的文件（`datasource/src/loader.ts`）等第 26 节合入后再动。
> 界面规范以 `docs/ui-guidelines.md` 为准；演示、截图、验收用真实数据和真实 DeepSeek（CLAUDE.md）。
> 本文不含真实数据：没有站名、数值、表名和连接信息；只记系统耗时和不含数据的结论。
> 2026-11-04 追加 F6（第 5 节，T8、T9）：引擎的蜕变检查和边界值表、取数按表合并查询、映射建议和试算的取值证据。
> 同日追加 F7（第 5 节，T10–T13），是 F0–F6 之后的下一阶段：评测方法、SQL 解析、答对率、对账归因。

## 0. 结论

2026-11-03 接入了真实主数据库，但产品在真实数据上**基本还跑不起来**，跑起来的部分**显示不一致、交互有断点**。这次审视用真实主库 + 真实 DeepSeek 走了一遍指标库、数据分析、数据源、对话和右侧结果，找出 25 处问题，归成五类：

1. **真实数据通路**：页面新建的连接一算就报“找不到映射文件”（已修，308d666）；映射 0/37 时考核结果只给一句“缺少站点实体映射”和“重试”；每条查询 7 次网络往返，体检一次 70 秒、一个普通问题 4 分钟（往返已在 87f26ba 降到 3 次，但一个城市几十条查询仍是串行）；“重新计算”不重新取数。
2. **数据展示**：数字格式在工具端和页面端各有 5 套以上写法，同一个比值在表里是 0.04、在结论里是百分数；缺值、零、算不出写法不一；只有部分度量有映射时，页面不说结果不完整；站点详情把同一个缺值原因重复三遍。
3. **一致性**：回复卡有两条并行实现（默认的 v1 `render`、开关后的 v2 `answer`），最近的显示修复只进了 v2；默认的 v1 回复不能重算、不能存看板；一个回合会出现两张几乎一样的回复卡；数据来源的说法在页面端有 6 处各自判断。
4. **交互**：在“数据分析”页点任何数字打开“计算过程”都会报错（看板页单独修过）；错误不说原因、不给下一步；按钮置灰的原因只在悬停提示里。
5. **工程**：没有在真实数据上跑的冒烟检查；显示上的决定一部分写在组件里，测不到。

按 F0–F5 六个阶段做，约 12 个工作日（真实映射和取数层由第 26 节并行做），从 F0.2 开始。同日追加 F6（约 4.5 天）：引擎的蜕变检查和边界值表、取数按表合并查询、映射建议和试算补上名字以外的证据。F7 是之后的下一阶段（约 9 天，另加优化运行）：评测改成配对比较、SQL 按语法树处理、歧义和语义查询交给工具、对账找出最小解释集。第 6 节的 6 个决定已定：默认回复切到 v2、千分位从 1,000 起、“重新计算”每次重新取数、拿不准的真实映射先存“已映射未验证”再请用户确认、11 月数据只提示、v1 观察一轮后再删。

## 1. 怎么查的

| 项 | 做法 |
|---|---|
| 环境 | 本机新起一个 dsh（独立 `DSH_HOME`，复制了数据源清单、凭据和 web profile），主数据库是数据源页面里配置的真实 PostgreSQL；模型是页面里配的真实 DeepSeek-V4.1-Flash |
| 页面 | 指标库总览、度量与映射、数据源、数据分析（考核结果、站点详情、看板、对账与回测、版本影响），1440 浅色 / 深色、390 浅色 |
| 映射 | 为了看“部分映射”下的显示，只在这个临时 `DSH_HOME` 的状态目录里写了站点实体和 3 个订单类度量的映射，不在仓库、不在你的 `~/.dsh` |
| 对话 | 真实 DeepSeek 在真实主库上问一个订单量问题，读会话日志里每次工具调用的耗时 |
| 代码 | 逐个对照现象找到代码位置（下表“位置”列） |
| 测试 | `npm test`：1698 项，0 失败，12 项按条件跳过，3 项 todo |
| 时点 | 页面和对话的实测在 87f26ba 之前（驱动仍是 7 次往返）；R3 的耗时是改前的数 |

## 2. 发现

严重度：**高** = 真实数据上不能用或显示错误；**中** = 明显影响理解或违反规范；**低** = 工程债。

### 2.1 真实数据通路

| # | 问题 | 现象 | 位置 | 严重度 |
|---|---|---|---|---|
| R1 | 映射文件按 dsh 的工作目录找 | 页面新建的连接，映射文件只存在状态目录（`$DSH_HOME/dsa/repo/...`）；`resolveFile` 只看仓库里有没有，没有就按进程工作目录找，主库打不开，考核结果、对话取数全部报“找不到映射文件” | `tools/src/warehouse.ts` `resolveFile` | 高（**已修**，308d666） |
| R2 | 真实主库没有映射 | 0/37 个度量、没有站点实体映射；考核结果只显示“考核结果计算失败：缺少站点实体映射”和“重试” | 配置状态；`library/results/ResultsView.tsx` 的错误分支 | 高 |
| R3 | 取数慢 | 改前每条查询 7 次往返；本机到主库单次往返约 0.55 秒，一条查询约 4 秒。真实对话里 `data_profile` 70 秒、`catalog_describe` 27 秒，一个普通问题整回合 4 分 12 秒、9 步、25.5 万 token；考核结果首次计算超过 25 秒。87f26ba 降到 3 次往返（第 26.1 节）后，一条查询仍约 1.7 秒，而加载器和体检的几十条查询是串行的、连接池只有 2 个连接 | `datasource/src/postgres.ts` `createPool()`、`datasource/src/loader.ts`、`tools/src/data-tools.ts` | 高（一半已修） |
| R4 | “重新计算”不重新取数 | 城市输入按版本缓存到进程结束（只有保存映射时清空），“重新计算”34 毫秒返回同一次运行；主库每天更新，页面看不出数据是什么时候取的 | `tools/src/warehouse.ts` `cityInputFor`；`mapping-edit.ts` 的 `inputs.clear()` | 高 |
| R5 | 错误是死路 | “缺少站点实体映射”不说去哪补；数据源卡片不显示映射进度；“版本影响”失败只写“对比失败。重新选择版本再试。”，Remote 给的原因被丢掉 | `ResultsView.tsx`、`datasources/DataSourcesPage.tsx`、`analysis/ImpactView.tsx:30` | 中 |
| R6 | 有新月份数据、没有新月份方案 | 主库已有 11 月的数据，指标库只有 2026-10；页面不提示现在看的是哪个月、为什么 | `analysis/AnalysisPage.tsx` | 低 |

### 2.2 数据展示

| # | 问题 | 现象 | 位置 | 严重度 |
|---|---|---|---|---|
| D1 | 数字格式没有统一来源 | 工具端：`run-util.ts` `fmtValue`、`answer/format.ts` `written`（超过 4 位才加千分位）、`intents.ts` `money`、`simulate.ts` `yuan`、`reconcile.ts` `twoDecimals`、`render-columns.ts` 的 `toFixed`；页面端：`library/results/derive.ts` 的 `formatScore` / `formatMoney` / `formatMoneyShort` / `formatMetric`、`whatif-view.ts` 的 4 个、`measures/editor.ts` `formatTrialValue`。实测：同一个超时占比，回复卡表格是两位小数的比值、结论里是百分数；对话里单量不加千分位，页面金额加千分位、指标卡写“万” | 见左 | 高 |
| D2 | 缺值、零、算不出写法不一 | 未评级站点：总分“—”、奖金“0”、扣罚“—”；缺度量的考核项：得分“—”、失分“0.0”；指标列写斜体“缺值” | `ResultsTable.tsx:150`、`LossAnalysis.tsx:87`、`derive.ts` `formatMoney` | 中 |
| D3 | 部分数据不说不完整 | 只有 3/37 个度量有映射时，页面照常显示指标卡（参评 0 站，但奖金池是大数字），没有一处写“还有 34 个度量没映射，结果不完整” | `ResultsView.tsx` 汇总区 | 高 |
| D4 | 数据来源说法分散 | 页面端 6 处各自判断：`parts/data-source.ts`、`library/results/derive.ts`（`sourcePhrase`、`phraseFromRun`、`sourceKind`）、`library/overview/source.ts` `sourceBanner`、`analysis/reconcile.ts`、`boards/BoardsPage.tsx:122`、`results/ResultPanel.tsx:133`；多处用正则从标签文字里找“合成”“样例”；所有界面都不显示取数时间 | 见左 | 中 |
| D5 | 站点详情重复 | 缺值原因在“失分分析”“考核项”“说明”里各出现一次；每行都写“无排名区域”；没有总分时仍显示改善模拟的表单 | `library/results/StationDetail.tsx`、`LossAnalysis.tsx`、`ImproveSim.tsx` | 中 |
| D6 | 版本影响默认比两个城市 | 选中广州 10 月时，“之前”默认是另一个城市的版本（同城没有上月就随便取一个） | `library/compare/CompareView.tsx:34` `defaultFrom` | 中 |
| D7 | 正文出现内部标识 | 数据源卡片和度量页正文里写映射文件路径；体检卡正文写数据库表名（`ui-guidelines` 第 1 节第 2 条） | `datasources/DataSourcesPage.tsx`、`library/measures/MeasuresView.tsx`、`views/OtherCards.tsx` | 低 |
| D8 | 宽度 | 对话卡片里第 4 列表头被截断、没有横向滚动提示；1440 宽打开站点详情后，左边站点表只剩两列 | `parts/Evidence.module.css`、`ResultsView.tsx` 的 `OVERLAY` 阈值 | 低 |

### 2.3 一致性

| # | 问题 | 现象 | 位置 | 严重度 |
|---|---|---|---|---|
| C1 | 两条回复路径 | v1 `render`（模型写数、工具核对）是默认，v2 `answer`（模型只写引用、工具填数）要 `DSA_REPLY=answer`。1.5 的 A/B（合成数据，各 135 次）：答对率 56.3% 对 57.8%，v2 的 token 和 P90 时延约为 v1 的 1/4，v1 有 13 次未结束、6 次提问挂起，v2 都是 0；两者都没过 Phase 1 的绝对门槛，所以 v1 一直是默认。之后 F4 的显示修复（比值列默认百分数、全市行不进名次）只做在 v2；看板的配方也只有 v2 有：默认的 v1 回复在右侧“按原条件重算”“存为看板”都是灰的 | `tools/src/index.ts:87`、`skills/src/index.ts:23`、`results/ResultPanel.tsx:174-180`、`library-host/src/session-results.ts:120` | 高 |
| C2 | 一回合多张回复卡 | 模型在一个回合里调了 3 次 `render`（一次被退回，一次补假设），回合尾部出现两张几乎一样的回复卡 | `turn/turn-cards.ts`（按顺序保留全部卡片） | 中 |
| C3 | 术语打架 | 总览“考核项确认 17/17 · 口径暂定，待人工核对”和“人工核对进度 0/17”并排；版本选择器写“当前 · 代确认”，旁边又一个“代确认”标签；度量页“置信度”一列紧挨映射状态，看不出是抽取的置信度 | `library/overview/OverviewView.tsx`、`library/common/VersionPicker.tsx`、`library/LibraryPage.tsx`、`MeasuresView.tsx` | 中 |
| C4 | 起始问题不看数据状态 | 新会话的“把本月结果和官方结算表对账”在没有官方结算文件的真实库上一定答不了 | `starters/prompts.ts` | 低 |

### 2.4 交互

| # | 问题 | 现象 | 位置 | 严重度 |
|---|---|---|---|---|
| I1 | 全局页打不开计算过程 | 数据分析页没有在屏会话，`openTrace` 调 `sidebarRight.openResource` 抛 `sidebarRight: no session surface is mounted`；考核结果、站点详情、失分分析、改善模拟里的每个数字都点不开（看板页有自己的抽屉，没事） | `client-ui/src/client/index.ts:146`；`library/results/*.tsx` | 高 |
| I2 | 置灰不说原因 | “按原条件重算”“存为看板”置灰时原因只在 `title` 悬停提示里，键盘和触屏看不到 | `results/ResultPanel.tsx:174,180` | 中 |
| I3 | 长等待没有进展 | 真实库首次计算几十秒，只有“计算中…”；对话里工具一跑 70 秒，看不出在做什么 | `ResultsView.tsx`、`views/ToolView.tsx` | 中 |
| I4 | 错误不给下一步 | 见 R5；另有“方案读取失败：<英文原文>” | `analysis/AnalysisPage.tsx` 等 | 中 |

### 2.5 工程

| # | 问题 | 说明 |
|---|---|---|
| E1 | 测试没覆盖真实路径 | PG 测试用的映射文件在仓库里，碰不到 R1；没有任何在真实数据上跑的冒烟检查（`board-check.mjs` 按合成数据设计） |
| E2 | 显示决定写在组件里 | 前端测试全是纯函数测试（约 170 项），但一部分格式、缺值、来源的决定写在 `.tsx` 里，测不到 |
| E3 | 文案分两处 | 约 940 行中文直接写在 `.tsx` 里，`locales.ts` 829 行；本计划不迁移，只用术语检查防止说法打架 |

## 3. 目标与验收口径

| 目标 | 可验证的标准 |
|---|---|
| T1 真实数据跑得通 | 真实主库上，主库覆盖的城市版本有站点映射，权重项度量全部有映射且试算通过；考核结果有评级；4 个典型问题（最差站点、某站失分、某指标分布、自由查询）真实对话无报错 |
| T2 跑得快 | 每条查询 ≤ 3 次往返；本机网络下 `data_profile` ≤ 15 秒，考核结果首次计算 ≤ 10 秒，典型问题整回合 P50 ≤ 90 秒 |
| T3 数据新鲜、标明来源 | 每个结果写明数据来源和取数时间；“重新计算”重新取数；只有部分度量有映射时，每个视图顶部一条“结果不完整”提示 |
| T4 一种写法 | 同一个数在卡片、右侧、页面、看板上文字相同；缺值一律“—”加原因，零只表示真的是零；工具端和页面端格式化只走一个模块 |
| T5 一条回复路径 | 默认 v2；回复都能重算、能存看板；一个回合尾部只有一张回复卡 |
| T6 每个数字都能点开 | 指标库、数据分析、看板、对话、右侧，所有带计算过程的数字点开不报错 |
| T7 每个错误有下一步 | 错误写原因（中文）和一个动作按钮；置灰的按钮旁边写原因 |
| T8 引擎经得起不靠标准答案的检查（F6.1） | M1–M5 在 10 个城市库、随机输入上 0 失败；边界值表经 Claude 对照原文审过；故意改错一个比较符或方向时，测试会失败 |
| T9 映射有名字以外的证据（F6.2、F6.3） | 一个城市取数的查询数降到按表合并后的组数（合成数仓广州 70 → 25 以下）；对抗式数仓 v2（带列注释）第一候选 ≥ 24/37；试算能报包含关系、按日与整月不一致、得分分布异常；检查没过的映射存“已映射未验证” |
| T10 评测结论可信（F7.1） | 每次 A/B 都报配对差异和 95% 区间；采用评测员判分要求一致率 ≥ 80% 且 kappa ≥ 0.6；真实数据留出题有基线 |
| T11 答得准（F7.3） | 有歧义的题由工具给出两种理解，h10、h18 每题 ≥ 4/5；留出 18 题答对率与 1.5b 的配对差异区间下限 > 0（合成数据） |
| T12 SQL 按语法树处理（F7.2） | PostgreSQL 上的只读检查和列溯源都基于解析器的语法树；CTE、子查询能溯源到基表列 |
| T13 对账说得出是哪条决策（F7.4） | 合成试验 20 次里找回打进去的变体组合；有官方结算后在真实库上跑一次 |

## 4. 不做

- 新页面、新图表类型、新的分析能力、定时刷新、多人权限。
- 文案整体迁移进 `locales.ts`（E3）。
- 11 月的考核：方案没到之前不在 10 月方案上算 11 月的数据（第 6 节第 5 项）。
- dsh 核心的改动。
- 引入 LangChain、LlamaIndex 这类 agent 框架：dsh 已有扩展点，多一层抽象只会多花 token、多一层排错。
- 通用 Text2SQL（Vanna、DB-GPT 等）：它们让模型自己写查询出数，和“模型只引用、数字由工具填”的原则相反。
- 整套引入 Cube 或 dbt：语义查询只借鉴 MetricFlow 的规格（F7.3b）。

## 5. 分阶段任务

“执行”列：**C** = Claude 自己做；**G** = 交给 Grok（只用代码和合成数据，任务卡写明不得提交推送，`docs/grok-assistant.md`）。所有真实数据上的验收和截图由 Claude 做。

### F0 止血（0.5 天）

| # | 任务 | 文件 | 执行 | 验收 |
|---|---|---|---|---|
| F0.1 | 映射文件只在状态目录时按仓库路径解析（R1） | `tools/src/warehouse.ts` | C | **已完成**（308d666）：`tests/host/state.test.mjs` 回归用例（去掉修复时失败）；真实主库上考核结果从“找不到映射文件”变为按映射取数 |
| F0.2 | 全局页的计算过程（I1）：看板页的抽屉提成 `trace/TraceDrawer.tsx` + 页面级状态，挂在数据分析页和指标库页；`openTrace` 先试右侧栏，没有在屏会话时打开页内抽屉 | `client-ui/src/client/index.ts`、`trace/`、`analysis/AnalysisPage.tsx`、`library/LibraryPage.tsx`、`boards/BoardsPage.tsx` | G | 纯函数测试：有 / 没有在屏会话各走哪条路；Claude 在真实数据上点站点详情里的数字，抽屉打开、Esc 关闭、焦点回到数字 |
| F0.3 | 一回合一张回复卡（C2）：回合尾部只显示最后一张回复卡，之前的收进“本回合早先的回复（N）” | `turn/turn-cards.ts`、`turn/TurnCards.tsx` | G | `tests/client/` 新用例：两张 `dsa/render` 只显示后一张；体检、导出等其他卡不受影响；会话回放结果相同 |

### F1 真实数据通路（3 天；真实映射由第 26 节并行）

| # | 任务 | 文件 | 执行 | 验收 |
|---|---|---|---|---|
| F1.1 | 并发取数（R3 的后一半；往返 7 → 3 已在 87f26ba 完成）：连接池 2 → 4；加载器和体检里互不依赖的查询并发（上限 4）；表目录按数据源版本缓存 5 分钟。改 `loader.ts`，等第 26.4 节合入后再做 | `datasource/src/postgres.ts`、`datasource/src/loader.ts`、`tools/src/data-tools.ts` | G | 加一个本机 TCP 延迟代理（每包 +50 ms）的测试，单城取数和 `data_profile` 比串行快 ≥ 2 倍，结果逐值相同；只读、超时、行数上限、危险函数拦截的现有测试照旧。Claude 先在真实主库上量 87f26ba 之后的耗时，已达到 T2 就只做目录缓存 |
| F1.2 | 取数新鲜（R4）：输入缓存记取数时间，10 分钟过期；页面“重新计算”和右侧“按原条件重算”带 `refresh` 清掉这个版本的缓存；运行记录和卡片 meta 带 `fetchedAt`；考核结果、右侧结果、看板组件、对话步骤卡写“数据取于 HH:MM”。已发布结算批次照旧读冻结输入 | `tools/src/warehouse.ts`、`library-host/src/runs.ts`、`index.ts`（Remote `compute` 加可选参数）、`library/results/ResultsView.tsx`、`results/ResultBody.tsx` | G | 合成 SQLite：改数仓一个值，不带 `refresh` 仍是旧运行，带 `refresh` 换新运行且值变；数据没变时重新计算得到同一运行；取数时间显示到分钟（`ui-guidelines` 第 5 节） |
| F1.3 | 接入引导（R5、C4）：Host 的取数错误带结构化 `code`（`no-station-mapping`、`no-mappings`、`connect`、`mapping-file`…）和中文原因；考核结果对这些错误显示空状态加动作（去度量与映射 / 去数据源 / 重试）；数据源卡片写映射进度（站点映射有无、度量 n/37），带“去建映射”；起始问题按数据状态过滤（没有官方结算文件时不出对账那一条） | `tools/src/warehouse.ts`、`library-host/src/types.ts`、`library/results/ResultsView.tsx`、`datasources/*`、`starters/` | G（错误码表 C 先定） | 纯函数测试：每个 `code` 对应的文案和动作；起始问题过滤；Claude 在只有站点映射、没有度量映射的真实库上截图 |
| F1.4 | 真实库映射（R2）：由第 26 节的工作建（站点实体、度量、按日标记），本计划不重复；这里只要求建完后在你本机的状态目录（`~/.dsh/dsa/`）里生效，本计划的真实数据验收都在它之后 | 只写状态目录的映射文件，不进仓库 | C | 权重项度量全部有映射且试算通过；考核结果有评级；含义拿不准的度量按第 6 节第 4 项列清单给你 |
| F1.5 | 月份提示（R6，可选）：主库最新数据的月份晚于最新方案时，数据分析页顶部一行说明现在显示的是哪个月、新月份方案还没导入 | `analysis/AnalysisPage.tsx`、`tools/src/data-tools.ts` | G | 合成数据：数仓多一个月时出现提示，没有时不出现 |

### F2 数据展示统一（3 天）

| # | 任务 | 文件 | 执行 | 验收 |
|---|---|---|---|---|
| F2.1 | 数字格式（D1）：Claude 把下面的格式表写进 `ui-guidelines` 新增的 4.11；Grok 在 `@dsa/fixtures` 新建 `src/format.ts`（工具端和页面端都依赖它），替换第 2.2 节列出的全部格式化函数；`sql_query` 和公式列没有单位时按取值和表头推断（整数 → 计数，表头含“率”“占比”且值在 0–1 → 百分数） | `fixtures/src/format.ts`、`tools/src/*`、`client-ui/src/client/**` | C 定表，G 实现 | 按表逐行的用例；扫描测试：`tools/src`、`client-ui/src` 里 `format.ts` 之外不许 `toFixed(` / `toLocaleString(` / `Intl.NumberFormat`（放行表写理由）；`scripts/eval` 的数字解析认千分位，`npm test` 0 失败 |
| F2.2 | 缺值与零（D2）：算不出一律“—”，原因写在行内或悬停；零只在真的算出 0 时出现；未评级站点的奖金、缺度量考核项的失分改为“—” | `library/results/derive.ts`、`LossAnalysis.tsx`、`ResultsTable.tsx` | G | 视图模型测试：未评级、免考、不参评、缺度量四种站点 / 考核项的每一格 |
| F2.3 | 结果不完整提示（D3）：运行的取数报告带缺映射的度量和算不出的考核项；考核结果、右侧结果、看板、对话步骤卡顶部一条提示“还有 N 个度量没有映射，M 个考核项算不出，结果不完整”，带“去补映射”；参评站点为 0 时奖金类指标卡写明“没有站点参评” | `library-host/src/runs.ts`、`tools/src/compute.ts`、`library/results/ResultsView.tsx`、`results/ResultBody.tsx` | G | 合成数仓去掉 3 个度量映射：各视图都出现同一句提示、数字相同；映射补全后提示消失 |
| F2.4 | 来源标注收敛（D4）：Claude 定 `DataProvenance { kind: 'sample' \| 'synthetic' \| 'warehouse' \| 'custom'; label; fetchedAt?; partial?; baseline: 'trial' \| 'settlement' }`，工具和 Host 在 meta、运行里写这个结构；页面端只留一个 `provenanceView()`，删掉 6 处各自的判断和按文字找“合成”的正则 | `fixtures/src/types.ts`、`tools/src/warehouse.ts`、`library-host/src/runs.ts`、`client-ui/src/client/parts/data-source.ts` 等 6 处 | C 定类型，G 实现 | 同一个 meta 在考核结果、右侧、看板、对账、总览上得到相同的标签和横幅文字（逐面测试）；旧会话里没有新字段的 meta 照旧能显示 |
| F2.5 | 站点详情去重（D5）：考核项只列一遍，缺值原因各写一次；“无排名区域”在头部写一次；没有总分时改善模拟换成一句原因 | `StationDetail.tsx`、`LossAnalysis.tsx`、`ImproveSim.tsx` | G | 视图模型测试；Claude 真实数据截图，详情高度明显下降 |
| F2.6 | 版本影响默认（D6）：默认对比同城上一个月；没有就请用户选，不默认另一个城市；失败写 Remote 给的原因 | `library/compare/CompareView.tsx`、`analysis/ImpactView.tsx` | G | `defaultFrom` 用例：同城有上月、同城没有上月；错误文案 |
| F2.7 | 标识弱化（D7）：文件路径、表名从正文移到标识位置（`IdText`）或展开项 | `DataSourcesPage.tsx`、`MeasuresView.tsx`、`views/OtherCards.tsx` | G | `ui-guidelines` 第 6 节第 2 条；截图 |
| F2.8 | 宽度（D8）：卡片表格放不下时首列固定、出现横向滚动阴影；站点详情在 1440 以下改为浮层（阈值按实测定） | `parts/Evidence.module.css`、`ResultsView.tsx` | G | `screenshot-*.mjs --audit` 无横向溢出；Claude 截图 1440 / 390、浅色 / 深色 |

**F2.1 的格式表**（第 6 节第 2 项已定：千分位从 1,000 起；例子是虚构的数）：

| 类型 | 写法 | 例子 |
|---|---|---|
| 分数（总分、得分、失分、调分） | 1 位小数 | 85.3 |
| 金额（奖金、扣罚、奖金包） | 2 位小数，1,000 起加千分位；指标卡里 1 万起写“万”，保留 2 位 | 1,234.50；12.35 万 |
| 比率（单位是 ratio，或表头含“率”“占比”且值在 0–1） | 百分数 2 位小数；绝对值小于 0.1% 时 3 位 | 96.25%；0.045% |
| 计数、单量、人数、站数 | 整数，1,000 起加千分位 | 12,480 |
| 时长 | 2 位小数 + “分钟” | 31.25 分钟 |
| 差值 | 带符号，负号用“−”（U+2212），精度同原量；比率的差用百分点 | +1.2；−0.85；+0.35 个百分点 |
| 算不出 | “—”，原因写在同一行或悬停里 | — |
| 单位的位置 | 表格里单位写在表头，单元格只写数；正文和卡片里数后加单位 | 表头“奖金（元）” |
| 不按数字处理 | 编号、年份、日期、站点 ID 是文字，不加千分位 | 2026-10 |

### F3 一条回复路径（2 天 + 观察一轮）

| # | 任务 | 文件 | 执行 | 验收 |
|---|---|---|---|---|
| F3.1 | 默认切到 v2 `answer`（C1，第 6 节第 1 项）：`DSA_REPLY` 默认 `answer`，`DSA_REPLY=render` 保留一轮作退路；README、人设、技能说明同步 | `tools/src/index.ts`、`skills/src/index.ts`、`scripts/dsh/run.sh`、README | G | `scripts/eval/ab.sh` 4 题 × 1 次冒烟（合成数据）不比切换前差；Claude 在真实库上问 6 个典型问题：都能答、回复都能重算和存看板、一个回合一张回复卡 |
| F3.2 | 共用卡片跟上 F2：`sql_query`、`metric_compute` 等步骤卡在两种模式下都走 F2.1 的格式 | `tools/src/data-tools.ts`、`tools/src/compute.ts` | G | 步骤卡用例 |
| F3.3 | 观察一轮没有回退后删除 v1（原计划 1.6）：`render` 相关的写数核对、对齐、结论绑定、引用核对，guards 里只为 v1 存在的检查，`skills/assets-answer` 并回 `skills/assets`，人设只留一份 | `tools/src/render-*.ts`、`conclusion-binding.ts`、`quoted-values.ts`、`guards/src/*`、`skills/` | G | 净删除 ≥ 1,500 行；`npm test` 0 失败；冒烟同 F3.1 |
| F3.4 | 术语（C3）：Claude 在 `ui-guidelines` 第 5 节补一张术语表（试算 / 结算批次；实测 / 合成 / 样例；待审 / 已确认 / 自动通过；未映射 / 已映射 / 已验证；缺值 / 算不出 / 不参评 / 免考），每个词一个意思；按表改总览指标卡、版本选择器、度量页列名 | `docs/ui-guidelines.md`、`OverviewView.tsx`、`VersionPicker.tsx`、`MeasuresView.tsx` | C 定表，G 改 | 扫描测试：界面代码里不出现表里列为“不用”的同义词；总览四张卡读起来不互相矛盾（Claude 截图核对） |

### F4 交互可靠（2 天）

| # | 任务 | 文件 | 执行 | 验收 |
|---|---|---|---|---|
| F4.1 | 统一错误状态（I4、R5）：一个 `ErrorState`（一句中文原因 + 一个动作）；Remote 错误按 F1.3 的 `code` 映射，未知错误写“出错了”加重试，不把英文原文放正文（原文进“技术细节”展开项） | `library/common/ui.tsx`、各页面的错误分支 | G | 扫描：页面端没有直接渲染 `error.message` 的地方（放行表写理由）；每个 `code` 的用例 |
| F4.2 | 置灰写原因（I2）：按钮下方或旁边一行弱化文字写原因，`title` 只作补充 | `results/ResultPanel.tsx`、`results/SaveToBoard.tsx`、`measures/MappingEditor.tsx`、`common/Gates.tsx` | G | 用例：不能重算的结果显示原因文字 |
| F4.3 | 长等待（I3）：超过 2 秒的计算和取数显示已用秒数和阶段（取数 / 计算）；对话步骤行在工具运行中显示已用秒数 | `ResultsView.tsx`、`views/ToolView.tsx` | G | 用例：计时器文案；Claude 真实数据截图 |

### F5 工程基础（1.5 天，穿插在 F1–F4 里）

| # | 任务 | 文件 | 执行 | 验收 |
|---|---|---|---|---|
| F5.1 | 真实数据冒烟：`client-ui/scripts/real-smoke.mjs`，走总览、考核结果、站点详情（点一个数字）、看板、数据源，加 4 个真实对话问题；检查没有 `pageerror`、正文没有英文报错、表格数字符合 4.11、计算过程能打开、取数时间和不完整提示在该出现时出现。结果写 `$DSH_HOME/dsa/acceptance/<日期>/`，不进仓库 | `client-ui/scripts/real-smoke.mjs`、`tests/client/real-smoke.test.mjs`（只测解析和判定） | G 写（对合成数据调通），C 在真实库上跑 | 每个阶段结束 Claude 跑一次，仓库只记“通过 / 不通过”和不含数据的原因 |
| F5.2 | 显示决定进视图模型：`ui-guidelines` 新增第 7 节“组件只排版，格式、缺值、来源、可否点击的决定写在视图模型函数里并有用例”；F2、F4 改到的组件按这条拆 | `docs/ui-guidelines.md`、对应 `.ts` | C 写规则，G 拆 | 新增的视图模型用例 |
| F5.3 | README 顶部加“现在的状态”（真实数据接入情况、默认回复模式、已知限制），其余不动 | `README.md` | G 起草，C 核对 | — |

### F6 正确性与取数效率（2026-11-04 追加，约 4.5 天）

起因有三处：
- **引擎**：引擎直接算奖金和扣罚，但现有验证都出自同一套理解，包括样例推算表和由引擎结果加植入差异生成的合成官方结果（`docs/review-2026-10-29.md` S1）。
- **取数**：仍是一个度量一条查询（`datasource/src/loader.ts` `buildCityInput`），合成数仓广州一次取数 70 条。
- **映射建议**：`mapping_propose` 主要看名字像不像。对抗式数仓 v2 带列注释时，第一候选只命中 18/37、前三 20/37，不带注释 0/37（`data/independent/2026-10/warehouse-v2.json`）；F1.4 的真实映射因此缺少名字以外的证据。

三项都不加页面和分析能力，不违反第 4 节。

**共用的包含关系表**（F6.1 的生成器和 F6.3 的试算检查共用一份，Claude 写）：`fixtures/src/measure-relations.ts`，每条写“左边 ≤ 右边”和出处（指标公式或原文块号）。第一批：

| 关系 | 出处 |
|---|---|
| 配送超时单量 + 未计入超时的虚假单量 ≤ 推配送订单 | 配送准时率公式 |
| 三档严重超时之和 ≤ 配送超时单量 | 复合严重超时率的三档都是超时单 |
| 虚假点送达单量 ≤ 配送完成单量 | 虚假点送达率公式 |
| 整月A类骑手完成单量 ≤ 整月站点总完单 | A类骑手完单占比公式 |
| 闯红灯通过路口次数 ≤ 通过有灯路口次数 ≤ 通过路口次数 | 闯红灯率公式；有灯路口是路口的一部分 |
| 路口超速次数 ≤ 通过路口次数 | 路口超速率公式 |
| 逆行距离 ≤ 行驶距离 | 逆行率公式 |
| 护航戴盔合格骑手数 ≤ 护航采集骑手数 | 戴盔率公式 |
| 有排班且考勤正常骑手数 ≤ 有排班骑手数 | 排班出勤准确率公式 |

不收单位是比率、值可以超过 1 的指标，例如订单达成率、排班产能满足率：比率单位不等于有包含关系。

#### F6.1 引擎的蜕变检查和边界值表（1.5 天）

用不需要标准答案的方法测引擎，共三种：
- **蜕变关系**：改了输入，断言结果必须怎么变；
- **性质测试**：在随机输入上反复跑这些关系；
- **边界值表**：每个阈值两侧各取一点，看结果。

**依赖**：`fast-check@3.23.2` 作开发依赖（`package.json` 的 `devDependencies`，`package-lock.json` 同步；CI 的 `npm ci` 会装）。`npm test` 里用固定种子，每条关系 100 次；环境变量 `DSA_PBT_RUNS` 可调大，本机偶尔跑 2000 次。失败时打印种子和缩小后的反例。

**生成器** `tests/engine/arbitraries.mjs`：
- 以 `engine/fixtures/sample-city.json` 为骨架，随机生成 5–30 个站；
- 难度、排名区域从所用库的分组里取；
- 度量取合理范围内的整数（时长取一位小数），满足包含关系表；
- 逐日度量之和等于月度量；
- 10 个城市库都能用（排名区域的城市前缀换成该库的城市，同 `tests/engine/invariants.test.mjs` 的 `cityRun`）。

**关系清单**（Claude 定，G 实现）：

| # | 改输入 | 断言 | 不比较的及原因 |
|---|---|---|---|
| M1 | 打乱站点在输入里的顺序 | 按站点 id 对齐后，考核项得分、总分、评级、奖金、扣罚、trace 的值都相同 | 没有排除项。已知风险：`engine/src/payout.ts` `apportionCents` 分尾差时，平局给数组里靠前的一项，调用处按评级列表的顺序传值，结果可能随输入顺序变。失败时改成按站点 id 决定平局（不涉及方案口径），由 Claude 审 |
| M2 | 某站一个指标按 `metrics[].direction` 变好，其余不变 | 该项得分不降；该站加权总分不降；该站评级不降（强排按区域内名次，自己的总分升高，名次不会下降） | 奖金：奖金池按全城分配，会随别的站变 |
| M3 | 公式是两个度量之比的指标，分子、分母同乘 k（2、10） | 指标值相等（误差 1e-9），该项得分相等 | 其他考核项：同一度量可能在别处按绝对量用 |
| M4 | 加一个别的排名区域的站 | 原有各站的考核项得分、加权总分不变。如果有按全城相对计分的规则，由 F6.1d 判断后从断言里排除，并写明原因 | 评级：低分线按全城平均分（`grade.ts` 第 203 行起）；奖金池 |
| M5 | 随机输入（把 `invariants.test.mjs` 的守恒检查搬到随机输入上） | Σ 奖金 = 奖金池（到分）；只有优秀、良好、合格拿奖金，只有极差被强排扣罚；trace 里没有 NaN、Infinity | — |

M2 分两层：
- **模板层**：`engine/src/templates.ts` `scoreTemplate`。对 10 个城市库里每条有方向的计分规则，随机取 x1 优于 x2，断言 x1 的得分不低于 x2；
- **站点层**：`runCity`，通过改分子度量让指标变好，例如减少超时单。

**边界值表** `scripts/engine/boundaries.mjs`（新）：
- 遍历 10 个城市库的 5 类阈值：`piecewise_linear` 的 anchors、`ratio_to_target` 的目标、`range_to_adjust` 的区间端点、评级的目标线和安全线、强排比例；
- 每个阈值 t 在 t − ε、t、t + ε 各算一次，ε 取该量显示精度的十分之一；
- 输出“城市、规则、阈值、三点结果、原文摘录”，原文摘录取规则 `meta.source` 对应的 `sourceBlocks` 文字；
- 快照存 `tests/engine/boundaries/2026-10.json`，由 `tests/engine/boundaries.test.mjs` 比对；
- 其他模板（`rule_table`、`daily_breach_penalty`、`per_event_penalty`）和覆盖规则的条件在快照里列为“未覆盖”并写原因，下一轮再补。

Claude 对照原文的“不低于 / 高于 / 低于”逐行审一遍快照，审过再提交；之后任何边界行为的变化都会出现在 diff 里。

| # | 任务 | 文件 | 执行 | 验收 |
|---|---|---|---|---|
| F6.1a | 包含关系表、关系清单（本节）、生成器接口 | `fixtures/src/measure-relations.ts`、`tests/engine/arbitraries.mjs` 骨架 | C | — |
| F6.1b | M1–M5 | `tests/engine/metamorphic.test.mjs`、`tests/engine/arbitraries.mjs`、`package.json`、`package-lock.json` | G | `node --test tests/engine/metamorphic.test.mjs` 在 `npm test` 里 ≤ 30 秒。**变异检查**（本机做，不提交）：把 `templates.ts` `piecewise` 的方向反过来、把 `grade.ts` 的 `w.total >= w.line.targetLine` 改成 `>`、让 `apportionCents` 少分一分，每种改动至少有一条关系或边界值表测试失败 |
| F6.1c | 边界值表 | `scripts/engine/boundaries.mjs`、`tests/engine/boundaries.test.mjs`、`tests/engine/boundaries/2026-10.json` | G 写脚本，C 对照原文审快照 | 快照覆盖 10 城的上述 5 类阈值。审出的不一致，要么改引擎（带回归用例），要么登记疑点（`/issue-triage`），不改快照去迁就 |
| F6.1d | 处理查出的问题 | 引擎、决策表 | C | 每个失败先判断是引擎错、生成器错，还是方案没写清。方案没写清的走决策表，不在测试里放宽 |

#### F6.2 取数按表合并查询（1 天，T2）

**现状**：一个度量一条查询，每条 3 次往返。走 VPN 时每次往返约 0.6 秒，F1.1 之后也只是 4 条并发。

**改法**：
- `buildCityInput` 有五类读取：月度量、参数、按日度量、上月和前月、事实。按下面几项分组，同组的行合成一条查询：表、键列、日期列或月份列、`filter`、统计窗口（`window`）、期间（本月 / 上月 / 前月）、是否按日。
- 合成的写法：`select <键> as key[, <日期> as date], (<取值1>) as v0, (<取值2>) as v1 … from <表> where … group by …`，每组最多 32 列。只合并 where 完全相同的行，不改写取值表达式。
- 写了整段 `sql` / `dailySql` 的行、按日标记，照旧单独查。
- 结果按列拆回各个度量，之后的处理（缺值、负数、`report`）不变。
- 合并的查询报错时，这一组改为逐条重跑，报错仍点名到具体度量，文字和现在一致。
- `BuildOptions.batch?: boolean`（默认 true）留作对照和退路。`mapping_save` 试算只读一个度量，不受影响。
- `report.queries` 照实计数，另加 `report.batched: { groups, rows }`。

开工前确认第 26 节没有未合入的 `loader.ts` 改动（第 7 节）。

| # | 任务 | 文件 | 执行 | 验收 |
|---|---|---|---|---|
| F6.2 | 按上面改 | `datasource/src/loader.ts`、`tests/datasource/loader-batch.test.mjs`（新）、`tests/datasource/warehouse-input.test.mjs` | G | ① 合成数仓广州：`batch: true` 与 `false` 的 `input` 逐字段相同，`report` 除查询数外相同；查询数 70 → 25 以下，`warehouse-input.test.mjs` 断言改成实际数。② PostgreSQL（`DSA_TEST_PG`，CI 有）：同样对照，并断言发出的语句数。③ 同组里一个取值表达式写错时，报错点名这个度量，文字与 `batch: false` 相同。④ `npm test` 的冻结结果不变。⑤ Claude 在本机真实库上量考核结果首次计算的耗时和查询数，前后各一次，记进第 9 节（只记秒数和条数） |

#### F6.3 映射建议和试算：名字以外的证据（2 天，服务 F1.4）

| # | 任务 | 文件 | 执行 |
|---|---|---|---|
| F6.3a | **取值画像**：对每个度量名字分最高的前 8 个候选，按表一次查询本月取值概况：行数、最小、最大、平均、非整数占比、空值占比（一张表一条，用 F6.2 的合并写法）。按度量单位调分：单位是 order、count、person 时，有负数大幅减分，非整数占比 > 5% 减分；单位是 minute、meter 时，有负数减分。列名或注释带“秒 / sec”而度量单位是分钟、带“公里 / km”而单位是米时不减分，草案的取值写成换算（÷ 60、× 1000），并在理由里写明。每次调分都写进 `reasons` | `tools/src/mapping-propose.ts` `rankCandidates`、`mappingPropose` | G |
| F6.3b | **结构传播**：同一指标公式里的度量（从库的 `metrics[].formula.ast` 读，不写死）已有映射时，在同一张表、同一键列和时间列上的候选加 60 分，理由写“同一指标的度量「X」已映射到这张表”。名字分为 0、但与已映射度量同表且取值画像合格的列也作候选：现在要求名字分 > 0，所以 v2 里 `push_ord_qty` 这类列没有候选 | 同上 | G |
| F6.3c | **试算加三项检查**，在现有三条（不报错、有值、无负数）之后：① **包含关系**：当前度量出现在包含关系表里、另一边已映射时，逐站检查，报违反的站数；② **按日与整月一致**：这个度量会按日读时（默认按日集合、库里按日覆盖用到的、新站与恶劣天气日的补充集合），逐日之和与整月值相差 > 0.5% 就报。平均类取值按日读出后相加会算错，这项能抓到；③ **得分分布**：对用到这个度量、其余度量都已映射的权重类考核项，引擎在这个城市算一遍，有 90% 以上的站落在同一个端点分（0 分或满分），或比率指标出现 < 0 的站，就提示。三项都写进 `trial.warnings` 和新增的 `trial.checks: { id, ok, detail }[]`，不挡保存 | `tools/src/mapping-edit.ts` `trialMapping` | C 定规则（本表），G 实现 |
| F6.3d | **检查没过时存“已映射未验证”**：`checks` 里有没过的项时，`saveMapping` 写 `verification.state: 'unverified'`（带 `checks`），不写 `verified`。页面已有的“已映射未验证”标签和 guards 的“假设”标签照常生效（第 6 节第 4 项）。度量与映射页展开该度量后，列出没过的检查 | `tools/src/mapping-edit.ts` `saveMapping`、`client-ui/src/client/library/measures/present.ts` 及其视图模型用例 | G |

验收：
- **合成数仓 v1**：`tests/tools/mapping-propose.test.mjs` 仍是 37/37。
- **对抗式数仓 v2**：`node scripts/verify/warehouse-v2-eval.mjs`，带列注释的第一候选 ≥ 24/37、前三 ≥ 26/37（现在 18、20）。长表 `kpi_cd + kpi_val` 里的 8 个度量不在本项范围，不计划命中。不带注释的从 0 起，记实际数。结果写进 `data/independent/2026-10/warehouse-v2.json`，`tests/host/warehouse-v2.test.mjs` 跟着加断言。
- **构造的错映射**（合成数仓，`tests/tools/mapping-checks.test.mjs`）：
  - 超时单映射到比推配送订单还大的列 → ① 报；
  - 推配送订单用 `avg(...)` → ② 报；
  - 准时率的分子映射到让全城 0 分的列 → ③ 报；
  - 这三种都存成“已映射未验证”；正确的映射三项都过，仍存“已验证”。
- **试算耗时**：合成数仓上，加检查后单次试算不超过原来的 2 倍，记实际数。
- **真实库**（Claude 本机）：对 37 个度量跑 `mapping_propose`，记第一候选、前三候选被采纳的个数，以及三项检查报出的条数，写进第 9 节。不记表名、列名、数值。

### F7 下一阶段：评测方法、SQL 解析、答对率、对账归因（2026-11-04 追加，约 9 天，另加优化运行）

F0–F6 完成后开始，不占本计划的 12 + 4.5 天。四项的先后：
- F7.1 先做，F7.3 要靠它判断改动有没有用；
- F7.2 与其他项无关，可以并行；
- F7.4 要等真实官方结算文件（第 26.3 节：现在供应商考核文件为空），合成数据上的部分可以先做。

#### F7.1 评测方法：同样的 token 换来更可信的结论（1.5 天 + 真实数据题 1 天）

**现状**：
- 每次比较的是两组互相独立的答对率；135 次对话的 95% 区间约 ±8 个百分点，一次改动的效果常落在这个范围里（第 22 节 1.5、1.5b）。
- Wilson 区间是手算后写进文档的，`scripts/eval/` 里没有。
- 判分一致性只看原始一致率（第 17 节决策 5 的 80%）。
- 没有真实数据上的题。

| # | 任务 | 文件 | 执行 | 验收 |
|---|---|---|---|---|
| F7.1a | **区间和配对比较**进报告：`buildReport` 给每个题型和合计写答对率及 95% Wilson 区间；新增 `--baseline <scores.json>`，两批按“题目 + 第几次”配对，写①配对差异，②按题重抽 10,000 次的 bootstrap 95% 区间，③McNemar 检验的 p 值（只看不一致的对）。报告第一行写“新版比基线 +x 个百分点（95% 区间 a–b）”，区间不含 0 才写“有差异” | `scripts/eval/eval-lib.mjs` `buildReport`、`scripts/eval/report.mjs`、`scripts/eval/report.test.mjs` | G | 用例：手算的小例子（4 题 × 2 次）区间和 p 值一致；同一批和自己比，差异为 0、区间含 0；bootstrap 用固定种子 |
| F7.1b | **序贯停止**：`ab.sh --sequential` 每跑完一轮（全部题各一次）就和基线做一次配对比较，在第 2、3、5 轮看结果，α 分别取 0.005、0.01、0.04（近似 O'Brien–Fleming 分配，总的一类错误约 5%）；区间已不含 0 就停，报告写明停在第几轮、为什么停 | `scripts/eval/ab.sh`、`scripts/eval/eval-lib.mjs` | G | 用例：构造的明显变好和完全相同两组数据，前者在第 2 轮停，后者跑满 5 轮 |
| F7.1c | **判分一致性加 Cohen's kappa**：报告里原始一致率旁边写 kappa；第 17 节决策 5 的门槛改为一致率 ≥ 80% 且 kappa ≥ 0.6，两条都满足才采用评测员的判分（判严、判松不对称时原始一致率偏高） | `scripts/eval/eval-lib.mjs`、`docs/next-optimization-plan.md` 第 17 节决策 5 | G 改脚本，C 改决策文字 | 用例：一边全判通过、另一边 80% 通过时一致率 80%，kappa 为 0 |
| F7.1d | **真实数据留出题**：Claude 写 12 道题（最差站点、某站失分、某指标分布、自由查询，各 3 道）。关键事实不经过引擎：取数类用 Claude 手写的 SQL 直接查主库；评分、评级类用 Phase 3.2 只看方案原文写的复算 SQL（`data/independent/<期间>/<城市>/`）在主库上跑。题目、事实、会话和得分都放 `$DSH_HOME/dsa/acceptance/eval/<日期>/`。`scripts/eval/real.sh`（新）用本机 dsh 和主数据库跑题，不建合成数仓，其余同 `ab.sh` | `scripts/eval/real.sh`；题目和事实不进仓库 | C | 跑出第一版基线：答对率、工具调用、token、耗时，写进第 9 节（不写题目、站名、数值）。之后每次改提示词或工具描述，合成题和真实题都跑 |

#### F7.2 SQL 解析换成 PostgreSQL 自己的解析器（2 天）

**现状**：
- `tools/src/sql-columns.ts`（1,435 行）手写解析 select 列表，CTE、子查询、`select *` 只能显示“复杂查询”。
- 只读防护有三层：
  - `datasource/src/sql.ts` `checkReadOnly` 按关键字黑名单拦；
  - `datasource/src/postgres.ts` `UNSAFE_FUNCTIONS` 在整段文字里用正则找“函数名(”：字符串里出现这几个字会误拦，带引号的函数名（`"pg_sleep"(1)`）却拦不住；
  - 真正的保护是只读事务和只读账号。

**依赖**：`libpg-query@18.1.5`（PostgreSQL 解析器编译成的 WASM，2026-09-17 发布），加进 `datasource` 和 `tools` 两个包的 `package.json`，宿主随 `setup-host.sh` 安装。解析器在加载时异步初始化一次。

| # | 任务 | 文件 | 执行 | 验收 |
|---|---|---|---|---|
| F7.2a | **按语法树做只读检查**（只对 PostgreSQL 数据源）：<br>• 只放行一条 SelectStmt，包括 WITH 和 UNION 里全是 select 的情况；<br>• 拒绝 SELECT INTO、`FOR UPDATE / SHARE`；<br>• 函数调用按语法树里的函数名（含 `pg_catalog.` 前缀）对照现在 `UNSAFE_FUNCTIONS` 的名单；<br>• 拒绝读 `pg_authid`、`pg_shadow`、`pg_user_mapping` 等含凭据的系统表；<br>• 解析失败就拒绝，报中文原因。<br>SQLite（只有合成数据）保留现在的检查。只读事务和只读账号不变 | `datasource/src/sql.ts`、`datasource/src/postgres.ts`、`tests/datasource/faults.test.mjs` | G | 现有只读、超时、截断、危险函数测试全过；新用例：注释里、字符串里出现危险函数名时放行；`"pg_sleep"(1)` 这类带引号的写法、带 schema 前缀的写法被拦；CTE 里藏 `insert` 被拦 |
| F7.2b | **列溯源改用语法树**：select 列表的每一列穿过 CTE、子查询和表别名，解到基表的列；`where`、`group by`、`join` 条件照样列出。下面几种仍显示“复杂查询”，并写明原因：窗口函数、`LATERAL`、各分支列不一致的 UNION。PostgreSQL 解析不了的（SQLite 特有写法）退回现在的解析 | `tools/src/sql-columns.ts`、`tools/src/sql-lineage.ts`、对应测试 | G | 现有 `sql_query` 表头溯源测试结果不变；新用例：两层 CTE、带别名的 join、子查询里的聚合都能溯源到基表列；`sql-columns.ts` 行数记前后对比 |

#### F7.3 答对率：把能确定的环节从模型手里拿走（3 天 + 优化运行）

1.5b 留出题的失分主要是三类（第 22 节）：没指出歧义、漏写口径细节、编出原文没写的边界。

**现状**：
- 歧义靠人设一句话（`skills/assets-answer/persona.md` 第 17 行“C组是排名区域还是站点难度、客诉用哪个口径就两种都答”）；
- `metric_search` 是子串匹配，按名称、别名、id、定义从 100 到 30 分几档打分（`tools/src/handlers.ts` `searchOne`）；
- 1.5b 里有歧义的题，每题 5 次只答对 1 次。

| # | 任务 | 文件 | 执行 | 验收 |
|---|---|---|---|---|
| F7.3a | **歧义表从库和运行里算**，不手写。新增 `tools/src/ambiguity.ts`，对每个版本建一张“词 → 几种理解”的表，来源有二：<br>① **指标库对象**：用 `minisearch@7.2.0` 建索引，分词器用库里所有名称、别名作词典做正向最大匹配，词典外的退回二字片段。一个词命中两个以上指标或度量、分数相差在 10% 以内，且都不是名称完全一致时，就是几种理解（例如“客诉率”）；<br>② **站点分组的取值**：站点实体的分组属性（排名区域、站点难度、新老城、站点类型）在本次运行里的取值，一个字母或词同时是两个属性的取值时，就是几种理解（例如“C”既是排名区域后缀，也是难度）。<br>使用：`metric_search` 的结果带 `ambiguity`；`station_rank`、`grade_distribution`、`metric_query` 按分组筛选时，筛选值在另一个属性里也有，结果同时带另一种理解的结果（站数和前几名），`answer` 卡片自动加一行“还有另一种理解：……”，不靠模型记得写。<br>用户原话：先查 dsh 文档有没有在回合开始时读用户消息的扩展点，有就按歧义表扫一遍放进工具上下文，没有就只做上面两处。<br>不用 jieba：词表就是库自己的名称，通用分词词典反而会切错“排班产能满足率”这类词，而且它是宿主要编译的原生模块 | `tools/src/ambiguity.ts`（新）、`tools/src/handlers.ts` `searchOne`、`tools/src/intents.ts`、`tools/src/metric-query.ts`、`tools/src/answer/` | G | 合成数仓 v2（排名区域和难度错开）上用例：“C 组最差的站”的结果带两种理解；“客诉率”命中两个指标并标歧义；名称完全一致的词不报歧义。真实 DeepSeek 跑 h10、h18 各 5 次（合成数据），每题 ≥ 4/5 |
| F7.3b | **语义查询补全**：先从 1.5b 和 F7.1d 的会话日志里数出哪些题走了 `sql_query`，以及 `metric_query` 缺什么参数才没用上（Claude 做，结论写进本节）。再照 dbt MetricFlow 的规格补 `metric_query` 的参数：维度（站点实体的全部分组属性，不只排名区域、难度、全市）、对维度和指标值的筛选、时间粒度（有逐日度量时按日）、排序和条数、与上月比较（有上月度量时）。只借鉴规格，不引入 MetricFlow | `tools/src/metric-query.ts`、`tools/src/index.ts` 的工具描述（≤ 1000 字的限制不变） | C 数缺口，G 实现 | 用例按缺口清单逐条写；留出题里原本走 `sql_query` 的题改走 `metric_query` 的比例记前后对比；F7.1a 的配对比较，留出 18 题答对率的差异区间下限 > 0 |
| F7.3c | **提示词和工具描述半自动优化**（F7.3a、F7.3b 之后，留出题仍低于第 22 节的 75% 门槛时才做）：<br>• 先扩题，由 G 只看方案摘要和数据表清单写 60 道新题（同第 17 节 Z1 的做法）；新题和关键事实都在合成数仓上。分三份：优化用 40 道、调参用 20 道，现有 27 道冻结为测试集，优化过程中不看；<br>• 用 DSPy 的 GEPA 优化器（Python，钉一个发布满两周的版本）改写人设、技能说明和工具描述。目标函数只用 `score.mjs` 能自动判的数字事实；对话走真实 DeepSeek（`scripts/dsh/run.sh`，项目中转）；<br>• 改写结果必须过 `tests/skills/lengths.test.mjs` 的字数限制；<br>• 预算上限 2,000 万 token，到上限就停 | `scripts/eval/optimize/`（新，Python）、`tests/eval/2026-11/`（新题） | G 写脚本和新题，C 选方案、跑测试集、判要点 | 测试集 27 题 × 5 次，与优化前配对比较，差异区间下限 > 0 才采用；要点由 Claude 判。只用合成数据，不碰真实库 |

#### F7.4 对账归因：找出最小解释集（2 天；真实使用等官方结算）

**现状**：`engine/src/reconcile.ts` 按证据强度给每个差异归一类：映射、规则、覆盖、数据批次。只有覆盖规则会做反事实重算，也就是去掉这条覆盖重跑一遍。决策表已有 `alternatives`，`scripts/library/decision-impact.mjs` `applyAlternative` 能把备选打到库上。

| # | 任务 | 文件 | 执行 | 验收 |
|---|---|---|---|---|
| F7.4a | **最小解释集搜索**：新增 `engine/src/reconcile-search.ts`（纯函数），输入是差异站点、变体列表和一个 `run(变体集合) => 引擎结果` 回调。变体有两种：<br>• 决策的每个备选；<br>• 未验证映射的前三个候选（来自 `mapping_propose`）。<br>算法：<br>• 用 delta debugging（ddmin）对每组差异模式相同的站点，找一个最小的变体组合，让这些站与官方一致，同时不让原本一致的站变得不一致；<br>• 组合里有两个以上变体时，对总分差异算 Shapley 值分摊（最多 4 个变体，即 16 次重算）；<br>• 每次对账最多重算 2,000 次，到上限就报“没找到”。 | `engine/src/reconcile-search.ts`（新）、`tests/engine/reconcile-search.test.mjs` | G | 合成数据：从引擎结果出发，随机打 1–3 个决策备选或映射候选，生成合成官方结果。20 次随机试验里，找到的组合与打进去的相同（或者结果完全相同的等价组合）；没打改动时不报组合；一次对账 ≤ 60 秒 |
| F7.4b | **接进对账工具**：`reconcile` 加 `search: true`（默认关，因为要重算很多次）。对账卡的“依据”列写“改用决策 X 的备选理解后，这 N 个站对上了”，没找到写“没找到能解释的组合” | `tools/src/reconcile.ts` | G | 工具卡用例；合成数仓上真实 DeepSeek 跑对账题，答复里写出具体决策 |
| F7.4c | **真实结算**：官方结算文件到位后，Claude 在本机跑一次，结论写进第 9 节（不写站名、数值） | — | C | 有官方文件后再做 |

### 时间线

| 天 | 主线 | 并行 |
|---|---|---|
| 1 | F0.2、F0.3 | 第 26 节（取数层、真实映射）继续 |
| 2–3 | F1.2、F1.3 | F2.1 格式表、F2.4 类型（Claude） |
| 4 | F1.5；第 26.4 节合入后 F1.1 | — |
| 5–7 | F2.1–F2.8 | F3.4 术语表（Claude） |
| 8–9 | F3.1、F3.2、F3.4 | F5.1 |
| 10–11 | F4.1–F4.3 | F5.2 |
| 12 | 真实数据验收、截图、F5.3 | — |
| 13–14 | F6.1a–F6.1c | F6.2 |
| 15–16 | F6.3a–F6.3d | F6.1d 查出的问题；真实库上量 F6.2、F6.3 |
| 观察一轮后 | F3.3 删除 v1 | — |
| F6 之后 1–2.5 | F7.1a–F7.1c；F7.1d 真实数据题（Claude） | F7.2a |
| 3–4 | F7.2b | F7.3b 的缺口清单（Claude） |
| 5–7 | F7.3a、F7.3b | F7.4a（合成数据） |
| 8 | F7.4b | — |
| 视 F7.3a–b 的效果 | F7.3c 扩题与优化 | — |
| 官方结算到位后 | F7.4c | — |

每个阶段结束：`npm test` 0 失败、`scripts/dsh/setup-host.sh --skip-core` 通过（宿主严格类型检查）、Claude 在真实库上跑 F5.1 冒烟和 `ui-guidelines` 第 6 节截图核对，然后提交推送。

## 6. 已定事项

2026-11-04 用户确认全部按推荐执行。

| # | 问题 | 决定 | 理由 |
|---|---|---|---|
| 1 | 默认回复要不要切到 v2 `answer` | 切。`DSA_REPLY=render` 留一轮作退路，观察后删 v1（第 6 项） | v1 同样没过 Phase 1 门槛；同等答对率下 v2 成本和时延约 1/4、没有挂起、能重算和存看板；两条路径并存会让每个显示修复做两遍 |
| 2 | 千分位 | 金额和计数一律 1,000 起加；编号、年份、日期是文字，不加 | 和页面现有金额写法一致；格式表见 F2.1 |
| 3 | “重新计算”是否每次都重新取数 | 每次都取；对话里的工具 10 分钟内复用同一份输入 | 页面按钮说的就是重算，不能静默用旧数；对话里避免一问一取 |
| 4 | 真实映射里含义拿不准的度量 | Claude 起草并试算，存为“已映射未验证”，列清单请用户确认；确认前用到它的结果带“假设” | 不猜口径，也不让没映射的度量卡住其余结果 |
| 5 | 主库已有 11 月数据 | 只提示，等 11 月方案按月度流程（`new-month.mjs`）导入 | 用旧月方案算新月数据，口径可能不对，页面上也很难说清 |
| 6 | 删除 v1 的时机 | 默认切换后观察一轮（约一周真实使用），没有回退再删 | 留退路；有回退就停在 F3.2，不做 F3.3 |

## 7. 执行方式与数据规则

- 分工按 CLAUDE.md 和 `docs/grok-assistant.md`：接口、格式表、错误码表、术语表、来源类型由 Claude 先写好提交；编码任务开 worktree 交给 Grok，任务卡只给代码和合成数据，写明不得提交推送；Claude 验收、跑真实数据、截图、提交推送、汇报。只有几行的改动 Claude 直接做。
- 真实数据：映射只写状态目录；验收记录（含站名、数值的截图和清单）写 `$DSH_HOME/dsa/acceptance/`，不进仓库、不进任务卡；仓库里只记通过与否、系统耗时和不含数据的结论。
- 第 26 节的工作和本计划可能在同一个工作目录里并行：每次只提交自己改的文件，推送前先拉取；`datasource/src/loader.ts`、`postgres.ts` 以第 26 节为准。
- 本机正在跑的 dsh（3080 端口）是 2026-11-03 早上启动的，之后的提交（含 F0.1）要 `scripts/dsh/setup-host.sh --skip-core` 后重启才生效。

## 8. 风险

| 风险 | 对策 |
|---|---|
| 换格式后评测脚本按文字解析数字出错 | F2.1 同时改 `scripts/eval` 的解析并跑 `scripts/**/*.test.mjs`；冻结事实按数值比，不按文字 |
| 切到 v2 后某些问题类型变差 | F3.1 先冒烟再切；保留 `DSA_REPLY=render` 一轮；有回退就停在 F3.2，F3.3 不做 |
| 减少往返削弱只读防护 | 只读事务、语句超时、行数上限、危险函数拦截的现有测试全部保留，并在延迟代理测试里再验一遍 |
| 真实映射口径理解错 | 只保存试算通过的；含义不确定的标未验证、结果带“假设”；清单请你确认（第 6 节第 4 项） |
| Grok 看不到页面 | 所有截图核对由 Claude 做；任务卡里给清楚的视图模型用例，让 Grok 能用测试判定 |
| 主库网络本身慢 | T2 的数字按本机网络定；F1.1 之后仍不达标时，记录每类查询的次数和耗时再定下一步，不先上缓存层 |
| 性质测试拖慢 `npm test` 或偶发失败（F6.1） | 固定种子、每条关系 100 次、合计 ≤ 30 秒；失败时打印种子和缩小后的反例，按种子复现；不加重试 |
| 合并查询改变取数结果（F6.2） | 只合并 where 完全相同的行，不改写取值表达式；`batch: false` 留作对照，在合成数仓和 PostgreSQL 上逐字段比对 |
| 新检查在真实库上误报（F6.3，例如第 26.3 节的源表口径问题） | 只进 warnings、存“已映射未验证”，不挡保存；误报的检查记进第 9 节，再调规则 |
| 包含关系表写错，反过来误导生成器和检查 | 每条注明出处（指标公式或原文块号）；生成器和检查共用一份，改一处两边都生效；由 Claude 审 |
| 序贯停止或中途看结果抬高误报（F7.1b） | 只在第 2、3、5 轮看，α 按 O'Brien–Fleming 分配；报告写明停在第几轮 |
| 解析器的 WASM 在宿主里装不上或加载慢（F7.2） | 钉版本、加载一次；PostgreSQL 解析失败时只读检查直接拒绝（不放行），列溯源退回现在的解析 |
| 歧义提示太多，干扰正常回答（F7.3a） | 只在名称不完全一致、分数相差 10% 以内时报；名称完全一致的词不报；用合成题的误报数调阈值 |
| 提示词优化过拟合或超预算（F7.3c） | 三份题目分开，测试集优化中不看；目标只用自动判的数字；2,000 万 token 封顶；采用前在测试集上做配对比较 |
| 真实数据题泄露数据（F7.1d） | 题目、事实、会话、得分只放 `$DSH_HOME/dsa/acceptance/`；仓库和任务卡只记答对率和计数 |
| 对账搜索把巧合当解释（F7.4） | 组合必须不让原本一致的站变得不一致；只报最小组合；结论标“候选解释”，由用户确认后才改决策 |

## 9. 执行状态

| 阶段 | 状态 |
|---|---|
| F0.1 | 完成（308d666）：`resolveFile` 改用 `existsInRepo`（状态目录副本也算），`tests/host/state.test.mjs` 回归用例 |
| F1.1 前一半 | 完成（87f26ba，第 26.1 节）：每次查询往返 7 → 3 |
| F1.4 | 由第 26 节进行中 |
| 第 6 节 | 2026-11-04 用户确认全部按推荐；计划定稿，设为当前首要目标（CLAUDE.md） |
| F0.2 | 完成：`trace/page-trace.ts`（`routeTrace` 先试右侧栏，没有在屏会话时开页内抽屉；关闭时焦点回到打开它的数字）+ `trace/TraceDrawer.tsx`，挂在数据分析页（含看板，看板去掉了自己的抽屉）和指标库页；抽屉里 Esc 不再冒泡关掉站点详情。`tests/client/page-trace.test.mjs`；浏览器核对（样例数据）：站点详情里点评级打开抽屉、Esc 关闭、焦点回到评级按钮、无 `pageerror`。真实数据上的核对等 F1.4 后随 F5.1 冒烟做 |
| F0.3 | 完成：`turn/fold.ts` `foldReplies`，回合尾部只显示最后一张 `dsa/render`，早先的收进“本回合早先的回复（N）”（`<details>`），其他卡位置不变。`tests/client/turn-fold.test.mjs`。真实对话里多次 `render` 的截图核对随 F3.1 的 6 个问题做 |
| F1.1 | 完成：加载器里互不依赖的查询并发（`datasource/src/loader.ts` `mapLimit`，上限 `LOAD_PARALLEL` = 4，结果按原顺序合并）；PostgreSQL 连接池 2 → 4；体检按表并发 4 张，结果按表名排回原顺序；表目录和列按数据源缓存 5 分钟（`cachedTables` / `cachedDescribe`，保存映射时清掉）。`tests/datasource/loader-parallel.test.mjs`：每条查询加 40 ms 延迟，单城取数比串行快 2 倍以上、结果逐值相同、同时在跑不超过 4 条。真实主库上的耗时待在本机量 |
| 第 26.4 节 | 完成（F1.1 的前置）：按日读的度量 = 默认两项 + 指标库里低达成覆盖用到的度量（`libraryDailyMeasures`，从库里读：条件指标经由其他指标引用的度量，加有效排班、安全人效）；只有月列的跳过并记进 `report.notDaily`；显式 `dailyMeasures` 照旧报错；映射编辑试算对推配送订单、配送原因取消仍要求 `dailySql`。合成数据上的变化经核对是对的：多读逐日预估单量（逐日之和等于月值），`warehouse-v2.json` 重测后 5 个只有月列写法的草案不再被拒用、真值相关数字不变。`tests/datasource/loader-daily-lib.test.mjs` |
| F1.2 | 完成：输入缓存记取数开始时间、10 分钟过期（`cityInputFor`）；页面“重新计算”带 `refresh`（Remote `compute(versionId, null, { refresh })`），右侧“按原条件重算”、看板刷新都在 `withFreshData` 里重新取数（同一次重算每个城市只取一次，进行中的取数共用）；数据没变时找到同一次运行，只把运行记录的 `fetchedAt` 前移。考核结果、右侧结果、看板组件、对话步骤卡写“数据取于 HH:MM”（不是当天带日期）。已发布结算批次照旧读冻结输入。`tests/tools/fetch-fresh.test.mjs` |
| F1.3 | 完成：错误码表 `fixtures/src/fetch-errors.ts`（`no-station-mapping`、`no-mappings`、`mapping-file`、`no-source`、`no-stations`、`timeout`、`connect`、`query`、`unknown`，各有中文原因和动作：去数据源 / 去度量与映射 / 重试）；`library/common/ErrorState.tsx` 统一错误状态，原文进“技术细节”；考核结果、数据分析页、指标库页、看板组件改用它；数据源卡片写映射进度（站点映射有无、度量映射数和已验证数）并带“去建映射”；起始问题没有官方结算文件时不出对账那一条（Remote `starterState`）。`tests/client/fetch-guidance.test.mjs` |
| F1.4 | 完成（2026-11-05，本机）：状态目录的映射文件（`~/.dsh/dsa/repo/data/library/mappings/pg-3c02286b.json`，不进仓库）写入 47 行：站点实体、34 个有来源的度量、恶劣天气两项按日标记（`kind: day`）、7 个灯塔参数；路区拉新人数、蓄客新客下单量、薪资工单无效关单次数库里没有来源，按 0 计（只用在调分项，0 即不调分），全部存为 `proposed`（已映射未验证），待用户确认。广州、中山、太原 2026-10 全部站点有总分和评级，恶劣天气融合生效。起草时查出一处取数缺口：明细表按日计数的度量，某天没有明细行时按日查询不返回这一天，取数层把它当缺值，恶劣天气融合因此整段跳过；映射里改为“站点 × 日历”左连接补 0。产品里同样会遇到（模型起草的计数映射多半这样写），记为 F6.2 的一并处理项 |
| F1.5 | 完成：数据源最新月份（映射里日期列或月份列的最大值，Remote `latestDataMonth`）晚于最新方案时，数据分析页顶部一行说明 |
| F2.3、F2.4 前置 | 运行记录带 `fetchedAt`、`unmapped`；`RunResults` 带 `fetchedAt`、`partial`；结果卡片 meta 带 `provenance`（`DataProvenance`，`tools/src/results-hook.ts` `withProvenance`）；页面端 `parts/provenance.ts` 的 `provenanceView` 是唯一的解读；考核结果、右侧结果顶部出“结果不完整”提示并带“去补映射”，看板组件写同一句；参评站点为 0 时奖金、扣罚卡写“没有站点参评” |
| 执行方式 | 2026-11-04 云端会话里没有 Grok Build 插件（`~/.claude/plugins` 不存在），本计划由 Claude 直接做；真实数据上的验收和截图等本机 |
| F2.1 | 完成：`ui-guidelines` 4.11 格式表；`fixtures/src/format.ts`（`formatNumber`、`formatRatio`、`formatScore`、`formatMoney`、`formatCount`、`formatMinutes`、`formatValue`、`formatDelta`、`inferUnit`，负号“−”，缺值“—”），工具端和页面端的格式化全部改用它；`sql_query` 无单位的列按取值和表头推断；`scripts/dev/link-dsa.mjs`（postinstall）让 node 和子进程能解析 `@dsa/fixtures`；评测数字解析认“−”。`tests/client/number-format.test.mjs`：格式表逐行用例 + 扫描（`format.ts` 之外不许 `toFixed(` / `toLocaleString(` / `Intl.NumberFormat`，放行表写理由） |
| F2.2 | 完成：结果表每一格走视图模型（`derive.ts` `totalCell` / `rankCell` / `bonusCell` / `penaltyCell` / `itemCell`，`Cell { text, reason?, muted?, heat?, mark? }`）：算不出一律“—”，原因做悬停和读屏名；未评级、不参评站点的奖金和扣罚是“—”（Host 结果行新增 `paid`：运行里有没有这个站点的奖惩行，`excluded`：不参评原因；旧运行没有 `paid` 时按未评级且奖惩为 0 判断）；算出 0 的扣罚写 0.00 置灰；缺度量的考核项得分、失分都是“—”（`whatif-view.ts` `lossRow`），排在失分表最后。`tests/client/missing-cells.test.mjs`：未评级、免考、不参评、缺度量四种站点 / 考核项的每一格 |
| F2.5 | 完成（截图待本机真实数据）：站点详情的“考核项”列表并进失分分析（加“指标值”列），每个考核项只列一遍、缺值原因写一次；没有总分的原因写在总分下面一次，失分分析不再重复引擎的长说明，“说明”去掉已写过的考核项、总分、不参评行（`detailView`）；没有排名区域时头部写一次“无排名区域”，失分表去掉“与区域中位数差”一列；没有总分时改善模拟换成一句原因 |
| F2.4 | 完成：页面端来源只由 `parts/provenance.ts` 解读（新增 `provenanceOfStatus`、`provenanceOfRun`、`unrealText`、`provenanceTone`）；删掉 `parts/data-source.ts` `describeDataSource`、`results/derive.ts` 的 `sourcePhrase` / `phraseFromRun` / `sourceKind` / `sourceTone` / `barTone`、`whatif-view.ts` `unrealNote`、`widgets.tsx` `SourceCaution`；考核结果来源栏、站点详情、追溯、版本影响（不再按标签找“合成”）、总览横幅、摘要去重都改用它；按文字猜来源只剩 `provenanceFrom`（读旧卡片）。真实数仓不出横幅。`tests/client/provenance-surfaces.test.mjs` |
| F2.6 | 完成：`library/compare/defaults.ts`：`defaultFrom` 只取同城最近的更早月份，没有就不默认（不拿别的城市），起点下拉出“请选择”，页面写“X 没有更早月份的方案版本，请在左边选一个版本来对比”（`pairHint`）；失败写 Remote 给的原因（`compareErrorText`）；版本影响的奖金包、净奖惩改用 `formatMoney`。`tests/client/compare-defaults.test.mjs` |
| F2.7 | 完成：度量与映射的“映射来源”正文只写字段，表名用 `IdText`（`mappingSource` 返回 `table`）；站点映射区的映射文件路径改为 `IdText`；数据源卡片的映射文件在 F1.3 已改；导入卡片的方案文件在悬停里 |
| F2.8 | 完成：卡片表格（`parts/Evidence.module.css` `.tableScroll`）首列固定，右侧还有列时出现滚动阴影（纯 CSS：`local` 遮罩 + `scroll` 阴影，放得下时不出）；站点详情的浮层阈值按实测改为 1760（导航 280 + 分栏 200 + 表格 700 + 详情 520 + 间距；1440 宽时侧栏会把结果表挤到约 340px）。样例数据上 `screenshot-analysis.mjs --audit` 在 1440、1280、1800、390 深色无对比度和横向溢出问题；真实数据截图待本机 |
| F3.1 | 代码完成，冒烟待本机：`DSA_REPLY` 默认 `answer`（`tools/src/index.ts`、`skills/src/index.ts` 的 `replyMode`，`guards` 的表格检查同步），`DSA_REPLY=render` 保留一轮作退路；剧本模型（`DSA_SCRIPTED_LLM=1`，调用 v1 `render`）在 `run.sh` 里默认带 `DSA_REPLY=render`；`ab.sh` 的 v1 显式传 `render`。云端容器的网络策略连不上中转 `dsh.19970128.xyz`（TLS 握手被断），4 题冒烟和真实库 6 问等本机 |
| F3.2 | 完成：步骤卡的数字已走 F2.1 的格式（`fmtValue` / `fmtScore` 改由 `@dsa/fixtures` 实现，`sql_query` 按列推断单位）；`tests/tools/step-format.test.mjs` 扫 `metric_compute`、`score_compute` 步骤卡里每个带数的文字：千分位、负号“−”、比率写百分数 |
| F3.4 | 完成：`ui-guidelines` 第 5 节术语表（试算 / 结算批次；数仓 / 合成 / 样例数据；待决 / 待审 / 自动通过 / 已确认；未映射 / 已映射 / 已验证；缺值 / 算不出 / 不参评 / 免考，每个词写“不用”的同义词）；“无映射”改为“未映射”；`tests/client/terms.test.mjs` 扫界面代码。总览四张卡的截图核对随 F5.1 在本机做 |
| F4.1 | 完成：`parts/error-text.ts` `errorText`（取数错误按 F1.3 错误码写原因；主机给的中文原因照写；英文、堆栈、文件路径写“出错了，请重试”，原文进 `errorTitle` 悬停 / `ErrorState` 的技术细节）；计算过程、映射编辑、核对记录、决策说明、上下文、改善模拟、失分分析、计算方式、提案、看板、结果面板、存看板、数据源、版本对比全部改用它。`tests/client/error-text.test.mjs`：每个错误码的用例 + 扫描页面端不直接读 `error.message`（放行表 5 处，各写理由） |
| F4.2 | 完成：结果面板不能重算时按钮下写原因（F1 已做，`results/disabled.ts`；存看板的原因不重复写）；映射编辑器有操作在进行时，按钮下写“正在试算，完成后其他按钮才能用”（`editor.ts` `busyReason`）；`Gates.tsx` 没有置灰按钮。`tests/client/waits-and-disabled.test.mjs` |
| F4.3 | 完成，截图待本机：`parts/elapsed.ts`（超过 2 秒出“正在取数和计算，已用 N 秒”，样例城市写“正在计算”）+ `parts/use-elapsed.ts`；考核结果计算中在来源栏下写；对话步骤行运行中写“进行中 · 已用 N 秒”（`tool.elapsed`）。用例同上 |
| F5.1 | 脚本完成，真实库上待本机跑：`client-ui/scripts/real-smoke.mjs`（总览、考核结果、站点详情点一个数打开计算过程并确认在最上层、看板、数据源，再用 `screenshot-chat.mjs` 问 4 个问题），判定在 `real-smoke-lib.mjs`（页面错误、正文英文报错、表格数字按 4.11、取数时间、不完整提示），结果写 `$DSH_HOME/dsa/acceptance/<日期>/`，结论只含阶段和规则名。`tests/client/real-smoke.test.mjs`。合成数仓上页面部分调通：通过（`--no-chat`；对话部分云端连不上中转）。调通时查出并修了一个问题：站点详情浮层里点数字，计算过程抽屉（z-index 30）开在浮层（41）下面看不见，抽屉改为 50；计算过程面板的分数改为一位小数（`trace/trace-values.ts`） |
| F5.2 | 完成：`ui-guidelines` 第 7 节“视图模型”；F2、F4 改到的组件已按它拆（列表在第 7 节） |
| F5.3 | 完成：README 顶部“现在的状态”（真实数据接入、默认回复模式、对话模型、已知限制） |
| F2.3 | 完成：补上对话卡片——步骤行结果不完整时出“结果不完整”标签（一张卡最多两个标签：先要处理的，再样例 / 合成，最后数仓数据），展开后顶部一条提示带“去补映射”；回复卡结论上方写同一句，页脚写“数据取于 HH:MM”（`views/card-origin.ts` 的 `stepOrigin` / `replyOrigin`）。“考核项算不出”改为也数调分项（`library-host/src/results.ts` `partialOf`）：合成数仓去掉安全调分项读的 3 个度量后，每个站都没有总分，之前却写“0 个考核项算不出”。验收 `tests/tools/partial-surfaces.test.mjs`（合成数据）：去掉 3 个度量映射，考核结果、右侧结果、看板组件、对话步骤卡、回复卡同一句、数字相同；补全并重新取数后都不再提示。`tests/client/card-origin.test.mjs`。对话卡片的截图核对随 F3.1 在本机做 |
| 合成数仓冒烟（2026-11-04） | 合成数仓去掉 3 个度量映射，起 dsh 只看页面（不对话）跑 `real-smoke.mjs --partial=yes --no-chat`：通过。截图核对查出并修了 4 处：未评级站点的奖金、扣罚写成 0.00（引擎给每个站都写一行奖惩，`paid` 为真时跳过了“未评级”判断；`derive.ts` `moneyGap` 改为没有评级且奖惩都是 0 就写“—”）；计算过程里评级只写“无法计算：无法评级”，现在接着写下一级给出的原因（`trace-values.ts` `missingLine`），总分下的权重项合计和调分都叫“总分”，改用上一级给的输入名“权重项得分”“调分”（`stepLabels`）；数据源卡片“已验证”数把站点、参数映射也算进去，比已映射数还多（`mappingProgress` 按度量 id 数）；数据源页横幅正文里的数据库地址去掉（卡片“地址”一行有）。用例在 `missing-cells`、`trace-values`、`fetch-guidance`、`datasources-view` |
| 页面审计与 C3 收尾（2026-11-04，合成数仓） | `screenshot-analysis.mjs --audit` 在 390 浅色查出“去补映射”链接对比度 3.73（要 4.5）：提示里的链接改用文字链接色 `--dsa-text-link`；之后数据分析页、指标库页在 1440 / 390、浅色 / 深色审计全过。C3 截图核对时还没收尾的 3 处：总览“考核项确认 17/17”在代确认时改叫“考核项代确认”（术语表里“已确认”只指人确认的），不再和旁边“人工核对进度 0/17”打架；指标库页头已有状态标签，版本选择器不再重复写“当前 · 代确认”（`VersionPicker` `triggerState`）；度量页“置信度”列改叫“抽取置信度” |
| F5.1 真实库（2026-11-05） | `real-smoke.mjs --no-chat --city=广州` 在真实主库上通过（总览、考核结果、站点详情点数字开计算过程、看板、数据源），截图 Claude 已看：结果表、评级、计算过程、11 月数据提示、映射进度显示正常。对话部分等 DeepSeek Key |
| F3.1 真实库 6 问（2026-11-05） | 用户在 dsh 后台配好真实 DeepSeek 后，`real-smoke.mjs --questions=<6 问>` 在真实主库上跑完，脚本判定通过；Claude 逐条看回复，6 问都答了、回复卡都有“按原条件重算”“存为看板”，但查出 6 处要修（F3.1 验收未过，待修后重跑）：① 回复卡结论写“0 个站点合计奖金”，表里明明有站点；② 负号和比率没走 F2.1：`worst_stations` 的“距安全线”和临时口径表里的差值用 ASCII “-”，临时口径表的比率写成小数（应为百分数）；冒烟判定没抓到，判定规则要补；③ 数据体检默认取数据源最新月份（只有两天的 11 月），违背第 6 节第 5 项，应默认最新方案月份；④ 体检回复把明细表的空列说成“度量缺值会导致总分缺项”，空列并不是度量（提示词 / 体检卡要写清哪些列被映射用到）；⑤ 有 2 个问题一个回合出了两张回复卡（已折叠，但 F3.1 要求一张）；⑥ “配送准时率在各排名区域的得分分布”结论写成了评级分布，答非所问；恶劣天气影响一问用时 7 分 40 秒、9 步、约 30 万 token |
| F3.1 6 处修复（2026-11-05） | ① `answer` 的 where 拿数字比文字列（`站点 > 0`）改为报错并告诉模型“数全部行时不写 where”（`answer/select.ts` `textColumn`）；② “距安全线”改用 `formatDelta`；自由查询的列按取值和表头推断单位，`answer` 表格和步骤卡都用（`sql-results.ts` `queryColumnUnit` / `queryNumber`，pg 的 numeric 文字也算数），“整月准时率”不再因含“月”被当成期间列；冒烟判定把对话页的表格行（制表符分隔）也送去按 4.11 判（`real-smoke-lib.mjs` `tableCells`）；③ 人设和 `data_profile` 参数写明“本月”是当前方案月份；④ 体检的空值、负值只看映射读到的列；⑤ 人设：意图卡片答得了就停，不再用 answer 重说；⑥ `grade_distribution` 带 rule 时结论和第一张表是该项的得分分档。真实库重跑 6 问：①②③④⑥ 已好，“极差站点”“丢分原因”一回合一张卡、不到 1 分钟。仍待处理：奖金扣罚一问一回合 3 张卡（模型先出排名、评级分布再出 answer）；恶劣天气一问 9 分钟，还自行导出了 Excel，临时表表头带“sql_… · 列名” |
| F3.1 收尾（2026-11-05） | 人设：只调能直接答的那个意图工具，卡片答得了就停（不为补背景再调别的、不再用 answer 重说）；方案规则对得分的影响用 station_diagnose 看计算过程，不用 sql_query 复算，sql_query 只答库外问题、一问至多 3 次、不发试探查询；用户要导出才调 export_excel。表头改名时显示“取自 <原列名>”，结果编号只在悬停里（`Evidence.tsx` `sourceColumnName`）。真实库重测（另起一个 dsh 读旧状态备份，不动演练环境）：奖金扣罚一问 1 张卡、19 秒（之前 3 张、1 分钟）；恶劣天气一问 6 分半、2 次 sql_query、不再导出 Excel（之前 9 分钟、15 次 sql_query）。剩下的时间主要是真实库取数（走 VPN），按日计数和按表合并查询在 F6.2，随 F6 顺延。F3.1 收尾完成 |
| 待本机 | `ab.sh` 4 题合成冒烟（要环境变量里的 Key）；F1.4 待确认清单由用户确认；之后观察一轮再做 F3.3 |
| 排期调整（2026-11-05） | 用户确认：F3.1 收尾后先做 `docs/tree-library-plan.md`（从解析树从零建库，11 月方案已到），F6、F7 顺延 |
| F6 | 2026-11-04 写入计划（第 5 节 F6，第 3 节 T8、T9），未开始。基线（合成数据）：合成数仓广州一次取数 70 条查询；`mapping_propose` 在合成数仓 v1 上 37/37，在对抗式数仓 v2 上带列注释第一候选 18/37、前三 20/37，不带注释 0/37 |
| F7 | 2026-11-04 写入计划（第 5 节 F7，第 3 节 T10–T13），F0–F6 之后开始，未开始。F7.4 的真实使用等官方结算文件。基线：1.5b 留出 18 题答对 32/90（35.6%，合成数据），有歧义的 h10、h18 各 1/5
