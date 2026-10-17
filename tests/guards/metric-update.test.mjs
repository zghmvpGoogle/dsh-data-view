// Guard 1: metric_update may not change a 口径 field; aliases and notes pass.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { checkMetricUpdate, apply as applyGuards } from '../../guards/src/index.ts'
import { fakeContext } from './fake-context.mjs'

const update = (field, extra = {}) => ({ target: '配送准时率', field, value: 'x', reason: '用户要求', ...extra })

describe('metric_update 被拦截：口径字段', () => {
  for (const field of ['formula', 'formula.ast', 'definition', 'filter', 'scope', 'timeScope', 'targets', 'anchors[0].score', 'weight', 'direction', 'dependencies', '公式', '过滤条件', '权重']) {
    test(`改 ${field}`, () => {
      const verdict = checkMetricUpdate(update(field))
      assert.equal(verdict.ok, false)
      assert.match(verdict.message, /不能直接修改口径字段/)
      assert.match(verdict.message, /decision_propose/, 'steers to the proposal flow')
      assert.match(verdict.message, /decision_get/)
    })
  }

  test('不认识的字段按口径字段处理（不放行）', () => {
    const verdict = checkMetricUpdate(update('flavour'))
    assert.equal(verdict.ok, false)
    assert.match(verdict.message, /decision_propose/)
  })

  test('大小写和空白不影响判断', () => {
    assert.equal(checkMetricUpdate(update('  Formula ')).ok, false)
  })
})

describe('metric_update 放行：不影响口径的字段', () => {
  for (const field of ['aliases', 'notes', 'note', 'remark', '别名', '备注']) {
    test(`改 ${field}`, () => assert.deepEqual(checkMetricUpdate(update(field)), { ok: true }))
  }
})

describe('接线：ctx.tools.guard', () => {
  test('metric_update 改公式被 guard 拒绝，改别名放行；其他工具不受影响', () => {
    const host = fakeContext()
    applyGuards(host.ctx)
    const guard = exec => host.guard(exec)
    assert.match(guard({ name: 'metric_update', arguments: update('formula') }), /decision_propose/)
    assert.equal(guard({ name: 'metric_update', arguments: update('aliases') }), undefined)
    assert.equal(guard({ name: 'metric_get', arguments: { name: '配送准时率' } }), undefined)
  })
})
