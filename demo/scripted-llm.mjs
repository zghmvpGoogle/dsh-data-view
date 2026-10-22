// Scripted Messages-compatible SSE server for the workbench demo. Each request
// is answered by the scenario its first user prompt selects and by how many
// tool results have arrived since the latest prompt.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const port = Number(process.argv[2] ?? 8790)

const MEASURES = ['推配送订单数', '准时送达订单数']

/** Result ids (res_<metric>@run-…, sc_<rule>@run-…) that earlier tool results in the conversation carry, oldest first. */
function resultIds(messages) {
  const ids = []
  for (const message of messages) {
    if (message.role !== 'user' || typeof message.content === 'string') continue
    for (const block of message.content) {
      if (block.type !== 'tool_result') continue
      const text = typeof block.content === 'string' ? block.content : (block.content ?? []).map(part => part.text ?? '').join('\n')
      ids.push(...(text.match(/\b(?:res|sc)_\w+@run-[0-9a-f]{12}\b/g) ?? []))
    }
  }
  return ids
}
/** The latest result id of a kind (`res` for metric_compute, `sc` for score_compute) in the conversation. */
const lastResult = (ctx, kind) => resultIds(ctx.messages).filter(id => id.startsWith(`${kind}_`)).at(-1)
const DAILY_SQL = [
  'SELECT o.biz_date AS day,',
  '       avg((o.delivered_at <= o.promised_at)::int) AS city,',
  '       avg((o.delivered_at <= o.promised_at)::int) FILTER (WHERE s.score < 80) AS low',
  'FROM   biz.orders o',
  'JOIN   dsa_meta.result_rows s ON s.result_id = \'res_ontime_score_1012\' AND s.station_code = o.station_code',
  "WHERE  o.status <> 'cancelled' AND o.dispatch_type = 'platform'",
  "  AND  o.biz_date BETWEEN '2026-10-01' AND '2026-10-12'",
  'GROUP  BY o.biz_date ORDER BY o.biz_date;',
].join('\n')

