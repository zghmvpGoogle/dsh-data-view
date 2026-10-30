# 合成数仓

没有真实库时，用这份生成器造一套**可核对**的测试数据：先得到引擎输入格式的城市真值，再把真值拆进 SQLite。之后写字段映射时，从数仓取数，和 `truth.json` 比。

只依赖 Node 22 内置模块（`node:sqlite` 的 `DatabaseSync`）。`node:sqlite` 仍是实验特性，运行时会打一条 ExperimentalWarning，可以忽略。生成器不写仓库里的 data / fixtures。

## 命令

```bash
node scripts/synthetic/warehouse.mjs <输出目录> [--city 广州] [--period 2026-10] [--stations 60] [--seed 20261018]
```

写出 `<输出目录>/warehouse.db` 和 `<输出目录>/truth.json`。同一 `seed` 的真值完全相同（mulberry32）。已有的 `warehouse.db` 会覆盖。

## API

`scripts/synthetic/warehouse.mjs`：

- `generateTruth({ city = '广州', period = '2026-10', stations = 60, seed = 20261018 })`  
  返回引擎输入对象：`versionId`、`facts`、`stations[]`。`facts.note` 含「合成数据」。`facts.city` / `facts.period` / `facts.seed` 是生成参数，引擎不读它们。有对应城市库时会按库收紧分组，见「多城市与随机测试」；不传新参数、城市为广州时，输出与只换排名区域前缀相同。
- `writeWarehouse(truth, dbPath, { period })`  
  写 SQLite，返回 `{ tables: { 表名: 行数 } }`。
- `generateWarehouse(dbPath, opts)`  
  上面两步，返回 `{ truth, tables }`。

## 真值

以 `engine/fixtures/sample-city.json` 的 20 个站点为模板。第 i 个站用模板 `i % 20`：

- 站点 ID `G001`…（至少 3 位），名称取模板前两个字加序号，如「天河001站」。
- `group` 照搬，`排名区域` 的城市前缀换成 `--city`。多城市方案改为站点自己的城市，见「多城市与随机测试」。
- `params` 照搬（灯塔 X/Y/Z/A）。
- 37 个度量都有。模板里的值乘 `[0.7, 1.3)` 的随机因子；计数取整，两个时长和 `station_safety_efficiency` 保留 2 位小数。
- 约束：`late ≤ pushed`，三个超时档之和 `≤ late`，`helmet_qualified ≤ helmet_sampled`，`normal_attendance ≤ scheduled`，`red_light ≤ signalized`，`speeding ≤ intersection`，`wrong_way ≤ travel`，`a_rider_completed ≤ station_completed`。超出的分子会被压低，所以个别计数可能低于模板的 0.7 倍。
- 模板没有的 4 个：`road_area_recruits` 10–60，`new_customer_orders` 为 0–300 且是 30 的倍数，`riders_with_20_orders` 在 1 和有排班骑手数之间，`actual_demand_headcount` 约为有排班骑手数的 0.8–1.3 倍。
- 样例 G20 的 `late_delivery_orders` 是 null，按超时档与推配单量的 3%–8% 补一个整数。
- 普通站的 `days` 覆盖当月每一天，只有 `pushed_delivery_orders` 和 `delivery_reason_cancel_orders`，按日加总等于月值。模板带 `facts.newStationDays` 的站保留该事实（并写 `newStationFirstDate`），`days` 只含月末倒数这么多天，且和模板一样带超时单量、未计入超时虚假单量、三个超时档。
- 至少 1 个站的 `站点类型` 是「非A类项目覆盖站点」（模板 G14；站数不够时改最后一站）。
- 安全管理四项比率保持在 (0, 1)（分子至少 1，且比分母至少少 1），避免上月改善值除零，也让比率还能朝两个方向动。
- 非新站（没有 `facts.newStationDays`）有 `previous.measures`，只有这 8 个整数：`red_light_passes`、`signalized_intersection_passes`、`wrong_way_distance`、`travel_distance`、`speeding_intersection_passes`、`intersection_passes`、`helmet_qualified_riders`、`helmet_sampled_riders`。分子 ≤ 分母，上月比率 > 0。值在本月值上浮动。按非新站顺序大约各 1/3：改善 ≥ 10%、小幅变化（|改善值| < 5%）、变差 ≥ 10%。改善值 =（本月比率 − 上月比率）/ 上月比率；闯红灯、逆行、超速改善是负值，戴盔改善是正值，所以改善值有正有负。戴盔率本月已经高于约 90% 时，变差 10% 做不到，只尽量往差的方向靠。新站没有 `previous`。
- 约 1/4 的非新站写 `facts.previousGrade`（优秀 / 良好 / 合格 / 极差），其中至少 2 个站是极差。非新站至少 2 个时写入数不少于 2（站很少时会高于 1/4）；只有 1 个时不硬凑。其余非新站 `facts` 为 `{}`，不加这个键。该字段供连续降级类规则使用；本生成器不填 `previous.improvement`。

