# dsa — 数据分析师工作平台（前端原型）

基于 DeepSeek Harness（dsh）二次开发的前端原型。全部能力以独立插件挂到 dsh 文档化的扩展点上，不修改 dsh 核心代码。指标库已接入：`library-host` 读取 `data/library` 下的真实库（目前 10 个城市），查询类工具和指标库页面都读它。计算引擎 `@dsa/engine` 已完成，`metric_compute`、`score_compute`、`station_diagnose` 经 Host 的运行存储用引擎在样例城市上真算，结果标“样例数据 / 假设”，每个数字能在“计算过程”侧栏里按 trace 打开；真实取数尚未接入（阶段 E，等数据库权限），取数类工具在没有数据源时仍回落到样例卡。`render`、`export_excel` 由 `@dsa/tools` 注册：引用计算结果时按运行生成，数字带 `trace` 和 `run` 时核对运行后原样渲染，都没有则返回错误，不再回落到固定样例。`export_excel` 写出 xlsx 到 `DSA_EXPORT_DIR`（默认运行时状态目录的 `exports/`），也可传 `runId` 导出整次运行。质量门禁 `@dsa/guards` 拦截绕过确认流程的调用，内置技能 `@dsa/skills` 把导入、疑点处理、映射验证等流程交给助手，`scheme_import` 一条命令导入一个城市。

## 现在的状态（2026-11-04）

- **真实数据**：2026-11-03 起接入真实数据源，数据源页面里设为主数据库的连接就是取数来源（`$DSH_HOME/dsa/datasources.json`，映射在 `$DSH_HOME/dsa/repo/data/library/mappings/`）。真实库的度量映射还在逐步补（`docs/next-optimization-plan.md` 第 26 节）：缺映射时考核结果、右侧结果、看板和对话卡片都写“还有 N 个度量没有映射，M 个考核项算不出，结果不完整”，并带“去补映射”。每个结果写“数据取于 HH:MM”；页面“重新计算”和右侧“按原条件重算”会重新取数。样例城市和合成数仓（`scripts/synthetic/`）只用于演示和自动化测试，结果都标明“样例数据”“合成数据”。
- **默认回复模式**：`answer`（模型只写引用，数字由工具按计算结果填）。旧的 `render` 路径用 `DSA_REPLY=render` 还能开，保留一轮作退路，观察后删除（`docs/foundation-plan.md` F3.3）。
- **对话模型**：真实 DeepSeek，经项目中转（`scripts/dsh/run.sh`，见 CLAUDE.md）；剧本模型只给需要固定结果的自动化测试。
- **已知限制**：真实库上的验收和截图按 `docs/foundation-plan.md` F5.1 用 `client-ui/scripts/real-smoke.mjs` 在本机跑，仓库只记通过与否；方案版本只覆盖已导入的月份，数据源有更新的月份时数据分析页顶部会提示；下文各节有些描述写于样例阶段，以本节和 `docs/foundation-plan.md` 第 9 节为准。

## 包

| 包 | 对应设计文档 | 作用 |
|---|---|---|
| `bundle` (`@dsa/bundle`) | dsa-bundle | profile 层：叠加在 `dsh-base`、`dsh-web-app` 之上，插入下面两个插件并改写 persona |
| `library-host` (`@dsa/library-host`) | — | Host 插件：加载 `data/library`（索引、库、决策表、映射），文件变化时热加载；Typert Remote `dsaLibrary`：`list`、`get`、`object`、`issues`、`decisions`、`source`、`mappings`，对账摘要 `reconciliations(versionId)`，以及决策提案的 `proposals`、`createProposal`、`applyProposal(id, sessionId)`、`rejectProposal(id, reason)`、`revertProposal(id, reason)`（回滚＝反向提案），对象核对的 `reviews(versionId)`、`review(versionId, objectId, {step, checklist, evidence, note})`（`src/reviews.ts`），注释的 `annotations(versionId)`（`src/annotations.ts`，别名、备注、展示名，归档版本只读，文件变化热加载），引擎运行的 `compute(versionId, input?)`、`runs()`、`trace(runId, traceId)`（`src/runs.ts`），考核结果的 `diagnose(runId, station)`、`simulate(runId, station, request)`（`src/whatif.ts`）。提案的校验、影响计算、应用与回退在 `src/proposals.ts`，从数据仓库加载 `scripts/library/apply-decisions-core.mjs` 和 `engine/`（仓库根目录默认是库根目录上两级，插件配置 `repoRoot` 可改） |
| `tools` (`@dsa/tools`) | §3.2 工具 | `metric_compute`、`score_compute`：经 `ctx.dsaLibrary.runStore` 用引擎在样例城市上计算，结果带 `resultId`、`runId`、trace id，标“样例数据 / 假设”（`src/compute.ts`）；`station_diagnose`：单站失分分析（`src/diagnose.ts`，纯函数在 `engine/src/diagnose.ts`，经 Host 的 pipeline 调用）；`score_simulate`：改站点度量后整城重算，或找升到下一级的最小度量改动（`src/simulate.ts`，纯函数在 `engine/src/simulate.ts`）；`render`、`export_excel`（`src/index.ts` 注册，`src/run-cards.ts`、`src/render-reply.ts`）：引用 `metric_compute` / `score_compute` 的结果 id 时按那次运行生成；没有结果 id 但数字带 `trace` 和 `run` 时按模型给的组件原样渲染，并核对运行和 trace 存在；都没有则返回错误，不再回落到固定样例。样例或合成运行会在风险里加上“不是真实结果”。`export_excel` 写出 xlsx（站点明细、口径说明、Trace 清单，无第三方依赖）到 `DSA_EXPORT_DIR`（默认运行时状态目录的 `exports/`），也可传 `runId` 导出整次运行。读真实库的查询工具：`metric_search`、`metric_get`、`metric_lineage`、`scheme_diff`，结果带 `provisional` 和 `decisionKeys`（`metric_search` 按注释别名也能搜到，并标出命中的是别名；`metric_get` 返回别名、备注、展示名）；`metric_update`：只改别名、备注、展示名，写入运行时状态目录的 `annotations/<期间>/<城市>.json`，不改 `library.json`，不影响计算，口径字段仍拒绝并引导走 `decision_get` → `decision_propose` → `decision_apply`；`mapping_propose`：按度量口径在数据源目录里检索候选字段并生成草案映射（假设，待验证，不写映射文件，见下节）；`mapping_save`：在主数据库上试算一条映射，通过后写进它的映射文件（`tools/pre-execute` 返回 `ask`，见“建字段映射”）；决策反馈闭环：`decision_get`（查决策和依赖）、`decision_propose`（提案，干跑校验并算影响）、`decision_apply`（应用，`tools/pre-execute` 返回 `ask`，由 dsh 审批）；`tools/post-execute` 检查 `render`：结论用到带暂定决策的对象而假设里没有列出决策 key 时打回；`scheme_import`：导入一个城市（预演 / 写入，见下节）；`reconcile`：与官方结算逐站对账并归因（见“对账与回测”） |
| `guards` (`@dsa/guards`) | 计划 D1 | 质量门禁，纯检查函数在 `src/checks.ts`，`src/index.ts` 只接线（见下节“质量门禁”） |
| `skills` (`@dsa/skills`) | 计划 D2 | 随包提供 9 个技能，`ctx.skills.registerProvider` 注册，用户用 `/<id>` 调用（见下节“内置技能”） |
| `client-ui` (`@dsa/client-ui`) | dsa-ui | Web 端全部界面（见下表） |
| `mock-tools` (`@dsa/mock-tools`) | §3.2 工具 | 演示工具已全部由 `@dsa/tools` 实现（含 `metric_update`）。本包保留空的 `apply`，不再注册工具，以免改 profile 的加载列表 |
| `fixtures` (`@dsa/fixtures`) | — | 样例数据与 meta 类型：17 个考核项、8 个疑点、186 个站点、溯源记录 |

