// Scheme parameters of the decision tables (the numbers the engine reads without a default, engine/src/params.ts):
// every library that has the target object carries the value, and it is the number its own source text says now.
// A library carried into a new month with last month's number fails here until the table is applied again.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { KINDS, parameterProblem, readParameter } from '../../scripts/library/apply-decisions-core.mjs'
import { allLibraries } from './library.mjs'
import { ROOT } from './scheme.mjs'

const tableOf = period => {
  const file = join(ROOT, 'data/library/decisions', `${period}.json`)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}
const at = (value, path) => path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), value)

for (const { label, period, library } of allLibraries()) {
  const table = tableOf(period)
  describe(`指标库 ${label} · 方案参数`, () => {
    test('决策表的每个方案参数：库里有值，且等于本城市原文现在写的数', () => {
      assert.ok(table, `没有 ${period} 的决策表`)
      const parameters = table.parameters ?? []
      assert.ok(parameters.length > 0, `${period} 的决策表没有 parameters`)
      const problems = []
      for (const parameter of parameters) {
        const shape = parameterProblem(parameter)
        if (shape) { problems.push(shape); continue }
        const read = readParameter(library, parameter)
        if (read.absent) continue
        if (read.error) { problems.push(read.error); continue }
        const value = at(KINDS.flatMap(kind => library[kind] ?? []).find(o => o.id === parameter.target), parameter.path)
        if (value !== read.value) problems.push(`${parameter.key}：库里 ${parameter.target}.${parameter.path} 是 ${JSON.stringify(value)}，原文是 ${read.value}（重新应用决策表）`)
      }
      assert.deepEqual(problems, [])
    })
  })
}

