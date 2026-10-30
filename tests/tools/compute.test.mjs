// metric_compute / score_compute / render / export_excel over the engine run store, on the sample city.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { metricCompute, scoreCompute } from '../../tools/src/compute.ts'
import { exportFromRuns, renderFromRuns } from '../../tools/src/run-cards.ts'
import { parseResultId } from '../../tools/src/run-util.ts'
import { renderReply } from '../../tools/src/render-reply.ts'
import { toolTable } from '../../tools/src/tool-tables.ts'
import { checkRenderNumbers } from '../../guards/src/checks.ts'
import { checkRenderAssumptions } from '../../tools/src/render-check.ts'
import { GZ, SZ, tempHost } from '../host/temp-library.mjs'

const RULE = 'score_delivery_on_time_rate'

async function computed(t, args = {}) {
  const out = await metricCompute(t.svc, { metric: '配送准时率', city: '广州', ...args })
  assert.equal(out.value.found, undefined, JSON.stringify(out.value))
  return out
}

describe('metric_compute', () => {
  test('computes the metric of every station on the sample city, labelled 样例数据 / 假设, with traces into the stored run', async () => {
    const t = tempHost()
    try {
      const { value, meta } = await computed(t)
      assert.match(value.resultId, /^res_delivery_on_time_rate@run-[0-9a-f]{12}$/)
      assert.deepEqual(parseResultId(value.resultId), { kind: 'res', object: 'delivery_on_time_rate', runId: value.runId })
      assert.deepEqual([value.versionId, value.city, value.stations, value.label, value.dataSource], [GZ, '广州', 20 - value.missing.length, 'assumed', 'sample'])
      assert.ok(value.stations >= 18)
      assert.equal(value.provisional, true, 'ontime-fake-orders 在合成数据上高影响，待人确认，标代确认')
      assert.ok(value.decisionKeys.includes('ontime-fake-orders'))
      assert.ok(value.decisionKeys.includes('denominator-exclusions'))
      assert.ok(meta.facts.some(f => f.label === '代确认决策' && f.value.includes('ontime-fake-orders') && !f.value.includes('denominator-exclusions')))
      const run = t.runStore.get(value.runId)
      // the numbers are the engine's, not invented: min and max over the metric traces
      const values = Object.values(run.result.traces).filter(x => x.kind === 'metric' && x.object === 'delivery_on_time_rate').map(x => x.value).filter(v => typeof v === 'number')
      assert.equal(value.stats.min.value, Math.min(...values))
      assert.equal(value.stats.max.value, Math.max(...values))
      assert.ok(run.result.traces[value.stats.min.trace], 'trace id exists in the stored run')
      assert.deepEqual(value.lowest.map(r => r.value), [...value.lowest.map(r => r.value)].sort((a, b) => a - b))

      assert.equal(meta.kind, 'dsa/step')
      assert.equal(meta.tool, 'metric_compute')
      assert.equal(meta.status, 'assumption')
      assert.equal(meta.runId, value.runId)
      assert.ok(meta.facts.some(f => f.label === '标签' && /样例数据/.test(f.value) && /假设/.test(f.value)))
      assert.ok(meta.facts.some(f => f.label === '数据来源' && /sample-city/.test(f.value)))
      const cell = meta.preview.rows[0].value
      assert.deepEqual([cell.tag, cell.run, cell.trace], ['assumed', value.runId, value.lowest[0].trace])
      assert.match(cell.text, /%$/, 'a ratio is shown as a percentage')
      assert.equal(meta.preview.totalRows, value.stations)
      assert.match(meta.code.text, /推配送订单/)

      const complaint = await metricCompute(t.svc, { metric: '配送客诉率', city: '广州' })
      assert.equal(complaint.value.provisional, true)
      assert.ok(complaint.value.decisionKeys.includes('delivery-complaint-rate'))
      assert.ok(complaint.value.decisionKeys.includes('denominator-exclusions'), 'auto keys stay in decisionKeys')
      assert.deepEqual(complaint.meta.facts.find(f => f.label === '代确认决策').value.split('、'), ['delivery-complaint-rate'])
    } finally { t.cleanup() }
  })

  test('another city runs against its own library; same call twice shares one run', async () => {
    const t = tempHost()
    try {
      const gz = await computed(t), sz = await computed(t, { city: '深圳' })
      assert.equal(sz.value.versionId, SZ)
      assert.notEqual(sz.value.runId, gz.value.runId)
      assert.equal((await computed(t)).value.runId, gz.value.runId)
      assert.equal(t.runStore.list().length, 2)
    } finally { t.cleanup() }
  })

  test('unknown metric or missing name gives a not-found result, not a throw', async () => {
    const t = tempHost()
    try {
      assert.equal((await metricCompute(t.svc, { metric: '没有这个指标' })).value.found, false)
      assert.equal((await metricCompute(t.svc, {})).value.found, false)
      assert.equal((await metricCompute(t.svc, { metric: '配送准时率', versionId: 'nope' })).value.found, false)
      assert.equal(t.runStore.list().length, 0, 'nothing is computed for a refused call')
    } finally { t.cleanup() }
  })
})

