// metric_update writes aliases, notes and displayName to the annotation file of a temporary library copy.
// The real data/library is only snapshotted, never written.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { AnnotationStore } from '../../library-host/src/annotations.ts'
import { metricGet, metricSearch } from '../../tools/src/handlers.ts'
import { actorFrom, metricUpdate } from '../../tools/src/metric-update.ts'
import { GZ, REPO, snapshot, tempLibrary } from '../host/temp-library.mjs'

const METRIC = 'delivery_on_time_rate'
const realRoot = join(REPO, 'data/library')
const realBefore = snapshot(realRoot)
const actor = { by: 'owner', sessionId: 's-test' }
const now = () => new Date('2026-10-18T08:00:00.000Z')

function setup() {
  const t = tempLibrary()
  const annotations = new AnnotationStore(t.store, { now })
  const update = (args, who = actor) => metricUpdate(t.store, annotations, args, who)
  const file = join(t.root, 'annotations/2026-10/广州.json')
  return { ...t, annotations, update, file }
}

describe('metric_update', () => {
  // the snapshot covers annotations/ too; whether the real repository has annotation files is the page's business
  test.after(() => {
    assert.deepEqual(snapshot(realRoot), realBefore, 'data/library is untouched')
  })

  test('加别名后 metric_search 能搜到，并标出命中的是别名；metric_get 返回别名、备注、展示名', () => {
    const t = setup()
    try {
      const beforeLib = readFileSync(join(t.root, '2026-10/广州/library.json'), 'utf8')
      const added = t.update({ target: '配送准时率', field: 'aliases', value: '+准点率', reason: '分析师口头这么叫', city: '广州' })
      assert.equal(added.value.updated, true)
      assert.equal(added.value.note, '只改注释，不改库，不影响计算')
      assert.equal(added.meta.kind, 'dsa/step')
      assert.match(added.meta.summary, /只改注释，不改库，不影响计算/)
      assert.ok(added.meta.facts.some(f => String(f.value).includes('只改注释，不改库，不影响计算')))
      assert.equal(readFileSync(join(t.root, '2026-10/广州/library.json'), 'utf8'), beforeLib, 'library.json bytes unchanged')

      const hit = metricSearch(t.store, { query: '准点率', city: '广州' }).value.results.find(r => r.id === METRIC)
      assert.ok(hit, 'search finds the annotated metric')
      assert.equal(hit.matched, 'alias')
      assert.equal(hit.matchedAlias, '准点率')
      assert.equal(hit.aliasFrom, 'annotation')
      assert.ok(hit.aliases.includes('准点率'))
      assert.equal(metricSearch(t.store, { query: '准点率' }).value.results.filter(r => r.id === METRIC).length, 1, 'other cities have no such alias')

      const got = t.update({ target: '广州/配送准时率', field: 'notes', value: '口头别名，不参与计算', reason: '补一句备注' })
      assert.equal(got.value.updated, true)
      t.update({ target: METRIC, field: 'displayName', value: '准时率（展示）', reason: '页面上这么显示', city: '广州' })
      const view = metricGet(t.store, { name: '准点率', city: '广州' }).value
      assert.equal(view.found, true)
      assert.equal(view.object.id, METRIC)
      assert.ok(view.aliases.includes('准点率'))
      assert.deepEqual(view.annotationAliases, ['准点率'])
      assert.equal(view.notes, '口头别名，不参与计算')
      assert.equal(view.displayName, '准时率（展示）')
      assert.equal(view.object.name, '配送准时率', 'library name is not rewritten')
      assert.deepEqual(view.object.aliases, [], 'library aliases are not rewritten')
    } finally { t.cleanup() }
  })

  test('notes 写入注释文件，history 有 reason、by、sessionId；库文件不变', () => {
    const t = setup()
    try {
      const before = snapshot(t.root)
      const outcome = t.update({ target: '配送准时率', field: 'notes', value: '只是备注', reason: '用户要求记一笔', city: '广州' })
      assert.equal(outcome.value.updated, true)
      assert.equal(outcome.value.by, 'owner')
      const stored = JSON.parse(readFileSync(t.file, 'utf8'))
      assert.equal(stored.format, 'dsa-library-annotations/1')
      assert.equal(stored.versionId, GZ)
      const object = stored.objects[METRIC]
      assert.equal(object.notes, '只是备注')
      assert.equal(object.history.length, 1)
      assert.deepEqual(
        { field: object.history[0].field, before: object.history[0].before, after: object.history[0].after, reason: object.history[0].reason, by: object.history[0].by, at: object.history[0].at, sessionId: object.history[0].sessionId },
        { field: 'notes', before: null, after: '只是备注', reason: '用户要求记一笔', by: 'owner', at: '2026-10-18T08:00:00.000Z', sessionId: 's-test' },
      )
      const changed = Object.keys(snapshot(t.root)).filter(key => snapshot(t.root)[key] !== before[key])
      assert.deepEqual(changed, ['annotations/2026-10/广州.json'])
    } finally { t.cleanup() }
  })

  test('别名支持追加、删除和整体替换；不能删库里的别名', () => {
    const t = setup()
    try {
      t.update({ target: '配送准时率', field: 'aliases', value: '+准点率、+送达准时', reason: '追加两个', city: '广州' })
      t.update({ target: '配送准时率', field: 'aliases', value: '-送达准时', reason: '删掉一个', city: '广州' })
      let stored = JSON.parse(readFileSync(t.file, 'utf8'))
      assert.deepEqual(stored.objects[METRIC].aliases, ['准点率'])
      t.update({ target: '配送准时率', field: 'aliases', value: '["注释别名甲","注释别名乙"]', reason: '整体替换', city: '广州' })
      stored = JSON.parse(readFileSync(t.file, 'utf8'))
      assert.deepEqual(stored.objects[METRIC].aliases, ['注释别名甲', '注释别名乙'])
      t.update({ target: '配送准时率', field: 'aliases', value: '注释别名丙、注释别名丁', reason: '顿号替换', city: '广州' })
      stored = JSON.parse(readFileSync(t.file, 'utf8'))
      assert.deepEqual(stored.objects[METRIC].aliases, ['注释别名丙', '注释别名丁'])
      const removed = t.update({ target: '推配送订单', field: 'aliases', value: '-推配单量', reason: '想删库里的别名', city: '广州' })
      assert.equal(removed.value.updated, false)
      assert.match(removed.value.error, /指标库/)
      assert.match(removed.value.error, /decision_propose/)
    } finally { t.cleanup() }
  })

  test('改 formula 等口径字段被工具拒绝，不写文件', () => {
    const t = setup()
    try {
      for (const field of ['formula', 'weight', 'flavour', 'name']) {
        const outcome = t.update({ target: '配送准时率', field, value: 'x', reason: '用户要求' })
        assert.equal(outcome.value.updated, false, field)
        assert.match(outcome.value.error, /decision_get/)
        assert.match(outcome.value.error, /decision_propose/)
        assert.match(outcome.value.error, /decision_apply/)
      }
      assert.equal(existsSync(t.file), false)
      const missing = t.update({ target: '配送准时率', field: 'notes', value: 'x', city: '广州' })
      assert.match(missing.value.error, /reason/)
    } finally { t.cleanup() }
  })

  test('别名与其他对象的名称或别名冲突被拒', () => {
    const t = setup()
    try {
      const byName = t.update({ target: '配送准时率', field: 'aliases', value: '+复合严重超时率', reason: '重名', city: '广州' })
      assert.equal(byName.value.updated, false)
      assert.match(byName.value.error, /冲突/)
      const byAlias = t.update({ target: '配送准时率', field: 'aliases', value: '+推配单量', reason: '撞别名', city: '广州' })
      assert.equal(byAlias.value.updated, false)
      assert.match(byAlias.value.error, /冲突/)
      t.update({ target: '配送准时率', field: 'aliases', value: '+准点率', reason: '先占一个', city: '广州' })
      const byAnnotation = t.update({ target: '复合严重超时率', field: 'aliases', value: '+准点率', reason: '再占', city: '广州' })
      assert.equal(byAnnotation.value.updated, false)
      assert.match(byAnnotation.value.error, /冲突/)
      const display = t.update({ target: '复合严重超时率', field: 'displayName', value: '配送准时率', reason: '撞名称', city: '广州' })
      assert.equal(display.value.updated, false)
      assert.match(display.value.error, /冲突/)
      assert.equal(existsSync(t.file), true)
      const stored = JSON.parse(readFileSync(t.file, 'utf8'))
      assert.deepEqual(Object.keys(stored.objects), [METRIC])
    } finally { t.cleanup() }
  })

  test('名称不唯一时拒绝，不写多个城市；归档版本拒绝写入', () => {
    const t = setup()
    try {
      const ambiguous = t.update({ target: '配送准时率', field: 'notes', value: '不该写', reason: '没指定城市' })
      assert.equal(ambiguous.value.updated, false)
      assert.match(ambiguous.value.error, /唯一/)
      assert.equal(existsSync(join(t.root, 'annotations')), false)
      t.store.entry(GZ).state = 'archived'
      const archived = t.update({ target: '配送准时率', field: 'notes', value: '归档后', reason: '想改', city: '广州' })
      assert.equal(archived.value.updated, false)
      assert.match(archived.value.error, /归档/)
      assert.equal(existsSync(t.file), false)
    } finally { t.cleanup() }
  })

  test('拿不到 principal 时 by 用 owner', () => {
    assert.deepEqual(actorFrom(undefined, undefined), { by: 'owner' })
    assert.deepEqual(actorFrom({ invocation: { peer: { principal: { kind: 'guest' } } } }, { agent: { id: 'sess-1' } }), { by: 'guest', sessionId: 'sess-1' })
    assert.deepEqual(actorFrom({ invocation: { peer: { principal: { kind: '  ' } } } }), { by: 'owner' })
  })
})
