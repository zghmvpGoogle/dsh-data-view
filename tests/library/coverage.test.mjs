// Every city with a scheme tree has a metric library, and index.json registers
// each library exactly as the library describes itself. Checked for every period that has trees.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { known } from './known-issues.mjs'
import { libraries, libraryIndex } from './library.mjs'
import { periods, treeCities } from './scheme.mjs'

for (const period of periods()) {
  const onDisk = libraries(period)
  const present = new Set(onDisk.map(lib => lib.city))

  for (const city of treeCities(period)) {
    test(`方案 ${city} ${period} 已导入指标库`, { todo: known('coverage', city) ?? known('coverage', period, city) }, () => {
      assert.ok(present.has(city), `没有 data/library/${period}/${city}/library.json`)
    })
  }

  for (const { city, entry, library } of onDisk) {
    test(`指标库 ${city} ${period} 已登记到 index.json，且与库内信息一致`, () => {
      assert.ok(entry, `index.json 里没有 dir 为 ${period}/${city} 的条目`)
      const s = library.scheme
      assert.deepEqual(
        { versionId: entry.versionId, label: entry.label, scope: entry.scope, period: entry.period, range: entry.range },
        { versionId: s.versionId, label: s.label, scope: s.scope, period: s.period, range: s.range },
      )
    })
  }

  test(`index.json 没有指向不存在的库（${period}）`, () => {
    const dangling = libraryIndex().filter(e => e.period === period && !present.has(e.dir.split('/').at(-1))).map(e => e.dir)
    assert.deepEqual(dangling, [])
  })
}
