// Column lineage popover helpers (client-ui/src/client/lineage/present.ts): source conclusion, rows, SQL layout.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extraInputs, formatSql, formulaText, simpleAggregate, sourceConclusion, sourceRows, sourceTone } from '../../client-ui/src/client/lineage/present.ts'

const pushed = {
  dataSource: '合成数仓', synthetic: true, sample: false, table: 'report_灯塔_订单_站点', columns: ['推配单量'], expression: 'sum("推配单量")',
  keyColumn: '站点ID', dateColumn: '日期', sql: 'select "站点ID" as key, sum("推配单量") as value from "report_灯塔_订单_站点" where "日期" >= {from} and "日期" <= {to} group by "站点ID"',
  state: '已验证',
}

test('单列聚合识别为中文动作，复杂表达式不识别', () => {
  assert.deepEqual(simpleAggregate('sum("推配单量")'), { fn: '求和', column: '推配单量' })
  assert.deepEqual(simpleAggregate(' COUNT( "订单ID" ) '), { fn: '计数', column: '订单ID' })
  assert.equal(simpleAggregate('sum("a") / nullif(sum("b"), 0)'), null)
  assert.equal(simpleAggregate(undefined), null)
})

test('数据来源第一行写清表、列和聚合方式', () => {
  assert.equal(sourceConclusion(pushed), '取自 report_灯塔_订单_站点 的「推配单量」，按「站点ID」求和')
  const ratio = { ...pushed, columns: ['分子', '分母'], expression: 'sum("分子") / nullif(sum("分母"), 0)' }
  assert.equal(sourceConclusion(ratio), '取自 report_灯塔_订单_站点 的 「分子」、「分母」，按「站点ID」计算')
  const query = { ...pushed, table: 'base_站点、base_城市', columns: ['站点ID', '站点名称'], expression: undefined }
  assert.equal(sourceConclusion(query), '取自 base_站点、base_城市 的查询，用到 2 列')
  assert.equal(sourceConclusion({ ...query, table: undefined, columns: [] }), '由查询语句读出')
})

test('来源明细：简单聚合不重复计算式；复杂表达式和筛选用代码样式；时间范围用中文', () => {
  const rows = sourceRows(pushed)
  assert.deepEqual(rows.map(r => r.label), ['数据源', '数据库表', '用到的列', '汇总粒度', '时间范围'])
  assert.equal(rows.find(r => r.label === '时间范围').value, '「日期」在考核月内')
  const monthly = sourceRows({ ...pushed, dateColumn: undefined, monthColumn: '月份', expression: 'max("目标")', filter: '"类型" = \'A\'', period: 'previous' })
  assert.equal(monthly.find(r => r.label === '时间范围').value, '「月份」等于考核月，取上月')
  assert.equal(monthly.find(r => r.label === '筛选条件').code, true)
  const windowed = sourceRows({ ...pushed, window: '上月 26 日至本月 25 日' })
  assert.equal(windowed.find(r => r.label === '时间范围').value, '「日期」在上月 26 日至本月 25 日内')
  const sample = sourceRows({ ...pushed, sample: true, synthetic: false, dataSource: '样例数据' })
  assert.match(sample[0].value, /未连接数据库/)
  const complex = sourceRows({ ...pushed, expression: 'sum("a") / nullif(sum("b"), 0)' })
  assert.equal(complex.find(r => r.label === '计算式').code, true)
})

test('映射状态的标签色', () => {
  assert.equal(sourceTone('已验证'), 'ok')
  assert.equal(sourceTone('草稿'), 'warn')
  assert.equal(sourceTone('已映射'), 'neutral')
})

test('公式文字与“还用到”只列公式里没有的输入', () => {
  const node = {
    formula: [{ text: '配送客诉率' }, { text: ' = ' }, { text: '客诉单量', ref: 'complaint_orders' }, { text: ' ÷ ' }, { text: '推配送订单', ref: 'pushed_delivery_orders' }],
    inputs: [{ id: 'complaint_orders', name: '客诉单量', kind: 'measure' }, { id: 'pushed_delivery_orders', name: '推配送订单', kind: 'measure' }, { id: 'x', name: '其他', kind: 'measure' }],
  }
  assert.equal(formulaText(node.formula), '配送客诉率 = 客诉单量 ÷ 推配送订单')
  assert.deepEqual(extraInputs(node).map(i => i.id), ['x'])
  assert.equal(formulaText(undefined), '')
})

test('查询语句按子句换行，括号和引号里的 and 不拆', () => {
  assert.equal(formatSql(pushed.sql), 'select "站点ID" as key, sum("推配单量") as value\nfrom "report_灯塔_订单_站点"\nwhere "日期" >= {from}\n  and "日期" <= {to}\ngroup by "站点ID"')
  assert.equal(formatSql('select a from t where (x = 1 and y = 2) and "p and q" = 1'), 'select a\nfrom t\nwhere (x = 1 and y = 2)\n  and "p and q" = 1')
})
