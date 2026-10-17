# 指标库测试

用 `reference/2026-10/` 下 10 个城市的方案解析树检验 `data/library` 里的指标库。

```sh
npm test            # 跑全部测试
npm run golden      # 方案文件更新后，重新生成 golden-2026-10.json
node --test --test-name-pattern=深圳 "tests/library/*.test.mjs"   # 只看一个城市

node tests/library/scheme-diff.mjs 深圳          # 深圳方案与广州方案的逐处差异（城市名已遮盖）
node tests/library/review.mjs 深圳 --sample 12   # 审核视图：库的改动 vs 原文的改动，外加随机抽查样本
```

抽取规则见 `docs/library-extraction-guide.md`。

## 思路

指标库是模型从方案 PDF 抽取出来的。这里用第二条、不依赖模型的路径，直接从解析树读出关键事实（`scheme.mjs`），再逐项和指标库比对。这些事实包括主考核表、等级线、适用城市、奖金包范围、奖惩参数和章节结构。读出的结果存为 `golden-2026-10.json`，一个城市一份“标准答案”。

| 文件 | 检查什么 |
|---|---|
| `scheme.test.mjs` | 10 份方案都能解析，方案自身前后一致（如奖金包范围是否等于适用区域） |
| `library-source.test.mjs` | 库里每条原文引用都能定位、文字与原文一致；适用城市一致；没有混入别的城市 |
| `library-values.test.mjs` | 权重、分值区间、0/80/100 锚点、常量目标值、等级线、奖惩参数、计权单量与原文一致 |
| `library-consistency.test.mjs` | 公式引用、依赖、锚点方向、用例执行；以及“已确认”是否名副其实 |
| `coverage.test.mjs` | 每个有方案的城市都已导入指标库 |

## 已知问题

`known-issues.mjs` 记录已经查明原因的失败，测试照常执行，结果标为 TODO，不让整体失败。修好后删掉对应条目：TODO 会变成通过，之后再出现的失败就会让测试失败。

目前库里只有广州、深圳两个城市，都已按抽取指南复核，并由助手按用户授权代确认（决策见 `data/library/decisions/2026-10.json`）。已知问题只剩两类：

- **方案原文**：南昌、太原、岳阳的奖金包公式漏写了部分适用城市。导入这几个城市时，需要在决策表里补一条决策。
- **尚未导入**：上海、东莞、中山、南昌、太原、宁波、岳阳、长沙 8 个城市。

## 导入新城市后

1. 把库放到 `data/library/2026-10/<城市>/library.json`，并登记到 `data/library/index.json`。
2. 删掉 `known-issues.mjs` 里该城市的 `coverage:<城市>` 条目。
3. 运行 `npm test`。原文引用、数值、等级线等检查会自动覆盖新城市。

各城市真正不同的内容主要是适用城市和等级线，另外宁波没有“5.6 补充规则”，东莞的等级线表头写作“难度等级”。从别的城市复制改写的库，最容易在这几处出错，测试会直接指出来。