## 字段映射草案（`mapping_propose`）

`mapping_propose`（`tools/src/mapping-propose.ts`）按指标库里度量的名称、别名、单位和口径条件，在已连接的只读数据源目录（表名、列名、列注释、类型）里做中文 n-gram 匹配并打分，每个度量最多 3 个候选（带分数和理由），并为第一名生成草案映射（表、取值表达式、站点键、日期或月份列；能从定义里对上标记列的过滤条件写进 `filter`，对不上的写入 `openConditions`）。草案 SQL 会在数据源上跑一次行数、空值和抽样 20 行。结果标「假设，待验证」（`verification.state = "proposed"`），不写映射文件；确认走 `/mapping-verify`，保存用 `mapping_save`（见下节）。没有配置 `DSA_DATASOURCE` 时与其他取数工具一样回落到样例。合成数仓上的结果标「合成数据」；合成数仓的列名与度量名很接近，所以在它上面的候选命中率（37/37）不代表真实库上的效果。

## 建字段映射（页面与 `mapping_save`）

映射写在主数据库自己的映射文件里：启动参数数据源用 `DSA_DATASOURCE` 指定的文件；在数据源页面新建的连接默认新建 `data/library/mappings/<数据源 id>.json`。两条路径写同一份文件、用同一套试算（`tools/src/mapping-edit.ts`）：

- **页面**：指标库 → 考核项 → 度量与映射。顶部“站点映射”是站点列表（度量要先有它才能试算）。没有映射的度量排在前面，标“未映射”。展开一个度量就是映射编辑区：表、汇总方式（合计、计数、平均、最大、最小、分子 ÷ 分母、自定义表达式）、取值列、站点键列、日期列或月份列、过滤条件、说明。按钮有“试算”“保存”“删除映射”“让助手映射”。“让助手映射”会新开一个对话，把这个度量交给助手。界面代码在 `client-ui/src/client/library/measures/MappingEditor.tsx`，纯函数在 `editor.ts`。
- **对话**：`mapping_save`（`tools/src/mapping-save.ts`），参数与页面相同。`dryRun: true` 只试算；正式保存前由 dsh 弹审批，结果卡列出试算、验证和写入的文件。`/mapping-verify` 的最后一步就是它，助手不能直接改映射文件。

**试算**用计算时同一个 `measureSql` 在主数据库上跑这个城市这个月。通过要同时满足三条：SQL 不报错，至少一个本城站点有值，没有负数。没有取到值的站点只作提示。**保存**会先重新试算，通过才写，同时记 `verification: { state: "verified", by: "trial", … }`。`origin` 记写入方：页面写的是 `user`，助手写的是 `model`。保存后立即刷新内存里的映射和取数缓存。依赖这个度量的指标重新计算后，`@dsa/guards` 不再因为它加“未验证映射”的假设标签。在合成库上试算通过只说明能取到数，结果标“合成数据”。

## 质量门禁（`@dsa/guards`）

每条门禁的检查是 `guards/src/checks.ts` 里的纯函数，`guards/src/index.ts` 把它们接到 dsh 文档化的扩展点。每条都有“被拦截”和“放行”测试（`tests/guards/`）。

| 门禁 | 接线 | 行为 |
|---|---|---|
| `metric_update` 改口径字段 | `ctx.tools.guard`（单调，后面的监听器不能改回放行） | 公式、定义、过滤条件、范围、目标、锚点、权重、方向等字段一律拒绝，提示改走 `decision_get` → `decision_propose` → `decision_apply`；`aliases`、`notes`、`displayName` 放行（写入注释文件，不改库）；不认识的字段按口径处理 |
| 偏离原文的提案 | `ProposalService.addReviewer`（`library-host`） | 提案的补丁改了原文里写着的数字、引入原文里没有的数字、或新增对象找不到原文，就列为“偏离”。`apply` 对所有提案都要求 dsh 审批证据，对偏离的提案还要求证据里逐条列出这些偏离：`decision_apply` 的 `tools/pre-execute` ask 和 Remote `applyProposal` 的 `ctx.approval` 都把偏离写进审批理由和证据，任何绕过两者直接调 `apply` 的路径都会失败 |
| `score_compute` 用锁定规则 | `ctx.tools.guard` | 规则被 open 的 error 疑点引用且建议写“确认前不得使用”，或 `meta.locked`，拒绝；锁定的覆盖规则也会拦住它覆盖的计分规则。按规则、指标或 `metric_compute` 的结果 id 找到规则 |
| `metric_compute` 依赖未验证的映射 | `tools/post-execute`（替换结果值） | 指标依赖的度量没有映射，或 `data/library/mappings.json` 对应行没有 `verification.state = "verified"`，结果自动带“假设”标签：模型文字有 `label: "assumed"` 和原因，卡片 meta 有标签事实、`assumption` 状态，计算出的数字改标 `assumed`（trace 保留） |
| `render` 数字没有来源 | `tools/post-execute`（与 `@dsa/tools` 的假设检查并列，两者看不同的东西，都要通过） | 结论的数字、占位符、正文里直接写的数字、证据里的表格单元格、序列、分布、树节点，既没有 trace 也没有 tag 就打回，反馈里列出位置 |

