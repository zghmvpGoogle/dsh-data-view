// Empty and copied columns the model left without `from`: render fills or checks them when the header and the rows
// identify the source. Sample-city figures are 样例数据; sql results are 合成数据. Neither is a real assessment result.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { stationDiagnose } from '../../tools/src/diagnose.ts'
import { checkRenderNumbers } from '../../guards/src/checks.ts'
import { renderReply } from '../../tools/src/render-reply.ts'
import { saveSqlResult, sqlResultsFor } from '../../tools/src/sql-results.ts'
import { saveToolTable } from '../../tools/src/tool-tables.ts'
import { tempHost } from '../host/temp-library.mjs'

const tableOf = outcome => outcome.meta.evidence[0]
const lineageOf = (outcome, key) => tableOf(outcome).columns.find(column => column.key === key).lineage
const num = (v, tag = 'computed') => ({ v, text: String(v), tag })

function lostOf(runId, item) {
  return { v: item.lost, text: String(item.lost), tag: 'assumed', trace: item.traceId, run: runId }
}

function conclusionOf(runId, item) {
  return { type: 'conclusion', text: '失分 {lost}。', numbers: { lost: lostOf(runId, item) } }
}

async function diagnosed(t) {
  const out = await stationDiagnose(t.svc, { station: '天河一站', city: '广州' })
  const item = out.value.items.find(row => row.traceId && typeof row.lost === 'number' && typeof row.weight === 'number')
  assert.ok(item, 'diagnose has an item with a loss and a weight')
  return { runId: out.value.runId, tableId: out.value.tableId, item }
}

