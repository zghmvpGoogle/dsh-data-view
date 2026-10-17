// Every city with a scheme tree should have a metric library for the period.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { known } from './known-issues.mjs'
import { libraries } from './library.mjs'
import { treeCities } from './scheme.mjs'

const imported = new Set(libraries().map(lib => lib.city))

for (const city of treeCities()) {
  test(`方案 ${city} 已导入指标库`, { todo: known('coverage', city) }, () => {
    assert.ok(imported.has(city), `data/library/index.json 里没有 ${city}`)
  })
}
