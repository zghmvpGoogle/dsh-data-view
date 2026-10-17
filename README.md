# dsa — 数据分析师工作平台（前端原型）

基于 DeepSeek Harness（dsh）二次开发的前端原型。全部能力以独立插件挂到 dsh 文档化的扩展点上，不修改 dsh 核心代码。指标库已接入：`library-host` 读取 `data/library` 下的真实库（目前广州、深圳），查询类工具和指标库页面都读它。计算引擎 `@dsa/engine` 已完成（样例城市可算），取数尚未接入，所以计算类和取数类工具仍由 `mock-tools` 返回固定样例。质量门禁 `@dsa/guards` 拦截绕过确认流程的调用，内置技能 `@dsa/skills` 把导入、疑点处理、映射验证等流程交给助手，`scheme_import` 一条命令导入一个城市。

## 包

| 包 | 对应设计文档 | 作用 |
|---|---|---|
| `bundle` (`@dsa/bundle`) | dsa-bundle | profile 层：叠加在 `dsh-base`、`dsh-web-app` 之上，插入下面两个插件并改写 persona |
| `library-host` (`@dsa/library-host`) | — | Host 插件：加载 `data/library`（索引、库、决策表、映射），文件变化时热加载；Typert Remote `dsaLibrary`：`list`、`get`、`object`、`issues`、`decisions`、`source`、`mappings`，以及决策提案的 `proposals`、`createProposal`、`applyProposal(id, sessionId)`、`rejectProposal(id, reason)`。提案的校验、影响计算、应用与回退在 `src/proposals.ts`，从数据仓库加载 `scripts/library/apply-decisions-core.mjs` 和 `engine/`（仓库根目录默认是库根目录上两级，插件配置 `repoRoot` 可改） |
| `tools` (`@dsa/tools`) | §3.2 工具 | 读真实库的查询工具：`metric_search`、`metric_get`、`metric_lineage`、`scheme_diff`，结果带 `provisional` 和 `decisionKeys`；决策反馈闭环：`decision_get`（查决策和依赖）、`decision_propose`（提案，干跑校验并算影响）、`decision_apply`（应用，`tools/pre-execute` 返回 `ask`，由 dsh 审批）；`tools/post-execute` 检查 `render`：结论用到带暂定决策的对象而假设里没有列出决策 key 时打回；`scheme_import`：导入一个城市（预演 / 写入，见下节） |
| `guards` (`@dsa/guards`) | 计划 D1 | 质量门禁，纯检查函数在 `src/checks.ts`，`src/index.ts` 只接线（见下节“质量门禁”） |
| `skills` (`@dsa/skills`) | 计划 D2 | 随包提供 8 个技能，`ctx.skills.registerProvider` 注册，用户用 `/<id>` 调用（见下节“内置技能”） |
| `client-ui` (`@dsa/client-ui`) | dsa-ui | Web 端全部界面（见下表） |
| `mock-tools` (`@dsa/mock-tools`) | §3.2 工具 | 还没有真实实现的模型工具的 mock（`metric_update`、`metric_compute`、`score_compute`、`render` 等）；已由 `@dsa/tools` 实现的工具（`REAL` 列表）不注册 |
| `fixtures` (`@dsa/fixtures`) | — | 样例数据与 meta 类型：17 个考核项、8 个疑点、186 个站点、溯源记录 |

## 质量门禁（`@dsa/guards`）

每条门禁的检查是 `guards/src/checks.ts` 里的纯函数，`guards/src/index.ts` 把它们接到 dsh 文档化的扩展点。每条都有“被拦截”和“放行”测试（`tests/guards/`）。

| 门禁 | 接线 | 行为 |
|---|---|---|
| `metric_update` 改口径字段 | `ctx.tools.guard`（单调，后面的监听器不能改回放行） | 公式、定义、过滤条件、范围、目标、锚点、权重、方向等字段一律拒绝，提示改走 `decision_get` → `decision_propose` → `decision_apply`；`aliases`、`notes` 等放行；不认识的字段按口径处理 |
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
| `/mapping-verify` | 映射验证 | 度量映射到字段，逐条口径条件对应、抽样 20 行、`verification` 记录 |
| `/reconcile` | 对账 | 与官方结算逐站比对，差异归因到映射、规则、覆盖、数据批次 |
| `/metric-change` | 口径变更 | 改公式、过滤条件、目标等：选对路径，写正确的修改操作 |
| `/daily-analysis` | 日常分析 | 体检 → 口径 → 计算 → 四段式回复，数字必须有来源 |
| `/decision-feedback` | 决策反馈 | 用户对代确认的口径有异议：定位、提案、确认、应用、回归 |
| `/monthly-migration` | 月度迁移 | 新月份方案到达：对比、迁移决策表、重审变化的条款 |

