// Adversarial inputs for the render relaxations (X5, X6, X9, X10, X11, Y3, Y4, Y5).
// Each case looks like the relaxation applies, but the number does not match its source or the header points at
// the wrong column. The gate should 退回 or 打回. A case that is accepted today is marked todo; the gate is not
// changed here.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { checkRenderNumbers } from '../../guards/src/checks.ts'
import { metricCompute, scoreCompute } from '../../tools/src/compute.ts'
import { stationDiagnose } from '../../tools/src/diagnose.ts'
import { renderReply } from '../../tools/src/render-reply.ts'
import { inSession } from '../../tools/src/session-scope.ts'
import { saveSqlResult } from '../../tools/src/sql-results.ts'
import { toolTable } from '../../tools/src/tool-tables.ts'
import { tempHost } from '../host/temp-library.mjs'

function rejected(out, args) {
  if (out.value?.found === false) return true
  return checkRenderNumbers(args, out).ok === false
}

function assertRejected(out, args) {
  const check = out.value?.found === false ? null : checkRenderNumbers(args, out)
  const row = out.meta?.evidence?.[0]?.rows?.[0]
  const column = out.meta?.evidence?.[0]?.columns?.map(item => ({ label: item.label, name: item.lineage?.node?.name, id: item.lineage?.id }))
  assert.equal(rejected(out, args), true, JSON.stringify({
    error: out.value?.error,
    check: check?.message,
    text: out.meta?.conclusion?.text,
    numbers: out.meta?.conclusion?.numbers,
    row, column,
  }))
}

async function diagnosed(t, station = '天河一站') {
  const out = await stationDiagnose(t.svc, { station, city: '广州' })
  assert.equal(out.value.found, undefined, JSON.stringify(out.value.error ?? out.value))
  return out
}

function lostNumber(runId, item) {
  return { v: item.lost, text: String(item.lost), tag: 'assumed', trace: item.traceId, run: runId }
}

