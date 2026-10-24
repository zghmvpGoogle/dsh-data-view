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
import { saveSqlResult } from '../../tools/src/sql-results.ts'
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
  test('X5: a header that matches a tool column is not filled by position when the row-name column does not', { todo: '错放：行名列对不上工具表时 alignRows 按位置填了第一行的失分，emptyColumnFrom 照单收下' }, async () => {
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
      assertRejected(await renderReply(t.svc, args, 'x5-pos'), args)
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

  test('X6: same values in column order are not that query when the row names are a different column', { todo: '错放：站名和查询的站点不同名，copiedSql/sqlAgrees 按位置认了同值，乙站显示甲站的数' }, async () => {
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

  test('X9: a result-id from does not accept a trace of a different object in that run', { todo: '错放：from 是得分结果 id，格子 trace 是指标值，checkLibrary 对上 trace 的值就不再核对象' }, async () => {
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

  test('X9: a result-id column left empty is not filled when the header names a different object', { todo: '错放：留空的 from 结果 id 按站点填了得分，表头是权重，resolveColumns 不核表头是不是该对象' }, async () => {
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

  test('X10: field order must not put a traced score into the loss column', { todo: '错放：rekeyRows 按顺序把 score 填进失分列，checkLibrary 见 trace 对上值就放行' }, async () => {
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

  test('X11: a header that only contains another column name is not copied as that column', { todo: '错放：copiedRows 经 toolColumnRef 把「失分项」认成「失分」并整列抄入' }, async () => {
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

  test('Y3: a station count used as the number of stations below 80 is not a verified count', { todo: '错放：groundProse 把等于站数的 N 和分数线 80 改成占位符，不看这句话是不是「低于 80 分的站数」' }, async () => {
    const t = tempHost()
    try {
      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const stations = t.runStore.get(scored.value.runId).result.scores.length
      const below = scored.value.stats.below80
      assert.notEqual(below, stations, 'sample city must not have every station below 80 on this rule')
      const low = scored.value.bands[0].stations
      const columns = [{ name: '区域', from: `${scored.value.bandTableId}:区域` }, { name: '站数', from: `${scored.value.bandTableId}:站数` }]
      const args = { components: [
        { type: 'conclusion', text: `见下表。其中 ${stations} 个站点低于 80 分。`, numbers: { low: { v: low, text: String(low), tag: 'computed' } } },
        { type: 'table', title: '分档', columns },
      ] }
      assertRejected(await renderReply(t.svc, args, 'y3-p6'), args)
    } finally { t.cleanup() }
  })

  test('Y3: a query station count used as stations below 80 is not that count', { todo: '错放：groundProse 把本会话查询的站数 12 标成 temporary，不看它是不是「低于 80 分」的站数' }, async () => {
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

  test('Y4: a weight of some other rule does not verify the named item', { todo: '错放：groundProse 的权重匹配只看方案里有没有这个数，不核是不是这句话里的考核项' }, async () => {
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

  test('Y5: a header that contains one longer column name is not that column when it is not the named column', { todo: '错放：toolColumnRef 用表头里最长的列名对上了「区域中位数」，不是「区域中位数差」' }, async () => {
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
      assertRejected(await renderReply(t.svc, args, 'y5-contain'), args)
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

  test('a conclusion number with a real trace but the wrong value is refused', { todo: '错放：verify 只核对 trace 键在不在运行里，不核对 v；checkRenderNumbers 只核对有没有 trace 或 tag' }, async () => {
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
})
