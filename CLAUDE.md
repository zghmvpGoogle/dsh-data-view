# 项目约定

## 沟通

- 始终用中文回复用户，包括结果汇报、提问和总结。代码、命令、文件路径、标识符保持原样。

## 提交

- 每次任务完成后直接提交并推送到当前分支，不需要先询问。
- 提交前运行 `npm test`，必须 0 失败。

## 指标库工作

- 抽取或修改城市指标库时，遵守 `docs/library-extraction-guide.md`，用 `tests/library/` 的测试和审核工具验收。
- 疑点的代确认决策写在 `data/library/decisions/<period>.json`，用 `node scripts/library/apply-decisions.mjs <城市>` 应用。修正决策时改决策表，不要直接手改库。
- 下一阶段计划见 `docs/next-optimization-plan.md`。
