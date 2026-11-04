// F2.3（docs/foundation-plan.md）：对话卡片上的来源、取数时间和“结果不完整”提示（client-ui/src/client/views/card-origin.ts）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PARTIAL_TAG, replyOrigin, stepOrigin } from '../../client-ui/src/client/views/card-origin.ts'

const labels = { needsConfirm: '待确认', temp: '临时口径' }
const now = new Date(2026, 10, 4, 15, 0)
const at = new Date(2026, 10, 4, 14, 30).toISOString()
const partial = { unmapped: 3, measures: 37, items: 2 }
const LINE = '还有 3 个度量没有映射，2 个考核项算不出，结果不完整'

test('步骤行：数仓数据完整时一个中性标签和取数时间，没有提示', () => {
  const origin = stepOrigin({ status: 'ok', provenance: { kind: 'warehouse', label: '主数据库', fetchedAt: at, baseline: 'trial' } }, labels, now)
  assert.deepEqual(origin.tags, [{ text: '数仓数据', tone: 'neutral' }])
  assert.equal(origin.fetched, '数据取于 14:30')
  assert.equal(origin.partial, null)
})

test('步骤行：结果不完整时出“结果不完整”标签，展开后的提示和其他面同一句', () => {
  const origin = stepOrigin({ status: 'ok', provenance: { kind: 'warehouse', label: '主数据库', fetchedAt: at, baseline: 'trial', partial } }, labels, now)
  assert.deepEqual(origin.tags.map(tag => tag.text), [PARTIAL_TAG, '数仓数据'])
  assert.equal(origin.tags[0].tone, 'warn')
  assert.equal(origin.partial, LINE)
})

test('步骤行：最多两个标签，先要处理的，再提醒数据的，最后才是数仓数据', () => {
  const warehouse = stepOrigin({ status: 'warning', provenance: { kind: 'warehouse', label: '主数据库', baseline: 'trial', partial } }, labels, now)
  assert.deepEqual(warehouse.tags.map(tag => tag.text), ['临时口径', PARTIAL_TAG])
  const synthetic = stepOrigin({ status: 'assumption', dataSource: '合成数仓', provenance: { kind: 'synthetic', label: '合成数仓', baseline: 'trial', partial } }, labels, now)
  assert.deepEqual(synthetic.tags.map(tag => tag.text), ['假设', '合成数据'])
  assert.equal(synthetic.partial, LINE, '标签放不下时，展开后的提示仍在')
  const sample = stepOrigin({ status: 'assumption', dataSource: '样例数据' }, labels, now)
  assert.deepEqual(sample.tags, [{ text: '假设', tone: 'error' }, { text: '样例数据', tone: 'warn' }])
  assert.equal(sample.fetched, null, '样例数据不写取数时间')
  assert.deepEqual(stepOrigin({ status: 'assumption' }, labels, now).tags, [{ text: '待确认', tone: 'error' }])
})

test('步骤行：没有来源的卡片（查目录、改指标）没有标签和提示', () => {
  assert.deepEqual(stepOrigin({ status: 'ok' }, labels, now), { tags: [], fetched: null, partial: null })
})

test('回复卡：页脚写取数时间，结论上方写不完整提示；没有来源时都不写', () => {
  assert.deepEqual(replyOrigin({ provenance: { kind: 'warehouse', label: '主数据库', fetchedAt: at, baseline: 'trial', partial } }, now), { tags: [], fetched: '数据取于 14:30', partial: LINE })
  assert.deepEqual(replyOrigin({ provenance: { kind: 'sample', label: '样例数据', baseline: 'trial' } }, now), { tags: [], fetched: null, partial: null })
  assert.deepEqual(replyOrigin({}, now), { tags: [], fetched: null, partial: null })
})
