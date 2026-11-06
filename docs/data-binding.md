# 绑定表：计算说明的输入对到数据源字段（dsa-bindings/1）

2026-11-06 定稿，B6 用。

## 为什么要绑定表

计算说明（`assessment.json`）的度量、参数、事实、对象属性由模型按原文起名，每城每月都可能不同（广州叫“推配送订单量”，别的城叫“推配单量”）。数据源的字段映射（`<库根>/mappings/<数据源>.json`）按字段编号（`target`）写，一个数据源一份、跨城跨月不变，已核对过的映射要复用。

两边不改名，中间加一张绑定表：一城一月一份，写明计算说明的每个输入读数据源的哪个字段。绑定由 dsh 里的模型做（读两边的名称和口径对上），代码只核对绑定是否成立，不认任何考核内容。

## 位置

`data/library/<期间>/<城市>/bindings.json`，和 `assessment.json` 放在一起。只有编号，不含数据，可以进仓库。

## 格式

```json
{
  "format": "dsa-bindings/1",
  "period": "2026-11",
  "city": "广州",
  "source": "<数据源编号>",
  "entity": "<映射里 kind: entity 的 target>",
  "attributes": {
    "<属性 id>": { "column": "<对象查询返回的列名，或 city>", "values": { "<库里的值>": "<计算说明里的值>" } },
    "<没有对应列的属性 id>": { "column": null, "note": "<缺什么>" }
  },
  "inputs": {
    "<度量 / 参数 / 事实 id>": { "field": "<映射 target；param 写 rule.name>", "values": { "<库里的值>": "<计算说明里的值>" }, "note": "<为什么对得上>" },
    "<没有对应字段的 id>": { "field": null, "note": "<缺什么>" }
  }
}
```

- 计算说明里每个度量、`origin: issued` 的参数、`origin: data` 的事实、对象属性都要出现。度量、参数、事实对不上写 `field: null`；属性对不上写 `column: null`。都要在 `note` 里写缺什么，不许猜。
- `values` 只给文本型（属性、文本事实）：库里的取值和计算说明 `values` 不同时写对照，没写的值原样用。
- `column: "city"` 表示取城市名本身（计算说明 `scheme.scope.values` 有多个城市时用）。
- `column: null` 表示数据源没有这一列。这是警告，不是错误。取数时不写这个属性，执行器用计算说明里该属性的 `default`。属性完全没出现在绑定表里仍是错误。

## 核对（与内容无关）

| 情况 | 结果 |
|---|---|
| 计算说明的输入没出现在绑定表 | 错误：“输入 X 没有绑定，写 field 或 field: null” |
| 属性没出现在绑定表 | 错误：“属性 X 没有绑定，写 column 或 column: null” |
| `field` 在映射里不存在 | 错误 |
| 种类不配：度量要绑 `measure`；按对象下发的参数绑 `param`；按日事实绑 `day`；按月事实绑 `fact` 或对象列（`column`） | 错误 |
| 度量 `grain: day`，映射只能整月读（没有 `dateColumn`、没有 `dailySql`） | 错误：“X 要按日读，字段 Y 只能整月读” |
| 度量有 `window`，映射只能整月读（`monthColumn`，或 `sql` 里没有 `{from}`、`{to}`） | 错误 |
| `values` 对照后的值不在计算说明 `values` 里 | 警告（取数时这个值记为缺失） |
| `field: null` | 警告，汇总成“缺数据”清单 |
| `column: null` | 警告。取数时不写这个属性（执行器用计算说明里的 `default`），并列入未绑定清单、标明是属性 |

## 取数规则（`buildSpecInput`）

- 对象：映射 `entity` 行，对 `scheme.scope.values` 里每个城市各查一次合并；属性按 `attributes` 取列、按 `values` 对照；`column: null` 的属性不写入输入。对象编号用映射的 key 列。
- 可选 `dataPeriod`（YYYY-MM）。省略时等于 `period`，取数与现在相同。给了且与计算说明 `scheme.period`（没有 `scheme.period` 时用 `period`）不同：所有取数用 `dataPeriod` 的月份。没有 `window` 的读 `dataPeriod` 的自然月；有 `window` 的先把 `scheme.range` 平移（`dataPeriod` − `scheme.period`）个月，再解析界限，月末日按目标月天数截断（例如 `period.day(31)` 落在 30 天的月份取 30 日）；上一期在此基础上再前移一个月。`{period}` 绑 `dataPeriod`，对象查询也用 `dataPeriod`。逐日数据仍写数据月份的真实日期。返回 `rangeOverride`（平移后的区间），调用方在执行前把它写进计算说明的副本，执行器仍按 `scheme.range` 取天，本身不改。报告带 `dataPeriod`（实际用来取数的月份）。
- 度量：读这个度量的统计区间，有 `window` 按它（`period.start`、`period.end`、`period.day(n)`、`prev_month.day(n)`），没有就整个自然月；映射行自己的 `window` 不用（统计区间是方案内容，以计算说明为准）。
  - `grain: month`：读区间合计，写 `objects[].measures`。
  - `grain: day`：按日读，写 `objects[].days[].measures`；`monthly` 为 `sum` 或省略时，同时把区间合计写 `objects[].measures`（某天没有行不算缺失）；`avg`、`last`、`none` 只给逐日值，由执行器算。
  - `previous: true`：再按上一期同样读一遍，写 `objects[].previous.measures`。
- 参数：`per: entity` 写 `objects[].params`，`per: all` 写 `input.params`。
- 事实：`grain: day` 写 `objects[].days[].facts`；`month` 写 `objects[].facts`；`all` 写 `input.facts`。
- 读不到、负数的计数、对照不上的文本：不写进输入（执行器报缺），列进报告；不补 0、不猜。某天没有行不算缺失，也不补日历上的空天。参数和事实按整个自然月读。
- 报告：对象数、每个输入读到多少对象 / 天、缺失清单、未绑定清单（`column: null` 的属性带 `kind: "属性"`）、对照不上的文本值、查询次数、耗时、`dataPeriod`。

## 不做

- 不改映射文件格式，不改旧取数函数 `buildCityInput`（旧库还在用，A10 再退役）。
- 绑定不进计算说明：换数据源只重做绑定，不动计算说明和它的核对。
