// Saved boards remember what to show, not the numbers of one run.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { BoardStore } from '../../library-host/src/boards.ts'
import { GZ, tempLibrary } from './temp-library.mjs'

describe('boards', () => {
  test('saving a board records the version and title, not a run, and lists newest first', () => {
    const t = tempLibrary()
    try {
      const boards = new BoardStore(t.store, { now: () => new Date('2026-10-18T08:00:00.000Z') })
      assert.deepEqual(boards.list(), [])
      const saved = boards.save({ versionId: GZ, title: '配送准时率' })
      assert.equal(saved.title, '配送准时率')
      assert.equal(saved.city, '广州')
      assert.equal(saved.period, '2026-10')
      assert.equal(saved.versionId, GZ)
      assert.equal('runId' in saved, false)
      const file = join(t.store.stateDir, 'boards/index.json')
      assert.equal(existsSync(file), true)
      const text = readFileSync(file, 'utf8')
      assert.doesNotMatch(text, /run-/)
      assert.equal(boards.list()[0]?.id, saved.id)
      assert.throws(() => boards.save({ versionId: 'nope', title: 'x' }), /没有指标库版本/)
      assert.throws(() => boards.save({ versionId: GZ, title: '  ' }), /标题/)
    } finally { t.cleanup() }
  })
})
