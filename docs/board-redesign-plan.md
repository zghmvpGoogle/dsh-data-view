# 侧栏结果看板重设计计划

> 2026-11-02 制定。代码基线：`main` 的 b6f8dd2（“对话结果可以在右侧预览并另存为看板”“自由查询的回复也会在右侧打开”两次提交之后）。
> 范围：对话右侧栏的“结果”标签、对话结果打开右侧的逻辑、“存为看板”、数据分析页的“看板”标签。
> 界面规范以 `docs/ui-guidelines.md` 为准；对话演示和验收用真实 DeepSeek（CLAUDE.md）；合成数据得出的结果一律标“合成数据”。

## 0. 结论

现在的右侧“结果”是一个演示级的雏形：它常常显示**和回答不一致的内容**，“存为看板”存下来的和用户当时看到的**不是同一个东西**，刷新会**悄悄换掉统计口径**，而且从数据分析页打开看板大概率直接报错。修补救不回来，要按下面三条重做：

1. **右侧是“展开的回答”。** 对话卡片是回答本身（`ui-guidelines` 4.10，默认 ≤ 480px）；右侧是同一个结果的完整工作区：全表、图、筛选、排序、溯源、同一对话里的历史结果。右侧显示的内容必须和卡片出自同一份数据。
2. **看板存“配方”，不存数字。** 配方 = 工具名 + 规范化参数 + 版本 + 统计区间 + 基线（试算 / 结算批次）+ 展示方式。打开或刷新时按配方重跑，跑出来和当时看到的结构一样；重跑不了的明说原因，不拿别的表顶替。
3. **不打扰。** 只有本回合新出的结果才可能自动打开；打开旧对话、切换对话不弹出右栏；用户可以固定当前结果，也可以关掉自动打开。

分 7 个阶段（B0–B6），约 9.5 个工作日。第 9 节有 5 个待确认事项，每项都写了推荐默认值；没有回复时按推荐默认值执行。

## 1. 现状

### 1.1 组成

| 部分 | 文件 | 作用 |
|---|---|---|
| 右侧“结果”标签 | `client-ui/src/client/board/BoardPanel.tsx`（174 行）、`BoardPanel.module.css` | 有 `runId` 时取 `results(runId)`，显示总分最低的 40 个站点（站点 / 总分 / 评级）；有 `preview` 时显示从回复卡复制来的表；按钮“刷新”“存为看板” |
| 卡片 → 预览 | `client-ui/src/client/board/from-meta.ts` | 只认 `metric_compute`、`score_compute`、`render`；`render` 取第一张证据表，单元格压成纯文本，最多 40 行；`schedulePreview` 用 400ms 防抖只打开最后一张 |
| 预览状态 | `client-ui/src/client/board/live.ts` | 模块级全局变量 `current` 和监听器集合 |
| 接线 | `client-ui/src/client/views/ToolView.tsx:66-80`、`client-ui/src/client/index.ts:153-162, 205-217` | 卡片落定就调 `openBoard`；`openBoard` 用 `ctx.sidebarRight.openTab('dsa-board', { params })` |
| 保存 | `library-host/src/boards.ts`、Remote `boards()` / `saveBoard()` | 状态目录 `boards/index.json`，每块看板只有 `id / title / versionId / city / period / createdAt`，最多 50 块 |
| 看板列表 | `client-ui/src/client/analysis/BoardsView.tsx` | 数据分析 → 看板：列表 + “打开”（`compute(versionId)` 后 `openBoard`） |
| 测试 | `tests/client/board-preview.test.mjs`（2 项）、`tests/host/boards.test.mjs`（1 项） | 只测 `previewFromMeta` 和 `BoardStore.save` |

### 1.2 问题清单

严重度：**高** = 显示错误内容或功能不可用；**中** = 体验明显受损或违反规范；**低** = 工程债。

| # | 问题 | 现象 | 位置 | 严重度 |
|---|---|---|---|---|
| P1 | 内容和回答对不上 | 问“配送准时率”，`metric_compute` 带 `runId`，右侧显示的却是整次运行**总分最低的 40 个站点**（站点 / 总分 / 评级），没有准时率这一列；`render` 带 `runId` 时上面是回复里的表，下面又多出一张无关的总分表 | `from-meta.ts:32-34`、`BoardPanel.tsx:115, 146-167` | 高 |
| P2 | 存下来的不是看到的 | “存为看板”只存版本和标题；打开时 `compute(versionId)`，显示的永远是总分表。自由查询的预览保存后再打开，那张查询表就没了 | `BoardPanel.tsx:96-109`、`boards.ts:37-55`、`BoardsView.tsx:26-38` | 高 |
| P3 | 刷新悄悄换口径 | 刷新 = 不带输入的 `compute(versionId)`：问的是“10 月上旬”，刷新后是整月；原来基于已发布结算批次，刷新后变成按当前数据试算。标题不变，用户分不出来 | `BoardPanel.tsx:80-94` | 高 |
| P4 | 从数据分析页打开看板会报错（按 dsh 源码推断，B0 复现） | 数据分析是全局主面板，这时没有“在屏会话”；`sidebarRight.openTab` 在没有在屏会话时抛 `sidebarRight: no session surface is mounted`。而且是先算完才抛，界面上显示这句英文 | dsh `ui-sidebar-right/src/client/service.ts:723-733`、`BoardsView.tsx:30-31` | 高 |
| P5 | 刷新页面后内容丢失，状态跨对话串 | dsh 只持久化标签的地址，不持久化参数（`tab-domain.ts:105` 恢复时 `params: undefined`）；页面标签 `dsa-board` 恢复后没有目标。预览状态是全局单例，不分对话 | `live.ts:25-26`、`BoardPanel.tsx:52` | 高 |
| P6 | 打扰 | 每张结果卡一落定就展开右栏；历史卡片挂载也会触发，所以**打开任何一个旧对话都会弹出右栏**并顶掉正在看的“计算过程” | `ToolView.tsx:75-80`、`from-meta.ts:58-79` | 中 |
| P7 | 覆盖不全 | v2（`DSA_REPLY=answer`）的 `answer` 和意图工具 `station_rank`、`grade_distribution`、`metric_query`、`station_diagnose`、`score_simulate`、`reconcile` 都不打开右侧 | `from-meta.ts:6`、`ToolView.tsx:66` | 中 |
| P8 | 丢了溯源 | 预览表把带 trace 的数字压成纯文本，表头的溯源、单位、对齐全丢；违反“每个数字能追溯”和 `ui-guidelines` 4.3、4.9 | `from-meta.ts:8-15, 37-48` | 中 |
| P9 | 不标数据来源 | 运行结果里有 `source`、`synthetic`、结算批次，面板一个都不显示；合成数据的结果没有标“合成数据”（违反 CLAUDE.md 和 `ui-guidelines` 4.8） | `BoardPanel.tsx:122` | 中 |
| P10 | 只有一张表 | 没有结论、关键数字、分布或条形图；已有的 `Evidence`（分布、趋势、对比条、溯源表头）、`StatCard`、`DataSourceBanner` 都没复用 | `BoardPanel.tsx` 全文 | 中 |
| P11 | 看板管理太简陋 | 不能删除、改名、排序、搜索；超过 50 块时最旧的被静默丢弃；`sessionId` 从来没有传过；列表看不出看板里有什么 | `boards.ts:52`、`BoardsView.tsx` | 中 |
| P12 | 工程债 | 文案写死在组件里，没进 `locales.ts`；没有面板组件测试；没有按栏宽适配（右栏可拖宽、可全屏）；`bd-<毫秒>` 同一毫秒会撞 id | 各文件 | 低 |

