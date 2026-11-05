// answer (render v2): the model cites cells, aggregates, formulas, library fields and traces; the tool fills every
// number (docs/review-2026-10-29.md §6.1). Sample-city figures are 样例数据; the sql results are 合成数据 written here.
// Neither is a real assessment result.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { metricCompute, scoreCompute } from '../../tools/src/compute.ts'
import { stationDiagnose } from '../../tools/src/diagnose.ts'
import { answer } from '../../tools/src/answer/reply.ts'
import { saveSqlResult } from '../../tools/src/sql-results.ts'
import { toolTable } from '../../tools/src/tool-tables.ts'
import { tempHost } from '../host/temp-library.mjs'

async function withHost(fn) {
  const t = tempHost()
  try {
    const whole = await scoreCompute(t.svc, { rule: '总分', city: '广州' })
    const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
    return await fn({ t, whole: whole.value, metric: metric.value })
  } finally { t.cleanup() }
}

const failed = out => {
  assert.equal(out.value.found, false, JSON.stringify(out.meta ?? out.value).slice(0, 400))
  return out.value.error
}
const ok = out => {
  assert.notEqual(out.value.found, false, out.value.error)
  return out.meta
}

/** A synthetic query result (合成数据) the way sql_query keeps it. */
function sql(columns, rows) {
  return saveSqlResult({ sql: `select ${columns.map(c => `"${c}"`).join(', ')} from "日报"`, columns, rows, dataSource: '合成数仓', synthetic: true })
}

