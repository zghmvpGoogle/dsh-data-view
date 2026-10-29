---
name: issue-triage
description: 疑点处理：处理指标库里的校验疑点（open 疑点、匹配不到的疑点、锁定的规则），按“代确认”流程写决策表。用户问“这个疑点怎么办”“#N 怎么处理”“有哪些待确认项”时先加载。
---

# 疑点处理

疑点是抽取时发现的原文矛盾、歧义和缺失。用户已授权助手按自己对原文的理解代为确认，做法固定：决策写进决策表，由脚本应用，库里留下“暂定”痕迹，错了由后续反馈发现再改。

决策的审核状态有三种：置信度 ≥ 0.8 的“自动通过”，用户在审核队列点了确认的“已确认”，其余是“待审”。引擎解读（`decision_get` 里 kind 为 interpretation）不是疑点决策，不算代确认。说状态照 `decision_get` 每条结果的 `review.label` 说，自动通过不要说成已确认；`review.pending` 为空就说没有待审决策。用户问“有哪些待确认项”时列待审的；确认由用户在审核队列里点，助手不替用户确认。

## 步骤

1. **找疑点。** `metric_get` 看对象关联的疑点和原文；`decision_get` 用疑点编号（如 `#11`）、决策 key、指标名或关键词查已有决策、理由、影响对象和依赖它的计算。
2. **读原文，列每种理解。** 用 `metric_get` 的 `sources` 读原文块，疑点的 `original` 是要核对的句子。每种理解都写后果（影响哪些对象、哪些得分），再选一种并写理由。理由来自原文（专门条款优先于汇总名单，定义句与示例冲突看哪个更具体），不照抄机器建议。
3. **已有决策适用就复用。** 决策表按“位置 + 原文片段”匹配疑点，同一模板的城市可以直接复用。
4. **新决策或修改走提案。** 见 decision-feedback：`decision_propose` → 用户确认 → `decision_apply`。新城市导入后匹配不到的疑点，在 `data/library/decisions/<期间>.json` 补条目（`key`、12–20 字的中文 `title`、`match` 的 `location` + `originalIncludes`、`decision`、`rationale`、`confidence`、`patches`），然后运行 `node scripts/library/apply-decisions.mjs <城市> --dry-run`，匹配不到、匹配多条、缺对象都是 0 再去掉 `--dry-run`。
5. **锁定类疑点。** open 的 error 疑点在 `suggestion` 里写“确认前不得使用”时，被它引用的规则会被 `score_compute` 拒绝。向用户说明要用的规则和锁定原因，用户同意代确认就走提案；否则只算不受影响的规则。不要换说法绕过拒绝。
6. **汇报。** 用 answer：结论写疑点、你的理解和暂定性质；备选理解及后果写进风险，影响对象写进假设。需要引用数字（影响多少站、分数变多少）时先用计算工具得到结果再引用；依赖的暂定决策由 answer 自动列出。

## 规则

- 不要手写 `resolution`：代确认痕迹（`by: "assistant"`、`authorizedBy: "user"`、`provisional: true`）由 `apply-decisions` 写入。
- 不要手改库：下次运行 `apply-decisions` 会被决策表覆盖。必须手改决策表时自己负责重新应用并跑 `npm test`。
- 低于 0.7 的低置信度对象必须被某条 open 疑点引用；已解决的疑点必须写明决策和理由。这些已写成测试。
- 疑点的建议是向发布方提问，不是替发布方下结论。

## 验收

- `apply-decisions` 输出里匹配不到、匹配多条、缺对象都是 0；
- `node --test --test-name-pattern=<城市> "tests/library/*.test.mjs"` 与 `npm test` 0 失败；
- 向用户交代了每条疑点的理解、后果和暂定性质。