## 多城市与随机测试

`data/library/<period>/<city>/library.json` 存在时，`generateTruth` 按该库收紧分组，不改度量的随机序列。没有这个库（例如 2026-02）时，仍只把排名区域前缀换成 `--city`。

- 站点难度、新老城、站点类型只取库里 `entities[].groupAttributes` 列出的值。排名区域按库的规则；名单下发前是「城市-难度」。库里若有 `城市` 分组，填该站所属城市。
- 多城市 scope（中山含珠海，南昌含上饶、九江、抚州，太原含晋中，岳阳含株洲到湘潭）：站点按 scope 顺序轮转分到每个城市。排名区域前缀是站点自己的城市，不是版本主城市。数仓里该站的城市ID指向自己的城市，`base_城市` 含 scope 内全部城市，另加一个不在 scope 里的干扰城（`Z002`）。
- 决策表 `appliesTo`：上海恰好 1 个「测试站点」（站数 ≥ 2 时仍保留一个非A类站）；岳阳至少 1 个湘潭站，且湘潭在新城名单里，这些站的新老城写成「新城」。南昌、太原、岳阳只考核 B 线时，仍保留其他难度的站，用来走回退线。东莞保留 C、D 难度站。宁波、东莞的其余专属决策是库级规则，跑该城市库即覆盖。
- 库里有、广州 37 个模板度量没有的 id，用单独的随机流补一个非负值，不打乱原来的度量生成。当前 10 个城市库没有这类 id。
- 合成映射的实体 SQL 不选出「城市」。站点城市写在排名区域前缀和 `base_城市` 上。引擎的新城条款读 `group.城市`：库的站点分组里有「城市」时，加载器按取数城市补上这个键（岳阳方案的湘潭站靠它触发新城条款）。

随机与边界在 `tests/synthetic/`：

```bash
node --test tests/synthetic/all-cities.test.mjs tests/synthetic/fuzz.test.mjs
```

- `all-cities.test.mjs`：index 里 2026-10 的每个版本，30 站、seed `20261018`，数仓写到临时目录。对 scope 内每个城市取数、合并，与真值核对，再跑引擎不变量。
- `fuzz.test.mjs`：广州 20 个 seed × 20 站跑同样的不变量，其中 3 个 seed 走数仓全链路。另有推配单量为 0、超时全为 0、度量完全相同、只有 1 站、新站只有 1 天、超时率 50% 的边界。

## 表

日期 `日期` 为 `YYYY-MM-DD`，月份 `月份` 为 `YYYY-MM`。查询中文表名、列名用双引号。按日表的一行是（日期, 站点ID）；当月合计等于真值（SQL `SUM` 忽略 NULL）。