## 内置技能（`@dsa/skills`）

技能是 `skills/assets/<id>/SKILL.md`，`<id>` 同时是技能名和斜杠命令（dsh 要求 ASCII 的 kebab-case）；`description` 以中文标题开头。助手按 `bundle/cordis.patch.yml` 里的人设，遇到对应任务先用 `skill` 工具加载；用户也可以在输入框里输入 `/<id>`。

| 命令 | 技能 | 什么时候用 |
|---|---|---|
| `/scheme-import` | 方案导入 | 导入一个城市的方案：`scheme_import` 预演、读审核报告、入库 |
| `/issue-triage` | 疑点处理 | open 疑点、匹配不到的疑点、锁定的规则，代确认决策怎么写 |
| `/mapping-verify` | 映射验证 | 度量映射到字段，逐条口径条件对应、抽样 20 行，用 `mapping_save` 试算并保存（审批后写入，记为已验证） |
| `/reconcile` | 对账 | 与官方结算逐站比对，差异归因到映射、规则、覆盖、数据批次 |
| `/metric-change` | 口径变更 | 改公式、过滤条件、目标等：选对路径，写正确的修改操作 |
| `/daily-analysis` | 日常分析 | 体检 → 口径 → 计算 → 四段式回复，数字必须有来源 |
| `/station-diagnose` | 站点诊断 | 某站为什么丢分、为什么是这个评级、怎么升级、改善能加多少分：诊断 → 模拟 → 四段式回复 |
| `/decision-feedback` | 决策反馈 | 用户对代确认的口径有异议：定位、提案、确认、应用、回归 |
| `/monthly-migration` | 月度迁移 | 新月份方案到达：对比、迁移决策表、重审变化的条款 |

内容取自抽取指南（规则和两轮审核记录）、决策与提案流程、引擎解读和实施计划，写明实际用到的工具和脚本。`tests/skills/` 检查每个技能能解析、名字与目录一致、引用的工具、脚本、文件和决策 key 都存在，且不含模型名称。

## 导入一个城市

```sh
node scripts/library/import-city.mjs 上海 --dry-run   # 只出审核报告
node scripts/library/import-city.mjs 上海             # 报告里测试 0 失败才写入
```

在助手里是工具 `scheme_import`（`city`、`period` 默认 reference/ 下最新期间、`base` 与 `basePeriod` 不给时自动选参照库：同一城市上月的库，没有就取同月份的广州，`dryRun` 默认 true）。命令行同样有 `--period`、`--base`、`--base-period`。两者共用 `scripts/library/import-city-core.mjs`：在仓库的临时副本里依次做迁移（`transfer.mjs`）→ 应用决策表（`apply-decisions-core.mjs`）→ 跑该城市的库测试 → 出审核报告（测试数、与参照城市的差异表、匹配不到的决策、新出现的未解决疑点、低置信度对象、迁移待办）。只有不是 dryRun、测试 0 失败、并得到审批（工具里是 `ctx.approval`，命令行里运行本身就是批准）才写 `data/library/<期间>/<城市>/`，登记 `index.json`（有未解决疑点为 `draft`，否则 `current`），删除 `tests/library/known-issues.mjs` 里该城市的 `coverage:` 条目。已有库的城市不能覆盖重导。

## 页面完整版（阶段 F）

**核对阶梯与清单（F1）。** 考核项详情里每个对象有“核对清单”：四项勾选（方向、锚点、单位、适用范围与原文一致）和状态阶梯 ○ 已抽取 → ◐ 已核对原文 → ● 已验证 → ★ 已发布。Remote `review(versionId, objectId, {step, checklist, evidence, note})` 把动作记进 `data/library/reviews/<期间>/<城市>.json`（`objects[id] = {step, checklist, history[]}`，每条 history 有谁（dsh 的 principal，本机用户是 `owner`）、时间、证据、说明、对话 id）。**不写进 `library.json`**：库只经决策改变。规则：逐级推进，每上一级都要证据；到“已核对原文”要四项全勾；“已发布”要求该对象没有未解决疑点；退回要写原因。页面的阶梯、列表标记和总览的“人工核对”都读这个文件。

**回滚（F2）。** 变更 → 提案里，驳回要填理由（记进提案的 `rejection`）；已应用的提案有“回滚”：Remote `revertProposal(id, reason)` 生成一条**反向提案**（`reverts: <原提案>`），把决策表条目（决策文字、理由、修改操作）改回应用之前的版本；原提案新增在“原来没有修改操作”的位置上的操作，用 `set` 恢复库里当时的旧值（取自变更日志）。反向提案走同一条路：干跑校验和影响、确认、dsh 审批、写表、重新应用到各城市库、跑测试、失败整体回退；应用后条目的 `revisions` 多一条带 `revert: <原提案>`，原提案标 `revertedBy`。之后又改过同一条决策的要先回滚更晚的提案；新增对象（`addObject`）的提案不能自动回滚。页面上没有直接回滚文件的入口。

**计算过程接引擎 trace（F3）。** Host 的运行存储（`library-host/src/runs.ts`）：`compute(versionId, input?)` 用 `runCity` 计算（`input` 缺省是样例城市，`排名区域` 的城市前缀换成该库的城市，站点不变），结果存运行时状态目录的 `runs/<runId>.json`；runId 是“库内容 + 输入”的哈希，同样的库和输入直接取已存的运行，库变了得到新运行，旧运行仍能解释它当时的数字。`trace(runId, traceId)` 返回 `explain()` 树，附库对象名、根对象的方案原文和用到的决策 key；`runs()` 列出。右侧栏“计算过程”标签的参数只有 `{runId, traceId}`，面板向 Host 取数，所以刷新后仍在；输入里带来源的项、计算步骤都能点开下一层。

**答案卡接真实结果（F4）。** `metric_compute` / `score_compute` 在样例城市上用引擎计算：所有数字标 `assumed`（假设），卡片、模型文字都写“样例数据”；指标依赖未验证的字段映射时 `@dsa/guards` 再加一层“假设”标签。`score_compute` 先跑规则的原文测试用例。工具行、回合末尾的四段式回复和导出卡里，数字带 `run` + `trace`，点开就是上面的计算过程。`render` 的假设项自动列出所依赖的代确认决策 key（否则会被后置检查打回），导出卡写明来自哪次运行、真实文件路径和大小；引用计算结果或传入 `runId` 时工作簿已写出。体检卡（`data_profile`）仍是样例，等阶段 E。

