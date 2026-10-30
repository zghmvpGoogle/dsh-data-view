// Unit tests of the library store against the real data/library (10 cities of 2026-10).
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, utimesSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { LibraryStore, resolveAddress, resolveLibraryRoot } from '../../library-host/src/store.ts'
import { committedStore } from './temp-library.mjs'

const GZ = 'xiaoxiang_partner_station:广州:2026-10'
const SZ = 'xiaoxiang_partner_station:深圳:2026-10'
const store = committedStore()
const INDEXED = JSON.parse(readFileSync(join(store.root, 'index.json'), 'utf8')).map(v => v.versionId)

test('library root resolves to data/library of the repo', () => {
  const live = new LibraryStore()
  assert.equal(live.root, resolveLibraryRoot())
  assert.ok(live.root.endsWith('data/library'))
  assert.equal(resolveLibraryRoot('/x/y'), '/x/y')
})

test('list: every indexed city, GZ and SZ first, provisional flag and counts match the documents', () => {
  const list = store.list()
  assert.deepEqual(list.map(v => v.versionId), INDEXED)
  assert.deepEqual(INDEXED.slice(0, 2), [GZ, SZ])
  assert.equal(new Set(INDEXED).size, 10, '10 cities of 2026-10')
  for (const v of list) {
    const doc = store.get(v.versionId)
    assert.equal(v.provisional, doc.scheme.confirmation.provisional)
    assert.equal(v.provisional, true)
    assert.equal(v.counts.issues, doc.validationIssues.length)
    assert.equal(v.counts.openIssues, doc.validationIssues.filter(i => i.status !== 'resolved').length)
    assert.equal(v.counts.provisionalIssues, doc.validationIssues.filter(i => i.resolution?.provisional).length)
    assert.equal(v.counts.objects, doc.entities.length + doc.measures.length + doc.metrics.length + doc.targets.length + doc.scoringRules.length
      + doc.gradeRules.length + doc.payoutRules.length + doc.overrides.length + doc.testCases.length + 1)
  }
})

test('get: the document of a version, null for an unknown one', () => {
  assert.equal(store.get(GZ).format, 'dsa-metric-library/2')
  assert.equal(store.get('nope'), null)
})

test('object: found across arrays by id with sources, issues, decision keys, changes', () => {
  const metric = store.object(GZ, 'delivery_on_time_rate')
  assert.equal(metric.kind, 'metric')
  assert.equal(metric.object.name, '配送准时率')
  assert.ok(metric.sources.length > 0)
  assert.deepEqual(metric.sources.map(s => s.id), metric.object.meta.source)
  assert.ok(metric.issues.every(i => i.refs.includes('delivery_on_time_rate')))
  assert.deepEqual(metric.decisionKeys, ['ontime-fake-orders', 'denominator-exclusions'])
  // ontime-fake-orders is high impact on the synthetic month (decisions/2026-10.impact.json): pending until someone
  // confirms it, whatever its confidence; denominator-exclusions passed
  assert.equal(metric.provisional, true)
  const state = key => metric.issues.find(i => i.resolution.decisionKey === key).resolution.review.state
  assert.equal(state('ontime-fake-orders'), 'pending')
  assert.equal(state('denominator-exclusions'), 'auto')
  const complaint = store.object(GZ, 'delivery_complaint_rate')
  assert.equal(complaint.kind, 'metric')
  assert.equal(complaint.object.name, '配送客诉率')
  assert.deepEqual(complaint.decisionKeys, ['delivery-complaint-rate'])
  assert.equal(complaint.provisional, true)
  assert.ok(complaint.issues.every(i => i.resolution.review.state === 'pending' && i.resolution.provisional === true))
  assert.ok(metric.changes.length > 0 && metric.changes.every(c => c.target === 'delivery_on_time_rate'))
  assert.deepEqual(metric.changes.map(c => c.seq), metric.changes.map(c => c.seq).sort((a, b) => b - a))

  assert.equal(store.object(GZ, 'score_delivery_on_time_rate').kind, 'scoringRule')
  assert.equal(store.object(GZ, 'grade_monthly').kind, 'gradeRule')
  assert.equal(store.object(GZ, 'aggregation_total').kind, 'aggregation')
  assert.equal(store.object(GZ, 'target_ontime_t0').kind, 'target')
  assert.equal(store.object(GZ, 'pushed_delivery_orders').kind, 'measure')
  assert.equal(store.object(GZ, 'no-such-id'), null)
  assert.equal(store.object('nope', 'delivery_on_time_rate'), null)
})

