// Annotation file: atomic write, archived versions stay read-only, file changes reload through the store cache.
import assert from 'node:assert/strict'
import { readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { AnnotationStore, annotationRel } from '../../library-host/src/annotations.ts'
import { GZ, snapshot, tempLibrary } from './temp-library.mjs'

const METRIC = 'delivery_on_time_rate'

function setup() {
  const t = tempLibrary()
  const annotations = new AnnotationStore(t.store, { now: () => new Date('2026-10-18T08:00:00.000Z') })
  return { ...t, annotations }
}

test('unknown version is null; a known version with no file is empty and not written', () => {
  const t = setup()
  try {
    assert.equal(t.annotations.read('nope'), null)
    assert.equal(t.store.annotations('nope'), null)
    const empty = t.annotations.read(GZ)
    assert.deepEqual(empty, { format: 'dsa-library-annotations/1', versionId: GZ, objects: {} })
    assert.equal(t.store.annotations(GZ).objects[METRIC], undefined)
  } finally { t.cleanup() }
})

test('write is atomic, keeps history, and does not touch library.json', () => {
  const t = setup()
  try {
    const before = snapshot(t.root)
    const saved = t.annotations.write(GZ, METRIC, { field: 'notes', value: '备注', reason: '记一笔' }, 'owner')
    assert.equal(saved.notes, '备注')
    assert.equal(saved.history.at(-1).by, 'owner')
    const file = join(t.root, annotationRel('2026-10/广州'))
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(stored.objects[METRIC].notes, '备注')
    assert.deepEqual(t.store.annotations(GZ).objects[METRIC].notes, '备注')
    const changed = Object.keys(snapshot(t.root)).filter(key => snapshot(t.root)[key] !== before[key])
    assert.deepEqual(changed, ['annotations/2026-10/广州.json'])
    assert.throws(() => t.annotations.write(GZ, 'no_such_object', { field: 'notes', value: 'x', reason: 'r' }, 'owner'), /没有对象/)
    assert.throws(() => t.annotations.write(GZ, METRIC, { field: 'notes', value: 'x', reason: '  ' }, 'owner'), /reason/)
  } finally { t.cleanup() }
})

test('an archived version rejects writes', () => {
  const t = setup()
  try {
    t.store.entry(GZ).state = 'archived'
    assert.throws(() => t.annotations.write(GZ, METRIC, { field: 'aliases', value: ['准点率'], reason: 'r' }, 'owner'), /归档/)
  } finally { t.cleanup() }
})

test('a changed annotation file is visible on the next read, and watch drops the cache', async () => {
  const t = setup()
  try {
    t.annotations.write(GZ, METRIC, { field: 'notes', value: '最初', reason: 'r' }, 'owner')
    assert.equal(t.store.annotations(GZ).objects[METRIC].notes, '最初')
    const file = join(t.root, annotationRel('2026-10/广州'))
    const data = JSON.parse(readFileSync(file, 'utf8'))
    data.objects[METRIC].notes = '热加载'
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
    const later = new Date(Date.now() + 5000)
    utimesSync(file, later, later)
    assert.equal(t.store.annotations(GZ).objects[METRIC].notes, '热加载', 'mtime reload')

    const changed = new Promise(resolve => { const stop = t.store.watch(name => { stop(); resolve(name) }) })
    data.objects[METRIC].notes = '监听'
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
    await Promise.race([changed, new Promise(resolve => setTimeout(resolve, 3000))])
    assert.equal(t.store.annotations(GZ).objects[METRIC].notes, '监听')
  } finally { t.cleanup() }
})