| 表 | 粒度 | 列 → 度量或参数 |
|---|---|---|
| `base_城市` | — | 城市ID、城市名称。主城市 `C001`，干扰城 `C002`（主城市不是深圳时为深圳，否则为广州）。多城市 scope 的其余城市从 `C003` 起 |
| `base_站点` | — | 站点ID、站点名称、城市ID、站点难度、新老城、站点类型、排名区域、开站时间、停用时间 |
| `report_灯塔_订单_站点` | 日 | 推配单量、超时单量、未计入超时虚假单量、超时8至30分钟单量、超时30至60分钟单量、超时60分钟以上单量、虚假补时单量、虚假点送达单量、刷单量、配送完成单量、配送原因取消单量、预估单量 |
| `report_配送时长考核` | 日 | 二点一公里以内单均配送时长_分子/_分母，全距离段单均配送时长_分子/_分母。分母是当天推配单量，分子 = 月时长 × 分母，故 `sum(分子)/sum(分母)` 等于真值 |
| `report_kpi考核目标` | 月 | 短距离段/全距离段单均配送时长目标 = params 的 X；主做功客诉X/Y/Z；A类骑手完单占比目标 = A；A类骑手人效目标 = X |
| `report_核心数据` | 日 | 配送准时率 = `1 - 当天超时/推配`，保留 4 位。每站另有 1–2 天写成 0（无数据） |
| `report_骑手出勤` | 日 | A类骑手完成单量、A类骑手出勤人天、站点总完单 |
| `report_骑手月度` | 月 | 有效排班骑手数、有排班骑手数、有排班且考勤正常骑手数、站点20单骑手数、实际需求人数、站点安全人效、路区拉新人数 |
| `report_安全驾驶` | 日 | 闯红灯通过路口次数、通过有灯路口次数、逆行距离米、行驶距离米、路口超速次数、通过路口次数。非新站另有上个月整月，按日加总等于 `previous.measures` |
| `report_护航头盔` | 日 | 合格骑手数、采集骑手数。非新站另有上个月整月，按日加总等于 `previous.measures` |
| `report_客诉工单` | 日 | 主做功工单量、行为类客诉单量、客诉单量、薪资工单无效关单次数 |
| `report_蓄客` | 日 | 蓄客新客下单量 |
| `report_站点月度汇总` | 月 | 用真值直接算、保留 4 位：配送准时率 `(pushed-late)/pushed`、配送超时率 `late/pushed`、两个单均配送时长、主做功客诉率 `main_effort/completed`、头盔合格率 `qualified/sampled` |
| `report_站点月度评级` | 月 | 月份、站点ID、评级。只写上个月，且只有 `facts.previousGrade` 的站有行 |

新站的开站时间在当月内，按日表只从开站日开始有行。

## 干扰（取数时要滤掉）

- `Z001` 已停用站：本城，停用时间是上月 15 日，早于当月 1 日。`Z002` 外城站：城市不是本城。两站在每张按日表都有行。站点列表沿用 `data/library/mappings.json`：`停用时间 is null or 停用时间 >= 当月1日`，再按城市名称过滤。
- 除下面两张表外，每张按日表都有上月最后一天和下月第一天。计数字段为 999，时长分母为 1、分子为 999，准时率为 0.5。只汇总 `日期 >= 当月1日 and 日期 < 下月1日`。
- `report_安全驾驶`、`report_护航头盔` 的非新站不写那条上月最后一天 999，改成上个月每一天，月合计严格等于 `previous.measures`（新站这两个表没有上月行）。上个月这些行不参与 NULL 挪量，每天都有数。下月第一天的 999 仍在。`Z001` / `Z002` 在这两张表上仍保留上月最后一天的干扰行，取上月数时要继续滤掉停用站和外城站。
- 若干计数字段为 NULL：该天的量已加到同月另一天，`SUM` 仍等于真值。时长分子/分母和准时率不置 NULL。准时率按置 NULL **之前**的当日超时/推配计算，所以被挪走的那几天，订单表和准时率可能对不上；月合计不受影响。
- 准时率的 0 表示无数据。已有映射是 `avg("配送准时率") filter (where "配送准时率" > 0)`。

## 验收

```bash
node --test scripts/synthetic/warehouse.test.mjs
```

## 接续月份

`generateTruth({ ..., previous: { truth, grades } })` 把上一个月接成本月的“上月”：非新站的上月安全度量取上月真值、上月评级取 `grades`（一般是引擎对上月的评级），上月真值自己的上月成为“前月”（`previous.previous`），写数仓时一并写入，取数时据此算上月改善值，用于“连续两个月改善不扣分”。`tests/synthetic/monthly-chain.test.mjs` 是 10 月接 11 月的验收。

## 字段映射与取数

`fixtures/synthetic/mappings.json` 是这份合成数仓的映射，只用于测试和演示，不是真实库的 `data/library/mappings.json`。一行一个口径：1 条站点实体、37 个度量、7 个灯塔参数、1 条上月评级。

`datasource/src/loader.ts` 的 `buildCityInput` 按映射从只读数据源组装引擎输入：