describe('answer · slots', () => {
  test('cell by sort and rank, count with where, name slots go into the text, numbers keep trace and run', () => withHost(async ({ t, whole }) => {
    const meta = ok(await answer(t.svc, {
      conclusion: '{极差数} 个站点评为极差，总分最低的是 {最低站}（{最低分}分）。',
      slots: {
        极差数: { count: whole.tableId, where: '评级 = "极差"' },
        最低站: { cell: whole.tableId, column: '站点', sort: '总分 asc', rank: 1 },
        最低分: { cell: whole.tableId, column: '总分', sort: '总分 asc', rank: 1 },
      },
    }))
    const lowest = whole.lowestTotals[0]
    assert.equal(meta.conclusion.text, `{极差数} 个站点评为极差，总分最低的是 ${lowest.name}（{最低分}）。`, 'the unit after the placeholder is not doubled')
    assert.equal(meta.conclusion.numbers.极差数.v, whole.grades.极差)
    assert.equal(meta.conclusion.numbers.最低分.v, lowest.total)
    assert.equal(meta.conclusion.numbers.最低分.trace, lowest.totalTrace)
    assert.equal(meta.conclusion.numbers.最低分.run, whole.runId)
    assert.equal(meta.runId, whole.runId)
    assert.ok(meta.traceIds.includes(lowest.totalTrace))
    assert.ok(meta.risks.some(r => r.title === '样例数据，不是真实结果'), 'the tool labels the sample city')
    assert.ok(meta.assumptions.some(a => a.text.startsWith('代确认口径 ')), 'provisional decisions behind the cited total are listed')
  }))

  test('row by name, aggregates over a column, a formula over slots with a format', () => withHost(async ({ t, whole, metric }) => {
    const [a] = metric.lowest
    const meta = ok(await answer(t.svc, {
      conclusion: '{站} 配送准时率 {率}，全城中位数 {中位}，低分站占 {占比}。',
      slots: {
        站: { cell: metric.tableId, column: '站点', row: a.name },
        率: { cell: metric.tableId, column: '配送准时率', row: a.name },
        中位: { median: metric.tableId, column: '配送准时率' },
        低分: { count: whole.tableId, where: '总分 < 80' },
        全部: { count: whole.tableId },
        占比: { formula: '{低分} / {全部}', format: '0.0%' },
      },
    }))
    const n = meta.conclusion.numbers
    assert.equal(n.率.v, a.value)
    assert.equal(n.率.text, a.display)
    assert.equal(n.中位.v, metric.stats.median)
    assert.match(n.中位.text, /%$/, 'a median of a percent column is a percent')
    assert.equal(n.低分, undefined, 'slots the text does not use are not shown')
    const totals = toolTable(whole.tableId).rows.map(r => r.total.v)
    assert.equal(n.占比.v, totals.filter(v => v < 80).length / totals.length)
    assert.match(n.占比.text, /^\d+\.\d%$/)
    assert.equal(n.占比.tag, 'assumed', 'a formula over sample numbers stays 假设')
  }))

  test('a lib slot quotes the scheme; a wrong path lists the object\'s numbers', () => withHost(async ({ t, whole }) => {
    const meta = ok(await answer(t.svc, {
      conclusion: 'A 类站点的目标线是 {目标线} 分，{低分} 个站点总分低于安全线 {安全线} 分。',
      slots: {
        目标线: { lib: 'grade_monthly', path: 'lines[站点难度=A].targetLine' },
        安全线: { lib: 'grade_monthly', path: 'lines[0].safetyLine' },
        低分: { count: whole.tableId, where: '总分 < 80' },
      },
    }))
    assert.deepEqual([meta.conclusion.numbers.目标线.v, meta.conclusion.numbers.目标线.tag], [100, 'quoted'])
    assert.equal(meta.conclusion.numbers.安全线.v, 80)
    const error = failed(await answer(t.svc, { conclusion: '目标线 {x} 分。', slots: { x: { lib: 'grade_monthly', path: 'lines.A' } } }))
    assert.match(error, /lines\[0\]\.targetLine = 100（站点难度 A）/)
    assert.match(failed(await answer(t.svc, { conclusion: '{x}', slots: { x: { lib: 'grade_montly', path: 'x' } } })), /是不是「grade_monthly」/)
  }))

  test('a trace slot reads the engine value; a user slot needs its basis and is listed', () => withHost(async ({ t, metric }) => {
    const [a] = metric.lowest
    const meta = ok(await answer(t.svc, {
      conclusion: '{站}的准时率是 {率}，用户给的目标是 {目标}。',
      slots: {
        站: { cell: metric.tableId, column: '站点', row: a.name },
        率: { trace: a.trace, run: metric.runId },
        目标: { user: 0.95, format: '0%', basis: '用户问“能不能到 95%”' },
      },
    }))
    assert.deepEqual([meta.conclusion.numbers.率.v, meta.conclusion.numbers.率.trace], [a.value, a.trace])
    assert.deepEqual([meta.conclusion.numbers.目标.text, meta.conclusion.numbers.目标.tag], ['95%', 'quoted'])
    assert.ok(meta.assumptions.some(x => x.text === '用户给定：目标 = 95%（用户问“能不能到 95%”）'))
    assert.match(failed(await answer(t.svc, { conclusion: '{目标}', slots: { 目标: { user: 0.95 } } })), /要写 basis/)
  }))
})

