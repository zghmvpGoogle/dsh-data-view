// Assessment specs that dsh built from a scheme file and submitted (data/library/<period>/<city>/assessment.json
// with source/tree.json): each must still pass every check and all of its own test cases, so a later engine or
// check change that breaks a submitted library shows up here.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkSpec } from '../../engine/src/spec/checks.ts'
import { runTestCases } from '../../engine/src/spec/run.ts'

const LIBRARY = join(dirname(fileURLToPath(import.meta.url)), '../../data/library')

const built = []
for (const period of readdirSync(LIBRARY).filter(name => /^\d{4}-\d{2}$/.test(name))) {
  for (const city of readdirSync(join(LIBRARY, period))) {
    const dir = join(LIBRARY, period, city)
    if (existsSync(join(dir, 'assessment.json')) && existsSync(join(dir, 'source', 'tree.json'))) built.push({ period, city, dir })
  }
}

test('至少有一份 dsh 建好入库的计算说明', () => {
  assert.ok(built.length > 0)
})

for (const { period, city, dir } of built) {
  test(`${city} ${period}：入库的计算说明核对 0 错误、用例全过`, () => {
    const spec = JSON.parse(readFileSync(join(dir, 'assessment.json'), 'utf8'))
    const tree = JSON.parse(readFileSync(join(dir, 'source', 'tree.json'), 'utf8'))
    const errors = checkSpec(spec, tree)
    assert.deepEqual(errors.map(e => `${e.check} ${e.path} ${e.message}`), [])
    const failed = runTestCases(spec).filter(row => !row.ok)
    assert.deepEqual(failed.map(row => `${row.id}: ${row.message}`), [])
  })
}
