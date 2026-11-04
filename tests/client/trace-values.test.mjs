// 计算过程面板的数字写法按 ui-guidelines 4.11：分数一位小数带“分”，其他最多 4 位小数、千分位。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { show, showInput } from '../../client-ui/src/client/trace/trace-values.ts'

test('分数和总分一位小数，106 写成 106.0 分', () => {
  assert.equal(show({ kind: 'total', value: 106 }), '106.0 分')
  assert.equal(show({ kind: 'score', value: 99.94 }), '99.9 分')
  assert.equal(show({ kind: 'metric', value: 0.912345 }), '0.9123')
  assert.equal(show({ kind: 'measure', value: 12345 }), '12,345')
  assert.equal(show({ kind: 'grade', value: '优秀' }), '优秀')
  assert.equal(show({ kind: 'metric', value: null }), '—')
})

test('输入值最多 4 位小数', () => {
  assert.equal(showInput(106.02291), '106.0229')
  assert.equal(showInput(null), '—')
  assert.equal(showInput('B'), 'B')
})