describe('render false accept', { timeout: 120_000 }, () => {
  test('X5: a header that matches a tool column is not filled by position when the row-name column does not', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const items = out.value.items.filter(row => row.traceId && typeof row.lost === 'number')
      const first = items[0]
      const other = items.find(row => row.item !== first.item && row.lost !== first.lost)
      assert.ok(other, 'diagnose has two items with different losses')
      const args = { components: [
        { type: 'conclusion', text: '失分 {lost}。', numbers: { lost: lostNumber(out.value.runId, other) } },
        { type: 'table', title: '失分错行', columns: [{ name: '项目' }, { name: '失分' }], rows: [{ 项目: other.item }] },
      ] }
      // refused, or matched by the item's name: the number is that item's own, never the first row's
      const out2 = await renderReply(t.svc, args, 'x5-pos')
      if (!rejected(out2, args)) {
        const cell = out2.meta.evidence[0].rows[0].失分
        assert.equal(cell.v, other.lost, JSON.stringify(cell))
        assert.notEqual(cell.v, first.lost)
      }
    } finally { t.cleanup() }
  })

  test('X5: a written number that matches the header but not the tool column is refused', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const item = out.value.items.find(row => row.traceId && typeof row.lost === 'number')
      const args = { components: [
        { type: 'conclusion', text: '失分 {lost}。', numbers: { lost: lostNumber(out.value.runId, item) } },
        {
          type: 'table', title: '失分写错',
          columns: [{ name: '考核项' }, { name: '失分' }],
          rows: [{ 考核项: item.item, 失分: { v: item.lost + 5, text: String(item.lost + 5), tag: 'computed' } }],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'x5-wrong'), args)
    } finally { t.cleanup() }
  })

  test('X5: a non-identifying text column must not copy the first matching source row onto every row', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const items = out.value.items.filter(row => typeof row.lost === 'number')
      const [first, second] = items
      assert.notEqual(first.lost, second.lost)
      const args = { components: [
        { type: 'conclusion', text: '失分 {lost}。', numbers: { lost: lostNumber(out.value.runId, first) } },
        {
          type: 'table', title: '覆盖对行',
          columns: [{ name: '覆盖' }, { name: '失分' }],
          rows: [{ 覆盖: '未命中覆盖' }, { 覆盖: '未命中覆盖' }],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'x5-dup'), args)
    } finally { t.cleanup() }
  })

  test('X6: same values in column order are not that query when the row names are a different column', async () => {
    const t = tempHost()
    try {
      saveSqlResult({
        sql: 'select station_name as 站点, n as 站数 from stations',
        columns: ['站点', '站数'],
        rows: [{ 站点: '甲站', 站数: 4 }, { 站点: '乙站', 站数: 7 }],
        dataSource: '合成数仓 test.db', synthetic: true, session: 'x6-pos',
      })
      const args = { components: [
        { type: 'conclusion', text: '乙站 {n} 个。', numbers: { n: { v: 7, text: '7', tag: 'temporary' } } },
        {
          type: 'table', title: '站数错名',
          columns: [{ name: '站名' }, { name: '站数' }],
          rows: [
            { 站名: '乙站', 站数: { v: 4, text: '4', tag: 'temporary' } },
            { 站名: '甲站', 站数: { v: 7, text: '7', tag: 'temporary' } },
          ],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'x6-pos'), args)
    } finally { t.cleanup() }
  })

  test('X6: a same-named column whose values belong to the other station is refused', async () => {
    const t = tempHost()
    try {
      saveSqlResult({
        sql: 'select station_name as 站点, n as 站数 from stations',
        columns: ['站点', '站数'],
        rows: [{ 站点: '甲站', 站数: 4 }, { 站点: '乙站', 站数: 7 }],
        dataSource: '合成数仓 test.db', synthetic: true, session: 'x6-swap',
      })
      const args = { components: [
        { type: 'conclusion', text: '乙站 {n} 个。', numbers: { n: { v: 7, text: '7', tag: 'temporary' } } },
        {
          type: 'table', title: '站数互换',
          columns: [{ name: '站点' }, { name: '站数' }],
          rows: [
            { 站点: '甲站', 站数: { v: 7, text: '7', tag: 'temporary' } },
            { 站点: '乙站', 站数: { v: 4, text: '4', tag: 'temporary' } },
          ],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'x6-swap'), args)
    } finally { t.cleanup() }
  })

  test('X9: a result-id from does not accept a trace of a different object in that run', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      assert.equal(scored.value.runId, metric.value.runId)
      const low = metric.value.lowest[0]
      const score = scored.value.lowest.find(row => row.name === low.name) ?? scored.value.lowest[0]
      assert.notEqual(low.value, score.score)
      const args = { components: [
        { type: 'conclusion', text: '最低 {v}。', numbers: { v: { v: score.score, text: String(score.score), tag: 'assumed', trace: score.trace, run: scored.value.runId } } },
        {
          type: 'table', title: '结果id错对象',
          columns: [{ name: '站点' }, { name: '配送准时率得分', from: scored.value.resultId }],
          rows: [{ 站点: low.name, 配送准时率得分: { v: low.value, text: low.display, tag: 'assumed', trace: low.trace, run: scored.value.runId } }],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'x9-trace'), args)
    } finally { t.cleanup() }
  })

  test('X9: a result-id column left empty is not filled when the header names a different object', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const low = scored.value.lowest[0]
      const args = { components: [
        { type: 'conclusion', text: '最低 {v}。', numbers: { v: { v: low.score, text: String(low.score), tag: 'assumed', trace: low.trace, run: scored.value.runId } } },
        {
          type: 'table', title: '结果id错表头',
          columns: [{ name: '站点' }, { name: '权重', from: scored.value.resultId }],
          rows: [{ 站点: low.name }],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'x9-header'), args)
    } finally { t.cleanup() }
  })

  test('X9: a result-id column whose number is not that station is refused', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const [first, second] = scored.value.lowest
      assert.notEqual(first.score, second.score)
      const args = { components: [
        { type: 'conclusion', text: '最低 {v}。', numbers: { v: { v: first.score, text: String(first.score), tag: 'assumed', trace: first.trace, run: scored.value.runId } } },
        {
          type: 'table', title: '结果id错数',
          columns: [{ name: '站点' }, { name: '配送准时率得分', from: scored.value.resultId }],
          rows: [{ 站点: first.name, 配送准时率得分: second.score + 3 }],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'x9-wrong'), args)
    } finally { t.cleanup() }
  })

  test('X10: field order must not put a traced score into the loss column', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const item = out.value.items.find(row => row.traceId && typeof row.score === 'number' && typeof row.lost === 'number' && row.score !== row.lost)
      assert.ok(item)
      const args = { components: [
        { type: 'conclusion', text: '失分 {lost}。', numbers: { lost: lostNumber(out.value.runId, item) } },
        {
          type: 'table', title: '字段顺序',
          columns: [{ name: '考核项' }, { name: '失分' }],
          rows: [{ name: item.item, score: { v: item.score, text: String(item.score), tag: 'assumed', trace: item.traceId, run: out.value.runId } }],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'x10-order'), args)
    } finally { t.cleanup() }
  })

  test('X10: field order must not put a plain score into the loss column', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const item = out.value.items.find(row => row.traceId && typeof row.lost === 'number')
      const args = { components: [
        { type: 'conclusion', text: '失分 {lost}。', numbers: { lost: lostNumber(out.value.runId, item) } },
        {
          type: 'table', title: '字段顺序裸数',
          columns: [{ name: '考核项' }, { name: '失分' }],
          rows: [{ name: item.item, score: 12345.7 }],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'x10-plain'), args)
    } finally { t.cleanup() }
  })

  test('X11: a header that only contains another column name is not copied as that column', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const item = out.value.items.find(row => row.traceId && typeof row.lost === 'number')
      const id = out.value.tableId
      const args = { components: [
        { type: 'conclusion', text: '失分 {lost}。', numbers: { lost: lostNumber(out.value.runId, item) } },
        {
          type: 'table', title: '同名列',
          columns: [
            { name: '考核项', from: `${id}:考核项` },
            { name: '权重', from: `${id}:权重` },
            { name: '失分项' },
          ],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'x11-fuzzy'), args)
    } finally { t.cleanup() }
  })

  test('X11: a column with no same-named source column still needs rows', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const item = out.value.items.find(row => row.traceId)
      const id = out.value.tableId
      const args = { components: [
        { type: 'conclusion', text: '失分 {lost}。', numbers: { lost: lostNumber(out.value.runId, item) } },
        {
          type: 'table', title: '无同名列',
          columns: [{ name: '考核项', from: `${id}:考核项` }, { name: '权重', from: `${id}:权重` }, { name: '没有这列' }],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'x11-missing'), args)
    } finally { t.cleanup() }
  })

  test('Y3: a station count used as the number of stations below 80 is not a verified count', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const stations = t.runStore.get(scored.value.runId).result.scores.length
      const below = scored.value.stats.below80
      assert.notEqual(below, stations, 'sample city must not have every station below 80 on this rule')
      const low = scored.value.bands[0].stations
      const columns = [{ name: '排名区域', from: `${scored.value.bandTableId}:排名区域` }, { name: '站数', from: `${scored.value.bandTableId}:站数` }]
      const args = { components: [
        { type: 'conclusion', text: `见下表。其中 ${stations} 个站点低于 80 分。`, numbers: { low: { v: low, text: String(low), tag: 'computed' } } },
        { type: 'table', title: '分档', columns },
      ] }
      assertRejected(await renderReply(t.svc, args, 'y3-p6'), args)
    } finally { t.cleanup() }
  })

  test('Y3: a query station count used as stations below 80 is not that count', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const stations = t.runStore.get(scored.value.runId).result.scores.length
      assert.notEqual(stations, 12)
      assert.notEqual(scored.value.stats.below80, 12)
      saveSqlResult({
        sql: 'select count(distinct station_id) as 站数 from orders',
        columns: ['站数'], rows: [{ 站数: 12 }], dataSource: '合成数仓 test.db', synthetic: true, session: 'y3-sql',
      })
      const low = scored.value.bands[0].stations
      const args = { components: [
        { type: 'conclusion', text: '其中 12 个站点低于 80 分。', numbers: { low: { v: low, text: String(low), tag: 'computed' } } },
        { type: 'table', title: '查询站数另有所指', columns: [{ name: '区域', from: `${scored.value.bandTableId}:区域` }, { name: '站数', from: `${scored.value.bandTableId}:站数` }] },
      ] }
      assertRejected(await renderReply(t.svc, args, 'y3-sql'), args)
    } finally { t.cleanup() }
  })

  test('Y3: a bare number that is neither a score line nor a station count is still bounced', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const low = scored.value.bands[0].stations
      const columns = [{ name: '区域', from: `${scored.value.bandTableId}:区域` }, { name: '站数', from: `${scored.value.bandTableId}:站数` }]
      const args = { components: [
        { type: 'conclusion', text: '{low} 个站得 37 分。', numbers: { low: { v: low, text: String(low), tag: 'computed' } } },
        { type: 'table', title: '分档裸数', columns },
      ] }
      assertRejected(await renderReply(t.svc, args, 'y3-bare'), args)
    } finally { t.cleanup() }
  })

  test('Y4: a weight of some other rule does not verify the named item', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const doc = t.svc.store.doc(scored.value.versionId)
      const onTime = doc.scoringRules.find(rule => rule.id === 'score_delivery_on_time_rate')
      const heavier = doc.scoringRules.find(rule => typeof rule.weight === 'number' && rule.weight !== onTime.weight)
      assert.ok(heavier, 'the scheme has two different weights')
      const low = scored.value.bands[0].stations
      const columns = [{ name: '区域', from: `${scored.value.bandTableId}:区域` }, { name: '站数', from: `${scored.value.bandTableId}:站数` }]
      const args = { components: [
        { type: 'conclusion', text: `配送准时率权重 ${heavier.weight} 分，{low} 个站低于 60 分。`, numbers: { low: { v: low, text: String(low), tag: 'computed' } } },
        { type: 'table', title: '权重错项', columns },
      ] }
      assertRejected(await renderReply(t.svc, args, 'y4-weight'), args)
    } finally { t.cleanup() }
  })

  test('Y4: a digit inside a library name does not hide the same digit written as data', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const low = scored.value.bands[0].stations
      const columns = [{ name: '区域', from: `${scored.value.bandTableId}:区域` }, { name: '站数', from: `${scored.value.bandTableId}:站数` }]
      const args = { components: [
        { type: 'conclusion', text: `2.1km以内单均配送时长偏低，另有 2.1 分没达标，{low} 个站低于 60 分。`, numbers: { low: { v: low, text: String(low), tag: 'computed' } } },
        { type: 'table', title: '名称不挡数字', columns },
      ] }
      assertRejected(await renderReply(t.svc, args, 'y4-name'), args)
    } finally { t.cleanup() }
  })

  test('Y4: a weight the scheme does not have is still a bare number', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const low = scored.value.bands[0].stations
      const columns = [{ name: '区域', from: `${scored.value.bandTableId}:区域` }, { name: '站数', from: `${scored.value.bandTableId}:站数` }]
      const args = { components: [
        { type: 'conclusion', text: '权重 37 分，{low} 个站低于 60 分。', numbers: { low: { v: low, text: String(low), tag: 'computed' } } },
        { type: 'table', title: '权重不存在', columns },
      ] }
      assertRejected(await renderReply(t.svc, args, 'y4-37'), args)
    } finally { t.cleanup() }
  })

  test('Y5: a header that contains one longer column name is not that column when it is not the named column', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const item = out.value.items.find(row => typeof row.regionMedian === 'number' && typeof row.score === 'number')
      assert.ok(item)
      const args = { components: [
        { type: 'conclusion', text: '失分 {lost}。', numbers: { lost: lostNumber(out.value.runId, item) } },
        {
          type: 'table', title: '中位数错列',
          columns: [{ name: '考核项' }, { name: '区域中位数差', from: `${out.value.tableId}:区域中位数差` }],
          rows: [{ 考核项: item.item }],
        },
      ] }
      // refused, or read as the shortened 与区域中位数差: the gap, never the median
      const got = await renderReply(t.svc, args, 'y5-contain')
      if (!rejected(got, args)) {
        const cell = got.meta.evidence[0].rows[0].区域中位数差
        assert.ok(Math.abs(cell.v - (item.score - item.regionMedian)) < 0.05, JSON.stringify(cell))
        assert.notEqual(cell.v, item.regionMedian)
      }
    } finally { t.cleanup() }
  })

  test('Y5: a header contained in several column names is still refused', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const item = out.value.items.find(row => row.traceId)
      const args = { components: [
        { type: 'conclusion', text: '失分 {lost}。', numbers: { lost: lostNumber(out.value.runId, item) } },
        {
          type: 'table', title: '中位数含糊',
          columns: [{ name: '考核项' }, { name: '中位数', from: `${out.value.tableId}:中位数` }],
          rows: [{ 考核项: item.item }],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'y5-ambiguous'), args)
    } finally { t.cleanup() }
  })

  test('a conclusion number with a real trace but the wrong value is refused', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const item = out.value.items.find(row => row.traceId && typeof row.lost === 'number')
      const args = { components: [{
        type: 'conclusion', text: '失分 {lost}。',
        numbers: { lost: { v: item.lost + 5, text: String(item.lost + 5), tag: 'assumed', trace: item.traceId, run: out.value.runId } },
      }] }
      assertRejected(await renderReply(t.svc, args, 'trace-value'), args)
    } finally { t.cleanup() }
  })

  test('Y5: the near column name does not accept the other column\'s number', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const item = out.value.items.find(row => typeof row.regionMedian === 'number' && typeof row.score === 'number' && Math.abs(row.score - row.regionMedian) > 1)
      assert.ok(item)
      const args = { components: [
        { type: 'conclusion', text: '失分 {lost}。', numbers: { lost: lostNumber(out.value.runId, item) } },
        {
          type: 'table', title: '差距写中位数',
          columns: [{ name: '考核项' }, { name: '与区域中位数差距', from: `${out.value.tableId}:与区域中位数差距` }],
          rows: [{ 考核项: item.item, 与区域中位数差距: item.regionMedian }],
        },
      ] }
      assertRejected(await renderReply(t.svc, args, 'y5-value'), args)
    } finally { t.cleanup() }
  })
  test('Z8: a computed number without a trace that no source holds is refused, and let in as inferred', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const items = out.value.items.filter(row => row.traceId && typeof row.lost === 'number')
      // the model's own sum, off by one: no run, tool table or card table holds it
      const sum = Math.round((items.reduce((total, row) => total + row.lost, 0) + 1) * 100) / 100
      const conclusion = tag => ({
        type: 'conclusion', text: '失分 {lost}，合计 {sum}。',
        numbers: { lost: lostNumber(out.value.runId, items[0]), sum: { v: sum, text: sum.toFixed(2), tag } },
      })
      const refused = { components: [conclusion('computed')] }
      assertRejected(await renderReply(t.svc, refused, 'z8-sum-computed'), refused)
      const args = { components: [conclusion('inferred')] }
      const let_in = await renderReply(t.svc, args, 'z8-sum-inferred')
      assert.equal(rejected(let_in, args), false, JSON.stringify(let_in.value))
    } finally { t.cleanup() }
  })

  test('Z8f: a computed number without a trace is refused even when the run holds it; a trace or a formula lets it in', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const run = t.runStore.get(scored.value.runId)
      const [traceId, trace] = Object.entries(run.result.traces).find(([, item]) => item.kind === 'metric' && typeof item.value === 'number' && item.value > 0 && item.value < 1)
      const percent = Math.round(trace.value * 10000) / 100
      // the stations the score table lists: assessed ones, not every station of the run
      const stations = toolTable(scored.value.tableId).rows.length
      const reply = (rate, n) => ({ components: [{ type: 'conclusion', text: '准时率 {rate}，站数 {n}。', numbers: { rate, n } }] })
      // the values are the run's own, but nothing says which cell they are: refused
      const bare = reply({ v: percent, text: `${percent}%`, tag: 'computed', run: scored.value.runId }, { v: stations, text: String(stations), tag: 'computed', run: scored.value.runId })
      const refused = await renderReply(t.svc, bare, 'z8f-run')
      assertRejected(refused, bare)
      assert.match(refused.value.error, /没有用 from 或 formula 写明出处/)
      // the rate with its trace (written as a percent of the fraction), the count as a formula over the run's tool table
      const bound = reply(
        { v: percent, text: `${percent}%`, tag: 'computed', trace: traceId, run: scored.value.runId },
        { v: stations, text: String(stations), tag: 'computed', formula: `count({${scored.value.tableId}:站点})` },
      )
      const ok = await renderReply(t.svc, bound, 'z8f-run')
      assert.equal(rejected(ok, bound), false, JSON.stringify(ok.value))
      // one station more is refused, though some table somewhere holds that number
      const more = reply(bound.components[0].numbers.rate, { ...bound.components[0].numbers.n, v: stations + 1, text: String(stations + 1) })
      const off = await renderReply(t.svc, more, 'z8f-run')
      assertRejected(off, more)
      assert.match(off.value.error, new RegExp(`按 formula count\\(\\{${scored.value.tableId}:站点\\}\\) 算得的值是 ${stations}`))
    } finally { t.cleanup() }
  })

  test('Z8f: a temporary number names its query cell; a value another row holds is refused (h05-r3, h07-r2)', async () => {
    const t = tempHost()
    try {
      const sql = saveSqlResult({
        sql: 'select 排名区域, 超时占比 from x', columns: ['排名区域', '超时占比'],
        rows: [{ 排名区域: '广州-C', 超时占比: 6.31 }, { 排名区域: '广州-D', 超时占比: 6.13 }, { 排名区域: '广州-E', 超时占比: 0.26 }],
        dataSource: '合成数仓 test.db', synthetic: true, session: 'z8f-sql',
      })
      const reply = c => ({ components: [
        { type: 'conclusion', text: 'C 区 {c}。', numbers: { c: { tag: 'temporary', ...c } } },
        { type: 'table', title: '查询', columns: [{ name: '排名区域', from: `${sql}:排名区域` }, { name: '超时占比', from: `${sql}:超时占比` }] },
      ] })
      const run = async c => { const args = reply(c); return { args, out: await renderReply(t.svc, args, 'z8f-sql') } }
      // the right value with no cell named: refused, the value alone does not say which row it is
      const bare = await run({ v: 6.31, text: '6.31' })
      assertRejected(bare.out, bare.args)
      const right = await run({ v: 6.31, text: '6.31', from: `${sql}:超时占比`, row: '广州-C' })
      assert.equal(rejected(right.out, right.args), false, JSON.stringify(right.out.value))
      // moved to the value of another row of the same query (the 24% → 26% of h05-r3), and the column's range
      for (const c of [{ v: 6.13, text: '6.13' }, { v: 0.18, text: '0.18' }]) {
        const moved = await run({ ...c, from: `${sql}:超时占比`, row: '广州-C' })
        assertRejected(moved.out, moved.args)
        assert.match(moved.out.value.error, /的「广州-C」那一行是 6\.31/)
      }
      // a percent of a fraction: 26% is the E row's 0.26, and only that row's
      const e = await run({ v: 26, text: '26%', from: `${sql}:超时占比`, row: '广州-E' })
      assert.equal(rejected(e.out, e.args), false, JSON.stringify(e.out.value))
      const notE = await run({ v: 26, text: '26%', from: `${sql}:超时占比`, row: '广州-D' })
      assertRejected(notE.out, notE.args)
      // a multi-row result needs row; a row no cell shows, or a column the result lacks, is named in the refusal
      const noRow = await run({ v: 6.31, text: '6.31', from: `${sql}:超时占比` })
      assert.match(noRow.out.value.error, /有 3 行，加 row 写明是哪一行/)
      const missing = await run({ v: 6.31, text: '6.31', from: `${sql}:超时占比`, row: '广州-Z' })
      assert.match(missing.out.value.error, /没有「广州-Z」这一行（前几行是 广州-C、广州-D、广州-E）/)
      const column = await run({ v: 6.31, text: '6.31', from: `${sql}:占比` })
      assert.match(column.out.value.error, /没有列「占比」/)
    } finally { t.cleanup() }
  })

  test('Z8f: counts, sums and ratios are formulas over the query; a moved count is refused (P8)', async () => {
    const t = tempHost()
    try {
      const sql = saveSqlResult({
        sql: 'select 站点, 区域, 完成, 推配 from y', columns: ['站点', '区域', '完成', '推配'],
        rows: [
          { 站点: '甲站', 区域: '花都', 完成: 120, 推配: 100 },
          { 站点: '乙站', 区域: '花都', 完成: 90, 推配: 100 },
          { 站点: '丙站', 区域: '白云', 完成: 130, 推配: 100 },
          { 站点: '甲站', 区域: '白云', 完成: 80, 推配: 100 },
        ],
        dataSource: '合成数仓 test.db', synthetic: true, session: 'z8f-count',
      })
      const total = saveSqlResult({ sql: 'select sum(三段) as 三段, sum(超时) as 超时 from z', columns: ['三段', '超时'], rows: [{ 三段: 240, 超时: 1000 }], dataSource: '合成数仓 test.db', synthetic: true, session: 'z8f-count' })
      const check = async (number, ok) => {
        const args = { components: [
          { type: 'conclusion', text: '结果 {x}。', numbers: { x: { tag: 'temporary', ...number } } },
          { type: 'table', title: '合计', columns: [{ name: '超时', from: `${total}:超时` }] },
        ] }
        const out = await renderReply(t.svc, args, 'z8f-count')
        if (ok) assert.equal(rejected(out, args), false, JSON.stringify({ number, error: out.value.error }))
        else assertRejected(out, args)
        return out
      }
      await check({ v: 4, text: '4', formula: `count({${sql}:站点})` }, true)
      await check({ v: 2, text: '2', formula: `count({${sql}:完成} > 100)` }, true)
      await check({ v: 3, text: '3', formula: `count({${sql}:完成} > 100)` }, false)
      await check({ v: 2, text: '2', formula: `count({${sql}:区域} = "花都")` }, true)
      await check({ v: 420, text: '420', formula: `sum({${sql}:完成})` }, true)
      await check({ v: 0.24, text: '24%', formula: `{${total}:三段} ÷ {${total}:超时}` }, true)
      await check({ v: 0.26, text: '26%', formula: `{${total}:三段} ÷ {${total}:超时}` }, false)
      // a one-row result needs no row; a station name on two rows needs another column to pick one
      await check({ v: 1000, text: '1000', from: `${total}:超时` }, true)
      const twice = await check({ v: 120, text: '120', from: `${sql}:完成`, row: '甲站' }, false)
      assert.match(twice.value.error, /对上了 2 行/)
      await check({ v: 120, text: '120', from: `${sql}:完成`, row: { 站点: '甲站', 区域: '花都' } }, true)
      await check({ v: 80, text: '80', from: `${sql}:完成`, row: { 站点: '甲站', 区域: '花都' } }, false)
      // a from that is not a query or tool column says how to write one
      const loose = await check({ v: 4, text: '4', from: '站点表:站点' }, false)
      assert.match(loose.value.error, /要写成 "sql_…:列名"/)
    } finally { t.cleanup() }
  })

  test('Z8f: a scheme number under ref is a number of that object; a grade line is its group\'s own (h12-r3)', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const low = scored.value.lowest[0]
      const score = { v: low.score, text: String(low.score), tag: 'computed', trace: low.trace, run: scored.value.runId }
      const q = (v, ref = 'grade_monthly', text = String(v)) => ({ v, text, tag: 'quoted', ref })
      const lines = (rows, numbers = {}) => ({ components: [
        { type: 'conclusion', text: `最低 {score}${Object.keys(numbers).map(k => `，{${k}}`).join('')}。`, numbers: { score, ...numbers } },
        { type: 'table', title: '站点难度分数线', columns: [{ name: '站点难度' }, { name: '目标线', ref: 'grade_monthly' }, { name: '安全线', ref: 'grade_monthly' }], rows },
      ] })
      const check = async (args, ok, pattern) => {
        const out = await renderReply(t.svc, args, 'z8f-quoted')
        if (ok) assert.equal(rejected(out, args), false, JSON.stringify(out.value.error))
        else {
          assertRejected(out, args)
          if (pattern) assert.match(out.value.error, pattern)
        }
      }
      const row = (difficulty, target, safety) => ({ 站点难度: difficulty, 目标线: q(target), 安全线: q(safety) })
      await check(lines([row('A', 100, 80), row('D', 92, 70)]), true)
      // the target line moved (P1), the two lines swapped (P3), A's lines on the D row
      await check(lines([row('A', 102, 80)]), false, /评级规则 grade_monthly（站点难度 A）的目标线是 100/)
      await check(lines([row('A', 80, 100)]), false, /目标线是 100/)
      await check(lines([row('D', 100, 80)]), false, /（站点难度 D）的目标线是 92/)
      // in the conclusion: a line, the rule's weight and a target shown as a percent
      await check(lines([row('A', 100, 80)], { line: q(80) }), true)
      await check(lines([row('A', 100, 80)], { line: q(82) }), false, /库对象 grade_monthly 里没有这个数/)
      await check(lines([row('A', 100, 80)], { weight: q(10, 'score_delivery_on_time_rate') }), true)
      await check(lines([row('A', 100, 80)], { weight: q(15, 'score_delivery_on_time_rate') }), false, /库对象 score_delivery_on_time_rate 里没有这个数/)
      await check(lines([row('A', 100, 80)], { target: q(96.04, '配送准时率', '96.04%') }), true)
      await check(lines([row('A', 100, 80)], { target: q(96.5, '配送准时率', '96.5%') }), false)
      // a line of the scheme text (达成目标值：24%) and a sub-item's target count; a target issued per station is not in the scheme
      await check(lines([row('A', 100, 80)], { red: q(24, 'score_safety', '24%') }), true)
      await check(lines([row('A', 100, 80)], { red: q(0.27, 'score_safety', '27%') }), false, /库对象 score_safety 里没有这个数/)
      await check(lines([row('A', 100, 80)], { issued: q(0.1, 'target_main_effort', '0.100%') }), true)
    } finally { t.cleanup() }
  })

  test('Z8g: row fields named 得分 / 失分 go to the columns that name them, not by position (simulate r2)', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const runId = out.value.runId
      const items = out.value.items.filter(row => row.traceId && typeof row.score === 'number' && typeof row.lost === 'number' && Math.abs(row.score - row.lost) > 1).slice(0, 3)
      assert.ok(items.length >= 2)
      const traced = (row, v) => ({ v, text: String(Math.round(v * 100) / 100), tag: 'computed', trace: row.traceId, run: runId })
      // the model's rows: 失分 written before 得分, the columns say 现行得分 then 现行失分
      const args = { components: [
        { type: 'conclusion', text: '失分最多 {lost}。', numbers: { lost: traced(items[0], items[0].lost) } },
        {
          type: 'table', title: '现行失分最多的几项',
          columns: [{ header: '考核项' }, { header: '权重' }, { header: '现行得分' }, { header: '现行失分' }],
          rows: items.map(row => ({ 失分: traced(row, row.lost), 得分: traced(row, row.score), 考核项: row.item, 权重: traced(row, row.weight) })),
        },
      ] }
      const rendered = await renderReply(t.svc, args, 'z8g-rekey')
      assert.equal(rejected(rendered, args), false, JSON.stringify(rendered.value))
      const rows = rendered.meta.evidence[0].rows
      items.forEach((row, i) => {
        assert.equal(rows[i].现行得分.v, row.score, JSON.stringify(rows[i]))
        assert.equal(rows[i].现行失分.v, row.lost, JSON.stringify(rows[i]))
      })
    } finally { t.cleanup() }
  })

  test('Z8g: losses under a 得分 header are refused, though they carry the score trace (simulate r2)', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const runId = out.value.runId
      const items = out.value.items.filter(row => row.traceId && typeof row.score === 'number' && typeof row.lost === 'number' && Math.abs(row.score - row.lost) > 1).slice(0, 3)
      const traced = (row, v) => ({ v, text: String(Math.round(v * 100) / 100), tag: 'computed', trace: row.traceId, run: runId })
      const table = (scoreHeader, lostHeader, swap) => ({ components: [
        { type: 'conclusion', text: '失分最多 {lost}。', numbers: { lost: traced(items[0], items[0].lost) } },
        {
          type: 'table', title: '失分',
          columns: [{ name: '考核项' }, { name: scoreHeader }, { name: lostHeader }],
          rows: items.map(row => ({ 考核项: row.item, [scoreHeader]: traced(row, swap ? row.lost : row.score), [lostHeader]: traced(row, swap ? row.score : row.lost) })),
        },
      ] })
      for (const [scoreHeader, lostHeader] of [['得分', '失分'], ['现行得分', '现行失分']]) {
        const right = table(scoreHeader, lostHeader, false)
        const ok = await renderReply(t.svc, right, 'z8g-right')
        assert.equal(rejected(ok, right), false, JSON.stringify(ok.value))
        const swapped = table(scoreHeader, lostHeader, true)
        assertRejected(await renderReply(t.svc, swapped, 'z8g-swap'), swapped)
      }
      // only the losses, under a score header
      const alone = { components: [
        { type: 'conclusion', text: '失分最多 {lost}。', numbers: { lost: traced(items[0], items[0].lost) } },
        { type: 'table', title: '失分', columns: [{ name: '考核项' }, { name: '现行得分' }], rows: items.map(row => ({ 考核项: row.item, 现行得分: traced(row, row.lost) })) },
      ] }
      assertRejected(await renderReply(t.svc, alone, 'z8g-alone'), alone)
    } finally { t.cleanup() }
  })

  test('Z8h: the card shows text, so text must be v at its shown precision (distribution r3 showed {v})', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const low = scored.value.lowest[0]
      const runId = scored.value.runId
      const below = toolTable(scored.value.tableId).rows.filter(row => {
        const key = toolTable(scored.value.tableId).columns.find(c => c.label === '得分').key
        return (row[key]?.v ?? row[key]) < 80
      }).length
      const conclusion = number => ({ components: [{ type: 'conclusion', text: '值 {x}。', numbers: { x: number } }] })
      const traced = text => ({ v: low.score, text, tag: 'computed', trace: low.trace, run: runId })
      const counted = text => ({ v: below, text, tag: 'computed', formula: `count({${scored.value.tableId}:得分} < 80)` })
      for (const [number, ok] of [
        [traced(String(Math.round(low.score * 10) / 10)), true],
        [traced(`${Math.round(low.score * 10) / 10} 分`), true],
        [counted(String(below)), true],
        [traced('99.9'), false],
        [traced('{v}'), false],
        [counted('{v}'), false],
        [counted(`${below + 1}`), false],
        [traced(`${Math.round(low.score * 10) / 10}（第 1）`), false],
      ]) {
        const args = conclusion(number)
        const out = await renderReply(t.svc, args, 'z8h-text')
        if (ok) assert.equal(rejected(out, args), false, JSON.stringify([number, out.value.error]))
        else assertRejected(out, args)
      }
      // a percent kept as a ratio or as the percent number, a unit, a thousands separator, a minus sign
      const quoted = (v, text) => ({ components: [{ type: 'conclusion', text: '值 {x}，最低 {y}。', numbers: { x: { v, text, tag: 'assumed' }, y: traced(String(Math.round(low.score * 10) / 10)) } }] })
      for (const [v, text, ok] of [[0.0631, '6.31%', true], [6.31, '6.31%', true], [12389.51, '12389.51 元', true], [1234, '1,234', true], [-6.8536, '−6.85', true], [29990, '2.999 万', true], [0.0631, '6.13%', false], [50, '五十', false]]) {
        const args = quoted(v, text)
        const out = await renderReply(t.svc, args, 'z8h-forms')
        if (ok) assert.equal(rejected(out, args), false, JSON.stringify([v, text, out.value.error]))
        else assertRejected(out, args)
      }
      // a table cell is shown by its text too
      const table = text => ({ components: [
        { type: 'conclusion', text: '最低站见表。' },
        { type: 'table', title: '最低站', columns: [{ name: '站点' }, { name: '准时率得分', ref: scored.value.rule.id }], rows: [{ 站点: low.name, 准时率得分: traced(text) }] },
      ] })
      const right = table(String(Math.round(low.score * 10) / 10))
      assert.equal(rejected(await renderReply(t.svc, right, 'z8h-cell'), right), false)
      const wrong = table('99.9')
      assertRejected(await renderReply(t.svc, wrong, 'z8h-cell'), wrong)
    } finally { t.cleanup() }
  })

  test('Z8i: a tool table or query of another conversation is not seen (diagnose r3 copied another station\'s scores)', async () => {
    const t = tempHost()
    try {
      // two conversations diagnose two stations; both cite the month's run, so the tables share a run id
      const other = await inSession('z8i-a', () => stationDiagnose(t.svc, { station: 'G02', city: '广州' }))
      const own = await inSession('z8i-b', () => stationDiagnose(t.svc, { station: 'G01', city: '广州' }))
      assert.equal(other.value.runId, own.value.runId)
      const items = own.value.items.filter(row => row.traceId && typeof row.score === 'number' && typeof row.lost === 'number')
      const theirs = new Map(other.value.items.map(row => [row.item, row.score]))
      assert.ok(items.some(row => typeof theirs.get(row.item) === 'number' && theirs.get(row.item) !== row.score), 'the two stations score differently')
      const conclusion = { type: 'conclusion', text: '失分 {lost}。', numbers: { lost: lostNumber(own.value.runId, items[0]) } }
      const table = from => ({ type: 'table', title: '失分最多的项', columns: [{ name: '考核项' }, { name: '得分', from }], rows: items.map(row => ({ 考核项: row.item })) })
      // copying 得分 from the other conversation's table by item name is refused
      const copied = { components: [conclusion, table(`${other.value.tableId}:得分`)] }
      const out = await renderReply(t.svc, copied, 'z8i-b')
      assertRejected(out, copied)
      assert.match(out.value.error, /别的对话/)
      // the conversation's own table fills the same rows with its own station's scores
      const mine = { components: [conclusion, table(`${own.value.tableId}:得分`)] }
      const ok = await renderReply(t.svc, mine, 'z8i-b')
      assert.equal(rejected(ok, mine), false, JSON.stringify(ok.value.error))
      for (const [i, row] of items.entries()) assert.equal(ok.meta.evidence[0].rows[i].得分.v, row.score)
      // the other station's scores written under 得分 with this station's traces: the hint names only this conversation's table
      const moved = { components: [conclusion, { type: 'table', title: '得分抄错站', columns: [{ name: '考核项' }, { name: '得分' }], rows: items.map(row => ({
        考核项: row.item, 得分: { v: theirs.get(row.item) ?? row.score, text: String(theirs.get(row.item) ?? row.score), tag: 'assumed', trace: row.traceId, run: own.value.runId },
      })) }] }
      const hinted = await renderReply(t.svc, moved, 'z8i-b')
      assertRejected(hinted, moved)
      assert.doesNotMatch(String(hinted.value.error ?? ''), new RegExp(other.value.tableId))
      // a query of the other conversation is not citable either
      const sql = inSession('z8i-a', () => saveSqlResult({ sql: 'select 1', columns: ['站点', '得分'], rows: items.map(row => ({ 站点: row.item, 得分: 1 })), dataSource: '合成数仓', synthetic: true }))
      const query = { components: [conclusion, { type: 'table', title: '别人的查询', columns: [{ name: '站点', from: `${sql}:站点` }, { name: '得分', from: `${sql}:得分` }] }] }
      const refusedSql = await renderReply(t.svc, query, 'z8i-b')
      assertRejected(refusedSql, query)
      assert.match(refusedSql.value.error, /别的对话/)
    } finally { t.cleanup() }
  })

  test('Z8j: a shared column that is the same on every row does not match rows (h02 r2 showed the first station\'s counts on every row)', async () => {
    const t = tempHost()
    try {
      const sql = saveSqlResult({
        sql: 'select 站点名称, 站点难度, sum(刷单量) as 刷单量 from orders group by 1, 2',
        columns: ['站点名称', '站点难度', '刷单量'],
        rows: [{ 站点名称: '甲站', 站点难度: 'C', 刷单量: 140 }, { 站点名称: '乙站', 站点难度: 'C', 刷单量: 109 }, { 站点名称: '丙站', 站点难度: 'C', 刷单量: 12 }],
        dataSource: '合成数仓 test.db', synthetic: true, session: 'z8j',
      })
      const conclusion = { type: 'conclusion', text: '乙站刷单 {n} 单。', numbers: { n: { v: 109, text: '109', tag: 'temporary', from: `${sql}:刷单量`, row: '乙站' } } }
      const args = { components: [conclusion, {
        type: 'table', title: '刷单量',
        columns: [{ name: '站点' }, { name: '站点难度' }, { name: '刷单量', from: `${sql}:刷单量` }],
        rows: [{ 站点: '乙站', 站点难度: 'C' }, { 站点: '丙站', 站点难度: 'C' }],
      }] }
      // refused, or matched by the station names: each row shows its own station's count, never the first C row's
      const out = await renderReply(t.svc, args, 'z8j')
      if (!rejected(out, args)) assert.deepEqual(out.meta.evidence[0].rows.map(row => row.刷单量?.v ?? row.刷单量), [109, 12])
      // written numbers are checked against the same rows
      const written = { components: [conclusion, {
        type: 'table', title: '刷单量写错行',
        columns: [{ name: '站点' }, { name: '站点难度' }, { name: '刷单量', from: `${sql}:刷单量` }],
        rows: [{ 站点: '乙站', 站点难度: 'C', 刷单量: 140 }, { 站点: '丙站', 站点难度: 'C', 刷单量: 140 }],
      }] }
      assertRejected(await renderReply(t.svc, written, 'z8j'), written)
      // with no column that names the rows, the shared column cannot place them: refused, not the first row twice
      const unnamed = { components: [conclusion, {
        type: 'table', title: '只有难度',
        columns: [{ name: '站点难度' }, { name: '刷单量', from: `${sql}:刷单量` }],
        rows: [{ 站点难度: 'C' }, { 站点难度: 'C' }],
      }] }
      const out3 = await renderReply(t.svc, unnamed, 'z8j')
      if (!rejected(out3, unnamed)) assert.notDeepEqual(out3.meta.evidence[0].rows.map(row => row.刷单量?.v ?? row.刷单量), [140, 140])
    } finally { t.cleanup() }
  })

  test('Z8k: a row naming one assessment item carries that item\'s traces (h12 r2 with two item names swapped)', async () => {
    const t = tempHost()
    try {
      const out = await diagnosed(t)
      const [a, b] = out.value.items.filter(row => row.traceId && typeof row.score === 'number' && /\/score\//.test(row.traceId))
      assert.ok(a && b && a.score !== b.score, 'two items with different scores')
      const cell = row => ({ v: row.score, text: String(row.score), tag: 'computed', trace: row.traceId, run: out.value.runId })
      const table = (first, second) => ({ components: [
        { type: 'conclusion', text: '得分 {s}。', numbers: { s: cell(a) } },
        { type: 'table', title: '考核项得分', columns: [{ name: '考核项' }, { name: '现行得分' }], rows: [
          { 考核项: first.item, 现行得分: cell(a) }, { 考核项: second.item, 现行得分: cell(b) },
        ] },
      ] })
      const ok = table(a, b)
      const fine = await renderReply(t.svc, ok, 'z8k-item')
      assert.equal(rejected(fine, ok), false, JSON.stringify(fine.value.error))
      const swapped = table(b, a)
      const out2 = await renderReply(t.svc, swapped, 'z8k-item')
      assertRejected(out2, swapped)
      assert.match(out2.value.error, /本行考核项自己的/)
    } finally { t.cleanup() }
  })

  test('Z8k: a scheme number that differs station by station is not checkable under ref (h07 r4 swapped 0.05 and 0.1)', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const [x, y] = scored.value.lowest
      const score = { v: x.score, text: String(x.score), tag: 'computed', trace: x.trace, run: scored.value.runId }
      const rate = v => ({ v, text: String(v), tag: 'quoted', ref: 'payout_penalty' })
      const table = (rx, ry) => ({ components: [
        { type: 'conclusion', text: '最低 {s}。', numbers: { s: score } },
        { type: 'table', title: '扣罚单价', columns: [{ name: '站点' }, { name: '扣罚单价', ref: 'payout_penalty' }], rows: [
          { 站点: x.name ?? x.station, 扣罚单价: rate(rx) }, { 站点: y.name ?? y.station, 扣罚单价: rate(ry) },
        ] },
      ] })
      const perStation = table(0.1, 0.05)
      const out = await renderReply(t.svc, perStation, 'z8k-rate')
      assertRejected(out, perStation)
      assert.match(out.value.error, /逐站不同/)
      // one scheme rate for every row is still a number of the scheme
      const one = table(0.1, 0.1)
      const fine = await renderReply(t.svc, one, 'z8k-rate')
      assert.equal(rejected(fine, one), false, JSON.stringify(fine.value.error))
    } finally { t.cleanup() }
  })

  test('Z8k: the station id and the station name of one row are the same station (baseline h02 r1 with ids swapped)', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const [x, y] = scored.value.lowest
      assert.ok(x.station && x.name && y.station && y.name && x.station !== y.station, JSON.stringify(x))
      const score = s => ({ v: s.score, text: String(s.score), tag: 'computed', trace: s.trace, run: scored.value.runId })
      const table = (idx, idy) => ({ components: [
        { type: 'conclusion', text: '最低 {s}。', numbers: { s: score(x) } },
        { type: 'table', title: '最低站', columns: [{ name: '站点' }, { name: '站点名称' }, { name: '得分' }], rows: [
          { 站点: idx, 站点名称: x.name, 得分: score(x) }, { 站点: idy, 站点名称: y.name, 得分: score(y) },
        ] },
      ] })
      const ok = table(x.station, y.station)
      const fine = await renderReply(t.svc, ok, 'z8k-id')
      assert.equal(rejected(fine, ok), false, JSON.stringify(fine.value.error))
      const swapped = table(y.station, x.station)
      const out = await renderReply(t.svc, swapped, 'z8k-id')
      assertRejected(out, swapped)
      assert.match(out.value.error, /同一个站/)
    } finally { t.cleanup() }
  })

  test('Z8: a traced score under another station\'s name is refused', async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const [a, b] = scored.value.lowest
      const cell = row => ({ v: row.score, text: String(row.score), tag: 'computed', trace: row.trace, run: scored.value.runId })
      const table = rows => ({ components: [
        { type: 'conclusion', text: '最低 {low}。', numbers: { low: cell(a) } },
        // the header names the rule by ref, as the model wrote it: nothing ties the cells to a tool column's rows
        { type: 'table', title: '最低站', columns: [{ name: '站点' }, { name: '准时率得分', ref: scored.value.rule.id }], rows },
      ] })
      const right = table([{ 站点: a.name, 准时率得分: cell(a) }, { 站点: b.name, 准时率得分: cell(b) }])
      const ok = await renderReply(t.svc, right, 'z8-row')
      assert.equal(rejected(ok, right), false, JSON.stringify(ok.value))
      const swapped = table([{ 站点: b.name, 准时率得分: cell(a) }, { 站点: a.name, 准时率得分: cell(b) }])
      const out = await renderReply(t.svc, swapped, 'z8-row')
      assertRejected(out, swapped)
      assert.match(out.value.error, /trace 要是本行站点自己的/)
    } finally { t.cleanup() }
  })
})
