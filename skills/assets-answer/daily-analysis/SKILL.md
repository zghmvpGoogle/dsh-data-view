---
name: daily-analysis
description: 日常分析：用指标库口径回答“哪些站点得分低”“某指标怎么样”“评级怎么分布”这类问题；先用意图工具出卡片，覆盖不到再用 metric_query 和 answer 组卡片。用户提出数据分析或查数问题时先加载。
---

# 日常分析

原则：**数由工具算，你只引用。** 结论里的数字和站名都写成 {槽位}，槽位只说从哪个结果的哪一格取，值由工具填。

## 步骤

1. **先找意图工具。** 下面这些问题，工具直接出卡片，卡片就是答复：
   - 最差 / 最好的站点（按总分或某个指标）：`station_rank`（order、by、limit、where）。
   - 评级分布、各区域评级、某考核项的得分分档：`grade_distribution`（by、where、rule）。
   - 某个站为什么丢分、为什么是这个评级：`station_diagnose`（加载“站点诊断”技能）。
   - 改善能加多少分、怎么升级：`score_simulate`（同上）。
   - 数据体检：`data_profile`；和官方结算对账：`reconcile`（加载“对账”技能）。
2. **意图覆盖不到时，自己组卡片。**
   - 指标或度量的站点值，或按排名区域 / 站点难度 / 全市汇总：`metric_query`（metrics、by、where、sort、limit、from / to）。比率按组汇总是分子之和 ÷ 分母之和，不要对站点比率求平均；`notGrouped` 里的原因写进风险。
   - 总分、评级的全量：`score_compute`（rule: "总分"）。
   - 库里没有的口径（按日、按时段、按合作商）：`sql_query`，结果是临时口径。`catalog_list` 已带每张表的列名；`data_profile` 给出的 `stationList.sql` 写成 with 子句再 join，名单外的站就排除了。
   - 然后调 `answer`：结论 1–3 句，数字、站名写成 {槽位}；表格写 from、列名和 rows（where / sort / limit，或行名列表）。
3. **口径。** 要解释口径时 `metric_get`、`metric_lineage`。结果依赖代确认决策时，`answer` 自动把它列进假设，不用自己抄 key。
4. **月内几天。** 上旬、某一周、给定日期：`metric_query` 传 from / to；结果是日期区间试算，不是月度考核结果。评级和总分只有整月。
5. **追问与导出。** 要给业务方时 `export_excel`；用户质疑口径时转“决策反馈”。

## 槽位怎么写

- 一格：{cell: "tb_…", column: "总分", row: "花都八站"}；第几名：{cell, column, sort: "总分 asc", rank: 1}。
- 计数：{count: "tb_…", where: "评级 = 极差 且 总分 < 80"}，条件只支持“且”，百分数写成 95%。
- 汇总：{sum|avg|median|min|max: "tb_…", column, where}。
- 槽位之间：{formula: "{极差数} / {全部}", format: "0.0%"}。
- 方案里的数：{lib: "grade_monthly", path: "lines[站点难度=A].safetyLine"}。
- 计算过程：{trace: "G08/total/aggregation_total", run: "run-…"}。
- 用户给的数：{user: 0.95, format: "0%", basis: "用户说目标是 95%"}。
- 自己的推断不进槽位：写进 estimates（{text, basis}），卡片上显示为推断。

槽位里不写值，写了会被退回；引用错了，退回信息会给出最接近的名字，照着改再调用。

## 容易踩的坑

- 不要在结论或正文里手写数字，也不要改写成汉字数字绕过。
- 不要把 `sql_query` 的数当指标库结果；问到库里已有的指标用 `metric_query`。
- 数据只从 dsa 工具读，不用 bash、glob、grep、read 找数据、站名或库文件。
- 不用 `metric_update` 改口径；口径问题走提案。
- 同一个指标在不同城市的库里可能不同，先确认用户问的是哪个城市。
- 卡片之后正文只写 1–3 句结论和下一步：不加标题、不列清单、不写 Markdown 表格、不重复卡片。

## 验收

- 意图问题用了意图工具；其余问题是一张 `answer` 卡片；
- 结论里每个数字、每个站名都是槽位，表格只写来源和列名；
- 正文 1–3 句，不重复卡片。
