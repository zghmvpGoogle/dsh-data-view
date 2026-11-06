# dsh 读方案生成指标库：`scheme_build`（B1，2026-11-05）

`docs/tree-library-plan.md` 第 5a 节的接口。dsh 里的模型读方案解析文件（`reference/<期间>/<城市>.json`），自己写出计算说明（格式 `docs/assessment-spec.md`），边写边核对，审核通过后入库。代码只提供读原文、存草稿、与内容无关的核对、执行、审批写入；**代码和技能里不写任何具体考核内容**。

## 1. 流程

1. `read`：分页读原文的文字单元（块、表格单元格、列表项），每个单元带地址（`b31`、`b22r4c4`、`b34i2`）。
2. `start`：开草稿。代码填好 `format`、`scheme`（城市、期间、标题、周期、文件 sha256）、`sourceBlocks`（原文全部文字单元），其余各节为空。有上月同城的库时告诉模型路径，只作参考。已有草稿时默认沿用；`show` 返回草稿里一节的当前内容（数组节分页，默认 30 条、最多 60 条，带 `next`），给被中断后重开的会话看已经写了什么。
3. `put`：模型逐节写入（先 `outline`，再 `entity`、`inputs`、`scales`、`nodes`、`roles`、`testCases`、`notInvolved`、`validationIssues`）。每次写入后当场跑这一节能跑的核对，返回错误清单；有错也保存，模型照着改。
4. `check`：全量核对 C1–C6，含在合成输入上执行一遍。
5. `report`：审核报告（大纲、各节数量、核对结果、疑点、与上月的变化），出卡片给人看。
6. `submit`：全量核对 0 错误时请求 dsh 审批，批准后写入 `data/library/<期间>/<城市>/assessment.json`。

## 2. 工具参数

一个工具，`action` 区分动作；`city`、`period` 每次都要（`period` 默认 `reference/` 下最新的期间）。

| action | 其他参数 | 返回 |
|---|---|---|
| `read` | `from`（单元序号，默认 0）、`limit`（默认 150，最多 400） | `{ total, from, units: [{ i, address, kind, section, text }] }`；`section` 是该单元所在的最近一级标题文字 |
| `start` | `restart`（已有草稿时重开，默认 false） | `{ draft, sections: { 名: 条数 }, sourceBlocks, previous: 上月库路径或 null }` |
| `put` | `section`、`content`（该节的 JSON）、`mode`（`replace` 默认；数组节可 `merge`：按 `id` 覆盖或追加，`content` 里写 `{ id, delete: true }` 删一条） | `{ saved: true, section, count, errors: SpecCheckError[]（最多 30 条，另给总数）}` |
| `check` | — | `{ errors, errorCount, byCheck: { C1: n, … }, run: { objects, totalOk, gradeOk, missing: [{ id, reason }]（前 10 条）}, cases: { pass, fail, failures } }` |
| `report` | — | 审核报告对象（见第 4 节），同时出 `dsa/build` 卡片 |
| `submit` | — | 全量核对有错时拒绝并返回错误；否则请求审批，批准后 `{ written: 路径 }` |

## 3. 存放

- 草稿：`<运行状态目录>/drafts/<期间>/<城市>/assessment.json`（运行状态目录即 `LibraryStore.stateDir`），旁边 `build-log.jsonl` 每次动作一行（时间、动作、节、错误数）。
- 入库：`data/library/<期间>/<城市>/assessment.json`，`source/` 下复制原文文件（`tree.json`）。本阶段**不登记 `index.json`**（现有页面和工具还读旧格式，B6 接入新格式后再登记）。
- 上月参考：`data/library/<上一期间>/<城市>/assessment.json`，没有就 null。

## 4. 核对（B2：`engine/src/spec/checks.ts`）

```ts
export function checkSpec(spec: AssessmentSpec, tree: SchemeTree, opts?: { sections?: string[] }): SpecCheckError[]
export function syntheticInput(spec: AssessmentSpec, seed?: number): SpecRunInput
```

