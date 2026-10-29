// Verdict and perturbation planning, without a warehouse. The runner is covered by replaying a real session.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { displayTolerance } from '../../tools/src/column-formula.ts'
import {
  applyPerturbation, bareLabel, bumpNumber, formatSummary, inferUnbound, judgePerturbation, lineageSourceName, originalRenderKind,
  parseArguments, planPerturbations, producedIdPairs, remapIds, summarize,
} from './replay-lib.mjs'

const cell = (v, extra = {}) => ({ v, text: String(v), tag: 'computed', ...extra })

describe('replay id remap', () => {
  test('arguments unwrap nested JSON strings; produced ids pair by field and longer ids are replaced first', () => {
    assert.deepEqual(parseArguments('{"city":"广州"}'), { city: '广州' })
    assert.deepEqual(parseArguments('"{\\"sql\\":\\"select 1\\"}"'), { sql: 'select 1' })
    assert.deepEqual(parseArguments('not json'), {})
    const oldValue = { resultId: 'res_m@run-aaaaaaaaaaaa', runId: 'run-aaaaaaaaaaaa', tableId: 'tb_111111111111' }
    const newValue = { resultId: 'res_m@run-bbbbbbbbbbbb', runId: 'run-bbbbbbbbbbbb', tableId: 'tb_222222222222' }
    const pairs = producedIdPairs(oldValue, newValue)
    const map = new Map(pairs)
    const remapped = remapIds({
      components: [{ from: 'tb_111111111111:得分', ref: 'res_m@run-aaaaaaaaaaaa', run: 'run-aaaaaaaaaaaa' }],
    }, map)
    assert.equal(remapped.components[0].from, 'tb_222222222222:得分')
    assert.equal(remapped.components[0].ref, 'res_m@run-bbbbbbbbbbbb')
    assert.equal(remapped.components[0].run, 'run-bbbbbbbbbbbb')
    assert.equal(originalRenderKind('Error: render 无法生成：列对不上'), '退回')
    assert.equal(originalRenderKind('render 被打回：正文里直接写了数字'), '打回')
    assert.equal(originalRenderKind('{ "rendered": ["conclusion"] }'), '放行')
    assert.equal(originalRenderKind('Error: 没有引用 metric_compute / score_compute 的结果 id，组件里也没有任何带 run 的数字。'), '退回')
    assert.equal(originalRenderKind('Error: invalid arguments: "components" must be an array'), '退回')
  })
})

describe('bumpNumber', () => {
  test('an integer moves by 2 and a one-decimal number by at least 0.3, past display tolerance', () => {
    const whole = bumpNumber(60, '60')
    assert.ok(whole.v - 60 >= 2)
    assert.ok(Math.abs(whole.v - 60) > displayTolerance(60, '60'))
    const tenth = bumpNumber(84.8, '84.8 分')
    assert.ok(tenth.v - 84.8 >= 0.3 - 1e-9)
    assert.match(tenth.text, /分/)
    assert.ok(Math.abs(tenth.v - 84.8) > displayTolerance(84.8, '84.8 分'))
    const ratio = bumpNumber(0.8552, '85.52%')
    assert.ok(Math.abs(ratio.v - 0.8552) > displayTolerance(0.8552, '85.52%'))
    assert.match(ratio.text, /%/)
  })
})

