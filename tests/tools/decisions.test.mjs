// decision_get / decision_propose / decision_apply handlers. Writes happen only on a temporary copy of data/library.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { decisionApply, decisionGet, decisionPropose, proposalView } from '../../tools/src/decisions.ts'
import { ALL_LABELS, ALL_VERSIONS, APPROVAL, DOUBLE_LATE_PATCH, GZ, SZ, snapshot, tempLibrary } from '../host/temp-library.mjs'

const KEY = 'ontime-fake-orders'
const keys = outcome => outcome.value.results.map(r => r.key)

describe('decision_get', () => {
  const t = tempLibrary()
  test.after(() => t.cleanup())

  test('several queries in one call', async () => {
    const { value } = await decisionGet(t.service, { queries: [KEY, '#11'] })
    assert.deepEqual(value.queries.map(q => q.query), [KEY, '#11'])
    assert.equal(value.queries[0].results[0].key, KEY)
    assert.ok(value.queries[1].results.length > 0)
    // the batch is for answering: the decision and its issue, not the dependents a change needs
    const r = value.queries[0].results[0]
    assert.ok(r.decision && r.review && 'provisional' in r)
    for (const field of ['patches', 'affected', 'dependents', 'pendingProposals']) assert.equal(field in r, false, field)
  })

  test('by decision key: decision, rationale, provisional, patches, issue and affected objects per city', async () => {
    const { value, meta } = await decisionGet(t.service, { query: KEY })
    assert.equal(value.found, true)
    assert.deepEqual(keys({ value }), [KEY])
    const r = value.results[0]
    assert.equal(r.kind, 'decision')
    // confidence ≥ 0.8, but high impact on the synthetic month (decisions/2026-10.impact.json): pending, 代确认
    assert.equal(r.provisional, true)
    assert.equal(r.confidence >= 0.8, true)
    assert.equal(r.review.state, 'pending')
    assert.match(r.review.label, /待审（代确认，高影响：另一种理解在合成数据上让 \d+ 站评级变化、奖惩变化 [\d.]+ 元）/)
    assert.deepEqual(value.review.pending, [KEY])
    assert.ok(meta.facts.some(f => f.label === '待审决策' && f.value.includes(KEY)))
    assert.ok(r.decision.length > 10 && r.rationale.length > 10)
    assert.deepEqual(r.patches.map(p => `${p.op}:${p.target}:${p.path}`), ['addObject:fake_orders_not_late:measures', 'set:delivery_on_time_rate:formula.ast', 'set:delivery_on_time_rate:dependencies'])
    assert.deepEqual(r.issues.map(i => [i.versionId, i.id, i.location]), ALL_VERSIONS.map(v => [v, 11, '4.1']), 'issue #11 in every imported city')
    assert.deepEqual(ALL_VERSIONS.slice(0, 2), [GZ, SZ])
    for (const city of r.affected) assert.deepEqual(city.objects.map(o => o.id).sort(), ['delivery_on_time_rate', 'fake_orders_not_late'])
    assert.deepEqual(value.decisionKeys, [KEY])
    assert.equal(value.provisional, true)
    assert.equal(meta.kind, 'dsa/step')
    assert.equal(meta.status, 'assumption')

    const pending = await decisionGet(t.service, { query: 'delivery-complaint-rate' })
    const row = pending.value.results[0]
    assert.equal(row.key, 'delivery-complaint-rate')
    assert.equal(row.provisional, true)
    assert.equal(row.confidence < 0.8, true)
    assert.equal(pending.value.provisional, true)
    assert.equal(row.review.state, 'pending')
    assert.ok(pending.value.review.pending.includes('delivery-complaint-rate'))
    assert.ok(pending.meta.facts.some(f => f.label === '待审决策' && f.value.includes('delivery-complaint-rate')))
    assert.ok(row.issues.some(i => i.city === '广州' && i.id === 21))
    assert.ok(!row.issues.some(i => i.city === '宁波'), '宁波用的是 delivery-complaint-rate-no-5.6，不算这一条')
    assert.equal(pending.meta.status, 'assumption')
  })

  test('by issue number, with and without #', async () => {
    assert.deepEqual(keys(await decisionGet(t.service, { query: '#11' })).slice(0, 1), [KEY])
    const plain = await decisionGet(t.service, { query: '11' })
    assert.equal(plain.value.results[0].key, KEY)
    assert.equal(plain.value.results[0].matched, '疑点 #11')
  })

  test('by metric name, id, alias-free measure id and by keyword', async () => {
    assert.ok(keys(await decisionGet(t.service, { query: '配送准时率' })).includes(KEY))
    assert.ok(keys(await decisionGet(t.service, { query: 'delivery_on_time_rate' })).includes(KEY))
    const measure = await decisionGet(t.service, { query: 'fake_orders_not_late' })
    assert.deepEqual(keys(measure), [KEY], 'a measure the decision adds is found through its patch')
    assert.ok(keys(await decisionGet(t.service, { query: '同分同级' })).includes('rank-ties'), 'keyword in the rationale text')
  })

  test('engine interpretations are found by key and carry where they live in the engine', async () => {
    const byKey = await decisionGet(t.service, { query: 'rank-ties' })
    assert.equal(byKey.value.results[0].kind, 'interpretation')
    assert.match(byKey.value.results[0].where, /engine\/src\/grade\.ts/)
    // not an issue decision: not in 审核队列, so not 代确认
    assert.equal(byKey.value.results[0].provisional, false)
    assert.equal(byKey.value.results[0].review.state, 'engine')
    assert.match(byKey.value.results[0].review.label, /引擎解释.*不在审核队列/)
    assert.ok(byKey.value.review.engine.includes('rank-ties'))
    assert.deepEqual(byKey.value.review.pending, [])
    assert.deepEqual(byKey.value.results[0].patches, undefined)
  })

  test('dependents: engine traces of the sample city, library test cases and test files', async () => {
    const { value } = await decisionGet(t.service, { query: KEY })
    const d = value.results[0].dependents
    assert.deepEqual(d.traces.map(x => x.versionId), ALL_VERSIONS)
    for (const trace of d.traces) {
      assert.ok(trace.count > 100)
      assert.equal(trace.byKind.metric, 20, 'one on-time-rate metric trace per sample station')
      assert.ok(trace.examples.every(id => /^G\d\d\//.test(id)))
    }
    assert.deepEqual(d.libraryTestCases.find(c => c.versionId === GZ).ids.slice(0, 2), ['tc_ontime_0', 'tc_ontime_1'])
    for (const file of ['tests/engine/metrics.test.mjs', 'tests/engine/aggregate.test.mjs', 'tests/host/store.test.mjs']) assert.ok(d.testFiles.includes(file), file)
  })

  test('city filter narrows the affected objects; unknown query and empty query report not found', async () => {
    const { value } = await decisionGet(t.service, { query: KEY, city: '深圳' })
    assert.deepEqual(value.results[0].affected.map(a => a.city), ['深圳'])
    const none = await decisionGet(t.service, { query: 'zzzz-no-such-thing' })
    assert.equal(none.value.found, false)
    assert.match(none.value.error, /没有找到/)
    assert.equal((await decisionGet(t.service, { query: '' })).value.found, false)
  })

  test('pending proposals for a decision are listed on it with what they would change', async () => {
    const p = await t.service.propose({ key: KEY, feedback: 'x', decision: 'y', patches: [DOUBLE_LATE_PATCH] })
    const { value } = await decisionGet(t.service, { query: KEY })
    const [listed] = value.results[0].pendingProposals
    assert.equal(value.results[0].pendingProposals.length, 1)
    assert.equal(listed.id, p.id)
    assert.equal(listed.status, 'pending')
    assert.equal(listed.feedback, 'x')
    assert.equal(listed.decision, 'y')
    // the patches are the decision's whole new entry: the entry's own patches plus the proposed one
    assert.ok(listed.patches.some(patch => JSON.stringify(patch) === JSON.stringify(DOUBLE_LATE_PATCH)), JSON.stringify(listed.patches).slice(0, 300))
    assert.ok(listed.objects.length > 0, 'the objects the dry run changed are named')
  })
})

describe('decision_propose', () => {
  test('a valid change gives a pending proposal, its card meta, and a model-facing impact summary; nothing but the proposal file is written', async () => {
    const t = tempLibrary()
    try {
      const before = snapshot(t.root)
      const { value, meta } = await decisionPropose(t.service, { key: KEY, feedback: '不该再扣虚假单', decision: '分子 = 推配送订单 − 配送超时单量。', patches: [DOUBLE_LATE_PATCH] })
      assert.equal(value.ok, true)
      assert.match(value.id, /^dp-[0-9a-f]{12}$/)
      assert.equal(value.status, 'pending')
      assert.deepEqual(value.decisionKeys, [KEY])
      assert.deepEqual(value.objectsByCity.map(c => c.city), ALL_LABELS)
      assert.match(value.objectsByCity[0].objects[0], /配送准时率/)
      assert.ok(value.sampleCity.find(c => c.city === '广州').changed > 0)
      assert.match(value.next, /等待用户在卡片上确认/)
      assert.equal(meta.kind, 'dsa/proposal')
      assert.equal(meta.proposal.id, value.id)
      assert.equal(meta.proposal.status, 'pending')
      assert.equal(meta.proposal.after.decision, '分子 = 推配送订单 − 配送超时单量。')
      assert.equal(meta.proposal.impact.cities.length, ALL_VERSIONS.length)
      assert.deepEqual(meta.proposal, proposalView(t.service.get(value.id)))
      assert.deepEqual(snapshot(t.root), before)
    } finally { t.cleanup() }
  })

  test('without patches the proposal is needs-patch and the result asks for them', async () => {
    const t = tempLibrary()
    try {
      const { value, meta } = await decisionPropose(t.service, { key: KEY, feedback: 'x', decision: '不再扣虚假单' })
      assert.equal(value.ok, true)
      assert.equal(value.status, 'needs-patch')
      assert.match(value.next, /缺修改操作/)
      assert.equal(meta.proposal.status, 'needs-patch')
      const done = await decisionPropose(t.service, { key: KEY, feedback: 'y', proposalId: value.id, patches: [DOUBLE_LATE_PATCH] })
      assert.equal(done.value.id, value.id)
      assert.equal(done.value.status, 'pending')
    } finally { t.cleanup() }
  })

  test('a bad patch, an unknown key and missing feedback are returned as rejections the model can act on', async () => {
    const t = tempLibrary()
    try {
      const bad = await decisionPropose(t.service, { key: KEY, feedback: 'x', patches: [{ op: 'set', target: 'delivery_on_time_rate', path: 'formula.ast' }] })
      assert.deepEqual([bad.value.ok, bad.value.rejected], [false, true])
      assert.match(bad.value.error, /set 缺少 value/)
      assert.equal(bad.meta.kind, 'dsa/step')
      assert.equal(bad.meta.status, 'warning')
      assert.match((await decisionPropose(t.service, { key: 'nope', feedback: 'x', decision: 'y' })).value.error, /没有 key 为“nope”/)
      assert.match((await decisionPropose(t.service, { key: KEY, decision: 'y' })).value.error, /缺少用户反馈/)
      assert.deepEqual(t.service.list(), [])
    } finally { t.cleanup() }
  })
})

describe('decision_apply', () => {
  test('without approval evidence it refuses and writes nothing; with it the proposal is applied', async () => {
    const t = tempLibrary()
    try {
      const { value } = await decisionPropose(t.service, { key: KEY, feedback: 'x', decision: 'y', patches: [DOUBLE_LATE_PATCH] })
      const before = snapshot(t.root)
      const refused = await decisionApply(t.service, { id: value.id }, undefined)
      assert.equal(refused.value.ok, false)
      assert.match(refused.value.error, /需要经 dsh 审批/)
      assert.deepEqual(snapshot(t.root), before)
      const applied = await decisionApply(t.service, { id: value.id }, APPROVAL)
      assert.equal(applied.value.ok, true, applied.value.error)
      assert.equal(applied.value.status, 'applied')
      assert.deepEqual(applied.value.tests, { pass: 7, fail: 0, durationMs: 3 })
      assert.equal(applied.meta.kind, 'dsa/proposal')
      assert.equal(applied.meta.proposal.status, 'applied')
      assert.notDeepEqual(snapshot(t.root), before)
    } finally { t.cleanup() }
  })

  test('an unknown proposal id is not found', async () => {
    const t = tempLibrary()
    try {
      assert.equal((await decisionApply(t.service, { id: 'dp-000000000000' }, APPROVAL)).value.found, false)
      assert.equal((await decisionApply(t.service, {}, APPROVAL)).value.found, false)
    } finally { t.cleanup() }
  })
})