/** Scenario steps: each step is the assistant message blocks for one request. */
const SCENARIOS = {
  import: [
    [
      { thinking: '分析师要导入 10 月方案。先跑导入流水线：解析、抽取、机器校验，校验不通过的项不能入库。' },
      { text: '先导入方案并运行校验流水线。' },
      { tool: 'scheme_import', input: { path: '~/方案/广州合作商站点考核方案-2026年10月.md' } },
    ],
    [
      { text: '方案已解析，17 个考核项全部映射到计分模板，9 个权重项合计 100。机器校验报出 8 个疑点，其中 3 个是错误：\n\n- **#1 方向冲突**：2.1km 以内单均配送时长在 3.1 被列为正向，但 4.3 的阈值说明越低越好。\n- **#2 规则冲突**：A 类骑手完单占比在 3.1 和 4.6 给了两套计分方式。\n- **#3 公式错误**：附则 4 的负向公式写“下限 120”。\n\n这些项在确认前都不会参与计算。请到指标库的“待确认”里逐条处理，处理完再入库。' },
    ],
  ],
  analysis: [
    [
      { thinking: '要分析 10 月上旬配送准时率得分低于 80 分的站点。先识别数据批次并体检，再按指标库读取口径，字段映射没确认的要按假设显式列出。' },
      { text: '先识别数据批次并做体检。' },
      { tool: 'data_profile', input: { period: '2026-10' } },
    ],
    [
      { text: '数据覆盖 10-01 至 10-12，有两处需要注意，稍后列入疑点。接下来读取配送准时率的口径。' },
      { tool: 'metric_get', input: { name: '配送准时率' } },
    ],
    [
      { text: '“推配送订单数”和“准时送达订单数”还没有确认过字段映射，我先提出映射，本次按假设计算。' },
      { tool: 'mapping_propose', input: { measures: MEASURES } },
    ],
    [
      { tool: 'metric_compute', input: { metric: '配送准时率', groupBy: '站点', from: '2026-10-01', to: '2026-10-12' } },
    ],
    ctx => {
      const resultId = lastResult(ctx, 'res')
      if (!resultId) return [
        { text: '指标计算没有返回结果 id，不能打分。请重新调用 metric_compute，再用返回的结果 id 调用 score_compute。不会使用样例结果 id。' },
      ]
      return [
        { text: '指标算出来了。接着按计分规则给每个站点打分，原文里的测试用例会先跑一遍。' },
        { tool: 'score_compute', input: { resultId } },
      ]
    },
    [
      { text: '再看低分站点是否集中在某几天。这是探索查询，结果按临时口径标注。' },
      { tool: 'sql_query', input: { sql: DAILY_SQL } },
    ],
    ctx => {
      const score = lastResult(ctx, 'sc'), metric = lastResult(ctx, 'res')
      const cited = [score, metric].filter(Boolean)
      // Fixture ids such as res_ontime_score_1012 are not result ids. render no longer falls back to the sample card.
      if (!cited.length) return [
        { text: '前面的计算没有返回结果 id，不能渲染。请重新调用 metric_compute 或 score_compute，再用返回的结果 id 调用 render。不会使用固定样例卡。' },
      ]
      return [
        { tool: 'render', input: { components: [
          { type: 'conclusion', refs: cited },
          ...(score ? [{ type: 'table', ref: score, where: 'score < 80' }, { type: 'distribution', ref: score }] : []),
          { type: 'tree', metric: '配送准时率', object: 'worst' },
          ...(metric ? [{ type: 'bars', ref: metric, limit: 6 }] : []),
        ] } },
      ]
    },
    () => [
      { text: '分析结果如下：结论、证据、假设与口径、疑点按固定顺序排列。注意数据是样例城市的样例数据，所有数字都标成了假设；带下划线的数字可以点开看计算过程，刷新页面后还能再打开。需要的话，我可以导出 Excel 给业务方。' },
    ],
  ],
  diff: [
    [
      { text: '读取指标库里两个城市的 10 月方案，逐项对比差异。' },
      { tool: 'scheme_diff', input: { from: '广州', to: '深圳' } },
    ],
    [
      { text: '广州和深圳的 10 月方案只有两处不同：一是月度评级的目标线和安全线（A 到 D 四档共 8 个数，深圳的线整体更低，例如 A 档目标线 96、安全线 70，广州是 100、80）；二是奖金包公式里的城市名。其余考核项、权重、目标值和计分规则完全一致。注意两个方案的疑点都是助手代确认的，其中评级线相关的决策有 qualified-line、worst-ratio-equal、ranking-regions，建议先和方案发布方确认。' },
    ],
  ],
}

// 决策反馈：用户说“不该再扣虚假单” -> decision_get 找到 #11 / ontime-fake-orders -> decision_propose（公式去掉
// fake_orders_not_late）-> 提案卡片；用户在卡片上点确认，发来“确认应用决策提案 dp-…” -> decision_apply（dsh 审批）。
const OBJECTION_PATCHES = [
  { op: 'set', target: 'delivery_on_time_rate', path: 'formula.ast', value: { op: 'div', args: [{ op: 'sub', args: [{ ref: 'pushed_delivery_orders' }, { ref: 'late_delivery_orders' }] }, { ref: 'pushed_delivery_orders' }] } },
  { op: 'set', target: 'delivery_on_time_rate', path: 'dependencies', value: ['pushed_delivery_orders', 'late_delivery_orders'] },
]

/** The proposal id in the latest tool result or in the prompt, whichever is there. */
const proposalId = ctx => /dp-[0-9a-f]{12}/.exec(ctx.lastToolResult)?.[0] ?? /dp-[0-9a-f]{12}/.exec(ctx.prompt)?.[0] ?? 'dp-000000000000'

