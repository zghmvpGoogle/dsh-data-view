// render tables: every header gets a lineage, and every numeric column is checked (docs/next-optimization-plan.md §14).
// Sample-city figures below are 样例数据; the sql result is 合成数据. Neither is a real assessment result.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { metricCompute } from '../../tools/src/compute.ts'
import { stationDiagnose } from '../../tools/src/diagnose.ts'
import { renderReply } from '../../tools/src/render-reply.ts'
import { saveSqlResult } from '../../tools/src/sql-results.ts'
import { tempHost } from '../host/temp-library.mjs'

const cell = (row, runId, v = row.value) => ({ v, text: String(v), tag: 'assumed', trace: row.trace, run: runId })

/** A conclusion that cites the run, and one table. */
function reply(runId, row, table) {
  return {
    components: [
      { type: 'conclusion', text: '最低的是 {low}。', numbers: { low: cell(row, runId) } },
      { type: 'table', title: '对比', ...table },
    ],
  }
}

async function lowest(t) {
  const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
  return { runId: metric.value.runId, rows: metric.value.lowest, versionId: metric.value.versionId }
}

const columnsOf = outcome => outcome.meta.evidence[0].columns
const lineageOf = (outcome, key) => columnsOf(outcome).find(column => column.key === key).lineage

