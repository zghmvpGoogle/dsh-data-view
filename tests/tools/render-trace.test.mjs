// render without a metric_compute / score_compute result id: ground numbers on any run's traces, or return an error.
// Sample-city figures below are 样例数据, not a real assessment result.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { checkRenderNumbers } from '../../guards/src/checks.ts'
import { metricCompute, scoreCompute } from '../../tools/src/compute.ts'
import { stationDiagnose } from '../../tools/src/diagnose.ts'
import { exportExcel } from '../../tools/src/run-cards.ts'
import { renderReply, withoutRepeatedUnit } from '../../tools/src/render-reply.ts'
import { checkRenderAssumptions } from '../../tools/src/render-check.ts'
import { tempHost } from '../host/temp-library.mjs'

function componentsOf(runId, trace, lost) {
  return [
    {
      type: 'conclusion',
      text: '失分最大项的失分是 {lost}，参考线是 {line}。配送准时率已自动通过，配送客诉率仍待审。',
      numbers: {
        lost: { v: lost, text: String(lost), tag: 'assumed', trace, run: runId },
        line: { v: 80, text: '80', tag: 'quoted' },
      },
    },
    {
      type: 'table',
      title: '失分',
      resultId: runId,
      columns: [{ key: 'item', label: '考核项' }, { key: 'lost', label: '失分', align: 'end' }],
      rows: [{ item: '考核项', lost: { v: lost, text: String(lost), tag: 'assumed', trace, run: runId } }],
      totalRows: 1,
    },
  ]
}

describe('render accepts what a model writes when the intent is plain', () => {
  test('rows in column order, word cells with a tag, a word placeholder and a repeated unit', async () => {
    const t = tempHost()
    try {
      const diagnosed = await stationDiagnose(t.svc, { station: '天河一站', city: '广州' })
      const runId = diagnosed.value.runId
      const item = diagnosed.value.items.find(row => row.traceId && typeof row.lost === 'number')
      const lost = { v: item.lost, text: String(item.lost), tag: 'assumed', trace: item.traceId, run: runId }
      const { value, meta } = await renderReply(t.svc, { components: [
        { type: 'conclusion', text: '{range} 共 {n} 个站点，失分 {lost}。', numbers: {
          range: { v: '10 月 1–10 日', text: '10 月 1–10 日', tag: 'quoted' },
          n: { v: 20, text: '20 个', tag: 'inferred' },
          lost,
        } },
        { type: 'table', title: '失分', columns: [{ key: 'item', label: '考核项' }, { key: 'lost', label: '失分' }],
          rows: [[{ v: item.item, text: item.item, tag: 'quoted' }, lost]] },
      ] })
      assert.equal(value.found, undefined, JSON.stringify(value.error ?? value))
      assert.equal(meta.conclusion.text, '10 月 1–10 日 共 {n}站点，失分 {lost}。')
      assert.equal(meta.conclusion.numbers.range, undefined)
      // The rendered card comes back with the rule for the reply text that follows it.
      assert.match(value.reply, /正文只写 1–3 句/)
      assert.equal(meta.evidence[0].rows[0].item, item.item)
      assert.equal(meta.evidence[0].rows[0].lost.trace, item.traceId)
    } finally {
      t.cleanup()
    }
  })

  test('a unit the number already carries is not written twice', () => {
    assert.equal(withoutRepeatedUnit('在营 {n} 个站点，{n}个', 'n', '57 个'), '在营 {n}站点，{n}')
    assert.equal(withoutRepeatedUnit('得分 {s} 分', 's', '10.7 分'), '得分 {s}')
    assert.equal(withoutRepeatedUnit('准时率 {r}，', 'r', '88.81%'), '准时率 {r}，')
    assert.equal(withoutRepeatedUnit('{n} 站', 'n', '57'), '{n} 站')
  })
})