describe('answer · tables', () => {
  test('rows by sort and limit, a formula column computed row by row with its lineage', () => withHost(async ({ t, whole }) => {
    const meta = ok(await answer(t.svc, {
      conclusion: '总分最低的是 {站}。',
      slots: { 站: { cell: whole.tableId, column: '站点', sort: '总分 asc', rank: 1 } },
      tables: [{ title: '总分最低的 5 个站点', from: whole.tableId, columns: ['站点', '总分', '评级', { header: '距 80 分', formula: '80 - {总分}' }], rows: { sort: '总分 asc', limit: 5 } }],
    }))
    const table = meta.evidence[0]
    assert.equal(table.resultId, whole.tableId)
    assert.deepEqual(table.columns.map(c => c.label), ['站点', '总分', '评级', '距 80 分'])
    assert.equal(table.rows.length, 5)
    whole.lowestTotals.slice(0, 5).forEach((s, i) => {
      assert.equal(table.rows[i].c0, s.name)
      assert.equal(table.rows[i].c1.v, s.total)
      assert.ok(Math.abs(table.rows[i].c3.v - (80 - s.total)) < 1e-9)
      assert.match(table.rows[i].c3.text, /^-?\d+\.\d 分$/)
    })
    const lineage = table.columns[3].lineage.node
    assert.equal(lineage.kind, 'model')
    assert.deepEqual(lineage.formula, [{ text: '80 − ' }, { text: '总分', ref: { column: 'c1' } }])
    assert.deepEqual(lineage.verified, { rows: 5, against: [whole.tableId] })
    assert.match(table.note, /样例数据/)
  }))

  test('rows by names keep each row\'s own values; a renamed header shows its source; an empty table is refused', () => withHost(async ({ t, metric }) => {
    const [a, b] = metric.lowest
    const meta = ok(await answer(t.svc, {
      conclusion: '{a} 和 {b} 准时率最低。',
      slots: { a: { cell: metric.tableId, column: '站点', row: a.name }, b: { cell: metric.tableId, column: '站点', row: b.name } },
      tables: [{ title: '两站', from: metric.tableId, columns: ['站点', { column: '配送准时率', header: '准时率' }], rows: [b.name, a.name] }],
    }))
    const table = meta.evidence[0]
    assert.deepEqual(table.rows.map(r => [r.c0, r.c1.v]), [[b.name, b.value], [a.name, a.value]])
    assert.equal(table.columns[1].source, `${metric.tableId} · 配送准时率`)
    // an empty table is left out and said so; a card with no number and no table is a labelled statement
    const empty = ok(await answer(t.svc, {
      conclusion: '没有。', tables: [{ title: '空', from: metric.tableId, columns: ['站点'], rows: { where: '配送准时率 > 200%' } }],
    }))
    assert.equal(empty.evidence.filter(e => e.type === 'table').length, 0)
    assert.ok(empty.risks.some(r => r.title === '「空」按条件没有行'))
    const statement = ok(await answer(t.svc, { conclusion: '指标库和数仓里都没有电瓶车故障次数。' }))
    assert.ok(statement.risks.some(r => r.title === '文字说明，没有引用计算结果'))
    assert.match(failed(await answer(t.svc, { conclusion: '共 3 次。' })), /直接写了数 3/)
  }))

  test('a join takes a column of a second result by the shared station column; a formula reads both', () => withHost(async ({ t, metric }) => {
    const [a, b] = metric.lowest
    const prev = sql(['站点', '上月准时率'], [{ 站点: a.name, 上月准时率: 0.9 }, { 站点: b.name, 上月准时率: '0.95' }])
    const meta = ok(await answer(t.svc, {
      conclusion: '{a} 比上月变化最大。',
      slots: { a: { cell: metric.tableId, column: '站点', row: a.name } },
      tables: [{
        title: '本月与上月', from: metric.tableId, join: { with: prev, on: '站点' }, rows: [a.name, b.name],
        columns: ['站点', '配送准时率', '上月准时率', { header: '变化', formula: '{配送准时率} - {上月准时率}', format: '0.00%' }],
      }],
    }))
    const table = meta.evidence[0]
    assert.deepEqual(table.rows.map(r => r.c2.v), [0.9, 0.95])
    assert.equal(table.rows[0].c2.tag, 'temporary')
    assert.ok(Math.abs(table.rows[0].c3.v - (a.value - 0.9)) < 1e-12)
    assert.equal(table.rows[0].c3.tag, 'assumed', 'the weaker tag wins: a sample number with a query number stays 假设')
    assert.equal(table.columns[2].source, `${prev} · 上月准时率`)
    assert.equal(table.columns[2].lineage.node.kind, 'query')
    assert.ok(meta.risks.some(r => r.title === '含自由查询结果（临时口径）'))
    assert.ok(meta.risks.some(r => r.title === '合成数据，不是真实结果'))
  }))

  test('sql results: where with a percent, sum and average, numbers given as text by pg', () => withHost(async ({ t }) => {
    const id = sql(['区域', '站数', '超时率'], [{ 区域: '花都', 站数: '12', 超时率: 0.08 }, { 区域: '白云', 站数: 20, 超时率: 0.03 }, { 区域: '天河', 站数: 8, 超时率: 0.05 }])
    const meta = ok(await answer(t.svc, {
      conclusion: '超时率高于 {线} 的区域有 {高} 个，共 {站} 个站，平均超时率 {均}。',
      slots: {
        线: { user: 0.04, format: '0%', basis: '用户说超时率 4% 以上算高' },
        高: { count: id, where: '超时率 > 4%' },
        站: { sum: id, column: '站数', where: '超时率 > 4%' },
        均: { avg: id, column: '超时率', format: '0.0%' },
      },
    }))
    const n = meta.conclusion.numbers
    assert.deepEqual([n.高.v, n.站.v, n.高.tag], [2, 20, 'temporary'])
    assert.ok(Math.abs(n.均.v - (0.08 + 0.03 + 0.05) / 3) < 1e-12)
    assert.equal(n.均.text, '5.3%')
    assert.equal(meta.runId, undefined, 'a card over a query has no run')
    assert.match(meta.batch, /自由查询/)
  }))
})

