// 考核项公式：token 展示、映射摘要、溯源缺失回退，以及旧 measures 视图落到考核项子页。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { LineageService } from '../../library-host/src/lineage.ts'
import {
  FORMULA_UNAVAILABLE, formulaLine, formulaPieces, itemFormulaModel, kindLabelOf, libraryPlace, mappingSummary, rowMapping,
} from '../../client-ui/src/client/library/items/formula.ts'
import { deriveBlockers } from '../../client-ui/src/client/library/overview/blockers.ts'
import { GZ, REPO, tempHost } from '../host/temp-library.mjs'

test('公式 token 分成可点的引用和纯文本', () => {
  const pieces = formulaPieces([
    { text: '配送准时率' },
    { text: ' = ' },
    { text: '(' },
    { text: '推配送订单', ref: 'pushed_delivery_orders' },
    { text: ' − ' },
    { text: '配送超时单量', ref: 'late_delivery_orders' },
    { text: ')' },
  ])
  assert.equal('ref' in pieces[0], false)
  assert.equal(pieces[3].ref, 'pushed_delivery_orders')
  assert.equal(pieces[3].text, '推配送订单')
  assert.equal(formulaLine(pieces), '配送准时率 = (推配送订单 − 配送超时单量)')
  assert.equal(formulaPieces(null).length, 0)
  assert.equal(formulaPieces(undefined).length, 0)
})

test('映射摘要：已映射写表.字段和验证状态，未映射、未验证分开', () => {
  assert.equal(mappingSummary(undefined), null)
  assert.deepEqual(mappingSummary(null), { status: '未映射', text: '未映射' })
  const verified = mappingSummary({ table: 'report_灯塔_订单_站点', columns: ['推配单量'], state: '已验证' })
  assert.equal(verified.status, '已映射')
  assert.equal(verified.text, 'report_灯塔_订单_站点.推配单量 · 已验证')
  const synthetic = mappingSummary({ table: 'report_灯塔_订单_站点', columns: ['推配单量'], state: '已验证', synthetic: true })
  assert.equal(synthetic.status, '已映射')
  assert.equal(synthetic.text, 'report_灯塔_订单_站点.推配单量 · 已验证（合成数据）')
  const draft = mappingSummary({ table: 'report_客诉', columns: ['客诉单量', '状态'], state: '草稿' })
  assert.equal(draft.status, '未验证')
  assert.equal(draft.text, 'report_客诉.客诉单量、状态 · 未验证')
  assert.equal(mappingSummary({ table: 't', columns: ['c'], state: '已映射' }).status, '未验证')
  assert.equal(mappingSummary({ table: 't', columns: ['c'], state: '已映射' }).text.includes('未验证'), true)
  assert.equal(rowMapping('metric', null), null)
  assert.equal(rowMapping('measure', null).text, '未映射')
  assert.equal(rowMapping('measure', undefined), null)
  assert.equal(kindLabelOf('measure'), '度量')
  assert.equal(kindLabelOf('param'), '参数')
  assert.equal(kindLabelOf('metric'), '指标')
})

test('lineage 缺失时退回展示公式，加载中不当成缺失', () => {
  const missing = itemFormulaModel({
    metricId: 'delivery_on_time_rate',
    metric: null,
    metricError: false,
    scoring: null,
    scoringError: true,
    formulaDisplay: '(推配送订单 − 配送超时单量) ÷ 推配送订单',
  })
  assert.equal(missing.unavailable, true)
  assert.equal(missing.note, FORMULA_UNAVAILABLE)
  assert.equal(FORMULA_UNAVAILABLE, '公式溯源暂时不可用')
  assert.equal(missing.fallbackText, '(推配送订单 − 配送超时单量) ÷ 推配送订单')
  assert.equal(missing.metricPieces.length, 0)
  assert.equal(missing.inputs.length, 0)

  const errored = itemFormulaModel({
    metricId: 'm',
    metric: undefined,
    metricError: true,
    scoring: { formula: [{ text: '得分 = ' }, { text: '配送准时率', ref: 'delivery_on_time_rate' }], inputs: [{ id: 'delivery_on_time_rate', name: '配送准时率', kind: 'metric' }] },
    scoringError: false,
    formulaDisplay: '展示式',
  })
  assert.equal(errored.unavailable, true)
  assert.equal(errored.fallbackText, '展示式')
  assert.equal(formulaLine(errored.scoringPieces), '得分 = 配送准时率')
  assert.equal(errored.inputs[0].kindLabel, '指标')

  const loading = itemFormulaModel({
    metricId: 'm',
    metric: undefined,
    metricError: false,
    scoring: undefined,
    scoringError: false,
    formulaDisplay: '展示式',
  })
  assert.equal(loading.unavailable, false)
  assert.equal(loading.note, '')
  assert.equal(loading.fallbackText, '')
})

