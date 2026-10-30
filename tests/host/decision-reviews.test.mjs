// Decision review state (review §6.7): a person's confirmation; else the impact on the synthetic month
// (decisions/<period>.impact.json: high stays pending, medium / low pass); else the confidence (auto at ≥ 0.8).
// Writes only happen on a temporary copy of data/library.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { AUTO_PASS_CONFIDENCE } from '../../library-host/src/store.ts'
import { GZ, REPO, snapshot, tempLibrary } from './temp-library.mjs'

const PERIOD = '2026-10'
/** Pending decisions of the 2026-10 table: the high-impact ones first, then by table order. The other 26 pass. */
// high impact first: the four that move grades or money, then the ones with an alternative the engine cannot compute
const HIGH = [
  'grade-lines-b-only', 'duration-2.1km-direction', 'severe-timeout-80', 'ontime-fake-orders', 'a-rider-share-scoring',
  'safety-stacking', 'approved-adjustment', 'estimate-vs-forecast', 'must-day-numbering', 'a-class-stations',
]
const PENDING = [
  ...HIGH, 'special-day-negative-formula', 'main-effort-target-tier', 'bad-weather-terms',
  'accident-waiver-lines', 'effective-capacity', 'effective-capacity-new-city-stations', 'delivery-complaint-rate',
  'delivery-complaint-rate-no-5.6', 'low-safety-lines',
]
const KEY = 'delivery-complaint-rate'

const read = (root, rel) => readFileSync(join(root, rel))
const citing = store => store.index().filter(entry => (store.doc(entry.versionId)?.validationIssues ?? []).some(i => i.resolution?.decisionKey === KEY))

