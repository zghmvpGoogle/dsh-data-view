import test from 'node:test'
import assert from 'node:assert/strict'
import { createTraceSink, decisionKeysFor, explain, traceId, collectDecisionKeys } from '../../engine/src/trace.ts'
import { lib } from './helpers.mjs'

const mk = (id, kind, object, inputs = [], extra = {}) => ({ id, kind, object, inputs, rule: `规则 ${object}`, overrides: [], decisionKeys: [], value: 1, ...extra })

test('ids are stable: station and city level', () => {
  assert.equal(traceId('s1', 'grade', 'grade_monthly'), 's1/grade/grade_monthly')
  assert.equal(traceId(null, 'payout', 'payout_bonus_pool'), 'city/payout/payout_bonus_pool')
})

test('sink stores, returns ids, replaces on the same id', () => {
  const sink = createTraceSink()
  assert.equal(sink.add(mk('a', 'metric', 'm')), 'a')
  sink.add(mk('a', 'metric', 'm', [], { value: 2 }))
  assert.equal(sink.get('a').value, 2)
  assert.equal(Object.keys(sink.all()).length, 1)
  assert.equal(sink.get('zz'), undefined)
})

test('decisionKeysFor: resolved issues whose refs include any id', () => {
  assert.deepEqual(decisionKeysFor(lib, ['grade_monthly']), ['qualified-line', 'ranking-regions', 'worst-ratio-equal'])
  assert.deepEqual(decisionKeysFor(lib, ['payout_penalty']), ['worst-violation-penalty'])
  assert.deepEqual(decisionKeysFor(lib, ['payout_bonus_pool', 'payout_penalty']), ['big-net-orders', 'worst-violation-penalty'])
  assert.deepEqual(decisionKeysFor(lib, ['no_such_object']), [])
  assert.deepEqual(decisionKeysFor(lib, []), [])
})

test('explain builds the chain inputs -> rule -> overrides -> result as a tree', () => {
  const sink = createTraceSink()
  sink.add(mk('s/measure/orders', 'measure', 'orders', [], { rule: '取数', value: 100 }))
  sink.add(mk('s/metric/rate', 'metric', 'rate', [{ name: '单量', value: 100, from: 's/measure/orders' }]))
  sink.add(mk('s/score/sc', 'score', 'sc', [{ name: '指标', value: 1, from: 's/metric/rate' }], { overrides: ['ov1'], decisionKeys: ['k1'] }))
  sink.add(mk('s/total/t', 'total', 't', [{ name: '得分', value: 1, from: 's/score/sc' }, { name: '常数', value: 5 }]))
  sink.add(mk('s/grade/g', 'grade', 'g', [{ name: '总分', value: 1, from: 's/total/t' }], { decisionKeys: ['k2'] }))
  const tree = explain(sink, 's/grade/g')
  assert.equal(tree.object, 'g')
  assert.equal(tree.children.length, 1)
  assert.equal(tree.children[0].children[0].overrides[0], 'ov1')
  assert.equal(tree.children[0].children[0].children[0].children[0].kind, 'measure')
  assert.deepEqual(collectDecisionKeys(tree), ['k1', 'k2'])
  // also accepts the plain record
  assert.equal(explain(sink.all(), 's/grade/g').id, 's/grade/g')
  assert.equal(explain(sink, 'nope'), null)
})

test('explain tolerates dangling refs and cycles', () => {
  const sink = createTraceSink()
  sink.add(mk('a', 'metric', 'a', [{ name: 'x', value: 1, from: 'ghost' }, { name: 'y', value: 1, from: 'b' }]))
  sink.add(mk('b', 'metric', 'b', [{ name: 'z', value: 1, from: 'a' }]))
  const tree = explain(sink, 'a')
  assert.equal(tree.children[0].kind, 'unknown')
  assert.equal(tree.children[1].children[0].repeated, true)
})
