# 子代理 Grok Build 使用规则

2026-11-03 起，Claude 分担工作用 Grok Build 插件（`grok-build@xai-grok-build`），不再用 pi。pi 的旧规则见 `docs/pi-assistant.md`，只作历史记录；`scripts/pi/` 保留给 `scripts/eval/judge.mjs` 判分用，不再用来分派编码任务。

Grok 只是执行者，任务结果由 Claude 负责：Grok 的产出必须经 Claude 验收才能进入仓库，提交、推送和对用户的汇报都由 Claude 来做。目的是减少 Claude（Opus）的额度消耗，速度不是考虑因素。

## 0. 分工：计划归 Claude，执行大部分交给 Grok

- **制定计划由 Claude 全权负责**，不交给 Grok，也不让 Grok 起草后再改：读代码、弄清需求、定方案和取舍、定接口和数据结构、拆任务、写每一项的验收标准，都由 Claude 自己做。计划决定了后面执行的质量，这一步宁可多花 Claude 的额度。
- 计划要写到能直接拆成任务卡的程度：每一项都有目标、入口文件和函数、允许改的范围、验收命令；先后依赖要写清楚。接口和类型由 Claude 先写好提交，Grok 按接口实现。
- **计划定好后，执行的大部分交给 Grok**：编码、补测试、改文档、生成合成数据、按计划做的调查。Claude 负责把计划拆成任务卡、分派、验收、合并、提交推送和汇报。
- 执行中发现计划有问题（接口不够用、前提不成立），由 Grok 在汇报里指出，Claude 改计划后再分派，不让 Grok 自行改方案。

## 1. 准备

- 插件调用本机的 `grok` CLI，用 `grok` 自己的 grok.com 登录，不走 dsh 中转，也不用 `DEEPSEEK_API_KEY`。
- 新会话第一次用之前检查一次：

  ```bash
  node ~/.claude/plugins/cache/xai-grok-build/grok-build/*/scripts/grok-bridge.mjs check --json
  ```

  `ready: true` 才能用。没装 `grok` 或没登录，告诉用户运行 `/grok-build:check` 按提示处理，这期间由 Claude 自己做。
- 模型：每张任务卡都写 `--model grok-4.7-build-fast`（用户 2026-11-03 指定 Grok 4.7 Fast 500K；插件走 grok.com 登录，`grok models` 里只有 `grok-4.7-build-fast`，`@500k` 后缀会报 unknown model id，500K 版本只在项目中转上有）。推理档位一律 xhigh（用户 2026-11-06 要求）：插件的 `--effort` 只认 low / medium / high，所以不在任务卡里写，改由本机 `~/.grok/config.toml` 的 `[models]` 设 `default = "grok-4.7-build-fast"`、`default_reasoning_effort = "xhigh"`；换机器或重装 Grok 后先检查这两行。

## 2. 怎么调用

| 用途 | 方式 | 读写 |
|---|---|---|
| 编码、修 bug、补测试、生成合成数据 | `Agent` 工具，`subagent_type: "grok-build:grok-delegate"`，`isolation: "worktree"`，prompt 写任务卡 | 可写 |
| 只读调查、根因分析、方案材料整理 | 同上，任务卡开头写“只读，不改文件”（子代理就不加 `--write`），可以不开 worktree | 只读 |
| 审查改动 | `node <插件>/scripts/grok-bridge.mjs review --wait`（`--base <ref>` 审分支） | 只读 |
| 挑战设计方案 | `node <插件>/scripts/grok-bridge.mjs critique --wait <关注点>` | 只读 |
| 长任务 | `Agent` 用 `run_in_background: true`，子代理 prompt 写 `--wait`（不要写 `--background`，见下） | — |
| 接着上次的 Grok 会话改 | 子代理 prompt 加 `--resume`（退回返工时用） | — |

- `grok-build:grok-delegate` 是子代理，不是技能：不要调用 `Skill(grok-build:grok-delegate)`，也不要从 Claude 自己这边调用 `Skill(grok-build:delegate)`（会重入命令卡住会话）。
- 子代理只把任务卡原样转给 `grok-bridge.mjs run`，并原样返回 Grok 的输出，不会自己读代码或核对结果；核对由 Claude 做。
- **要改文件的任务一律开 worktree**（`isolation: "worktree"`），不在主工作区改。Claude 验收后把改动合回当前分支。
- **开了 worktree 就不要让 Grok 转后台**：子代理 prompt 里写 `--background` 时，子代理把任务交给桥接后台后马上退出，worktree 当时还没有改动，会被自动清理；Grok 接着在已删除的目录里跑，什么也留不下（2026-11-03 实际发生过）。一律写 `--wait`，让子代理等 Grok 做完；要不阻塞 Claude，就把 `Agent` 本身放后台。
- **每张任务卡开头写 `--fresh`**：没有它时插件会先问“接着上次的 Grok 会话还是新开”。