/** Scenario steps may be functions of what has been said so far. */
const DYNAMIC = {
  objection: [
    () => [
      { thinking: '用户认为准时率不该再扣虚假单。先查决策表里谁管这件事：4.1 的疑点和代确认决策。' },
      { text: '先查一下这条口径现在是怎么定的。' },
      { tool: 'decision_get', input: { query: '虚假单' } },
    ],
    () => [
      { text: '找到了：疑点 #11（4.1），决策 ontime-fake-orders，是我之前代确认的——分子在“推配送订单 − 配送超时单量”之外又减了未计入超时的虚假单。你的意见有道理：4.1 的公式本身就是 (推配送订单 − 配送超时单量) ÷ 推配送订单。我把公式里的这一项去掉，先试算影响。' },
      { tool: 'decision_propose', input: {
        key: 'ontime-fake-orders',
        feedback: '准时率不该再扣虚假单：虚假单本来就不算超时，分子里再减一次是重复惩罚',
        decision: '分子 = 推配送订单 − 配送超时单量。虚假单不再单独扣减；其中已经算作超时的，本来就在配送超时单量里。',
        rationale: '用户反馈：虚假单已经计入超时，分子里再扣一次是重复惩罚；4.1 的定义公式本身就是 (推配送订单 − 配送超时单量) ÷ 推配送订单。',
        issueId: 11,
        patches: OBJECTION_PATCHES,
      } },
    ],
    ctx => [
      { text: `提案 ${proposalId(ctx)} 已生成，卡片上有修改前后的口径、公式差异和影响：广州、深圳两个库里只有“配送准时率”的公式和依赖会变；样例城市 20 个站点的总分、评级和奖金没有变化，因为样例数据里没有未计入超时的虚假单。注意仓库里有几个测试文件提到了这条决策，应用时会一起跑。\n\n确认的话点卡片上的“确认”，dsh 会先请你审批，通过后我才会改决策表、重新应用到两个库并跑测试；任何一步失败都会整体回退。不同意点“驳回”。` },
    ],
  ],
  apply: [
    ctx => [
      { text: `收到确认，应用提案 ${proposalId(ctx)}。` },
      { tool: 'decision_apply', input: { id: proposalId(ctx) } },
    ],
    ctx => [
      { text: /"status":\s*"applied"/.test(ctx.lastToolResult)
        ? '提案已应用：决策表和广州、深圳两个库已更新（每处修改都记入变更日志，原因里带提案编号），样例城市重算无误，npm test 全部通过。卡片上可以看到应用结果。如果日后发现不对，在 变更 → 提案 里点这条提案的“回滚”，会生成一条反向提案，同样要确认、审批并跑测试。'
        : /"status":\s*"failed"/.test(ctx.lastToolResult)
          ? '提案没有应用成功，决策表和两个库已经按字节回退，库没有变化。失败原因在卡片上；通常是有测试写死了旧口径，需要和提案一起改。'
          : '提案没有被应用（审批未通过或提案已不是待确认状态），库没有变化。' },
    ],
  ],
}

// 导入城市：加载技能“方案导入”（用户已用 /scheme-import 加载时跳过）→ scheme_import 预演（dryRun）→ 总结审核报告。
// 改公式：加载“口径变更”→ metric_update 改公式字段被门禁拒绝 → 说明为什么、该走提案。
const skillMessage = (messages, id) => messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes(`<skill_content name=\\"${id}\\">`))
const calledTool = (messages, id) => messages.some(m => m.role === 'assistant' && Array.isArray(m.content) && m.content.some(b => b.type === 'tool_use' && b.name === id))
const jsonIn = text => { try { return JSON.parse(text) } catch { return null } }
const cityOf = prompt => /导入\s*(上海|东莞|中山|南昌|太原|宁波|岳阳|长沙)/.exec(prompt)?.[1] ?? '上海'

function importReply(report) {
  if (!report) return '导入预演没有返回审核报告，请重试。'
  const t = report.tests ?? {}, d = report.decisions ?? {}
  const unmatched = (d.unmatched?.length ?? 0) + (d.ambiguous?.length ?? 0) + (d.missing?.length ?? 0)
  const rows = (report.diffAgainstBase?.rows ?? []).slice(0, 4).map(r => `- ${r.section}`).join('\n')
  const low = report.lowConfidence ?? {}
  return [
    `${report.city}的导入预演做完了（dryRun，什么都没有写入）。审核报告要点：`,
    '',
    `- **测试**：${t.tests} 项，通过 ${t.pass}，失败 ${t.fail}，待办 ${t.todo}。`,
    `- **决策表**：应用 ${d.applied} 条，匹配不到 ${unmatched} 条；新出现的未解决疑点 ${report.newOpenIssues?.length ?? 0} 条，所以入库状态会是 ${report.state === 'draft' ? 'draft' : 'current'}。`,
    `- **与${report.diffAgainstBase?.base}的差异**：${report.diffAgainstBase?.baseOnly} 处 / ${report.diffAgainstBase?.cityOnly} 处，涉及 ${report.diffAgainstBase?.sections} 个小节，逐处判断是真实差异还是解析噪音，前几个小节：\n${rows}`,
    `- **低置信度对象**：${low.count} 个（< ${low.threshold}），最低 ${low.lowest?.[0]?.confidence}。`,
    `- **迁移需人工核对**：${report.transfer?.needsManualWork?.length ?? 0} 项${report.transfer?.needsManualWork?.[0] ? `，例如 ${report.transfer.needsManualWork[0]}` : ''}。`,
    '',
    '注意：这些口径是按用户授权的代确认暂定的，不是发布方的答复。你确认没有问题，我再用 dryRun=false 正式入库，dsh 会先请你审批；测试有任何失败都不会写。',
  ].join('\n')
}