describe('render column lineage', () => {
  test('a library column is checked by trace and by station; text columns are 模型撰写', async () => {
    const t = tempHost()
    try {
      const { runId, rows, versionId } = await lowest(t)
      const [a, b] = rows
      // checks are at display precision: the station compared must differ from a by more than that
      const far = rows.find(r => Math.abs(r.value - a.value) > 0.006)
      const ok = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'name', label: '站点' }, { key: 'rate', label: '配送准时率' }, { key: 'note', label: '说明' }],
        rows: [{ name: a.name, rate: cell(a, runId), note: '偏低' }, { name: b.name, rate: { v: b.value, text: String(b.value), tag: 'assumed' }, note: '偏低' }],
      }))
      assert.equal(ok.value.found, undefined, JSON.stringify(ok.value.error ?? ok.value))
      assert.deepEqual(lineageOf(ok, 'name'), { versionId, id: 'station' })
      assert.deepEqual(lineageOf(ok, 'rate'), { versionId, id: 'delivery_on_time_rate' })
      assert.equal(lineageOf(ok, 'note').node.kind, 'text')
      assert.equal(lineageOf(ok, 'note').node.description, '模型撰写，非计算结果。')

      const wrongTrace = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'name', label: '站点' }, { key: 'rate', label: '配送准时率' }],
        rows: [{ name: a.name, rate: cell(a, runId, a.value + 0.05) }],
      }))
      assert.equal(wrongTrace.value.found, false)
      assert.match(wrongTrace.value.error, /列「配送准时率」 第 1 行写的是/)

      const wrongStation = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'name', label: '站点' }, { key: 'rate', label: '配送准时率' }],
        rows: [{ name: far.name, rate: { v: a.value, text: String(a.value), tag: 'assumed' } }],
      }))
      assert.equal(wrongStation.value.found, false)
      assert.match(wrongStation.value.error, new RegExp(`运行 ${runId} 里这个站点是 ${far.value}`))
    } finally { t.cleanup() }
  })

  test('numbers with no lineage, and quoted numbers with no ref, are refused', async () => {
    const t = tempHost()
    try {
      const { runId, rows } = await lowest(t)
      const [a] = rows
      const bare = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'name', label: '站点' }, { key: 'x', label: '综合指数' }],
        rows: [{ name: a.name, x: { v: 3, text: '3', tag: 'computed' } }],
      }))
      assert.equal(bare.value.found, false)
      assert.match(bare.value.error, /列「综合指数」 有数字，但既对不上指标库对象，也没有写 formula 或 from/)

      const quoted = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'name', label: '站点' }, { key: 'line', label: '参考线' }],
        rows: [{ name: a.name, line: { v: 80, text: '80', tag: 'quoted' } }],
      }))
      assert.equal(quoted.value.found, false)
      assert.match(quoted.value.error, /是方案里的数（tag quoted），请用 ref/)
    } finally { t.cleanup() }
  })

  test('a model formula is checked row by row and shown with its operands', async () => {
    const t = tempHost()
    try {
      const { runId, rows, versionId } = await lowest(t)
      const [a, b] = rows
      const gap = r => Math.round((1 - r.value) * 10000) / 10000
      const table = gapOf => ({
        columns: [
          { key: 'name', label: '站点' },
          { key: 'rate', label: '配送准时率' },
          { key: 'gap', label: '距满分', formula: '距满分 = 1 − {配送准时率}' },
        ],
        rows: [a, b].map(r => ({ name: r.name, rate: cell(r, runId), gap: { v: gapOf(r), text: String(gapOf(r)), tag: 'computed' } })),
      })
      const ok = await renderReply(t.svc, reply(runId, a, table(gap)))
      assert.equal(ok.value.found, undefined, JSON.stringify(ok.value.error ?? ok.value))
      const node = lineageOf(ok, 'gap').node
      assert.equal(node.kind, 'model')
      assert.equal(node.verified.rows, 2)
      assert.deepEqual(node.formula.find(token => token.ref)?.ref, { column: 'rate' })

      const wrong = await renderReply(t.svc, reply(runId, a, table(r => (r === b ? gap(r) + 0.1 : gap(r)))))
      assert.equal(wrong.value.found, false)
      assert.match(wrong.value.error, /列「距满分」/)
      assert.match(wrong.value.error, /第 2 行/)

      // an operand that is not in the table: a library object of the cited run, pinned to it
      const pinned = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'name', label: '站点' }, { key: 'gap', label: '距满分', formula: `1 − {配送准时率@${runId}}` }],
        rows: [a, b].map(r => ({ name: r.name, gap: { v: gap(r), text: String(gap(r)), tag: 'computed' } })),
      }))
      assert.equal(pinned.value.found, undefined, JSON.stringify(pinned.value.error ?? pinned.value))
      assert.deepEqual(lineageOf(pinned, 'gap').node.formula.find(token => token.ref)?.ref, { versionId, id: 'delivery_on_time_rate' })

      const unknown = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'name', label: '站点' }, { key: 'gap', label: '距满分', formula: '1 − {不存在的指标}' }],
        rows: [{ name: a.name, gap: { v: gap(a), text: String(gap(a)), tag: 'computed' } }],
      }))
      assert.equal(unknown.value.found, false)
      assert.match(unknown.value.error, /公式引用 \{不存在的指标\}/)
    } finally { t.cleanup() }
  })

  test('a column derived by a tool keeps the tool lineage: by trace, or by from tb_…', async () => {
    const t = tempHost()
    try {
      const diagnosed = await stationDiagnose(t.svc, { station: '天河一站', city: '广州' })
      const runId = diagnosed.value.runId
      const item = diagnosed.value.items.find(row => row.traceId && typeof row.lost === 'number' && row.lost > 0)
      const lost = { v: item.lost, text: String(item.lost), tag: 'assumed', trace: item.traceId, run: runId }
      const conclusion = { type: 'conclusion', text: '失分 {lost}。', numbers: { lost } }
      const traced = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '失分', columns: [{ key: 'item', label: '考核项' }, { key: 'lost', label: '失分' }], rows: [{ item: item.item, lost }],
      }] })
      assert.equal(traced.value.found, undefined, JSON.stringify(traced.value.error ?? traced.value))
      assert.equal(lineageOf(traced, 'lost').node.name, '失分')
      assert.match(lineageOf(traced, 'lost').node.formula.map(token => token.text).join(''), /权重/)

      const tableId = diagnosed.value.tableId
      assert.match(tableId, /^tb_[0-9a-f]{12}$/)
      const weight = { v: item.weight, text: String(item.weight), tag: 'assumed' }
      const fromTable = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '权重', columns: [{ key: 'item', label: '考核项' }, { key: 'weight', label: '权重', from: `${tableId}:权重` }], rows: [{ item: item.item, weight }],
      }] })
      assert.equal(fromTable.value.found, undefined, JSON.stringify(fromTable.value.error ?? fromTable.value))
      assert.equal(lineageOf(fromTable, 'weight').node.name, '权重')
      assert.match(lineageOf(fromTable, 'weight').node.description, /权重迁移/)

      const wrong = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '权重', columns: [{ key: 'item', label: '考核项' }, { key: 'weight', label: '权重', from: `${tableId}:权重` }], rows: [{ item: item.item, weight: { ...weight, v: item.weight + 1, text: String(item.weight + 1) } }],
      }] })
      assert.equal(wrong.value.found, false)
      assert.match(wrong.value.error, new RegExp(`${tableId} 的「权重」是`))
    } finally { t.cleanup() }
  })

  test('a reply on sql_query results alone: columns open the query, and the data is labelled 合成数据', async () => {
    const t = tempHost()
    try {
      const sql = 'select s.station_name as 站点, sum(o.late_orders) * 1.0 / sum(o.done_orders) as 超时率 from orders o join stations s on s.id = o.station_id group by s.station_name'
      const id = saveSqlResult({ sql, columns: ['站点', '超时率'], rows: [{ 站点: '甲站', 超时率: 0.125 }, { 站点: '乙站', 超时率: 0.25 }], dataSource: '合成数仓 test.db', synthetic: true })
      const table = late => ({ type: 'table', title: '超时率', columns: [{ key: 'name', label: '站点' }, { key: 'late', label: '超时率', from: `${id}:超时率` }],
        rows: [{ name: '甲站', late: { v: late, text: String(late), tag: 'temporary' } }, { name: '乙站', late: { v: 0.25, text: '0.25', tag: 'temporary' } }] })
      const conclusion = { type: 'conclusion', text: '乙站超时率最高。', numbers: {} }
      const ok = await renderReply(t.svc, { components: [conclusion, table(0.125)] })
      assert.equal(ok.value.found, undefined, JSON.stringify(ok.value.error ?? ok.value))
      const node = lineageOf(ok, 'late').node
      assert.equal(node.kind, 'query')
      const fields = node.formula.filter(token => token.ref).map(token => [token.text, token.ref.node.source.table])
      assert.deepEqual(fields, [['late_orders', 'orders'], ['done_orders', 'orders']])
      assert.equal(node.source.synthetic, true)
      assert.ok(ok.meta.assumptions.some(a => a.text.includes('合成数据')))
      assert.match(ok.meta.batch, new RegExp(`自由查询 · ${id}`))

      const wrong = await renderReply(t.svc, { components: [conclusion, table(0.2)] })
      assert.equal(wrong.value.found, false)
      assert.match(wrong.value.error, new RegExp(`${id} 的「超时率」是 0.125`))
    } finally { t.cleanup() }
  })

  test('after 3 refusals of the same table, only two ways out are offered; a pass clears the count', async () => {
    const t = tempHost()
    try {
      const { runId, rows } = await lowest(t)
      const [a] = rows
      const bad = reply(runId, a, { columns: [{ key: 'name', label: '站点' }, { key: 'x', label: '综合指数' }], rows: [{ name: a.name, x: { v: 3, text: '3', tag: 'computed' } }] })
      const errors = []
      for (let i = 0; i < 3; i++) errors.push((await renderReply(t.svc, bad, 'session-a')).value.error)
      assert.doesNotMatch(errors[0], /只剩两种改法/)
      assert.doesNotMatch(errors[1], /只剩两种改法/)
      assert.match(errors[2], /「对比」：这张表已连续 3 次没通过列检查。只剩两种改法/)
      // another session counts on its own
      assert.doesNotMatch((await renderReply(t.svc, bad, 'session-b')).value.error, /只剩两种改法/)

      const good = reply(runId, a, { columns: [{ key: 'name', label: '站点' }], rows: [{ name: a.name }] })
      assert.equal((await renderReply(t.svc, good, 'session-a')).value.found, undefined)
      assert.doesNotMatch((await renderReply(t.svc, bad, 'session-a')).value.error, /只剩两种改法/)
    } finally { t.cleanup() }
  })
})
