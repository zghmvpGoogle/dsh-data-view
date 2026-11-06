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
    "<属性 id>": { "column": "<对象查询返回的列名，或 city>", "values": { "<库里的值>": "<计算说明里的值>" } }
  },
  "inputs": {
    "<度量 / 参数 / 事实 id>": { "field": "<映射 target；param 写 rule.name>", "values": { "<库里的值>": "<计算说明里的值>" }, "note": "<为什么对得上>" },
    "<没有对应字段的 id>": { "field": null, "note": "<缺什么>" }
  }
}
```

- 计算说明里每个度量、`origin: issued` 的参数、`origin: data` 的事实、对象属性都要出现；对不上的写 `field: null` 并写缺什么，不许猜。
- `values` 只给文本型（属性、文本事实）：库里的取值和计算说明 `values` 不同时写对照，没写的值原样用。
- `column: "city"` 表示取城市名本身（计算说明 `scheme.scope.values` 有多个城市时用）。

## 核对（与内容无关）

| 情况 | 结果 |
|---|---|
| 计算说明的输入没出现在绑定表 | 错误：“输入 X 没有绑定，写 field 或 field: null” |
| `field` 在映射里不存在 | 错误 |
| 种类不配：度量要绑 `measure`；按对象下发的参数绑 `param`；按日事实绑 `day`；按月事实绑 `fact` 或对象列（`column`） | 错误 |
| 度量 `grain: day`，映射只能整月读（没有 `dateColumn`、没有 `dailySql`） | 错误：“X 要按日读，字段 Y 只能整月读” |
| 度量有 `window`，映射只能整月读（`monthColumn`，或 `sql` 里没有 `{from}`、`{to}`） | 错误 |
| `values` 对照后的值不在计算说明 `values` 里 | 警告（取数时这个值记为缺失） |
| `field: null` | 警告，汇总成“缺数据”清单 |

## 取数规则（`buildSpecInput`）

- 对象：映射 `entity` 行，对 `scheme.scope.values` 里每个城市各查一次合并；属性按 `attributes` 取列、按 `values` 对照；对象编号用映射的 key 列。
- 度量：读这个度量的统计区间，有 `window` 按它（`period.start`、`period.end`、`period.day(n)`、`prev_month.day(n)`），没有就整个自然月；映射行自己的 `window` 不用（统计区间是方案内容，以计算说明为准）。
  - `grain: month`：读区间合计，写 `objects[].measures`。
  - `grain: day`：按日读，写 `objects[].days[].measures`；`monthly` 为 `sum` 或省略时，同时把区间合计写 `objects[].measures`（某天没有行不算缺失）；`avg`、`last`、`none` 只给逐日值，由执行器算。
  - `previous: true`：再按上一期同样读一遍，写 `objects[].previous.measures`。
- 参数：`per: entity` 写 `objects[].params`，`per: all` 写 `input.params`。
- 事实：`grain: day` 写 `objects[].days[].facts`；`month` 写 `objects[].facts`；`all` 写 `input.facts`。
- 读不到、负数的计数、对照不上的文本：不写进输入（执行器报缺），列进报告；不补 0、不猜。某天没有行不算缺失，也不补日历上的空天。参数和事实按整个自然月读。
- 报告：对象数、每个输入读到多少对象 / 天、缺失清单、未绑定清单、对照不上的文本值、查询次数、耗时。

## 不做

- 不改映射文件格式，不改旧取数函数 `buildCityInput`（旧库还在用，A10 再退役）。
- 绑定不进计算说明：换数据源只重做绑定，不动计算说明和它的核对。
