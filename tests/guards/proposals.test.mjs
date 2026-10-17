// Guard 2: proposals that deviate from the scheme text must be shown to the approver, and no write path applies a
// proposal without dsh approval. Writes happen only on a temporary copy of data/library.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { proposalDeviations } from '../../guards/src/index.ts'
import { APPROVAL, NO_FAKE_PATCHES, snapshot, tempLibrary } from '../host/temp-library.mjs'
import { store } from './helpers.mjs'

const proposal = (patches, before = []) => ({ period: '2026-10', before: { patches: before }, after: { patches } })
const WEIGHT = { op: 'set', target: 'score_delivery_duration_2_1km', path: 'weight', value: 15 }
const KEY = 'ontime-fake-orders'
/** On-time rate with an invented 0.37 factor: a number the scheme text does not carry. */
const INVENT_PATCH = { op: 'set', target: 'delivery_on_time_rate', path: 'formula.ast', value: { op: 'div', args: [{ op: 'sub', args: [{ ref: 'pushed_delivery_orders' }, { op: 'mul', args: [{ ref: 'late_delivery_orders' }, { const: 0.37 }] }] }, { ref: 'pushed_delivery_orders' }] } }
const FEEDBACK = '准时率不该再扣虚假单'

describe('proposalDeviations：偏离方案原文', () => {
  test('改了原文里写着的数字', () => {
    const lines = proposalDeviations(proposal([WEIGHT]), store)
    assert.ok(lines.some(l => /score_delivery_duration_2_1km\.weight：原值 10 写在方案原文里/.test(l)), lines.join('\n'))
    assert.ok(lines.some(l => /新值里的 15 .*找不到/.test(l)), lines.join('\n'))
  })

  test('引入原文里没有的数字', () => {
    const lines = proposalDeviations(proposal([INVENT_PATCH]), store)
    assert.ok(lines.some(l => /delivery_on_time_rate\.formula\.ast：新值里的 0.37 /.test(l)), lines.join('\n'))
  })

  test('新增对象找不到原文，或根本没写原文', () => {
    const value = { id: 'extra_measure', name: '额外度量', aliases: [], entity: 'station', aggregation: 'count', filter: '无', unit: 'order', mapping: null, meta: { source: [] } }
    const missing = proposalDeviations(proposal([{ op: 'addObject', kind: 'measures', value, sourceTextIncludes: ['方案里并没有这句话'] }]), store)
    assert.deepEqual(missing, ['新增对象 extra_measure：方案原文里找不到“方案里并没有这句话”'])
    assert.deepEqual(proposalDeviations(proposal([{ op: 'addObject', kind: 'measures', value }]), store), ['新增对象 extra_measure 没有任何原文依据'])
  })

  test('只读原文、不动原文数字的提案不算偏离：去掉公式里多出来的一项', () => {
    assert.deepEqual(proposalDeviations(proposal(NO_FAKE_PATCHES), store), [])
  })

  test('决策表里本来就有的补丁不重复检查', () => {
    assert.deepEqual(proposalDeviations(proposal([WEIGHT], [WEIGHT]), store), [])
  })
})

describe('没有审批，提案写不进去', () => {
  test('ProposalService.apply：没有审批证据、审批没通过都失败，决策表和库不变', async () => {
    const t = tempLibrary()
    try {
      const p = await t.service.propose({ key: KEY, feedback: FEEDBACK, patches: NO_FAKE_PATCHES, createdBy: 'assistant' })
      assert.equal(p.status, 'pending')
      const before = snapshot(t.root)
      await assert.rejects(t.service.apply(p.id, undefined), /需要经 dsh 审批/)
      await assert.rejects(t.service.apply(p.id, { ...APPROVAL, outcome: 'denied' }), /需要经 dsh 审批/)
      await assert.rejects(t.service.apply(p.id, {}), /需要经 dsh 审批/)
      assert.deepEqual(snapshot(t.root), before, 'nothing was written')
      assert.equal(t.service.get(p.id).status, 'pending')
    } finally { t.cleanup() }
  })

  test('Remote applyProposal 的路径：没有对话（sessionId）就没有审批，提案保持 pending', async () => {
    // DsaLibraryService.applyProposal asks ctx.approval inside a conversation turn and only then calls
    // ProposalService.apply with the evidence; without an agent it throws before apply. The service-level refusal
    // above is what holds if any other caller reaches apply directly, so a Remote call cannot skip the approval.
    const t = tempLibrary()
    try {
      const p = await t.service.propose({ key: KEY, feedback: FEEDBACK, patches: NO_FAKE_PATCHES, createdBy: 'user' })
      await assert.rejects(t.service.apply(p.id, undefined))
      assert.equal(t.service.get(p.id).status, 'pending')
    } finally { t.cleanup() }
  })

  test('createProposal（Remote）只存提案，不改库', async () => {
    const t = tempLibrary()
    try {
      const before = snapshot(t.root)
      await t.service.propose({ key: KEY, feedback: FEEDBACK, patches: NO_FAKE_PATCHES, createdBy: 'user' })
      assert.deepEqual(snapshot(t.root), before)
    } finally { t.cleanup() }
  })
})

describe('偏离原文的提案：审批证据必须列出偏离', () => {
  async function deviating(t) {
    t.service.addReviewer(proposalDeviations)
    const p = await t.service.propose({ key: KEY, feedback: FEEDBACK, patches: [INVENT_PATCH], createdBy: 'assistant' })
    return { p, deviations: t.service.deviations(p) }
  }

  test('有审批但没有展示偏离：拒绝', async () => {
    const t = tempLibrary()
    try {
      const { p, deviations } = await deviating(t)
      assert.ok(deviations.length > 0)
      const before = snapshot(t.root)
      await assert.rejects(t.service.apply(p.id, APPROVAL), /偏离方案原文，审批时必须逐条展示/)
      await assert.rejects(t.service.apply(p.id, { ...APPROVAL, deviations: deviations.slice(1) }), /偏离方案原文/)
      assert.deepEqual(snapshot(t.root), before)
      assert.equal(t.service.get(p.id).status, 'pending')
    } finally { t.cleanup() }
  })

  test('审批证据列出了全部偏离：应用', async () => {
    const t = tempLibrary()
    try {
      const { p, deviations } = await deviating(t)
      const applied = await t.service.apply(p.id, { ...APPROVAL, deviations })
      assert.equal(applied.status, 'applied', applied.error)
      assert.deepEqual(applied.approval.deviations, deviations)
    } finally { t.cleanup() }
  })

  test('不偏离原文的提案：普通审批即可', async () => {
    const t = tempLibrary()
    try {
      t.service.addReviewer(proposalDeviations)
      const p = await t.service.propose({ key: KEY, feedback: FEEDBACK, patches: NO_FAKE_PATCHES, createdBy: 'assistant' })
      assert.deepEqual(t.service.deviations(p), [])
      assert.equal((await t.service.apply(p.id, APPROVAL)).status, 'applied')
    } finally { t.cleanup() }
  })
})
