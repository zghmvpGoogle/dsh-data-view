// F0.2（docs/foundation-plan.md）：有在屏会话时计算过程开在右侧栏；没有时开在页内抽屉，关闭后焦点回到数字。
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { closePageTrace, openPageTrace, pageTrace, routeTrace, subscribePageTrace } from '../../client-ui/src/client/trace/page-trace.ts'

const target = { runId: 'run-1', traceId: 'S01/total' }
afterEach(() => { closePageTrace(); delete globalThis.document })

test('有在屏会话：走右侧栏，页内抽屉不打开', () => {
  const opened = []
  assert.equal(routeTrace(target, x => { opened.push(x) }), 'sidebar')
  assert.deepEqual(opened, [target])
  assert.equal(pageTrace(), null)
})

test('没有在屏会话（右侧栏抛错）：打开页内抽屉', () => {
  const route = routeTrace(target, () => { throw new Error('sidebarRight: no session surface is mounted') })
  assert.equal(route, 'page')
  assert.deepEqual(pageTrace()?.target, target)
})

test('样例计算记录同样能进页内抽屉', () => {
  const record = { id: 't1', title: '总分' }
  routeTrace(record, () => { throw new Error('no surface') })
  assert.equal(pageTrace()?.target, record)
})

test('关闭抽屉：通知订阅者，焦点回到打开时的数字；抽屉里换步骤不改返回目标', () => {
  let focused = 0
  const number = { focus: () => { focused++ } }
  globalThis.document = { activeElement: number }
  const seen = []
  const off = subscribePageTrace(() => { seen.push(pageTrace()?.target.traceId ?? null) })
  openPageTrace(target)
  globalThis.document = { activeElement: { focus: () => { throw new Error('不该回到抽屉里的按钮') } } }
  openPageTrace({ runId: 'run-1', traceId: 'S01/item' })
  closePageTrace()
  off()
  assert.deepEqual(seen, ['S01/total', 'S01/item', null])
  assert.equal(focused, 1)
  assert.equal(pageTrace(), null)
})

test('没有打开时关闭是空操作', () => {
  let calls = 0
  const off = subscribePageTrace(() => { calls++ })
  closePageTrace()
  off()
  assert.equal(calls, 0)
})