describe('answer · where in, join from, text columns', () => {
  test('where 列 in (…) keeps the listed values; join.from works like join.with; an aggregate on a text column says to use cell', () => withHost(async ({ t }) => {
    const id = sql(['区域', '站数'], [{ 区域: '花都', 站数: 12 }, { 区域: '白云', 站数: 20 }, { 区域: '天河', 站数: 8 }])
    const prev = sql(['区域', '上月站数'], [{ 区域: '花都', 上月站数: 10 }, { 区域: '白云', 上月站数: 18 }, { 区域: '天河', 上月站数: 9 }])
    const meta = ok(await answer(t.svc, {
      conclusion: '花都和天河共 {两区} 个站。',
      slots: { 两区: { sum: id, column: '站数', where: '区域 in (花都、天河)' } },
      tables: [{ title: '两月站数', from: id, join: { from: prev, on: '区域' }, columns: ['区域', '站数', '上月站数'] }],
    }))
    assert.equal(meta.conclusion.numbers.两区.v, 20)
    assert.deepEqual(meta.evidence[0].rows.map(r => r.c2.v), [10, 18, 9])
    assert.match(failed(await answer(t.svc, { conclusion: '{x}', slots: { x: { max: id, column: '区域' } } })), /文字列.*cell/)
    // a column on the right of a condition: compared row by row
    const both = sql(['区域', '站数', '上月站数'], [{ 区域: '花都', 站数: 12, 上月站数: 10 }, { 区域: '白云', 站数: 20, 上月站数: 18 }, { 区域: '天河', 站数: 8, 上月站数: 9 }])
    assert.equal(ok(await answer(t.svc, { conclusion: '{n} 个区域站数比上月多。', slots: { n: { count: both, where: '站数 > 上月站数' } } })).conclusion.numbers.n.v, 2)
    assert.match(ok(await answer(t.svc, { conclusion: '方案 5.4 规定的口径下 {n} 个。', slots: { n: { count: both } } })).conclusion.text, /方案 5\.4/)
    // a band or window the scheme names is not a figure; a figure next to it still is
    assert.ok(ok(await answer(t.svc, { conclusion: '{n} 个区域够到改善 10% 那档，新开站 15 天内不扣罚。', slots: { n: { count: both } } })))
    assert.match(failed(await answer(t.svc, { conclusion: '{n} 个区域，改善了 10%。', slots: { n: { count: both } } })), /10%/)
    assert.ok(ok(await answer(t.svc, { conclusion: '只取 10/1–10/31 的单，超时 8至30、30–60 两档，按方案 5.4/5.5 共 {n} 个。', slots: { n: { count: both } } })))
    // a band header of the cited result, or a range, is a name; a bare score is a figure
    const bands = sql(['区域', '低于 60 分', '60–80 分'], [{ 区域: '花都', '低于 60 分': 2, '60–80 分': 3 }])
    assert.ok(ok(await answer(t.svc, { conclusion: '花都低于 60 分的有 {n} 站，60-80 分 {m} 站。', slots: { n: { cell: bands, column: '低于60', row: '花都' }, m: { cell: bands, column: '60-80', row: '花都' } } })))
    assert.match(failed(await answer(t.svc, { conclusion: '花都有 {n} 站，均分 72 分。', slots: { n: { cell: bands, column: '低于 60 分', row: '花都' } } })), /72/)
  }))

  test('tables: a longer phrasing of one column finds it, a column nothing is close to is left out and said, no columns shows the result', () => withHost(async ({ t }) => {
    const id = sql(['站点', '总分差', '引擎奖金', '官方奖金'], [{ 站点: '天河001站', 总分差: 1.5, 引擎奖金: 100, 官方奖金: 80 }])
    const card = ok(await answer(t.svc, { conclusion: '对不上的站见下表。', tables: [{ title: '差异', from: id, columns: ['站点名称', '总分差异', '类型'] }] }))
    assert.deepEqual(card.evidence[0].columns.map(c => c.label), ['站点', '总分差'])
    assert.ok(card.risks.some(r => /「差异」的「类型」/.test(r.detail)))
    // two columns are close to 奖金: still a question back
    assert.match(failed(await answer(t.svc, { conclusion: '见下表。', tables: [{ title: '差异', from: id, columns: ['站点', '奖金'] }] })), /是不是/)
    assert.deepEqual(ok(await answer(t.svc, { conclusion: '见下表。', tables: [{ title: '差异', from: id }] })).evidence[0].columns.map(c => c.label), ['站点', '总分差', '引擎奖金', '官方奖金'])
    // the end of one column's name finds it; tb_…:列 as the result is the result
    assert.deepEqual(ok(await answer(t.svc, { conclusion: '见下表。', tables: [{ title: '差异', from: `${id}:总分差`, columns: ['站点', '分差'] }] })).evidence[0].columns.map(c => c.label), ['站点', '总分差'])
    // empty checks, and a row written as a condition
    const two = sql(['城市', '难度', '总分'], [{ 城市: '广州', 难度: 'A', 总分: 90 }, { 城市: '广州', 难度: 'B', 总分: null }, { 城市: '深圳', 难度: 'A', 总分: 70 }])
    const n = ok(await answer(t.svc, { conclusion: '{空} 个没有总分，{有} 个有，广州 A {a}。', slots: { 空: { count: two, where: '总分 is null' }, 有: { count: two, where: '总分 不为空' }, a: { cell: two, column: '总分', row: '城市 = 广州 且 难度 = A' } } })).conclusion.numbers
    assert.deepEqual([n.空.v, n.有.v, n.a.v], [1, 2, 90])
    assert.match(failed(await answer(t.svc, { conclusion: '{a}', slots: { a: { cell: two, column: '总分', row: '城市 = 广州' } } })), /有 2 行/)
    // an assumption of another kind is a premise
    assert.equal(ok(await answer(t.svc, { conclusion: '见下表。', tables: [{ title: '差异', from: id }], assumptions: [{ kind: 'data', text: '合成数仓' }] })).assumptions[0].kind, 'premise')
  }))
})