describe('decision reviews', () => {
  test('2026-10 is 26 auto and 19 pending; high impact is pending whatever its confidence; 广州 provisionalIssues equals issues that cite a pending decision', async () => {
    const t = tempLibrary()
    try {
      const reviews = t.store.decisionReviews(PERIOD)
      assert.equal(reviews.length, 45)
      assert.equal(reviews.filter(r => r.state === 'auto').length, 26)
      assert.equal(reviews.filter(r => r.state === 'pending').length, 19)
      assert.equal(reviews.filter(r => r.state === 'confirmed').length, 0)
      assert.deepEqual(reviews.filter(r => r.state === 'pending').map(r => r.key), PENDING)
      assert.deepEqual(reviews.slice(0, HIGH.length).map(r => r.key), HIGH, 'the queue starts with the largest impact')
      for (const review of reviews) {
        assert.ok(review.impact, `${review.key} has an impact`)
        const level = review.impact.level
        if (level === 'high') assert.equal(review.state, 'pending', review.key)
        else if (level === 'medium' || level === 'low') assert.equal(review.state, 'auto', review.key)
        else assert.equal(review.state === 'auto', typeof review.confidence === 'number' && review.confidence >= AUTO_PASS_CONFIDENCE, review.key)
        assert.equal(review.basis, level === 'high' || level === 'medium' || level === 'low' ? 'impact' : 'confidence', review.key)
        assert.equal(review.by, undefined)
        assert.equal(review.at, undefined)
      }
      const duration = reviews.find(r => r.key === 'duration-2.1km-direction')
      assert.ok(duration.confidence >= AUTO_PASS_CONFIDENCE && duration.state === 'pending', 'confidence 0.9 no longer passes a high-impact decision')
      assert.ok(duration.impact.gradeStations >= 3 && duration.impact.alternatives[0].label.includes('正向'))

      // engine interpretations are not issue decisions: their own state, never pending, and cannot be confirmed
      assert.deepEqual(t.store.decisionReview(PERIOD, 'rank-ties'), { key: 'rank-ties', state: 'engine', confidence: null })
      assert.deepEqual(t.store.pendingKeys(PERIOD, ['rank-ties', KEY]), [KEY])
      assert.throws(() => t.store.confirmDecision(PERIOD, 'rank-ties', 'user'), /没有决策 rank-ties/)

      const pending = new Set(reviews.filter(r => r.state === 'pending').map(r => r.key))
      const gz = t.store.list().find(v => v.versionId === GZ)
      const doc = t.store.doc(GZ)
      const cited = doc.validationIssues.filter(i => pending.has(i.resolution?.decisionKey))
      assert.ok(cited.length > 0 && cited.length < doc.validationIssues.length)
      assert.equal(gz.counts.provisionalIssues, cited.length)
      assert.equal(gz.provisional, true)
      assert.ok(cited.every(i => i.resolution.provisional === true && i.resolution.review.state === 'pending'))
      const settled = doc.validationIssues.filter(i => i.resolution && !pending.has(i.resolution.decisionKey))
      assert.ok(settled.length > 0)
      assert.ok(settled.every(i => i.resolution.provisional === false && i.resolution.review.state === 'auto'))
      // without an impact file the confidence decides, as before
      const { rmSync } = await import('node:fs')
      rmSync(join(t.root, `decisions/${PERIOD}.impact.json`))
      t.store.invalidate()
      assert.equal(t.store.decisionReview(PERIOD, 'duration-2.1km-direction').state, 'auto')
    } finally { t.cleanup() }
  })

  test('confirmDecision records who and when, is idempotent, and clears provisional only in cities that cite the decision', () => {
    const t = tempLibrary()
    try {
      const at = '2026-10-26T03:04:05.000Z'
      const confidence = t.store.decisions(PERIOD).decisions.find(d => d.key === KEY).confidence
      assert.ok(confidence < AUTO_PASS_CONFIDENCE)
      const cities = citing(t.store)
      assert.ok(cities.length >= 2)
      assert.ok(cities.some(e => e.versionId === GZ))
      assert.ok(!cities.some(e => e.scope.values.includes('宁波')))
      const beforeDoc = t.store.doc(GZ)
      assert.equal(t.store.doc(GZ), beforeDoc, 'same inputs return the cached document')
      const libs = t.store.index().map(e => `${e.dir}/library.json`)
      const beforeLibs = new Map(libs.map(rel => [rel, read(t.root, rel)]))
      const beforeTable = read(t.root, `decisions/${PERIOD}.json`)
      const before = snapshot(t.root)

      const review = t.store.confirmDecision(PERIOD, KEY, 'reviewer', 'sess-1', new Date(at))
      const { impact, ...rest } = review
      assert.deepEqual(rest, { key: KEY, state: 'confirmed', confidence, by: 'reviewer', at, basis: 'person' })
      assert.equal(impact.level, 'untested', 'the impact stays on a confirmed decision')
      const file = JSON.parse(read(t.root, `decisions/${PERIOD}.confirmations.json`).toString('utf8'))
      assert.equal(file.format, 'dsa-decision-confirmations/1')
      assert.equal(file.period, PERIOD)
      assert.deepEqual(file.confirmed[KEY], { by: 'reviewer', at, sessionId: 'sess-1' })

      for (const rel of libs) assert.ok(read(t.root, rel).equals(beforeLibs.get(rel)), `${rel} bytes changed`)
      assert.ok(read(t.root, `decisions/${PERIOD}.json`).equals(beforeTable))
      const after = snapshot(t.root)
      const changed = Object.keys(after).filter(k => after[k] !== before[k])
      assert.deepEqual(changed, [`decisions/${PERIOD}.confirmations.json`])

      const afterDoc = t.store.doc(GZ)
      assert.notEqual(afterDoc, beforeDoc, 'a confirmation invalidates the reviewed document')
      assert.equal(t.store.doc(GZ), afterDoc)
      for (const entry of cities) {
        const issues = t.store.doc(entry.versionId).validationIssues.filter(i => i.resolution?.decisionKey === KEY)
        assert.ok(issues.length >= 1, entry.versionId)
        for (const issue of issues) {
          assert.equal(issue.resolution.provisional, false)
          assert.equal(issue.resolution.review.state, 'confirmed')
          assert.equal(issue.resolution.review.by, 'reviewer')
          assert.equal(issue.resolution.review.at, at)
        }
      }
      const ningbo = t.store.resolveVersion('宁波')
      const other = t.store.doc(ningbo.versionId).validationIssues.find(i => i.resolution?.decisionKey === 'delivery-complaint-rate-no-5.6')
      assert.equal(other.resolution.provisional, true, 'a different pending decision stays 代确认')
      assert.equal(t.store.doc(GZ).scheme.confirmation.provisional, true, '广州 still has other pending issues')

      const again = t.store.confirmDecision(PERIOD, KEY, 'someone-else', 'sess-2', new Date('2026-10-26T09:00:00.000Z'))
      assert.equal(again.at, at)
      assert.equal(again.by, 'reviewer')
      assert.equal(again.state, 'confirmed')
      assert.equal(JSON.parse(read(t.root, `decisions/${PERIOD}.confirmations.json`).toString('utf8')).confirmed[KEY].at, at)

      assert.throws(() => t.store.confirmDecision(PERIOD, 'no-such-decision', 'x'), /决策表 2026-10 里没有决策 no-such-decision/)
      assert.throws(() => t.store.confirmDecision('1999-01', KEY, 'x'), /没有 1999-01 的决策表/)
      assert.throws(() => t.store.confirmDecision('../index', KEY, 'x'), /期间不合法/)
    } finally { t.cleanup() }
  })

  test('after every pending decision is confirmed, the scheme and the list are no longer provisional', () => {
    const t = tempLibrary()
    try {
      const now = new Date('2026-10-26T04:00:00.000Z')
      for (const key of PENDING) t.store.confirmDecision(PERIOD, key, 'reviewer', undefined, now)
      const list = t.store.list()
      assert.equal(list.length, 10)
      for (const entry of list) {
        const doc = t.store.doc(entry.versionId)
        assert.equal(doc.scheme.confirmation.provisional, false, entry.versionId)
        assert.equal(entry.provisional, false, entry.versionId)
        assert.equal(entry.counts.provisionalIssues, 0, entry.versionId)
        assert.ok(doc.validationIssues.every(i => i.resolution?.provisional !== true))
      }
      assert.ok(t.store.decisionReviews(PERIOD).every(r => r.state === 'confirmed' || r.state === 'auto'))
      assert.equal(t.store.decisionReviews(PERIOD).filter(r => r.state === 'confirmed').length, PENDING.length)
    } finally { t.cleanup() }
  })
})

