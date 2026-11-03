# 辅助工具 pi 使用规则（已停用）

> 2026-11-03 起分担工作改用 Grok Build 插件，规则见 `docs/grok-assistant.md`。本文件只作历史记录；`scripts/pi/` 仍供 `scripts/eval/judge.mjs` 判分使用。

pi（`@earendil-works/pi-coding-agent`）是 Claude 的辅助执行工具。它和 dsh 走同一个中转（`https://dsh.19970128.xyz/v1`，同一个 Key），不再登录 xAI。按岗位分配三个模型：Gemini 3.8 Flash、Grok 4.6、DeepSeek V4.1 Flash，推理档位统一 `high`。

pi 只是执行者，任务结果由 Claude 负责：pi 的产出必须经 Claude 验收才能进入仓库，提交、推送和对用户的汇报都由 Claude 来做。

使用 pi 的目的是减少 Claude（Opus）的额度消耗，同时不浪费中转额度。速度不是考虑因素。

## 1. 岗位分工

Claude 是技术负责人：拆任务、写任务卡、做架构和指标库决策、验收、提交推送、汇报。其余岗位如下，主力和候补写在 `scripts/pi/roles.json`，换人只改这张表。

| 岗位（`run.mjs` 参数） | 主力 | 候补 | 负责 | 工具 |
|---|---|---|---|---|
| 前端工程师 `frontend` | Gemini | Grok | `client-ui/`：组件、卡片、排版、样式、交互、前端状态 | 全部 |
| UI 验收员 `ui-review` | Gemini | Grok | 看截图和代码，列排版、中文显示、深浅色、层级、语义问题 | 全部（只读） |
| 后端工程师 `backend` | Grok | DeepSeek | `engine/`、`library-host/`、`tools/`、`datasource/`、`guards/` | 全部 |
| 测试工程师 `test` | Grok | DeepSeek | `tests/`：复现 bug、补回归测试、查失败根因 | 全部 |
| 数据工程师 `data` | Grok | DeepSeek | `scripts/synthetic/`、SQL、字段映射验证、`scripts/reconcile/` | 全部 |
| 代码审查员 `review` | 交叉 | — | 前端改动由 Grok 审，后端改动由 Gemini 审（`--model gemini`） | 只读 + bash |
| 方案分析师 `analyst` | DeepSeek | Grok | 通读方案中文原文，整理抽取材料、疑点和候选口径，附出处，不下结论 | 只读 |
| 对话设计师 `dialog` | DeepSeek | Grok | `skills/`、`bundle/cordis.patch.yml` 的提示词和工具描述 | 全部 |
| 技术文档 / 中文文案 `docs` | DeepSeek | Grok | `README.md`、`docs/`、界面中文文案 | 全部 |
| 评测员 `judge` | Grok | DeepSeek | `scripts/eval/judge.mjs` 给真实对话打分（不让 DeepSeek 评自己） | 无 |

跨岗位的任务由 Claude 拆开分派。例如新加一张诊断卡：后端工程师做数据接口，前端工程师做卡片，UI 验收员截图检查，Claude 汇总。

## 2. 什么时候不用

- **指标库疑点的决策**：`data/library/decisions/*.json` 里的取舍。方案分析师可以整理材料、列出候选，结论由 Claude 按 `docs/library-extraction-guide.md` 判断。
- **提交、推送和 GitHub 操作**：一律由 Claude 来做。
- **涉及凭证、密钥、账号的操作**。
- **需求不清楚、需要和用户确认的事情**。
- **委托反而更费 Claude 额度的任务**：Claude 已经读过相关代码，或者改动在 20 行以内。写任务卡加验收比直接改还费 token。
- **中转不正常时**：接口连续报错，就由 Claude 自己做，并记录问题。

## 3. 怎么调用

```bash
scripts/pi/setup.sh                                   # 新会话一次：装 pi 和 fd，检查 Key
node scripts/pi/run.mjs <岗位> "<任务卡>"               # 主力模型
node scripts/pi/run.mjs <岗位> --model deepseek @card.md   # 指定模型；@文件 读任务卡
node scripts/pi/run.mjs backend --long --timeout 30 @card.md # 读得多时开 400K 上下文
```

`run.mjs` 固定做这些事，任务卡里不用再写：

- 每次运行用自己的 pi 配置目录（`~/.cache/dsa-pi/<时间>-<岗位>/`），里面是 `scripts/pi/models.json` 和压缩设置。会话、事件日志、`summary.json` 都留在这里，供查用量和复盘。
- 加 `--no-context-files --no-mcp`：pi 不加载 `CLAUDE.md`、`AGENTS.md`，也就不会看到“完成后直接提交并推送”的约定。
- 附加 `scripts/pi/prompts/common.md`（固定禁区：不提交、不改白名单外文件、不碰凭证、只跑定向测试、汇报格式）和 `prompts/<岗位>.md`。
- 推理档位 `high`；上下文 128K 时开始压缩，`--long` 放到 400K；默认限时 20 分钟，超时就停。
- 标准输入关闭（以前 `-p` 模式没关标准输入会一直空等）。
- 只打印 pi 的最终汇报和一行用量：调用次数、工具次数、输入、缓存命中、输出 token、用时。