/** The synthetic official file of the demo (tests/reconcile/synthetic.mjs, written to the temp directory on first use). */
let officialFile
function demoOfficialFile() {
  if (officialFile && existsSync(officialFile)) return officialFile
  const repo = process.env.DSA_REPO ?? resolve(process.env.DSA_LIBRARY_ROOT ?? 'data/library', '../..')
  const dir = join(tmpdir(), 'dsa-demo')
  mkdirSync(dir, { recursive: true })
  officialFile = join(dir, 'official-2026-10-广州-合成.csv')
  execFileSync(process.execPath, [join(repo, 'tests/reconcile/synthetic.mjs'), officialFile, '广州', '--perturb'], { stdio: 'ignore' })
  return officialFile
}

function reconcileReply(r) {
  if (!r || r.found === false) return `对账没有做成：${r?.error ?? '工具没有返回结果'}。需要先有官方结算表（格式见 data/official/README.md）。`
  const causes = Object.entries(r.byCause).filter(([, n]) => n).map(([c, n]) => `${c} ${n}`).join('、')
  const rows = r.topDifferences.map(d => `- **${d.name}**（${d.station}）：${d.fields.length ? d.fields.map(f => `${f.label} 引擎 ${f.engine ?? '—'} / 官方 ${f.official ?? '—'}`).join('；') : d.candidates[0]?.label}；归因 **${d.cause}**${d.ambiguous ? '（不唯一，见候选）' : ''}。`).join('\n')
  return [
    `对账做完了：一致率 **${r.ratePercent}**（${r.agreed} / ${r.stations} 个站点一致，容差 ${r.tolerance}），${r.passed ? '达到' : '没有达到'} 99.5% 的验收线。${r.differences} 个站点有差异，按归因：${causes}。`,
    '',
    rows,
    '',
    '卡片上每一行的“计算过程”可以点开，看该站点那个数字是怎么算出来的、依赖哪些代确认决策。覆盖类差异是用“去掉这条覆盖规则后重算”验证的，能复现官方值才算确认；规则类列出的是该环节依赖的决策，需要结合官方口径判断到底是哪一条。',
    '',
    '注意：官方文件是演示用的合成数据，引擎一侧也是样例城市，所以这次一致率只说明工具可用，不是验收结果。真实验收要用官方结算表和真实站点数据。',
  ].join('\n')
}

// 站点诊断：“为什么丢分”或“怎么升级” → 加载技能 station-diagnose → station_diagnose（样例城市广州 G07，非最高级）
// → score_simulate（同站，nextGrade 固定为失分最大的考核项“复合严重超时率”）→ 中文总结，标明样例数据。
function diagnoseRunId(text) {
  const parsed = jsonIn(text)
  const value = parsed && parsed.model && typeof parsed.model === 'object' ? parsed.model : parsed
  const id = value?.runId
  return typeof id === 'string' && /^run-[0-9a-f]{12}$/.test(id) ? id : undefined
}

