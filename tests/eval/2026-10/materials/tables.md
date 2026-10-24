# 数据库表清单（合成数仓，广州 2026-10 考核期）

这是用来测试和演示的合成数据，不是真实经营数据。数据库是 SQLite，表名和列名都是中文。

## base_城市（2 行）

列：城市ID TEXT、城市名称 TEXT

## base_站点（62 行）

列：站点ID TEXT、站点名称 TEXT、城市ID TEXT、站点难度 TEXT、新老城 TEXT、站点类型 TEXT、排名区域 TEXT、开站时间 TEXT、停用时间 TEXT

## report_kpi考核目标（60 行，月份 2026-10）

列：月份 TEXT、站点ID TEXT、短距离段单均配送时长目标 REAL、全距离段单均配送时长目标 REAL、主做功客诉X REAL、主做功客诉Y REAL、主做功客诉Z REAL、A类骑手完单占比目标 REAL、A类骑手人效目标 REAL

## report_安全驾驶（3633 行，日期 2026-09-01 至 2026-11-01）

列：日期 TEXT、站点ID TEXT、闯红灯通过路口次数 INTEGER、通过有灯路口次数 INTEGER、逆行距离米 INTEGER、行驶距离米 INTEGER、路口超速次数 INTEGER、通过路口次数 INTEGER

## report_客诉工单（1983 行，日期 2026-09-30 至 2026-11-01）

列：日期 TEXT、站点ID TEXT、主做功工单量 INTEGER、行为类客诉单量 INTEGER、客诉单量 INTEGER、薪资工单无效关单次数 INTEGER

## report_护航头盔（3633 行，日期 2026-09-01 至 2026-11-01）

列：日期 TEXT、站点ID TEXT、合格骑手数 INTEGER、采集骑手数 INTEGER

## report_核心数据（1983 行，日期 2026-09-30 至 2026-11-01）

列：日期 TEXT、站点ID TEXT、配送准时率 REAL

## report_灯塔_订单_站点（1983 行，日期 2026-09-30 至 2026-11-01）

列：日期 TEXT、站点ID TEXT、推配单量 INTEGER、超时单量 INTEGER、未计入超时虚假单量 INTEGER、超时8至30分钟单量 INTEGER、超时30至60分钟单量 INTEGER、超时60分钟以上单量 INTEGER、虚假补时单量 INTEGER、虚假点送达单量 INTEGER、刷单量 INTEGER、配送完成单量 INTEGER、配送原因取消单量 INTEGER、预估单量 INTEGER

## report_站点月度汇总（60 行，月份 2026-10）

列：月份 TEXT、站点ID TEXT、配送准时率 REAL、配送超时率 REAL、二点一公里单均配送时长 REAL、全距离单均配送时长 REAL、主做功客诉率 REAL、头盔合格率 REAL

## report_站点月度评级（14 行，月份 2026-09）

列：月份 TEXT、站点ID TEXT、评级 TEXT

## report_蓄客（1983 行，日期 2026-09-30 至 2026-11-01）

列：日期 TEXT、站点ID TEXT、蓄客新客下单量 INTEGER

## report_配送时长考核（1983 行，日期 2026-09-30 至 2026-11-01）

列：日期 TEXT、站点ID TEXT、二点一公里以内单均配送时长_分子 REAL、二点一公里以内单均配送时长_分母 REAL、全距离段单均配送时长_分子 REAL、全距离段单均配送时长_分母 REAL

## report_骑手出勤（1983 行，日期 2026-09-30 至 2026-11-01）

列：日期 TEXT、站点ID TEXT、A类骑手完成单量 INTEGER、A类骑手出勤人天 INTEGER、站点总完单 INTEGER

## report_骑手月度（60 行，月份 2026-10）

列：月份 TEXT、站点ID TEXT、有效排班骑手数 INTEGER、有排班骑手数 INTEGER、有排班且考勤正常骑手数 INTEGER、站点20单骑手数 INTEGER、实际需求人数 INTEGER、站点安全人效 REAL、路区拉新人数 INTEGER

## 站点

站点名称形如“番禺007站”“天河001站”（区名加三位编号），站点ID形如 G007。广州在营站点按排名区域：广州-A（15 个）、广州-B（15 个）、广州-C（15 个）、广州-D（15 个）。另有一个深圳站点和一个已停用站。站点难度分 A/B/C/D 四档。
## 官方结算表（不在数据库里，单独的文件）

广州 2026-10 一份，60 行，每个站点一行。列：站点ID、站点名称、总分、评级、奖金、扣罚。没有分考核项的得分。
