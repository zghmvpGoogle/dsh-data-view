// Guard 3: score_compute refuses a locked rule (open error issue saying 确认前不得使用, or meta.locked).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { apply as applyGuards, checkScoreCompute, lockedRules, versionsFor } from '../../guards/src/index.ts'
import { fakeContext } from './fake-context.mjs'
import { gz, lockRule, store } from './helpers.mjs'

const RULE = 'score_delivery_on_time_rate'

describe('score_compute 被拦截：锁定的规则', () => {
  test('被 open 的 error 疑点引用、建议写“确认前不得使用”', () => {
    const version = lockRule(gz(), RULE)
    assert.deepEqual(lockedRules(version).map(l => [l.id, l.issueId]), [[RULE, 99]])
    const verdict = checkScoreCompute([version], { rules: [RULE] })
    assert.equal(verdict.ok, false)
    assert.match(verdict.message, /锁定/)
    assert.match(verdict.message, /疑点 #99/)
    assert.match(verdict.message, new RegExp(RULE))
    assert.match(verdict.message, /decision_get/)
    assert.deepEqual(verdict.locked.map(l => l.id), [RULE])
  })

  test('meta.locked 标记', () => {
    const version = gz()
    version.doc.scoringRules.find(r => r.id === RULE).meta.locked = true
    assert.equal(checkScoreCompute([version], { rules: [RULE] }).ok, false)
  })

  test('按指标名、按规则的 item 名也找得到被锁的规则', () => {
    const version = lockRule(gz(), RULE)
    assert.equal(checkScoreCompute([version], { metric: '配送准时率' }).ok, false)
    assert.equal(checkScoreCompute([version], { rules: ['配送准时率'] }).ok, false)
  })

  test('锁定的覆盖规则会拦住它覆盖的计分规则', () => {
    const version = gz()
    const override = version.doc.overrides.find(o => o.targets.includes(RULE)) ?? version.doc.overrides.find(o => o.targets.length)
    lockRule(version, override.id)
    const target = override.targets[0]
    const verdict = checkScoreCompute([version], { rules: [target] })
    assert.equal(verdict.ok, false)
    assert.match(verdict.message, /覆盖规则/)
  })
})

describe('score_compute 放行', () => {
  test('真实库里没有锁定的规则（疑点都已代确认）', () => {
    const versions = versionsFor(store, {})
    assert.equal(versions.length >= 2, true)
    assert.deepEqual(versions.flatMap(lockedRules), [])
    assert.equal(checkScoreCompute(versions, { rules: [RULE] }).ok, true)
  })

  test('锁的是别的规则：不受影响的规则放行', () => {
    const version = lockRule(gz(), 'score_a_rider_order_share')
    assert.equal(checkScoreCompute([version], { rules: [RULE] }).ok, true)
    assert.equal(checkScoreCompute([version], { metric: '配送准时率' }).ok, true)
  })

  test('疑点已解决、是 warning、或建议没有写“确认前不得使用”：不锁', () => {
    assert.deepEqual(lockedRules(lockRule(gz(), RULE, { status: 'resolved' })), [])
    assert.deepEqual(lockedRules(lockRule(gz(), RULE, { severity: 'warning' })), [])
    assert.deepEqual(lockedRules(lockRule(gz(), RULE, { suggestion: '建议向发布方确认。' })), [])
  })

  test('没有说明要算哪条规则的调用无法匹配，放行', () => {
    assert.equal(checkScoreCompute([lockRule(gz(), RULE)], {}).ok, true)
  })
})

describe('接线：ctx.tools.guard 通过 metric_compute 的结果 id 找到规则', () => {
  test('锁定的库里，score_compute(resultId) 被拒绝；没锁的库放行', async () => {
    const entry = store.index()[0]
    const locked = lockRule({ entry, doc: structuredClone(store.doc(entry.versionId)) }, RULE)
    const libraryStore = { ...Object.fromEntries(['index', 'resolveVersion', 'mappings'].map(k => [k, (...a) => store[k](...a)])), doc: () => locked.doc }
    const host = fakeContext({ libraryStore })
    applyGuards(host.ctx)
    // a metric_compute result registers its result id → metric
    await host.postExecute({ name: 'metric_compute', arguments: { metric: '配送准时率' } }, { isError: false, value: { model: { resultId: 'res_1' }, meta: { kind: 'dsa/step', facts: [] } } })
    assert.match(host.guard({ name: 'score_compute', arguments: { resultId: 'res_1' } }), /锁定/)
    assert.equal(host.guard({ name: 'score_compute', arguments: { resultId: 'res_unknown' } }), undefined)

    const open = fakeContext()
    applyGuards(open.ctx)
    await open.postExecute({ name: 'metric_compute', arguments: { metric: '配送准时率' } }, { isError: false, value: { model: { resultId: 'res_1' }, meta: { kind: 'dsa/step', facts: [] } } })
    assert.equal(open.guard({ name: 'score_compute', arguments: { resultId: 'res_1' } }), undefined)
  })
})