**任务卡**固定 6 行，越短越好：

```
岗位：backend
目标：<一句话>
入口：<文件:函数，pi 从这里开始读>
白名单：<允许修改的文件或目录>
验收：<定向测试命令，如 node --test tests/engine/xxx.test.mjs>
补充：<任务特有的禁区或背景，没有就省略>
```

- **任务控制在 10 分钟能做完。** 做不完就由 Claude 先拆开，每个子任务单独跑一次 pi，跑完就丢弃上下文。上下文越长，每次调用重发的 token 越多，这是 pi 最主要的消耗。
- **入口写到文件和函数。** pi 自己摸索仓库很费 token。
- **隔离运行**：要改文件的任务用 `--cwd` 指到 git worktree 或临时副本，不在主工作区改。只读岗位可以在主工作区跑。
- **全量 `npm test` 只由 Claude 在合并前跑一次**，pi 只跑任务卡写的定向测试。

## 4. 怎么验收

pi 自己报告的“通过”不作数，必须由 Claude 核实。Claude 只读 `run.mjs` 打印的汇报，不读事件日志。

**基本验收**（所有任务都做）：

1. 用 `git diff --stat` 确认只改了白名单内的文件；越界的改动一律退回。
2. Claude 亲自运行验收命令：合并前跑一次 `npm test`。改了 TypeScript 包时，还要跑 `scripts/dsh/setup-host.sh --skip-core` 做宿主的严格类型检查和构建：`npm test` 只做类型剥离，查不出类型错误和跨包导入问题。
3. 只看汇报和关键 hunk，排查硬编码期望值、放宽断言、跳过测试这类明显的作弊手法。

**完整验收**（高风险任务额外做）：高风险任务指改动引擎计算口径（`engine/src`）、指标库或决策表、对账和奖惩逻辑，以及 Claude 要据此对用户下结论的只读分析。

4. 先交给代码审查员（换另一个模型）审一遍，Claude 只核对它指出的问题和位置，确认修的是根因。
5. 只读结论抽查原文出处，至少核对关键结论的文件和行号。
6. 界面改动先由 UI 验收员看截图，Claude 只看它标出的问题。

验收不通过就退回一次，说明具体问题。第二次仍不通过，由 Claude 接手完成，并按第 6 节记录。

## 5. A/B 对比：DeepSeek 作为 Grok 的候补

后端工程师、测试工程师、数据工程师、评测员这几个岗位，DeepSeek 和 Grok 轮换，用实际表现决定主力。

- **分配**：这几个岗位上，约每 4 个任务有 1 个交给 DeepSeek（`--model deepseek`）。低风险任务可以两个模型各做一遍，各在自己的 worktree 里跑，Claude 按同一套标准验收，只采用更好的那份。
- **高风险任务不做 A/B**，只交给当前主力，避免出错的版本被采用。
- **评分维度**：正确性（验收是否一次通过，有没有漏改、改错）、守范围（有没有越界）、返工次数、汇报是否准确（有没有谎报“通过”）、token 用量。用时只记录，不作主要依据。
- **换主力**：每个岗位累计 5 次对比后小结一次。DeepSeek 通过率更高且没有严重问题，就向用户提议换主力，附上对比记录，用户同意后改 `roles.json`。不相上下就维持现状。
- Gemini 的岗位暂不轮换；以后要对比，用 Grok 当候补。

## 6. 记录和问题反馈

每次使用后，在 `docs/pi-usage-log.md` 追加一行，随当次任务一起提交：

| 日期 | 岗位 | 模型 | 对比对象 | 任务 | 用时 | pi token（输入 / 缓存 / 输出） | 结果 | 问题 |
|---|---|---|---|---|---|---|---|---|

- **pi token** 抄 `run.mjs` 最后一行。
- **对比对象**：A/B 时写另一个模型那次的结果；不是 A/B 就写“—”。
- **结果**：一次通过 / 返工后通过 / 放弃改由 Claude 完成 / 环境故障。
- **问题**：越界修改、漏改、结论错误、伪造通过、超时、接口报错等。没有问题就写“—”。

**立即上报**：出现下面任一情况，在当次回复里直接告诉用户。

- pi 改了白名单外的文件，或执行了提交、推送、删除等破坏性操作。
- pi 报告“通过”，实际验证却失败。
- pi 给出错误结论，并且已经被采用，或差一点被采用。

**按“岗位 × 模型”停用**：只看工作质量。

