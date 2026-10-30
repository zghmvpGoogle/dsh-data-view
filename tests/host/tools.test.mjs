// Unit tests of the library query tools against the committed data/library (no runtime state).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deepDiff, metricGet, metricLineage, metricSearch, schemeDiff } from '../../tools/src/handlers.ts'
import { committedStore } from './temp-library.mjs'

const GZ = 'xiaoxiang_partner_station:广州:2026-10'
const SZ = 'xiaoxiang_partner_station:深圳:2026-10'
const store = committedStore()
const ALL = store.list().map(v => v.versionId)

test('metric_search finds 配送准时率 in every imported city with provenance', () => {
  const { value, meta } = metricSearch(store, { query: '配送准时率' })
  assert.equal(meta.kind, 'dsa/step')
  const hits = value.results.filter(r => r.id === 'delivery_on_time_rate')
  // the city label is the scope of the library (中山 covers 中山、珠海)
  assert.equal(ALL.length, 10)
  // the same object with the same text in several cities is one hit that lists them
  const covered = hits.flatMap(h => h.city.split('、'))
  assert.deepEqual([...new Set(covered)].sort(), [...new Set(ALL.flatMap(v => store.get(v).scheme.scope.values))].sort())
  assert.equal(covered.length, new Set(covered).size)
  assert.ok(hits.length < ALL.length)
  assert.ok(covered.includes('广州') && covered.includes('深圳'))
  assert.equal(hits[0].kind, 'metric')
  assert.equal(hits[0].matched, 'name')
  assert.equal(value.results[0].name, '配送准时率', 'exact name ranks first')
  // ontime-fake-orders is high impact on the synthetic month, so pending (代确认) until confirmed
  assert.ok(hits.every(h => h.provisional))
  assert.ok(value.decisionKeys.includes('ontime-fake-orders'))
  assert.ok(value.decisionKeys.includes('denominator-exclusions'))
  // what each key decides comes with the search
  assert.match(value.decisions['ontime-fake-orders'].decision, /\S/)
  assert.equal(value.decisions['ontime-fake-orders'].provisional, true)
  assert.equal(value.decisions['denominator-exclusions'].provisional, false)
  assert.ok(hits.every(h => h.decisionKeys.includes('ontime-fake-orders') && h.decisionKeys.includes('denominator-exclusions') && h.provisional === true))

  const complaint = metricSearch(store, { query: '配送客诉率' })
  const chits = complaint.value.results.filter(r => r.id === 'delivery_complaint_rate')
  assert.deepEqual([...new Set(chits.flatMap(h => h.city.split('、')))].sort(), [...new Set(ALL.flatMap(v => store.get(v).scheme.scope.values))].sort())
  assert.equal(complaint.value.results[0].name, '配送客诉率')
  assert.equal(complaint.value.provisional, true)
  assert.ok(complaint.value.decisionKeys.includes('delivery-complaint-rate'))
  assert.ok(complaint.value.decisionKeys.includes('delivery-complaint-rate-no-5.6'))
  assert.ok(chits.every(h => h.provisional))
  const inCity = name => chits.find(h => h.city.split('、').includes(name))
  assert.ok(inCity('广州').decisionKeys.includes('delivery-complaint-rate'))
  assert.deepEqual(inCity('宁波').decisionKeys, ['delivery-complaint-rate-no-5.6'])
})

test('metric_search: filters, aliases, ids, definitions, empty query', () => {
  // the metric, its scoring item and the overrides that name it: all of the filtered version
  const versions = out => [...new Set(out.value.results.map(r => r.versionId))]
  assert.deepEqual(versions(metricSearch(store, { query: '配送准时率', city: '深圳' })), [SZ])
  assert.deepEqual(versions(metricSearch(store, { query: '配送准时率', versionId: GZ })), [GZ])
  assert.equal(metricSearch(store, { query: '配送准时率', versionId: GZ }).value.results[0].kind, 'metric', 'the metric ranks before its scoring item')
  const alias = metricSearch(store, { query: '推配单量', versionId: GZ }).value.results[0]
  assert.equal(alias.id, 'pushed_delivery_orders')
  assert.equal(alias.matched, 'alias')
  assert.equal(metricSearch(store, { query: 'delivery_on_time_rate', versionId: GZ }).value.results[0].matched, 'id')
  assert.ok(metricSearch(store, { query: '虚假补时', versionId: GZ }).value.results.some(r => r.matched === 'definition'))
  assert.equal(metricSearch(store, { query: 'zzzz-none' }).value.total, 0)
  assert.equal(metricSearch(store, { query: '' }).value.found, false)
  assert.equal(metricSearch(store, { query: '率', limit: 3 }).value.results.length, 3)
})