## 2. 设计目标与原则

| 目标 | 可验证的标准 |
|---|---|
| G1 所见即所答 | 右侧的标题、结论、表、关键数字和对话卡片出自同一份 meta；P1 的场景下右侧显示的是准时率表 |
| G2 所存即所见 | 看板打开后的结构（列、排序、筛选、图的类型）和保存时一样；数字按配方重跑 |
| G3 刷新诚实 | 刷新沿用原来的统计区间和基线；数据变了要写“与上次相比有 N 处变化”；重跑不了的写原因 |
| G4 不打扰 | 打开旧对话、切换对话、刷新页面都不会自动展开右栏；新结果最多自动展开一次，用户关掉后本对话不再自动展开 |
| G5 可追溯、标来源 | 右侧每个数字都能打开“计算过程”，每个表头都能打开溯源；来源横幅写明样例 / 合成 / 试算 / 结算批次 |
| G6 不增加模型开销 | 配方只放 meta，不放进工具返回给模型的 value；测试锁住 value 的长度不变 |

原则：

- **复用，不另起炉灶。** 表格、分布、趋势、对比条用 `parts/Evidence.tsx`；数字用 `TaggedValue`；表头用 `LineageHeader`；关键数字用 `StatCard`；来源用 `DataSourceBanner`。右侧不出现第二套表格。
- **一个结果，一份数据。** 卡片、右侧、看板都从同一个“结果快照”或同一个“配方”的重跑结果渲染，不再有“卡片一套、右侧一套”的拼接。
- **说业务的话。** 运行 id、配方、工具名只出现在“标识”位置（`ui-guidelines` 4.4）。

不做（见第 10 节）：拖拽自由布局、定时刷新和推送、多人共享权限、导出看板为 PDF。

## 3. 概念模型

### 3.1 结果快照（ResultSnapshot）——对话里出现过的结果

工具每产生一个可以展开的结果，就由 Host 记一份快照。快照是**对话记录的一部分**（和会话日志里的 meta 是同一份内容），所以可以带数字；看板不带数字，两者分开。

```ts
// library-host/src/types.ts
interface ResultSnapshot {
  ref: string                 // rs_<12 hex>，写进 meta.resultRef，卡片据此找到快照
  sessionId: string
  tool: string                // metric_compute / score_compute / metric_query / station_rank / grade_distribution /
                              // station_diagnose / score_simulate / reconcile / sql_query / render / answer
  title: string               // 业务标题：“配送准时率最低的站点（10-01 至 10-10）”
  createdAt: string
  versionId?: string
  runId?: string
  meta: DsaMeta               // 和卡片同一份
  recipe?: Recipe             // 能重跑才有
}
```

- 存在状态目录 `results/<sessionId>.json`，每个对话最多 30 份（超出删最旧的），单份 meta 超过 512KB 时表格只留前 500 行并在快照上标 `truncated`。全部对话合计超过 300 个文件时按最近使用删最旧的对话。
- 为什么放 Host 而不是从挂载的卡片里收集：长对话的旧回合可能不挂载；刷新页面后要按地址恢复；看板页要按 `ref` 取原始结果。

### 3.2 配方（Recipe）——怎么把这个结果再算一遍

```ts
interface Recipe {
  tool: RerunnableTool
  args: Record<string, JsonValue>   // 规范化后的参数：指标写 id 不写名字；日期写绝对区间；versionId 已解析；where / sort / limit 原样
  versionId: string
  range?: { from: string; to: string }
  baseline: { kind: 'trial' } | { kind: 'settlement'; id: string }
  sources?: Recipe[]                // answer / render：被引用的工具表各自的配方
  view?: AnswerSpec                 // answer：表和结论槽位的写法（不含模型写死的数字）
}
```

各工具能不能重跑、怎么重跑：

| 工具 | 能否重跑 | 重跑方式 | 说明 |
|---|---|---|---|
| `metric_compute`、`score_compute`、`metric_query`、`station_rank`、`grade_distribution`、`station_diagnose` | 能 | 用规范化参数直接再调一次工具的处理函数（不经过模型） | 主力 |
| `score_simulate` | 能 | 同上，基于重跑得到的新运行 | 改动内容在参数里 |
| `reconcile` | 有条件 | 官方文件还在就能重跑；合成结算按当时的种子重新生成 | 文件不在时写“官方文件已不在” |
| `sql_query` | 有条件（待确认 4） | 在主数据库上用只读门禁重跑同一条 SQL | 主数据库换了要提示 |
| `answer`（v2） | 能 | 先重跑 `sources` 得到新的工具表，再按 `view` 重新绑定槽位和表格；结论是槽位写法，数字随之更新 | v2 的结论本身就是引用式的 |
| `render`（v1） | 部分 | 只重跑被引用的计算结果和表；结论是模型写的数字，显示为“当时的结论”，旁边标“数字可能已变化” | 不替模型改写结论 |

### 3.3 看板（Board v2）——存下来的一组配方

```ts
interface BoardRecord {
  id: string                       // bd_<12 hex>
  title: string
  note?: string
  scope: { versionId: string; city: string; period: string; follow: 'fixed' | 'latest' }  // follow 见待确认 3
  widgets: BoardWidget[]           // 1–12 个
  createdAt: string
  updatedAt: string
  origin?: { sessionId: string; ref: string }
}
interface BoardWidget {
  id: string                       // wg_<8 hex>
  title: string
  recipe: Recipe
  view: { component: number; mode: 'table' | 'bars' | 'distribution' | 'trend'; sort?: { key: string; dir: 1 | -1 }; limit?: number }
  size: 'half' | 'full'
  lastRun?: { at: string; runId?: string; dataLabel: string; fingerprint?: string }  // 只记时间和来源，不记数字
}
```

