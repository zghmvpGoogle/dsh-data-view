// 模板与用例: group by rule so a shared note is written once.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { caseGroupSummary, casePassBadge, groupCases, templateLabel } from '../../client-ui/src/client/library/cases/groups.ts'

test('用例按规则分组，说明只留一份', () => {
  const note = '示例参数：目标值 X 由灯塔下发，原文没有数值，输入为演示值，不是原文数值'
  const rows = [
    { rule: 'a', ruleName: '2.1km以内单均配送时长', template: 'piecewise_linear', note, result: 'pass', id: 1 },
    { rule: 'a', ruleName: '2.1km以内单均配送时长', template: 'piecewise_linear', note, result: 'pass', id: 2 },
    { rule: 'a', ruleName: '2.1km以内单均配送时长', template: 'piecewise_linear', note, result: 'pass', id: 3 },
    { rule: 'b', ruleName: '另一项', template: 'ratio_to_target', note: '', result: 'fail', id: 4 },
    { rule: 'b', ruleName: '另一项', template: 'ratio_to_target', note: '另一句说明', result: 'pass', id: 5 },
  ]
  const groups = groupCases(rows)
  assert.equal(groups.length, 2)
  assert.equal(groups[0].notes.length, 1)
  assert.equal(groups[0].notes[0], note)
  assert.equal(groups[0].rows.length, 3)
  assert.equal(groups[1].notes.length, 1)
  assert.equal(groups[1].notes[0], '另一句说明')
  assert.equal(caseGroupSummary(Array.from({ length: 7 }, () => ({ result: 'pass' }))), '7 条 · 全部通过')
  assert.equal(caseGroupSummary(groups[1].rows), '2 条 · 1 未通过')
  assert.equal(caseGroupSummary([{ result: 'none' }]), '1 条 · 未执行')
  assert.equal(casePassBadge(groups[0].rows).label, '3/3')
  assert.equal(casePassBadge(groups[0].rows).tone, 'ok')
  assert.equal(casePassBadge([{ result: 'none' }]).label, '未执行')
  assert.equal(templateLabel('piecewise_linear'), '分段线性')
  assert.equal(templateLabel(''), '')
  assert.equal(templateLabel('not-a-template'), '')
  for (const word of ['3/3', '未执行', '7/7']) assert.ok(word.length <= 6, word)
})
