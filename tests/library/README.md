# 指标库测试

用 `reference/<期间>/` 下各城市的方案解析树检验 `data/library` 里的指标库；`reference/` 下每个期间都会被检验（现在有 2026-10，10 个城市）。

```sh
npm test            # 跑全部测试
npm run golden      # 方案文件更新后，重新生成每个期间的 golden-<期间>.json
npm run golden -- --period 2026-11   # 只生成一个期间
node --test --test-name-pattern=深圳 "tests/library/*.test.mjs"   # 只看一个城市

node tests/library/scheme-diff.mjs 深圳          # 深圳方案与广州方案的逐处差异（城市名已遮盖）
node tests/library/scheme-diff.mjs 广州 --from-period 2026-10 --to-period 2026-11   # 同一城市两个月的差异（年月、城市名已遮盖）
node tests/library/review.mjs 深圳 --sample 12   # 审核视图：库的改动 vs 原文的改动，外加随机抽查样本（--period、--base-period 指定期间）
```

抽取规则见 `docs/library-extraction-guide.md`。

## 思路

指标库是模型从方案 PDF 抽取出来的。这里用第二条、不依赖模型的路径，直接从解析树读出关键事实（`scheme.mjs`），再逐项和指标库比对。这些事实包括主考核表、等级线、适用城市、奖金包范围、奖惩参数和章节结构。读出的结果存为 `golden-<期间>.json`，一个期间一个文件，一个城市一份“标准答案”。

| 文件 | 检查什么 |
|---|---|
| `scheme.test.mjs` | 10 份方案都能解析，方案自身前后一致（如奖金包范围是否等于适用区域） |
| `library-source.test.mjs` | 库里每条原文引用都能定位、文字与原文一致、没有 `_n` 后缀的引用是整格原文；适用城市一致；适用区域的“不包含…”有疑点和规则；没有混入别的城市 |
| `library-values.test.mjs` | 权重、分值区间、0/80/100 锚点、常量目标值、等级线、奖惩参数、计权单量与原文一致；奖金包/奖惩总金额公式是原文；没有 5.6 就不提极差豁免；新城名单与适用城市取交集 |
| `library-consistency.test.mjs` | 公式引用、依赖、锚点方向、用例执行；疑点叙述里的等级线数值与本库一致；以及“已确认”是否名副其实 |
| `coverage.test.mjs` | 每个有方案的城市都已导入指标库 |

## 已知问题

`known-issues.mjs` 记录已经查明原因的失败，测试照常执行，结果标为 TODO，不让整体失败。修好后删掉对应条目：TODO 会变成通过，之后再出现的失败就会让测试失败。

目前 10 个城市（广州、深圳、上海、东莞、中山、南昌、太原、宁波、岳阳、长沙）都已导入，并由助手按用户授权代确认（决策见 `data/library/decisions/2026-10.json`）。`coverage` 不再有 TODO。已知问题只剩一类：

- **方案原文**：南昌、太原、岳阳的奖金包公式漏写了部分适用城市（`scheme:<城市>:bonus-pool-scope`）。方案文本本身不一致，仍标 TODO，等发布方澄清；库里由决策 `bonus-pool-full-area` 按适用区域全部城市处理。

决策表里只对部分城市生效的决策（`appliesTo` / `notApplicable`，逻辑见 `scripts/library/apply-decisions-core.mjs`）：

| 决策 | 城市 | 内容 |
|---|---|---|
| `bonus-pool-full-area` | 南昌、太原、岳阳（`appliesTo`） | 奖金包范围取适用区域全部城市（`valueFromScheme: scope.values`） |
| `grade-lines-b-only` | 南昌、太原、岳阳（`appliesTo`） | 等级线只填 B 级，所有站点按 B 级线评级（`grade_monthly.lineFallback`，引擎 `grade.ts`） |
| `worst-ratio-equal` | 宁波（`notApplicable`） | 宁波方案没有 5.6 补充规则，没有对应对象 |
| `delivery-complaint-rate` / `delivery-complaint-rate-no-5.6` | 宁波（前者 `notApplicable`，后者 `appliesTo`） | 宁波没有 5.6，疑点位置是“6 与 4.4”，决策里没有极差豁免 |
| `effective-capacity` / `effective-capacity-new-city-stations` | 岳阳（前者 `notApplicable`，后者 `appliesTo`） | 湘潭在新城名单里：`change.cities = ['湘潭']`，湘潭站点总分缺数据（`no-evaluator`） |
| `big-net-orders` / `big-net-orders-no-station-other-items` | 东莞（前者 `notApplicable`，后者 `appliesTo`） | 东莞的奖惩总金额公式没有“其他项” |
| `low-safety-lines` | 东莞（`appliesTo`） | C/D 级安全线 35/33 偏低，按原文执行 |
| `test-sites-excluded` | 上海（`appliesTo`） | 方案不包含测试站点：范围覆盖规则，引擎排除这些站点 |

其余决策各城市通用。前两条在广州样例城市里不会触发，所以 `tests/engine/invariants.test.mjs` 另用南昌库跑一个小城市，端到端检查它们。

宿主和工具测试（`tests/host`、`tests/tools`）按 `index.json` 里的城市数断言；需要“尚未导入的城市”的导入测试，在临时副本里删掉一个城市（目录、index 条目，并把 `coverage` 条目放回临时副本的 `known-issues.mjs`）后再走导入流程。

## 导入新城市后

1. 把库放到 `data/library/2026-10/<城市>/library.json`，并登记到 `data/library/index.json`。
2. 删掉 `known-issues.mjs` 里该城市的 `coverage:<城市>` 条目。
3. 运行 `npm test`。原文引用、数值、等级线等检查会自动覆盖新城市。

各城市真正不同的内容主要是适用城市和等级线，另外宁波没有“5.6 补充规则”，东莞的等级线表头写作“难度等级”。从别的城市复制改写的库，最容易在这几处出错，测试会直接指出来。

## 月度运营的测试

`tests/monthly/` 覆盖新月份流程：`new-month.test.mjs` 测哪些决策要重审、决策表复制、应用时跳过需重审、归档、参照库选择、Host 对归档版本的只读；`rehearsal.test.mjs` 在临时副本里造模拟的 2026-11 并完整演练一次（见 README“月度运营流程”）。
