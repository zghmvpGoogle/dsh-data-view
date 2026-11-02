// 数据分析: reconciliation list display, and a restored 考核结果 view falling back to 总览.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { zh } from '../../client-ui/src/client/locales.ts'
import {
  analysisTabOf, libraryViewFromStored, libraryViewOf,
} from '../../client-ui/src/client/analysis/library-view.ts'
import {
  EMPTY_RECONCILE, causeGroups, officialFileText, practiceBanner, reconciliationList, reconciliationRows,
} from '../../client-ui/src/client/analysis/reconcile.ts'

function record(over = {}) {
  return {
    id: 'r1',
    versionId: 'v',
    city: '广州',
    period: '2026-10',
    runId: 'run-1',
    createdAt: '2026-10-18T02:30:00Z',
    officialFile: 'data/runs/official/广州结算.xlsx',
    source: 'warehouse',
    tolerance: 0.01,
    stations: 60,
    agreed: 60,
    rate: 1,
    passed: true,
    differences: 0,
    byCause: {},
    ambiguous: 0,
    text: '一致',
    ...over,
  }
}

test('对账列表：时间、文件名、站点数、一致数、一致率、99.5%、差异和原因', () => {
  const [row] = reconciliationRows([record({
    agreed: 58,
    rate: 0.9667,
    passed: false,
    differences: 3,
    byCause: { 规则: 2, 映射: 1, 覆盖: 0 },
  })])
  assert.equal(row.file, '广州结算.xlsx')
  assert.doesNotMatch(row.file, /data\/|runs/)
  assert.match(row.time, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  assert.equal(row.stations, 60)
  assert.equal(row.agreed, 58)
  assert.equal(row.rate, '96.67%')
  assert.equal(row.reached, false)
  assert.equal(row.reachedText, '未达 99.5%')
  assert.equal(row.badge, '未达标')
  assert.equal(row.tone, 'error')
  assert.equal(row.differences, 3)
  assert.equal(row.causeText, '映射 1 · 规则 2')
  assert.equal(row.practice, null)
  assert.equal(row.practiceNote, null)
  assert.deepEqual(causeGroups({ 数据批次: 1, 规则: 2, 其他: 4, 映射: 0 }).map(item => item.cause), ['规则', '数据批次', '其他'])
})

test('样例和合成数据标明只验工具，不算真实达标', () => {
  const sample = reconciliationRows([record({ source: 'sample', synthetic: false })])[0]
  assert.equal(sample.practice, '样例数据')
  assert.equal(sample.practiceNote, '样例数据，只验工具')
  assert.equal(sample.badge, '只验工具')
  assert.equal(sample.tone, 'warn')
  assert.equal(sample.reachedText, '达到 99.5%')
  const synthetic = reconciliationRows([record({ source: 'warehouse', synthetic: true, passed: false, rate: 0.9 })])[0]
  assert.equal(synthetic.practiceNote, '合成数据，只验工具')
  assert.equal(synthetic.reached, false)
  assert.equal(synthetic.reachedText, '未达 99.5%')
  const real = reconciliationRows([record({ source: 'warehouse', synthetic: false })])[0]
  assert.equal(real.practiceNote, null)
  assert.equal(real.badge, '达标')
  assert.equal(real.tone, 'ok')
  const mixed = practiceBanner([sample, synthetic])
  assert.equal(mixed.text, '含样例数据或合成数据，只验工具')
  assert.equal(practiceBanner([sample]).kind, 'sample')
  assert.equal(practiceBanner([synthetic]).text, '合成数据，只验工具')
  assert.equal(practiceBanner([real]), null)
})

test('没有记录、文件名去掉路径、原因按固定顺序', () => {
  assert.equal(reconciliationList([]).rows.length, 0)
  assert.equal(reconciliationList([]).banner, null)
  assert.equal(EMPTY_RECONCILE, '还没有对账记录，可以在对话里让助手对账')
  assert.equal(zh['analysis.empty'], EMPTY_RECONCILE)
  assert.equal(officialFileText('data/library/foo/方案.pdf'), '方案.pdf')
  assert.equal(officialFileText(''), '未注明')
  assert.equal(officialFileText('广州结算.xlsx'), '广州结算.xlsx')
  assert.deepEqual(causeGroups({ 覆盖: 1, 映射: 2 }).map(item => `${item.cause} ${item.count}`), ['映射 2', '覆盖 1'])
  assert.deepEqual(causeGroups(undefined), [])
  const older = record({ id: 'old', createdAt: '2026-10-01T00:00:00Z' })
  const newer = record({ id: 'new', createdAt: '2026-10-18T00:00:00Z' })
  assert.deepEqual(reconciliationRows([older, newer]).map(row => row.id), ['new', 'old'])
})

test('旧的 results 视图状态落到总览，未知值也落到总览', () => {
  assert.equal(libraryViewOf('results'), 'overview')
  assert.equal(libraryViewOf('overview'), 'overview')
  assert.equal(libraryViewOf('items'), 'items')
  assert.equal(libraryViewOf('review'), 'review')
  assert.equal(libraryViewOf('measures'), 'measures')
  assert.equal(libraryViewOf('rules'), 'rules')
  assert.equal(libraryViewOf('changes'), 'changes')
  assert.equal(libraryViewOf('cases'), 'cases')
  assert.equal(libraryViewOf('metrics'), 'overview')
  assert.equal(libraryViewOf(''), 'overview')
  assert.equal(libraryViewOf(undefined), 'overview')
  assert.equal(libraryViewFromStored({ view: 'results' }), 'overview')
  assert.equal(libraryViewFromStored({ view: 'items' }), 'items')
  assert.equal(libraryViewFromStored(null), 'overview')
  assert.equal(libraryViewFromStored(undefined), 'overview')
  assert.equal(libraryViewFromStored({}), 'overview')
  assert.equal(analysisTabOf('reconcile'), 'reconcile')
  assert.equal(analysisTabOf('impact'), 'impact')
  assert.equal(analysisTabOf('results'), 'results')
  assert.equal(analysisTabOf('boards'), 'boards')
  assert.equal(analysisTabOf('overview'), 'results')
})

test('指标库导航不再有考核结果，侧栏顺序是指标库、数据分析、数据源', () => {
  const page = readFileSync('client-ui/src/client/library/LibraryPage.tsx', 'utf8')
  assert.doesNotMatch(page, /label: '考核结果'/)
  assert.doesNotMatch(page, /case 'results'/)
  const index = readFileSync('client-ui/src/client/index.ts', 'utf8')
  assert.match(index, /ANALYSIS_PANEL_ID = 'dsa-analysis'/)
  assert.match(index, /id: PANEL_ID, order: 5/)
  assert.match(index, /id: ANALYSIS_PANEL_ID, order: 6/)
  assert.match(index, /id: SOURCES_PANEL_ID, order: 7/)
  assert.equal(zh['analysis.panel'], '数据分析')
  assert.equal(zh['analysis.title'], '数据分析')
  assert.equal(zh['analysis.tab.results'], '考核结果')
  assert.equal(zh['analysis.tab.reconcile'], '对账与回测')
  assert.equal(zh['analysis.tab.impact'], '版本影响')
})

test('数据分析页的字号只用 token，不写死颜色', () => {
  const files = [
    'client-ui/src/client/analysis/ReconcileView.module.css',
    'client-ui/src/client/library/common/Gates.module.css',
  ]
  for (const file of files) {
    const css = readFileSync(file, 'utf8')
    assert.doesNotMatch(css, /font-size:\s*\d/, file)
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|\brgb\(|\bhsl\(/, file)
  }
})
