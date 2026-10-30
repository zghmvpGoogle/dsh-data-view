// render post-check: a conclusion that rests on pending (代确认) decisions must list their keys under the assumptions.
// Settled decisions (auto-passed or confirmed) do not need listing. ontime-fake-orders is high impact on the synthetic
// month, so it is pending in the committed library; the store here has it confirmed, as after a person's review.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { renderOntimeReply } from '../../fixtures/src/payloads.ts'
import { checkRenderAssumptions, renderPostDecision } from '../../tools/src/render-check.ts'
import { ALL_LABELS, tempLibrary } from '../host/temp-library.mjs'

const library = tempLibrary()
process.once('exit', () => library.cleanup())
const store = library.store
store.confirmDecision('2026-10', 'ontime-fake-orders', 'reviewer', undefined, new Date('2026-10-30T00:00:00.000Z'))
const AUTO = ['denominator-exclusions', 'ontime-fake-orders']
// 配送客诉率 across every imported city: 宁波 uses the no-5.6 decision, the others use delivery-complaint-rate.
const PENDING = ['delivery-complaint-rate', 'delivery-complaint-rate-no-5.6']
const input = (extra = {}) => ({ components: [{ type: 'conclusion', refs: ['res_ontime_score_1012'], ...extra }] })
const output = (conclusion, assumptions = [], extra = {}) => ({ model: {}, meta: { kind: 'dsa/render', conclusion: { text: conclusion }, evidence: [], assumptions, risks: [], ...extra } })
const sorted = list => [...list].sort()

describe('checkRenderAssumptions', () => {
  test('a conclusion about a pending metric without its decision keys fails and names them; an auto-passed metric does not', () => {
    const ontime = checkRenderAssumptions(store, input(), output('10 月上旬 23 个站点配送准时率得分低于 80 分。', [{ kind: 'scope', text: '取 10-01 至 10-12 数据', confirmed: true }]))
    assert.equal(ontime.ok, true)
    assert.deepEqual(ontime.requiredKeys, [])
    assert.deepEqual(ontime.missing, [])
    assert.deepEqual(ontime.referenced, [])

    const check = checkRenderAssumptions(store, input(), output('10 月上旬 23 个站点配送客诉率得分低于 80 分。', [{ kind: 'scope', text: '取 10-01 至 10-12 数据', confirmed: true }]))
    assert.equal(check.ok, false)
    assert.deepEqual(sorted(check.requiredKeys), sorted(PENDING))
    assert.deepEqual(sorted(check.missing), sorted(PENDING))
    assert.deepEqual(check.listedKeys, [])
    assert.deepEqual([...new Set(check.referenced.map(r => r.id))], ['delivery_complaint_rate'])
    assert.ok(check.referenced.every(r => r.kind === 'metric' && r.decisionKeys.length > 0))
    assert.ok(check.referenced.some(r => r.city === '广州' && r.decisionKeys.includes('delivery-complaint-rate') && !r.decisionKeys.includes('delivery-complaint-rate-no-5.6')))
    assert.ok(check.referenced.some(r => r.city === '宁波' && r.decisionKeys.includes('delivery-complaint-rate-no-5.6')))
    for (const key of PENDING) assert.ok(check.feedback.includes(key), `feedback names ${key}`)
    for (const key of AUTO) assert.ok(!check.feedback.includes(key), `feedback does not require auto key ${key}`)
    assert.match(check.feedback, /重新调用 render/)
  })

  test('listing every pending key passes; listing only one still fails for the other', () => {
    const all = checkRenderAssumptions(store, input(), output('配送客诉率偏低。', [{ kind: 'premise', text: '配送客诉率用代确认口径：delivery-complaint-rate、delivery-complaint-rate-no-5.6', confirmed: false }]))
    assert.equal(all.ok, true)
    assert.deepEqual(all.missing, [])
    assert.deepEqual(sorted(all.listedKeys), sorted(PENDING))
    const part = checkRenderAssumptions(store, input(), output('配送客诉率偏低。', [{ kind: 'premise', text: '只列了 delivery-complaint-rate', confirmed: false }]))
    assert.equal(part.ok, false)
    assert.deepEqual(part.missing, ['delivery-complaint-rate-no-5.6'])
    assert.deepEqual(part.listedKeys, ['delivery-complaint-rate'])
    const autoOnly = checkRenderAssumptions(store, input(), output('配送客诉率偏低。', [{ kind: 'premise', text: 'ontime-fake-orders、denominator-exclusions', confirmed: false }]))
    assert.equal(autoOnly.ok, false)
    assert.deepEqual(sorted(autoOnly.missing), sorted(PENDING))
    assert.deepEqual(autoOnly.listedKeys, [])
  })

  test('assumptions given in the model input count as listed', () => {
    const items = [{ text: 'delivery-complaint-rate 与 delivery-complaint-rate-no-5.6 为代确认口径' }]
    const listed = checkRenderAssumptions(store, { components: [{ type: 'conclusion', text: '配送客诉率偏低' }, { type: 'assumptions', items }] }, output(''))
    assert.equal(listed.ok, true)
    assert.deepEqual(sorted(listed.listedKeys), sorted(PENDING))
    assert.deepEqual(listed.missing, [])
    const missing = checkRenderAssumptions(store, { components: [{ type: 'conclusion', text: '配送客诉率偏低' }] }, output(''))
    assert.equal(missing.ok, false)
    assert.deepEqual(sorted(missing.missing), sorted(PENDING))
  })

  test('objects are found by id and by explicit component fields, not only by prose', () => {
    const byId = checkRenderAssumptions(store, input({ text: '指标 delivery_complaint_rate 偏低' }), output(''))
    assert.deepEqual(sorted(byId.requiredKeys), sorted(PENDING))
    const byField = checkRenderAssumptions(store, { components: [{ type: 'conclusion', text: '站点偏低' }, { type: 'tree', metric: '配送客诉率' }] }, output(''))
    assert.deepEqual(sorted(byField.requiredKeys), sorted(PENDING))
    const autoId = checkRenderAssumptions(store, input({ text: '指标 delivery_on_time_rate 偏低' }), output(''))
    assert.equal(autoId.ok, true)
    assert.deepEqual(autoId.requiredKeys, [])
    const autoField = checkRenderAssumptions(store, { components: [{ type: 'conclusion', text: '站点偏低' }, { type: 'tree', metric: '配送准时率' }] }, output(''))
    assert.equal(autoField.ok, true)
    assert.deepEqual(autoField.requiredKeys, [])
  })

  test('a conclusion that touches no provisional object passes without assumptions', () => {
    const none = checkRenderAssumptions(store, input({ text: '数据覆盖 10-01 至 10-12，共 186 个站点' }), output('数据覆盖 10-01 至 10-12，共 186 个站点。'))
    assert.deepEqual([none.ok, none.requiredKeys, none.referenced], [true, [], []])
    assert.equal(checkRenderAssumptions(store, {}, {}).ok, true, 'malformed input is not a failure')
  })

  test('the scheme named in the meta limits the versions searched', () => {
    const gz = checkRenderAssumptions(store, input(), output('配送客诉率偏低', [], { scheme: '广州合作商站点考核 2026-10' }))
    assert.deepEqual([...new Set(gz.referenced.map(r => r.city))], ['广州'])
    assert.deepEqual(gz.requiredKeys, ['delivery-complaint-rate'])
    assert.ok(!gz.requiredKeys.includes('delivery-complaint-rate-no-5.6'))
    const all = checkRenderAssumptions(store, input(), output('配送客诉率偏低', [], { scheme: '某个不存在的方案' }))
    assert.deepEqual([...new Set(all.referenced.map(r => r.city))].sort(), [...ALL_LABELS].sort(), 'no scheme matched: every imported city is searched')
    assert.deepEqual(sorted(all.requiredKeys), sorted(PENDING))
    const ontime = checkRenderAssumptions(store, input(), output('配送准时率偏低', [], { scheme: '广州合作商站点考核 2026-10' }))
    assert.deepEqual(ontime.referenced, [])
    assert.equal(ontime.ok, true)
  })

  test('the demo reply of the mock render tool does not need to list auto-passed keys', () => {
    const reply = renderOntimeReply()
    const check = checkRenderAssumptions(store, { components: [{ type: 'conclusion', refs: ['res_ontime_score_1012'] }] }, { model: reply.value, meta: reply.meta })
    assert.equal(check.ok, true, check.feedback)
    assert.deepEqual(check.requiredKeys, [])
    assert.deepEqual(check.missing, [])
    const meta = { ...reply.meta, assumptions: reply.meta.assumptions.filter(a => !AUTO.some(key => a.text.includes(key))) }
    assert.ok(meta.assumptions.length < reply.meta.assumptions.length, 'the fixture still writes the old keys, and this strips them')
    const stripped = checkRenderAssumptions(store, { components: [{ type: 'conclusion', refs: ['res_ontime_score_1012'] }] }, { model: reply.value, meta })
    assert.equal(stripped.ok, true, stripped.feedback)
    assert.deepEqual(stripped.requiredKeys, [])
  })
})