**改善模拟（`score_simulate`）。** 改一个或多个站点的月度度量后整城重算（强排和奖金包按全城分配，别的站会跟着变），返回总分、评级、奖金、扣罚和奖金包的前后对比，本站前后另登记成一张工具表（`compareTableId`，现行 / 改动后两行），回复里的对比表按「场景」行引用它；`nextGrade` 对单个考核项二分查找升到下一级所需的最小度量改动，达不到写明原因（已是最高级、该项满分后也不够、不参评）。引擎输入不能直接覆盖指标值，只能改度量。数据来源与 `score_compute` 相同：没有数仓时是样例城市，标“样例数据 / 假设”；合成数仓标“合成数据”。

**手机宽度、深色、键盘、对比度（F5）。** 颜色全部来自主题 alias token，深色跟随系统；指标库页在 390px 宽（窗口里只剩 334px）下不横向滚动，导航折成多行。键盘：版本切换是带搜索的下拉（↑ ↓ Home End 选，Enter 确定，Esc 关闭回到按钮，打字过滤，按期间分组并显示当前 / 草稿 / 历史和代确认）；导航、列表、标签页内 ↑ ↓ ← → Home End 移动，列表只占一个 Tab 位；表单里 Enter 提交、Esc 取消；统一的焦点环。`screenshot-library.mjs --audit` 检查每个视图的文字对比度（WCAG AA，4.5:1，大字 3:1）和横向溢出。

## 对账与回测（阶段 H）

**工具 `reconcile`（`tools/src/reconcile.ts`，核心是 `engine/src/reconcile.ts` 的纯函数）。** 输入：版本（`versionId` / `city`）、引擎的一次运行（`runId`，或 `inputFile` / 缺省样例城市，由它自己算）、官方结果文件（`file`，默认 `data/official/<期间>/<城市>.csv`；也可用 `officialText`）。官方文件的格式见 `data/official/README.md`（CSV 或 JSON，站点 ID + 总分、评级、奖金、扣罚，列名中英文都行，缺的列不比，留空的单元格算“官方没有值”，奖金扣罚留空按 0；文件只能在 `data/official/` 或系统临时目录下）。逐站比对：总分、奖金、扣罚容差 0.01，评级必须相同；一致率 = 各项一致的站点数 ÷ 两边站点的并集，验收线 99.5%。

**归因逻辑。** 每个不一致的站点取最上游的不一致项（总分，其次评级，其次奖金扣罚；后面的是它的结果）作为环节，只看该环节的 trace，收集证据并按强度排序（3 反事实确认、2 具体、1 一般、0 背景）：数据批次（站点只在一边）为强证据；映射 = 有考核项因缺值算不出（2）、度量字段映射未验证（0）；规则 = 该环节依赖的代确认决策 key 和规则对象（1）；覆盖 = 该站点在这个环节命中的覆盖规则，逐条“去掉后整城重算”，能复现官方值的确认（3），复现不了的排除并列出，没有输入无法重算的只算候选（1）；评级、奖金的差异在同区域 / 全城有总分差异时再加一条“随之变化”候选。强度最高的类别是归因；强度并列的取最上游的并标“归因不唯一”，所有候选都列出。结果存进运行时状态目录的 `runs/reconcile-*.json`，Remote `dsaLibrary.reconciliations(versionId)` 返回摘要（一致率、日期、官方文件、按类计数）；数据分析页显示最近一次，样例数据的对账标“只验证工具”。工具卡“对账结果”（`client-ui/src/client/views/ReconcileCard.tsx`）显示一致率、按类计数和差异站点表，每行的“计算过程”在右侧栏打开那个数字的 trace。

**回测 `scripts/reconcile/backtest.mjs <期间> <城市> --official <文件> [--input <站点数据.json>] [--tolerance 0.01] [--top 20] [--root <库根目录>] [--runs <目录>] [--no-save] [--json]`。** 用指标库里登记的该期间版本（任何月份，如 2026-09，只要 `index.json` 有；没有会列出已有的期间）在给定站点数据上跑引擎并对账，打印报告；一致率达到 99.5% 退出码 0，否则 1。不给 `--input` 用样例城市（只验证工具）。

**合成验证。** 真实官方结果到位前，`tests/reconcile/synthetic.mjs` 用引擎自己的结果加已知改动生成合成官方文件（3 个站点的总分来自改了规则锚点的运行、1 个站点缺失、1 个站点的评级和奖惩来自去掉“极差占比豁免”覆盖的运行），`tests/reconcile/reconcile.test.mjs` 断言每个差异归到对的类，未改动的文件一致率 100%。脚本化演示里说“对账”会用这份合成文件走一遍。**真实验收（一致率 ≥ 99.5%、差异全部有归因）仍待官方结算结果和真实站点数据。**

## 站点失分分析（阶段 N1）

**工具 `station_diagnose`（`tools/src/diagnose.ts`，核心是 `engine/src/diagnose.ts` 的纯函数 `diagnose`）。** 输入：站点（ID 或名称）、版本（`versionId` / `city`，选法同 `score_compute`）、可选 `runId`（复用已有运行，也可以是 `metric_compute` / `score_compute` 的结果 id；不给则按 `score_compute` 的数据源规则计算，数仓或样例城市）。逐考核项给出实际生效权重（含新开站免考的权重重分配）、得分、失分（权重 × (100 − 得分) ÷ 100）、同排名区域中位数和最好值、全城中位数、命中的覆盖规则，按失分从大到小。不参评 / 免考的项失分为 0 并写原因。模型文字列出失分最多的 5 项、每项与区域中位数的差距和命中的覆盖；结果标“样例数据”或“合成数据”，每个数字带 trace id。不变量：各项失分之和 = 满分 − 总分 + 调分（调分 = 总分 − Σ得分×权重÷100，含夹取）。总分缺失（缺数据、新城条款没有计分规则）或整体不参评（测试站点）时右侧无定义，差额写在 `gap` / `gapReason`，不把缺数当成 0 分。排名区域取运行结果里的 `grades[].region`；未评级的站这个字段是空的，就只给全城。

## 指标库、数据分析与审核队列（第 19 节）

侧栏顺序是指标库、数据分析、数据源。指标库只放方案：考核项、公式、规则、疑点决策、变更、原文用例、发布门禁。考核结果、对账与回测、版本影响这些算出来的数据放在“数据分析”页，页内有自己的城市和月份选择。

