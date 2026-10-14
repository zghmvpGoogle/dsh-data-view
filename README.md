# dsa — 数据分析师工作平台（前端原型）

基于 DeepSeek Harness（dsh）二次开发的前端原型。全部能力以独立插件挂到 dsh 文档化的扩展点上，不修改 dsh 核心代码。后端核心功能（指标库存储、公式编译、计算引擎、溯源账本）尚未实现：工具由 `mock-tools` 返回广州 2026-10 方案的固定样例。

## 包

| 包 | 对应设计文档 | 作用 |
|---|---|---|
| `bundle` (`@dsa/bundle`) | dsa-bundle | profile 层：叠加在 `dsh-base`、`dsh-web-app` 之上，插入下面两个插件并改写 persona |
| `client-ui` (`@dsa/client-ui`) | dsa-ui | Web 端全部界面（见下表） |
| `mock-tools` (`@dsa/mock-tools`) | §3.2 工具 | 15 个模型工具的同名 mock：返回给模型的精简值 + 写入 `tool/result.meta` 的展示数据 |
| `fixtures` (`@dsa/fixtures`) | — | 样例数据与 meta 类型：17 个考核项、8 个疑点、186 个站点、溯源记录 |

## client-ui 使用的扩展点

| 界面 | dsh 扩展点 | 设计文档 |
|---|---|---|
| 工具行（15 个工具） | `tool.call.toolview`（按工具名 keyed） | §3.2 |
| 回合答案卡：体检卡、四段式回复、导入校验卡、版本差异卡、导出卡 | `ConversationNodeDefinition` + `conversation.chat.turnTail` | §6、§7、§8.7、§10、§12 |
| 计算过程卡 | 右侧栏页面类型 `sidebarRightTabs` + `sidebar.right.pane.tab` | §9.4、§10.2 |
| 指标库页面（指标 / 待确认 / 情景覆盖 / 计分模板 / 修改日志 / 版本对比） | 主面板 `main` + 左侧栏入口 `sidebar.panellist` | §4、§5、§6、§7 |
| 方案版本与数据批次标签 | `conversation.session.header.actions` | §7、§8.7 |
| 六色数字标签 | 组件内，颜色派生自主题 alias token | §10.3 |

已完成的回合会把工具组折叠起来，所以答案卡不放在工具行里，而是由 Turn Definition 从持久化的 `tool/result.meta` 收集后渲染在回合末尾；会话回放能完整还原。

## 本地运行

```sh
# 1. 仓库根目录
pnpm install && pnpm run build

# 2. 构建 dsa 包
(cd packages/dsa/fixtures && npx tsc -b && npx tsdown)
(cd packages/dsa/mock-tools && npx tsdown)
(cd packages/dsa/client-ui && npx tsc -b && npx tsdown --config-loader native)

# 3. 首次运行 web profile，生成 $DSH_HOME/profiles/web，然后 Ctrl+C
pnpm dsh web --no-open

# 4. 在 $DSH_HOME/profiles/web/package.json 的 dsh.profile.bundles 末尾加上 "@dsa/bundle"，
#    并把四个包链接进该 profile 的 node_modules/@dsa/
#    （bundle、client-ui、mock-tools、fixtures）

# 5. 启动；用真实 DeepSeek key 时模型会自己调用这些 mock 工具
pnpm dsh web
```

不想消耗模型额度时，运行 `node packages/dsa/demo/scripted-llm.mjs 8790`，再用 `DEEPSEEK_BASE_URL=http://127.0.0.1:8790/v1 DEEPSEEK_API_KEY=mock pnpm dsh web` 启动：这个脚本化 Messages 服务按固定剧本发起工具调用（提示词含“导入”“对比”“准时率”“导出”时分别走对应剧本），原型截图就是这样生成的。

## 已知限制

- 指标库页面、待确认处理、确认映射等交互只改浏览器内的 store，不写回 Host；正式实现应通过 `metric_update` 和修改日志。
- 计算过程卡的数据随 `render` 结果的 meta 传入右侧栏参数；刷新后已打开的标签页会显示空状态。正式实现应按 trace_id 向 Host 查询。
- 根作用域（指标库页）与会话作用域（工具卡）共用同一个 store 实例，用两个 handle 规避“一个 handle 一个作用域”的限制，属于原型做法。
- 抽样估算（紫）和推断值（橙）在主题里没有对应 alias，用相邻状态色混合得到。