describe('render from traces of any run', () => {
  test('station_diagnose traces render as given; a missing trace or run is listed, and no citation is an error', async () => {
    const t = tempHost()
    try {
      const diagnosed = await stationDiagnose(t.svc, { station: '天河一站', city: '广州' })
      assert.equal(diagnosed.value.found, undefined, JSON.stringify(diagnosed.value.error ?? ''))
      const runId = diagnosed.value.runId
      const item = diagnosed.value.items.find(row => row.traceId && typeof row.lost === 'number')
      assert.ok(item, 'diagnose returned a traced loss')
      const args = { components: componentsOf(runId, item.traceId, item.lost) }
      const { value, meta } = await renderReply(t.svc, args)
      assert.equal(value.found, undefined, JSON.stringify(value.error ?? value))
      assert.equal(meta.kind, 'dsa/render')
      assert.equal(meta.runId, runId)
      assert.equal(meta.conclusion.text, args.components[0].text)
      assert.equal(meta.conclusion.numbers.lost.v, item.lost)
      assert.equal(meta.conclusion.numbers.lost.trace, item.traceId)
      assert.equal(meta.conclusion.numbers.lost.run, runId)
      assert.equal(meta.conclusion.numbers.lost.tag, 'assumed')
      assert.equal(meta.conclusion.numbers.line.tag, 'quoted')
      assert.equal(meta.conclusion.numbers.line.run, undefined)
      assert.equal(meta.evidence[0].type, 'table')
      assert.equal(meta.evidence[0].rows[0].lost.trace, item.traceId)
      assert.equal(meta.evidence[0].rows[0].lost.run, runId)
      assert.ok(meta.traceIds.includes(item.traceId))
      assert.ok(meta.risks.some(r => r.title.includes('样例数据') && r.title.includes('不是真实结果')))
      assert.equal(meta.assumptions.filter(a => a.text.includes('样例数据')).length, 1)
      assert.equal(checkRenderNumbers(args, { meta }).ok, true, checkRenderNumbers(args, { meta }).message)
      const assumptions = checkRenderAssumptions(t.store, args, { meta })
      assert.equal(assumptions.ok, true, assumptions.feedback)
      // 配送客诉率 rests on a pending decision; 配送准时率 on ontime-fake-orders, pending for its high impact
      assert.deepEqual([...assumptions.requiredKeys].sort(), ['delivery-complaint-rate', 'ontime-fake-orders'], '结论提到了带暂定决策的配送客诉率和配送准时率')
      assert.ok(!assumptions.requiredKeys.includes('denominator-exclusions'))
      for (const key of assumptions.requiredKeys) assert.ok(meta.assumptions.some(a => a.text.includes(`代确认口径 ${key}`)), key)
      assert.ok(!meta.assumptions.some(a => a.text.includes('代确认口径 denominator-exclusions')))

      const again = await renderReply(t.svc, {
        components: [
          ...componentsOf(runId, item.traceId, item.lost),
          { type: 'assumptions', items: [{ kind: 'scope', text: '样例数据，不是真实经营数据', confirmed: false }] },
          { type: 'risks', items: [{ level: 'warning', title: '样例数据，不是真实结果', detail: '已写明' }] },
        ],
      })
      assert.equal(again.meta.assumptions.filter(a => a.text.includes('样例数据')).length, 1)
      assert.equal(again.meta.risks.filter(r => r.title.includes('不是真实结果') || r.detail.includes('不是真实结果')).length, 1)
      // components without a type are read by their items: a level makes risks, a kind makes assumptions
      const untyped = await renderReply(t.svc, {
        components: [
          ...componentsOf(runId, item.traceId, item.lost),
          { items: [{ kind: 'scope', text: '只看广州', confirmed: false }] },
          { items: [{ level: 'warning', title: '强排是全城联动', detail: '别的站会跟着变' }] },
        ],
      })
      assert.equal(untyped.value.found, undefined, JSON.stringify(untyped.value.error ?? untyped.value))
      assert.ok(untyped.meta.assumptions.some(a => a.text === '只看广州'))
      assert.ok(untyped.meta.risks.some(r => r.title === '强排是全城联动'))

      // a number with a run but no trace (奖金 from score_simulate) is labelled by its tag; the run is not kept
      const bonus = await renderReply(t.svc, {
        components: [
          { type: 'conclusion', text: '失分 {lost}，奖金 {bonus}。', numbers: { lost: { v: item.lost, text: String(item.lost), tag: 'assumed', trace: item.traceId, run: runId }, bonus: { v: 8613.48, text: '8613.48', tag: 'assumed', run: runId } } },
        ],
      })
      assert.equal(bonus.value.found, undefined, JSON.stringify(bonus.value.error ?? bonus.value))
      assert.deepEqual(bonus.meta.conclusion.numbers.bonus, { v: 8613.48, text: '8613.48', tag: 'assumed' })
      const noRun = await renderReply(t.svc, {
        components: [{ type: 'conclusion', text: '奖金 {bonus}', numbers: { bonus: { v: 1, text: '1', tag: 'assumed', run: 'run-000000000000' } } }],
      })
      assert.match(noRun.value.error, /运行 run-000000000000 不存在/)

      const missingTrace = await renderReply(t.svc, {
        components: [
          { type: 'conclusion', text: '失分 {lost}', numbers: { lost: { v: 1, text: '1', tag: 'assumed', trace: 'no/such/trace', run: runId } } },
          { type: 'trend', title: '趋势', unit: '分', x: ['一'], series: [{ name: '全市', values: [1], tag: 'assumed', trace: 'also/missing', run: runId }] },
        ],
      })
      assert.equal(missingTrace.value.found, false)
      assert.notEqual(missingTrace.meta.kind, 'dsa/render')
      assert.match(missingTrace.value.error, /components\[0\]\.numbers\.lost/)
      assert.match(missingTrace.value.error, /no\/such\/trace/)
      assert.match(missingTrace.value.error, /components\[1\]\.series\[0\]/)
      assert.match(missingTrace.value.error, /also\/missing/)
      assert.doesNotMatch(missingTrace.value.error, /10-01 至 10-12/)

      const missingRun = await renderReply(t.svc, {
        components: [{ type: 'conclusion', text: '失分 {lost}', numbers: { lost: { v: 1, text: '1', tag: 'assumed', trace: item.traceId, run: 'run-000000000000' } } }],
      })
      assert.equal(missingRun.value.found, false)
      assert.match(missingRun.value.error, /components\[0\]\.numbers\.lost/)
      assert.match(missingRun.value.error, /run-000000000000/)

      const noRunOnTrace = await renderReply(t.svc, {
        components: [{
          type: 'conclusion',
          text: '失分 {lost}，另一处 {other}',
          numbers: {
            lost: { v: item.lost, text: String(item.lost), tag: 'assumed', trace: item.traceId, run: runId },
            other: { v: 2, text: '2', tag: 'assumed', trace: item.traceId },
          },
        }],
      })
      assert.equal(noRunOnTrace.value.found, false)
      assert.match(noRunOnTrace.value.error, /numbers\.other/)
      assert.match(noRunOnTrace.value.error, /没有 run/)

      const none = await renderReply(t.svc, { components: [{ type: 'conclusion', text: '没有数字' }] })
      assert.equal(none.value.found, false)
      assert.equal(none.meta.kind, 'dsa/step')
      assert.match(none.value.error, /metric_compute/)
      assert.match(none.value.error, /score_compute/)
      assert.match(none.value.error, /station_diagnose/)
      assert.match(none.value.error, /score_simulate/)
      assert.match(none.value.error, /不会回落到固定样例/)
      assert.equal((await renderReply(t.svc, { components: [] })).value.found, false)
      const fixture = await renderReply(t.svc, { components: [{ type: 'conclusion', refs: ['res_ontime_score_1012'] }] })
      assert.equal(fixture.value.found, false)
      assert.notEqual(fixture.meta.kind, 'dsa/render')
      const gone = await renderReply(t.svc, { components: [{ type: 'conclusion', refs: ['sc_score_delivery_on_time_rate@run-000000000000'] }] })
      assert.equal(gone.value.found, false)
      assert.match(gone.value.error, /run-000000000000/)
      assert.notEqual(gone.meta.kind, 'dsa/render')

      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const fromId = await renderReply(t.svc, { components: [{ type: 'conclusion', refs: [scored.value.resultId] }] })
      assert.equal(fromId.value.found, undefined, JSON.stringify(fromId.value))
      assert.equal(fromId.meta.kind, 'dsa/render')
      assert.equal(fromId.meta.runId, scored.value.runId)

      const versionId = t.runStore.get(runId).versionId
      const traced = await renderReply(t.svc, {
        components: [
          { type: 'conclusion', text: '失分 {lost}', numbers: { lost: { v: item.lost, text: String(item.lost), tag: 'assumed', trace: item.traceId, run: runId } } },
          {
            type: 'table', title: '表头溯源',
            columns: [
              { key: 'station', label: '站点' },
              { key: 'rate', label: '配送准时率' },
              { key: 'alias', label: '推配单量' },
              { key: 'score', label: '2.1km以内单均配送时长得分' },
              { key: 'total', label: '总分（分）' },
              { key: 'grade', label: '评级' },
              { key: 'other', label: '无关列' },
              { key: 'explicit', label: '自定义', ref: 'delivery_complaint_rate' },
              { key: 'byId', label: '指定', lineage: 'station' },
              { key: 'param', label: '参数', lineage: { id: 'param:score_delivery_duration_2_1km:X', versionId } },
            ],
            // words, not numbers: a number written as text is checked like a number
            rows: [{ station: '甲', rate: '高', alias: '多', score: '满', total: '优', grade: '良好', other: 'x', explicit: 'y', byId: 'z', param: 'p' }],
          },
        ],
      })
      assert.equal(traced.value.found, undefined, JSON.stringify(traced.value.error ?? traced.value))
      const cols = traced.meta.evidence[0].columns
      const lineageOf = key => cols.find(column => column.key === key).lineage
      assert.deepEqual(lineageOf('station'), { versionId, id: 'station' })
      assert.deepEqual(lineageOf('rate'), { versionId, id: 'delivery_on_time_rate' })
      assert.deepEqual(lineageOf('alias'), { versionId, id: 'pushed_delivery_orders' })
      assert.deepEqual(lineageOf('score'), { versionId, id: 'score_delivery_duration_2_1km' })
      assert.deepEqual(lineageOf('total'), { versionId, id: 'aggregation_total' })
      assert.deepEqual(lineageOf('grade'), { versionId, id: 'grade_monthly' })
      assert.equal(lineageOf('other').node.kind, 'text')
      assert.equal(lineageOf('other').node.description, '模型撰写，非计算结果。')
      assert.deepEqual(lineageOf('explicit'), { versionId, id: 'delivery_complaint_rate' })
      assert.deepEqual(lineageOf('byId'), { versionId, id: 'station' })
      assert.deepEqual(lineageOf('param'), { versionId, id: 'param:score_delivery_duration_2_1km:X' })

      // a ref that is not in the library is refused, not dropped
      const missing = await renderReply(t.svc, {
        components: [
          { type: 'conclusion', text: '失分 {lost}', numbers: { lost: { v: item.lost, text: String(item.lost), tag: 'assumed', trace: item.traceId, run: runId } } },
          { type: 'table', title: '没有', columns: [{ key: 'missing', label: '没有', ref: 'not_in_the_library' }], rows: [{ missing: 'm' }] },
        ],
      })
      assert.equal(missing.value.found, false)
      assert.match(missing.value.error, /ref「not_in_the_library」不是指标库里的对象/)
    } finally { t.cleanup() }
  })
})