- **审核队列**：疑点决策分三种状态。置信度 ≥ 0.8 的自动通过；用户点了“确认这条决策”的算已确认，记在运行时状态目录的 `decisions/<period>.confirmations.json`（Remote `confirmDecision`、`decisionReviews`），不改决策表和库，几个城市共用一条决策时确认一次全部生效；其余是待审。队列默认只列待审，已确认和自动通过折叠在下面。门禁“疑点决策”只卡待审。页面、工具卡、对话里的“代确认”也只指待审的决策；决策表里的引擎解释不在审核队列，也不算代确认。`decision_get` 每条结果带 `review.state` 和 `review.label`，顶层 `review` 按状态列出 key。
- **考核项**：每个考核项有“用到的指标”，用公式写出指标公式和计分公式，每一项都能点开溯源气泡，一路点到主数据库的表和字段。“度量与映射”是考核项页顶部按钮进入的子页。

## 考核结果（阶段 N3，现在位于数据分析页）

**站点详情的失分分析与改善模拟。** Remote `diagnose(runId, station)` 按失分从大到小列出考核项（权重、得分、失分、与同区域中位数的差、命中的覆盖），每个数字用运行 id 和 trace id 打开计算过程，总分缺失时显示 `gapReason`；`simulate(runId, station, {changes?, nextGrade?})` 以该次运行已存储的结果为基线（不重算），`nextGrade` 找升到下一级的最小度量改动，有改动时把场景存成新运行，页面显示“把度量从 X 改到 Y 可升到某评级，总分与奖金的前后”或达不到的原因，自定义改动显示本站前后对比和受影响站点（最多 10 行，其余写“另有 N 个站点”）。样例或合成数据标明“不是真实结果”。

## 对话表格表头溯源（第七轮）

对话里返回的每张表（`render` 证据表、工具卡预览表、对账、提案、版本对比、`sql_query` 结果），表头都能点开：算出来的列显示公式，公式里每一项再点下去，直到最后一层“数据来源”（数据库表和字段、方案参数、官方结算文件、样例 / 合成数据）。规则见 `docs/next-optimization-plan.md` 第 14 节。

- **工具卡**：派生列的公式写在工具代码里（`tools/src/column-lineage.ts` 的构造函数），如失分 = 权重 × (100 − 得分) ÷ 100；诊断表每行是不同的计分规则，得分、权重的公式列出各行的规则，点开一路到数据来源。`station_diagnose`、`score_simulate`、`score_compute` 把整张表登记为 `tb_…`（`tools/src/tool-tables.ts`），返回 `tableId`。
- **`sql_query`**：结果登记为 `sql_…`；`tools/src/sql-columns.ts` 解析 select 列表，表头显示这一列的表达式、每个字段出自哪张表、where 和 group by；CTE、子查询、`select *` 显示“复杂查询”和这一列的写法。
- **`render` 门禁**（`tools/src/render-columns.ts`）：库对象列按 trace 或站点逐行核对；整列取自工具结果写 `from`（`tb_…:列名`、`sql_…:列名`、结果 id），表头名和数值与工具卡一致时不写也能对上；模型自算的列必须写 `formula`，按显示精度逐行验算，算错或取不到值就退回，单元格留空时由 `render` 按公式算出；每列都取自同一个结果时可以不写行，照结果填上；写成文字的数照样核对，“低 100.0”这类写法退回；文字列标“模型撰写，非计算结果”。同一张表连续 3 次没通过，只给删列或改用工具结果两条出路。
- **正文里的 Markdown 表格**：表头点不开、数字没核对。人设和技能写明表格只放进 `render`；guards 在回合结束前（dsh `agent/turn-stopping`）检查最后一段正文，有 Markdown 表格就退回一次，让模型改成 `render` 表格或删掉。
- **`score_compute` 的 `rule: "总分"`**：全站总分、评级、评级分布、最低一级的名单、每站失分最多的两项。
- **点检**：`client-ui/scripts/screenshot-chat.mjs <输出目录> <url> --set=headers --lineage` 用真实模型跑 9 个流程，点开每张表的每个表头和下面每一项，输出 `<流程>-lineage.json` 和不可点、断链的清单；`--open=<会话标题>` 复查已有会话（窄屏先打开侧边栏、逐次展开其余会话）。窄屏（≤720px）把行改成堆叠卡片的提案卡和对账卡，列名在卡片上方排成一行，照样能点；点检脚本把 `data-column-heads` 当表头点。

## 减少多余调用和退回（第八轮）

真实对话里模型查得太多、`render` 反复退回。改法和验收见 `docs/next-optimization-plan.md` 第 15 节（合成数据：9 个流程工具调用 178 → 90 次，列检查退回 7 → 3 次，数据体检 43 → 2 次）。

- **体检**：`data_profile` 返回回复规则，体检卡就是答复，不再逐表复查；数据体检多一项“名单外站点”（日表里有、站点名单里没有的站点）。
- **工具表**：`score_simulate` 加本站前后对比表 `compareTableId` 和考核项前后表 `itemTableId`，受影响站点表带现行和改动后的总分、奖金；`station_diagnose` 加“与区域中位数差”；`score_compute` 加按排名区域的分档站数表 `bandTableId`（末行全市）。
- **`render` 少退回**：表头和工具表、本会话查询同名的列自动对上来源；`from` 写结果 id 就算引用了它的运行，留空时按站点补数；行用了工具字段名（`name`、`score`）时按顺序对到没值的列；照抄整表时文字列按同名列补 `from`；没写 `type` 的风险、假设组件和 `{ type: "evidence", tables: [...] }` 这类写法也收下。

## 自由查询少探查、正文数字少打回（第九轮）

改法和验收见 `docs/next-optimization-plan.md` 第 16 节（合成数据：自由查询工具调用 21 → 11 次，9 个流程合计 90 → 75 次；补上 Y4、Y5 后重跑的流程数字打回为 0）。

- **查询前不用再探查**：`catalog_list` 带每张表的列名（`fields`）；`data_profile` 返回本期站点名单的查询 `stationList.sql`，直接查日表时写成 `with` 子句再 join。
- **正文里能核实的数不打回**：分数线（分档线、评级线）、与方案计分规则相同的权重、与运行或本会话查询对得上的站数，`render` 改成占位符并标来源；库对象名称里的数字（2.1km以内单均配送时长）不算数据，由 `render` 列在输出的 `conclusion.names`。其余裸数字照旧打回。
- **列名写得稍有不同也能对上**：`from` 的列名在工具表里找不到时，表头里包含的最长列名唯一就对上它；`station_diagnose` 工具表加“全城中位数”。

## 可信的基线（第十轮）