describe('score_compute', () => {
  test('scores the metric\'s rule from a metric_compute result: original-text tests run first, traces point at score steps', async () => {
    const t = tempHost()
    try {
      const m = await computed(t)
      const { value, meta } = await scoreCompute(t.svc, { resultId: m.value.resultId })
      assert.match(value.resultId, /^sc_score_delivery_on_time_rate@run-[0-9a-f]{12}$/)
      assert.equal(value.runId, m.value.runId, 'the same run')
      assert.equal(value.rule.id, RULE)
      assert.equal(value.assessed + value.skipped.length, 20, 'every station is scored or says why not')
      assert.ok(value.assessed >= 18)
      assert.ok(value.tests.executable >= 1 && value.tests.pass === value.tests.executable && value.tests.failed.length === 0)
      const run = t.runStore.get(value.runId)
      const scores = run.result.scores.map(s => s.items.find(i => i.rule === RULE)).filter(i => i.assessed && typeof i.score.value === 'number').map(i => i.score.value)
      assert.equal(value.stats.min.value, Math.min(...scores))
      assert.equal(value.stats.max.value, Math.max(...scores))
      assert.equal(value.stats.below80, scores.filter(v => v < 80).length)
      assert.match(value.stats.min.trace, new RegExp(`^G\\d\\d/score/${RULE}$`))
      assert.ok(value.decisionKeys.length > 0 && value.provisional)

      assert.equal(meta.tool, 'score_compute')
      assert.equal(meta.status, 'assumption')
      assert.equal(meta.runId, value.runId)
      assert.ok(meta.facts.some(f => f.label === '原文测试用例' && /通过/.test(f.value)))
      assert.ok(meta.facts.some(f => f.label === '标签' && /样例数据/.test(f.value)))
      const lowest = meta.facts.find(f => f.label === '得分最低').value
      assert.deepEqual([lowest.tag, lowest.run, lowest.trace], ['assumed', value.runId, value.stats.min.trace])
      assert.ok(meta.preview.rows.every(r => r.score.trace && r.score.run === value.runId))
    } finally { t.cleanup() }
  })

  test('by rule name or metric without a resultId; bad result ids and rules are refused', async () => {
    const t = tempHost()
    try {
      const byRule = await scoreCompute(t.svc, { rule: '配送准时率', city: '深圳' })
      assert.equal(byRule.value.versionId, SZ)
      assert.equal(byRule.value.rule.id, RULE)
      const byMetric = await scoreCompute(t.svc, { metric: 'delivery_on_time_rate', city: '深圳' })
      assert.equal(byMetric.value.runId, byRule.value.runId)
      assert.equal((await scoreCompute(t.svc, { resultId: 'res_ontime_1012' })).value.found, false)
      assert.equal((await scoreCompute(t.svc, { resultId: 'res_delivery_on_time_rate@run-000000000000' })).value.found, false)
      assert.equal((await scoreCompute(t.svc, { rule: '没有这条规则' })).value.found, false)
    } finally { t.cleanup() }
  })
})

