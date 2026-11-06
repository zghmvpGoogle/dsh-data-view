# Grok Build 使用记录

规则见 `docs/grok-assistant.md` 第 5 节。pi 的旧记录见 `docs/pi-usage-log.md`。

- **结果**：一次通过 / 返工后通过 / 放弃改由 Claude 完成 / 环境故障。
- **问题**：越界修改、漏改、结论错误、伪造通过、超时、报错等；没有就写“—”。

| 日期 | 场景 | 任务 | 用时 | 结果 | 问题 |
|---|---|---|---|---|---|
| 2026-11-03 | 编码 | B6.1 看板验收脚本 `board-check.mjs` 初版（默认模型 grok-4.7） | 约 70 分钟 | 一次通过（定向测试 16 项；真实页面上选择器全部对上） | 第一次派发时计划还没提交，worktree 里看不到规格，Claude 停掉重派（Claude 的失误） |
| 2026-11-03 | 编码 | 当前结果不能重算时改用列表里能重算的结果；默认回合上限 20 分钟 | 约 60 分钟 | 一次通过（17 项） | 规格变更，不算返工 |
| 2026-11-03 | 编码 | 比对规则：先按表选卡片、标题宽松比对、前提不满足记 null、重算提示原文 | 约 40 分钟 | 一次通过（20 项） | 第一次用 `--background` 派发，worktree 被清理，Grok 在已删除目录里跑，无产出（环境故障，已写进规则） |
| 2026-11-03 | 编码 | 重算带回完整工具表（第一次） | — | 环境故障 | 进程被外部终止，无产出、无报错；用 grok-4.7-build-fast 重派 |
| 2026-11-03 | 编码 | 重算带回完整工具表（RerunOutcome.tables，右侧与看板组件用整表），grok-4.7-build-fast | 约 9 分钟 | 一次通过（定向 45 项；全量 1680 项、宿主类型检查通过） | — |
| 2026-11-03 | 编码 | board-check 取卡片标题改为从匹配表最近的卡片容器取，grok-4.7-build-fast | 约 21 分钟 | 一次通过（21 项；真实页面 4 题 28 项全过） | — |
| 2026-11-03 | 编码 | PostgreSQL 驱动每次查询往返 7 → 3（§26.1），grok-4.7-build-fast | 约 8 分钟 | 一次通过（定向 20 项；真实库 `select 1` 由 4–13 秒降到约 2.5 秒） | — |
| 2026-11-03 | 编码 | 取数层 `kind: 'day'` 恶劣天气按日标记（§26.2），grok-4.7-build-fast | 约 12 分钟 | 一次通过（定向 18 项） | 宿主类型检查报 2 处类型错误（exactOptionalPropertyTypes），定向测试查不出，Claude 直接改了；多城报告漏加 days，Grok 已在汇报里指出（白名单外） |
| 2026-11-05 | 编码 | A1a 表达式解析与求值（`engine/src/spec/expr.ts`），grok-4.7-build-fast | 未记录（进程转入后台，等其结束） | 需修改后通过（60 项；全量 1878 项、宿主类型检查通过） | Claude 改了两处语义：`not` 的优先级放到比较之下（`not 1 > 2` 原先先算 `not 1`）；and / or 改成三值逻辑（`false and 缺` = false），相应测试改写 |
| 2026-11-05 | 编码 | A1b 节点执行器（`engine/src/spec/run.ts`：逐日、组内、排名、分摊、等级、上期、计算过程），grok-4.7-build-fast | 约 23 分钟 | 需修改后通过（定向 83 项；全量 1903 项、宿主类型检查通过） | Grok 把组内函数可选参数改成“按形状猜 by 还是 where”，和文档的按位置不一致，Claude 改回按位置、`by` 可写 `null`，相应改了 2 条测试；`fail()` 由 Claude 补 |
| 2026-11-05 | 编码 | A1c 用例运行（`runTestCases`，只求被测节点；组内用例按 entities），grok-4.7-build-fast | 约 11 分钟 | 一次通过（定向 93 项；广州 108 条用例全过；全量 1911 项、宿主类型检查通过） | Claude 另用故意改坏的期望值、缺输入、不存在的节点核对，三类都被抓到 |
| 2026-11-05 | 编码 | A2 深圳计算说明（按广州范例改写），grok-4.7-build-fast | 约 8 分钟 | 一次通过（合成数仓逐值相同、用例全过） | Claude 另核对旧库差别只在等级线、原文出处都能定位 |
| 2026-11-05 | 编码 | A2 太原、岳阳、上海、宁波计算说明，grok-4.7-build-fast | 约 11 分钟 | 一次通过（四城逐值相同、用例全过） | Claude 核对等级线、原文出处、没有残留广州常量；上海测试站点排除两边一致 |
| 2026-11-05 | 编码 | A2 中山、长沙、东莞、南昌计算说明，grok-4.7-build-fast | 约 14 分钟 | 一次通过（四城逐值相同、用例全过） | Claude 核对等级线、原文出处、没有残留广州常量 |
| 2026-11-05 | 编码 | B2 计算说明核对 C1–C6 与合成输入（`engine/src/spec/checks.ts`），grok-4.7-build-fast | 约 18 分钟 | 需修改后通过（定向 32 项；全量 1931 项） | Claude 改两处判断：C2 把 PP、个百分点当百分数、只比绝对值（方向写在文字里）；C6 由“各权重节点众数之和”改为“多数对象上权重节点之和等于大纲合计”。代码里没有考核概念词 |
| 2026-11-05 | 编码 | B3 `scheme_build` 工具、技能接入（读原文、草稿、分节写入核对、全量核对、报告、审批入库），grok-4.7-build-fast | 约 27 分钟 | 需修改后通过（定向 125 项；全量 1946 项、宿主类型检查通过） | Grok 指出 start 把全部原文单元写进 sourceBlocks 会让 C3 永远覆盖，Claude 改 C3 只认对象引用和 notInvolved；人设路由由 Claude 改为 scheme-build（替换旧的导入、迁移两条） |
| 2026-11-06 | 编码 | B7a、B7b 多城市并行：工具开关新闸 delegate（scheme-build 放出 subagent、list_agents），`scheme_build` 加 list 动作，grok-4.7-build-fast（xhigh） | 约 5 分钟 | 一次通过（定向 14 项；全量 1959 项、宿主类型检查通过） | Grok 指出 city 参数仍是必填而 list 不需要，Claude 改为对 guide、list 非必填 |
| 2026-11-06 | 编码 | B6b 按绑定表取数（`datasource/src/spec-input.ts`：`checkBindings`、`buildSpecInput`），grok-4.7-build-fast（xhigh） | 约 19 分钟 | 一次通过（定向 18 项；全量 1992 项） | 缺失值按任务卡“不写进输入”，Claude 据此改了绑定表文档的取数规则 |
| 2026-11-06 | 编码 | B6c、B6d：`scheme_build` 加 fields、bind，新工具 `assessment_run`（按绑定取数、执行、按角色汇总、存档），grok-4.7-build-fast（xhigh） | 约 22 分钟 | 需修改后通过（全量 1994 项） | 定向测试没查出宿主类型检查的错误：datasource 从 engine 引类型超出 rootDir（Claude 改成本包的结构类型 `spec-types.ts`），3 处可选属性、1 处返回类型，Claude 直接改了 |
| 2026-11-06 | 编码 | B6 补充：试算 `dataPeriod`（别的月份数据跑本月口径，区间平移）、属性可写 `column: null`、`assessment_run` 列考核项和 blockers，grok-4.7-build-fast（xhigh） | 约 21 分钟 | 一次通过（全量 1998 项、宿主类型检查通过） | worktree 里 tsc 跑不通（没装 typescript、tsconfig 指向 worktree 外），Grok 用宿主编译器按同样选项检查；Claude 用 setup-host 复核 |
