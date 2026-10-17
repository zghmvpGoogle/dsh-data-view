// render post-check: a conclusion that rests on provisional decisions must list their keys under the assumptions.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { LibraryStore } from '../../library-host/src/store.ts'
import { renderOntimeReply } from '../../fixtures/src/payloads.ts'
import { checkRenderAssumptions, renderPostDecision } from '../../tools/src/render-check.ts'
import { ALL_LABELS } from '../host/temp-library.mjs'

const store = new LibraryStore()
const KEYS = ['denominator-exclusions', 'ontime-fake-orders']
const input = (extra = {}) => ({ components: [{ type: 'conclusion', refs: ['res_ontime_score_1012'], ...extra }] })
const output = (conclusion, assumptions = [], extra = {}) => ({ model: {}, meta: { kind: 'dsa/render', conclusion: { text: conclusion }, evidence: [], assumptions, risks: [], ...extra } })
const sorted = list => [...list].sort()

describe('checkRenderAssumptions', () => {
  test('a conclusion about 配送准时率 without the decision keys under its assumptions fails and names the keys', () => {
    const check = checkRenderAssumptions(store, input(), output('10 月上旬 23 个站点配送准时率得分低于 80 分。', [{ kind: 'scope', text: '取 10-01 至 10-12 数据', confirmed: true }]))
    assert.equal(check.ok, false)
    assert.deepEqual(sorted(check.requiredKeys), KEYS)
    assert.deepEqual(sorted(check.missing), KEYS)
    assert.deepEqual(check.listedKeys, [])
    assert.deepEqual([...new Set(check.referenced.map(r => r.id))], ['delivery_on_time_rate'])
    assert.ok(check.referenced.every(r => r.kind === 'metric' && r.decisionKeys.length > 0))
    for (const key of KEYS) assert.ok(check.feedback.includes(key), `feedback names ${key}`)
    assert.match(check.feedback, /重新调用 render/)
  })

  test('listing every key in an assumption passes; listing only one still fails for the other', () => {
    const all = checkRenderAssumptions(store, input(), output('配送准时率偏低。', [{ kind: 'premise', text: '配送准时率用代确认口径：ontime-fake-orders、denominator-exclusions', confirmed: false }]))
    assert.equal(all.ok, true)
    assert.deepEqual(all.missing, [])
    assert.deepEqual(sorted(all.listedKeys), KEYS)
    const part = checkRenderAssumptions(store, input(), output('配送准时率偏低。', [{ kind: 'premise', text: '只列了 ontime-fake-orders', confirmed: false }]))
    assert.equal(part.ok, false)
    assert.deepEqual(part.missing, ['denominator-exclusions'])
    assert.deepEqual(part.listedKeys, ['ontime-fake-orders'])
  })

  test('assumptions given in the model input count as listed', () => {
    const items = [{ text: 'ontime-fake-orders 与 denominator-exclusions 为代确认口径' }]
    assert.equal(checkRenderAssumptions(store, { components: [{ type: 'conclusion', text: '配送准时率偏低' }, { type: 'assumptions', items }] }, output('')).ok, true)
  })

  test('objects are found by id and by explicit component fields, not only by prose', () => {
    const byId = checkRenderAssumptions(store, input({ text: '指标 delivery_on_time_rate 偏低' }), output(''))
    assert.deepEqual(sorted(byId.requiredKeys), KEYS)
    const byField = checkRenderAssumptions(store, { components: [{ type: 'conclusion', text: '站点偏低' }, { type: 'tree', metric: '配送准时率' }] }, output(''))
    assert.deepEqual(sorted(byField.requiredKeys), KEYS)
  })

  test('a conclusion that touches no provisional object passes without assumptions', () => {
    const none = checkRenderAssumptions(store, input({ text: '数据覆盖 10-01 至 10-12，共 186 个站点' }), output('数据覆盖 10-01 至 10-12，共 186 个站点。'))
    assert.deepEqual([none.ok, none.requiredKeys, none.referenced], [true, [], []])
    assert.equal(checkRenderAssumptions(store, {}, {}).ok, true, 'malformed input is not a failure')
  })

  test('the scheme named in the meta limits the versions searched', () => {
    const gz = checkRenderAssumptions(store, input(), output('配送准时率偏低', [], { scheme: '广州合作商站点考核 2026-10' }))
    assert.deepEqual([...new Set(gz.referenced.map(r => r.city))], ['广州'])
    const all = checkRenderAssumptions(store, input(), output('配送准时率偏低', [], { scheme: '某个不存在的方案' }))
    assert.deepEqual([...new Set(all.referenced.map(r => r.city))].sort(), [...ALL_LABELS].sort(), 'no scheme matched: every imported city is searched')
  })

  test('the demo reply of the mock render tool lists the keys it relies on', () => {
    const reply = renderOntimeReply()
    const check = checkRenderAssumptions(store, { components: [{ type: 'conclusion', refs: ['res_ontime_score_1012'] }] }, { model: reply.value, meta: reply.meta })
    assert.equal(check.ok, true, check.feedback)
    assert.deepEqual(sorted(check.listedKeys), KEYS)
  })
})

describe('renderPostDecision (the tools/post-execute hook)', () => {
  const exec = { name: 'render', arguments: input() }

  test('blocks a render that misses the keys, with the feedback as the tool error the model reads', () => {
    const decision = renderPostDecision(store, exec, { isError: false, value: output('配送准时率偏低') })
    assert.equal(decision.kind, 'block')
    assert.equal(decision.feedback[0].type, 'text')
    assert.match(decision.feedback[0].text, /ontime-fake-orders/)
  })

  test('accepts a render that lists them, other tools, and failed renders', () => {
    const listed = output('配送准时率偏低', [{ kind: 'premise', text: 'ontime-fake-orders denominator-exclusions', confirmed: false }])
    assert.equal(renderPostDecision(store, exec, { isError: false, value: listed }), undefined)
    assert.equal(renderPostDecision(store, { name: 'metric_get', arguments: {} }, { isError: false, value: output('配送准时率偏低') }), undefined)
    assert.equal(renderPostDecision(store, exec, { isError: true }), undefined)
  })
})
