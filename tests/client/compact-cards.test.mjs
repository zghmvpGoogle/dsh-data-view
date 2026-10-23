// Compact chat cards (client-ui/src/client/views/compact.ts, docs/ui-guidelines.md 4.10): show the exceptions,
// merge what repeats, fold structural detail. The proposal case is the shape of a real multi-city dry run.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  basisMore, checksLead, citiesText, cityNames, evidenceTabLabels, groupCityMessages, groupLines, isTechnicalLine, splitChecks,
  splitTechnical, technicalField, topRisk, uniformBasis,
} from '../../client-ui/src/client/views/compact.ts'
import { linesFromCities } from '../../client-ui/src/client/proposals/patch-lines.ts'

test('检查只列例外：全部通过写一行，有问题时分开通过项', () => {
  const pass = [{ name: '站点名单', state: 'pass' }, { name: '负值', state: 'pass' }]
  assert.equal(checksLead(pass), '2 项检查全部通过')
  assert.equal(checksLead([]), '没有检查项')
  const mixed = [...pass, { name: '空值', state: 'warning' }, { name: '映射', state: 'fail' }, { name: '数据性质', state: 'warning' }]
  assert.equal(checksLead(mixed), '1 项未通过、2 项需注意')
  const { problems, passed } = splitChecks(mixed)
  assert.deepEqual(problems.map(c => c.name), ['空值', '映射', '数据性质'])
  assert.deepEqual(passed.map(c => c.name), ['站点名单', '负值'])
  // Import steps say done, not pass.
  assert.deepEqual(splitChecks([{ state: 'done' }, { state: 'warning' }]).passed, [{ state: 'done' }])
})

test('对账差异同项目、同归因、同依据时只说一次', () => {
  const row = (station, extra = {}) => ({ station, field: '站点名单', cause: '数据批次', note: '引擎有这个站点，官方结果里没有', decisionKeys: [], candidates: [], ...extra })
  assert.deepEqual(uniformBasis([row('G004'), row('G042'), row('G054')]), { field: '站点名单', basis: '引擎有这个站点，官方结果里没有', cause: '数据批次' })
  // One row is not a pattern; a different cause, a decision key or alternative causes keep the columns.
  assert.equal(uniformBasis([row('G004')]), null)
  assert.equal(uniformBasis([row('G004'), row('G042', { cause: '规则' })]), null)
  assert.equal(uniformBasis([row('G004'), row('G042', { decisionKeys: ['qualified-line'] })]), null)
  assert.equal(uniformBasis([row('G004'), row('G042', { candidates: [{ label: 'a' }, { label: 'b' }] })]), null)
  assert.equal(uniformBasis([]), null)
})

test('对账依据默认只露首要归因，决策和其他归因收进一行', () => {
  assert.equal(basisMore({ decisionKeys: ['a', 'b', 'c', 'd'], candidates: [1, 2, 3, 4] }), '4 条相关决策、另 2 种归因')
  assert.equal(basisMore({ decisionKeys: [], candidates: [1, 2] }), '另 1 种归因')
  assert.equal(basisMore({ decisionKeys: [], candidates: [1] }), null)
})

test('证据标签页去掉共同前缀，别的标题保持原样', () => {
  assert.deepEqual(
    evidenceTabLabels(['配送准时率 · 得分最低的站点', '配送准时率 · 得分分布', '计算过程 · 南沙012站']),
    ['得分最低的站点', '得分分布', '计算过程 · 南沙012站'],
  )
  assert.deepEqual(evidenceTabLabels(['明细', '分布']), ['明细', '分布'])
  // A prefix only one title has is not common.
  assert.deepEqual(evidenceTabLabels(['A · x', 'B · y']), ['A · x', 'B · y'])
})

test('收起的疑点行先说最重的一条风险', () => {
  assert.equal(topRisk([{ level: 'info', t: 1 }, { level: 'warning', t: 2 }, { level: 'error', t: 3 }]).t, 3)
  assert.equal(topRisk([{ level: 'info', t: 1 }, { level: 'warning', t: 2 }]).t, 2)
  assert.equal(topRisk([{ level: 'info', t: 1 }]).t, 1)
  assert.equal(topRisk([]), undefined)
})

