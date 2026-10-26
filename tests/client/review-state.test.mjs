// 审核队列的决策状态：宿主叠加的 resolution.review 落到模型上，门禁“疑点决策”只卡待审（用户 2026-10-26）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reviewOf } from '../../client-ui/src/client/library/data/derive.ts'
import { deriveGates } from '../../client-ui/src/client/library/data/gates.ts'

test('reviewOf reads the Host review and keeps old libraries pending', () => {
  assert.deepEqual(reviewOf({ by: 'assistant', provisional: false, review: { key: 'k', state: 'auto', confidence: 0.85 } }), { state: 'auto', confidence: 0.85 })
  assert.deepEqual(reviewOf({ by: 'assistant', review: { key: 'k', state: 'confirmed', confidence: 0.7, by: 'owner', at: '2026-10-26T05:00:00Z' } }), { state: 'confirmed', confidence: 0.7, by: 'owner', at: '2026-10-26T05:00:00Z' })
  assert.equal(reviewOf({ by: 'assistant', provisional: true }).state, 'pending', 'no review overlay: an assistant decision is pending as before')
  assert.equal(reviewOf({ by: 'assistant', provisional: true, review: { state: 'bogus' } }).state, 'pending')
})

test('the 疑点决策 gate counts confirmed and auto-passed decisions as done', () => {
  const base = { extractedAt: '2026-10-17', extractedBy: 'x', issues: 38, decided: 38 }
  const kpi = { provisional: true, issuesPending: 7, tests: { total: 1, executable: 1 }, mappingKnown: false, verified: 0, verifiedSynthetic: 0, mapped: 0, measures: 1 }
  const open = deriveGates({ ...base, kpi }).find(g => g.label === '疑点决策')
  assert.equal(open.state, 'active')
  assert.equal(open.detail, '已完成 31 / 38 · 待审 7')
  const done = deriveGates({ ...base, kpi: { ...kpi, provisional: false, issuesPending: 0 } }).find(g => g.label === '疑点决策')
  assert.equal(done.state, 'done')
  assert.equal(done.detail, '已完成 38 / 38')
})
