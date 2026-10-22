// displayName is a non-口径 field. The guard must let it through and still refuse formula.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { checkMetricUpdate, apply as applyGuards } from '../../guards/src/index.ts'
import { fakeContext } from './fake-context.mjs'

const update = (field, extra = {}) => ({ target: '配送准时率', field, value: 'x', reason: '用户要求', ...extra })

describe('metric_update 放行展示名，仍拒绝口径字段', () => {
  for (const field of ['displayName', 'DisplayName', '展示名', 'aliases', 'notes']) {
    test(`放行 ${field}`, () => {
      assert.deepEqual(checkMetricUpdate(update(field)), { ok: true })
    })
  }

  test('公式和未知字段仍然拒绝', () => {
    for (const field of ['formula', 'weight', 'flavour']) {
      const verdict = checkMetricUpdate(update(field))
      assert.equal(verdict.ok, false)
      assert.match(verdict.message, /decision_get/)
      assert.match(verdict.message, /decision_propose/)
      assert.match(verdict.message, /decision_apply/)
    }
  })

  test('guard 接线：displayName 放行，formula 拒绝', () => {
    const host = fakeContext()
    applyGuards(host.ctx)
    const guard = exec => host.guard(exec)
    assert.equal(guard({ name: 'metric_update', arguments: update('displayName') }), undefined)
    assert.match(guard({ name: 'metric_update', arguments: update('formula') }), /decision_propose/)
  })
})