文件格式升到 `dsa-boards/2`。读到 `dsa-boards/1` 时自动迁移：每块旧看板变成一个组件，配方是 `score_compute { versionId }`，展示方式是总分表——和旧版打开后的样子一致，不丢东西。

### 3.4 刷新和切换的语义

| 操作 | 做什么 | 界面怎么说 |
|---|---|---|
| 刷新（右侧或看板组件） | 按配方重跑：同一区间、同一基线、当前主数据库 | 时间更新；有变化时写“与上次相比 3 个站点的值有变化”，变化的单元格有标记；没变化写“数据没有变化” |
| 基线是结算批次 | 重跑读同一批次的冻结输入，数字应该不变 | 想看当前数据要点“按当前数据试算”，结果标“试算” |
| 看板换月份 / 换城市 | 用同一配方换 `versionId`；指标按 id 找，找不到再按名字找 | 找不到写“2026-11 广州方案里没有‘配送准时率’”，这个组件留空，不顶替 |
| 主数据库换了 | 照常重跑 | 横幅写“数据来源已从 合成数仓 换成 某某库” |
| 不能重跑 | 显示快照 | 写原因：“这是模型写的结论，数字不能重算”“官方文件已不在” |

## 4. 交互设计

### 4.1 右侧“结果”标签

一个对话只有一个“结果”标签，里面可以切换这个对话的所有结果。

```
窄栏（约 360–520px）                          宽栏 / 全屏（≥ 720px）
┌──────────────────────────────────┐        ┌──────────────────────────────────────────────────────┐
│ ‹ 3 / 5 ›  配送准时率最低的站点   📌 │        │ ‹ 3 / 5 ›  配送准时率最低的站点                       📌 │
│ 广州 · 2026-10 · 10-01 至 10-10   │        │ 广州 · 2026-10 · 10-01 至 10-10 · 合成数据 · 14:32    │
│ ▌合成数据，不是真实结算           │        │ 准时率最低的是 淘金站 91.2%，全市中位数 96.7%。       │
│ 准时率最低的是 淘金站 91.2%，…    │        │ ┌────────┬────────┬────────┬────────┐                 │
│ 站点 186 · 中位 96.7% · 最低 91.2%│        │ │ 站点数 │ 中位数 │ 最低   │ 最高   │                 │
│ [表] [条形图] [分布]              │        │ └────────┴────────┴────────┴────────┘                 │
│ 站点        准时率 ↓              │        │ [表] [条形图] [分布]                         🔍 筛选  │
│ 淘金站       91.2%                │        │ 表（全部列、溯源表头、排序、搜索）  │ 分布（并排显示）│
│ …（20 行，展开其余 166 个站点）   │        │                                    │                 │
│ 假设与风险：2 条暂定口径 ▸        │        │ 假设与风险：2 条暂定口径 ▸                            │
│ [刷新] [存为看板 ▾] [⋯]           │        │ [刷新] [存为看板 ▾] [在数据分析打开] [导出 Excel]     │
└──────────────────────────────────┘        └──────────────────────────────────────────────────────┘
```

自上而下：

1. **标题行**：结果切换（‹ 第 n / 共 N 个 ›，点标题弹出本对话的结果列表：标题 + 时间）、业务标题、固定按钮（📌，固定后新结果只进列表，不顶替当前显示）。
2. **范围行**（`--dsa-font-label`）：城市 · 月份 · 统计区间 · 数据来源 · 计算时间。
3. **来源横幅**：只在样例 / 合成 / 试算时出现一次（`ui-guidelines` 4.8）。
4. **结论**：一句话，数字可点（打开计算过程）。v1 `render` 重跑后旁边标“当时的结论”。
5. **数字条**：最多 4 个关键数字，窄栏写成一行，宽栏是 `StatCard`（规则见 4.2）。
6. **视图切换**：只列出有数据的视图（表 / 条形图 / 分布 / 趋势）；只有一种时不显示切换。宽栏下表和图并排。
7. **主视图**：用 `Evidence`。表格默认 20 行（右侧比卡片高，卡片里是 5 行），“展开其余 N 个站点”；搜索和排序沿用 `DetailTable`；首列固定。
8. **假设与风险**：一行，写最重要的一条和条数，点开展开（同 4.10 第 4 条）。
9. **操作条**：刷新 · 存为看板（下拉：新建看板 / 加入已有看板）· 在数据分析打开（只有总分类结果有）· 导出 Excel（调已有的 `export_excel` 能力）。窄栏只放前两个，其余进“⋯”。

栏宽用容器查询（`container-type: inline-size`）判断，不看视口：右栏可以拖宽，也可以全屏。

### 4.2 各类结果的数字条和默认视图

| 结果 | 数字条（≤ 4） | 默认视图 | 其余视图 |
|---|---|---|---|
| `metric_compute` | 站点数、中位数、最低（站名）、最高（站名） | 站点 × 指标值表，按指标方向从差到好 | 条形图、分布 |
| `score_compute` | 站点数、总分中位数、低于 80 分的站数、奖惩合计 | 站点 / 总分 / 评级 / 失分最多的项 | 评级分布 |
| `metric_query` | 分组数、合计或比率、最低组、最高组 | 分组表 | 条形图 |
| `station_rank` | 列出站数、所在区域、最低总分、评级端数 | 名单表 | 评级分布 |
| `grade_distribution` | 各评级站数（最多 4 个） | 分布 | 交叉表 |
| `station_diagnose` | 总分、评级、失分合计、失分最多的项 | 失分表（按失分从大到小） | 对比条（本站 vs 区域中位数） |
| `score_simulate` | 总分前后、评级前后、奖惩前后 | 前后对比表 | 对比条 |
| `reconcile` | 一致率、差异站数、归因最多的类 | 差异站点表 | 按类计数 |
| `sql_query` | 行数 | 结果表 | 有“名称 + 数值”两列时给条形图 |
| `answer` / `render` | 结论里的前 3 个数字 + 表的行数 | 证据里的第一个组件 | 其余证据组件 |

图表按 `ui-guidelines`：颜色只表达状态（只给低于及格线的值着色），数字右对齐、等宽；实现前按 dataviz 技能核对条形图和分布图的配色与标注。

### 4.3 什么时候自动打开

纯函数 `announce(result, state) → 'open' | 'switch' | 'badge' | 'none'`，规则按顺序判断：

| 条件 | 结果 |
|---|---|
| 结果不是本页面加载后、本对话在屏时新产生的（历史卡片、切换对话、刷新页面） | `none` |
| 本对话里用户关掉过“结果”标签（`dismissed`） | `badge`：卡片上的“在右侧查看”按钮亮一个点 |
| 用户设置了“不自动打开”（待确认 1） | `badge` |
| 右栏已经展开、当前结果是固定的 | `badge`：结果列表计数 +1，不顶替 |
| 右栏已经展开、当前在看“结果”标签 | `switch`：切到新结果 |
| 右栏已经展开、当前在看别的标签（如计算过程） | `badge`：不抢焦点 |
| 右栏收起 | `open`：每个回合最多一次（同一回合多个结果只打开最后一个，沿用现在的防抖思路） |