验收改成多次运行、留出题、答对率和门禁错放，方法和结果见 `docs/next-optimization-plan.md` 第 17 节，明细在 `tests/eval/2026-10/results/`。以下都是合成数据（合成数仓上的真实 DeepSeek 对话），不是真实经营结果。

- **基线**：原有 9 道题各跑 5 次、留出 18 道题各跑 3 次，共 99 次对话，答对 28/45 和 31/54（按行判 25/45、30/54）；工具调用中位数 11 次和 21 次。pi 判分和 Claude 抽查一致 75/103（72.8%），低于 80%，要点全部改由 Claude 人工判。
- **门禁错放**：回放 99 个基线会话加 8 种扰动，“数字对不上来源”一类（改数、换行、换列、换站名、不带 trace 的结论数）修完后为 0；`from` 换成同表另一列、表头文字对不上新来源的 P5 还剩 13 次，门禁靠名字分不出。
- **修复后批次里又抓到五处错放**：表格行键和列名不同时按顺序填空列，失分进了“现行得分”（Z8g，行键先按名字对列，按 trace 找到的工具列表头要对得上）；结论数的 `text` 写成占位符 `{v}` 或别的数也放行，卡片显示的字没人核对（Z8h，`text` 要是 `v` 按显示精度写出来的一个数）；同一个月所有对话共用一个运行，门禁把别的对话诊断另一个站的工具表当来源，番禺007站的表里显示了白云033站的得分（Z8i，工具表和查询结果只在产生它的对话里可见，`tools/src/session-scope.ts`）。回放留出题会话又抓到两处：共有列每行都一样（站点难度都是 C）却拿来对行，数填到了错的站上（Z8j，共有列要让每行恰好对上一行）；两行考核项互换后得分格的 trace 仍是原来那项、按站取的方案单价互换、一行的站点 ID 和站名是两个站，都被放行（Z8k，`rowItemProblems`、`schemeList`、`rowStationProblems`）。每次都按“正确优先”修完后把受影响的流程重跑 5 次，每处都有回归用例。
- **结论数要写明出处**（`tools/src/conclusion-binding.ts`）：结论里标 computed、temporary 的数要带 trace，或 `from`（`sql_…:列名`、`tb_…:列名`）加 `row` 指到一个单元格，或写 `formula`（count、sum、avg、median、两数之比，count 可带条件）；只写 tag 的退回。不再按数值在各张表里找，免得改过的数碰巧等于别处的数而被放行。
- **引自方案的数按 ref 核对**（`tools/src/quoted-values.ts`）：标 quoted 又写了 ref 的数要是那个库对象里写着的数；表头是目标线、安全线时按同一行的站点难度核对。
- **评测脚本**（`scripts/eval/`）：`facts.mjs` 算关键事实，`score.mjs` 自动判数字（另有按行判），`judge.mjs` 交 pi 判要点，`report.mjs` 出中位数和范围（`--human` 读人工判分），`replay.mjs` 回放会话加扰动量错放（`--unbound-as-inferred` 让旧答复也能测）。
- **修复后重跑**（最终门禁，合成数据）：原有 9 题各 5 次，答对 32/45（基线 28/45），按行 27/45（基线 25/45），要点 145/165（基线 138/165）；受门禁修改影响的 6 道留出题各 5 次，答对 14/30（同 6 题基线 13/18），要点 100/120（基线 60/72，都是 83%），差距在 h12 漏写加权说明、h02 漏列豁免站，是答复内容的问题，留到下一轮。全部会话在最终门禁下回放，“数字对不上来源”的错放（P1–P4、P7、P8）为 0；P5（表头含义）还剩 2、23、14 次。体检、结算对账、h07 仍答不对，原因见第 17.1 节。

## 数据源页面：连接外部 PostgreSQL（第 18 节）

左侧栏“指标库”下面是“数据源”页面，用来连接外部数据库，作为数据分析的取数来源（只读）。第一版只支持 PostgreSQL。可以同时接入多个库，但有且只有一个主数据库：计算、诊断、模拟、体检、自由查询、映射建议，所有取数都只读主数据库。

- **运行时状态**（Phase 2.2）：产品使用中写的东西都放在 `$DSH_HOME/dsa/`（`DSA_STATE_DIR` 可改，Host 配置 `stateDir` 也可）：决策确认 `decisions/`、核对 `reviews/`、注释 `annotations/`、决策提案 `proposals/dp-*.json`、运行和对账 `runs/`、结算批次 `settlements/`、导出 `exports/`，页面或对话里保存的字段映射写到 `repo/<仓库内路径>`（读时优先这份，仓库里的映射文件不动），审计日志在 `dsa.db`（SQLite，`audit` 表按序追加，`schema_version` 记迁移；Remote `dsaLibrary.audit(target?, limit?)`）。所以用过之后 `git status` 仍然干净；只有应用决策提案会改 `data/library` 的库和决策表，这是库的版本变更，按库的流程提交。旧版本留在仓库里的状态用 `node scripts/dsa/migrate-state.mjs [--dry-run]` 迁走（同一期间的确认会合并，迁移本身记进审计日志；改过的已提交映射文件只复制，加 `--restore-tracked` 才恢复成提交版本）。
- **连接清单**存在本机 `$DSH_HOME/dsa/datasources.json`（权限 600，不进 git），里面不存密码。密码存进 dsh 凭据服务（`~/.dsh/.credentials.yaml` 的 `dsa-tools/datasource-<id>`）。页面只显示“已保存”，编辑时密码留空表示不改。
- **主库规则**：第一个加入的连接自动成为主库（启动参数源被明确设为主库时除外）；“设为主数据库”是唯一的切换方式；还有别的数据源时，主库不能删。启动参数 `DSA_DATASOURCE` 配的源在页面上显示为只读的“启动参数”数据源，也可以设为主库。主库连不上就直接报错，不回落到别的库或样例。
- **只读**：每次查询都在 `BEGIN READ ONLY` 事务里用游标取数，带语句超时和行数上限；危险的服务端函数（`pg_sleep`、`set_config`、`pg_read_file`、`dblink` 等）会被拒绝。页面提示要用只读账号。
- **方言**：`catalog_list`、`data_profile` 等目录类工具按数据源接口取表结构（PG 走 `information_schema`）；`sql_query` 的结果和工具描述写明主库方言，模型按 PostgreSQL 或 SQLite 写 SQL。
- **合成数据进 PG**：`node scripts/synthetic/to-postgres.mjs <warehouse.db>`（用 `PG*` 环境变量连库）把合成数仓导入 PG，用于测试和演示。
- **页面走查**：`DSA_PG='{"host":…,"port":…,"database":…,"user":…,"password":…,"schema":"public"}' node client-ui/scripts/screenshot-datasources.mjs <输出目录> <带 token 的 dsh web 地址> [--width=390] [--dark] [--audit]`（在 dsh 仓库目录运行）。走查完成新增、测试连接、保存、浏览表、设为主库、留空密码编辑、删除，最后恢复原状。密码只填进表单，不打印。
- **验收**（合成数据）：同一份合成数据放在 PG 和 SQLite 里，`score_compute` 算出的逐站得分、评级、奖惩完全一致。用真实 DeepSeek 在 PG 主库上跑了 3 个对话（低分站点、自由查询、数据体检），PG 的表扫描计数随之增加，自由查询的结果和直接查 PG 一致。结果见 `docs/next-optimization-plan.md` 第 18.1 节。