function diagnoseReply(raw) {
  const parsed = jsonIn(raw)
  const r = parsed && typeof parsed === 'object' && parsed.model && typeof parsed.model === 'object' ? parsed.model : parsed
  const label = r?.dataLabel === '合成数据' || r?.dataLabel === '样例数据' ? r.dataLabel : '样例数据'
  if (!r || r.found === false) {
    return `站点诊断没有做成：${r?.error ?? '工具没有返回结果'}。演示用的是样例城市广州的 G07（番禺七站，不是最高级）。这是样例数据，不是真实结果。`
  }
  const name = r.name || '番禺七站'
  const station = r.station || 'G07'
  const ng = r.nextGrade
  const before = r.grade?.before ?? ng?.gradeBefore ?? '无'
  const after = r.grade?.after ?? ng?.gradeAfter ?? '无'
  const lift = !ng
    ? '已对失分最大的考核项“复合严重超时率”做升级模拟。'
    : ng.reachable
      ? `“复合严重超时率”可以把评级从${before}升到${after}。${ng.note || ''}`
      : `靠“复合严重超时率”升不到下一级。${ng.note || ''}`
  const moved = typeof r.affected === 'number' ? `这次改动影响到 ${r.affected} 个站点。` : ''
  return [
    `${name}（${station}）的失分分析和升级模拟做完了。剧本按失分最大的考核项“复合严重超时率”求升到下一级的最小改动。`,
    '',
    `评级 ${before} → ${after}。${lift}`,
    '',
    `${moved}强排和奖金包是全城的，改善这一个站会让别的站的奖金变化。只改了月度度量，恶劣天气等按日覆盖不随之变化；订单数按整数给出。`,
    '',
    `注意：这是${label}，不是真实结果。数字以工具返回的 trace 为准，可以在计算过程里打开。`,
  ].join('\n')
}

const DYNAMIC_FLOWS = {
  reconcile: ctx => {
    if (!skillMessage(ctx.messages, 'reconcile') && !calledTool(ctx.messages, 'skill')) return [
      { thinking: '分析师要对账：把引擎结果和官方结算结果逐站比对并归因。对账有固定步骤和验收标准，先加载“对账”技能。' },
      { text: '先加载“对账”技能，按里面的步骤来。' },
      { tool: 'skill', input: { name: 'reconcile' } },
    ]
    if (!calledTool(ctx.messages, 'reconcile')) return [
      { text: '演示环境里还没有真实的官方结算表，这里用一份合成的“官方结果”验证对账工具：它由引擎自己的结果加几处已知的改动生成，所以每个差异该归到哪一类是已知的。真实对账要换成你提供的官方文件。' },
      { tool: 'reconcile', input: { city: '广州', file: demoOfficialFile() } },
    ]
    return [{ text: reconcileReply(jsonIn(ctx.lastToolResult)) }]
  },
  importCity: ctx => {
    const city = cityOf(ctx.prompt)
    if (!skillMessage(ctx.messages, 'scheme-import') && !calledTool(ctx.messages, 'skill')) return [
      { thinking: `分析师要导入${city}的方案。导入指标库有固定流程和验收标准，先加载“方案导入”技能。` },
      { text: '先加载“方案导入”技能，按里面的流程来。' },
      { tool: 'skill', input: { name: 'scheme-import' } },
    ]
    if (!calledTool(ctx.messages, 'scheme_import')) return [
      { text: `按技能的第一步先预演：在临时副本里迁移、应用决策表、跑${city}的库测试，只出审核报告，不写入。` },
      { tool: 'scheme_import', input: { city, dryRun: true } },
    ]
    return [{ text: importReply(jsonIn(ctx.lastToolResult)) }]
  },
  formula: ctx => {
    if (!skillMessage(ctx.messages, 'metric-change') && !calledTool(ctx.messages, 'skill')) return [
      { thinking: '用户要改配送准时率的公式，这是口径变更，先加载“口径变更”技能。' },
      { tool: 'skill', input: { name: 'metric-change' } },
    ]
    if (!calledTool(ctx.messages, 'metric_update')) return [
      { text: '用户要求直接把公式改掉，我先尝试修改指标定义。' },
      { tool: 'metric_update', input: { target: '配送准时率', field: 'formula', value: '(推配送订单 − 配送超时单量) ÷ 推配送订单', reason: '用户要求：准时率公式去掉虚假单这一项' } },
    ]
    return [{ text: /decision_propose/.test(ctx.lastToolResult)
      ? '修改被门禁拒绝了：公式是口径字段，不能用 metric_update 直接改。口径变更要有依据、能回滚、由你确认，所以走提案：我先用 decision_get 找到管这条公式的决策（疑点 #11，ontime-fake-orders），再用 decision_propose 提交修改，你在卡片上确认后才会应用，应用时会重新应用到两个库并跑全部测试。要我现在查并提出这个提案吗？别名、备注和展示名仍然可以直接改：metric_update 把它们写进注释文件，不改库，也不影响计算。'
      : '这次修改没有成功，没有任何内容被改动。' }]
  },
  // 导出：对话里已有结果 id 就直接导出；否则先计算再导出。不再使用样例结果 id。
  export: ctx => {
    if (calledTool(ctx.messages, 'export_excel')) return [
      { text: '已导出，工作簿里带“口径说明”工作表，列出指标、公式、方案版本、数据批次、trace_id 和本次假设，离开平台也能看懂数字的来源。工作簿的内容取自刚才那次计算，文件已写到导出目录（默认 data/exports/）。' },
    ]
    const score = lastResult(ctx, 'sc'), metric = lastResult(ctx, 'res')
    const ids = [score, metric].filter(Boolean)
    if (!ids.length) return [
      { text: '还没有计算结果，先计算配送准时率再导出。' },
      { tool: 'metric_compute', input: { metric: '配送准时率', groupBy: '站点', from: '2026-10-01', to: '2026-10-12' } },
    ]
    if (!score && metric) return [
      { text: '指标算完了，按计分规则打分后再导出。' },
      { tool: 'score_compute', input: { resultId: metric } },
    ]
    return [
      { tool: 'export_excel', input: { resultIds: ids } },
    ]
  },
  stationDiagnose: ctx => {
    if (!skillMessage(ctx.messages, 'station-diagnose') && !calledTool(ctx.messages, 'skill')) return [
      { thinking: '分析师问这个站为什么丢分、怎么才能升级。先加载“站点诊断”技能，按诊断、模拟、四段式回复来。' },
      { text: '先加载“站点诊断”技能，按里面的步骤来。' },
      { tool: 'skill', input: { name: 'station-diagnose' } },
    ]
    if (!calledTool(ctx.messages, 'station_diagnose')) return [
      { text: '先对样例城市里的番禺七站做失分分析。G07 不是最高级，用来看为什么丢分、怎么升级。' },
      { tool: 'station_diagnose', input: { station: 'G07', city: '广州' } },
    ]
    if (!calledTool(ctx.messages, 'score_simulate')) {
      const runId = diagnoseRunId(ctx.lastToolResult)
      return [
        { text: '失分最大的考核项按剧本用“复合严重超时率”，求升到下一级的最小度量改动。' },
        { tool: 'score_simulate', input: { station: 'G07', city: '广州', nextGrade: '复合严重超时率', ...(runId ? { runId } : {}) } },
      ]
    }
    return [{ text: diagnoseReply(ctx.lastToolResult) }]
  },
}