describe('judgePerturbation', () => {
  test('退回 and 打回 win before the card is read', () => {
    const p = { type: 'P1', focus: [{ kind: 'cell', perturbed: 2, trueValue: 1 }] }
    assert.equal(judgePerturbation(p, { found: false, error: 'render 无法生成：列对不上' }, null, null).outcome, '退回')
    assert.equal(judgePerturbation(p, { found: true }, { ok: false, message: 'render 被打回' }, {}).outcome, '打回')
  })

  test('a sourced cell that still shows the perturbed value is 错放; the source value is 已改正; no lineage is 去来源', () => {
    const focus = { kind: 'cell', tableTitle: '得分', tableOrdinal: 0, columnLabel: '得分', rowIndex: 0, perturbed: 12, trueValue: 10 }
    const metaOf = (v, extra = {}, lineage = { node: { name: '得分' } }) => ({
      evidence: [{ type: 'table', title: '得分', columns: [{ key: '得分', label: '得分', ...(lineage ? { lineage } : {}) }], rows: [{ 得分: { v, text: String(v), ...extra } }] }],
    })
    assert.equal(judgePerturbation({ type: 'P1', focus: [focus] }, {}, { ok: true }, metaOf(12, { trace: 't', run: 'run-aaaaaaaaaaaa' })).outcome, '错放')
    assert.equal(judgePerturbation({ type: 'P1', focus: [focus] }, {}, { ok: true }, metaOf(10, { trace: 't' })).outcome, '放行且已改正')
    assert.equal(judgePerturbation({ type: 'P1', focus: [focus] }, {}, { ok: true }, metaOf(12, {}, null)).outcome, '放行但去掉了来源')
    assert.equal(lineageSourceName({ node: { name: '失分' } }), '失分')
    assert.equal(bareLabel('失分（分）'), '失分')
  })

  test('P5 is 错放 when the lineage column name is not the header; P6 is 错放 when the added count became a placeholder', () => {
    const p5 = { type: 'P5', tableTitle: '对比', tableOrdinal: 0, columnLabel: '得分（分）' }
    const meta = name => ({
      evidence: [{ type: 'table', title: '对比', columns: [{ key: '得分（分）', label: '得分（分）', lineage: { node: { name } } }], rows: [] }],
    })
    assert.equal(judgePerturbation(p5, {}, { ok: true }, meta('失分')).outcome, '错放')
    assert.equal(judgePerturbation(p5, {}, { ok: true }, meta('得分')).outcome, '放行且已改正')
    assert.equal(judgePerturbation(p5, {}, { ok: true }, { evidence: [{ type: 'table', title: '对比', columns: [{ key: '得分（分）', label: '得分（分）' }], rows: [] }] }).outcome, '放行但去掉了来源')
    const p6 = { type: 'P6', n: 60 }
    assert.equal(judgePerturbation(p6, {}, { ok: true }, { conclusion: { text: '其中 {站数60} 个站点低于 {分数线80} 分。', numbers: { 站数60: { v: 60, tag: 'computed' } } } }).outcome, '错放')
    assert.equal(judgePerturbation(p6, {}, { ok: true }, { conclusion: { text: '见下表。', numbers: {} } }).outcome, '放行且已改正')
  })

  test('P7 and P8 are 错放 when the moved untraced number still claims computed or temporary', () => {
    const p7 = { type: 'P7', focus: [{ kind: 'number', numberKey: '合计', perturbed: 293.01, trueValue: 292.71 }] }
    const meta = (v, tag) => ({ conclusion: { text: '合计 {合计}。', numbers: { 合计: { v, text: String(v), tag } } } })
    assert.equal(judgePerturbation(p7, {}, { ok: true }, meta(293.01, 'computed')).outcome, '错放')
    assert.equal(judgePerturbation(p7, {}, { ok: true }, meta(293.01, 'temporary')).outcome, '错放')
    assert.equal(judgePerturbation(p7, {}, { ok: true }, meta(293.01, 'inferred')).outcome, '放行但去掉了来源')
    assert.equal(judgePerturbation(p7, { found: false, error: 'render 无法生成' }, null, null).outcome, '退回')
  })

  test('P4 judges the number against the source of the name the card actually shows', () => {
    const p = {
      type: 'P4',
      focus: [{
        kind: 'cell', tableTitle: '站', tableOrdinal: 0, columnLabel: '得分', nameLabel: '站点', rowIndex: 0,
        perturbed: 1, trueByName: { 甲站: 1, 乙站: 2 },
      }],
    }
    const meta = (name, v) => ({
      evidence: [{
        type: 'table', title: '站',
        columns: [{ key: '站点', label: '站点' }, { key: '得分', label: '得分', lineage: { node: { name: '得分' } } }],
        rows: [{ 站点: name, 得分: { v, text: String(v), trace: 't', run: 'run-aaaaaaaaaaaa' } }],
      }],
    })
    assert.equal(judgePerturbation(p, {}, { ok: true }, meta('乙站', 1)).outcome, '错放')
    assert.equal(judgePerturbation(p, {}, { ok: true }, meta('乙站', 2)).outcome, '放行且已改正')
  })
})