## 月度运营流程（阶段 I）

**不绑定期间。** 期间不再写死在代码里：golden 一期一份，`npm run golden -- --period 2026-11` 生成 `tests/library/golden-2026-11.json`（不带 `--period` 重写 `reference/` 下所有期间）；库测试遍历 `reference/` 下每个期间，测试名带期间（`指标库 深圳 2026-11 · 原文引用`）；`import-city.mjs`、`transfer.mjs`、`apply-decisions.mjs` 的 `--period` 默认取 `reference/` 下最新期间，`--base-period` 指定参照库的期间。

**新月份一条命令（I1）。** 新月份各城市的方案解析树放进 `reference/<期间>/` 后：

```sh
node scripts/library/new-month.mjs 2026-11 --dry-run   # 全部在临时副本里，真实仓库不变，只出报告
node scripts/library/new-month.mjs 2026-11             # 正式运行；--from <上月> --cities 广州,深圳 --force --json
```

依次做：① 生成 golden；② 每个城市比较上月与本月方案（`node tests/library/scheme-diff.mjs <城市> --from-period 2026-10 --to-period 2026-11`，年月和城市名遮盖，只剩真实改动）；③ 复制上月决策表为 `decisions/<期间>.json`：决策匹配的疑点 `original`、或补丁所改对象引用的原文在新方案里变了的，标 `review: "需重审"`，带 `reviewCities` 和 `reviewDiff`（差异片段），其余沿用，引擎口径整体沿用；④ 逐城市导入，参照同一城市的上月库，规则阈值变了时原文用例随新阈值重算，`note` 记着上月的输入和期望；⑤ 打印报告（每城市：测试、沿用/需重审的决策、新出现的疑点、方案差异）。`apply-decisions-core.mjs` 不应用标了需重审的决策，对应疑点保持 open，所以那个城市的库是 draft。重审完（改决策表并删掉标记，或应用提案，提案应用会自动去掉标记）再 `node scripts/library/apply-decisions.mjs <城市> --period 2026-11`。逻辑在 `scripts/library/new-month-core.mjs`。

**版本对比（I2）。** 指标库页 变更 → 版本对比：选两个版本（同一城市的两个月，或两个城市），“方案差异”列出对象和字段差异，“引擎影响”用同一批数据各跑一遍，逐站点列出总分、评级、净奖惩的前后变化，以及奖金包和合计。Remote `dsaLibrary.compare(fromVersionId, toVersionId, input?)`（`library-host/src/compare.ts`），不给 `input` 用样例城市（页面标明“样例数据”），运行结果存在 run store 里可复用，归档版本也能比。

**归档（I3）。** 新月份的库成为 current（导入时没有未解决疑点，或之后 `apply-decisions.mjs` / 提案应用让它变成 current）时，同一城市更早月份的库归档：`index.json` 的 `state: "archived"`，库的 `scheme.state` 同步，变更日志记一条（`origin: "system"`）。归档版本在页面上只读（不能提出异议、记录核对，Host 也拒绝对只剩归档库的期间提案和对归档版本记录核对；提案应用时跳过归档库），仍可计算、对比、查看；版本选择器把它们放在“历史”下。逻辑在 `scripts/library/lifecycle.mjs`。

**演练（验收）。** `tests/monthly/rehearsal.test.mjs` 在临时副本里造一个模拟的 2026-11（`tests/monthly/rehearsal-repo.mjs`：复制 2026-10 的解析树并换掉期间文字，再改 广州 A 级目标线 100→98、深圳 配送准时率 100 分锚点 96.04%→96.2%、广州 4.3 一句条款 `目标值*1.15`→`目标值*1.2`），跑 `new-month.mjs`，检查 golden、差异正好是这几处、只有 `duration-2.1km-direction` 标需重审、导入测试 0 失败、归档、对比的影响；真实的 `reference/` 和 `data/` 不动。

## client-ui 使用的扩展点

界面字号、间距、公共组件和文案遵守 `docs/ui-guidelines.md`。

| 界面 | dsh 扩展点 | 设计文档 |
|---|---|---|
| 工具行（15 个工具） | `tool.call.toolview`（按工具名 keyed） | §3.2 |
| 回合答案卡：体检卡、四段式回复、导入校验卡、版本差异卡、导出卡 | `ConversationNodeDefinition` + `conversation.chat.turnTail` | §6、§7、§8.7、§10、§12 |
| 计算过程卡 | 右侧栏页面类型 `sidebarRightTabs` + `sidebar.right.pane.tab` | §9.4、§10.2 |
| 指标库页面（总览 / 考核项（含“度量与映射”子页） / 审核队列 / 规则 / 变更 / 模板与用例，经 `remote.dsaLibrary` 取数），只放方案和指标说明 | 主面板 `main` + 左侧栏入口 `sidebar.panellist` | §4、§5、§6、§7 |
| 数据分析页面（考核结果 / 对账与回测 / 版本影响），算出来的数据都在这里 | 主面板 `main` + 左侧栏入口 `sidebar.panellist` | 计划 §19 |
| 方案版本与数据批次标签 | `conversation.session.header.actions` | §7、§8.7 |
| 六色数字标签 | 组件内，颜色派生自主题 alias token | §10.3 |

已完成的回合会把工具组折叠起来，所以答案卡不放在工具行里，而是由 Turn Definition 从持久化的 `tool/result.meta` 收集后渲染在回合末尾；会话回放能完整还原。

## 本地运行