/** A dry run of the 准时率 proposal in three versions, one of which covers two cities. */
const ast = removed => ({ op: 'div', args: [{ op: 'sub', args: [{ ref: 'pushed_delivery_orders' }, { ref: 'late_delivery_orders' }, ...(removed ? [] : [{ ref: 'fake_orders_not_late' }])] }, { ref: 'pushed_delivery_orders' }] })
const cities = ['广州', '深圳', '中山、珠海'].map(city => ({
  city,
  objects: [{
    id: 'delivery_on_time_rate', name: '配送准时率', fields: [
      { field: 'formula.ast', before: ast(false), after: ast(true) },
      { field: 'dependencies', before: ['pushed_delivery_orders', 'late_delivery_orders', 'fake_orders_not_late'], after: ['pushed_delivery_orders', 'late_delivery_orders'] },
      { field: 'formula.display', before: '(推配送订单 − 配送超时单量 − 未计入超时的虚假单量) ÷ 推配送订单', after: '(推配送订单 − 配送超时单量) ÷ 推配送订单' },
    ],
  }],
}))

test('同一处修改在各城市合并成一行，公式结构和依赖收起', () => {
  const lines = linesFromCities(cities)
  assert.equal(lines.length, 9)
  assert.equal(lines[0].city, '广州')
  assert.equal(lines[0].baseName, '配送准时率')
  assert.equal(lines[0].path, 'formula.ast')
  const groups = groupLines(lines)
  assert.equal(groups.length, 3)
  for (const group of groups) {
    assert.equal(group.line.objectName, '配送准时率')
    assert.deepEqual(group.cities, ['广州', '深圳', '中山、珠海'])
  }
  const { main, technical } = splitTechnical(groups.map(group => ({ ...group, objectName: group.line.objectName, path: group.line.path, before: group.line.before, after: group.line.after })))
  assert.deepEqual(main.map(item => item.line.path), ['formula.display'])
  assert.deepEqual(technical.map(item => technicalField(item.line)), ['公式结构', '依赖的度量'])
  assert.deepEqual(cityNames(groups[0].cities), ['广州', '深圳', '中山', '珠海'])
  assert.equal(citiesText(groups[0].cities), '4 个城市')
  assert.equal(citiesText(['广州', '深圳']), '广州、深圳')
  assert.equal(citiesText([]), '')
})

test('单城市的修改不带城市，各成一行', () => {
  const lines = linesFromCities(cities.slice(0, 1))
  assert.equal(lines[0].objectName, '配送准时率')
  assert.equal(lines[0].city, undefined)
  assert.equal(groupLines(lines).length, 3)
  assert.ok(groupLines(lines).every(group => group.cities.length === 0))
})

test('只有公式结构的修改（复制公式）不收起；数字和单词不当成 id 列表', () => {
  const copied = [{ objectName: '有效运力率', path: 'formula.ast', before: '—', after: '复制自 排班运力率 的公式' }]
  assert.deepEqual(splitTechnical(copied), { main: copied, technical: [] })
  assert.equal(isTechnicalLine({ path: 'target', before: '80', after: '100' }), false)
  assert.equal(isTechnicalLine({ path: 'direction', before: 'higher', after: 'lower' }), false)
  assert.equal(isTechnicalLine({ path: 'inputs', before: 'pushed_delivery_orders、late_delivery_orders', after: 'pushed_delivery_orders' }), true)
  assert.equal(isTechnicalLine({ path: 'name', before: '准时率', after: '配送准时率' }), false)
})

test('各城市相同的提示合并，别的提示保持原样', () => {
  const same = '样例城市 20 个站点的总分、评级、奖金都没有变化'
  const groups = groupCityMessages([`广州：${same}`, `中山、珠海：${same}`, '注意：测试文件提到了这条决策', `深圳：${same}`])
  assert.deepEqual(groups, [
    { text: same, cities: ['广州', '中山、珠海', '深圳'] },
    { text: '注意：测试文件提到了这条决策', cities: [] },
  ])
  assert.deepEqual(groupCityMessages(['广州：只此一条']), [{ text: '广州：只此一条', cities: [] }])
})
