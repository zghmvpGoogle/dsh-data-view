// F4.2 置灰写原因、F4.3 长等待：原因和计时文字由视图模型函数给出。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computePhase, elapsedText, ELAPSED_AFTER_MS, secondsText } from '../../client-ui/src/client/parts/elapsed.ts'
import { disabledReason } from '../../client-ui/src/client/results/disabled.ts'
import { busyReason } from '../../client-ui/src/client/library/measures/editor.ts'

test('超过 2 秒才出计时，写阶段和已用秒数', () => {
  assert.equal(ELAPSED_AFTER_MS, 2000)
  assert.equal(elapsedText(1999, '正在计算'), null)
  assert.equal(elapsedText(2000, '正在计算'), '正在计算，已用 2 秒')
  assert.equal(elapsedText(65_400), '已用 1 分 5 秒')
  assert.equal(elapsedText(Number.NaN), null)
  assert.equal(secondsText(59_999), '59 秒')
  assert.equal(computePhase('sample'), '正在计算')
  assert.equal(computePhase('warehouse'), '正在取数和计算')
  assert.equal(computePhase(undefined), '正在取数和计算')
})

test('不能重算的结果写原因文字；能用时不写', () => {
  assert.equal(disabledReason(false, '这条结果不能按原条件重算'), '这条结果不能按原条件重算')
  assert.equal(disabledReason(true, '这条结果不能按原条件重算'), null)
  assert.equal(disabledReason(false, '  '), null)
})

test('映射编辑器忙时写哪个操作在进行', () => {
  assert.equal(busyReason(''), null)
  assert.equal(busyReason('trial'), '正在试算，完成后其他按钮才能用')
  assert.equal(busyReason('save'), '正在保存，完成后其他按钮才能用')
  assert.equal(busyReason('other'), '正在处理，完成后其他按钮才能用')
})