“新产生”用快照的 `createdAt` 和本对话这次在屏的时间比较，不靠卡片挂载时机。

### 4.4 对话里的入口

- 回复卡（`ReplyCard`）、计算类步骤行（`StepRow`）、对账卡、诊断卡的标题行右侧加一个图标按钮“在右侧查看”（`aria-label` 写全），点了打开右侧并切到这个结果。历史回合的结果也能这样打开。
- 卡片上不重复右侧的内容。

### 4.5 存为看板

点“存为看板”弹出小面板：

- 标题（默认是结果标题，可改）；
- 存到：新看板（默认）/ 已有看板（列表，按最近更新排序）；
- 月份：固定在 2026-10 / 跟随最新月份（待确认 3）；
- 不能重跑的结果（v1 模型结论、官方文件已不在）：按钮置灰，写原因；
- 保存后提示“已存到「十月准时率跟踪」，在数据分析 → 看板里打开”，带“打开”链接。

### 4.6 数据分析 → 看板

在主区打开，不再塞进右栏（顺带解决 P4）。

- **列表**：卡片网格（1440 宽一行 3 张，窄屏 1 张）。每张写标题、城市 · 月份、组件数、上次刷新时间；有搜索框；每张有“重命名”“删除”（删除要确认）。空状态按 4.7：“还没有看板。在对话右侧的结果里点「存为看板」。”
- **详情**：
  - 头部：标题（可改）、城市和月份切换（换了按 3.4 重跑）、来源横幅、“全部刷新”、“删除看板”。
  - 组件网格：宽屏两列（`half` 占一列，`full` 占两列），窄屏一列。每个组件是一张卡：标题、结论、数字条、主视图（同右侧，但表格默认 10 行）、刷新时间、“⋯”（刷新、改标题、换视图、半宽 / 整宽、上移 / 下移、移除、“在新对话里追问”）。
  - 打开看板时组件逐个重跑（最多 2 个并行），先显示骨架，算完一个显示一个；一个失败不影响其他。
- 页面上点数字打开计算过程：数据分析是全局面板，没有右栏，计算过程在页内抽屉里打开（复用 `RunTrace` 组件），不调 `sidebarRight`。

### 4.7 空、加载、错误

| 状态 | 文案 |
|---|---|
| 右侧没有结果 | “这个对话还没有可以展开的结果。算出结果后，回复卡上的「在右侧查看」会打开这里。” |
| 快照被清理 | “这个结果太早了，已经清理。可以在对话里重新问一次。” |
| 重跑中 | 骨架 + “正在按原条件重算…” |
| 重跑失败 | 一句原因（中文，不出现英文报错和内部 id）+ “重试” |
| 换月份后没有这个指标 | “2026-11 广州方案里没有「配送准时率」。” |

### 4.8 窄屏、深色、键盘

- 390px（窗口里右栏通常是全屏）：数字条两列；表只留 3–4 列，其余进行详情；操作条按钮换行不溢出。
- 颜色只用主题 alias token，深色跟随系统。
- 键盘：‹ › 用 ←、→ 切换结果（焦点在标题行时）；视图切换是标签页，←、→ 移动；Esc 关闭“存为看板”面板并把焦点还给按钮。

## 5. 技术方案

### 5.1 Host（`library-host`）

| 文件 | 内容 |
|---|---|
| `src/results.ts`（新） | `ResultStore`：`record(snapshot)`、`list(sessionId)`（只给标题、工具、时间、可否重跑，不带 meta）、`get(sessionId, ref)`、`touch`；容量和截断规则见 3.1；读写失败当作空列表并记日志 |
| `src/boards.ts`（重写） | `BoardStore` v2：`list()`、`get(id)`、`create(input)`、`update(id, patch)`（改名、改备注、改范围、组件增删改排序）、`remove(id)`；v1 迁移；不再静默丢弃，超过 200 块时拒绝保存并提示删除旧看板；id 用随机 hex |
| `src/rerun.ts`（新） | `RerunRegistry`：`register(tool, runner)`；`run(recipe, scope?) → { meta, recipe, dataLabel, fingerprint }`；按 `(配方哈希, 库哈希, 数据指纹)` 缓存；同一看板串行 + 全局最多 2 个并行；`versionId` 换月份 / 城市时先解析指标 id，找不到返回结构化的“缺对象”错误 |
| `src/index.ts` | Remote：`sessionResults(sessionId)`、`result(sessionId, ref)`、`rerunResult(sessionId, ref)`、`boards()`、`board(id)`、`createBoard(input)`、`updateBoard(id, patch)`、`removeBoard(id)`、`runWidget(boardId, widgetId, scope?)`；旧的 `saveBoard` 保留一版，内部转成 `createBoard` |
| `src/types.ts` | 3.1–3.3 的类型 |

为什么用注册表：重跑要调 `tools` 里的处理函数，而 `tools` 依赖 `library-host`，反过来依赖会成环。做法和 `@dsa/guards` 往 `ProposalService.addReviewer` 注册审查函数一样：`tools` 在 `apply` 时调 `ctx.dsaLibrary.rerun.register(...)`。

### 5.2 工具（`tools`）

| 任务 | 文件 |
|---|---|
| 每个可展开结果的工具在 meta 里写 `resultRef`，同时调 `ctx.dsaLibrary.results.record(...)`；只在对话里（`currentSession()` 非空）记录 | `compute.ts`、`metric-query.ts`、`intents.ts`、`diagnose.ts`、`simulate.ts`、`reconcile.ts`、`data-tools.ts`（`sql_query`）、`render-reply.ts`、`answer/reply.ts` |
| 配方规范化：`normalizeRecipe(tool, args, resolved)`，指标名 → id，相对日期 → 绝对区间，默认版本 → 具体 `versionId`，基线（试算 / 结算批次）从 `baselineOf` 取 | `recipe.ts`（新） |
| `ToolTable` 增加 `recipe` 字段，`answer` 引用 `from: tb_…` 时能找回来源配方 | `tool-tables.ts` |
| 给 `RerunRegistry` 注册各工具的 runner：复用处理函数，在“非对话”上下文里执行（不登记工具表、不记快照），返回 meta | `rerun-runners.ts`（新）、`index.ts` |
| `answer` 的 runner：重跑 `sources`，旧表 id → 新表 id 映射后重新绑定 `view`；绑定失败（列不在了）按现有“对不上的列去掉并写风险”的规则处理 | `answer/rebind.ts`（新） |
| 测试锁住：工具 value 不含 `recipe`、`resultRef` 以外的新字段，value 长度和改动前一致（G6） | `tests/tools/board-recipe.test.mjs` |

