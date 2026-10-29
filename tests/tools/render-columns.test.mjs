// render tables: every header gets a lineage, and every numeric column is checked (docs/next-optimization-plan.md §14).
// Sample-city figures below are 样例数据; the sql result is 合成数据. Neither is a real assessment result.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { metricCompute } from '../../tools/src/compute.ts'
import { stationDiagnose } from '../../tools/src/diagnose.ts'
import { renderReply } from '../../tools/src/render-reply.ts'
import { saveSqlResult } from '../../tools/src/sql-results.ts'
import { tempHost } from '../host/temp-library.mjs'

const deepFreeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const v of Object.values(value)) deepFreeze(v) }
  return value
}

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

const tableOf = outcome => outcome.meta.evidence[0]
const columnsOf = outcome => tableOf(outcome).columns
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

      // a formula column left empty is computed by the tool, at the operands' precision
      const empty = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'name', label: '站点' }, { key: 'rate', label: '配送准时率' }, { key: 'gap', label: '距满分', formula: '1 − {配送准时率}' }],
        rows: [a, b].map(r => ({ name: r.name, rate: { ...cell(r, runId), text: r.value.toFixed(4) } })),
      }))
      assert.equal(empty.value.found, undefined, JSON.stringify(empty.value.error ?? empty.value))
      const filled = tableOf(empty).rows.map(row => row.gap)
      assert.deepEqual(filled.map(c => c.tag), ['computed', 'computed'])
      assert.ok(Math.abs(filled[1].v - (1 - b.value)) < 1e-12)
      assert.equal(filled[1].text, (1 - b.value).toFixed(4))
      assert.equal(lineageOf(empty, 'gap').node.kind, 'model')
      // empty cells written as { text: '' } or { v: null } are empty too
      for (const blank of [{ text: '' }, { v: null, tag: 'computed' }, '']) {
        const written = await renderReply(t.svc, reply(runId, a, {
          columns: [{ key: 'name', label: '站点' }, { key: 'rate', label: '配送准时率' }, { key: 'gap', label: '距满分', formula: '1 − {配送准时率}' }],
          rows: [a, b].map(r => ({ name: r.name, rate: cell(r, runId), gap: blank })),
        }))
        assert.equal(written.value.found, undefined, JSON.stringify(written.value.error ?? written.value))
        assert.equal(tableOf(written).rows[0].gap.tag, 'computed', JSON.stringify(blank))
      }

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
      // 权重 and 得分 are not in this table: the formula carries their lineage, which ends at each row's rule
      const refs = lineageOf(traced, 'lost').node.formula.filter(token => token.ref).map(token => token.ref)
      assert.ok(refs.every(ref => ref.node), JSON.stringify(refs))
      const scoreRefs = refs.find(ref => ref.node.name.startsWith('得分')).node.formula.filter(token => token.ref).map(token => token.ref)
      assert.ok(scoreRefs.some(ref => ref.id === item.rule), 'the score formula opens the rule of the row')

      const keyed = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '失分', columns: [{ key: 'k', label: '考核项' }, { key: 's', label: '得分' }, { key: 'l', label: '失分' }],
        rows: [{ k: item.item, s: { v: item.score, text: String(item.score), tag: 'assumed', trace: item.traceId, run: runId }, l: lost }],
      }] })
      assert.equal(keyed.value.found, undefined, JSON.stringify(keyed.value.error ?? keyed.value))
      assert.ok(lineageOf(keyed, 'l').node.formula.some(token => token.ref?.column === 's'), '得分 points at this table\'s column')

      const tableId = diagnosed.value.tableId
      assert.match(tableId, /^tb_[0-9a-f]{12}$/)
      const weight = { v: item.weight, text: String(item.weight), tag: 'assumed' }
      // every column from the tool table: its rows are copied, traces included
      const whole = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '失分', columns: [{ name: '考核项', from: `${tableId}:考核项` }, { name: '权重', from: `${tableId}:权重` }, { name: '失分', from: `${tableId}:失分` }],
      }] })
      assert.equal(whole.value.found, undefined, JSON.stringify(whole.value.error ?? whole.value))
      assert.equal(tableOf(whole).rows.length, diagnosed.value.items.length)
      assert.ok(tableOf(whole).rows.some(row => row.失分?.trace === item.traceId))
      assert.match(lineageOf(whole, '权重').node.description, /权重迁移/)
      // the model names the rows (考核项) and leaves the from columns empty: they are filled by those rows
      const picked = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '失分', columns: [{ name: '考核项' }, { name: '权重', from: `${tableId}:权重` }, { name: '失分', from: `${tableId}:失分` }],
        rows: [{ 考核项: item.item }],
      }] })
      assert.equal(picked.value.found, undefined, JSON.stringify(picked.value.error ?? picked.value))
      assert.equal(tableOf(picked).rows[0].失分.v, item.lost)
      assert.equal(tableOf(picked).rows[0].权重.v, item.weight)
      // the gap to the regional median is a tool column: its formula opens 得分 and 区域中位数
      const gapRow = diagnosed.value.items.find(row => typeof row.score === 'number' && typeof row.regionMedian === 'number')
      const gap = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '差距', columns: [{ name: '考核项' }, { name: '与区域中位数差', from: `${tableId}:与区域中位数差` }], rows: [{ 考核项: gapRow.item }],
      }] })
      assert.equal(gap.value.found, undefined, JSON.stringify(gap.value.error ?? gap.value))
      assert.ok(Math.abs(tableOf(gap).rows[0].与区域中位数差.v - (gapRow.score - gapRow.regionMedian)) < 0.051)
      assert.match(lineageOf(gap, '与区域中位数差').node.formula.map(token => token.text).join(''), /区域中位数/)
      // a header written a little differently is the one column it fits; the city median is a column too
      const near = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '差距', columns: [{ name: '考核项' }, { name: '与区域中位数差距', from: `${tableId}:与区域中位数差距` }, { name: '全城中位数', from: `${tableId}:全城中位数` }], rows: [{ 考核项: gapRow.item }],
      }] })
      assert.equal(near.value.found, undefined, JSON.stringify(near.value.error ?? near.value))
      assert.equal(tableOf(near).rows[0].与区域中位数差距.v, tableOf(gap).rows[0].与区域中位数差.v)
      if (typeof gapRow.cityMedian === 'number') assert.ok(Math.abs(tableOf(near).rows[0].全城中位数.v - gapRow.cityMedian) < 0.051)
      assert.match(lineageOf(near, '全城中位数').node.formula.map(token => token.text).join(''), /全城/)
      // a header that fits more than one column is still refused (得 fits 得分 and nothing else is shorter; 分 fits several)
      const vague = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '差距', columns: [{ name: '考核项' }, { name: '中位数', from: `${tableId}:中位数` }], rows: [{ 考核项: gapRow.item }],
      }] })
      assert.match(vague.value.error, /没有列「中位数」/)
      const unmatched = await renderReply(t.svc, { components: [conclusion, {
        type: 'table', title: '失分', columns: [{ name: '考核项' }, { name: '失分', from: `${tableId}:失分` }], rows: [{ 考核项: '没有这一项' }],
      }] })
      assert.match(unmatched.value.error, /列「失分」 第 1 行在 tb_[0-9a-f]{12} 里对不上行/)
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
      // the text column copied from the query opens the query too; a text the model wrote stays its own
      const name = lineageOf(ok, 'name').node
      assert.equal(name.kind, 'query')
      assert.deepEqual(name.formula.filter(token => token.ref).map(token => [token.text, token.ref.node.source.table]), [['station_name', 'stations']])
      // every column from the same query: rows may be left out and are copied; bare numbers and null keep the column's tag
      const copied = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: '超时率', columns: [{ name: '站点', from: `${id}:站点` }, { name: '超时率', from: `${id}:超时率` }] }] })
      assert.equal(copied.value.found, undefined, JSON.stringify(copied.value.error ?? copied.value))
      assert.deepEqual(tableOf(copied).rows, [{ 站点: '甲站', 超时率: { v: 0.125, text: '0.125', tag: 'temporary' } }, { 站点: '乙站', 超时率: { v: 0.25, text: '0.25', tag: 'temporary' } }])
      const bare = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: '超时率', columns: [{ name: '站点' }, { name: '超时率', from: `${id}:超时率` }, { name: '备注' }], rows: [['甲站', 0.125, null], ['乙站', 0.25, { v: null, text: '' }]] }] })
      assert.equal(bare.value.found, undefined, JSON.stringify(bare.value.error ?? bare.value))
      assert.deepEqual(tableOf(bare).rows.map(row => [row.超时率.tag, row.备注]), [['temporary', '—'], ['temporary', '—']])
      // a column without from that the query has (站点) is copied from it too; one the query lacks leaves the rows to write
      const named = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: '超时率', columns: [{ name: '站点' }, { name: '超时率', from: `${id}:超时率` }] }] })
      assert.equal(named.value.found, undefined, JSON.stringify(named.value.error ?? named.value))
      assert.deepEqual(tableOf(named).rows, tableOf(copied).rows)
      assert.deepEqual(lineageOf(named, '站点'), lineageOf(copied, '站点'))
      // dsh may hand the arguments over frozen (发现 5): the inferred from goes on a copy, never on the model's column
      const frozenArgs = deepFreeze({ components: [structuredClone(conclusion), { type: 'table', title: '超时率', columns: [{ name: '站点' }, { name: '超时率', from: `${id}:超时率` }] }] })
      const frozen = await renderReply(t.svc, frozenArgs)
      assert.equal(frozen.value.found, undefined, JSON.stringify(frozen.value.error ?? frozen.value))
      assert.deepEqual(tableOf(frozen).rows, tableOf(copied).rows)
      assert.deepEqual(lineageOf(frozen, '站点'), lineageOf(copied, '站点'))
      assert.equal(frozenArgs.components[1].columns[0].from, undefined)
      const missing = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: '超时率', columns: [{ name: '备注' }, { name: '超时率', from: `${id}:超时率` }] }] })
      assert.match(missing.value.error, /表格缺少 rows（每一列都写 from 同一个/)

      const noted = table(0.125)
      noted.columns.push({ key: 'note', label: '说明' })
      noted.rows = noted.rows.map(row => ({ ...row, note: '看这里' }))
      const withNote = await renderReply(t.svc, { components: [conclusion, noted] })
      assert.equal(lineageOf(withNote, 'note').node.kind, 'text')
      assert.match(lineageOf(withNote, 'note').node.description, /模型撰写/)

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

  test('numbers written as text are checked; words in front of a number are refused; a rank column is text', async () => {
    const t = tempHost()
    try {
      const { runId, rows, versionId } = await lowest(t)
      const [a, b] = rows
      const asText = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'rank', label: '排名' }, { key: 'name', label: '站点' }, { key: 'rate', label: '配送准时率' }],
        rows: [a, b].map((r, i) => ({ rank: String(i + 1), name: r.name, rate: r.display })),
      }))
      assert.equal(asText.value.found, undefined, JSON.stringify(asText.value.error ?? asText.value))
      assert.deepEqual(lineageOf(asText, 'rate'), { versionId, id: 'delivery_on_time_rate' })
      assert.equal(lineageOf(asText, 'rank').node.kind, 'text')

      const unchecked = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'name', label: '站点' }, { key: 'x', label: '综合指数' }],
        rows: [{ name: a.name, x: '3.5' }],
      }))
      assert.equal(unchecked.value.found, false)
      assert.match(unchecked.value.error, /列「综合指数」 有数字/)

      const worded = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'name', label: '站点' }, { key: 'gap', label: '与中位数差距' }],
        rows: [{ name: a.name, gap: '低 1.2' }],
      }))
      assert.equal(worded.value.found, false)
      assert.match(worded.value.error, /第 1 行把数写成了文字「低 1.2」/)
    } finally { t.cleanup() }
  })

  test('an untraced column takes the lineage of the same column of a tool table, rows matched by the text that identifies them', async () => {
    const t = tempHost()
    try {
      const diagnosed = await stationDiagnose(t.svc, { station: '天河一站', city: '广州' })
      const runId = diagnosed.value.runId
      const items = diagnosed.value.items.filter(row => row.traceId && typeof row.lost === 'number').slice(0, 2)
      const lost = { v: items[0].lost, text: String(items[0].lost), tag: 'assumed', trace: items[0].traceId, run: runId }
      const table = median => ({
        type: 'table', title: '失分',
        columns: [{ key: 'item', label: '考核项' }, { key: 'weight', label: '权重' }, { key: 'median', label: '区域中位数（分）' }, { key: 'hit', label: '命中覆盖' }],
        rows: items.map(item => ({ item: item.item, weight: String(item.weight), median: median(item), hit: '未命中覆盖' })),
      })
      const medianOf = item => (item.regionMedian === null ? '—' : item.regionMedian.toFixed(1))
      const ok = await renderReply(t.svc, { components: [{ type: 'conclusion', text: '失分 {lost}。', numbers: { lost } }, table(medianOf)] })
      assert.equal(ok.value.found, undefined, JSON.stringify(ok.value.error ?? ok.value))
      assert.match(lineageOf(ok, 'weight').node.description, /权重迁移/)
      assert.equal(lineageOf(ok, 'median').node.name, '区域中位数')
      // the item names are the tool's, the coverage text the model's
      assert.match(lineageOf(ok, 'item').node.description, /取自本次运行的计分结果/)
      assert.match(lineageOf(ok, 'hit').node.description, /模型撰写/)

      // a weight the model tagged quoted (a scheme number) takes the tool's weight column too
      const quotedTable = table(medianOf)
      quotedTable.rows = quotedTable.rows.map((row, i) => ({ ...row, weight: { v: items[i].weight, text: String(items[i].weight), tag: 'quoted' } }))
      const quoted = await renderReply(t.svc, { components: [{ type: 'conclusion', text: '失分 {lost}。', numbers: { lost } }, quotedTable] })
      assert.equal(quoted.value.found, undefined, JSON.stringify(quoted.value.error ?? quoted.value))
      assert.match(lineageOf(quoted, 'weight').node.description, /权重迁移/)

      const wrong = await renderReply(t.svc, { components: [{ type: 'conclusion', text: '失分 {lost}。', numbers: { lost } }, table(item => (item.regionMedian === null ? '—' : (item.regionMedian + 5).toFixed(1)))] })
      assert.equal(wrong.value.found, false)
      assert.match(wrong.value.error, /列「区域中位数（分）」 有数字/)
    } finally { t.cleanup() }
  })

  test('a transposed table: a column whose rows are different library objects, each cell checked by its trace', async () => {
    const t = tempHost()
    try {
      const diagnosed = await stationDiagnose(t.svc, { station: '天河一站', city: '广州' })
      const runId = diagnosed.value.runId
      const run = t.runStore.get(runId)
      const traces = Object.values(run.result.traces)
      const total = traces.find(tr => tr.kind === 'total' && String(tr.id).startsWith(`${diagnosed.value.station}/`))
      const payout = traces.find(tr => tr.kind === 'payout' && String(tr.id).startsWith(`${diagnosed.value.station}/`) && typeof tr.value === 'number')
      assert.ok(total && payout, 'the run has a total and a payout trace for the station')
      const cellOf = tr => ({ v: tr.value, text: String(tr.value), tag: 'assumed', trace: tr.id, run: runId })
      const out = await renderReply(t.svc, { components: [
        { type: 'conclusion', text: '总分 {total}。', numbers: { total: cellOf(total) } },
        { type: 'table', title: '基线', columns: [{ key: 'what', label: '项目' }, { key: 'base', label: '基线' }], rows: [{ what: '总分', base: cellOf(total) }, { what: '奖金', base: cellOf(payout) }] },
      ] })
      assert.equal(out.value.found, undefined, JSON.stringify(out.value.error ?? out.value))
      const node = lineageOf(out, 'base').node
      assert.equal(node.kind, 'derived')
      assert.deepEqual(node.formula.filter(token => token.ref).map(token => token.ref.id), [total.object, payout.object])
    } finally { t.cleanup() }
  })

  test('what a real model wrote: { type: evidence, table }, columns with name only, rows in column order, { text } cells', async () => {
    const t = tempHost()
    try {
      const { runId, rows, versionId } = await lowest(t)
      const [a, b] = rows
      const out = await renderReply(t.svc, { components: [
        { type: 'conclusion', text: '最低的是 {low}。', numbers: { low: cell(a, runId) } },
        { type: 'evidence', title: '最低的站点', table: {
          columns: [{ name: '站点' }, { name: '配送准时率' }, { name: '说明' }],
          rows: [[{ text: a.name }, cell(a, runId), '偏低'], [b.name, cell(b, runId), { text: '偏低' }]],
        } },
      ] })
      assert.equal(out.value.found, undefined, JSON.stringify(out.value.error ?? out.value))
      assert.equal(out.meta.evidence[0].title, '最低的站点')
      assert.deepEqual(columnsOf(out).map(c => c.label), ['站点', '配送准时率', '说明'])
      assert.deepEqual(columnsOf(out)[1].lineage, { versionId, id: 'delivery_on_time_rate' })
      // { type: evidence, tables: [...] } with header-named columns
      const listed = await renderReply(t.svc, { components: [
        { type: 'conclusion', text: '最低的是 {low}。', numbers: { low: cell(a, runId) } },
        { type: 'evidence', tables: [{ title: '最低的站点', columns: [{ header: '站点' }, { header: '配送准时率' }], rows: [[a.name, cell(a, runId)], [b.name, cell(b, runId)]] }] },
      ] })
      assert.equal(listed.value.found, undefined, JSON.stringify(listed.value.error ?? listed.value))
      assert.equal(listed.meta.evidence[0].title, '最低的站点')
      assert.deepEqual(columnsOf(listed)[1].lineage, { versionId, id: 'delivery_on_time_rate' })
    } finally { t.cleanup() }
  })

  test('rows keyed by column names when columns have no key; a column with no value in any row is refused', async () => {
    const t = tempHost()
    try {
      const { runId, rows } = await lowest(t)
      const [a] = rows
      const keyedByName = await renderReply(t.svc, reply(runId, a, {
        columns: [{ name: '站点' }, { name: '综合指数' }],
        rows: [{ 站点: a.name, 综合指数: { v: 3, text: '3', tag: 'computed' } }],
      }))
      assert.equal(keyedByName.value.found, false, 'the number is seen and gated, not skipped as an empty column')
      assert.match(keyedByName.value.error, /列「综合指数」 有数字/)

      const empty = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'name', label: '站点' }, { key: 'x', label: '综合指数' }],
        rows: [{ name: a.name }],
      }))
      assert.equal(empty.value.found, false)
      assert.match(empty.value.error, /列「综合指数」 在每一行里都没有值/)
      // two keys the columns do not name for one empty column: no guess, the column stays empty
      const mixedUp = await renderReply(t.svc, reply(runId, a, {
        columns: [{ key: 'name', label: '站点' }, { key: 'x', label: '综合指数' }],
        rows: [{ name: a.name, 指数: '3', 备注: '甲' }],
      }))
      assert.equal(mixedUp.value.found, false)
      assert.match(mixedUp.value.error, /列「综合指数」 在每一行里都没有值/)
    } finally { t.cleanup() }
  })

  test('the grade counts of score_compute 总分 can be cited by label and value', async () => {
    const t = tempHost()
    try {
      const { scoreCompute } = await import('../../tools/src/compute.ts')
      const whole = await scoreCompute(t.svc, { rule: '总分', city: '广州' })
      const runId = whole.value.runId
      const first = whole.value.lowestTotals.find(s => s.totalTrace)
      const total = { v: first.total, text: String(first.total), tag: 'assumed', trace: first.totalTrace, run: runId }
      const out = await renderReply(t.svc, { components: [
        { type: 'conclusion', text: '最低 {low}。', numbers: { low: total } },
        { type: 'table', title: '评级分布', columns: [{ key: 'g', label: '评级' }, { key: 'n', label: '站数' }],
          rows: Object.entries(whole.value.grades).map(([g, n]) => ({ g, n: { v: n, text: String(n), tag: 'computed' } })) },
      ] })
      assert.equal(out.value.found, undefined, JSON.stringify(out.value.error ?? out.value))
      assert.equal(lineageOf(out, 'n').node.name, '站数')
    } finally { t.cleanup() }
  })
})
