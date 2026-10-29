// metric_query: station values are the engine's traces; a group's ratio is Σ分子 ÷ Σ分母 over its stations, never the
// mean of station ratios; what cannot be grouped says why (docs/review-2026-10-29.md §6.2). The figures are the sample
// city's (样例数据), not a real assessment result.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { metricQuery } from '../../tools/src/metric-query.ts'
import { answer } from '../../tools/src/answer/reply.ts'
import { loadRun } from '../../tools/src/run-util.ts'
import { toolTable } from '../../tools/src/tool-tables.ts'
import { tempHost } from '../host/temp-library.mjs'

async function withHost(fn) {
  const t = tempHost()
  try { return await fn(t) } finally { t.cleanup() }
}

const ok = out => {
  assert.notEqual(out.value.found, false, out.value.error)
  return out.value
}
const failed = out => {
  assert.equal(out.value.found, false, JSON.stringify(out.value).slice(0, 300))
  return out.value.error
}
const sum = values => values.reduce((a, b) => a + b, 0)

describe('metric_query · stations', () => {
  test('a station value is the engine trace, rows sorted by the first metric, every column has lineage', () => withHost(async t => {
    const value = ok(await metricQuery(t.svc, { metrics: ['配送准时率', '推配送订单'], city: '广州' }))
    const { run } = loadRun(t.svc, value.runId)
    const table = toolTable(value.tableId)
    assert.equal(table.rows.length, run.result.scores.length)
    for (const row of table.rows) {
      const st = run.input.stations.find(s => s.name === row.name).id
      const trace = run.result.traces[`${st}/metric/delivery_on_time_rate`]
      if (trace.value === null) { assert.equal(row.delivery_on_time_rate, '—', `${row.name} has no value`); continue }
      assert.equal(row.delivery_on_time_rate.v, trace.value, row.name)
      assert.equal(row.delivery_on_time_rate.trace, trace.id)
      assert.equal(row.delivery_on_time_rate.run, run.id)
      assert.equal(row.delivery_on_time_rate.tag, 'assumed', 'the sample city is 假设')
      assert.equal(row.pushed_delivery_orders.v, run.result.traces[`${st}/measure/pushed_delivery_orders`].value)
      assert.equal(row.region, run.input.stations.find(s => s.id === st).group.排名区域)
    }
    const rates = table.rows.filter(r => r.delivery_on_time_rate !== '—').map(r => r.delivery_on_time_rate.v)
    assert.deepEqual(rates, [...rates].sort((a, b) => a - b), 'default sort is the first metric ascending')
    assert.ok(table.rows.some(r => r.delivery_on_time_rate === '—'), 'the sample city has a station without the value')
    for (const column of table.columns) assert.ok(column.lineage, `${column.label} has lineage`)
    assert.match(value.cite, new RegExp(value.tableId))
  }))

  test('where, sort and limit on the station rows', () => withHost(async t => {
    const value = ok(await metricQuery(t.svc, { metrics: ['配送准时率'], where: '站点难度 = A', sort: '配送准时率 desc', limit: 3, city: '广州' }))
    const rows = toolTable(value.tableId).rows
    assert.ok(rows.length > 0 && rows.length <= 3)
    assert.ok(rows.every(r => r.difficulty === 'A'))
    const rates = rows.map(r => r.delivery_on_time_rate.v)
    assert.deepEqual(rates, [...rates].sort((a, b) => b - a))
    const low = ok(await metricQuery(t.svc, { metrics: ['配送准时率'], where: '配送准时率 < 95%', city: '广州' }))
    assert.ok(toolTable(low.tableId).rows.every(r => r.delivery_on_time_rate.v < 0.95))
    assert.match(failed(await metricQuery(t.svc, { metrics: ['配送准时率'], where: '配送准时率 < 95', city: '广州' })), /百分数/)
  }))
})