### 5.3 前端（`client-ui`）

目录拆成两块：`results/`（右侧结果）、`boards/`（看板页）。`board/` 删除。

| 文件 | 内容 |
|---|---|
| `results/model.ts` | `ResultView`：`title / scope / source / conclusion / stats[] / views[] / assumptionsLine / risksLine / rerunnable / why?` |
| `results/adapters.ts` | `viewOf(tool, meta) → ResultView`：每种工具一个适配函数（4.2 的表），**保留** `TaggedNumber` 和 `TableColumn.lineage`，不压成文本 |
| `results/announce.ts` | 4.3 的纯函数 |
| `results/session-state.ts` | 按 `sessionId` 分开的界面状态：当前结果、是否固定、是否关掉过；存 `localStorage`（读写包 try/catch，读不到就用默认值） |
| `results/ResultPanel.tsx` + `.module.css` | 4.1 的面板；资源标签，地址 `dsh-resource://dsa-results/<sessionId>`，刷新页面后按地址恢复，向 Host 取快照 |
| `results/ResultBody.tsx` | 结论、数字条、视图切换、主视图、假设与风险——右侧和看板组件共用 |
| `results/SaveToBoard.tsx` | 4.5 的保存面板 |
| `boards/BoardsPage.tsx`、`boards/BoardDetail.tsx`、`boards/WidgetCard.tsx` | 4.6；替换 `analysis/BoardsView.tsx` |
| `boards/TraceDrawer.tsx` | 页内计算过程抽屉（复用 `trace/RunTrace.tsx`） |
| `views/ToolView.tsx`、`views/ReplyCard.tsx` 等 | 去掉 `LIVE_TOOLS` 和 `schedulePreview`；卡片标题行加“在右侧查看”；新结果按 `announce` 处理 |
| `index.ts` | 注册资源类型 `dsa-results`（`patterns: ['dsh-resource://dsa-results/**']`）；旧的页面类型 `dsa-board` 保留一版，打开时转到新标签（已保存的布局里可能还有它） |
| `contract.ts` | `openBoard` 改为 `openResult(sessionId, ref?)`；`openAnalysis('boards', boardId?)` |
| `locales.ts` | 全部新文案进 `result.*`、`boards.*`（中、英） |

### 5.4 兼容与迁移

- `boards/index.json` v1 → v2 自动迁移（3.3），迁移前备份成 `boards/index.v1.json`。
- 旧会话里的卡片没有 `resultRef`：“在右侧查看”按钮不出现；若用户要看，提示“这个结果来自旧版本，重新问一次可以展开”。不为旧卡片补快照。
- 已保存布局里的 `dsa-board` 标签：打开时显示一行“结果标签已更新”，并自动换成 `dsa-results` 标签。
- `scripts/dsa/migrate-state.mjs` 增加 `boards/`、`results/` 两个目录的说明。

## 6. 分阶段任务

执行方式按 `docs/grok-assistant.md`（2026-11-03 起；之前按 `docs/pi-assistant.md`）：Claude 定接口（第 3 节和 5.1 的类型先由 Claude 写好提交）、写任务卡、验收、提交推送；后端、测试、文档交给 Grok 子代理，界面截图由 Claude 自己验收。只有几行的改动 Claude 直接做。

### B0 复现与基线（0.5 天）

| # | 任务 | 验收 |
|---|---|---|
| B0.1 | 在宿主里（`scripts/dsh/run.sh`，真实 DeepSeek，合成数仓）复现 P1–P6：问“10 月上旬配送准时率最低的站点”“广州 10 月的评级分布”，各存一块看板，从数据分析页打开，刷新页面，切换对话，打开旧对话 | 每个问题一张截图 + 现象记录，写进本文第 11 节；P4 确认或排除 |
| B0.2 | 记录基线：右侧打开的次数、内容是否对得上、保存后再打开是否一致 | 表格进第 11 节，作为 B6 的对照 |

### B1 结果快照与配方（Host + 工具，2 天）

| # | 任务 | 文件 | 验收 |
|---|---|---|---|
| B1.1 | 类型和 Remote 接口（Claude 写） | `library-host/src/types.ts`、`index.ts` | `tsc` 通过；宿主严格类型检查通过 |
| B1.2 | `ResultStore` | `library-host/src/results.ts` | `tests/host/results.test.mjs`：按对话隔离、容量 30、截断 500 行、损坏文件当空、全局 300 文件清理 |
| B1.3 | 配方规范化 + 各工具写 `resultRef` 和快照 | `tools/src/recipe.ts` 等（5.2） | `tests/tools/board-recipe.test.mjs`：10 种工具各一例，配方里指标是 id、日期是绝对区间、基线正确；value 不变（G6） |
| B1.4 | `RerunRegistry` + 各工具 runner（`answer` 先只做表格重绑，结论槽位在 B4） | `library-host/src/rerun.ts`、`tools/src/rerun-runners.ts` | `tests/tools/rerun.test.mjs`：同数据重跑数字完全一致；改合成数仓一个站的值后重跑只有那个站变；换到另一个月份按 id 找到指标；缺指标返回结构化错误；不登记工具表、不记快照 |

### B2 右侧结果面板（前端，2 天）

| # | 任务 | 文件 | 验收 |
|---|---|---|---|
| B2.1 | `ResultView` 适配器 | `results/adapters.ts` | `tests/client/result-adapters.test.mjs`：每种工具用真实 meta（从合成数据对话里取样保存成测试数据）各一例；P1 场景下适配结果是准时率表；溯源和标签保留 |
| B2.2 | `ResultBody` + `ResultPanel`（资源标签、结果切换、固定、来源横幅、数字条、视图切换、操作条） | `results/*.tsx` | 组件测试：空、加载、错误、截断、不能重跑五种状态；容器宽 360 / 720 / 1200 三档布局 |
| B2.3 | 文案进 `locales.ts` | `locales.ts` | 搜不到组件里写死的中文句子（测试扫描 `results/`、`boards/`） |

### B3 打开策略与入口（前端，0.5 天）

| # | 任务 | 文件 | 验收 |
|---|---|---|---|
| B3.1 | `announce` 纯函数 + 接线；去掉 `schedulePreview` | `results/announce.ts`、`views/ToolView.tsx` | `tests/client/result-announce.test.mjs`：4.3 表里每一行一个用例 |
| B3.2 | 卡片上的“在右侧查看” | `views/ReplyCard.tsx`、`ToolView.tsx`、`ReconcileCard.tsx` | 截图：按钮在标题行右侧，不增加卡片高度 |

### B4 诚实刷新（Host + 前端，2 天）