function scenarioFor(prompt) {
  if (prompt.includes('确认应用决策提案')) return 'apply'
  if (prompt.includes('对账')) return 'reconcile'
  if (/导入\s*(上海|东莞|中山|南昌|太原|宁波|岳阳|长沙)/.test(prompt)) return 'importCity'
  if (prompt.includes('公式改成')) return 'formula'
  if (prompt.includes('不该再扣虚假单')) return 'objection'
  if (prompt.includes('为什么丢分') || prompt.includes('怎么升级')) return 'stationDiagnose'
  if (prompt.includes('导出')) return 'export'
  if (prompt.includes('导入')) return 'import'
  if (prompt.includes('对比')) return 'diff'
  return 'analysis'
}

function textOf(content) {
  if (typeof content === 'string') return content
  return content.filter(block => block.type === 'text').map(block => block.text).join('\n')
}

/** Text of the latest tool result in the request. */
function lastToolResultText(messages) {
  for (const message of [...messages].reverse()) {
    if (message.role !== 'user' || typeof message.content === 'string') continue
    const result = message.content.filter(block => block.type === 'tool_result').at(-1)
    if (!result) continue
    return typeof result.content === 'string' ? result.content : (result.content ?? []).map(block => block.text ?? '').join('\n')
  }
  return ''
}