describe('metric_query · groups', () => {
  test('a ratio by 排名区域 is Σ分子 ÷ Σ分母, a 全市 row comes last, a quantity metric is the sum of station values', () => withHost(async t => {
    const value = ok(await metricQuery(t.svc, { metrics: ['配送准时率', '需求单量', '推配送订单'], by: '排名区域', city: '广州' }))
    const { run } = loadRun(t.svc, value.runId)
    const traces = run.result.traces
    const table = toolTable(value.tableId)
    const stationsOf = key => run.result.scores.map(s => s.station).filter(st => key === '全市' || run.input.stations.find(s => s.id === st).group.排名区域 === key)
    assert.equal(table.rows.at(-1).group, '全市')
    let differs = false
    for (const row of table.rows) {
      const all = stationsOf(row.group)
      assert.equal(row.stations.v, all.length)
      // a station without the metric's value is not counted in its numerator or denominator
      const group = all.filter(st => traces[`${st}/metric/delivery_on_time_rate`].value !== null)
      const input = (st, i) => traces[`${st}/metric/delivery_on_time_rate`].inputs[i].value
      const expected = sum(group.map(st => input(st, 0) - input(st, 1) - input(st, 2))) / sum(group.map(st => input(st, 0)))
      assert.ok(Math.abs(row.delivery_on_time_rate.v - expected) < 1e-12, `${row.group}: ${row.delivery_on_time_rate.v} vs ${expected}`)
      const mean = sum(group.map(st => traces[`${st}/metric/delivery_on_time_rate`].value)) / group.length
      if (Math.abs(mean - expected) > 1e-9) differs = true
      const values = id => all.map(st => traces[`${st}/${id}`]?.value).filter(v => typeof v === 'number')
      assert.equal(row.demand_orders.v, sum(values('metric/demand_orders')))
      assert.equal(row.pushed_delivery_orders.v, sum(values('measure/pushed_delivery_orders')))
    }
    assert.ok(differs, 'the sample city has a group where the mean of ratios differs, so the test can tell them apart')
    for (const column of table.columns) assert.ok(column.lineage, `${column.label} has lineage`)
    assert.equal(value.notGrouped, undefined)
  }))

  test('a one-station group equals that station; a where narrows the groups and the 全市 row', () => withHost(async t => {
    const stations = ok(await metricQuery(t.svc, { metrics: ['A类骑手人效'], city: '广州' }))
    const byStation = new Map(toolTable(stations.tableId).rows.map(r => [r.name, r.a_rider_efficiency.v]))
    const first = toolTable(stations.tableId).rows[0]
    const value = ok(await metricQuery(t.svc, { metrics: ['A类骑手人效'], by: '站点难度', where: `站点 = "${first.name}"`, city: '广州' }))
    const rows = toolTable(value.tableId).rows
    assert.deepEqual(rows.map(r => r.group), [first.difficulty, '全市'])
    for (const row of rows) assert.ok(Math.abs(row.a_rider_efficiency.v - byStation.get(first.name)) < 1e-12)
  }))

  test('what cannot be grouped is a dash with the reason', () => withHost(async t => {
    const value = ok(await metricQuery(t.svc, { metrics: ['2.1km以内单均配送时长', '排班产能满足率', '安全管理', '配送准时率'], by: '全市', city: '广州' }))
    const [row] = toolTable(value.tableId).rows
    assert.equal(row.group, '全市')
    assert.equal(row.delivery_duration_2_1km, '—')
    assert.equal(row.schedule_capacity_rate, '—')
    assert.equal(row.safety_management, '—')
    assert.equal(typeof row.delivery_on_time_rate.v, 'number')
    const reasons = value.notGrouped.join('\n')
    assert.match(reasons, /2\.1km以内单均配送时长：.*均值/)
    assert.match(reasons, /排班产能满足率：.*不是两个可相加量之比/)
    assert.match(reasons, /安全管理：.*没有单一公式/)
  }))
})

describe('metric_query · refusals and citing', () => {
  test('unknown names suggest the nearest, by a date points to sql_query, limit must be a positive integer', () => withHost(async t => {
    assert.match(failed(await metricQuery(t.svc, { metrics: ['配送准时'], city: '广州' })), /配送准时率/)
    assert.match(failed(await metricQuery(t.svc, { metrics: ['配送准时率'], by: '日期', city: '广州' })), /sql_query/)
    assert.match(failed(await metricQuery(t.svc, { metrics: ['配送准时率'], limit: 0, city: '广州' })), /正整数/)
    assert.match(failed(await metricQuery(t.svc, { city: '广州' })), /缺少 metrics/)
  }))

  test('answer cites a grouped result by its group name and copies its columns', () => withHost(async t => {
    const value = ok(await metricQuery(t.svc, { metrics: ['配送准时率'], by: '排名区域', city: '广州' }))
    const city = toolTable(value.tableId).rows.at(-1)
    const out = await answer(t.svc, {
      conclusion: '全市配送准时率 {全市}。',
      slots: { 全市: { cell: value.tableId, column: '配送准时率', row: '全市' } },
      tables: [{ title: '各区域配送准时率', from: value.tableId, columns: ['排名区域', '站数', '配送准时率'] }],
    })
    assert.notEqual(out.value.found, false, out.value.error)
    assert.equal(out.meta.conclusion.numbers.全市.v, city.delivery_on_time_rate.v)
    const table = out.meta.evidence.find(e => e.type === 'table')
    assert.equal(table.rows.length, toolTable(value.tableId).rows.length)
  }))
})