| # | 任务 | 文件 | 验收 |
|---|---|---|---|
| B4.1 | 右侧“刷新”走 `rerunResult`，显示“与上次相比 N 处变化”，变化的单元格加标记 | `results/ResultPanel.tsx`、`library-host/src/index.ts` | 测试：数据不变时写“数据没有变化”；改一个站后写“1 个站点的值有变化”并标出那一格 |
| B4.2 | 结算批次基线：重跑读冻结输入；“按当前数据试算”另算一份并标“试算” | `tools/src/rerun-runners.ts` | 测试：发布批次后改数仓，批次基线重跑数字不变，试算数字变 |
| B4.3 | `answer` 结论槽位重绑；`render` 显示“当时的结论” | `tools/src/answer/rebind.ts`、`results/ResultBody.tsx` | 测试：v2 结论里的最低站随数据变化更新；v1 结论原样显示并带标注 |

### B5 看板 v2（Host + 前端，2 天）

| # | 任务 | 文件 | 验收 |
|---|---|---|---|
| B5.1 | `BoardStore` v2 + 迁移 + Remote | `library-host/src/boards.ts`、`index.ts` | `tests/host/boards.test.mjs` 扩充：增删改、组件排序、200 块上限、v1 迁移（旧文件迁移后打开和旧版显示一致）、备份文件 |
| B5.2 | 保存面板（新建 / 加入已有、固定月份 / 跟随最新） | `results/SaveToBoard.tsx` | 组件测试；不能重跑的结果按钮置灰并写原因 |
| B5.3 | 数据分析 → 看板：列表、详情、组件卡、换月份 / 城市、全部刷新、页内计算过程抽屉 | `boards/*.tsx`、`analysis/AnalysisPage.tsx` | 组件测试 + 截图；从数据分析页打开看板不调 `sidebarRight`（P4 不再出现） |

### B6 验收、文档（1 天）

| # | 任务 | 验收 |
|---|---|---|
| B6.1 | `screenshot-chat.mjs` 加 `--set=board`：真实 DeepSeek、合成数仓，4 个问题（准时率最低的站点、评级分布、某站失分、与官方结算对账），每个问题检查：右侧内容和卡片一致、刷新页面后还在、切换对话不串、打开旧对话不弹出、存为看板后在数据分析里打开结构一致 | 脚本输出 `board-check.json`，全部通过；截图 1440 浅色 / 深色、390 浅色 / 深色 |
| B6.2 | `ui-guidelines` 第 6 节 9 条逐条核对；`screenshot-library.mjs --audit`（或 `screenshot-analysis.mjs`）无对比度不足、无横向溢出 | `ui-review` 出清单，Claude 复核 |
| B6.3 | 回归：v1、v2 各跑一遍 27 题评测的冒烟子集（4 题 × 1 次），token 和耗时不高于改动前（G6） | 数字写进第 11 节 |
| B6.4 | 文档：README “页面”一节、本文第 11 节执行状态、`next-optimization-plan.md` 第 25 节 | — |

### 时间线

| 天 | 主线 | 并行 |
|---|---|---|
| 1 | B0、B1.1 | — |
| 2–3 | B1.2–B1.4 | B2.1（适配器只依赖 meta） |
| 4–5 | B2.2–B2.3 | B3 |
| 6–7 | B4 | B5.1 |
| 8–9 | B5.2–B5.3 | — |
| 10 | B6 | — |

每个阶段结束都要 `npm test` 0 失败，并且宿主严格类型检查通过（`setup-host.sh --skip-core` 后）才提交推送。

## 7. 测试计划

| 层 | 新增 / 修改的测试 | 要点 |
|---|---|---|
| Host | `tests/host/results.test.mjs`、`tests/host/boards.test.mjs`、`tests/host/rerun.test.mjs` | 隔离、容量、迁移、缓存键、并行上限、错误是结构化的中文 |
| 工具 | `tests/tools/board-recipe.test.mjs`、`tests/tools/rerun.test.mjs` | 规范化、重跑一致性、换月份、结算批次基线、value 不变 |
| 前端纯函数 | `tests/client/result-adapters.test.mjs`、`tests/client/result-announce.test.mjs`、替换 `tests/client/board-preview.test.mjs` | 每种工具、4.3 每一行 |
| 前端组件 | `tests/client/result-panel.test.mjs`、`tests/client/boards-page.test.mjs` | 五种状态、三档宽度、键盘 |
| 端到端 | `screenshot-chat.mjs --set=board`（真实 DeepSeek，合成数据） | B6.1 的 5 项检查 |
| 规范 | 文案扫描、`--audit` | B2.3、B6.2 |

合成数据：用 `scripts/synthetic/` 的数仓；“改一个站的值后重跑”用测试里的临时数仓副本，不改仓库里的合成数据。

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| `answer` 重绑复杂，列名或站点变了绑不上 | 沿用 `answer` 已有的容错（对不上的列去掉并写风险）；B4.3 做不完时先只重跑表格，结论显示“当时的结论”，不阻塞 B5 |
| 看板组件多时打开慢（引擎 1000 站约 1.8 秒） | 运行按哈希缓存；同一看板串行、全局 2 个并行；先出骨架，算完一个显示一个 |
| 快照占磁盘 | 每对话 30 份、单份截断、全局 300 文件按最近使用清理 |
| dsh 标签持久化方式变化 | 只依赖文档化的“资源标签按地址恢复”（和计算过程标签一样）；页面标签参数不再承载状态 |
| 重跑时主数据库或方案已变，用户误以为是同一口径 | 3.4 的提示一律显示在组件里；缺对象不顶替 |
| 改动面大，打断正在进行的 Phase 3 工作 | 只动 `client-ui` 的 `board/`、`analysis/BoardsView`、卡片标题行，`library-host` 新增文件，工具只加 meta 字段；不改引擎和指标库 |
| 工具 value 变长导致 token 上升 | 配方只进 meta；测试锁住 value（G6）；B6.3 实测 |

## 9. 待确认事项

没有回复时按“推荐”执行。

| # | 问题 | 选项 | 推荐 |
|---|---|---|---|
| 1 | 新结果要不要自动展开右栏 | A 新回合自动展开一次（4.3 的规则）；B 从不自动展开，只在卡片上给“在右侧查看” | A，并在面板“⋯”里给“不自动打开”开关 |
| 2 | 一块看板放几个结果 | A 多个组件（本文方案）；B 一块看板一个结果 | A |
| 3 | 看板默认固定月份还是跟随最新月份 | A 固定在保存时的月份；B 跟随最新月份 | A（保存面板里可改成跟随） |
| 4 | 自由 SQL 查询能不能存进看板并重跑 | A 能，在主数据库上只读重跑；B 不能，只能存计算类和意图类结果 | A |
| 5 | 看板要不要按人区分 | A 不区分（本机单用户，和现在一样）；B 记录创建人，只看自己的 | A，`BoardRecord` 预留 `owner` 字段 |