describe('renderPostDecision (the tools/post-execute hook)', () => {
  const exec = { name: 'render', arguments: input() }

  test('blocks a render that misses the pending keys, and does not block an auto-passed metric', () => {
    const decision = renderPostDecision(store, exec, { isError: false, value: output('配送客诉率偏低') })
    assert.equal(decision.kind, 'block')
    assert.equal(decision.feedback[0].type, 'text')
    assert.match(decision.feedback[0].text, /delivery-complaint-rate/)
    assert.match(decision.feedback[0].text, /delivery-complaint-rate-no-5\.6/)
    assert.equal(renderPostDecision(store, exec, { isError: false, value: output('配送准时率偏低') }), undefined)
  })

  test('accepts a render that lists them, other tools, and failed renders', () => {
    const listed = output('配送客诉率偏低', [{ kind: 'premise', text: 'delivery-complaint-rate delivery-complaint-rate-no-5.6', confirmed: false }])
    assert.equal(renderPostDecision(store, exec, { isError: false, value: listed }), undefined)
    const onlyOne = renderPostDecision(store, exec, { isError: false, value: output('配送客诉率偏低', [{ kind: 'premise', text: 'delivery-complaint-rate', confirmed: false }]) })
    assert.equal(onlyOne.kind, 'block')
    assert.match(onlyOne.feedback[0].text, /delivery-complaint-rate-no-5\.6/)
    assert.equal(renderPostDecision(store, { name: 'metric_get', arguments: {} }, { isError: false, value: output('配送客诉率偏低') }), undefined)
    assert.equal(renderPostDecision(store, exec, { isError: true }), undefined)
  })
})
