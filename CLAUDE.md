# 项目约定

## 沟通

- 始终用中文回复用户，包括结果汇报、提问和总结。代码、命令、文件路径、标识符保持原样。

## 提交

- 每次任务完成后直接提交并推送到当前分支，不需要先询问。
- 提交前运行 `npm test`，必须 0 失败。
- 新会话先跑 `npm install`（postgres 测试要 `pg` 包）和 `scripts/dsh/setup-host.sh --skip-core`（宿主测试用编译后的 `library-host`，产物过期会失败）。

## 数据

- 用户提供不了真实数据（数据库、政策数据、官方结算结果），不要再向用户索要或询问真实数据。
- 需要数据时自己生成合成测试数据（`scripts/synthetic/`），用它持续测试和完善；合成数据得出的结果一律标明“合成数据”。

## 对话模型

- 所有问答和对话流程（演示、截图、验收）都用真实 DeepSeek 模型对话完成，不许用剧本模型模拟。不用 DeepSeek 官方 API，统一走项目中转：地址 `https://dsh.19970128.xyz/v1`，模型 `auto/deepseek-v4.1-flash`（DeepSeek-V4.1-Flash）。`scripts/dsh/run.sh` 默认用这个地址和模型（模型 id 写在 `bundle/cordis.patch.yml`），`DEEPSEEK_BASE_URL`、`DSA_MODEL` 可覆盖；Key 从环境变量 `DEEPSEEK_API_KEY` 或本机不进 git 的 `scripts/dsh/deepseek.env` 读，不写进仓库，没有 Key 就报错退出，不会退回剧本。
- `demo/scripted-llm.mjs` 只给需要固定结果的自动化测试用（`DSA_SCRIPTED_LLM=1`），不拿它的输出当产品效果。
- 真实对话的回复达不到期望时，问题在提示词、技能说明、工具描述或卡片设计，去改这些，不改剧本、不换模型。

## 指标库工作

- 抽取或修改城市指标库时，遵守 `docs/library-extraction-guide.md`，用 `tests/library/` 的测试和审核工具验收。
- 疑点的代确认决策写在 `data/library/decisions/<period>.json`，用 `node scripts/library/apply-decisions.mjs <城市>` 应用。修正决策时改决策表，不要直接手改库。
- 下一阶段计划见 `docs/next-optimization-plan.md`。

## 辅助工具 pi

- 用 pi 作为辅助执行工具，减少 Claude 额度消耗。pi 和 dsh 走同一个中转和 Key，不登录 xAI；按岗位分配模型（前端 Gemini 3.8 Flash，后端 / 测试 / 数据 / 评测 Grok 4.6 并由 DeepSeek V4.1 Flash 轮换做 A/B，方案分析 / 对话设计 / 文档 DeepSeek），推理档位 `high`。模型在中转上的路径写在 `scripts/pi/models.json` 和 `roles.json`（Grok、Gemini 是 `los-angeles/...`，旧的 `remote-magpie/...` 已失效），中转换路径时按 `docs/pi-assistant.md` 第 7 节改。一律用 `node scripts/pi/run.mjs <岗位> "<任务卡>"` 调用；岗位表、任务卡格式、验收、A/B 和停用规则遵守 `docs/pi-assistant.md`。
- pi 的产出必须经 Claude 验收才能进入仓库；提交、推送和对用户的汇报由 Claude 负责。
- 本文件“完成后直接提交并推送”的约定不适用于 pi：`run.mjs` 不让 pi 加载本文件，并在固定约束（`scripts/pi/prompts/common.md`）里写明不得提交或推送。