## 10. 不在本轮

- 拖拽自由布局（本轮只有半宽 / 整宽和上下移）。
- 定时刷新、数据变化推送、订阅。
- 导出整块看板为 PDF 或图片（组件级“导出 Excel”有）。
- 多人共享与权限。
- 同一对话里两个结果并排对比（结果切换已经能来回看；需要时下一轮做）。

## 11. 执行状态

第 9 节 5 个待确认事项，2026-11-02 用户确认全部按推荐执行。

### B0 复现（2026-11-02，合成数仓 60 站）

| 项 | 结果 |
|---|---|
| 真实对话复现 P1、P3、P5、P6 | **没做成**：云端环境的网络策略拦了中转 `dsh.19970128.xyz`（TLS 握手在代理处断开，其他站点正常），对话回合报 “DeepSeek Messages transport failed”。按 CLAUDE.md 不改用剧本模型；网络放开后补做，对照数据补进本表 |
| P4 从数据分析页打开看板 | **确认，比推断的更早失败**：点“打开”报 `client api: dsaLibrary/compute expected 2 argument(s), got 1`（英文原样显示在页面上）。Typert Remote 要求两个参数都传，`BoardsView.tsx:30` 和右侧“刷新”`BoardPanel.tsx:87` 都只传了一个，所以**看板打开和右侧刷新目前都不能用**；就算参数补上，后面还会碰到没有在屏会话的问题 |
| 截图 | 只留在会话临时目录，不进仓库 |

### B1 结果快照与配方（2026-11-02，合成数据）

| 项 | 做了什么 | 测试 |
|---|---|---|
| 类型与 Remote | `Recipe`（`RecipeBase` + answer 的 `sources`，不嵌套：Typert 不接受递归类型）、`ResultSnapshot`、`ResultEntry`、`RerunOutcome`；Remote `sessionResults(sessionId)`、`result(sessionId, ref)`、`rerunResult(sessionId, ref)`；卡片 meta（render / step / reconcile）加可选 `resultRef` | 宿主严格类型检查、Typert 生成通过 |
| `ResultStore` | `library-host/src/session-results.ts`（原计划叫 `results.ts`，和已有的考核结果模块重名）；状态目录 `session-results/<对话>.json`；每对话 30 份、超过 512K 字符时每张表留前 500 行并标 `truncated`、全局 300 个对话文件按最近写入清理；对话 id 不安全时文件名用哈希 | `tests/host/session-results.test.mjs` 5 项 |
| `RerunRegistry` | 同文件；`@dsa/tools` 注册各工具的重算函数（同 `addReviewer` 的做法，避免依赖成环）；全局最多 2 个并行，名额直接交给排队的下一个；失败一律返回中文原因不抛错。没有另做缓存：引擎运行本来按“库 + 输入”哈希复用 | 同上 2 项 |
| 工具接入 | 不逐个改工具，统一在工具循环里接（`tools/src/results-hook.ts` 的 `runAndRecord`）：结果类工具调用后生成配方（`tools/src/recipe.ts`：去掉 `runId` / `resultId`，结果 id 换成它指的指标或规则，版本写死、城市去掉，日期区间进 `range`，基线按 `baselineOf` 记试算 / 结算批次 / 样例）、把这次调用新登记的工具表和查询结果链到配方、对话里才记快照并把 `resultRef` 写进 meta。v1 `render` 只记快照不记配方（第 3.2 节） | `tests/tools/board-recipe.test.mjs` 9 项 |
| 重算 | 每次重算在自己的对话作用域里跑同一个工具函数，不往用户对话里加表；answer 先把每个不同的来源配方各跑一次，按“这次调用登记的第几张表”把旧表 id 换成新的，再跑 answer。换版本时替换 `versionId`、去掉城市 | 同上：同数据重算数字一致；数仓里 G001 的推配单量翻倍后重算，只有 G001 的准时率变；answer 重绑后结论和表一致；换到不存在的版本返回中文原因 |
| G6 | 模型看到的 value 不多任何字段（测试比对 value 的键） | 同上 |

全量 `npm test` 1649 项 0 失败。

### B2–B5 右侧结果面板、打开策略、刷新、看板 v2（2026-11-02，合成数据）

| 阶段 | 做了什么 | 测试 / 验证 |
|---|---|---|
| B2 结果面板 | 旧的 `client-ui/src/client/board/*`（只按卡片里的前几张表拼预览，P1 的根源）删掉，改成资源页签 `dsh-resource://dsa-results/<对话>`（`results/ResultPanel.tsx`）：刷新浏览器后按地址恢复（P5）；列出本对话的结果，‹ › 和下拉切换，可固定；正文 `ResultBody.tsx` 直接用对话里同一份卡片 meta 和快照里的完整工具表（`adapters.ts` 的 `viewOf`），不再猜表（P1）；数据来源提示条、口径行 | `tests/client/result-panel.test.mjs`：metric_compute 结果显示的是 60 行配送准时率表，不是别的表 |
| B3 打开策略与入口 | `announce.ts`：只对本回合新出的结果动作；面板收起时本回合首次自动打开一次，之后只提示；用户关过、或关了“自动打开”只提示；正在看别的页签或已固定只提示（P6）。卡片和步骤行旁加“在右侧打开”按钮；“自动打开新结果”开关存在本机 | 同上：打开规则逐条测试 |
| B4 诚实刷新 | “按原条件重算”调 `rerunResult`，配方原样重跑（版本、城市、日期、基线不变，P3），提示“几点重算、几个数字有变化 / 没有变化”（`diff.ts`）；不能重算的结果（v1 `render`、自由查询之外没有配方的）按钮置灰并说明原因 | 同上：diff 计数测试；工具侧重算测试见 B1 |
| B5 看板 v2 | 存的是配方不是截图（`boards.ts` 格式 `dsa-boards/2`，旧格式自动迁移并备份 `index.v1.json`）；“存到看板”可新建或加到已有看板、可选跟随最新月份；数据分析 → 看板改为列表页 + 详情页（`boards/BoardsPage.tsx`）：月份切换、跟随最新、全部刷新、组件上下移 / 半宽整宽 / 移除、数字计算过程在页内抽屉打开（看板页没有右栏，P4）；每个组件打开时按配方重算，失败用中文说原因并可重试，不显示别的表；页面顶部一条数据来源提示 | `tests/host/boards.test.mjs` 6 项（含 v1 迁移、上限、跟随最新）；合成数仓上截图 1440 浅色、390 深色：两个组件都按原配方算出，顶部“合成数仓数据”提示正常，P4 的报错不再出现 |