test('issues: every resolved issue carries a decision key; provisional is pending only', () => {
  const issues = store.issues(GZ)
  assert.equal(issues.length, 38)
  const reviews = new Map(store.decisionReviews('2026-10').map(r => [r.key, r]))
  for (const i of issues) {
    assert.equal(i.status, 'resolved')
    assert.ok(i.resolution.decisionKey)
    assert.equal(i.resolution.review.key, i.resolution.decisionKey)
    assert.equal(i.resolution.review.state, reviews.get(i.resolution.decisionKey).state)
    assert.equal(i.resolution.provisional, i.resolution.review.state === 'pending')
  }
  // 广州引用的 pending 决策（含合成数据上高影响和备选算不出的）；其余决策已自动通过，不再是代确认
  assert.deepEqual(issues.filter(i => i.resolution.provisional).map(i => i.resolution.decisionKey).sort(), [
    'a-class-stations', 'a-rider-share-scoring', 'accident-waiver-lines', 'approved-adjustment', 'bad-weather-terms',
    'delivery-complaint-rate', 'duration-2.1km-direction', 'effective-capacity', 'estimate-vs-forecast', 'main-effort-target-tier',
    'must-day-numbering', 'ontime-fake-orders', 'safety-stacking', 'severe-timeout-80', 'special-day-negative-formula',
  ])
  assert.equal(issues.filter(i => i.resolution.review.state === 'auto' && i.resolution.provisional === false).length, 23)
  assert.deepEqual(store.issues('nope'), [])
})

test('decisions: the decision table of a period; every issue key is in it', () => {
  const table = store.decisions('2026-10')
  assert.equal(table.period, '2026-10')
  const keys = new Set(table.decisions.map(d => d.key))
  for (const issue of store.issues(GZ)) assert.ok(keys.has(issue.resolution.decisionKey), issue.resolution.decisionKey)
  assert.equal(store.decisions('1999-01'), null)
  assert.equal(store.decisions('../index'), null)
})

test('source: block, table cell (b..r..c..), list item and _n fragment addresses', () => {
  const block = store.source(GZ, 'b7')
  assert.equal(block.text, '本方案适用于：广州')
  assert.equal(block.section, '三')

  const cell = store.source(GZ, 'b22r4c4')
  assert.equal(cell.text, '88.0%')
  assert.equal(cell.section, '2')
  assert.ok(cell.context.some(c => c.id === 'b22r4c1'), 'same row')
  assert.ok(cell.context.every(c => (c.block === 22 && c.cell.r === 4) || (c.block !== 22 && Math.abs(c.block - 22) <= 1)))

  // a fragment address resolves to its whole unit
  assert.equal(store.source(GZ, 'b22r4c4_1').text, '88.0%')
  assert.equal(store.source(GZ, 'b7_2').text, block.text)

  // list item: registered, and equal to the scheme tree's text
  const item = store.source(GZ, 'b34i2')
  const tree = JSON.parse(readFileSync(join(store.root, '2026-10/广州/source/tree.slim.json'), 'utf8'))
  assert.equal(item.text, tree.blocks[34].items[2].text)
  assert.equal(resolveAddress(tree, 'b34i2_1'), item.text)

  assert.equal(store.source(GZ, 'b9999'), null)
  assert.equal(store.source(GZ, 'garbage'), null)
  assert.equal(store.source('nope', 'b7'), null)
})

test('source: an unregistered address falls back to the scheme tree', () => {
  const tree = JSON.parse(readFileSync(join(store.root, '2026-10/广州/source/tree.slim.json'), 'utf8'))
  const registered = new Set(store.get(GZ).sourceBlocks.map(b => b.id))
  const index = tree.blocks.findIndex((b, i) => b.kind === 'paragraph' && b.text && !registered.has(`b${i}`))
  assert.ok(index >= 0)
  const view = store.source(GZ, `b${index}`)
  assert.equal(view.text, tree.blocks[index].text)
})

test('resolveVersion: versionId, label, city, period, city:period', () => {
  assert.equal(store.resolveVersion(GZ).versionId, GZ)
  assert.equal(store.resolveVersion('深圳').versionId, SZ)
  assert.equal(store.resolveVersion('广州:2026-10').versionId, GZ)
  assert.equal(store.resolveVersion('深圳合作商站点考核 2026-10').versionId, SZ)
  assert.equal(store.resolveVersion('2026-10'), null, 'two libraries share the period: ambiguous')
  assert.equal(store.resolveVersion('2026-09'), null)
  assert.equal(store.resolveVersion('北京'), null)
})

test('cache reloads when a file changes, and invalidate() drops it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsa-lib-'))
  try {
    cpSync(store.root, dir, { recursive: true })
    const local = new LibraryStore(dir)
    assert.equal(local.list().length, INDEXED.length)
    const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'))
    writeFileSync(join(dir, 'index.json'), JSON.stringify(index.slice(0, 1)))
    const later = new Date(Date.now() + 5000)
    utimesSync(join(dir, 'index.json'), later, later)
    assert.equal(local.list().length, 1)
    local.invalidate()
    assert.equal(local.list().length, 1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('watch invalidates on file change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsa-lib-'))
  try {
    cpSync(store.root, dir, { recursive: true })
    const local = new LibraryStore(dir)
    assert.equal(local.list().length, INDEXED.length)
    const changed = new Promise(resolve => { var stop = local.watch(file => { stop(); resolve(file) }) })
    const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'))
    writeFileSync(join(dir, 'index.json'), JSON.stringify(index.slice(0, 1)))
    await Promise.race([changed, new Promise(resolve => setTimeout(resolve, 3000))])
    assert.equal(local.list().length, 1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
