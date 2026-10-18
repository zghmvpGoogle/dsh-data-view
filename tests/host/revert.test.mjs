// Rollback of an applied proposal = a reverse proposal through the same approval, apply and test path.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ALL_CITIES, APPROVAL, DOUBLE_LATE_PATCH, failingTests, passingTests, snapshot, tempLibrary } from './temp-library.mjs'

const KEY = 'ontime-fake-orders'
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const entryOf = t => readJson(join(t.root, 'decisions/2026-10.json')).decisions.find(d => d.key === KEY)
const libOf = (t, city) => readJson(join(t.root, `2026-10/${city}/library.json`))
const formula = (t, city) => libOf(t, city).metrics.find(m => m.id === 'delivery_on_time_rate').formula.ast
const applied = async (t, over = {}) => {
  const p = await t.service.propose({ key: KEY, feedback: '准时率不该再扣虚假单', decision: '迟到单量按两倍计入。', patches: [DOUBLE_LATE_PATCH], ...over })
  const done = await t.service.apply(p.id, APPROVAL)
  assert.equal(done.status, 'applied', done.error)
  return done
}

describe('revert', () => {
  test('only an applied, not yet reverted proposal can be reverted', async () => {
    const t = tempLibrary()
    try {
      const p = await t.service.propose({ key: KEY, feedback: 'x', decision: 'y', patches: [DOUBLE_LATE_PATCH] })
      await assert.rejects(t.service.revert(p.id, 'z'), /pending，只有已应用的提案可以回滚/)
      await assert.rejects(t.service.revert('dp-000000000000', 'z'), /没有提案/)
      t.service.reject(p.id, 'no')
      await assert.rejects(t.service.revert(p.id, 'z'), /rejected/)
    } finally { t.cleanup() }
  })

  test('the reverse proposal restores the decision table entry and the libraries only after it is approved and applied', async () => {
    const t = tempLibrary()
    try {
      const original = { entry: entryOf(t), formulas: Object.fromEntries(ALL_CITIES.map(c => [c, formula(t, c)])) }
      const first = await applied(t)
      assert.notDeepEqual(formula(t, '广州'), original.formulas['广州'])
      const afterFirst = snapshot(t.root)

      const rev = await t.service.revert(first.id, '两倍计入不对')
      assert.equal(rev.status, 'pending')
      assert.equal(rev.reverts, first.id)
      assert.equal(rev.key, KEY)
      assert.match(rev.feedback, new RegExp(`回滚提案 ${first.id}：两倍计入不对`))
      assert.equal(rev.before.decision, '迟到单量按两倍计入。')
      assert.equal(rev.after.decision, original.entry.decision, 'the pre-apply text')
      assert.deepEqual(rev.after.patches, original.entry.patches, 'and the pre-apply patch ops')
      assert.ok(rev.impact.cities.length > 0 && rev.impact.cities.every(c => c.objects.some(o => o.id === 'delivery_on_time_rate')), 'impact shows the formula going back')
      assert.deepEqual(snapshot(t.root), afterFirst, 'creating it writes only its own proposal file')
      await assert.rejects(t.service.revert(first.id, 'again'), /已有待处理的回滚提案/)
      await assert.rejects(t.service.apply(rev.id, undefined), /需要经 dsh 审批/)

      const done = await t.service.apply(rev.id, APPROVAL)
      assert.equal(done.status, 'applied', done.error)
      assert.equal(t.service.get(first.id).revertedBy, rev.id)
      const entry = entryOf(t)
      assert.equal(entry.decision, original.entry.decision)
      assert.equal(entry.rationale, original.entry.rationale)
      assert.deepEqual(entry.patches, original.entry.patches)
      assert.equal(entry.revisions.at(-1).proposal, rev.id)
      assert.equal(entry.revisions.at(-1).revert, first.id, 'recorded in revisions')
      assert.equal(entry.revisions.at(-2).proposal, first.id)
      for (const city of ALL_CITIES) assert.deepEqual(formula(t, city), original.formulas[city], `${city} formula is back`)
      await assert.rejects(t.service.revert(first.id, 'again'), /已被 .* 回滚/)
    } finally { t.cleanup() }
  })

  test('a reverse proposal that fails the tests rolls back like any other, and the original stays applied', async () => {
    let pass = true
    const t = tempLibrary({ runTests: async () => (pass ? passingTests() : failingTests()) })
    try {
      const first = await applied(t)
      const rev = await t.service.revert(first.id, 'x')
      const before = snapshot(t.root)
      pass = false
      const done = await t.service.apply(rev.id, APPROVAL)
      assert.equal(done.status, 'failed')
      assert.equal(done.rollback.verified, true)
      assert.equal(t.service.get(first.id).revertedBy, undefined)
      assert.deepEqual(snapshot(t.root), before)
    } finally { t.cleanup() }
  })

  test('a later change to the same decision must be reverted first', async () => {
    const t = tempLibrary()
    try {
      const first = await applied(t)
      const second = await applied(t, { decision: '迟到单量按三倍计入。', patches: [{ ...DOUBLE_LATE_PATCH, value: { op: 'div', args: [{ op: 'sub', args: [{ ref: 'pushed_delivery_orders' }, { op: 'mul', args: [{ ref: 'late_delivery_orders' }, { const: 3 }] }] }, { ref: 'pushed_delivery_orders' }] } }] })
      await assert.rejects(t.service.revert(first.id, 'x'), /之后又改过了/)
      const rev = await t.service.revert(second.id, 'x')
      assert.equal((await t.service.apply(rev.id, APPROVAL)).status, 'applied')
      assert.equal(entryOf(t).decision, '迟到单量按两倍计入。')
      const rev1 = await t.service.revert(first.id, 'x')
      assert.equal((await t.service.apply(rev1.id, APPROVAL)).status, 'applied')
    } finally { t.cleanup() }
  })

  test('an op the proposal added to a slot that had none is undone with the value the library had', async () => {
    const t = tempLibrary()
    try {
      const patch = { op: 'set', target: 'fake_orders_not_late', path: 'unit', value: 'order-x' }
      const priorUnit = libOf(t, '广州').measures.find(m => m.id === 'fake_orders_not_late').unit
      const first = await applied(t, { decision: '改了单位。', patches: [patch] })
      assert.equal(libOf(t, '广州').measures.find(m => m.id === 'fake_orders_not_late').unit, 'order-x')
      const rev = await t.service.revert(first.id, '单位不改')
      const undo = rev.after.patches.find(p => p.target === 'fake_orders_not_late')
      assert.deepEqual([undo.op, undo.path, undo.value, undo.revertOf], ['set', 'unit', priorUnit, first.id])
      assert.equal((await t.service.apply(rev.id, APPROVAL)).status, 'applied')
      for (const city of ALL_CITIES) assert.equal(libOf(t, city).measures.find(m => m.id === 'fake_orders_not_late').unit, priorUnit, city)
    } finally { t.cleanup() }
  })
})
