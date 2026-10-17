// Scripted Messages-compatible SSE server for the workbench demo. Each request
// is answered by the scenario its first user prompt selects and by how many
// tool results have arrived since the latest prompt.
import { createServer } from 'node:http'

const port = Number(process.argv[2] ?? 8790)

const MEASURES = ['推配送订单数', '准时送达订单数']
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
    [
      { tool: 'score_compute', input: { resultId: 'res_ontime_1012' } },
    ],
    [
      { text: '再看低分站点是否集中在某几天。这是探索查询，结果按临时口径标注。' },
      { tool: 'sql_query', input: { sql: DAILY_SQL } },
    ],
    [
      { tool: 'render', input: { components: [
        { type: 'conclusion', refs: ['res_ontime_score_1012'] },
        { type: 'table', ref: 'res_ontime_score_1012', where: 'score < 80' },
        { type: 'distribution', ref: 'res_ontime_score_1012' },
        { type: 'trend', ref: 'tmp_daily_1012' },
        { type: 'tree', metric: '配送准时率', object: 'worst' },
        { type: 'bars', ref: 'res_ontime_1012', limit: 6 },
      ] } },
    ],
    [
      { text: '分析结果如下：结论、证据、假设与口径、疑点按固定顺序排列，带下划线的数字可以点开看计算过程。需要的话，我可以把这 23 个站点按合作商拆开，或导出 Excel 给业务方。' },
    ],
  ],
  export: [
    [
      { tool: 'export_excel', input: { resultIds: ['res_ontime_1012', 'res_ontime_score_1012'] } },
    ],
    [
      { text: '已导出，工作簿里带“口径说明”工作表，列出指标、公式、方案版本、数据批次、trace_id 和本次假设，离开平台也能看懂数字的来源。' },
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

function scenarioFor(prompt) {
  if (prompt.includes('导出')) return 'export'
  if (prompt.includes('导入')) return 'import'
  if (prompt.includes('对比')) return 'diff'
  return 'analysis'
}

function textOf(content) {
  if (typeof content === 'string') return content
  return content.filter(block => block.type === 'text').map(block => block.text).join('\n')
}

/** Latest real prompt and the tool results that followed it. */
function position(messages) {
  let prompt = ''
  let results = 0
  for (const message of messages) {
    if (message.role !== 'user') continue
    const content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content
    const toolResults = content.filter(block => block.type === 'tool_result').length
    const text = textOf(content)
    if (toolResults > 0) { results += toolResults; continue }
    // Runtime and time context arrive as user messages too; only a prompt
    // that names a task resets the step counter.
    if (/导入|分析|准时率|对比|导出|站点/.test(text) && !text.startsWith('Current runtime context') && !text.startsWith('Time sampled')) {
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
    const title = prompt.includes('导入') ? '导入 10 月考核方案' : prompt.includes('对比') ? '广州与深圳方案对比' : '10 月上旬准时率低分站点'
    await stream(res, [{ text: title }], 'aux')
    return
  }
  const { prompt, results } = position(request.messages ?? [])
  const scenario = scenarioFor(prompt)
  const steps = SCENARIOS[scenario]
  const step = steps[Math.min(results, steps.length - 1)]
  process.stdout.write(`${new Date().toISOString()} ${scenario} step ${results} tools=${tools}\n`)
  await stream(res, step, `call_${scenario}_${results}`)
}).listen(port, '127.0.0.1', () => { process.stdout.write(`scripted llm on ${port}\n`) })