- `{city}`、`{from}`、`{to}`、`{period}` 走绑定参数，不拼进 SQL。表名和列名加双引号；`value` 和 `filter` 来自映射文件，原样拼入。
- 日表只汇总当月（`日期 >= 月初 and 日期 <= 月末`），因此上月末、下月初的干扰行不进合计。按月表用 `月份 = {period}`。
- 统计窗口不是自然月的度量在映射上写 `window: { cutoffDay, firstPeriod }`：窗口到本月 `cutoffDay` 日为止，从上月 `cutoffDay` 的次日开始；`firstPeriod`（含）及以前从 1 日开始。现有一条：4.17 薪资工单无效关单次数，`{ cutoffDay: 28, firstPeriod: '2026-10' }`（决策 salary-ticket-period）。生成器在 29 日以后也放工单，按自然月合计会多算，测试据此检验窗口。
- 站点列表只要本城、未停用或停用时间不早于月初、且已开站的站。停用站和外城站不进结果。
- 开站日在当月内的站写 `facts.newStationDays`（开站日到月末，含开站日）和 `facts.newStationFirstDate`，日明细额外带超时单量和三个超时档。
- 上月安全管理 8 个度量用同一条度量映射，把日期范围改成上个月再查一次。上月评级走 `period: previous`。
- 整数结果保持整数。某站没有值就不写这个键，并记入 `report.missing`。

核对映射（固定 seed `20261018`、广州、2026-10、60 站；`verification.at` 写考核月，不写当前时间）：

```bash
node scripts/synthetic/verify-mappings.mjs
```

与真值不一致时，对应行的 `verification.state` 为 `failed`，退出码非 0。同一 seed 再跑一次，文件内容不变。

日表里个别计数会被置 NULL 并加到同月另一天。月合计仍等于真值；被挪量的那一天不能和置 NULL 之前的 `truth.days` 逐日全等。

## 导入 PostgreSQL（合成数据）

把生成的 SQLite 数仓原样导入 PostgreSQL，用来测试和演示只读 PostgreSQL 驱动。结果一律是**合成数据**，不是真实经营数据。

```bash
node scripts/synthetic/warehouse.mjs /tmp/dsa-warehouse --city 广州 --period 2026-10 --stations 60
export PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres PGPASSWORD=… PGDATABASE=dsa_synth
node scripts/synthetic/to-postgres.mjs /tmp/dsa-warehouse/warehouse.db --schema public --grant dsa_reader
```

连接只用标准 libpq 环境变量（`PGHOST`、`PGPORT`、`PGUSER`、`PGPASSWORD`、`PGDATABASE`），不把密码写进仓库。每张用户表先 drop 再按 SQLite 列重建：`INTEGER` → `bigint`，`REAL` → `double precision`，其余 `text`；整列都是 `YYYY-MM-DD` 的 text 列建成 `date`。`--grant` 给角色该 schema 的 `USAGE` 和表的 `SELECT`。结束时打印每张表的行数，并注明「合成数据」。

## 在 dsh 里用合成数仓

宿主已经用 `scripts/dsh/setup-host.sh` 装好之后（改过 `@dsa/tools` 要再跑一次，把新的数据工具和计算取数编进宿主）。生成数仓、把环境变量交给 `scripts/dsh/run.sh`：

```bash
node scripts/synthetic/warehouse.mjs /tmp/dsa-warehouse --city 广州 --period 2026-10 --stations 60
export DSA_DATASOURCE=sqlite:/tmp/dsa-warehouse/warehouse.db
# 可不设。sqlite: 简写的 id 是 ds-sqlite，未设置时用 fixtures/synthetic/mappings.json
# export DSA_MAPPINGS="$PWD/fixtures/synthetic/mappings.json"
scripts/dsh/run.sh
```

`run.sh` 会把 `DSA_DATASOURCE`、`DSA_MAPPINGS` 传给 dsh。设置了数据源时，它还会在宿主里构建 `@dsa/datasource`（web 进程不做类型剥离，需要 `lib/worker.js`）。未设置 `DSA_DATASOURCE` 时，`catalog_list` / `catalog_describe` / `data_profile` / `sql_query` 仍返回样例卡片，`metric_compute` / `score_compute` 仍用样例城市。合成数仓上的计算结果标「假设」，说明里写明不是真实经营数据。

## 对抗式数仓 v2（Phase 3.3）

`warehouse-v2.mjs` 的 `writeWarehouseV2(truth, dbPath)` 把同一份真值写成难取数的结构（代理键、SCD 改名、代码字段、长表、单位陷阱、重复行与修正版、期间外行、停用站、外城站、空值、统计窗口），返回每张表的行数和 `answers`（每个度量的标准答案 SQL、脏数据清单）。`warehouse-v2-truth.mjs` 的 `generateWarehouseV2(dbPath)` 生成广州 60 站真值、用 `regionsApart` 让排名区域与站点难度错开，再写数仓。只支持广州。工具重测：`node scripts/verify/warehouse-v2-eval.mjs`（结果 `data/independent/2026-10/warehouse-v2.json`，合成数据）。