一键准备：`scripts/dsh/setup-host.sh`（在本仓库旁边克隆并固定 dsh 版本、同步并构建全部 dsa 包、配置 web profile；可重复运行，改了 dsa 包后用 `--skip-core` 只重建 dsa 包），然后 `scripts/dsh/run.sh` 启动（默认走项目的 DeepSeek 中转 `https://dsh.19970128.xyz/v1`，模型 `auto/deepseek-v4.1-flash`，Key 放在环境变量 `DEEPSEEK_API_KEY` 或不进 git 的 `scripts/dsh/deepseek.env`，地址和模型可用 `DEEPSEEK_BASE_URL`、`DSA_MODEL` 覆盖；`DSA_SCRIPTED_LLM=1` 才用脚本化模型，只给自动化测试）。下面是脚本做的手工步骤：

```sh
# 1. 仓库根目录
pnpm install && pnpm run build

# 2. 构建 dsa 包（guards、skills 同 tools：tsc -b 后 tsdown）
#    library-host、tools 需要先加进 dsh 的 tsconfig.host.json 的 references，Typert 代码生成才会发现它们
(cd packages/dsa/fixtures && npx tsc -b && npx tsdown)
(cd packages/dsa/library-host && npx tsc -b) && npx tsx scripts/generate-typert.ts && (cd packages/dsa/library-host && npx tsdown)
(cd packages/dsa/tools && npx tsc -b && npx tsdown)
(cd packages/dsa/guards && npx tsc -b && npx tsdown)
(cd packages/dsa/skills && npx tsc -b && npx tsdown)
(cd packages/dsa/mock-tools && npx tsdown)
(cd packages/dsa/client-ui && npx tsc -b && npx tsdown --config-loader native)

# 3. 首次运行 web profile，生成 $DSH_HOME/profiles/web，然后 Ctrl+C
pnpm dsh web --no-open

# 4. 在 $DSH_HOME/profiles/web/package.json 的 dsh.profile.bundles 末尾加上 "@dsa/bundle"，
#    并把这些包链接进该 profile 的 node_modules/@dsa/
#    （bundle、library-host、tools、guards、skills、client-ui、mock-tools、fixtures）

# 5. 启动；dsa 包是拷贝而不是链接时，用 DSA_LIBRARY_ROOT（或插件配置 libraryRoot）指向本仓库的 data/library
DSA_LIBRARY_ROOT=/path/to/dsh-data-view/data/library pnpm dsh web
```

测试：`npm test`（先 `npm install`；PostgreSQL 测试读 `DSA_TEST_PG`（这个账号当管理员，要有 CREATEROLE；只读账号由测试现建、随机密码、跑完删掉），没有就在本机临时建库，再没有就跳过，`DSA_REQUIRE_PG=1` 时不许跳过）。CI（`.github/workflows/test.yml`）带 PostgreSQL 16 服务跑同一套测试；需要编译后 `library-host` 的 Remote 测试在 CI 里没有宿主产物，会跳过并写明原因，本地跑过 `scripts/dsh/setup-host.sh --skip-core` 后照常执行（`DSA_REQUIRE_HOST=1` 时不许跳过，宿主位置用 `DSH_DIR` 指定，默认本仓库旁边的 `deepseek-harness`）。测试只读已提交的库：页面写的确认记录、核对记录、注释、提案不进测试用的副本。

模型请求出错时 dsh 的 `llm-retry` 会重试：`bundle/cordis.patch.yml` 给 `llm-deepseek` 配了 `retryPolicy`，在 dsh 默认的瞬时错误之外加上 `MALFORMED_RESPONSE`（流里的工具参数不是合法 JSON），最多 5 次。

不想消耗模型额度时，运行 `node packages/dsa/demo/scripted-llm.mjs 8790`，再用 `DEEPSEEK_BASE_URL=http://127.0.0.1:8790/v1 DEEPSEEK_API_KEY=mock pnpm dsh web` 启动：这个脚本化 Messages 服务按固定剧本发起工具调用（提示词含“导入”“对比”“准时率”“导出”时分别走对应剧本（导出若对话里还没有计算结果 id，会先 `metric_compute`、`score_compute`，再 `export_excel`，不再使用样例结果 id）；含“不该再扣虚假单”走决策反馈剧本：decision_get → decision_propose，卡片上点确认后发来“确认应用决策提案 dp-…”，再走 decision_apply；含“导入上海”走导入剧本：加载技能 scheme-import → scheme_import 预演 → 总结审核报告；含“公式改成”走门禁剧本：metric_update 改公式被拒绝；含“为什么丢分”或“怎么升级”走站点诊断剧本：加载技能 station-diagnose → station_diagnose（广州样例城市非最高级站 G07）→ score_simulate（nextGrade 为复合严重超时率）→ 中文总结并标明样例数据），原型截图就是这样生成的。

## 已知限制

- 指标库页面不直接改库：审核队列的“提出异议”生成决策修改提案，变更 → 提案 里确认或驳回；确认先尝试 Remote `applyProposal`（需要对话回合内的 dsh 审批），没有打开的回合就把“确认应用决策提案 dp-…”发进对话，由助手调用 `decision_apply`，dsh 弹出审批。
- 页面截图：`node client-ui/scripts/screenshot-library.mjs <输出目录> <带 token 的 dsh web 地址> [--width=390] [--dark] [--cities=广州,深圳] [--audit]`（在 dsh 仓库目录运行，以便解析 playwright）。
- 端到端：`node client-ui/scripts/e2e-flow.mjs <输出目录> <带 token 的 dsh web 地址>`，在 dsh web 里走“导入 → 确认（真的经审批应用一条提案，会跑库校验 `tests/library`，约 1 秒）→ 计算 → 查看计算过程（刷新后仍在）→ 导出”，每步截图；结束时把 `data/library` 恢复到 HEAD，删掉演示产生的提案、核对和运行文件（`--keep` 保留）。需要先 `scripts/dsh/run.sh`。
- 取数来源：数据源页面的主数据库优先，其次是启动参数 `DSA_DATASOURCE`；两者都没有时，`metric_compute`、`score_compute`、`station_diagnose` 用样例城市（`engine/fixtures/sample-city.json`），所有数字都标假设；接上合成数仓时标“合成数据”。页面第一版只支持 PostgreSQL，新库要先建字段映射：在“度量与映射”页面编辑并保存，或在对话里按 `mapping_propose` → `/mapping-verify` → `mapping_save` 建。`render` 和 `export_excel` 不再回落到固定样例：没有结果 id、也没有带 run 的 trace（或 `runId`）时返回错误，要求先计算。
- 根作用域（指标库页）与会话作用域（工具卡）共用同一个 store 实例，用两个 handle 规避“一个 handle 一个作用域”的限制，属于原型做法。
- 抽样估算（紫）和推断值（橙）在主题里没有对应 alias，用相邻状态色混合得到。
