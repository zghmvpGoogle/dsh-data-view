// Runtime state outside the data repository (Phase 2.2, review §6.6): with a separate state directory the host's
// writes (confirmations, annotations, reviews, decision proposals, edited mappings) land there, the library root
// stays byte for byte as it was, older files beside the library are still read, every change is in the audit log,
// and scripts/dsa/migrate-state.mjs moves what an older host left in the repository.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { AUDIT_MIGRATIONS, AuditLog } from '../../library-host/src/audit.ts'
import { AnnotationStore } from '../../library-host/src/annotations.ts'
import { ProposalService } from '../../library-host/src/proposals.ts'
import { ReviewStore } from '../../library-host/src/reviews.ts'
import { LibraryStore, resolveStateDir } from '../../library-host/src/store.ts'
import { migrateState } from '../../scripts/dsa/migrate-state.mjs'
import { existsInRepo, listRepoDir, readPath, useStateOverlay, writePath } from '../../tools/src/state.ts'
import { mappingsPathFor } from '../../tools/src/warehouse.ts'
import { GZ, REPO, snapshot, tempLibrary } from './temp-library.mjs'

const KEY = 'duration-2.1km-direction'
const dirs = []
const temp = prefix => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

describe('state directory', () => {
  test('resolveStateDir: explicit, DSA_STATE_DIR, then $DSH_HOME/dsa', () => {
    assert.equal(resolveStateDir('/x/s', {}), '/x/s')
    assert.equal(resolveStateDir('', { DSA_STATE_DIR: '/y/s' }), '/y/s')
    assert.equal(resolveStateDir('', { DSH_HOME: '/h' }), '/h/dsa')
  })

  test('host writes go to the state directory; the library root does not change', () => {
    const t = tempLibrary()
    try {
      const stateDir = temp('dsa-state-')
      const store = new LibraryStore(t.root, { stateDir })
      const before = snapshot(t.root)
      store.confirmDecision('2026-10', KEY, 'owner', 's-1')
      assert.ok(existsSync(join(stateDir, 'decisions/2026-10.confirmations.json')))
      assert.equal(store.decisionReview('2026-10', KEY).state, 'confirmed')
      new AnnotationStore(store).write(GZ, 'delivery_on_time_rate', { field: 'notes', value: '备注', reason: '记一笔' }, 'owner')
      assert.equal(store.annotations(GZ).objects.delivery_on_time_rate.notes, '备注')
      new ReviewStore(store).record(GZ, 'delivery_on_time_rate', { checklist: { direction: true } }, 'owner')
      assert.ok(existsSync(join(stateDir, 'reviews')))
      assert.deepEqual(snapshot(t.root), before, 'the library root is byte for byte the same')
      const audit = store.audit.list()
      assert.deepEqual(audit.map(a => a.action), ['review.record', 'annotation.write', 'decision.confirm'])
      assert.equal(audit[2].target, `decision:2026-10:${KEY}`)
      assert.equal(JSON.parse(audit[2].detail).sessionId, 's-1')
      store.audit.close()
    } finally { t.cleanup() }
  })

  test('files an older host left beside the library are still read, and new writes go to the state directory', () => {
    const t = tempLibrary()
    try {
      const stateDir = temp('dsa-state-')
      writeFileSync(join(t.root, 'decisions/2026-10.confirmations.json'), JSON.stringify({ format: 'dsa-decision-confirmations/1', period: '2026-10', confirmed: { [KEY]: { by: 'old', at: '2026-10-01T00:00:00.000Z' } } }))
      const proposal = { id: 'dp-legacy-1', status: 'pending', period: '2026-10', kind: 'decision', key: KEY, createdAt: '2026-10-02T00:00:00.000Z', createdBy: 'user', feedback: 'x', baseHash: 'h' }
      mkdirSync(join(t.root, 'proposals'), { recursive: true })
      writeFileSync(join(t.root, 'proposals/dp-legacy-1.json'), JSON.stringify(proposal))
      const store = new LibraryStore(t.root, { stateDir })
      assert.equal(store.decisionReview('2026-10', KEY).state, 'confirmed')
      const service = new ProposalService(store, { repoRoot: REPO })
      assert.deepEqual(service.list().map(p => p.id), ['dp-legacy-1'])
      service.reject('dp-legacy-1', '不要')
      assert.equal(JSON.parse(readFileSync(join(t.root, 'proposals/dp-legacy-1.json'), 'utf8')).status, 'pending', 'the old file is not rewritten')
      assert.equal(service.get('dp-legacy-1').status, 'rejected')
      assert.equal(service.list().length, 1)
      assert.equal(store.audit.list({ target: 'proposal:*' })[0].action, 'proposal.rejected')
      store.audit.close()
    } finally { t.cleanup() }
  })

  test('the audit log migrates its schema once and keeps records across opens', () => {
    const file = join(temp('dsa-audit-'), 'dsa.db')
    const a = new AuditLog(file, () => new Date('2026-10-30T00:00:00.000Z'))
    assert.equal(a.version(), AUDIT_MIGRATIONS.length)
    a.record('owner', 'settlement.publish', 'settlement:stl-000000000001', { city: '广州' })
    a.record('', 'decision.confirm', 'decision:2026-10:k')
    a.close()
    const b = new AuditLog(file)
    assert.equal(b.version(), AUDIT_MIGRATIONS.length)
    const all = b.list()
    assert.deepEqual(all.map(r => [r.seq, r.actor, r.action]), [[2, 'owner', 'decision.confirm'], [1, 'owner', 'settlement.publish']])
    assert.deepEqual(JSON.parse(b.list({ target: 'settlement:*' })[0].detail), { city: '广州' })
    assert.equal(b.list({ action: 'decision.confirm', limit: 5 }).length, 1)
    b.close()
  })

  test('the mapping overlay: repository files are written to the state copy and read from it first', () => {
    const repo = temp('dsa-repo-')
    const stateDir = temp('dsa-state-')
    const file = join(repo, 'fixtures/synthetic/mappings.json')
    mkdirSync(join(repo, 'fixtures/synthetic'), { recursive: true })
    writeFileSync(file, '{"mappings":[]}')
    try {
      assert.equal(writePath(file), file, 'off: in place')
      useStateOverlay({ repoRoot: repo, stateDir })
      assert.equal(readPath(file), file, 'no copy yet: the committed file')
      const copy = writePath(file)
      assert.equal(copy, join(stateDir, 'repo/fixtures/synthetic/mappings.json'))
      mkdirSync(join(stateDir, 'repo/fixtures/synthetic'), { recursive: true })
      writeFileSync(copy, '{"mappings":[1]}')
      assert.equal(readPath(file), copy)
      writeFileSync(join(stateDir, 'repo/fixtures/synthetic/mappings-pg-1.json'), '{}')
      assert.deepEqual(listRepoDir(join(repo, 'fixtures/synthetic')).sort(), ['mappings-pg-1.json', 'mappings.json'])
      assert.ok(existsInRepo(join(repo, 'fixtures/synthetic/mappings-pg-1.json')))
      assert.equal(writePath('/elsewhere/m.json'), '/elsewhere/m.json', 'outside the repository: in place')
      assert.equal(readFileSync(file, 'utf8'), '{"mappings":[]}')
    } finally { useStateOverlay(null) }
  })

  test('a mapping file that exists only as the state copy resolves to the repository path, not the working directory', () => {
    const repo = temp('dsa-repo-')
    const stateDir = temp('dsa-state-')
    const rel = 'data/library/mappings/pg-1.json'
    mkdirSync(join(stateDir, 'repo/data/library/mappings'), { recursive: true })
    writeFileSync(join(stateDir, 'repo', rel), '{"mappings":[]}')
    try {
      useStateOverlay({ repoRoot: repo, stateDir })
      const path = mappingsPathFor({ id: 'pg-1', driver: 'postgres' }, { DSA_MAPPINGS: rel }, repo, '')
      assert.equal(path, join(repo, rel))
      assert.equal(readPath(path), join(stateDir, 'repo', rel))
    } finally { useStateOverlay(null) }
  })

  test('migrate-state moves what an older host left in the repository and records it', () => {
    const repo = temp('dsa-repo-')
    const stateDir = temp('dsa-state-')
    const put = (rel, text) => { mkdirSync(join(repo, rel, '..'), { recursive: true }); writeFileSync(join(repo, rel), text) }
    put('data/library/decisions/2026-10.json', '{}')
    put('data/library/decisions/2026-10.confirmations.json', JSON.stringify({ format: 'dsa-decision-confirmations/1', period: '2026-10', confirmed: { a: { by: 'old', at: '2026-10-01' }, b: { by: 'old', at: '2026-10-05' } } }))
    put('data/library/reviews/2026-10/广州.json', '{"objects":{}}')
    put('data/library/proposals/dp-1.json', '{}')
    put('data/library/proposals/lp-1.json', '{}')
    put('data/runs/run-1.json', '{}')
    put('data/settlements/stl-000000000001.json', '{}')
    put('data/library/mappings/pg-1.json', '{"mappings":[]}')
    mkdirSync(join(stateDir, 'decisions'), { recursive: true })
    writeFileSync(join(stateDir, 'decisions/2026-10.confirmations.json'), JSON.stringify({ format: 'dsa-decision-confirmations/1', period: '2026-10', confirmed: { b: { by: 'new', at: '2026-10-03' }, c: { by: 'new', at: '2026-10-04' } } }))

    const dry = migrateState({ repo, state: stateDir, dryRun: true })
    assert.equal(dry.moved.length, 5)
    assert.ok(existsSync(join(repo, 'data/runs/run-1.json')), 'a dry run moves nothing')

    const done = migrateState({ repo, state: stateDir, now: () => new Date('2026-10-30T00:00:00.000Z') })
    assert.deepEqual(done.moved.map(m => m.to).sort(), ['proposals/dp-1.json', 'repo/data/library/mappings/pg-1.json', 'reviews/2026-10/广州.json', 'runs/run-1.json', 'settlements/stl-000000000001.json'])
    assert.equal(done.merged.length, 1)
    assert.ok(!existsSync(join(repo, 'data/runs/run-1.json')))
    assert.ok(existsSync(join(repo, 'data/library/proposals/lp-1.json')), 'library proposals are library history and stay')
    assert.ok(existsSync(join(repo, 'data/library/decisions/2026-10.json')), 'the decision table stays')
    const merged = JSON.parse(readFileSync(join(stateDir, 'decisions/2026-10.confirmations.json'), 'utf8')).confirmed
    assert.deepEqual(Object.keys(merged).sort(), ['a', 'b', 'c'])
    assert.equal(merged.b.by, 'new', 'the earlier confirmation wins')
    const audit = new AuditLog(join(stateDir, 'dsa.db'))
    assert.equal(audit.list({ action: 'state.move' }).length, 5)
    assert.equal(audit.list({ action: 'state.merge' }).length, 1)
    audit.close()
    assert.deepEqual(migrateState({ repo, state: stateDir }).moved, [], 'a second run has nothing left')
  })
})