describe('render and export over a real result', () => {
  test('render with no result of ours in its components is left to the fixture (null)', async () => {
    const t = tempHost()
    try {
      assert.equal(await renderFromRuns(t.svc, { components: [{ type: 'conclusion', refs: ['res_ontime_score_1012'] }] }), null)
      assert.equal(await renderFromRuns(t.svc, {}), null)
      assert.equal(exportFromRuns(t.svc, { resultIds: ['res_ontime_1012'] }), null)
    } finally { t.cleanup() }
  })

  test('the reply is built from the run: every number has a trace or tag, assumptions list the decisions, run and traces pass through', async () => {
    const t = tempHost()
    try {
      const m = await computed(t)
      const s = await scoreCompute(t.svc, { resultId: m.value.resultId })
      const args = { components: [{ type: 'conclusion', refs: [s.value.resultId] }, { type: 'table', ref: s.value.resultId }, { type: 'distribution', ref: s.value.resultId }] }
      const { value, meta } = await renderFromRuns(t.svc, args)
      assert.equal(meta.kind, 'dsa/render')
      assert.equal(meta.runId, s.value.runId)
      assert.equal(value.runId, s.value.runId)
      assert.deepEqual(value.traceIds, meta.traceIds)
      const run = t.runStore.get(meta.runId)
      assert.ok(meta.traceIds.length > 5 && meta.traceIds.every(id => run.result.traces[id]), 'every cited trace exists in the run')
      assert.equal(meta.scheme, t.store.entry(GZ).label)
      assert.ok(meta.conclusion.numbers.min.trace && meta.conclusion.numbers.min.run === meta.runId)
      assert.deepEqual(['table', 'distribution', 'tree'], meta.evidence.map(e => e.type))
      assert.ok(meta.risks.some(r => /样例数据/.test(r.title)))
      assert.ok(meta.assumptions.some(a => /样例城市/.test(a.text)))
      // the two checks render goes through
      assert.equal(checkRenderNumbers(args, { meta }).ok, true, checkRenderNumbers(args, { meta }).message)
      const assumptions = checkRenderAssumptions(t.store, args, { meta })
      assert.equal(assumptions.ok, true, assumptions.feedback)
      assert.deepEqual(assumptions.requiredKeys, ['ontime-fake-orders'], '结论点名的配送准时率依赖高影响的待审决策，要列出（卡片已列）')
      const pending = t.store.pendingKeys(t.store.entry(GZ).period, s.value.decisionKeys)
      assert.ok(pending.includes('bad-weather-terms') && pending.includes('special-day-negative-formula'))
      assert.ok(s.value.decisionKeys.includes('bad-weather-blend') && s.value.decisionKeys.includes('ontime-fake-orders'))
      assert.ok(!pending.includes('bad-weather-blend') && pending.includes('ontime-fake-orders'))
      for (const key of pending) assert.ok(meta.assumptions.some(a => a.text.includes(`代确认口径 ${key}`)), `${key} is listed`)
      for (const key of s.value.decisionKeys) {
        if (pending.includes(key)) continue
        assert.ok(!meta.assumptions.some(a => a.text.includes(`代确认口径 ${key}`)), `${key} is not listed as 代确认`)
      }
      const table = meta.evidence.find(item => item.type === 'table')
      assert.equal(table.columns.find(column => column.label === '站点').lineage.id, 'station')
      assert.equal(table.columns.find(column => column.label === '指标值').lineage.id, 'delivery_on_time_rate')
      assert.equal(table.columns.find(column => column.label === '得分').lineage.id, RULE)
      assert.equal(table.columns.find(column => column.label === '总分').lineage.id, 'aggregation_total')
      assert.equal(table.columns.find(column => column.label === '评级').lineage.id, 'grade_monthly')
      assert.ok(table.columns.every(column => column.lineage.versionId === GZ))
    } finally { t.cleanup() }
  })

  test('the bands counted per 排名区域, the whole city last, cited by a render table (样例数据)', async () => {
    const t = tempHost()
    try {
      const m = await computed(t)
      const { value } = await scoreCompute(t.svc, { resultId: m.value.resultId })
      assert.match(value.bandTableId, /^tb_[0-9a-f]{12}$/)
      assert.match(value.cite, new RegExp(`${value.bandTableId}:列名`))
      const table = toolTable(value.bandTableId)
      const labels = value.bands.map(b => b.label)
      assert.deepEqual(table.columns.map(c => c.label), ['排名区域', '站数', ...labels])
      const city = table.rows.at(-1)
      assert.equal(city.region, '全市')
      assert.equal(city.stations.v, value.assessed)
      value.bands.forEach((b, i) => assert.equal(city[`band${i}`].v, b.stations))
      // the regions add up to the city, column by column
      const regions = table.rows.slice(0, -1)
      assert.ok(regions.length >= 1)
      for (const key of ['stations', ...labels.map((_, i) => `band${i}`)]) assert.equal(regions.reduce((a, r) => a + r[key].v, 0), city[key].v)
      // every header opens: the region down to the station source, the counts down to the scoring rule
      assert.equal(table.columns[0].lineage.node.formula.find(tok => tok.ref)?.ref.id, 'station')
      for (const column of table.columns.slice(1)) assert.equal(column.lineage.node.formula.find(tok => tok.ref)?.ref.id, RULE)

      const conclusion = { type: 'conclusion', text: '低分集中在少数区域（{n} 个站低于 60 分）。', numbers: { n: { v: value.bands[0].stations, text: String(value.bands[0].stations), tag: 'computed', from: `${value.bandTableId}:${labels[0]}`, row: '全市' } } }
      const columns = ['排名区域', '站数', labels[0], labels[1]].map(name => ({ name, from: `${value.bandTableId}:${name}` }))
      const ok = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: '各区域分档', columns }] })
      assert.equal(ok.value.found, undefined, JSON.stringify(ok.value.error ?? ok.value))
      const rendered = ok.meta.evidence.find(item => item.type === 'table')
      assert.equal(rendered.rows.length, table.rows.length)
      assert.equal(rendered.rows.at(-1).排名区域, '全市')
    } finally { t.cleanup() }
  })

  test('a column from an sc_ result id needs no other cite; rows keyed by the tool\'s own fields line up with the columns', async () => {
    const t = tempHost()
    try {
      const m = await computed(t)
      const { value } = await scoreCompute(t.svc, { resultId: m.value.resultId })
      const conclusion = { type: 'conclusion', text: '{n} 个站低于 80 分。', numbers: { n: { v: value.stats.below80, text: String(value.stats.below80), tag: 'computed', formula: `count({${value.tableId}:得分} < 80)` } } }
      const cell = r => ({ v: r.score, text: r.score.toFixed(1), tag: 'assumed', trace: r.trace, run: value.runId })
      const columns = [{ name: '站点' }, { name: '配送准时率得分', from: value.resultId }]
      const keyed = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: '低分站', columns, rows: value.lowest.map(r => ({ 站点: r.name, 配送准时率得分: r.score })) }] })
      assert.equal(keyed.value.found, undefined, JSON.stringify(keyed.value.error ?? keyed.value))
      assert.equal(keyed.meta.evidence[0].columns[1].lineage.id, RULE)
      const tool = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: '低分站', columns, rows: value.lowest.map(r => ({ name: r.name, score: cell(r) })) }] })
      assert.equal(tool.value.found, undefined, JSON.stringify(tool.value.error ?? tool.value))
      const rows = tool.meta.evidence[0].rows
      assert.deepEqual(rows.map(r => r.站点), value.lowest.map(r => r.name))
      assert.deepEqual(rows.map(r => r.配送准时率得分.v), value.lowest.map(r => r.score))
      // left empty, the column is filled station by station from the result's run, each cell with its trace
      const empty = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: '低分站', columns, rows: value.lowest.map(r => ({ 站点: r.name })) }] })
      assert.equal(empty.value.found, undefined, JSON.stringify(empty.value.error ?? empty.value))
      assert.deepEqual(empty.meta.evidence[0].rows.map(r => [r.配送准时率得分.v, r.配送准时率得分.trace, r.配送准时率得分.run]), value.lowest.map(r => [r.score, r.trace, value.runId]))
      // a changed score is still refused
      const wrong = await renderReply(t.svc, { components: [conclusion, { type: 'table', title: '低分站', columns, rows: value.lowest.map((r, i) => ({ 站点: r.name, 配送准时率得分: i ? r.score : r.score + 7 })) }] })
      assert.ok(wrong.value.error, '改过的得分被退回')
    } finally { t.cleanup() }
  })

  test('score lines and the station count written straight into the conclusion are grounded; other bare numbers still bounce', async () => {
    const t = tempHost()
    try {
      const m = await computed(t)
      const { value } = await scoreCompute(t.svc, { resultId: m.value.resultId })
      const stations = t.runStore.get(value.runId).result.scores.length
      const low = value.bands[0].stations
      const columns = [{ name: '排名区域', from: `${value.bandTableId}:排名区域` }, { name: '站数', from: `${value.bandTableId}:站数` }]
      const reply = text => ({ components: [{ type: 'conclusion', text, numbers: { low: { v: low, text: String(low), tag: 'computed', from: `${value.bandTableId}:低于 60 分`, row: '全市' } } }, { type: 'table', title: '各区域', columns }] })
      const args = reply(`全市 ${stations} 个站里 {low} 个低于 60 分，60–80 分和低于 80 分的站集中在少数区域。`)
      const out = await renderReply(t.svc, args)
      assert.equal(out.value.found, undefined, JSON.stringify(out.value.error ?? out.value))
      assert.equal(checkRenderNumbers(args, out).ok, true, checkRenderNumbers(args, out).feedback)
      const shown = out.meta.conclusion
      assert.doesNotMatch(shown.text.replace(/\{[^}]*\}/g, ''), /\d/)
      assert.deepEqual([shown.numbers.分数线60.tag, shown.numbers.分数线80.v, shown.numbers[`站数${stations}`].tag], ['quoted', 80, 'computed'])
      // a rule weight after 权重, and a library name with digits in it (spaces allowed), are not bare data either
      const doc = t.svc.store.doc(GZ)
      const weight = doc.scoringRules.find(r => r.id === RULE).weight
      const named = doc.scoringRules.map(r => r.item).find(item => /\d/.test(item))
      assert.ok(named, 'the sample scheme has an item with digits in its name')
      const spaced = named.replace(/(\d[\d.]*)/, '$1 ')
      const more = reply(`配送准时率权重 ${weight} 分，{low} 个站低于 60 分；${spaced} 也偏低。`)
      const grounded = await renderReply(t.svc, more)
      assert.equal(checkRenderNumbers(more, grounded).ok, true, checkRenderNumbers(more, grounded).feedback)
      assert.equal(grounded.meta.conclusion.numbers[`权重${weight}`].tag, 'quoted')
      assert.deepEqual(grounded.meta.conclusion.names, [spaced])
      // names the model writes into its own input do not count: only render's output lists them
      const claimed = { components: [{ ...more.components[0], text: '{low} 个站，另有 37 个。', names: ['37'] }, more.components[1]] }
      assert.equal(checkRenderNumbers(claimed, await renderReply(t.svc, claimed)).ok, false)
      // a count that matches nothing, or a score that is data, is left for the number check
      for (const text of [`全市 ${stations + 7} 个站里 {low} 个低于 60 分。`, '{low} 个站得 0 分。', '{low} 个站低于 65 分。', '{low} 个站权重 37 分。']) {
        const bare = reply(text)
        const bounced = await renderReply(t.svc, bare)
        assert.equal(checkRenderNumbers(bare, bounced).ok, false, text)
      }
    } finally { t.cleanup() }
  })

  test('the export writes the run workbook and lists its traces', async () => {
    const t = tempHost()
    try {
      const m = await computed(t)
      const s = await scoreCompute(t.svc, { resultId: m.value.resultId })
      const { value, meta } = exportFromRuns(t.svc, { resultIds: [m.value.resultId, s.value.resultId] })
      assert.equal(meta.kind, 'dsa/export')
      assert.match(meta.fileName, /^广州-配送准时率-样例数据\.xlsx$/)
      assert.deepEqual([meta.source.runId, meta.source.traceIds], [s.value.runId, 20])
      assert.deepEqual(meta.sheets.map(x => [x.name, x.rows])[0], ['站点明细', 20])
      assert.equal(value.mock, undefined)
      assert.equal(value.path, meta.path)
      assert.match(String(value.note), /已写出/)
      assert.equal(value.runId, s.value.runId)
      assert.equal(value.traceCount, 20)
    } finally { t.cleanup() }
  })
})

