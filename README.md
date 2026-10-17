# dsa — 数据分析师工作平台（前端原型）

基于 DeepSeek Harness（dsh）二次开发的前端原型。全部能力以独立插件挂到 dsh 文档化的扩展点上，不修改 dsh 核心代码。指标库已接入：`library-host` 读取 `data/library` 下的真实库（目前广州、深圳），查询类工具和指标库页面都读它。计算引擎 `@dsa/engine` 已完成（样例城市可算），取数尚未接入，所以计算类和取数类工具仍由 `mock-tools` 返回固定样例。

## 包

| 包 | 对应设计文档 | 作用 |
|---|---|---|
| `bundle` (`@dsa/bundle`) | dsa-bundle | profile 层：叠加在 `dsh-base`、`dsh-web-app` 之上，插入下面两个插件并改写 persona |
| `library-host` (`@dsa/library-host`) | — | Host 插件：加载 `data/library`（索引、库、决策表、映射），文件变化时热加载；Typert Remote `dsaLibrary`：`list`、`get`、`object`、`issues`、`decisions`、`source`、`mappings`，以及决策提案的 `proposals`、`createProposal`、`applyProposal(id, sessionId)`、`rejectProposal(id, reason)`。提案的校验、影响计算、应用与回退在 `src/proposals.ts`，从数据仓库加载 `scripts/library/apply-decisions-core.mjs` 和 `engine/`（仓库根目录默认是库根目录上两级，插件配置 `repoRoot` 可改） |
| `tools` (`@dsa/tools`) | §3.2 工具 | 读真实库的查询工具：`metric_search`、`metric_get`、`metric_lineage`、`scheme_diff`，结果带 `provisional` 和 `decisionKeys`；决策反馈闭环：`decision_get`（查决策和依赖）、`decision_propose`（提案，干跑校验并算影响）、`decision_apply`（应用，`tools/pre-execute` 返回 `ask`，由 dsh 审批）；`tools/post-execute` 检查 `render`：结论用到带暂定决策的对象而假设里没有列出决策 key 时打回 |
| `client-ui` (`@dsa/client-ui`) | dsa-ui | Web 端全部界面（见下表） |
| `mock-tools` (`@dsa/mock-tools`) | §3.2 工具 | 还没有真实实现的模型工具的 mock；已由 `@dsa/tools` 实现的工具（`REAL` 列表）不注册 |
| `fixtures` (`@dsa/fixtures`) | — | 样例数据与 meta 类型：17 个考核项、8 个疑点、186 个站点、溯源记录 |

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

# 2. 构建 dsa 包
#    library-host、tools 需要先加进 dsh 的 tsconfig.host.json 的 references，Typert 代码生成才会发现它们
(cd packages/dsa/fixtures && npx tsc -b && npx tsdown)
(cd packages/dsa/library-host && npx tsc -b) && npx tsx scripts/generate-typert.ts && (cd packages/dsa/library-host && npx tsdown)
(cd packages/dsa/tools && npx tsc -b && npx tsdown)
(cd packages/dsa/mock-tools && npx tsdown)
(cd packages/dsa/client-ui && npx tsc -b && npx tsdown --config-loader native)

# 3. 首次运行 web profile，生成 $DSH_HOME/profiles/web，然后 Ctrl+C
pnpm dsh web --no-open

# 4. 在 $DSH_HOME/profiles/web/package.json 的 dsh.profile.bundles 末尾加上 "@dsa/bundle"，
#    并把六个包链接进该 profile 的 node_modules/@dsa/
#    （bundle、library-host、tools、client-ui、mock-tools、fixtures）

# 5. 启动；dsa 包是拷贝而不是链接时，用 DSA_LIBRARY_ROOT（或插件配置 libraryRoot）指向本仓库的 data/library
DSA_LIBRARY_ROOT=/path/to/dsh-data-view/data/library pnpm dsh web
```

不想消耗模型额度时，运行 `node packages/dsa/demo/scripted-llm.mjs 8790`，再用 `DEEPSEEK_BASE_URL=http://127.0.0.1:8790/v1 DEEPSEEK_API_KEY=mock pnpm dsh web` 启动：这个脚本化 Messages 服务按固定剧本发起工具调用（提示词含“导入”“对比”“准时率”“导出”时分别走对应剧本；含“不该再扣虚假单”走决策反馈剧本：decision_get → decision_propose，卡片上点确认后发来“确认应用决策提案 dp-…”，再走 decision_apply），原型截图就是这样生成的。

## 已知限制

- 指标库页面不直接改库：审核队列的“提出异议”生成决策修改提案，变更 → 提案 里确认或驳回；确认先尝试 Remote `applyProposal`（需要对话回合内的 dsh 审批），没有打开的回合就把“确认应用决策提案 dp-…”发进对话，由助手调用 `decision_apply`，dsh 弹出审批。
- 页面截图：`node client-ui/scripts/screenshot-library.mjs <输出目录> <带 token 的 dsh web 地址>`（在 dsh 仓库目录运行，以便解析 playwright）。
- 计算过程卡的数据随 `render` 结果的 meta 传入右侧栏参数；刷新后已打开的标签页会显示空状态。正式实现应按 trace_id 向 Host 查询。
- 根作用域（指标库页）与会话作用域（工具卡）共用同一个 store 实例，用两个 handle 规避“一个 handle 一个作用域”的限制，属于原型做法。
- 抽样估算（紫）和推断值（橙）在主题里没有对应 alias，用相邻状态色混合得到。