describe('answer · refusals name the closest reference', () => {
  test('unknown result, column, row and placeholder', () => withHost(async ({ t, whole }) => {
    assert.match(failed(await answer(t.svc, { conclusion: '{x}', slots: { x: { count: 'tb_000000000000' } } })), new RegExp(`可以引用的结果：.*${whole.tableId}`))
    assert.match(failed(await answer(t.svc, { conclusion: '{x}', slots: { x: { sum: whole.tableId, column: '第一失份' } } })), /是不是「第一失分」/)
    const name = whole.lowestTotals[0].name
    assert.match(failed(await answer(t.svc, { conclusion: '{x}', slots: { x: { cell: whole.tableId, column: '总分', row: name.slice(0, -1) + '号' } } })), new RegExp(`是不是「${name}`))
    assert.match(failed(await answer(t.svc, { conclusion: '{y} 个。', slots: { x: { count: whole.tableId } } })), /\{y\} 没有槽位（slots 里有：x）/)
    assert.match(failed(await answer(t.svc, { conclusion: '{x}', slots: { x: { cell: whole.tableId, column: '总分' } } })), /写 row.*或写 sort 加 rank/)
    assert.match(failed(await answer(t.svc, { conclusion: '{x}', slots: { x: { count: 'res_delivery_on_time_rate@run-000000000000' } } })), /计算结果请引用它返回的 tableId/)
  }))

  test('every error of one call is listed together', () => withHost(async ({ t, whole }) => {
    const error = failed(await answer(t.svc, {
      conclusion: '有 60 个站，{a}。',
      slots: { a: { cell: whole.tableId, column: '没有这列', row: 'x' } },
      tables: [{ title: 't', from: whole.tableId, columns: ['站点', { header: 'h', formula: '{不存在} + 1' }] }],
      risks: [{ level: 'fatal', title: 'x' }],
    }))
    for (const part of [/slots\.a：/, /tables\[0\]\.columns\[1\]：公式里的 \{不存在\}/, /risks\[0\]\.level「fatal」/, /直接写了数 60/]) assert.match(error, part)
  }))
})

