# @dsa/engine

纯函数计算引擎：指标库（`dsa-metric-library/2`）+ 一个城市一个月的站点输入 → 指标 → 计分 → 覆盖 → 总分 → 评级 → 奖惩，每个数字都有 trace。没有 dsh 依赖，Node 22 直接运行（类型剥离）。

```js
import { runCity, explain } from '@dsa/engine'
const result = runCity(library, cityInput)   // { scores, grades, payout, traces, skipped }
explain(result.traces, 'G01/total/aggregation_total')
```

| 模块 | 内容 |
|---|---|
| `expr.ts`、`templates.ts` | 公式树求值，8 种计分模板（原 `tests/library/library.mjs` 的求值器） |
| `metrics.ts` | 度量 → 指标；缺值、除零得 null 并带原因 |
| `targets.ts`、`score.ts` | 目标解析（常量、灯塔下发参数、新老城分组）与 17 条计分规则 |
| `overrides.ts`、`overrides-grade.ts` | 覆盖规则执行器，按层级和优先级；不适用或无法执行的记入 `skipped` |
| `aggregate.ts` | 总分 = Σ得分×权重÷100 + 调分，调级步数；`scoreStation` |
| `grade.ts` | 分数线 + 强排、调级、极差豁免、连续降级、审批；特殊日评级 |
| `payout.ts` | 奖金包、3/2/1 分配、强排扣罚与分界、新站免罚、违规叠加、事故豁免；按分守恒 |
| `params.ts` | 读方案参数：库里缺字段或类型不对抛 `MissingParamError`，不用代码里的默认值 |
| `trace.ts`、`run.ts` | trace 存储与 `explain`；`runCity` |
| `reconcile.ts` | 对账：`parseOfficial`（官方 CSV / JSON，格式见 `data/official/README.md`）、`reconcile`（逐站比对，按 trace 把差异归因到映射、规则、覆盖、数据批次）、`summarizeReport` |

口径：疑点决策见 `data/library/decisions/2026-10.json` 的 `decisions`；原文和决策都没写到的计算细节见同一文件的 `interpretations`，引擎代码注释里写了对应 key。原文写明的数（新开站 14 / 60 / 15 / 7 天、首日 50 单、违规加扣 0.1 元/单、特殊日降级系数 0.8）是同一文件的 `parameters`，从各城市原文重新读进库；引擎只读库里的字段（`params.ts`），缺了就报错，不出数。

运行 id 包含引擎版本（`engine-` + `engine/src` 全部文件的哈希，`library-host/src/runs.ts` 的 `engineVersion`）：改了引擎代码，同一个库和输入会得到新的运行，旧运行仍解释它当时的数字。

样例城市 `fixtures/sample-city.json`（20 个站点），人工推算表 `fixtures/sample-city.expected.md`。不变量测试在 `tests/engine/invariants.test.mjs`。
