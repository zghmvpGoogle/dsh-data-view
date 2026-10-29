// Lineage popover navigation (client-ui/src/client/lineage/present.ts) and the fixed card columns.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { columnContextOf, sourceConclusion, sourceRows, stepFor, stepOf } from '../../client-ui/src/client/lineage/present.ts'
import { DIFF_COLUMNS, PATCH_COLUMNS, proposalStationColumns } from '../../client-ui/src/client/lineage/fixed-columns.ts'
import { reconcileColumns } from '../../tools/src/reconcile.ts'

const delta = { node: { kind: 'derived', kindLabel: '工具计算', name: '差异', facts: [], formula: [{ text: '差异 = ' }, { text: '引擎值', ref: { column: 'engine' } }] } }
const columns = columnContextOf([
  { key: 'engine', label: '引擎值', lineage: { versionId: 'v1', id: 'total' } },
  { key: 'delta', label: '差异', lineage: delta },
  { key: 'note', label: '说明' },
])

test('steps: library link, inline node, sibling column', () => {
  assert.deepEqual(stepOf({ versionId: 'v1', id: 'total' }, '', 'engine'), { kind: 'lib', versionId: 'v1', id: 'total', name: '', column: 'engine' })
  const root = stepOf(delta, '', 'delta')
  assert.equal(root.kind, 'node')
  assert.deepEqual(stepFor({ column: 'engine' }, '引擎值', columns, [root]), { kind: 'lib', versionId: 'v1', id: 'total', name: '引擎值', column: 'engine' })
  assert.equal(stepFor({ node: delta.node }, '差异', columns, [root]).kind, 'node')
  assert.deepEqual(stepFor({ versionId: 'v2', id: 'grade' }, '评级', columns, [root]), { kind: 'lib', versionId: 'v2', id: 'grade', name: '评级' })
})

test('steps: a column already open, an unknown column and a column without lineage lead nowhere', () => {
  const root = stepOf(delta, '', 'delta')
  assert.equal(stepFor({ column: 'delta' }, '差异', columns, [root]), null)
  assert.equal(stepFor({ column: 'missing' }, '?', columns, [root]), null)
  assert.equal(stepFor({ column: 'note' }, '说明', columns, [root]), null)
})

test('field leaf with group by reads like a mapping', () => {
  const source = { dataSource: '合成数仓', synthetic: true, sample: false, table: 'orders', columns: ['超时单量'], expression: 'sum("超时单量")', groupBy: ['站点ID'], filter: '"日期" >= \'2026-10-01\'' }
  assert.equal(sourceConclusion(source), '取自 orders 的「超时单量」，按「站点ID」求和')
  assert.deepEqual(sourceRows(source).map(row => row.label), ['数据源', '数据库表', '用到的列', '汇总粒度', '筛选条件'])
  assert.equal(sourceRows(source).find(row => row.label === '汇总粒度').value, '按 「站点ID」 分组')
})

test('fixed card columns all have lineage; proposal stations open the current version', () => {
  for (const key of ['type', 'target', 'before', 'after']) assert.equal(DIFF_COLUMNS[key].node.kind, 'text')
  for (const key of ['object', 'field', 'change']) assert.equal(PATCH_COLUMNS[key].node.kind, 'text')
  const stations = proposalStationColumns('v1')
  assert.deepEqual(stations.station, { versionId: 'v1', id: 'station' })
  assert.deepEqual(stations.total.node.formula[1].ref, { versionId: 'v1', id: 'total' })
  assert.deepEqual(stations.net.node.formula[1].ref, { versionId: 'v1', id: 'bonus' })
  assert.equal(proposalStationColumns(undefined).total.node.kind, 'text')
})

test('reconcile columns: one field links straight to its object, several fields go through 字段', () => {
  const one = reconcileColumns('v1', ['总分'], 'data/official/2026-10/广州.csv', false, 0.01)
  assert.deepEqual(one.engine, { versionId: 'v1', id: 'total' })
  assert.deepEqual(one.station, { versionId: 'v1', id: 'station' })
  assert.equal(one.official.node.file.column, '总分')
  assert.equal(one.official.node.file.synthetic, false)
  assert.deepEqual(one.delta.node.formula.map(token => token.text).join(''), '差异 = 引擎值 − 官方值')
  for (const key of ['field', 'cause', 'basis']) assert.equal(one[key].node.kind, 'text')
  const many = reconcileColumns('v1', ['总分', '评级'], '（合成官方结果）', true, 0.01)
  assert.equal(many.engine.node.kind, 'derived')
  const refs = many.engine.node.formula.filter(token => token.ref).map(token => token.ref)
  assert.deepEqual(refs, [{ column: 'field' }, { versionId: 'v1', id: 'total' }, { versionId: 'v1', id: 'grade' }])
  assert.equal(many.official.node.file.column, undefined)
  assert.equal(many.official.node.file.synthetic, true)
})
