# 项目约定

## 沟通

- 始终用中文回复用户，包括结果汇报、提问和总结。代码、命令、文件路径、标识符保持原样。

## 提交

- 每次任务完成后直接提交并推送到当前分支，不需要先询问。
- 提交前运行 `npm test`，必须 0 失败。

## 数据

- 用户提供不了真实数据（数据库、政策数据、官方结算结果），不要再向用户索要或询问真实数据。
- 需要数据时自己生成合成测试数据（`scripts/synthetic/`），用它持续测试和完善；合成数据得出的结果一律标明“合成数据”。

## 指标库工作

- 抽取或修改城市指标库时，遵守 `docs/library-extraction-guide.md`，用 `tests/library/` 的测试和审核工具验收。
- 疑点的代确认决策写在 `data/library/decisions/<period>.json`，用 `node scripts/library/apply-decisions.mjs <城市>` 应用。修正决策时改决策表，不要直接手改库。
- 下一阶段计划见 `docs/next-optimization-plan.md`。

## 辅助工具 pi

- 用 pi（xAI `grok-4.7`，`xhigh`）作为辅助执行工具，减少 Claude 额度消耗。什么时候用、怎么调用、怎么验收、何时停止委托，遵守 `docs/pi-assistant.md`。
- pi 的产出必须经 Claude 验收才能进入仓库；提交、推送和对用户的汇报由 Claude 负责。
- 本文件“完成后直接提交并推送”的约定不适用于 pi，交给 pi 的任务说明里要写明不得提交或推送。