test('metric_get returns the decision keys of an object referenced by resolved issues', () => {
  const { value, meta } = metricGet(store, { name: '配送准时率', city: '广州' })
  assert.equal(value.found, true)
  assert.equal(value.versionId, GZ)
  assert.equal(value.kind, 'metric')
  assert.equal(value.provisional, true, 'ontime-fake-orders is high impact')
  assert.equal(meta.status, 'assumption')
  assert.match(meta.summary, /代确认/)
  assert.deepEqual(value.decisionKeys, ['ontime-fake-orders', 'denominator-exclusions'])
  assert.ok(value.sources.length > 0)
  assert.deepEqual(value.issues.map(i => [i.decisionKey, i.provisional]), [['ontime-fake-orders', true], ['denominator-exclusions', false]])
  const complaint = metricGet(store, { name: '配送客诉率', city: '广州' })
  assert.equal(complaint.value.provisional, true)
  assert.equal(complaint.meta.status, 'assumption')
  assert.match(complaint.meta.summary, /代确认/)
  assert.deepEqual(complaint.value.decisionKeys, ['delivery-complaint-rate'])
  assert.ok(complaint.value.issues.every(i => i.decisionKey === 'delivery-complaint-rate' && i.provisional === true))
  assert.deepEqual(value.related.scoringRules, ['score_delivery_on_time_rate'])
  assert.ok(value.related.targets.includes('target_ontime_t0'))
  // by id and by alias
  assert.equal(metricGet(store, { name: 'delivery_on_time_rate', versionId: SZ }).value.versionId, SZ)
  assert.equal(metricGet(store, { name: '推配单量', city: '广州' }).value.object.id, 'pushed_delivery_orders')
  // other kinds by id
  assert.equal(metricGet(store, { name: 'grade_monthly', city: '广州' }).value.kind, 'gradeRule')
  // unknown names return a result, not a throw
  const missing = metricGet(store, { name: '不存在的指标', city: '广州' })
  assert.equal(missing.value.found, false)
  assert.equal(missing.meta.status, 'warning')
})

test('metric_lineage: measures upstream; targets, scoring rule, aggregation downstream', () => {
  const { value } = metricLineage(store, { name: '配送准时率', city: '广州' })
  // decision ontime-fake-orders decides whether the fake-orders measure is still part of the formula; a decision proposal may change it
  const usesFake = JSON.stringify(store.doc(GZ).metrics.find(m => m.id === 'delivery_on_time_rate').formula.ast).includes('fake_orders_not_late')
  assert.deepEqual(value.upstreamByKind.measure, ['pushed_delivery_orders', 'late_delivery_orders', ...(usesFake ? ['fake_orders_not_late'] : [])])
  assert.deepEqual(value.downstreamByKind.target, ['target_ontime_t0', 'target_ontime_t80', 'target_ontime_t100'])
  assert.deepEqual(value.downstreamByKind.scoringRule, ['score_delivery_on_time_rate'])
  assert.deepEqual(value.downstreamByKind.aggregation, ['aggregation_total'])
  assert.ok(value.downstream.every(n => n.depth >= 1 && n.via && n.relation))
  assert.equal(value.provisional, true)
  assert.ok(value.decisionKeys.includes('ontime-fake-orders'))

  // from a measure: the metrics built on it are downstream
  const measure = metricLineage(store, { name: 'pushed_delivery_orders', city: '广州' }).value
  assert.ok(measure.downstreamByKind.metric.includes('delivery_on_time_rate'))
  assert.equal(measure.upstream.length, 0)
  assert.equal(metricLineage(store, { name: 'nope' }).value.found, false)
  assert.ok(metricLineage(store, { name: '配送准时率', city: '广州', depth: 1 }).value.downstream.every(n => n.depth === 1))
})

