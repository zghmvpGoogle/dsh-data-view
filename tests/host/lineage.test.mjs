// Column lineage: formula tokens, field mappings, and header → id resolution. Numbers below come from the
// Guangzhou library and the synthetic mapping file, not from a real warehouse.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { LineageService, resolveColumn } from '../../library-host/src/lineage.ts'
import { GZ, REPO, tempHost } from './temp-library.mjs'

const textOf = node => (node.formula ?? []).map(token => token.text).join('')

function titlesOf(store, period, keys) {
  const table = store.decisions(period)
  const lists = [...(table?.decisions ?? []), ...(table?.interpretations ?? [])]
  return keys.map(key => lists.find(item => item.key === key)?.title || key)
}

function useMappings(host, rows, status = {}) {
  host.runStore.setDataService({
    async status() {
      return {
        kind: 'warehouse', label: '合成数仓', synthetic: true, note: '合成数据',
        mappings: { total: rows.length, measures: rows.filter(row => row.kind === 'measure').length, verified: 0, file: null, measureIds: [] },
        error: null,
        ...status,
      }
    },
    async input() { return null },
    async health() { return null },
    async mappings() { return rows },
  })
}

describe('lineage', () => {
  test('metric formula tokens match the library display, and an unmapped measure has no source', async () => {
    const t = tempHost()
    try {
      const svc = new LineageService(t.store, t.runStore, t.service)
      const doc = t.store.get(GZ)
      const node = await svc.node(GZ, 'delivery_complaint_rate')
      assert.equal(textOf(node), '配送客诉率 = 客诉单量 ÷ 推配送订单')
      assert.equal(node.kind, 'metric')
      assert.equal(node.kindLabel, '指标')
      assert.equal(node.unit, '%')
      assert.equal(node.description, doc.metrics.find(metric => metric.id === 'delivery_complaint_rate').definition)
      assert.equal(node.source, undefined)
      assert.deepEqual(node.formula.filter(token => token.ref).map(token => token.ref), ['complaint_orders', 'pushed_delivery_orders'])
      assert.deepEqual(node.inputs.map(input => input.id), ['complaint_orders', 'pushed_delivery_orders'])
      for (const id of ['complaint_orders', 'pushed_delivery_orders']) {
        const measure = await svc.node(GZ, id)
        assert.equal(measure.kind, 'measure', id)
      }
      const complaint = await svc.node(GZ, 'complaint_orders')
      assert.equal(complaint.source, null)
      assert.equal(complaint.formula, undefined)
      assert.equal(complaint.facts.find(item => item.label === '统计方式').value, '计数')
      assert.equal(complaint.unit, '单')
      const view = t.store.object(GZ, 'delivery_complaint_rate')
      assert.equal(node.provisional, view.provisional)
      assert.deepEqual(node.decisions, titlesOf(t.store, '2026-10', view.decisionKeys))
      assert.equal(node.quote, view.sources[0].text.length > 60 ? `${view.sources[0].text.slice(0, 60)}…` : view.sources[0].text)
      assert.equal(node.facts.find(item => item.label === '方向').value, '越低越好')
      assert.equal(node.facts.find(item => item.label === '统计口径'), undefined)

      const onTime = await svc.node(GZ, 'delivery_on_time_rate')
      const metric = doc.metrics.find(item => item.id === 'delivery_on_time_rate')
      assert.equal(textOf(onTime), `${metric.name} = ${metric.formula.display}`)
      for (const item of doc.metrics) {
        if (!item.formula?.ast) continue
        const built = await svc.node(GZ, item.id)
        assert.equal(textOf(built), `${item.name} = ${item.formula.display}`, item.id)
      }
      const plain = await svc.node(GZ, 'actual_capacity_rate')
      assert.equal(textOf(plain), '实际产能满足率 = 站点20单骑手数/实际需求人数')
    } finally { t.cleanup() }
  })

  test('scoring rule opens the metric and its parameters; a parameter without a mapping lists target values', async () => {
    const t = tempHost()
    try {
      const svc = new LineageService(t.store, t.runStore, t.service)
      const doc = t.store.get(GZ)
      const node = await svc.node(GZ, 'score_delivery_duration_2_1km')
      assert.equal(node.kind, 'scoringRule')
      assert.equal(node.kindLabel, '考核项计分')
      assert.equal(node.unit, '分')
      assert.equal(textOf(node), '2.1km以内单均配送时长得分 = 分段线性(2.1km以内单均配送时长、X)')
      assert.deepEqual(node.formula.filter(token => token.ref).map(token => [token.text, token.ref]), [
        ['2.1km以内单均配送时长', 'delivery_duration_2_1km'],
        ['X', 'param:score_delivery_duration_2_1km:X'],
      ])
      assert.ok(node.inputs.some(input => input.id === 'delivery_duration_2_1km' && input.kind === 'metric'))
      assert.ok(node.inputs.some(input => input.id === 'param:score_delivery_duration_2_1km:X' && input.kind === 'param'))
      assert.equal(node.facts.find(item => item.label === '类别').value, '权重项')
      assert.equal(node.facts.find(item => item.label === '权重').value, '10 分')
      const pipeline = await t.service.pipeline()
      const rule = doc.scoringRules.find(item => item.id === 'score_delivery_duration_2_1km')
      assert.equal(node.description, pipeline.ruleText(rule, {}))

      const safety = await svc.node(GZ, 'score_safety')
      assert.equal(textOf(safety), '安全管理得分 = 规则表(安全管理)')
      for (const id of ['safety_management', 'red_light_rate', 'wrong_way_rate', 'intersection_speeding_rate', 'helmet_rate']) {
        assert.ok(safety.inputs.some(input => input.id === id), id)
      }

      const param = await svc.node(GZ, 'param:score_schedule_capacity_rate:a')
      assert.equal(param.kind, 'param')
      assert.equal(param.name, '参数 a')
      assert.equal(param.source, null)
      assert.equal(param.inputs.length, 0)
      assert.match(param.facts.find(item => item.label === '目标值').value, /1\.05/)
      assert.equal(await svc.node(GZ, 'param:score_delivery_duration_2_1km:nope'), null)
      assert.equal(await svc.node(GZ, 'param:missing_rule:X'), null)
    } finally { t.cleanup() }
  })

  test('synthetic mappings fill the measure, parameter and station source', async () => {
    const t = tempHost()
    try {
      const rows = JSON.parse(readFileSync(join(REPO, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings
      useMappings(t, rows)
      const svc = new LineageService(t.store, t.runStore, t.service)
      const pushed = await svc.node(GZ, 'pushed_delivery_orders')
      assert.equal(pushed.source.table, 'report_灯塔_订单_站点')
      assert.deepEqual(pushed.source.columns, ['推配单量'])
      assert.equal(pushed.source.expression, 'sum("推配单量")')
      assert.equal(pushed.source.sql, 'select "站点ID" as key, sum("推配单量") as value from "report_灯塔_订单_站点" where "日期" >= {from} and "日期" <= {to} group by "站点ID"')
      assert.match(pushed.source.sql, /group by "站点ID"/)
      assert.equal(pushed.source.state, '已验证')
      assert.equal(pushed.source.dataSource, '合成数仓')
      assert.equal(pushed.source.synthetic, true)
      assert.equal(pushed.source.sample, false)
      assert.equal(pushed.source.verification.dataset, 'synthetic-warehouse')
      assert.equal(pushed.source.verification.matchesTruth, true)
      assert.equal(pushed.source.verification.sample, undefined)

      const param = await svc.node(GZ, 'param:score_delivery_duration_2_1km:X')
      assert.equal(param.kind, 'param')
      assert.equal(param.source.table, 'report_kpi考核目标')
      assert.ok(param.source.columns.includes('短距离段单均配送时长目标'))
      assert.equal(param.source.sql, 'select "站点ID" as key, max("短距离段单均配送时长目标") as value from "report_kpi考核目标" where "月份" = {period} group by "站点ID"')
      assert.equal(param.source.state, '已验证')

      const windowed = await svc.node(GZ, 'invalid_salary_closes')
      assert.equal(windowed.source.window, '上月 29 日至本月 28 日')

      const station = await svc.node(GZ, 'station')
      assert.equal(station.kind, 'station')
      assert.equal(station.name, '站点')
      assert.equal(station.source.expression, undefined)
      assert.equal(station.source.sql, rows.find(row => row.kind === 'entity').sql)
      assert.equal(station.source.columns[0], '站点ID')
      assert.ok(station.source.columns.includes('站点名称'))
      assert.equal(new Set(station.source.columns).size, station.source.columns.length)
      // tables of the query are named as tables, not listed as columns
      assert.equal(station.source.table, 'base_站点、base_城市')
      assert.ok(!station.source.columns.includes('base_站点'))
    } finally { t.cleanup() }
  })

  test('a draft mapping keeps the measureSql shape, including the filter', async () => {
    const t = tempHost()
    try {
      useMappings(t, [{
        kind: 'measure', target: 'complaint_orders', table: 'report_客诉', value: 'sum("客诉单量")',
        keyColumn: '站点ID', dateColumn: '日期', filter: '"状态" = 1', state: 'draft', window: { cutoffDay: 25 },
      }], { kind: 'sample', label: '样例数据', synthetic: false })
      const svc = new LineageService(t.store, t.runStore, t.service)
      const node = await svc.node(GZ, 'complaint_orders')
      assert.equal(node.source.sql, 'select "站点ID" as key, sum("客诉单量") as value from "report_客诉" where "日期" >= {from} and "日期" <= {to} and ("状态" = 1) group by "站点ID"')
      assert.deepEqual(node.source.columns, ['客诉单量', '状态'])
      assert.equal(node.source.window, '上月 26 日至本月 25 日')
      assert.equal(node.source.state, '草稿')
      assert.equal(node.source.sample, true)
      assert.equal(node.source.dataSource, '样例数据')
    } finally { t.cleanup() }
  })

  test('station, aggregation, grade, payout, override and target nodes; unknown ids are null', async () => {
    const t = tempHost()
    try {
      const svc = new LineageService(t.store, t.runStore, t.service)
      const doc = t.store.get(GZ)
      const station = await svc.node(GZ, 'station')
      assert.equal(station.kind, 'station')
      assert.equal(station.kindLabel, '站点')
      assert.equal(station.name, '站点')
      assert.equal(station.source.sample, true)
      assert.equal(station.source.table, 'base_站点、base_城市')
      assert.match(station.source.sql, /站点ID/)
      assert.equal(station.source.state, '已映射')

      const agg = await svc.node(GZ, 'aggregation_total')
      const body = String(doc.aggregation.formulaDecided ?? doc.aggregation.totalFormula).replace(/^(?:总得分|总分)\s*=\s*/, '')
      assert.equal(agg.kind, 'aggregation')
      assert.equal(agg.kindLabel, '总分')
      assert.equal(agg.unit, '分')
      assert.equal(textOf(agg), `总分 = ${body}`)
      assert.equal(agg.facts.find(item => item.label === '权重合计').value, String(doc.aggregation.weightSum))
      assert.deepEqual(agg.inputs.map(input => input.id), doc.scoringRules.map(rule => rule.id))
      assert.deepEqual(agg.inputs.map(input => input.name), doc.scoringRules.map(rule => rule.item))

      const grade = await svc.node(GZ, 'grade_monthly')
      assert.equal(grade.kind, 'gradeRule')
      assert.equal(grade.kindLabel, '评级')
      assert.deepEqual(grade.formula, [
        { text: '评级' }, { text: ' = ' }, { text: '按 ' }, { text: '总分', ref: 'aggregation_total' }, { text: ' 对照分组目标线和安全线' },
      ])
      assert.deepEqual(grade.inputs, [{ id: 'aggregation_total', name: '总分', kind: 'aggregation' }])
      assert.equal(grade.facts.find(item => item.label === '分组').value, '排名区域')
      assert.equal(grade.facts.find(item => item.label === '站点难度 A').value, '目标线 100 · 安全线 80')
      assert.equal(grade.description, doc.gradeRules[0].grades.map(item => `${item.name}：${item.rule}`).join('；'))

      const payout = await svc.node(GZ, 'payout_bonus_pool')
      assert.equal(payout.kind, 'payoutRule')
      assert.equal(payout.formula, undefined)
      assert.equal(payout.description, doc.payoutRules.find(item => item.id === 'payout_bonus_pool').formula)
      assert.ok(payout.inputs.some(input => input.id === 'grade_monthly' && input.kind === 'gradeRule'))
      assert.ok(payout.inputs.some(input => input.id === 'completed_delivery_orders' && input.kind === 'measure'))

      const override = await svc.node(GZ, 'override_new_station_exam_exemption')
      assert.equal(override.kind, 'override')
      assert.match(override.description, /新开站自首日订单量大于50单/)
      assert.match(override.description, /14天内不考核此项指标/)
      assert.ok(override.inputs.some(input => input.id === 'score_schedule_capacity_rate'))

      const target = await svc.node(GZ, 'target_ontime_t0')
      assert.equal(target.kind, 'target')
      assert.equal(target.description, '0.88')
      assert.deepEqual(target.inputs.map(input => input.id), ['delivery_on_time_rate'])

      assert.equal(await svc.node(GZ, 'no-such-object'), null)
      assert.equal(await svc.node('no-such-version', 'station'), null)
      assert.equal(await svc.node(GZ, 'param:'), null)
    } finally { t.cleanup() }
  })

  test('resolveColumn matches a header to a library id', () => {
    const t = tempHost()
    try {
      const doc = t.store.get(GZ)
      assert.equal(resolveColumn(doc, '站点'), 'station')
      assert.equal(resolveColumn(doc, '站点名称'), 'station')
      assert.equal(resolveColumn(doc, '站点名'), 'station')
      assert.equal(resolveColumn(doc, '总分'), 'aggregation_total')
      assert.equal(resolveColumn(doc, '总得分'), 'aggregation_total')
      assert.equal(resolveColumn(doc, ' 总 分 '), 'aggregation_total')
      assert.equal(resolveColumn(doc, '评级'), 'grade_monthly')
      assert.equal(resolveColumn(doc, '等级'), 'grade_monthly')
      // scoring-rule item is tried before metric name, so the shared label opens the assessment item
      // a bare name is the value column (the metric); the rule only through 得分 or an item name no metric has
      assert.equal(resolveColumn(doc, '配送准时率'), 'delivery_on_time_rate')
      assert.equal(resolveColumn(doc, '配送准时率（%）'), 'delivery_on_time_rate')
      assert.equal(resolveColumn(doc, '筹建站员工地推试点'), 'score_ground_promotion')
      assert.equal(resolveColumn(doc, '配送准时率得分'), 'score_delivery_on_time_rate')
      assert.equal(resolveColumn(doc, '配送客诉率'), 'delivery_complaint_rate')
      assert.equal(resolveColumn(doc, '推配单量'), 'pushed_delivery_orders')
      assert.equal(resolveColumn(doc, '2.1km以内单均配送时长得分'), 'score_delivery_duration_2_1km')
      assert.equal(resolveColumn(doc, '无关文字'), null)
      assert.equal(resolveColumn(doc, ''), null)
    } finally { t.cleanup() }
  })
})
