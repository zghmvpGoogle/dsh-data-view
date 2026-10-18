// Data-source tags in the trace sidebar, tool cards, export card and compare page.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeDataSource } from '../../client-ui/src/client/parts/data-source.ts'

test('按运行来源和标签区分样例、合成、数仓、自定义', () => {
  assert.equal(describeDataSource('sample', '样例数据 · 广州 · 20 个站点').tag, '样例数据')
  assert.equal(describeDataSource('warehouse', '合成数仓 · 广州 · 60 个站点').tag, '合成数据')
  assert.match(describeDataSource('warehouse', '合成数仓 · 广州 · 60 个站点').note, /不是真实经营数据/)
  assert.equal(describeDataSource('warehouse', '经营数仓 · 广州 · 60 个站点').tag, '数仓数据')
  assert.equal(describeDataSource('custom', '').tag, '自定义数据')
})

test('只有卡片上的数据来源文字时按文字判断', () => {
  assert.equal(describeDataSource(null, '样例数据（engine/fixtures/sample-city.json，20 个站点）').tag, '样例数据')
  assert.equal(describeDataSource(null, '合成数仓').tag, '合成数据')
  assert.equal(describeDataSource(null, '经营数仓').tag, '数仓数据')
  assert.equal(describeDataSource(null, '').tag, '自定义数据')
})