内容取自抽取指南（规则和两轮审核记录）、决策与提案流程、引擎解读和实施计划，写明实际用到的工具和脚本。`tests/skills/` 检查每个技能能解析、名字与目录一致、引用的工具、脚本、文件和决策 key 都存在，且不含模型名称。

## 导入一个城市

```sh
node scripts/library/import-city.mjs 上海 --dry-run   # 只出审核报告
node scripts/library/import-city.mjs 上海             # 报告里测试 0 失败才写入
```

在助手里是工具 `scheme_import`（`city`、`period`、`base` 默认广州、`dryRun` 默认 true）。两者共用 `scripts/library/import-city-core.mjs`：在仓库的临时副本里依次做迁移（`transfer.mjs`）→ 应用决策表（`apply-decisions-core.mjs`）→ 跑该城市的库测试 → 出审核报告（测试数、与参照城市的差异表、匹配不到的决策、新出现的未解决疑点、低置信度对象、迁移待办）。只有不是 dryRun、测试 0 失败、并得到审批（工具里是 `ctx.approval`，命令行里运行本身就是批准）才写 `data/library/<期间>/<城市>/`，登记 `index.json`（有未解决疑点为 `draft`，否则 `current`），删除 `tests/library/known-issues.mjs` 里该城市的 `coverage:` 条目。已有库的城市不能覆盖重导。

## client-ui 使用的扩展点

| 界面 | dsh 扩展点 | 设计文档 |
|---|---|---|
| 工具行（15 个工具） | `tool.call.toolview`（按工具名 keyed） | §3.2 |
| 回合答案卡：体检卡、四段式回复、导入校验卡、版本差异卡、导出卡 | `ConversationNodeDefinition` + `conversation.chat.turnTail` | §6、§7、§8.7、§10、§12 |
| 计算过程卡 | 右侧栏页面类型 `sidebarRightTabs` + `sidebar.right.pane.tab` | §9.4、§10.2 |
| 指标库页面（总览 / 考核项 / 审核队列 / 度量与映射 / 规则 / 变更 / 模板与用例，经 `remote.dsaLibrary` 取数） | 主面板 `main` + 左侧栏入口 `sidebar.panellist` | §4、§5、§6、§7 |
| 方案版本与数据批次标签 | `conversation.session.header.actions` | §7、§8.7 |
| 六色数字标签 | 组件内，颜色派生自主题 alias token | §10.3 |

已完成的回合会把工具组折叠起来，所以答案卡不放在工具行里，而是由 Turn Definition 从持久化的 `tool/result.meta` 收集后渲染在回合末尾；会话回放能完整还原。

## 本地运行

一键准备：`scripts/dsh/setup-host.sh`（在本仓库旁边克隆并固定 dsh 版本、同步并构建全部 dsa 包、配置 web profile；可重复运行，改了 dsa 包后用 `--skip-core` 只重建 dsa 包），然后 `scripts/dsh/run.sh` 启动（没有 `DEEPSEEK_API_KEY` 时自动用脚本化模型）。下面是脚本做的手工步骤：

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

不想消耗模型额度时，运行 `node packages/dsa/demo/scripted-llm.mjs 8790`，再用 `DEEPSEEK_BASE_URL=http://127.0.0.1:8790/v1 DEEPSEEK_API_KEY=mock pnpm dsh web` 启动：这个脚本化 Messages 服务按固定剧本发起工具调用（提示词含“导入”“对比”“准时率”“导出”时分别走对应剧本；含“不该再扣虚假单”走决策反馈剧本：decision_get → decision_propose，卡片上点确认后发来“确认应用决策提案 dp-…”，再走 decision_apply；含“导入上海”走导入剧本：加载技能 scheme-import → scheme_import 预演 → 总结审核报告；含“公式改成”走门禁剧本：metric_update 改公式被拒绝），原型截图就是这样生成的。

## 已知限制

- 指标库页面不直接改库：审核队列的“提出异议”生成决策修改提案，变更 → 提案 里确认或驳回；确认先尝试 Remote `applyProposal`（需要对话回合内的 dsh 审批），没有打开的回合就把“确认应用决策提案 dp-…”发进对话，由助手调用 `decision_apply`，dsh 弹出审批。
- 页面截图：`node client-ui/scripts/screenshot-library.mjs <输出目录> <带 token 的 dsh web 地址>`（在 dsh 仓库目录运行，以便解析 playwright）。
- 计算过程卡的数据随 `render` 结果的 meta 传入右侧栏参数；刷新后已打开的标签页会显示空状态。正式实现应按 trace_id 向 Host 查询。
- 根作用域（指标库页）与会话作用域（工具卡）共用同一个 store 实例，用两个 handle 规避“一个 handle 一个作用域”的限制，属于原型做法。
- 抽样估算（紫）和推断值（橙）在主题里没有对应 alias，用相邻状态色混合得到。