describe('score_compute rule 总分', () => {
  test('every station\'s total and grade, the grade counts, the lowest grade and each station\'s largest losses (样例数据)', async () => {
    const t = tempHost()
    try {
      const { value, meta } = await scoreCompute(t.svc, { rule: '总分', city: '广州' })
      assert.equal(value.found, undefined, JSON.stringify(value))
      const run = t.runStore.get(value.runId)
      assert.equal(value.stations, run.result.scores.length)
      assert.equal(Object.values(value.grades).reduce((a, b) => a + b, 0), value.stations)
      for (const s of value.lowestGradeStations) assert.equal(s.grade, value.lowestGrade)
      // sorted by total, ascending; each total matches its trace
      const totals = value.lowestTotals.map(s => s.total).filter(v => v !== null)
      assert.deepEqual(totals, [...totals].sort((a, b) => a - b))
      for (const s of value.lowestTotals) if (s.totalTrace) assert.equal(run.result.traces[s.totalTrace].value, s.total)
      // losses follow station_diagnose: weight × (100 − score) ÷ 100, largest first
      const first = value.lowestTotals[0]
      const score = run.result.scores.find(sc => sc.station === first.station)
      const item = score.items.find(i => i.rule === first.topLosses[0].rule)
      assert.ok(Math.abs(first.topLosses[0].lost - item.effectiveWeight * (100 - item.score.value) / 100) < 0.01)
      assert.match(value.tableId, /^tb_[0-9a-f]{12}$/)
      assert.deepEqual(meta.preview.columns.map(c => c.label), ['站点', '总分', '评级', '第一失分项', '第一失分'])
      assert.match(value.gradeTableId, /^tb_[0-9a-f]{12}$/)
      assert.match(value.cite, new RegExp(`${value.tableId}:列名`))
      assert.match(meta.summary, /考核结果 · \d+ 个站点/)
      assert.equal((await scoreCompute(t.svc, { rule: '不存在', city: '广州' })).value.found, false)
    } finally { t.cleanup() }
  })
})