**B4 补完（2026-11-02，合成数据）**

| 项 | 做了什么 | 测试 |
|---|---|---|
| 变化的单元格 | `diff.ts` 的 `changedValues` 按位置比较，返回重算 meta 里变了的数字对象和它上次的值；`TaggedValue` 通过 `ChangedNumbers` 上下文查自己，变了的加底色和左边线，悬停写“上次是 …”或“上次没有这个数”。视图直接引用 meta 里的数字对象，所以表、条形图、统计条、结论里的数字都能标出，排序、搜索后也不丢 | `tests/client/result-panel.test.mjs` 新增 2 项 |
| 按当前数据试算 | 基线是已发布结算批次的结果，右侧多一个“按当前数据试算”按钮。宿主新 Remote `trialResult(sessionId, ref)`，重算时 `live: true`；工具侧 `onLiveData` 作用域里 `publishedRun` 返回空，所以这次读数仓现在的数据；结果顶部标“试算：按数据源现在的数据算出，不是本月已发布的结算结果”，同样标出变化的数字 | `tests/tools/board-trial.test.mjs`：发布结算后改数仓，按原条件重算仍是结算的运行，试算换成新运行，之后普通重算又回到结算 |

**还没做**

- B0 / B6：真实 DeepSeek 对话复现与验收（`screenshot-chat.mjs --set=board`、UI 清单、回归冒烟）。云端代理已放行中转，但隧道建立后 TLS 握手被对端断开（`SSL_ERROR_SYSCALL`；中转解析到国内阿里云 IP），用户说本机已能访问，云端容器到 2026-11-02 仍连不上。没有用剧本模型代替。
- README / 使用文档更新随 B6 一起做。

### B0 / B6 执行计划（2026-11-03 制定）

本机已能连上项目中转的 IP 入口（`http://8.134.74.51:3425/v1`，页面里配置的 `duh` 提供方，模型 `auto/deepseek-v4.1-flash`，真实 DeepSeek-V4.1-Flash）；域名入口 `dsh.19970128.xyz` 在本机同样 TLS 握手失败，不用。

**环境（Claude 做）**：合成数仓按 `scripts/eval/ab.sh` 的种子生成（广州 60 站、`--seed 20261018`、`official.mjs --plant`）；单独一个 `DSH_HOME`（复制 `profiles`、`.credentials.yaml`，不带 `~/.dsh/dsa` 里用户配的主数据库）和端口 3082，`DSA_DATASOURCE` 指向合成数仓、`DSA_MAPPINGS=fixtures/synthetic/mappings.json`。浏览器用 playwright 1.61.1 装在会话临时目录，`NODE_PATH` 指过去，脚本里的 `require('playwright')` 就能找到。

**B0 调整**：改版前的界面已经被 B2–B5 替换，要复现 P1、P3、P5、P6 得回到 72fa95c 重建宿主，旧界面上 B6 的脚本也跑不了。改为不单独复现：B6.1 的 5 项检查就是 P1、P3、P5、P6 的反面（P1 内容一致、P3 重算不换条件、P5 刷新后还在、P6 不串、旧对话不弹出），P4 在 B0 已确认。B0.2 的“改版前”基线取消，B6 直接报通过与否。

**B6.1 脚本**：不加进 `screenshot-chat.mjs`（532 行，按问题截图的流程和看板检查的步骤差别大），新写 `client-ui/scripts/board-check.mjs`，`screenshot-chat.mjs` 只复用思路不复用代码。由 Grok 写，Claude 跑和验收。

- 用法：`node client-ui/scripts/board-check.mjs <outDir> <url> [--only=worst,...] [--turn-minutes=10] [--shots-only]`。
- 4 个问题（id / 问题）：`worst` 10 月上旬配送准时率最低的 5 个站点；`grades` 广州 10 月的评级分布；`diagnose` 番禺007站为什么丢分，失分最多的几项是什么；`reconcile` 把本月结果和官方结算表对账，差异按原因分类。每题新建会话。
- 每题 6 项检查，结果写 `board-check.json`（每题 `{id, question, session, checks: {名称: {pass, detail}}}`，加总的 `pass`）：
  1. `autoOpen`：回合结束时右侧“结果”标签已经打开（`article[aria-label="结果"]` 可见）。
  2. `matchesCard`：右侧显示的结果和对话里带“在右侧查看”的那张卡片是同一份：标题相同；右侧第一张表的表头和前 3 行文字在卡片的表里能找到（对账卡片两边是同一个组件，比表头和前 3 行同样适用）。不一致时 detail 写两边的标题和表头。
  3. `survivesReload`：`page.reload()` 后结果标签还在，标题和表签名与第 2 项记下的相同。
  4. `rerunSame`：点“按原条件重算”，等提示出现；提示是“数据没有变化。”（合成数仓没改过）。按钮置灰时记 `pass: null` 和置灰原因，不算失败。
  5. `saveToBoard`：点“存为看板”，标题填 `验收-<id>`、存到“新看板”、保存，点“打开看板”；看板详情页里对应组件（`section[aria-label="验收-<id>"]` 或组件标题）没有 `role="alert"` 错误，组件第一张表的表头与第 2 项相同、行数相同。
  6. `noCrossTalk` 和 `oldNoPopup`（4 题都问完后统一做）：从侧边栏依次打开每个会话，右侧结果标签显示的是这个会话自己的结果（标题与表签名对得上第 2 项）；先关掉右侧结果标签再打开另一个旧会话，结果标签不会自己弹出来。
- 截图：每题回合结束后、存看板后的看板页各一张，1440 浅色。`--shots-only` 不提问，打开已有会话和看板，补 1440 深色、390 浅色、390 深色。
- 不认识的界面状态（找不到按钮、超时）记该项 `pass: false` 和原因，继续下一项，不中断整批。

**B6.2**：Claude 看 B6.1 的截图逐条核对 `ui-guidelines` 第 6 节 9 条（Grok 看不到页面）；`client-ui/scripts/audit.mjs` 能对看板和结果页跑的就跑。

**B6.3**：`scripts/eval/ab.sh` 用 4 道原有题（starter-worst、starter-distribution、starter-health、starter-reconcile）× 1 次跑 v1、v2。脚本里的 `setsid` 和 `/opt/pw-browsers` 是云端 Linux 的写法，本机 macOS 没有 `setsid`：没有时改用后台进程加记下的 pid 停止。对照：v2 与 1.5b 原有题的 token 中位数 4.9 万、耗时 P90 57 秒比；v1 只记录（1.5 没有分原有题的数）。

**B6.4**：README “页面”一节、本文第 11 节、`next-optimization-plan.md` 第 25 节。Grok 起草，Claude 核对数字。

全量 `npm test` 1671 项 0 失败（3 项按条件跳过）。
