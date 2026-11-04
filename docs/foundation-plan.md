# 基础加固计划：真实数据、数据展示、一致性、交互

> **定稿，当前首要目标。** 2026-11-04 制定，同日用户确认第 6 节全部按推荐执行。代码基线：`main` 的 87f26ba。
> 范围：不新增大功能，把已有的页面、对话卡片、右侧结果、看板在**真实数据**上做对、做快、做一致。
> 与 `docs/next-optimization-plan.md` 第 26 节的分工：第 26 节管**取数层**（PostgreSQL 驱动、按日标记、按日度量、真实库映射），本计划管**展示、一致性、交互**，以及取数里直接影响展示的部分（取数时间、接入引导、结果不完整提示）。两边都要改的文件（`datasource/src/loader.ts`）等第 26 节合入后再动。
> 界面规范以 `docs/ui-guidelines.md` 为准；演示、截图、验收用真实数据和真实 DeepSeek（CLAUDE.md）。
> 本文不含真实数据：没有站名、数值、表名和连接信息；只记系统耗时和不含数据的结论。

## 0. 结论

2026-11-03 接入了真实主数据库，但产品在真实数据上**基本还跑不起来**，跑起来的部分**显示不一致、交互有断点**。这次审视用真实主库 + 真实 DeepSeek 走了一遍指标库、数据分析、数据源、对话和右侧结果，找出 25 处问题，归成五类：

1. **真实数据通路**：页面新建的连接一算就报“找不到映射文件”（已修，308d666）；映射 0/37 时考核结果只给一句“缺少站点实体映射”和“重试”；每条查询 7 次网络往返，体检一次 70 秒、一个普通问题 4 分钟（往返已在 87f26ba 降到 3 次，但一个城市几十条查询仍是串行）；“重新计算”不重新取数。
2. **数据展示**：数字格式在工具端和页面端各有 5 套以上写法，同一个比值在表里是 0.04、在结论里是百分数；缺值、零、算不出写法不一；只有部分度量有映射时，页面不说结果不完整；站点详情把同一个缺值原因重复三遍。
3. **一致性**：回复卡有两条并行实现（默认的 v1 `render`、开关后的 v2 `answer`），最近的显示修复只进了 v2；默认的 v1 回复不能重算、不能存看板；一个回合会出现两张几乎一样的回复卡；数据来源的说法在页面端有 6 处各自判断。
4. **交互**：在“数据分析”页点任何数字打开“计算过程”都会报错（看板页单独修过）；错误不说原因、不给下一步；按钮置灰的原因只在悬停提示里。
5. **工程**：没有在真实数据上跑的冒烟检查；显示上的决定一部分写在组件里，测不到。

按 F0–F5 六个阶段做，约 12 个工作日（真实映射和取数层由第 26 节并行做），从 F0.2 开始。第 6 节的 6 个决定已定：默认回复切到 v2、千分位从 1,000 起、“重新计算”每次重新取数、拿不准的真实映射先存“已映射未验证”再请用户确认、11 月数据只提示、v1 观察一轮后再删。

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

## 4. 不做

- 新页面、新图表类型、新的分析能力、定时刷新、多人权限。
- 文案整体迁移进 `locales.ts`（E3）。
- 11 月的考核：方案没到之前不在 10 月方案上算 11 月的数据（第 6 节第 5 项）。
- dsh 核心的改动。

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
| 观察一轮后 | F3.3 删除 v1 | — |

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
| F1.4 | 由第 26 节在本机真实库上做（云端容器里没有真实库） |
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
| 待本机 | F1.4 真实映射；F3.1 的 4 题冒烟和真实库 6 问；F5.1 真实库冒烟；F2.5、F2.8、F3.4、F4.3 的真实数据截图；之后观察一轮再做 F3.3 |
