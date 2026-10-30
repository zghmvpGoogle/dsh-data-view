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

test('the impact decides the copy and the order of the queue (review §6.7)', async () => {
  const { issueState, reviewGroups } = await import('../../client-ui/src/client/library/review/humanize.ts')
  const impact = (level, gradeStations, payout) => ({ level, gradeStations, payout, alternatives: [{ label: '按 3.1 列为正向', gradeStations, payout, maxStation: 10 }] })
  const high = reviewOf({ review: { state: 'pending', confidence: 0.9, basis: 'impact', impact: impact('high', 38, 129927.54) } })
  assert.equal(high.basis, 'impact')
  assert.equal(high.impact.alternatives[0].label, '按 3.1 列为正向')
  const issue = (id, review) => ({ id, decided: { provisional: review.state === 'pending', review } })
  assert.match(issueState(issue(1, high)).title, /^高影响：另一种理解在合成数据上让 38 站评级变化、奖惩变化 12\.99 万元/)
  const low = reviewOf({ review: { state: 'auto', confidence: 0.7, basis: 'impact', impact: impact('low', 0, 0) } })
  assert.match(issueState(issue(2, low)).title, /结果相同/)
  const byConfidence = reviewOf({ review: { state: 'pending', confidence: 0.75, basis: 'confidence', impact: impact('untested', 0, 0) } })
  assert.match(issueState(issue(3, byConfidence)).title, /置信度 0\.75，低于 0\.8/)
  const groups = reviewGroups([issue(3, byConfidence), issue(1, high), issue(2, low)])
  assert.deepEqual(groups.pending.map(i => i.id), [1, 3], 'high impact first')
  assert.deepEqual(groups.auto.map(i => i.id), [2])
})
