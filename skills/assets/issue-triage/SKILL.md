---
name: issue-triage
description: 疑点处理：处理指标库里的校验疑点（open 疑点、匹配不到的疑点、锁定的规则），按“代确认”流程写决策表。用户问“这个疑点怎么办”“#N 怎么处理”“有哪些待确认项”时先加载。
---

# 疑点处理

疑点（`validationIssues`）是抽取时发现的原文矛盾、歧义和缺失。用户已授权助手**按自己对原文的理解代为确认**，但代确认有固定做法：决策写进决策表，由脚本应用，库里留下“暂定”痕迹，问题由后续反馈发现后再改。

## 步骤

1. **找到疑点。** `metric_get` 看某个对象关联的疑点和原文；`decision_get` 用疑点编号（如 `#11`）、决策 key、指标名或关键词查已有决策、理由、影响对象和依赖它的计算。
2. **读原文，列出每种理解。** 用 `metric_get` 返回的 `sources` 读原文块；疑点的 `original` 是要核对的句子。有多种理解时，**每种理解都写出后果**（影响哪些对象、哪些得分），再选一种并写理由。理由必须来自原文（专门条款优先于汇总名单、定义句与示例冲突时看哪个更具体），不能照抄机器建议。
3. **已有决策适用就不要重写。** 决策表按“位置 + 原文片段”匹配疑点，同一模板的城市可以直接复用。
4. **新决策或修改走提案，不直接改库。** 见“决策反馈”技能：`decision_propose` → 用户确认 → `decision_apply`。新城市导入后匹配不到的疑点，在 `data/library/decisions/<期间>.json` 补条目：
   - `key`：短横线连接的英文 key；
   - `title`：12–20 字中文标题，说清对什么、怎么定，界面用标题而不是裸 key；
   - `match`：`location`（节号）+ `originalIncludes`（原文片段）；
   - `decision`、`rationale`、`confidence`；
   - `patches`：修改操作（`set`、`append`、`copy`、`addObject`），`extraRefs` 补充受影响对象。
   写完运行 `node scripts/library/apply-decisions.mjs <城市> --dry-run` 看有没有匹配不到、匹配到多条、缺对象，没有问题再去掉 `--dry-run`。命令可重复运行，只有真正变化的值才写进变更日志。
5. **锁定类疑点。** open 的 error 疑点若在 `suggestion` 里写“确认前不得使用”，被它引用的规则会被 `score_compute` 拒绝。处理方式：向用户说明要用的规则和锁定原因，用户同意代确认就走提案；否则只计算不受影响的规则。不要换说法绕过拒绝。
6. **汇报。** 用 `render`：疑点、你的理解、备选理解及后果、影响对象；在“假设与口径”里列出对应决策 key（`render` 对带暂定决策的对象有后置检查，不列会被打回）。 表格的每一列都要有出处（库对象名称或 `ref`、整列取自工具结果写 `from`、自己算的写 `formula` 并会被逐行验算），写法见 daily-analysis 技能“表格的列”；没有出处的数字列会被打回。

## 规则

- 不要手写 `resolution`。代确认的痕迹（`by: "assistant"`、`authorizedBy: "user"`、`provisional: true`、决策和理由）由 `apply-decisions` 写入，`scheme.confirmation` 指向决策表。
- 不要手改库：下次运行 `apply-decisions` 会被决策表覆盖。必须手改决策表时，自己负责重新应用并跑 `npm test`。
- 低于 0.7 的低置信度对象必须被某条 open 疑点引用；已解决的疑点必须写明决策和理由；决策不能照抄机器建议。这些已写成测试。
- 疑点的建议是向发布方提问，不是替发布方下结论。

## 验收

- `apply-decisions` 输出里匹配不到、匹配到多条、缺对象都是 0。
- `node --test --test-name-pattern=<城市> "tests/library/*.test.mjs"` 与 `npm test` 0 失败。
- 向用户交代了每条疑点的理解、后果和暂定性质。