test('scheme_diff 广州 vs 深圳 reports the grade-line differences', () => {
  const { value, meta } = schemeDiff(store, { from: '广州', to: '深圳' })
  assert.equal(meta.kind, 'dsa/step')
  assert.equal(value.from.versionId, GZ)
  assert.equal(value.to.versionId, SZ)
  const grade = value.objects.find(o => o.id === 'grade_monthly')
  assert.equal(grade.kind, 'gradeRule')
  assert.equal(grade.change, 'changed')
  const byPath = Object.fromEntries(grade.fields.map(f => [f.path, f]))
  assert.deepEqual([byPath['lines[站点难度:A].targetLine'].from, byPath['lines[站点难度:A].targetLine'].to], [100, 96])
  assert.deepEqual([byPath['lines[站点难度:A].safetyLine'].from, byPath['lines[站点难度:A].safetyLine'].to], [80, 70])
  assert.deepEqual([byPath['lines[站点难度:D].targetLine'].from, byPath['lines[站点难度:D].targetLine'].to], [92, 86])
  assert.equal(grade.fieldCount, 8)
  assert.ok(value.highlights.some(h => h.id === 'grade_monthly' && h.path.endsWith('safetyLine')))
  assert.equal(value.counts.added, 0)
  assert.equal(value.counts.removed, 0)
  assert.equal(value.provisional, true)
  assert.ok(value.decisionKeys.length > 0 && grade.decisionKeys.length > 0)
  // identical scoring templates and weights do not show up
  assert.ok(!value.objects.some(o => o.kind === 'scoringRule'))
})

test('scheme_diff: same version, by versionId, unknown versions', () => {
  const same = schemeDiff(store, { from: GZ, to: GZ }).value
  assert.equal(same.counts.changed + same.counts.added + same.counts.removed, 0)
  assert.equal(schemeDiff(store, { from: GZ, to: SZ }).value.counts.changed, 2)
  const bad = schemeDiff(store, { from: '2026-09', to: '2026-10' })
  assert.equal(bad.value.found, false)
  assert.deepEqual(bad.value.available, ALL)
  assert.deepEqual(ALL.slice(0, 2), [GZ, SZ])
})

test('deepDiff matches keyed arrays by key, others by index', () => {
  assert.deepEqual(deepDiff({ a: [{ id: 1, v: 1 }, { id: 2, v: 2 }] }, { a: [{ id: 2, v: 3 }, { id: 1, v: 1 }] }), [{ path: 'a[2].v', change: 'changed', from: 2, to: 3 }])
  assert.deepEqual(deepDiff({ w: 10, x: [1, 2] }, { w: 12, x: [1, 2, 3] }), [
    { path: 'w', change: 'changed', from: 10, to: 12 }, { path: 'x[2]', change: 'added', to: 3 },
  ])
  assert.deepEqual(deepDiff({ a: 1 }, { b: 1 }), [{ path: 'a', change: 'removed', from: 1 }, { path: 'b', change: 'added', to: 1 }])
})

test('metric_search: several terms in one call, rules and overrides found, terms with no hit listed as missing', () => {
  const { value } = metricSearch(store, { queries: ['新开站免罚', '电瓶车故障次数'], city: '广州' })
  assert.deepEqual(value.queries.map(q => q.query), ['新开站免罚', '电瓶车故障次数'])
  assert.equal(value.queries[0].results[0].id, 'override_new_station_no_penalty')
  assert.equal(value.queries[0].results[0].kind, 'override')
  assert.deepEqual(value.missing, ['电瓶车故障次数'])
  assert.match(value.hint, /catalog_list/)
  // 甲、乙 in one query is the same as queries
  assert.deepEqual(metricSearch(store, { query: '新开站免罚、电瓶车故障次数', city: '广州' }).value.missing, ['电瓶车故障次数'])
})

test('metric_get: several objects with names', () => {
  const { value } = metricGet(store, { names: ['新开站免考', '新开站免罚'], city: '广州' })
  assert.deepEqual(value.objects.map(o => o.id ?? o.object?.id), ['override_new_station_exam_exemption', 'override_new_station_no_penalty'])
  // one scheme: its version and issues are said once, each object keeps the ids of its issues
  assert.ok(value.versionId && Array.isArray(value.issues))
  assert.equal(value.objects.some(o => 'versionId' in o), false)
  const ids = new Set(value.issues.map(i => i.id))
  for (const o of value.objects) for (const id of o.issues) assert.ok(ids.has(id))
})
