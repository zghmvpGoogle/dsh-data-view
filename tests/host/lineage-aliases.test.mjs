// Lineage aliases for settlement columns: bonus and penalty open the payout rules a station's money comes from
// (Guangzhou library, no warehouse).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { LineageService, payoutFor, resolveColumn } from '../../library-host/src/lineage.ts'
import { GZ, tempHost } from './temp-library.mjs'

describe('lineage aliases', () => {
  test('bonus and penalty resolve to payout rules, by alias and by header name', async () => {
    const t = tempHost()
    try {
      const doc = t.store.get(GZ)
      const bonus = payoutFor(doc, 'bonus')
      const penalty = payoutFor(doc, 'penalty')
      assert.ok(bonus && doc.payoutRules.some(rule => rule.id === bonus))
      assert.equal(doc.payoutRules.find(rule => rule.id === penalty)?.kind, 'penalty')
      const svc = new LineageService(t.store, t.runStore, t.service)
      assert.equal((await svc.node(GZ, 'bonus'))?.id, bonus)
      assert.equal((await svc.node(GZ, 'penalty'))?.id, penalty)
      assert.equal((await svc.node(GZ, 'bonus'))?.kind, 'payoutRule')
      assert.equal(resolveColumn(doc, '奖金'), bonus)
      assert.equal(resolveColumn(doc, '扣罚'), penalty)
    } finally { t.cleanup() }
  })

  test('a library without payout rules has no bonus node', () => {
    assert.equal(payoutFor({ payoutRules: [] }, 'bonus'), null)
    assert.equal(payoutFor({}, 'penalty'), null)
  })
})
