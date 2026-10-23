// The guards plugin registers one guard, one post-execute hook and one proposal reviewer.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, inject, name } from '../../guards/src/index.ts'
import { fakeContext } from './fake-context.mjs'

test('plugin identity and registrations', () => {
  assert.equal(name, 'dsa-guards')
  assert.deepEqual(inject, ['tools', 'dsaLibrary'])
  const host = fakeContext()
  apply(host.ctx)
  assert.equal(typeof host.guard, 'function')
  assert.equal(host.hooks['tools/post-execute'].length, 1)
  assert.equal(host.hooks['agent/turn-stopping'].length, 1)
  assert.equal(host.reviewers.length, 1)
})

test('the reviewer reports deviations of a proposal and never throws', () => {
  const host = fakeContext()
  apply(host.ctx)
  const [review] = host.reviewers
  const store = host.ctx.dsaLibrary.store
  const weight = { op: 'set', target: 'score_delivery_duration_2_1km', path: 'weight', value: 15 }
  assert.ok(review({ period: '2026-10', before: { patches: [] }, after: { patches: [weight] } }, store).length > 0)
  assert.deepEqual(review({ period: '2026-10', before: { patches: [] }, after: { patches: [] } }, store), [])
  assert.match(review({}, { index: () => { throw new Error('boom') } })[0], /无法核对.*boom/)
})