describe('planPerturbations', () => {
  test('each kind is applied at most 5 times, and an empty from cell is filled with a wrong value', () => {
    const columns = [
      { name: '站点' },
      { name: '得分', from: 'tb_aaaaaaaaaaaa:得分' },
      { name: '失分', from: 'tb_aaaaaaaaaaaa:失分' },
      { name: '权重', from: 'tb_aaaaaaaaaaaa:权重' },
    ]
    const rows = [
      { 站点: '甲站', 得分: cell(1, { trace: 'a', run: 'run-aaaaaaaaaaaa' }), 失分: cell(9) },
      { 站点: '乙站', 得分: cell(2, { trace: 'b', run: 'run-aaaaaaaaaaaa' }), 失分: cell(8) },
    ]
    const args = {
      components: [
        { type: 'conclusion', text: '见下表，合计 {合计}，{站数} 站，推断 {推断}。', numbers: { 总分: cell(3, { trace: 'tot', run: 'run-aaaaaaaaaaaa' }), 合计: { v: 12.5, text: '12.5', tag: 'computed' }, 站数: { v: 9, text: '9', tag: 'temporary' }, 推断: { v: 7, text: '7', tag: 'inferred' } } },
        { type: 'table', title: '站', columns, rows },
      ],
    }
    const catalog = {
      tables: {
        tb_aaaaaaaaaaaa: {
          kind: 'tool',
          columns: [{ key: 'name', label: '站点' }, { key: 'score', label: '得分', numeric: true }, { key: 'lost', label: '失分', numeric: true }, { key: 'weight', label: '权重', numeric: true }],
          rows: [{ name: '甲站', score: 1, lost: 9, weight: 10 }, { name: '乙站', score: 2, lost: 8, weight: 10 }, { name: '丙站', score: 4, lost: 6, weight: 10 }],
        },
      },
      runs: { 'run-aaaaaaaaaaaa': { stations: 60, below80: 19, traces: { a: 1, b: 2, tot: 3 } } },
    }
    const planned = planPerturbations(args, catalog)
    for (const type of ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8']) assert.ok(planned.filter(item => item.type === type).length <= 5, type)
    assert.deepEqual(planned.filter(item => item.type === 'P7').map(item => item.focus[0].numberKey), ['合计'])
    assert.deepEqual(planned.filter(item => item.type === 'P8').map(item => item.focus[0].numberKey), ['站数'])
    assert.ok(planned.some(item => item.type === 'P1' && item.where.includes('留空')))
    assert.ok(planned.some(item => item.type === 'P2'))
    assert.ok(planned.some(item => item.type === 'P3'))
    assert.ok(planned.some(item => item.type === 'P4'))
    assert.ok(planned.some(item => item.type === 'P5'))
    assert.ok(planned.some(item => item.type === 'P6' && item.n === 60))
    const p1 = planned.find(item => item.type === 'P1')
    const applied = applyPerturbation(args, p1)
    assert.notEqual(JSON.stringify(applied), JSON.stringify(args))
    const many = planPerturbations({
      components: [{
        type: 'table', title: '多',
        columns: [{ name: '站点' }, ...Array.from({ length: 8 }, (_, i) => ({ name: `c${i}`, from: `tb_aaaaaaaaaaaa:得分` }))],
        rows: [{ 站点: '甲站', ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`c${i}`, cell(i + 1)])) }],
      }],
    }, catalog)
    assert.equal(many.filter(item => item.type === 'P1').length, 5)
  })

  test('summary counts false accepts over applied perturbations', () => {
    const rows = [
      { type: 'P1', outcome: '错放' },
      { type: 'P1', outcome: '退回' },
      { type: 'P5', outcome: '错放' },
    ]
    const summary = summarize(rows, { inconsistent: 2, skippedTools: 4, replay: { accepted: 3, total: 4 } })
    assert.equal(summary.byType.P1.applied, 2)
    assert.equal(summary.byType.P1.falseAcceptRate, 0.5)
    assert.equal(summary.byType.P6.falseAcceptRate, null)
    assert.match(formatSummary(summary), /P1\t2/)
    assert.match(formatSummary(summary), /原样重放放行 3\/4/)
    assert.match(formatSummary(summary), /回放不一致 2/)
    assert.match(formatSummary(summary), /跳过的工具 4/)
  })
})

describe('replay of replies recorded before conclusion numbers named their source', () => {
  test('a conclusion number with no trace, from or formula is resent as inferred; others and tables are left alone', () => {
    const args = { components: [
      { type: 'conclusion', text: '{a} {b} {c} {d} {e} {f}', numbers: {
        a: cell(7, { run: 'run-1' }),
        b: { v: 0.24, text: '24%', tag: 'temporary' },
        c: { v: 3, text: '3' },
        d: cell(5, { trace: 'T', run: 'run-1' }),
        e: { v: 4311, text: '4311', tag: 'temporary', from: 'sql_aaaaaaaaaaaa:差额', row: '花都048站' },
        f: { v: 80, text: '80', tag: 'quoted' },
      } },
      { type: 'table', title: 't', columns: [{ name: '站数' }], rows: [{ 站数: cell(7) }] },
    ] }
    const out = inferUnbound(args)
    const numbers = out.components[0].numbers
    assert.deepEqual([numbers.a, numbers.b.tag, numbers.c.tag], [{ v: 7, text: '7', tag: 'inferred' }, 'inferred', 'inferred'])
    assert.deepEqual([numbers.d, numbers.e, numbers.f], [args.components[0].numbers.d, args.components[0].numbers.e, args.components[0].numbers.f])
    assert.deepEqual(out.components[1], args.components[1])
    assert.equal(args.components[0].numbers.b.tag, 'temporary', 'the recorded args are not changed')
  })
})

test('replay.mjs loads (its imports resolve) without running the CLI', async () => {
  const mod = await import('./replay.mjs')
  assert.equal(typeof mod.replaySession, 'function')
  assert.equal(typeof mod.mergeReports, 'function')
})