/**
 * Compiled host bundle. The service source uses decorators, which node cannot load as raw TypeScript.
 * Built by scripts/dsh/setup-host.sh into $DSH_DIR (default ../deepseek-harness). CI has no host build,
 * so the Remote test skips there; DSA_REQUIRE_HOST=1 turns the skip into a failure.
 */
function compiledHost() {
  const dsh = process.env.DSH_DIR || join(REPO, '../deepseek-harness')
  const candidates = [
    join(REPO, 'library-host/lib/index.js'),
    join(dsh, 'packages/dsa/library-host/lib/index.js'),
  ]
  return candidates.find(path => existsSync(path)) ?? null
}

describe('LibraryHost Remote decisionReviews / confirmDecision', () => {
  test('the Remote methods review and confirm on a temporary library, and unknown keys fail as bad requests', async it => {
    const lib = compiledHost()
    if (!lib) {
      const reason = '找不到已编译的 library-host（先跑 scripts/dsh/setup-host.sh --skip-core）'
      if (process.env.DSA_REQUIRE_HOST === '1') assert.fail(reason)
      it.skip(reason)
      return
    }
    const hostMod = await import(pathToFileURL(lib).href)
    assert.equal(hostMod.AUTO_PASS_CONFIDENCE, AUTO_PASS_CONFIDENCE)
    const { Context } = await import(pathToFileURL(join(dirname(lib), '../node_modules/@deepseek-ai/cordis/lib/index.js')).href)
    const t = tempLibrary()
    const ctx = new Context()
    const fiber = ctx.plugin(hostMod.default, { libraryRoot: t.root, stateDir: t.root, watch: false, repoRoot: REPO, runsRoot: join(t.dir, 'data/runs') })
    await fiber
    try {
      const host = ctx.dsaLibrary
      const reviews = await host.decisionReviews(PERIOD)
      assert.deepEqual(reviews, t.store.decisionReviews(PERIOD))
      assert.equal(reviews.filter(r => r.state === 'auto').length, 26)
      assert.equal(reviews.filter(r => r.state === 'pending').length, 19)

      const confirmed = await host.confirmDecision(PERIOD, KEY)
      assert.equal(confirmed.state, 'confirmed')
      assert.equal(confirmed.by, 'user', 'no dsh principal on a direct call: the actor is user')
      assert.equal(confirmed.key, KEY)
      assert.equal(typeof confirmed.at, 'string')
      const file = JSON.parse(read(t.root, `decisions/${PERIOD}.confirmations.json`).toString('utf8'))
      assert.equal(file.format, 'dsa-decision-confirmations/1')
      assert.deepEqual(file.confirmed[KEY], { by: 'user', at: confirmed.at })
      for (const entry of citing(host.store)) {
        const issues = host.store.doc(entry.versionId).validationIssues.filter(i => i.resolution?.decisionKey === KEY)
        assert.ok(issues.every(i => i.resolution.provisional === false && i.resolution.review.state === 'confirmed' && i.resolution.review.by === 'user'))
      }
      const again = await host.confirmDecision(PERIOD, KEY)
      assert.equal(again.at, confirmed.at)
      assert.equal(again.by, 'user')

      await assert.rejects(() => host.confirmDecision(PERIOD, 'no-such-decision'), err => {
        assert.equal(err.isDSHRemoteError, true)
        assert.equal(err.code, 'gateway/bad-request')
        assert.match(err.message, /没有决策 no-such-decision/)
        return true
      })
      await assert.rejects(() => host.confirmDecision('1999-01', KEY), err => {
        assert.equal(err.code, 'gateway/bad-request')
        assert.match(err.message, /没有 1999-01 的决策表/)
        return true
      })
    } finally {
      fiber.dispose?.()
      t.cleanup()
    }
  })
})
