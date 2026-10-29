// A reply that closes with a Markdown table is sent back once per turn to put the table into render.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkProseTables, proseTables } from '../../guards/src/checks.ts'
import { apply } from '../../guards/src/index.ts'
import { fakeContext } from './fake-context.mjs'

const report = [
  '总体结论：可以做分析。',
  '',
  '| 检查项 | 结果 | 说明 |',
  '|---|:---:|---|',
  '| 考核范围 | ✅ 60 站 | 排除 Z001 |',
  '',
  '站点\t月度汇总\t引擎',
  '站点 | 月度汇总 | 引擎 | 差',
  '--- | --- | --- | ---',
  '南沙012 | 84.62% | 85.52% | +0.90pp',
].join('\n')

test('Markdown tables in a reply are found by their separator row', () => {
  assert.deepEqual(proseTables(report), ['| 检查项 | 结果 | 说明 |', '站点 | 月度汇总 | 引擎 | 差'])
  const check = checkProseTables(report)
  assert.equal(check.ok, false)
  assert.match(check.message, /2 张 Markdown 表格（表头：检查项｜结果｜说明；站点｜月度汇总｜引擎｜差）/)
  assert.match(check.message, /render 的 table 组件/)
  assert.match(checkProseTables(report, 'answer').message, /answer 的 tables/, 'the answer reply mode names its own card')
})

test('text with pipes or rules but no table passes', () => {
  for (const text of ['准时率 | 超时率 都正常', '结论\n---\n下一步', 'a | b\n- 列表项', '| 一列 |\n|---|']) {
    assert.equal(checkProseTables(text).ok, true, text)
  }
  assert.equal(checkProseTables('').ok, true)
})

test('the plugin watches the reply text and leaves a reply without tables alone', async () => {
  const host = fakeContext()
  apply(host.ctx)
  assert.equal(host.hooks['session/event'].length, 1)
  assert.equal(host.hooks['agent/turn-stopping'].length, 1)
  const session = {}
  const steered = []
  const agent = { session, steer: message => steered.push(message) }
  host.hooks['session/event'][0](session, { type: 'tool/result', data: {} })
  host.hooks['session/event'][0](session, { type: 'assistant/message', data: { message: { content: [{ type: 'thinking', text: '| a | b |\n|---|---|' }, { type: 'text', text: '结论写完了。' }] } } })
  await host.hooks['agent/turn-stopping'][0]({ agent, turn: 1 })
  assert.deepEqual(steered, [])
})