**任务卡**固定 6 行，越短越好。Grok 会读到仓库里的 `CLAUDE.md`，其中“完成后直接提交并推送”的约定不适用于 Grok，所以禁区那一行每张卡都要写：

```
目标：<一句话>
入口：<文件:函数，Grok 从这里开始读>
白名单：<允许修改的文件或目录>
验收：<定向测试命令，如 node --test tests/engine/xxx.test.mjs>
禁区：不 git commit / push / reset / 删分支；不改白名单外的文件；不碰凭证和 deepseek.env；只跑上面的定向测试，不跑全量 npm test
汇报：改了哪些文件、验收命令的输出、拿不准的地方
```

任务特有的背景或禁区接在后面，没有就省略。

- **任务控制在一次能做完的范围。** 做不完就由 Claude 先拆开，每个子任务单独调用一次。
- **入口写到文件和函数**，Grok 自己摸索仓库费时也容易跑偏。
- **全量 `npm test` 只由 Claude 在合并前跑一次。**

## 3. 什么时候不用

- **指标库疑点的决策**：`data/library/decisions/*.json` 里的取舍。Grok 可以整理材料、列出候选，结论由 Claude 按 `docs/library-extraction-guide.md` 判断。
- **提交、推送和 GitHub 操作**：一律由 Claude 来做。
- **涉及凭证、密钥、账号的操作**。
- **需求不清楚、需要和用户确认的事情**。
- **改动只有几行、Claude 正好在上下文里**：写任务卡加验收比直接改还费。除此之外，计划内的执行任务默认交给 Grok。
- **对话效果的验收**：问答和演示仍按 `CLAUDE.md` 用 dsh 里的真实 DeepSeek 对话，Grok 不能替代。
- **Grok 不可用时**：检查不通过或连续报错，就由 Claude 自己做，并记录问题。

## 4. 怎么验收

Grok 自己报告的“通过”不作数，必须由 Claude 核实。

**基本验收**（所有任务都做）：

1. 在 worktree 里 `git status` / `git diff --stat`，确认只改了白名单内的文件，也没有新提交；越界的改动一律退回。
2. Claude 亲自运行验收命令；合回后跑一次 `npm test`。改了 TypeScript 包时，再跑 `scripts/dsh/setup-host.sh --skip-core` 做宿主的类型检查和构建：`npm test` 只剥离类型，查不出类型错误和跨包导入问题。
3. 看关键 hunk，排查硬编码期望值、放宽断言、跳过测试这类作弊手法。

**完整验收**（高风险任务额外做）：高风险任务指改动引擎计算口径（`engine/src`）、指标库或决策表、对账和奖惩逻辑，以及 Claude 要据此对用户下结论的只读分析。

4. 用 `grok-bridge.mjs review --wait` 另起一个 Grok 会话审一遍，Claude 核对它指出的问题和位置，确认修的是根因。
5. 只读结论抽查原文出处，至少核对关键结论的文件和行号。
6. 界面改动由 Claude 自己看截图验收（Grok 看不到页面）。

验收不通过就用 `--resume` 退回一次，说明具体问题。第二次仍不通过，由 Claude 接手完成，并按第 5 节记录。

## 5. 记录和问题反馈

每次使用后，在 `docs/grok-usage-log.md` 追加一行，随当次任务一起提交。

**立即上报**：出现下面任一情况，在当次回复里直接告诉用户。

- Grok 改了白名单外的文件，或执行了提交、推送、删除等破坏性操作。
- Grok 报告“通过”，实际验证却失败。
- Grok 给出错误结论，并且已经被采用，或差一点被采用。

**按场景停用**：同一类任务（编码、只读分析、审查等）上，质量问题（漏改、结论错误、越界修改、伪造通过、第二次退回仍不合格）出现 2 次，或严重问题（错误结论已被采用、破坏性操作）出现 1 次，就停止把这类任务交给 Grok，写进停用清单，并在当次回复里告诉用户。问题若出在任务卡不清楚，先修正本文件第 2 节再试一次。清单里的项目只有在 Grok 有实质更新、并且用户同意后才恢复。

**整体上报**：最近 10 次里“返工”加“放弃”达到 3 次，或停用清单已有 3 项以上，主动向用户提出，附上日志记录和建议。

### 停用清单

| 场景 | 停用日期 | 原因 | 日志记录 |
|---|---|---|---|
