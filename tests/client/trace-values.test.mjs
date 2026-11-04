// 计算过程面板的数字写法按 ui-guidelines 4.11：分数一位小数带“分”，其他最多 4 位小数、千分位。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { missingLine, show, showInput, stepLabels } from '../../client-ui/src/client/trace/trace-values.ts'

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

// 计算过程的步骤名和“无法计算”原因（合成的 trace 结构，不是真实数据）
const leaf = (id, object, kind, missing) => ({ id, object, kind, rule: '', inputs: [], overrides: [], decisionKeys: [], value: missing ? null : 1, children: [], ...(missing ? { missing: { kind: 'missing-measure', detail: missing } } : {}) })
const names = { aggregation_total: '总分', grade_monthly: '月度评级', score_safety: '安全管理', score_on_time: '配送准时率', red_light_passes: '闯红灯通过路口次数' }

test('步骤名：和上一级或同级同名的步骤用上一级给它的输入名', () => {
  const weighted = { ...leaf('S/total/weighted', 'aggregation_total', 'total'), children: [leaf('S/score/score_on_time', 'score_on_time', 'score')] }
  const adjust = { ...leaf('S/total/adjust', 'aggregation_total', 'total', '「安全管理」不可计算：缺少度量「闯红灯通过路口次数」'), children: [leaf('S/score/score_safety', 'score_safety', 'score', '缺少度量「闯红灯通过路口次数」')] }
  const total = { ...leaf('S/total/aggregation_total', 'aggregation_total', 'total', '「安全管理」不可计算：缺少度量「闯红灯通过路口次数」'),
    inputs: [{ name: '权重项得分', value: 79.9, from: 'S/total/weighted' }, { name: '调分', value: null, from: 'S/total/adjust' }], children: [weighted, adjust] }
  assert.deepEqual([...stepLabels(total, names)], [['S/total/weighted', '权重项得分'], ['S/total/adjust', '调分']])
  const grade = { ...leaf('S/grade/grade_monthly', 'grade_monthly', 'grade', '无法评级'), inputs: [{ name: '总分', value: null, from: total.id }], children: [total] }
  assert.deepEqual([...stepLabels(grade, names)], [[total.id, '总分']], '名字不重复时照用对象名')
  assert.deepEqual([...stepLabels(weighted, names)], [['S/score/score_on_time', '配送准时率']])

  assert.equal(missingLine(grade), '无法计算：无法评级。原因：「安全管理」不可计算：缺少度量「闯红灯通过路口次数」')
  assert.equal(missingLine(total), '无法计算：「安全管理」不可计算：缺少度量「闯红灯通过路口次数」', '自己的话已经写了原因')
  assert.equal(missingLine(adjust.children[0]), '无法计算：缺少度量「闯红灯通过路口次数」')
  assert.equal(missingLine(weighted), null)
  const bare = { ...leaf('S/grade/x', 'grade_monthly', 'grade', '无法评级'), children: [leaf('S/total/y', 'aggregation_total', 'total')] }
  assert.equal(missingLine(bare), '无法计算：无法评级', '下一级都算出来了：只写自己的')
})