test('旧 measures 视图状态落到考核项子页，筛选保留', () => {
  assert.deepEqual(libraryPlace({ view: 'measures', measureFilter: 'unmapped' }), {
    view: 'items', itemsSub: 'measures', measureFilter: 'unmapped',
  })
  assert.deepEqual(libraryPlace({ view: 'measures' }), {
    view: 'items', itemsSub: 'measures', measureFilter: 'all',
  })
  assert.deepEqual(libraryPlace({ view: 'items', itemsSub: 'measures', measureFilter: 'mapped' }), {
    view: 'items', itemsSub: 'measures', measureFilter: 'mapped',
  })
  assert.equal(libraryPlace({ view: 'rules', itemsSub: 'measures' }).itemsSub, '')
  assert.equal(libraryPlace({ view: 'rules' }).view, 'rules')
  assert.equal(libraryPlace(null).view, 'overview')
  assert.equal(libraryPlace({ view: '' }).itemsSub, '')

  const blockers = deriveBlockers({
    kpi: {
      provisional: false, resolved: 0, tests: { total: 0, executable: 0, passed: 0 },
      lowConf: 0, minConf: 1, measures: 3, mapped: 1, mappingKnown: true,
    },
    issues: [], deviations: [], templates: [], decisionsFile: '',
  }, null)
  const mapping = blockers.find(blocker => blocker.tag === '映射')
  assert.equal(mapping.go.view, 'measures')
  assert.equal(mapping.go.measureFilter, 'unmapped')
  assert.deepEqual(libraryPlace(mapping.go), { view: 'items', itemsSub: 'measures', measureFilter: 'unmapped' })

  const covered = deriveBlockers({
    kpi: {
      provisional: false, resolved: 0, tests: { total: 0, executable: 0, passed: 0 },
      lowConf: 0, minConf: 1, measures: 1, mapped: 1, mappingKnown: true,
    },
    issues: [], deviations: [], templates: [], decisionsFile: '',
  }, { label: '合成数仓', synthetic: true, covered: 0, verified: 0, total: 1, missing: ['甲'] })
  const fromCoverage = covered.find(blocker => blocker.tag === '映射')
  assert.deepEqual(libraryPlace(fromCoverage.go), { view: 'items', itemsSub: 'measures', measureFilter: 'unmapped' })
})

test('导航不再单列度量与映射，考核项页有入口和公式区块', () => {
  const page = readFileSync('client-ui/src/client/library/LibraryPage.tsx', 'utf8')
  const items = readFileSync('client-ui/src/client/library/items/ItemsView.tsx', 'utf8')
  const detail = readFileSync('client-ui/src/client/library/items/ItemDetail.tsx', 'utf8')
  const store = readFileSync('client-ui/src/client/store.ts', 'utf8')
  assert.doesNotMatch(page, /label: '度量与映射'/)
  assert.match(page, /known === 'measures' \? 'items'/)
  assert.match(items, /度量与映射/)
  assert.match(items, /返回考核项/)
  assert.match(items, /setView\('measures'\)/)
  assert.match(detail, /ItemFormula/)
  assert.match(detail, /用到的指标|ItemFormula/)
  assert.match(store, /tab === 'measures'/)
  assert.match(store, /view === 'measures'/)
  assert.match(store, /itemsSub/)
})

test('配送准时率：真实库公式可点到度量，映射摘要区分已映射和未映射', async () => {
  const t = tempHost()
  try {
    const svc = new LineageService(t.store, t.runStore, t.service)
    const doc = t.store.get(GZ)
    const metricDoc = doc.metrics.find(item => item.id === 'delivery_on_time_rate')
    const node = await svc.node(GZ, 'delivery_on_time_rate')
    const pieces = formulaPieces(node.formula)
    assert.equal(formulaLine(pieces), `${metricDoc.name} = ${metricDoc.formula.display}`)
    assert.equal(metricDoc.formula.display, '(推配送订单 − 配送超时单量 − 未计入超时的虚假单量) ÷ 推配送订单')
    assert.deepEqual(pieces.filter(piece => piece.ref).map(piece => [piece.text, piece.ref]), [
      ['推配送订单', 'pushed_delivery_orders'],
      ['配送超时单量', 'late_delivery_orders'],
      ['未计入超时的虚假单量', 'fake_orders_not_late'],
      ['推配送订单', 'pushed_delivery_orders'],
    ])
    const score = await svc.node(GZ, 'score_delivery_on_time_rate')
    const model = itemFormulaModel({
      metricId: 'delivery_on_time_rate',
      metric: node,
      metricError: false,
      scoring: score,
      scoringError: false,
      formulaDisplay: '不应出现',
    })
    assert.equal(model.unavailable, false)
    assert.equal(model.fallbackText, '')
    assert.equal(formulaLine(model.scoringPieces), '配送准时率得分 = 分段线性(配送准时率)')
    assert.equal(model.scoringPieces.find(piece => piece.ref)?.ref, 'delivery_on_time_rate')
    assert.deepEqual(model.inputs.map(row => [row.id, row.kindLabel]), [
      ['pushed_delivery_orders', '度量'],
      ['late_delivery_orders', '度量'],
      ['fake_orders_not_late', '度量'],
      ['delivery_on_time_rate', '指标'],
    ])
    const pushed = await svc.node(GZ, 'pushed_delivery_orders')
    assert.equal(rowMapping('measure', pushed.source).status, '未验证')
    assert.equal(rowMapping('measure', pushed.source).text, 'report_灯塔_订单_站点.推配单量 · 未验证')
    const complaint = await svc.node(GZ, 'complaint_orders')
    assert.equal(complaint.source, null)
    assert.equal(rowMapping('measure', complaint.source).text, '未映射')

    const rows = JSON.parse(readFileSync(join(REPO, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings
    t.runStore.setDataService({
      async status() {
        return {
          kind: 'warehouse', label: '合成数仓', synthetic: true, note: '合成数据',
          mappings: { total: rows.length, measures: rows.filter(row => row.kind === 'measure').length, verified: 0, file: null, measureIds: [] },
          error: null,
        }
      },
      async input() { return null },
      async health() { return null },
      async mappings() { return rows },
    })
    const mapped = await svc.node(GZ, 'pushed_delivery_orders')
    const summary = mappingSummary(mapped.source)
    assert.equal(summary.status, '已映射')
    assert.equal(summary.text, 'report_灯塔_订单_站点.推配单量 · 已验证（合成数据）')
  } finally { t.cleanup() }
})