错误格式见 `docs/assessment-spec.md` 第 10 节：`{ check, path, message, hint }`，中文，能照着改。`sections` 给出时只跑与这些节有关的核对（`put` 用）。

| # | 核对（只看格式和原文，不认识任何考核概念） | 在哪些节跑 |
|---|---|---|
| C1 | 每个 `meta.source` 地址能在原文定位；`sourceBlocks` 的文字与原文逐字一致 | 所有节 |
| C2 | 表达式和参数里的每个数字常量，能在该对象引用的原文里找到（数值归一：百分数、千分位、全角；0、1、100 和用例里的数字除外） | nodes、inputs |
| C3 | 原文每个表格单元格、每个列表项、每个段落、每个下面没有内容的标题（编号条款），要么被计算对象（entity、inputs、nodes、testCases）引用或被疑点 `refs` 引用，要么在 `notInvolved` 里写了理由；只写进大纲不算（下面有内容的标题和目录不要求；`notInvolved` 写标题地址时盖住整节，到下一个同级或更高级标题为止） | 全量 |
| C4 | 表达式能解析；引用的名字都已声明；函数参数个数对；节点无环；`over` 合法；`roles` 里的节点都存在；编号不重复 | nodes、roles、entity |
| C5 | 用例全过（`runTestCases`）；`syntheticInput` 上每个参加对象的 `roles.total`、`roles.grade` 有值，或写明算不出的原因（`fail` 或缺数据，不能是语法、名字错误） | 全量 |
| C6 | 大纲里写的权重合计、分值区间与节点一致：`outline.items[].weight` 之和与原文合计一致时，`roles.items[].weight` 节点在合成输入上的典型值之和相同；`scoreRange` 与对应得分节点在合成输入上的取值范围不冲突 | 全量 |

`syntheticInput` 只按计算说明的 `inputs` 造数（与内容无关）：每个对象的属性按 `values` 轮流取；度量取 1–1000 的随机数（`grain: day` 的同时给逐日值，逐日之和等于月值）；`issued` 参数取 0.5–1.5；事实布尔取 false、文字取 `values` 第一个；`previous: true` 的度量给上期值。对象 30 个，同一 seed 结果相同。

## 5. 审核报告（`report`）

```ts
interface BuildReport {
  city: string; period: string; title: string
  outline: SpecOutline
  counts: { measures: number; params: number; facts: number; nodes: number; testCases: number; notInvolved: number; issues: number }
  checks: { errorCount: number; byCheck: Record<string, number>; first: SpecCheckError[] }
  run: { objects: number; totalOk: number; gradeOk: number }
  pendingParams: string[]          // origin pending 的参数
  lowConfidence: Array<{ path: string; confidence: number }>   // < 0.8
  changesFromPrevious: SpecOutline['changesFromPrevious']
  ready: boolean                    // errorCount === 0
}
```

## 6. 技能（B4：`skills/assets/scheme-build/SKILL.md`）

只写方法，不写内容：怎么分页读完原文、先写大纲再分节、每个对象怎么引原文、参数分三种来源、写不清就开疑点不猜、核对报错怎么改、上月库只当参考。不出现任何城市、指标、阈值、规则名。

## 多个城市并行

用户一次要建多个城市时，主对话用 `list` 看城市和状态，再在一条消息里为每个城市起一个 `subagent`（进程内子代理，深度上限 1），每个子代理加载 `scheme-build` 技能、建一个城市到 `report` 为止，不 `submit`。主对话等完成通知，失败的城市重起子代理沿用草稿续写，最后合成一张表给用户，用户确认后由主对话逐城 `submit`。各城的草稿目录、入库目录互不相同，`submit` 不登记 `index.json`，没有共享写入。`subagent` 平时不提供，加载 `scheme-build` 技能后才打开（`tools/src/tool-gates.ts` 的 `delegate` 闸）。

- `list`：参数 `period` 可省；返回 `{ period, cities: [{ city, draft, library }] }`，`draft` 为 `null` 或 `{ lastAction, errorCount, at }`（草稿日志里最后一条非 `read` 记录），`library` 表示这个城市这个期间是否已入库。