describe('answer · the perturbations of the tenth round cannot be written (P1–P8)', () => {
  test('P1 / P7 / P8: a number can only be a slot; a slot that carries a value, or a typed number, is refused', () => withHost(async ({ t, whole }) => {
    const name = whole.lowestTotals[0].name
    assert.match(failed(await answer(t.svc, { conclusion: '{x}', slots: { x: { cell: whole.tableId, column: '总分', row: name, v: 99 } } })), /槽位不写值（v）/)
    assert.match(failed(await answer(t.svc, { conclusion: '{x}', slots: { x: { cell: whole.tableId, column: '总分', row: name, text: '99.0 分' } } })), /槽位不写值（text）/)
    assert.match(failed(await answer(t.svc, { conclusion: '最低分 292.71。' })), /直接写了数 292\.71/)
    const typed = failed(await answer(t.svc, { conclusion: '共 7 个站点低于 80 分，{x}。', slots: { x: { count: whole.tableId } } }))
    assert.match(typed, /直接写了数 7、80/)
    // a figure the scheme states comes with the library field to quote, and that field quotes it
    const [, lib, path] = /80 可写 \{lib: "([^"]+)", path: "([^"]+)"\}/.exec(typed) ?? []
    assert.ok(lib && path, typed)
    ok(await answer(t.svc, { conclusion: '低于 {line} 分的有 {x} 个站点。', slots: { line: { lib, path }, x: { count: whole.tableId } } }))
    // a band label is a name: 60 分钟以上 moved to 8–30 分钟档 passes, the count beside it does not
    ok(await answer(t.svc, { conclusion: '把超时 60 分钟以上的单改记到 8–30 分钟档，{x} 个站点受影响。', slots: { x: { count: whole.tableId } } }))
    assert.match(failed(await answer(t.svc, { conclusion: '把 12 单从 60 分钟以上改到 8至30分钟，{x}。', slots: { x: { count: whole.tableId } } })), /直接写了数 12：/)
  }))

  test('P2 / P4: rows are named, never written; a row that is not in the result is refused', () => withHost(async ({ t, whole }) => {
    const [a, b] = whole.lowestTotals
    const meta = ok(await answer(t.svc, { conclusion: '{x} 最低。', slots: { x: { cell: whole.tableId, column: '站点', row: a.name } }, tables: [{ title: 't', from: whole.tableId, columns: ['站点', '总分'], rows: [b.name, a.name] }] }))
    assert.deepEqual(meta.evidence[0].rows.map(r => [r.c0, r.c1.v]), [[b.name, b.total], [a.name, a.total]], 'swapping the names moves the values with them')
    assert.match(failed(await answer(t.svc, { conclusion: '{x}', tables: [{ title: 't', from: whole.tableId, columns: ['站点', '总分'], rows: [{ 站点: a.name, 总分: b.total }] }], slots: { x: { count: whole.tableId } } })), /不写单元格/)
    assert.match(failed(await answer(t.svc, { conclusion: '{x}', tables: [{ title: 't', from: whole.tableId, columns: ['站点'], rows: ['不存在站'] }], slots: { x: { count: whole.tableId } } })), /没有「不存在站」这一行/)
  }))

  test('P3 / P5: a header cannot name another column of the source; a renamed header shows the column it comes from', () => withHost(async ({ t, whole }) => {
    assert.match(failed(await answer(t.svc, {
      conclusion: '{x}', slots: { x: { count: whole.tableId } },
      tables: [{ title: 't', from: whole.tableId, columns: ['站点', { column: '第二失分', header: '第一失分' }] }],
    })), /表头「第一失分」是 tb_[0-9a-f]{12} 另一列的名字/)
    const meta = ok(await answer(t.svc, {
      conclusion: '{x}', slots: { x: { count: whole.tableId } },
      tables: [{ title: 't', from: whole.tableId, columns: ['站点', { column: '第二失分', header: '次要失分' }] }],
    }))
    assert.equal(meta.evidence[0].columns[1].source, `${whole.tableId} · 第二失分`)
  }))

  test('P6: a station count written into the text is refused; it has to be a count slot', () => withHost(async ({ t, whole }) => {
    assert.match(failed(await answer(t.svc, { conclusion: '20 个站里 {x} 个极差。', slots: { x: { count: whole.tableId, where: '评级 = "极差"' } } })), /直接写了数 20/)
    ok(await answer(t.svc, { conclusion: '{全部} 个站里 {x} 个极差。', slots: { 全部: { count: whole.tableId }, x: { count: whole.tableId, where: '评级 = "极差"' } } }))
  }))

  test('a ranked slot and a sorted table leave the 全市 total row out; a ratio column with no format shows a percent', () => withHost(async ({ t }) => {
    // 合成数据: grouped counts that end with the 全市 total, as metric_query returns them
    const id = sql(['排名区域', '刷单量', '完成单量'], [['GZ-A', 30, 10000], ['GZ-B', 12, 9000], ['GZ-C', 20, 4000], ['全市', 62, 23000]]
      .map(([区, 刷, 完]) => ({ 排名区域: 区, 刷单量: 刷, 完成单量: 完 })))
    const meta = ok(await answer(t.svc, {
      conclusion: '全市刷单 {全市}，最多的区域是 {区}。',
      slots: { 区: { cell: id, column: '排名区域', sort: '刷单量 desc', rank: 1 }, 全市: { cell: id, column: '刷单量', row: '全市' } },
      tables: [{ title: '各区域刷单', from: id, columns: ['排名区域', '刷单量', { header: '刷单率', formula: '{刷单量} / {完成单量}' }], rows: { sort: '刷单量 desc' } }],
    }))
    assert.match(meta.conclusion.text, /最多的区域是 GZ-A。/)
    assert.equal(meta.conclusion.numbers.全市.v, 62, 'a row slot can still name 全市')
    const table = meta.evidence[0]
    assert.deepEqual(table.rows.map(r => r.c0), ['GZ-A', 'GZ-C', 'GZ-B', '全市'])
    assert.deepEqual(table.rows.map(r => r.c2.text), ['0.30%', '0.50%', '0.13%', '0.27%'])
  }))

  test('a yes / no column refuses a word it never holds instead of counting 0 (h08: 评级是否一致 = 是)', () => withHost(async ({ t, whole }) => {
    // 合成数据
    const id = sql(['站点', '评级是否一致'], [{ 站点: '甲', 评级是否一致: '一致' }, { 站点: '乙', 评级是否一致: '不一致' }, { 站点: '丙', 评级是否一致: '一致' }])
    assert.match(failed(await answer(t.svc, { conclusion: '{n}', slots: { n: { count: id, where: '评级是否一致 = 是' } } })), /列「评级是否一致」的值是 一致、不一致，没有「是」/)
    const meta = ok(await answer(t.svc, { conclusion: '{n} 个一致，{m} 个极差。', slots: { n: { count: id, where: '评级是否一致 = 一致' }, m: { count: whole.tableId, where: '评级 = "不存在的评级"' } } }))
    assert.equal(meta.conclusion.numbers.n.v, 2)
    assert.equal(meta.conclusion.numbers.m.v, 0, 'a value no row has on an ordinary column is still a real 0')
  }))

  test('a percent column compared with a bare number is refused rather than read as 9000%', () => withHost(async ({ t, metric }) => {
    assert.match(failed(await answer(t.svc, { conclusion: '{x}', slots: { x: { count: metric.tableId, where: '配送准时率 < 90' } } })), /请把值写成百分数，如 90%/)
  }))

  test('a query column without a format is written by ui-guidelines 4.11: a rate as a percent, a negative with −, pg numeric text too', () => withHost(async ({ t }) => {
    // 合成数据（真实库冒烟里临时口径表写成 0.9694、-0.28）
    const id = sql(['站点', '整月准时率', '准时率差_pp', '影响_分'], [{ 站点: '甲', 整月准时率: '0.9694', 准时率差_pp: '-0.28', 影响_分: -0.3 }, { 站点: '乙', 整月准时率: 0.956, 准时率差_pp: 0.21, 影响_分: 0 }])
    const meta = ok(await answer(t.svc, { conclusion: '{n} 个站。', slots: { n: { count: id } }, tables: [{ title: 't', from: id, columns: ['站点', '整月准时率', '准时率差_pp', '影响_分'] }] }))
    const [a, b] = meta.evidence[0].rows
    assert.deepEqual([a.c1.text, a.c2.text, a.c3.text], ['96.94%', '−0.28', '−0.3'])
    assert.equal(b.c1.text, '95.60%')
    assert.equal(a.c1.v, 0.9694)
  }))

  test('a text column compared with a number is refused instead of counting 0 (真实库冒烟：站点 > 0)', () => withHost(async ({ t, whole }) => {
    assert.match(failed(await answer(t.svc, { conclusion: '{n} 个站点。', slots: { n: { count: whole.tableId, where: '站点 > 0' } } })), /列「站点」是文字，不能和数字比较；数全部行时不写 where/)
    assert.ok(ok(await answer(t.svc, { conclusion: '{n} 个站点。', slots: { n: { count: whole.tableId } } })).conclusion.numbers.n.v > 0)
  }))
})

