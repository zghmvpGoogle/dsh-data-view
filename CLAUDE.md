# 项目约定

## 沟通

- 始终用中文回复用户，包括结果汇报、提问和总结。代码、命令、文件路径、标识符保持原样。

## 提交

- 每次任务完成后直接提交并推送到当前分支，不需要先询问。
- 提交前运行 `npm test`，必须 0 失败。
- 新会话先跑 `npm install`（postgres 测试要 `pg` 包）和 `scripts/dsh/setup-host.sh --skip-core`（宿主测试用编译后的 `library-host`，产物过期会失败）。

## 数据

- 2026-11-03 起已接入真实数据：数据源页面里的主数据库（`$DSH_HOME/dsa/datasources.json`，字段映射在 `$DSH_HOME/dsa/repo/data/library/mappings/`）。演示、截图、验收和效果评估一律用真实数据，由 Claude 验收。
- 真实数据和由它算出的结果不写进仓库，不贴进 Grok 的任务卡，也不让 Grok 去连真实库（Grok 会把内容发到 xAI）；Grok 的任务只用代码和合成数据，用真实数据验收的是 Claude。
- 合成数据（`scripts/synthetic/`）只留给 `npm test` 这类需要固定结果的自动化测试；合成数据得出的结果一律标明“合成数据”。

## 对话模型

- 所有问答和对话流程（演示、截图、验收）都用真实 DeepSeek 模型对话完成，不许用剧本模型模拟。不用 DeepSeek 官方 API，统一走项目中转：地址 `https://dsh.19970128.xyz/v1`，模型 `auto/deepseek-v4.1-flash`（DeepSeek-V4.1-Flash）。`scripts/dsh/run.sh` 默认用这个地址和模型（模型 id 写在 `bundle/cordis.patch.yml`），`DEEPSEEK_BASE_URL`、`DSA_MODEL` 可覆盖；Key 从环境变量 `DEEPSEEK_API_KEY` 或本机不进 git 的 `scripts/dsh/deepseek.env` 读，不写进仓库，没有 Key 就报错退出，不会退回剧本。
- `demo/scripted-llm.mjs` 只给需要固定结果的自动化测试用（`DSA_SCRIPTED_LLM=1`），不拿它的输出当产品效果。
- 真实对话的回复达不到期望时，问题在提示词、技能说明、工具描述或卡片设计，去改这些，不改剧本、不换模型。

## 当前目标

- 当前首要目标是 `docs/foundation-plan.md`（基础加固：真实数据、数据展示、一致性、交互；2026-11-04 定稿）：新工作先对照它的范围和“不做”一节，按 F0–F5 推进，完成一项就更新它第 9 节的执行状态。取数层和真实库映射以 `docs/next-optimization-plan.md` 第 26 节为准；历史计划和执行记录见 `docs/next-optimization-plan.md`。
- 2026-11-05 起：F3.1 收尾后接着做 `docs/tree-library-plan.md`（考核内容全部由模型从方案文件生成，代码里不写任何考核内容；约 6 周，2026-11-05 用户确认），F6、F7 顺延。方案解析文件每月提供，放 `reference/<期间>/`，不做 PDF 解析。

## 指标库工作

- 抽取或修改城市指标库时，遵守 `docs/library-extraction-guide.md`，用 `tests/library/` 的测试和审核工具验收。
- 疑点的代确认决策写在 `data/library/decisions/<period>.json`，用 `node scripts/library/apply-decisions.mjs <城市>` 应用。修正决策时改决策表，不要直接手改库。

## 子代理 Grok Build

- 制定计划由 Claude 全权负责（需求、方案、接口、拆分、验收标准），不交给 Grok；计划定好后，执行的大部分交给 Grok，Claude 负责分派、验收和提交。
- 用 Grok Build 插件（`grok-build:grok-delegate` 子代理）分担工作，减少 Claude 额度消耗；不再用 pi 分派任务（`scripts/pi/` 只留给 `scripts/eval/judge.mjs` 判分）。本地运行 dsh 不需要装 pi。
- 编码任务用 `Agent` 工具调用 `subagent_type: "grok-build:grok-delegate"`，并开 `isolation: "worktree"`；审查和方案挑战直接跑插件的 `grok-bridge.mjs review` / `critique`。准备、任务卡格式、不委托的情况、验收、记录和停用规则遵守 `docs/grok-assistant.md`。
- Grok 的产出必须经 Claude 验收才能进入仓库；提交、推送和对用户的汇报由 Claude 负责。
- 本文件“完成后直接提交并推送”的约定不适用于 Grok：Grok 能读到本文件，所以每张任务卡都要写明不得提交或推送。