describe('render auto from', () => {
  test('X5: empty columns of a tool table are filled as if from was written', async () => {
    const t = tempHost()
    try {
      const { runId, tableId, item } = await diagnosed(t)
      const conclusion = conclusionOf(runId, item)
      const columns = [{ name: '考核项' }, { name: '失分' }, { name: '权重' }]
      const auto = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: '失分', columns, rows: [{ 考核项: item.item }] }] })
      assert.equal(auto.value.found, undefined, JSON.stringify(auto.value.error ?? auto.value))
      assert.equal(tableOf(auto).rows[0].失分.v, item.lost)
      assert.equal(tableOf(auto).rows[0].权重.v, item.weight)
      const written = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '失分',
        columns: [{ name: '考核项' }, { name: '失分', from: `${tableId}:失分` }, { name: '权重', from: `${tableId}:权重` }],
        rows: [{ 考核项: item.item }],
      }] })
      assert.equal(written.value.found, undefined, JSON.stringify(written.value.error ?? written.value))
      assert.deepEqual(lineageOf(auto, '失分'), lineageOf(written, '失分'))
      assert.deepEqual(lineageOf(auto, '权重'), lineageOf(written, '权重'))
      assert.deepEqual(tableOf(auto).rows[0].失分, tableOf(written).rows[0].失分)
      assert.deepEqual(tableOf(auto).rows[0].权重, tableOf(written).rows[0].权重)

      // a unit in brackets is the same column (bare); lineage matches writing from on that header
      const suffixed = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '失分', columns: [{ name: '考核项' }, { name: '失分（分）' }], rows: [{ 考核项: item.item }],
      }] })
      assert.equal(suffixed.value.found, undefined, JSON.stringify(suffixed.value.error ?? suffixed.value))
      assert.equal(tableOf(suffixed).rows[0]['失分（分）'].v, item.lost)
      const suffixedFrom = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '失分', columns: [{ name: '考核项' }, { name: '失分（分）', from: `${tableId}:失分` }], rows: [{ 考核项: item.item }],
      }] })
      assert.equal(suffixedFrom.value.found, undefined, JSON.stringify(suffixedFrom.value.error ?? suffixedFrom.value))
      assert.deepEqual(lineageOf(suffixed, '失分（分）'), lineageOf(suffixedFrom, '失分（分）'))
    } finally { t.cleanup() }
  })

  test('X5: a cited sql result fills an empty column, ahead of a run tool table', async () => {
    const t = tempHost()
    try {
      const sql = 'select station_name as 站点, count(*) as 超时率 from stations group by station_name'
      const id = saveSqlResult({
        sql, columns: ['站点', '超时率'], rows: [{ 站点: '甲站', 超时率: 0.125 }, { 站点: '乙站', 超时率: 0.25 }],
        dataSource: '合成数仓 test.db', synthetic: true,
      })
      const conclusion = { type: 'conclusion', text: '乙站超时率最高。', numbers: {} }
      const rows = [{ 站点: '甲站' }, { 站点: '乙站' }]
      const auto = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '超时率', columns: [{ name: '站点', from: `${id}:站点` }, { name: '超时率' }], rows,
      }] })
      assert.equal(auto.value.found, undefined, JSON.stringify(auto.value.error ?? auto.value))
      assert.deepEqual(tableOf(auto).rows.map(row => [row.超时率.v, row.超时率.tag]), [[0.125, 'temporary'], [0.25, 'temporary']])
      const written = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '超时率', columns: [{ name: '站点', from: `${id}:站点` }, { name: '超时率', from: `${id}:超时率` }], rows,
      }] })
      assert.equal(written.value.found, undefined, JSON.stringify(written.value.error ?? written.value))
      assert.deepEqual(lineageOf(auto, '超时率'), lineageOf(written, '超时率'))

      // the same header on a tool table of the cited run loses to the cited sql result
      const { runId, item } = await diagnosed(t)
      saveToolTable('station_diagnose', runId, [
        { key: 'name', label: '站点', lineage: { node: { kind: 'text', name: '站点', facts: [], description: '站点' } } },
        { key: 'late', label: '超时率', lineage: { node: { kind: 'text', name: '超时率', facts: [], description: '测试' } } },
      ], [{ name: '甲站', late: 9 }, { name: '乙站', late: 8 }])
      const preferred = await renderReply(t.svc, { components: [conclusionOf(runId, item), {
        type: 'table', title: '超时率', columns: [{ name: '站点', from: `${id}:站点` }, { name: '超时率' }], rows,
      }] })
      assert.equal(preferred.value.found, undefined, JSON.stringify(preferred.value.error ?? preferred.value))
      assert.equal(tableOf(preferred).rows[0].超时率.v, 0.125)
      assert.equal(tableOf(preferred).rows[0].超时率.tag, 'temporary')
      assert.equal(lineageOf(preferred, '超时率').node.kind, 'query')
    } finally { t.cleanup() }
  })

  test('X5: a row that matches no source is refused, and names a from to copy', async () => {
    const t = tempHost()
    try {
      const { runId, item } = await diagnosed(t)
      const bad = await renderReply(t.svc, { components: [conclusionOf(runId, item), {
        type: 'table', title: '失分',
        columns: [{ name: '考核项' }, { name: '失分' }, { name: '权重' }],
        rows: [{ 考核项: '没有这一项' }],
      }] })
      assert.equal(bad.value.found, false)
      assert.match(bad.value.error, /列「失分」 在每一行里都没有值/)
      assert.match(bad.value.error, /可以写 from: "tb_[0-9a-f]{12}:失分"/)
    } finally { t.cleanup() }
  })

  test('X5: aligning sources with different values are not guessed', async () => {
    const t = tempHost()
    try {
      const { runId, item } = await diagnosed(t)
      saveToolTable('station_diagnose', runId, [
        { key: 'item', label: '考核项', lineage: { node: { kind: 'text', name: '考核项', facts: [], description: '考核项' } } },
        { key: 'lost', label: '失分', lineage: { node: { kind: 'text', name: '失分', facts: [], description: '测试' } } },
      ], [{ item: item.item, lost: item.lost + 1 }])
      const bad = await renderReply(t.svc, { components: [conclusionOf(runId, item), {
        type: 'table', title: '失分', columns: [{ name: '考核项' }, { name: '失分' }], rows: [{ 考核项: item.item }],
      }] })
      assert.equal(bad.value.found, false)
      assert.match(bad.value.error, /有多个同名列都能对上每一行，但值不相同/)
      assert.match(bad.value.error, /可以写 from: "tb_/)
    } finally { t.cleanup() }
  })

  test('X6: numbers copied from this session sql_query are that query column', async () => {
    const t = tempHost()
    try {
      const { runId, item } = await diagnosed(t)
      const conclusion = conclusionOf(runId, item)
      const matched = [{ 站点: '甲站', 站数: 4 }, { 站点: '乙站', 站数: 7 }]
      const save = (mark, rows = matched) => saveSqlResult({
        sql: `select station_name as 站点, ${mark} as 站数 from stations group by station_name`,
        columns: ['站点', '站数'], rows, dataSource: '合成数仓 test.db', synthetic: true, session: 's1',
      })
      const id = save(1)
      assert.equal(sqlResultsFor('s1').at(-1)?.id, id)
      assert.equal(sqlResultsFor('s2').some(result => result.id === id), false)
      const table = (n = 4, label = '站数') => ({
        type: 'table', title: '站数',
        columns: [{ name: '站点' }, { name: label }],
        rows: [{ 站点: '甲站', [label]: num(n, 'temporary') }, { 站点: '乙站', [label]: num(7, 'temporary') }],
      })
      const ok = await renderReply(t.svc, { components: [conclusion, table()] }, 's1')
      assert.equal(ok.value.found, undefined, JSON.stringify(ok.value.error ?? ok.value))
      assert.equal(lineageOf(ok, '站数').node.kind, 'query')
      assert.match(lineageOf(ok, '站数').node.facts.find(fact => fact.label === '结果').value, new RegExp(id))
      const written = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '站数',
        columns: [{ name: '站点' }, { name: '站数', from: `${id}:站数` }],
        rows: [{ 站点: '甲站', 站数: num(4, 'temporary') }, { 站点: '乙站', 站数: num(7, 'temporary') }],
      }] }, 's1')
      assert.equal(written.value.found, undefined, JSON.stringify(written.value.error ?? written.value))
      assert.deepEqual(lineageOf(ok, '站数'), lineageOf(written, '站数'))

      const other = await renderReply(t.svc, { components: [conclusion, table()] }, 's2')
      assert.equal(other.value.found, false)
      assert.match(other.value.error, /列「站数」 有数字，但既对不上指标库对象，也没有写 formula 或 from/)

      const wrong = await renderReply(t.svc, { components: [conclusion, table(99)] }, 's1')
      assert.equal(wrong.value.found, false)
      assert.match(wrong.value.error, /列「站数」 有数字，但既对不上指标库对象，也没有写 formula 或 from/)

      // a unit in brackets is the same column; among matching results the newest is the source
      const later = save(2)
      const newest = await renderReply(t.svc, { components: [conclusion, table(4, '站数（个）')] }, 's1')
      assert.equal(newest.value.found, undefined, JSON.stringify(newest.value.error ?? newest.value))
      assert.match(lineageOf(newest, '站数（个）').node.source.sql, /2 as 站数/)
      assert.equal(lineageOf(newest, '站数（个）').node.facts.find(fact => fact.label === '结果').value.includes(later), true)
      // a newer result whose numbers differ does not hide the older match
      save(3, [{ 站点: '甲站', 站数: 1 }, { 站点: '乙站', 站数: 1 }])
      const still = await renderReply(t.svc, { components: [conclusion, table()] }, 's1')
      assert.equal(still.value.found, undefined, JSON.stringify(still.value.error ?? still.value))
      assert.match(lineageOf(still, '站数').node.source.sql, /2 as 站数/)

      // with no run and nothing cited, the copied query alone grounds the reply and labels its data
      const plain = { type: 'conclusion', text: '乙站最多，{n} 个。', numbers: { n: { ...num(7, 'temporary'), from: `${later}:站数`, row: '乙站' } } }
      const alone = await renderReply(t.svc, { components: [plain, table()] }, 's1')
      assert.equal(alone.value.found, undefined, JSON.stringify(alone.value.error ?? alone.value))
      assert.ok(alone.value.dataLabels.includes('合成数据'))
      assert.ok(alone.meta.assumptions.some(a => a.text.includes('自由查询')))
      // a header that only names a query's text column grounds nothing: compute first, as before
      const textOnly = await renderReply(t.svc, { components: [{ type: 'conclusion', text: '见下表。' }, {
        type: 'table', title: '站点', columns: [{ name: '站点' }], rows: [{ 站点: '甲站' }],
      }] }, 's1')
      assert.equal(textOnly.value.found, false)
      assert.match(textOnly.value.error, /没有引用 metric_compute/)
    } finally { t.cleanup() }
  })

  test('a station count in the text that one of this session\'s queries counted is grounded on it, as temporary', async () => {
    const t = tempHost()
    try {
      const id = saveSqlResult({
        sql: 'select count(distinct station_id) as 站数, sum(late) as 超时单量 from orders',
        columns: ['站数', '超时单量'], rows: [{ 站数: 60, 超时单量: 900 }], dataSource: '合成数仓 test.db', synthetic: true, session: 's9',
      })
      const reply = text => ({ components: [
        { type: 'conclusion', text, numbers: { late: { v: 900, text: '900', tag: 'temporary', from: `${id}:超时单量` } } },
        { type: 'table', title: '合计', columns: [{ name: '站数', from: `${id}:站数` }, { name: '超时单量', from: `${id}:超时单量` }] },
      ] })
      const args = reply('在册 60 个站点合计超时 {late} 单。')
      const out = await renderReply(t.svc, args, 's9')
      assert.equal(out.value.found, undefined, JSON.stringify(out.value.error ?? out.value))
      assert.equal(checkRenderNumbers(args, out).ok, true)
      assert.equal(out.meta.conclusion.numbers.站数60.tag, 'temporary')
      // another conversation's query grounds nothing
      const other = reply('在册 60 个站点合计超时 {late} 单。')
      assert.equal(checkRenderNumbers(other, await renderReply(t.svc, other, 's8')).ok, false)
    } finally { t.cleanup() }
  })

  test('a refusal with no matching source keeps its text', async () => {
    const t = tempHost()
    try {
      const { runId, item } = await diagnosed(t)
      const lost = lostOf(runId, item)
      saveSqlResult({
        sql: 'select station_name as 站点, count(*) as 站数 from stations',
        columns: ['站点', '站数'], rows: [{ 站点: '甲站', 站数: 3 }],
        dataSource: '合成数仓 test.db', synthetic: true, session: 's1',
      })
      const reply = (table) => ({ components: [{ type: 'conclusion', text: '失分 {lost}。', numbers: { lost } }, table] })
      const numeric = '列「综合指数」 有数字，但既对不上指标库对象，也没有写 formula 或 from。自己算的列写 formula（如 "{本月配送准时率} − {上月配送准时率}"，引用同表的列、库对象、{sql_…:列名}）；整列取自工具结果写 from（"tb_…:列名"（工具返回的 tableId）、"sql_…:列名" 或结果 id）'
      const bare = await renderReply(t.svc, reply({
        type: 'table', title: '对比', columns: [{ key: 'name', label: '站点' }, { key: 'x', label: '综合指数' }],
        rows: [{ name: '甲站', x: num(3) }],
      }), 's1')
      assert.equal(bare.value.found, false)
      assert.ok(bare.value.error.includes(numeric), bare.value.error)
      assert.doesNotMatch(bare.value.error, /可以写 from/)

      const absent = '列「综合指数」 在每一行里都没有值：行的键要和列的 key 一致（这一列的 key 是「x」，第 1 行的键是「name」），或按列顺序写成数组'
      const empty = await renderReply(t.svc, reply({
        type: 'table', title: '对比', columns: [{ key: 'name', label: '站点' }, { key: 'x', label: '综合指数' }],
        rows: [{ name: '甲站' }],
      }), 's1')
      assert.equal(empty.value.found, false)
      assert.ok(empty.value.error.includes(absent), empty.value.error)
      assert.doesNotMatch(empty.value.error, /可以写 from/)
      // a key the columns do not name stands for the one empty column: it is checked as that column
      const mixed = await renderReply(t.svc, reply({
        type: 'table', title: '对比', columns: [{ key: 'name', label: '站点' }, { key: 'x', label: '综合指数' }],
        rows: [{ name: '甲站', 指数: '3' }],
      }), 's1')
      assert.equal(mixed.value.found, false)
      assert.ok(mixed.value.error.includes(numeric), mixed.value.error)
    } finally { t.cleanup() }
  })
})
