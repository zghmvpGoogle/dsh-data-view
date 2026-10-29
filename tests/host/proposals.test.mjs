// Decision-change proposals: validation by dry run, impact, apply with approval, rollback, concurrency.
// Every test works on a temporary copy of data/library; the repository's own libraries and decision table are never written.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { libraryTestRunner, LIBRARY_TESTS, mergePatches, testRunner } from '../../library-host/src/proposals.ts'
import { ALL_CITIES, ALL_VERSIONS, APPROVAL, DOUBLE_LATE_DISPLAY, DOUBLE_LATE_PATCH, GZ, REPO, failingTests, passingTests, snapshot, tempLibrary } from './temp-library.mjs'

const KEY = 'ontime-fake-orders'
const FEEDBACK = '准时率不该再扣虚假单：虚假单本来就不算超时，分子里再减一次是重复惩罚'
// The proposals below must hold whether or not the demo proposal (no fake-orders term) has been applied to the committed
// library, so they change the on-time rate to something else: late orders counted twice.
const propose = (service, over = {}) => service.propose({ key: KEY, feedback: FEEDBACK, decision: '迟到单量按两倍计入。', patches: [DOUBLE_LATE_PATCH], ...over })
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

describe('propose · validation', () => {
  test('a patch op that is malformed or targets a missing object is rejected, and nothing is saved', async () => {
    const t = tempLibrary()
    try {
      await assert.rejects(propose(t.service, { patches: [{ op: 'set', path: 'formula.ast', value: 1 }] }), /修改操作 #1 不合格：set 缺少 target/)
      await assert.rejects(propose(t.service, { patches: [{ op: 'explode', target: 'x', path: 'y' }] }), /未知的修改类型：explode/)
      await assert.rejects(propose(t.service, { patches: [{ op: 'set', target: 'no_such_metric', path: 'formula.ast', value: {} }] }), /对象 no_such_metric 不存在/)
      await assert.rejects(propose(t.service, { patches: [{ op: 'set', target: 'delivery_on_time_rate', path: 'a.b[name=zzz].c', value: 1 }] }), /找不到 a\.b/)
      // a formula that points at a measure that does not exist breaks the library
      const broken = { op: 'set', target: 'delivery_on_time_rate', path: 'formula.ast', value: { op: 'div', args: [{ ref: 'ghost_measure' }, { ref: 'pushed_delivery_orders' }] } }
      await assert.rejects(propose(t.service, { patches: [broken] }), /引用了不存在的 ghost_measure/)
      assert.deepEqual(t.service.list(), [])
    } finally { t.cleanup() }
  })

  test('unknown key, missing feedback, empty change, and patches on an interpretation are refused', async () => {
    const t = tempLibrary()
    try {
      await assert.rejects(propose(t.service, { key: 'no-such-decision' }), /没有 key 为“no-such-decision”/)
      await assert.rejects(propose(t.service, { feedback: '  ' }), /缺少用户反馈/)
      await assert.rejects(t.service.propose({ key: KEY, feedback: FEEDBACK }), /没有给出任何修改/)
      await assert.rejects(t.service.propose({ key: 'rank-ties', feedback: 'x', patches: [DOUBLE_LATE_PATCH] }), /不改库，不能带修改操作/)
      await assert.rejects(t.service.propose({ key: KEY, feedback: 'x', period: '1999-01', decision: 'y' }), /没有 1999-01 的决策表/)
    } finally { t.cleanup() }
  })
})

describe('propose · impact', () => {
  test('objects per city, resolved issue and engine before/after are computed; the real library is untouched', async () => {
    const t = tempLibrary()
    try {
      const before = snapshot(t.root)
      const p = await propose(t.service)
      assert.match(p.id, /^dp-[0-9a-f]{12}$/)
      assert.equal(p.status, 'pending')
      assert.equal(p.kind, 'decision')
      assert.equal(p.feedback, FEEDBACK)
      assert.equal(p.before.patches.length, 3)
      assert.equal(p.after.patches.length, 3, 'same-slot ops replace, the others are kept')
      assert.deepEqual(p.after.patches.find(op => op.path === 'formula.ast'), DOUBLE_LATE_PATCH)
      assert.deepEqual(p.after.patches.find(op => op.path === 'dependencies'), p.before.patches.find(op => op.path === 'dependencies'))
      assert.deepEqual(p.validation, { ok: true, errors: [], warnings: p.validation.warnings })
      assert.deepEqual(p.impact.cities.map(c => c.versionId), ALL_VERSIONS, 'every library of the index is dry-run')
      for (const city of p.impact.cities) {
        assert.deepEqual(city.issues, [{ id: 11, decisionKey: KEY }])
        const metric = city.objects.find(o => o.id === 'delivery_on_time_rate')
        assert.equal(metric.kind, 'metric')
        assert.deepEqual(metric.fields.map(f => f.field).sort(), ['formula.ast', 'formula.display'])
        assert.equal(metric.fields.find(f => f.field === 'formula.display').after, DOUBLE_LATE_DISPLAY)
      }
      assert.deepEqual(p.impact.engine.map(e => [e.versionId, e.stations]), ALL_VERSIONS.map(v => [v, 20]))
      assert.ok(p.impact.engine.every(e => e.afterDigest.length === 16 && !e.error))
      assert.equal(p.impact.sample, 'engine/fixtures/sample-city.json')
      assert.ok(p.impact.testFiles.includes('tests/engine/metrics.test.mjs'), 'tests that spell out the key are listed')
      assert.deepEqual(snapshot(t.root), before, 'a proposal only writes its own file under proposals/')
      assert.deepEqual(t.service.get(p.id), p)
      assert.equal(readJson(join(t.root, 'proposals', `${p.id}.json`)).id, p.id)
    } finally { t.cleanup() }
  })

  test('engine diff lists the stations whose total, grade or payout move', async () => {
    const t = tempLibrary()
    try {
      const p = await propose(t.service)
      const gz = p.impact.engine.find(e => e.versionId === GZ)
      assert.ok(gz.changed > 0 && gz.rows.length === gz.changed)
      const row = gz.rows[0]
      assert.ok(row.total[1] < row.total[0], 'more late orders lower the total')
      assert.ok(gz.rows.every(r => r.name && r.total[0] !== r.total[1] || r.grade[0] !== r.grade[1] || r.net[0] !== r.net[1]))
      assert.ok(!p.validation.warnings.some(w => w.includes('广州') && w.includes('都没有变化')))
    } finally { t.cleanup() }
  })

  test('a change the sample city does not feel is said so in a warning', async () => {
    const t = tempLibrary()
    try {
      // the sample city has no fake orders: whatever the current formula, the table's own patches change nothing there
      const p = await t.service.propose({ key: KEY, feedback: 'x', decision: '仅改文字。', patches: [{ op: 'set', target: 'fake_orders_not_late', path: 'unit', value: 'order' }] })
      assert.ok(p.validation.warnings.some(w => w.includes('都没有变化')) || p.impact.engine.every(e => e.changed === 0))
    } finally { t.cleanup() }
  })

  test('the same change gives the same proposal; a different one gets its own id', async () => {
    const t = tempLibrary()
    try {
      const a = await propose(t.service), b = await propose(t.service)
      assert.equal(a.id, b.id)
      assert.equal(t.service.list().length, 1)
      const c = await propose(t.service, { decision: '另一种写法。' })
      assert.notEqual(c.id, a.id)
      assert.equal(t.service.list().length, 2)
    } finally { t.cleanup() }
  })

  test('without patch ops a decision change is needs-patch; completing it with ops makes it pending under the same id', async () => {
    const t = tempLibrary()
    try {
      const open = await t.service.propose({ key: KEY, feedback: FEEDBACK, decision: '不再扣虚假单。' })
      assert.equal(open.status, 'needs-patch')
      assert.equal(open.after.decision, '不再扣虚假单。')
      await assert.rejects(t.service.apply(open.id, APPROVAL), /needs-patch/)
      const done = await t.service.propose({ key: KEY, feedback: '补充：只改公式', proposalId: open.id, patches: [DOUBLE_LATE_PATCH] })
      assert.equal(done.id, open.id)
      assert.equal(done.status, 'pending')
      assert.equal(done.after.decision, '不再扣虚假单。', 'the text of the first call is kept')
      assert.match(done.feedback, /准时率不该再扣虚假单[\s\S]*补充：只改公式/)
      assert.deepEqual(done.after.patches.find(op => op.path === 'formula.ast'), DOUBLE_LATE_PATCH)
      assert.equal(t.service.list().length, 1)
    } finally { t.cleanup() }
  })

  test('an objection from the page without any proposed change is kept as needs-patch', async () => {
    const t = tempLibrary()
    try {
      const p = await t.service.propose({ key: KEY, feedback: FEEDBACK, createdBy: 'user', issueId: 11 })
      assert.equal(p.status, 'needs-patch')
      assert.equal(p.createdBy, 'user')
      assert.equal(p.issueId, 11)
      assert.deepEqual(p.after, p.before)
    } finally { t.cleanup() }
  })

  test('an engine interpretation takes text only, is pending, and says it does not change the libraries', async () => {
    const t = tempLibrary()
    try {
      const p = await t.service.propose({ key: 'rank-ties', feedback: '并列时应按单量排', decision: '并列时按单量大的靠前。' })
      assert.equal(p.kind, 'interpretation')
      assert.equal(p.status, 'pending')
      assert.equal(p.after.patches, undefined)
      assert.ok(p.validation.warnings.some(w => w.includes('引擎执行口径')))
      assert.ok(p.impact.cities.every(c => c.objects.length === 0))
    } finally { t.cleanup() }
  })

  test('mergePatches replaces an op on the same target and path, keeps the rest, appends new ops', () => {
    const merged = mergePatches(
      [{ op: 'addObject', value: { id: 'm1' } }, { op: 'set', target: 'a', path: 'x', value: 1 }, { op: 'set', target: 'a', path: 'y', value: 2 }],
      [{ op: 'append', target: 'a', path: 'x', value: 'z' }, { op: 'set', target: 'b', path: 'x', value: 3 }, { op: 'addObject', value: { id: 'm1', name: 'new' } }],
    )
    assert.deepEqual(merged, [{ op: 'addObject', value: { id: 'm1', name: 'new' } }, { op: 'append', target: 'a', path: 'x', value: 'z' }, { op: 'set', target: 'a', path: 'y', value: 2 }, { op: 'set', target: 'b', path: 'x', value: 3 }])
  })
})

describe('apply', () => {
  test('without dsh approval nothing is applied', async () => {
    const t = tempLibrary()
    try {
      const p = await propose(t.service)
      const before = snapshot(t.root)
      await assert.rejects(t.service.apply(p.id, undefined), /需要经 dsh 审批/)
      await assert.rejects(t.service.apply(p.id, { ...APPROVAL, outcome: 'rejected' }), /需要经 dsh 审批/)
      assert.deepEqual(snapshot(t.root), before)
      assert.equal(t.service.get(p.id).status, 'pending')
    } finally { t.cleanup() }
  })

  test('success: decision table and every library change, the proposal id is in every change log reason, tests ran', async () => {
    const calls = []
    const t = tempLibrary({ runTests: async (root, ms) => { calls.push([root, ms]); return passingTests() } })
    try {
      const p = await propose(t.service)
      const tableBefore = readJson(join(t.root, 'decisions/2026-10.json'))
      const logBefore = Object.fromEntries(ALL_CITIES.map(city => [city, readJson(join(t.root, `2026-10/${city}/library.json`)).changeLog.length]))
      const done = await t.service.apply(p.id, APPROVAL)
      assert.equal(done.status, 'applied', done.error)
      assert.deepEqual(done.approval, APPROVAL)
      assert.equal(calls.length, 1)
      assert.ok(calls[0][0].endsWith('dsh-data-view') || calls[0][0].length > 0)
      assert.deepEqual(done.result.tests, { pass: 7, fail: 0, durationMs: 3 })
      assert.deepEqual(done.result.engine.map(e => e.stations), ALL_VERSIONS.map(() => 20))

      const table = readJson(join(t.root, 'decisions/2026-10.json'))
      const entry = table.decisions.find(d => d.key === KEY)
      assert.equal(entry.decision, '迟到单量按两倍计入。')
      // the table may already carry revisions from earlier applies (the demo's), the new one is appended
      const revisionsBefore = tableBefore.decisions.find(d => d.key === KEY).revisions?.length ?? 0
      assert.equal(entry.revisions.length, revisionsBefore + 1)
      assert.equal(entry.revisions.at(-1).proposal, p.id)
      assert.equal(entry.revisions.at(-1).before.decision, tableBefore.decisions.find(d => d.key === KEY).decision)
      assert.deepEqual(table.decisions.filter(d => d.key !== KEY), tableBefore.decisions.filter(d => d.key !== KEY), 'other decisions are untouched')

      for (const city of ALL_CITIES) {
        const lib = readJson(join(t.root, `2026-10/${city}/library.json`))
        const metric = lib.metrics.find(m => m.id === 'delivery_on_time_rate')
        assert.equal(metric.formula.display, DOUBLE_LATE_DISPLAY)
        assert.deepEqual(metric.formula.ast, DOUBLE_LATE_PATCH.value)
        assert.equal(lib.validationIssues.find(i => i.id === 11).resolution.decision, '迟到单量按两倍计入。')
        const added = lib.changeLog.slice(logBefore[city])
        assert.ok(added.length >= 3)
        assert.ok(added.every(c => c.reason.includes(`提案 ${p.id}`)), 'every entry names the proposal')
        assert.ok(added.some(c => c.target === 'delivery_on_time_rate' && c.field === 'formula.ast'))
      }
      // the store sees the new content without a restart
      assert.equal(t.store.doc(GZ).metrics.find(m => m.id === 'delivery_on_time_rate').formula.display, DOUBLE_LATE_DISPLAY)
      // applying the table again changes nothing: the flow and apply-decisions.mjs agree
      const again = await (await t.service.pipeline()).applyDecisions({ lib: readJson(join(t.root, '2026-10/广州/library.json')), table, period: '2026-10' })
      assert.equal(again.newChanges, 0)
    } finally { t.cleanup() }
  })

  test('failing tests restore the decision table and every library byte for byte and mark the proposal failed', async () => {
    const t = tempLibrary({ runTests: failingTests })
    try {
      const p = await propose(t.service)
      const before = snapshot(t.root)
      const displayBefore = t.store.doc(GZ).metrics.find(m => m.id === 'delivery_on_time_rate').formula.display
      const done = await t.service.apply(p.id, APPROVAL)
      assert.equal(done.status, 'failed')
      assert.match(done.error, /库校验（tests\/library\/\*\.test\.mjs）未通过：1 项失败/)
      assert.match(done.testTail, /pinned old behaviour/)
      assert.deepEqual(done.rollback, { files: 1 + ALL_VERSIONS.length, verified: true }, 'the decision table and every library')
      assert.deepEqual(snapshot(t.root), before, 'all files identical to before')
      assert.equal(t.store.doc(GZ).metrics.find(m => m.id === 'delivery_on_time_rate').formula.display, displayBefore, 'the store reads the restored library')
      assert.equal(t.service.get(p.id).status, 'failed')
      await assert.rejects(t.service.apply(p.id, APPROVAL), /只有 pending 的提案可以应用/)
    } finally { t.cleanup() }
  })

  test('an error thrown while running the tests rolls back too', async () => {
    const t = tempLibrary({ runTests: async () => { throw new Error('spawn failed') } })
    try {
      const p = await propose(t.service)
      const before = snapshot(t.root)
      const done = await t.service.apply(p.id, APPROVAL)
      assert.equal(done.status, 'failed')
      assert.equal(done.error, 'spawn failed')
      assert.equal(done.rollback.verified, true)
      assert.deepEqual(snapshot(t.root), before)
    } finally { t.cleanup() }
  })

  test('a library that cannot take the decision table rolls back what was already written', async () => {
    const t = tempLibrary()
    try {
      const p = await propose(t.service)
      // After the proposal was made, the second library loses the issue the decision matches: its apply fails after the first library was written.
      const file = join(t.root, '2026-10/深圳/library.json')
      const lib = readJson(file)
      lib.validationIssues = lib.validationIssues.filter(i => i.id !== 11)
      writeFileSync(file, `${JSON.stringify(lib, null, 2)}\n`)
      t.store.invalidate()
      const before = snapshot(t.root)
      const done = await t.service.apply(p.id, APPROVAL)
      assert.equal(done.status, 'failed')
      assert.match(done.error, /深圳 应用决策表失败/)
      assert.equal(done.rollback.verified, true)
      assert.deepEqual(snapshot(t.root), before)
    } finally { t.cleanup() }
  })

  test('only one apply runs at a time', async () => {
    let release
    const gate = new Promise(resolve => { release = resolve })
    const t = tempLibrary({ runTests: async () => { await gate; return passingTests() } })
    try {
      const a = await propose(t.service)
      const b = await propose(t.service, { decision: '另一种写法。' })
      const first = t.service.apply(a.id, APPROVAL)
      await new Promise(resolve => setTimeout(resolve, 150))
      await assert.rejects(t.service.apply(b.id, APPROVAL), new RegExp(`已有提案 ${a.id} 正在应用`))
      assert.throws(() => t.service.reject(a.id, 'x'), /正在应用/)
      release()
      assert.equal((await first).status, 'applied')
      // the second proposal was computed against the entry as it was: after the first applied it is stale
      const stale = await t.service.apply(b.id, APPROVAL)
      assert.equal(stale.status, 'failed')
      assert.match(stale.error, /提案已过期/)
      assert.equal(stale.rollback, undefined, 'nothing had been written')
    } finally { t.cleanup() }
  })

  test('a decision changed behind the proposal makes it stale and writes nothing', async () => {
    const t = tempLibrary()
    try {
      const p = await propose(t.service)
      const file = join(t.root, 'decisions/2026-10.json')
      const table = readJson(file)
      table.decisions.find(d => d.key === KEY).rationale += '（手改）'
      writeFileSync(file, `${JSON.stringify(table, null, 2)}\n`)
      t.store.invalidate()
      const before = snapshot(t.root)
      const done = await t.service.apply(p.id, APPROVAL)
      assert.equal(done.status, 'failed')
      assert.match(done.error, /提案已过期/)
      assert.deepEqual(snapshot(t.root), before)
    } finally { t.cleanup() }
  })
})

describe('reject', () => {
  test('a pending proposal is rejected with a reason and can no longer be applied; applied ones cannot be rejected', async () => {
    const t = tempLibrary()
    try {
      const p = await propose(t.service)
      const before = snapshot(t.root)
      const r = t.service.reject(p.id, '业务确认仍按原口径')
      assert.equal(r.status, 'rejected')
      assert.equal(r.rejection.reason, '业务确认仍按原口径')
      assert.deepEqual(snapshot(t.root), before)
      await assert.rejects(t.service.apply(p.id, APPROVAL), /只有 pending 的提案可以应用/)
      assert.throws(() => t.service.reject(p.id, 'again'), /已是 rejected/)
      assert.throws(() => t.service.reject('dp-nothing', 'x'), /没有提案/)
      const q = await propose(t.service, { decision: '另一种写法。' })
      assert.equal((await t.service.apply(q.id, APPROVAL)).status, 'applied')
      assert.throws(() => t.service.reject(q.id, 'late'), /已是 applied/)
    } finally { t.cleanup() }
  })
})

describe('test runners', () => {
  const nodeTestRunner = testRunner(['tests/*.test.mjs'])
  const project = files => {
    const dir = mkdtempSync(join(tmpdir(), 'dsa-runner-'))
    mkdirSync(join(dir, 'tests'))
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, 'tests', name), body)
    return dir
  }

  test('reports pass and fail counts from the repository root', async () => {
    const ok = project({ 'a.test.mjs': "import {test} from 'node:test'; test('a', () => {})" })
    const bad = project({ 'a.test.mjs': "import {test} from 'node:test'; import assert from 'node:assert/strict'; test('boom', () => { assert.equal(1, 2) })" })
    try {
      const good = await nodeTestRunner(ok, 20_000)
      assert.deepEqual([good.ok, good.pass, good.fail], [true, 1, 0])
      const failed = await nodeTestRunner(bad, 20_000)
      assert.deepEqual([failed.ok, failed.pass, failed.fail], [false, 0, 1])
      assert.match(failed.tail, /not ok 1 - boom/)
    } finally { rmSync(ok, { recursive: true, force: true }); rmSync(bad, { recursive: true, force: true }) }
  })

  test('a run whose globs match no file (a repository without the checks) does not pass', async () => {
    const empty = project({})
    try {
      const run = await nodeTestRunner(empty, 20_000)
      assert.equal(run.ok, false)
    } finally { rmSync(empty, { recursive: true, force: true }) }
  })

  test('the default gate is the library checks, and they pass on the committed library', async () => {
    assert.deepEqual(LIBRARY_TESTS, ['tests/library/*.test.mjs'])
    const run = await libraryTestRunner(REPO, 120_000)
    assert.equal(run.ok, true, run.tail)
    assert.ok(run.pass > 100 && run.durationMs < 60_000, `${run.pass} 项，${run.durationMs} ms`)
  })

  test('a run that does not finish in time is killed and reported as failed', async () => {
    const slow = project({ 'a.test.mjs': "import {test} from 'node:test'; test('slow', async () => { await new Promise(r => setTimeout(r, 30000)) })" })
    try {
      const run = await nodeTestRunner(slow, 700)
      assert.equal(run.ok, false)
      assert.match(run.tail, /未结束，已终止/)
    } finally { rmSync(slow, { recursive: true, force: true }) }
  })
})
