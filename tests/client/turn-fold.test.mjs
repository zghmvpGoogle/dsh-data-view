// F0.3（docs/foundation-plan.md）：一个回合尾部只显示最后一张回复卡，早先的回复收起；其他卡不受影响。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { foldReplies } from '../../client-ui/src/client/turn/fold.ts'
import { en, zh } from '../../client-ui/src/client/locales.ts'

const card = (callId, kind) => ({ callId, tool: kind === 'dsa/render' ? 'render' : 'x', seq: Number(callId.slice(1)), meta: { kind } })

test('两张回复卡只显示后一张，前一张收进早先的回复', () => {
  const cards = [card('c1', 'dsa/render'), card('c2', 'dsa/render')]
  const { shown, earlier } = foldReplies(cards)
  assert.deepEqual(shown.map(c => c.callId), ['c2'])
  assert.deepEqual(earlier.map(c => c.callId), ['c1'])
})

test('体检、导出等其他卡保留原位置和顺序', () => {
  const cards = [card('c1', 'dsa/health'), card('c2', 'dsa/render'), card('c3', 'dsa/export'), card('c4', 'dsa/render'), card('c5', 'dsa/render'), card('c6', 'dsa/diff')]
  const { shown, earlier } = foldReplies(cards)
  assert.deepEqual(shown.map(c => c.callId), ['c1', 'c3', 'c5', 'c6'])
  assert.deepEqual(earlier.map(c => c.callId), ['c2', 'c4'])
})

test('只有一张回复卡或没有回复卡时不收起任何卡', () => {
  assert.deepEqual(foldReplies([card('c1', 'dsa/health'), card('c2', 'dsa/render')]).earlier, [])
  assert.deepEqual(foldReplies([card('c1', 'dsa/health'), card('c2', 'dsa/export')]).shown.map(c => c.callId), ['c1', 'c2'])
  assert.deepEqual(foldReplies([]), { shown: [], earlier: [] })
})

test('同一组卡（会话回放）折叠结果相同', () => {
  const cards = [card('c1', 'dsa/render'), card('c2', 'dsa/health'), card('c3', 'dsa/render')]
  assert.deepEqual(foldReplies(cards), foldReplies(cards.map(c => ({ ...c, meta: { ...c.meta } }))))
})

test('文案中英都有', () => {
  assert.equal(zh['turn.earlierReplies'], '本回合早先的回复（{n}）')
  assert.ok(en['turn.earlierReplies'].includes('{n}'))
})
