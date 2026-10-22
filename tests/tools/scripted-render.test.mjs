// The scripted demo must cite real result ids. Fixture ids are not valid under the render / export_excel contract.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { describe, test } from 'node:test'
import { REPO } from '../host/temp-library.mjs'

const RES = 'res_delivery_on_time_rate@run-aaaaaaaaaaaa'
const SCORE = 'sc_score_delivery_on_time_rate@run-aaaaaaaaaaaa'

function start() {
  const port = 18000 + (process.pid % 20000)
  const child = spawn(process.execPath, ['demo/scripted-llm.mjs', String(port)], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] })
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('scripted llm did not start')), 8000)
    let buf = ''
    child.stdout.on('data', chunk => {
      buf += chunk
      if (buf.includes('scripted llm')) { clearTimeout(timer); resolve() }
    })
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`scripted llm exited ${code}`)) })
  })
  return { port, child, ready, stop: () => child.kill() }
}

async function ask(port, messages) {
  const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tools: [{ name: 'demo' }], messages }),
  })
  const text = await res.text()
  const tools = []
  const texts = []
  let name = ''
  let json = ''
  let textBuf = ''
  for (const block of text.split('\n\n')) {
    const dataLine = block.split('\n').find(line => line.startsWith('data: '))
    if (!dataLine) continue
    const data = JSON.parse(dataLine.slice(6))
    if (data.type === 'content_block_start' && data.content_block?.type === 'tool_use') {
      name = data.content_block.name
      json = ''
    } else if (data.type === 'content_block_start' && data.content_block?.type === 'text') {
      textBuf = ''
    } else if (data.type === 'content_block_delta' && data.delta?.type === 'input_json_delta') {
      json += data.delta.partial_json
    } else if (data.type === 'content_block_delta' && data.delta?.type === 'text_delta') {
      textBuf += data.delta.text
    } else if (data.type === 'content_block_stop' && name) {
      tools.push({ name, input: JSON.parse(json || '{}') })
      name = ''
    } else if (data.type === 'content_block_stop' && textBuf) {
      texts.push(textBuf)
      textBuf = ''
    }
  }
  return { tools, texts }
}

function toolResult(id, body) {
  return { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: body }] }
}
function assistantTool(name, input, id) {
  return { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }
}

describe('scripted render and export cite real result ids', () => {
  test('analysis render and export do not use fixture ids', async () => {
    const server = start()
    await server.ready
    try {
      const messages = [{ role: 'user', content: [{ type: 'text', text: '分析 10 月上旬配送准时率低于 80 的站点' }] }]
      const calls = []
      for (let i = 0; i < 10; i++) {
        const step = await ask(server.port, messages)
        const tool = step.tools[0]
        if (!tool) {
          calls.push({ name: 'text', text: step.texts.join('') })
          break
        }
        calls.push(tool)
        const id = `call_${i}`
        let body = '{}'
        if (tool.name === 'metric_compute') body = JSON.stringify({ resultId: RES, runId: 'run-aaaaaaaaaaaa' })
        if (tool.name === 'score_compute') body = JSON.stringify({ resultId: SCORE, runId: 'run-aaaaaaaaaaaa' })
        messages.push(assistantTool(tool.name, tool.input, id), toolResult(id, body))
      }
      const render = calls.find(c => c.name === 'render')
      assert.ok(render, `no render call: ${calls.map(c => c.name).join(' → ')}`)
      const refs = JSON.stringify(render.input)
      assert.match(refs, new RegExp(SCORE))
      assert.match(refs, new RegExp(RES))
      assert.doesNotMatch(refs, /res_ontime_/)
      const score = calls.find(c => c.name === 'score_compute')
      assert.equal(score.input.resultId, RES)

      const continued = [...messages, { role: 'user', content: [{ type: 'text', text: '请导出给业务方' }] }]
      const exported = await ask(server.port, continued)
      assert.equal(exported.tools[0]?.name, 'export_excel')
      assert.deepEqual(exported.tools[0].input.resultIds.sort(), [RES, SCORE].sort())
      assert.doesNotMatch(JSON.stringify(exported.tools[0].input), /res_ontime_/)

      const fresh = [{ role: 'user', content: [{ type: 'text', text: '请导出 Excel' }] }]
      const first = await ask(server.port, fresh)
      assert.equal(first.tools[0]?.name, 'metric_compute')
      assert.doesNotMatch(JSON.stringify(first.tools[0].input), /res_ontime_/)
      const afterMetric = [
        ...fresh,
        assistantTool('metric_compute', first.tools[0].input, 'm'),
        toolResult('m', JSON.stringify({ resultId: RES })),
      ]
      const second = await ask(server.port, afterMetric)
      assert.equal(second.tools[0]?.name, 'score_compute')
      assert.equal(second.tools[0].input.resultId, RES)
      const afterScore = [
        ...afterMetric,
        assistantTool('score_compute', second.tools[0].input, 's'),
        toolResult('s', JSON.stringify({ resultId: SCORE })),
      ]
      const third = await ask(server.port, afterScore)
      assert.equal(third.tools[0]?.name, 'export_excel')
      assert.ok(third.tools[0].input.resultIds.includes(SCORE))
      assert.doesNotMatch(JSON.stringify(third.tools[0].input), /res_ontime_/)
    } finally { server.stop() }
  })
})
