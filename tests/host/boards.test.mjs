// Saved boards v2 (docs/board-redesign-plan.md §3.3, B5.1): widgets keep recipes, never numbers; v1 files migrate.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { BoardStore, MAX_WIDGETS } from '../../library-host/src/boards.ts'
import { GZ, tempLibrary } from './temp-library.mjs'

const recipe = { tool: 'metric_compute', args: { metric: 'ontime_rate', versionId: GZ }, versionId: GZ, baseline: { kind: 'trial' } }
const snapshot = (extra = {}) => ({ ref: 'rs_aaaaaaaaaaaa', sessionId: 's1', tool: 'metric_compute', title: '配送准时率', createdAt: '2026-10-18T08:00:00.000Z', versionId: GZ, meta: { kind: 'dsa/step', facts: [{ label: '最低', value: { v: 0.91, text: '91%' } }] }, recipe, ...extra })

describe('boards v2', () => {
  test('存一个结果：新看板一个整宽组件，存的是配方和来源，不是数字', () => {
    const t = tempLibrary()
    try {
      const boards = new BoardStore(t.store, { now: () => new Date('2026-10-18T08:00:00.000Z') })
      const board = boards.saveResult(snapshot(), { title: '十月准时率' })
      assert.match(board.id, /^bd_[0-9a-f]{12}$/)
      assert.equal(board.title, '十月准时率')
      assert.deepEqual(board.scope, { versionId: GZ, city: '广州', period: '2026-10', follow: 'fixed' })
      assert.equal(board.widgets.length, 1)
      assert.deepEqual(board.widgets[0].recipe, recipe)
      assert.deepEqual(board.widgets[0].view, { mode: 'v0', size: 'full' })
      assert.deepEqual(board.widgets[0].origin, { sessionId: 's1', ref: 'rs_aaaaaaaaaaaa' })
      const text = readFileSync(join(t.store.stateDir, 'boards/index.json'), 'utf8')
      assert.doesNotMatch(text, /0\.91|91%/, '文件里没有结果的数字')
      assert.equal(JSON.parse(text).format, 'dsa-boards/2')
    } finally { t.cleanup() }
  })

  test('加进已有看板（半宽）；不能重算的结果、不存在的看板、满了的看板都拒绝', () => {
    const t = tempLibrary()
    try {
      const boards = new BoardStore(t.store)
      const board = boards.saveResult(snapshot(), { title: 'a', follow: 'latest' })
      assert.equal(board.scope.follow, 'latest')
      const more = boards.saveResult(snapshot({ title: '评级分布' }), { title: '', boardId: board.id })
      assert.equal(more.widgets.length, 2)
      assert.equal(more.widgets[1].title, '评级分布', '没写标题时用结果标题')
      assert.equal(more.widgets[1].view.size, 'half')
      assert.throws(() => boards.saveResult(snapshot({ recipe: undefined }), { title: 'x' }), /不能存为看板/)
      assert.throws(() => boards.saveResult(snapshot(), { title: 'x', boardId: 'bd_nope' }), /没有这块看板/)
      for (let i = 2; i < MAX_WIDGETS; i++) boards.saveResult(snapshot(), { title: `w${i}`, boardId: board.id })
      assert.throws(() => boards.saveResult(snapshot(), { title: 'x', boardId: board.id }), /最多 12 个组件/)
    } finally { t.cleanup() }
  })

  test('改名、备注、换版本、排序与移除组件、改组件标题和视图；空标题和未知版本拒绝', () => {
    const t = tempLibrary()
    try {
      let tick = 0
      const boards = new BoardStore(t.store, { now: () => new Date(Date.UTC(2026, 9, 18, 8, 0, tick++)) })
      const board = boards.saveResult(snapshot(), { title: 'a' })
      const two = boards.saveResult(snapshot({ title: 'b' }), { title: 'b', boardId: board.id })
      const [w1, w2] = two.widgets.map(w => w.id)
      const next = boards.update(board.id, { title: ' 新名字 ', note: '每周一看', order: [w2, w1], widgets: { [w1]: { title: '准时率', mode: 'v0b', size: 'half' } } })
      assert.equal(next.title, '新名字')
      assert.equal(next.note, '每周一看')
      assert.deepEqual(next.widgets.map(w => w.id), [w2, w1])
      assert.deepEqual(next.widgets[1].view, { mode: 'v0b', size: 'half' })
      assert.equal(next.widgets[1].title, '准时率')
      assert.deepEqual(boards.update(board.id, { order: [w1] }).widgets.map(w => w.id), [w1], '没列出的组件移除')
      assert.equal(boards.update(board.id, { note: '' }).note, undefined)
      assert.throws(() => boards.update(board.id, { title: '  ' }), /标题/)
      assert.throws(() => boards.update(board.id, { scope: { versionId: 'nope' } }), /没有指标库版本/)
      assert.throws(() => boards.update('bd_x', { title: 'x' }), /没有这块看板/)
      assert.ok(boards.get(board.id).updatedAt > board.createdAt)
    } finally { t.cleanup() }
  })

  test('删除；列表按最近修改排序；运行只记时间和运行 id', () => {
    const t = tempLibrary()
    try {
      let tick = 0
      const boards = new BoardStore(t.store, { now: () => new Date(Date.UTC(2026, 9, 18, 8, 0, tick++)) })
      const a = boards.saveResult(snapshot(), { title: 'a' })
      const b = boards.saveResult(snapshot(), { title: 'b' })
      assert.deepEqual(boards.list().map(x => x.title), ['b', 'a'])
      boards.update(a.id, { note: '改一下' })
      assert.deepEqual(boards.list().map(x => x.title), ['a', 'b'])
      boards.noteRun(a.id, a.widgets[0].id, { at: '2026-10-19T00:00:00.000Z', runId: 'run-1', versionId: GZ })
      assert.deepEqual(boards.get(a.id).widgets[0].lastRun, { at: '2026-10-19T00:00:00.000Z', runId: 'run-1', versionId: GZ })
      assert.equal(boards.remove(b.id), true)
      assert.equal(boards.remove(b.id), false)
      assert.equal(boards.get(b.id), null)
    } finally { t.cleanup() }
  })

  test('跟随最新月份：取这个城市最新的版本；固定月份：用自己的版本，版本没了返回 null', () => {
    const t = tempLibrary()
    try {
      const boards = new BoardStore(t.store)
      const fixed = boards.saveResult(snapshot(), { title: 'a' })
      assert.equal(boards.versionOf(fixed), GZ)
      const latest = boards.saveResult(snapshot(), { title: 'b', follow: 'latest' })
      assert.equal(boards.versionOf(latest), GZ, '只有 2026-10 时就是它')
      assert.equal(boards.versionOf({ ...fixed, scope: { ...fixed.scope, versionId: 'gone' } }), null)
    } finally { t.cleanup() }
  })

  test('组件跑在哪个版本：自由查询不要版本，看板版本没了也照跑；其余用看板版本或页面选的版本', () => {
    const t = tempLibrary()
    try {
      const boards = new BoardStore(t.store)
      const board = boards.saveResult(snapshot(), { title: 'a' })
      const gone = { ...board, scope: { ...board.scope, versionId: 'gone' } }
      const sql = { ...board.widgets[0], recipe: { tool: 'sql_query', args: { sql: 'select 1' }, baseline: { kind: 'trial' } } }
      assert.deepEqual(boards.runTarget(gone, sql), { override: {} }, '自由查询的看板没有版本也能跑')
      assert.deepEqual(boards.runTarget(board, board.widgets[0]), { override: {} })
      assert.deepEqual(boards.runTarget(board, board.widgets[0], 'v-other'), { override: { versionId: 'v-other' } })
      assert.match(boards.runTarget(gone, board.widgets[0]).reason, /版本已经不在/)
    } finally { t.cleanup() }
  })

  test('第一版文件（只有城市、月份、标题）自动迁移：一个总分组件，原文件留备份', () => {
    const t = tempLibrary()
    try {
      mkdirSync(join(t.store.stateDir, 'boards'), { recursive: true })
      const v1 = { format: 'dsa-boards/1', boards: [{ id: 'bd-old', title: '十月评级', versionId: GZ, city: '广州', period: '2026-10', createdAt: '2026-10-18T08:00:00.000Z' }] }
      writeFileSync(join(t.store.stateDir, 'boards/index.json'), JSON.stringify(v1))
      const boards = new BoardStore(t.store)
      const [board] = boards.list()
      assert.equal(board.id, 'bd-old')
      assert.equal(board.title, '十月评级')
      assert.deepEqual(board.widgets[0].recipe, { tool: 'score_compute', args: { rule: '总分', versionId: GZ }, versionId: GZ, baseline: { kind: 'trial' } })
      assert.equal(JSON.parse(readFileSync(join(t.store.stateDir, 'boards/index.json'), 'utf8')).format, 'dsa-boards/2')
      assert.equal(existsSync(join(t.store.stateDir, 'boards/index.v1.json')), true)
      assert.deepEqual(JSON.parse(readFileSync(join(t.store.stateDir, 'boards/index.v1.json'), 'utf8')).boards, v1.boards)
    } finally { t.cleanup() }
  })
})
