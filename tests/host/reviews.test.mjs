// Review ladder: checklist and evidence recorded in data/library/reviews, never in library.json.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ReviewStore, REVIEW_CHECKLIST } from '../../library-host/src/reviews.ts'
import { GZ, snapshot, tempLibrary } from './temp-library.mjs'

const RULE = 'score_delivery_on_time_rate'
const ALL = Object.fromEntries(REVIEW_CHECKLIST.map(c => [c.key, true]))
const file = t => join(t.root, 'reviews/2026-10/广州.json')

function setup() {
  const t = tempLibrary()
  const reviews = new ReviewStore(t.store, { now: () => new Date('2026-10-18T08:00:00.000Z') })
  return { ...t, reviews }
}

describe('reviews', () => {
  test('nothing reviewed: an empty file in memory, no file on disk, unknown version is null', () => {
    const t = setup()
    try {
      assert.deepEqual(t.reviews.read(GZ), { format: 'dsa-library-review/1', versionId: GZ, objects: {} })
      assert.equal(t.reviews.read('nope'), null)
      assert.equal(existsSync(file(t)), false)
    } finally { t.cleanup() }
  })

  test('the ladder goes up one step at a time with ticks and evidence, and is written to reviews/<period>/<city>.json only', () => {
    const t = setup()
    try {
      const before = snapshot(t.root)
      // ticks alone are saved as a draft and keep the object extracted
      let r = t.reviews.record(GZ, RULE, { checklist: { direction: true } }, 'owner')
      assert.equal(r.step, 'extracted')
      assert.equal(r.checklist.direction, true)
      assert.equal(r.checklist.anchors, false)
      assert.throws(() => t.reviews.record(GZ, RULE, { step: 'source-checked', evidence: ['b47 原文'] }, 'owner'), /未勾选项：锚点与原文表格一致/)
      assert.throws(() => t.reviews.record(GZ, RULE, { step: 'source-checked', checklist: ALL }, 'owner'), /需要附上证据/)
      assert.throws(() => t.reviews.record(GZ, RULE, { step: 'verified', checklist: ALL, evidence: ['x'] }, 'owner'), /要逐级推进/)
      r = t.reviews.record(GZ, RULE, { step: 'source-checked', checklist: ALL, evidence: ['4.1 配送准时率 b47', '  ', 'https://example.test/doc'], note: '对过原文' , sessionId: 's1'}, 'owner')
      assert.equal(r.step, 'source-checked')
      const last = r.history.at(-1)
      assert.deepEqual([last.by, last.sessionId, last.at, last.note], ['owner', 's1', '2026-10-18T08:00:00.000Z', '对过原文'])
      assert.deepEqual(last.evidence, ['4.1 配送准时率 b47', 'https://example.test/doc'], 'blank evidence is dropped')
      r = t.reviews.record(GZ, RULE, { step: 'verified', evidence: ['原文用例 3/3 通过'] }, 'owner')
      assert.equal(r.step, 'verified')
      assert.equal(r.history.length, 3)

      const stored = JSON.parse(readFileSync(file(t), 'utf8'))
      assert.equal(stored.versionId, GZ)
      assert.equal(stored.objects[RULE].step, 'verified')
      assert.deepEqual(t.reviews.read(GZ).objects[RULE], stored.objects[RULE])
      const after = snapshot(t.root)
      const changed = Object.keys(after).filter(k => after[k] !== before[k])
      assert.deepEqual(changed, ['reviews/2026-10/广州.json'], 'library.json and the decision table are untouched')
    } finally { t.cleanup() }
  })

  test('stepping back needs a reason; unknown object, step or checklist key are refused; publishing needs every issue resolved', () => {
    const t = setup()
    try {
      t.reviews.record(GZ, RULE, { step: 'source-checked', checklist: ALL, evidence: ['x'] }, 'owner')
      assert.throws(() => t.reviews.record(GZ, RULE, { step: 'extracted' }, 'owner'), /需要写明原因/)
      const back = t.reviews.record(GZ, RULE, { step: 'extracted', note: '原文有更新' }, 'owner')
      assert.equal(back.step, 'extracted')
      assert.equal(back.history.at(-1).note, '原文有更新')
      assert.throws(() => t.reviews.record(GZ, 'no_such_object', { checklist: { unit: true } }, 'owner'), /没有对象/)
      assert.throws(() => t.reviews.record(GZ, RULE, { step: 'done' }, 'owner'), /未知的状态/)
      assert.throws(() => t.reviews.record(GZ, RULE, { checklist: { colour: true } }, 'owner'), /没有“colour”/)

      // publish: all steps below, evidence each, and no open issue on the object
      for (const step of ['source-checked', 'verified']) t.reviews.record(GZ, RULE, { step, checklist: ALL, evidence: ['e'] }, 'owner')
      const published = t.reviews.record(GZ, RULE, { step: 'published', evidence: ['发布前复核'] }, 'owner')
      assert.equal(published.step, 'published')
      const open = t.store.object(GZ, RULE)
      assert.ok(open.issues.every(i => i.status === 'resolved'), 'the committed library has every issue decided')
    } finally { t.cleanup() }
  })

  test('an object with an unresolved issue cannot be published', () => {
    const t = setup()
    try {
      const lib = t.store.get(GZ)
      const issue = lib.validationIssues.find(i => i.refs?.length && t.store.object(GZ, i.refs[0]))
      const id = issue.refs[0]
      issue.status = 'open' // the store caches the parsed document, so this stands in for an undecided issue
      for (const step of ['source-checked', 'verified']) t.reviews.record(GZ, id, { step, checklist: ALL, evidence: ['e'] }, 'owner')
      assert.throws(() => t.reviews.record(GZ, id, { step: 'published', evidence: ['e'] }, 'owner'), /未解决的疑点 #\d+.*不能发布/)
    } finally { t.cleanup() }
  })
})