describe('answer · diagnosis tables and explain trees', () => {
  test('a station_diagnose table with an explain tree of the item it names', () => withHost(async ({ t, metric }) => {
    const [a] = metric.lowest
    const diag = await stationDiagnose(t.svc, { station: a.name, runId: metric.runId })
    const meta = ok(await answer(t.svc, {
      conclusion: '{站} 失分最多的是 {项}（{失分}）。',
      slots: {
        站: { cell: metric.tableId, column: '站点', row: a.name },
        项: { cell: diag.value.tableId, column: '考核项', sort: '失分 desc', rank: 1 },
        失分: { cell: diag.value.tableId, column: '失分', sort: '失分 desc', rank: 1 },
      },
      tables: [{ title: '失分最多的 3 项', from: diag.value.tableId, columns: ['考核项', '得分', '失分'], rows: { sort: '失分 desc', limit: 3 } }],
      explain: [{ trace: a.trace, run: metric.runId }],
    }))
    assert.equal(meta.evidence.length, 2)
    assert.equal(meta.evidence[1].type, 'tree')
    const lost = meta.evidence[0].rows.map(r => r.c2.v)
    assert.deepEqual(lost, [...lost].sort((x, y) => y - x))
    assert.equal(meta.conclusion.numbers.失分.v, lost[0])
  }))
})
