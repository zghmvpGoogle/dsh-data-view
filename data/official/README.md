# 官方结算结果

放某个月、某个城市的官方结算结果，用来和引擎的结果对账（`reconcile` 工具、`scripts/reconcile/backtest.mjs`）。本目录入库，但只放这份说明；官方文件本身按需放进来，是否提交由你决定。

## 位置

```
data/official/<期间>/<城市>.csv        例：data/official/2026-10/广州.csv
data/official/<期间>/<城市>.json
```

`reconcile` 不给文件路径时默认读这个位置（先 `.csv` 后 `.json`）。也可以显式给任意路径，但只能在 `data/official/` 或系统临时目录下。

## 格式

CSV（UTF-8，可带 BOM；逗号、制表符或分号分隔，自动识别；支持引号）或 JSON（站点数组，或 `{"stations": [...]}`）。每行一个站点，同一个站点不能出现两次。列名中英文都行，大小写、空格、下划线、括号里的单位不敏感：

| 含义 | 可用列名 | 必需 | 比对规则 |
|---|---|---|---|
| 站点 ID | 站点ID、站点编号、站点编码、站点代码、站点、station_id、station、id | 是 | 与引擎站点 ID（`stations[].id`）完全相同 |
| 站点名称 | 站点名称、站点名、名称、name | 否 | 只用于显示 |
| 总分 | 总分、总得分、考核总分、total、total_score、score | 四个结果列至少一个 | 差的绝对值 ≤ 容差（默认 0.01） |
| 评级 | 评级、等级、月度评级、grade、rating | 同上 | 完全相同；也认 excellent / good / qualified / worst |
| 奖金 | 奖金、奖励、奖金金额、bonus、reward | 同上 | 差的绝对值 ≤ 0.01 元 |
| 扣罚 | 扣罚、罚款、扣款、扣罚金额、penalty、fine | 同上 | 取绝对值（写 -480 或 480 都行），差 ≤ 0.01 元 |

规则：

- **没有这一列就不比这一项**；**有这一列但某站点留空**表示官方没有值：总分、评级留空是“没有”（引擎算不出来时算一致），奖金、扣罚留空按 0。
- 数字可带千分位逗号和“元”；`-`、`—`、`/` 当作空。
- 不认识的列忽略（会在报告里提示）。缺站点列、数字写错、站点重复会直接报错，指出行号。
- 官方文件里有而引擎没有的站点、引擎有而官方没有的站点，都算差异（归因“数据批次”）。

```csv
站点ID,站点名称,总分,评级,奖金,扣罚
G01,天河一站,66.77,极差,0,500
G02,天河二站,108.32,优秀,8309.58,0
```

## 对账怎么看

一致率 = 各项都在容差内的站点数 ÷ 两边站点的并集；验收线 99.5%，所有差异都要有归因。每个差异归到下面之一，不确定时列出候选：

- **映射**：度量取数不同，或有考核项因缺值算不出；
- **规则**：计分规则、锚点、评级线、奖惩规则不同，列出该环节依赖的代确认决策 key；
- **覆盖**：覆盖规则触发与否不同；用“去掉这条覆盖后重算”验证，能复现官方值才算确认；
- **数据批次**：站点只在一边，或数据截止日期不同。

命令行回测：

```
node scripts/reconcile/backtest.mjs 2026-10 广州 --official data/official/2026-10/广州.csv --input <站点数据.json>
```

没有 `--input` 时用样例城市，只能验证工具，不能当验收。

## 用合成数据演练对账

没有真实官方结果时，用合成数仓和合成官方结果把回测跑通。合成数据不是真实经营数据，只能演练工具。

```bash
# 生成数仓（广州 60 站，固定 seed）。写出 warehouse.db 和 truth.json
node scripts/synthetic/warehouse.mjs /tmp/dsa-wh --city 广州 --period 2026-10 --stations 60 --seed 20261018

# 官方结果 = 引擎在真值上的原样结果，应 100% 一致
node scripts/synthetic/official.mjs /tmp/dsa-wh --city 广州 --period 2026-10

# 植入映射、规则、覆盖、数据批次差异，写出 official.csv 和 manifest.json。
# --plant 会把映射涉及站点在「report_骑手月度」里的「有排班且考勤正常骑手数」置空，
# 让引擎缺值，对账才能把这类差异归到映射。要再跑无植入的 100%，换一个新目录。
node scripts/synthetic/official.mjs /tmp/dsa-wh --plant --city 广州 --period 2026-10

# 从数仓取数并对账。--warehouse 与 --input 互斥。
# --warehouse 可以是 sqlite 文件，或 DSA_DATASOURCE 写法（sqlite:<文件>、JSON 对象、JSON 配置文件）。
# --mappings 默认 fixtures/synthetic/mappings.json；connection 为 ds-synthetic 或路径含 synthetic 时，报告标明合成数仓，并打印取数缺值数。
node scripts/reconcile/backtest.mjs 2026-10 广州 --warehouse /tmp/dsa-wh/warehouse.db --official /tmp/dsa-wh/official.csv --no-save
```