describe('export_excel runId', () => {
  test('runId writes the whole run; neither result ids nor runId is an error', async () => {
    const t = tempHost()
    const dir = mkdtempSync(join(tmpdir(), 'dsa-export-run-'))
    const prev = process.env.DSA_EXPORT_DIR
    process.env.DSA_EXPORT_DIR = dir
    try {
      const diagnosed = await stationDiagnose(t.svc, { station: '天河一站', city: '广州' })
      const run = t.runStore.get(diagnosed.value.runId)
      const out = exportExcel(t.svc, { runId: diagnosed.value.runId })
      assert.equal(out.value.found, undefined, JSON.stringify(out.value))
      assert.equal(out.meta.kind, 'dsa/export')
      assert.equal(out.value.path, join(dir, out.meta.fileName))
      assert.match(out.meta.fileName, /整次运行/)
      assert.match(out.meta.fileName, /样例数据\.xlsx$/)
      assert.deepEqual(out.value.sheets, ['站点明细', '口径说明', 'Trace 清单'])
      assert.equal(existsSync(out.value.path), true)
      const buf = readFileSync(out.value.path)
      assert.equal(buf.subarray(0, 2).toString('latin1'), 'PK')
      assert.equal(out.meta.sizeKb, Math.max(1, Math.round(buf.length / 1024)))
      assert.equal(out.meta.sheets.find(s => s.name === '站点明细').rows, run.stations)
      assert.equal(out.meta.sheets.find(s => s.name === 'Trace 清单').rows, Object.keys(run.result.traces).length)
      assert.equal(out.value.traceCount, Object.keys(run.result.traces).length)
      assert.equal(out.value.runId, diagnosed.value.runId)

      const neither = exportExcel(t.svc, {})
      assert.equal(neither.value.found, false)
      assert.match(neither.value.error, /runId/)
      assert.match(neither.value.error, /不会回落到样例工作簿/)
      assert.notEqual(neither.meta.kind, 'dsa/export')
      const fake = exportExcel(t.svc, { resultIds: ['res_ontime_1012'] })
      assert.equal(fake.value.found, false)
      assert.doesNotMatch(String(fake.value.path ?? ''), /\.xlsx$/)

      const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const scored = await scoreCompute(t.svc, { resultId: metric.value.resultId })
      const byId = exportExcel(t.svc, { resultIds: [scored.value.resultId] })
      assert.equal(byId.value.found, undefined, JSON.stringify(byId.value))
      assert.match(byId.meta.fileName, /^广州-配送准时率-样例数据\.xlsx$/)
      assert.equal(byId.value.runId, scored.value.runId)
    } finally {
      if (prev === undefined) delete process.env.DSA_EXPORT_DIR
      else process.env.DSA_EXPORT_DIR = prev
      rmSync(dir, { recursive: true, force: true })
      t.cleanup()
    }
  })
})