/** Latest real prompt and the tool results that followed it. */
function position(messages) {
  let prompt = ''
  let results = 0
  for (const message of messages) {
    if (message.role !== 'user') continue
    const content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content
    const toolResults = content.filter(block => block.type === 'tool_result').length
    // Runtime context, the skill catalog and an invoked skill's body ride along in the user message; only the user's words name the task.
    const text = textOf(content.filter(block => block.type !== 'text' || !/^(Current runtime context|Time sampled|<system-reminder>|<skill_content)/.test(block.text)))
    if (toolResults > 0) { results += toolResults; continue }
    // Runtime and time context arrive as user messages too; only a prompt
    // that names a task resets the step counter.
    if (/导入|分析|准时率|对比|导出|站点|虚假单|对账|确认应用决策提案|为什么丢分|怎么升级/.test(text) && !text.startsWith('Current runtime context') && !text.startsWith('Time sampled')) {
      prompt = text
      results = 0
    }
  }
  return { prompt, results }
}

function sse(res, payload) {
  res.write(`event: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`)
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function stream(res, blocks, callBase) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  sse(res, { type: 'message_start', message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: 'deepseek-mock', content: [], usage: { input_tokens: 1200, output_tokens: 0 } } })
  let index = 0
  let toolUse = false
  for (const block of blocks) {
    if (block.thinking !== undefined) {
      sse(res, { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '' } })
      for (const piece of block.thinking.match(/.{1,12}/gsu) ?? []) {
        sse(res, { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: piece } })
        await sleep(15)
      }
      sse(res, { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'mock' } })
      sse(res, { type: 'content_block_stop', index })
    } else if (block.text !== undefined) {
      sse(res, { type: 'content_block_start', index, content_block: { type: 'text', text: '' } })
      for (const piece of block.text.match(/.{1,8}/gsu) ?? []) {
        sse(res, { type: 'content_block_delta', index, delta: { type: 'text_delta', text: piece } })
        await sleep(12)
      }
      sse(res, { type: 'content_block_stop', index })
    } else {
      toolUse = true
      const json = JSON.stringify(block.input)
      sse(res, { type: 'content_block_start', index, content_block: { type: 'tool_use', id: `${callBase}_${index}`, name: block.tool, input: {} } })
      for (const piece of json.match(/.{1,40}/gsu) ?? []) {
        sse(res, { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: piece } })
        await sleep(8)
      }
      sse(res, { type: 'content_block_stop', index })
    }
    index += 1
  }
  sse(res, { type: 'message_delta', delta: { stop_reason: toolUse ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 180 } })
  sse(res, { type: 'message_stop' })
  res.end()
}

createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/messages')) {
    res.writeHead(404).end('{}')
    return
  }
  let body = ''
  for await (const chunk of req) body += chunk
  const request = JSON.parse(body)
  const tools = Array.isArray(request.tools) ? request.tools.length : 0
  if (tools === 0) {
    // Auxiliary requests such as Session titles.
    const prompt = position(request.messages ?? []).prompt
    const title = prompt.includes('对账') ? '广州 10 月对账' : /导入\s*上海/.test(prompt) ? '导入上海考核方案' : prompt.includes('公式改成') ? '修改准时率公式' : prompt.includes('确认应用决策提案') ? '应用决策提案' : prompt.includes('不该再扣虚假单') ? '准时率不该再扣虚假单' : (prompt.includes('为什么丢分') || prompt.includes('怎么升级')) ? '站点为什么丢分、怎么升级' : prompt.includes('导入') ? '导入 10 月考核方案' : prompt.includes('对比') ? '广州与深圳方案对比' : '10 月上旬准时率低分站点'
    await stream(res, [{ text: title }], 'aux')
    return
  }
  const { prompt, results } = position(request.messages ?? [])
  const scenario = scenarioFor(prompt)
  const ctx = { prompt, results, lastToolResult: lastToolResultText(request.messages ?? []), messages: request.messages ?? [] }
  const flow = DYNAMIC_FLOWS[scenario]
  const steps = DYNAMIC[scenario] ?? SCENARIOS[scenario]
  const entry = flow ? undefined : steps[Math.min(results, steps.length - 1)]
  const step = flow ? flow(ctx) : typeof entry === 'function' ? entry(ctx) : entry
  process.stdout.write(`${new Date().toISOString()} ${scenario} step ${results} tools=${tools}\n`)
  await stream(res, step, `call_${scenario}_${results}`)
}).listen(port, '127.0.0.1', () => { process.stdout.write(`scripted llm on ${port}\n`) })