- **触发条件**：同一岗位上，同一个模型出现下面任一情况：
  - 质量问题出现 2 次：漏改、结论错误、越界修改、伪造通过，或第二次退回仍不合格。
  - 出现 1 次严重问题：错误结论已被采用，或执行了破坏性操作。
- **当场处理**：这个岗位改用候补模型试一次，并写进下面的停用清单；候补再出问题，这个岗位整体停用，由 Claude 自己做。都要在当次回复里告诉用户：停了什么、原因、日志记录。
- **约束的修正**：如果问题出在任务卡或岗位约束不清楚，而不是模型能力不足，先修正 `scripts/pi/prompts/` 或第 3 节，并告诉用户改了什么。修正后可以再试一次。
- **恢复**：清单里的项目不由 Claude 自行恢复。只有模型版本有实质更新，并且用户同意后，才能用一次低风险任务重新试用。

**整体上报**：满足任一条件就主动向用户提出，附上日志记录和建议。

- 最近 10 次里，“返工”加“放弃”达到 3 次。
- 停用清单里已有 3 项以上。
- 中转故障在不同会话里出现 2 次。
- 单个任务的 pi 输入 token 超过 300 万：说明任务没拆小，或上下文设置不对。

**定期复盘**：每累计 20 次使用，或每个自然月，在日志末尾写一段小结：各岗位、各模型的通过率和 token 用量、A/B 结果、停用清单的变化，并告诉用户。

### 停用清单

| 岗位 / 场景 | 模型 | 停用日期 | 原因 | 日志记录 |
|---|---|---|---|---|
| UI 编码（界面排版与文案） | xAI grok-4.7（旧接入） | 2026-10-23 | 同一场景质量问题达到 2 次：P4 改版时改丢了“合成数据已验证”状态（回归），P5 把提案状态 `failed` 改成“已回滚”、`needs-patch` 改成“待确认”（语义错误，会误导用户）；10-18 K-b 另有一次误导性数字显示。pi 看不到界面，排版细节本就需要截图反馈，再叠加改动语义的错误，验收成本高于自己做 | `docs/pi-usage-log.md` 2026-10-23 P4、P5 行，2026-10-18 K-b 行 |

> 2026-10-29 用户同意恢复界面工作的委托：前端工程师改由 Gemini 3.8 Flash 担任（能看截图），先用一个小改动试用；上面这条只对旧的 grok-4.7 接入有效。

## 7. 环境说明

- 云端容器是临时的，每个新会话先跑 `scripts/pi/setup.sh`：缺 pi 就装，缺 `fd` 就用系统包（pi 自己从 GitHub 下载 `fd` 会被代理拒绝），再检查 Key。这一步可以写进环境的 setup script。
- Key 和 dsh 共用：环境变量 `DEEPSEEK_API_KEY`，或本机不进 git 的 `scripts/dsh/deepseek.env`。`scripts/pi/models.json` 里只写 `"$DEEPSEEK_API_KEY"`，不写 Key 本身。
- 中转只能走 443 端口的 HTTPS；云端代理不支持其他端口，也不支持普通 HTTP。
- pi 走中转的 `/v1/chat/completions`（OpenAI 格式），推理档位通过 `reasoning_effort` 传；dsh 走 `/v1/messages`。
- 中转上的模型路径（2026-10-30 起；原来的 `remote-magpie/...` 已下线，用旧路径会报 403）：Grok `los-angeles/grok/grok-4.6`（长上下文 `@500k`），Gemini `los-angeles/antigravity/gemini-3.8-flash`，DeepSeek `auto/deepseek-v4.1-flash` 不变。路径只写在 `scripts/pi/models.json` 和 `roles.json`；中转改路径时先用 `/v1/models` 列出可用 id，再改这两个文件和 `scripts/pi/run.test.mjs` 的断言。

## 选型记录

### 2026-10-29 改走中转、按岗位分工

用户要求去掉 xAI 登录，改走 dsh 的中转，并按岗位分配 Gemini 3.8（中转上只有 Flash）、Grok 4.6、DeepSeek V4.1 Flash：Gemini 擅长前端，DeepSeek 作为 Grok 的候补做 A/B 对比。三个模型都在中转上实测过，pi 能正常调用工具；`high` 推理档位通过 `reasoning_effort` 生效。

### 2026-10-18 pi 与 omp 对比（旧接入）

2026-10-18 在云端对 omp 18.12.1 和 pi 1.3.0 做了对比，都用 grok-4.7、xhigh 推理档位，4 类任务各跑 2 次，共 16 次。两者都很稳定，没有崩溃、报错或超时。

- **小型编码、代码问答、长文检索**：双方都满分。
- **长任务修 bug**：pi 两次都修好了全部 3 个 bug，包括测试覆盖不到的那个，并且严格遵守了修改范围。omp 两次都改了范围外的文件，其中一次还漏修了一个 bug。

因此选 pi，omp 作为备选。
