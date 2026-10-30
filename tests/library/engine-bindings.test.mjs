// Engine bindings (review §6.4.2): the engine finds the objects it executes specially by `kind` and marks, not by id
// (engine/src/executors.ts). Every library carries the fields its decision table's engineBindings write: each override
// and grade rule has a known kind, no kind is used twice, and the violation rules are marked.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { GRADE_KINDS, markedRules, OVERRIDE_KINDS } from '../../engine/src/executors.ts'
import { allLibraries } from './library.mjs'
import { ROOT } from './scheme.mjs'

const tableOf = period => {
  const file = join(ROOT, 'data/library/decisions', `${period}.json`)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}

for (const { label, period, library } of allLibraries()) {
  describe(`指标库 ${label} · 引擎分派字段`, () => {
    test('每条覆盖规则、评级规则都有已知的 kind，同一 kind 不出现两次', () => {
      const problems = []
      for (const [list, known] of [[library.overrides ?? [], OVERRIDE_KINDS], [library.gradeRules ?? [], GRADE_KINDS]]) {
        const seen = new Set()
        for (const o of list) {
          if (!known.includes(o.kind)) problems.push(`${o.id}：kind ${JSON.stringify(o.kind)} 不在 ${known.join('、')} 里（决策表 engineBindings）`)
          else if (seen.has(o.kind)) problems.push(`${o.id}：kind ${o.kind} 重复`)
          seen.add(o.kind)
        }
      }
      assert.deepEqual(problems, [])
    })

    test('决策表 engineBindings 写的字段都在库里', () => {
      const table = tableOf(period)
      assert.ok(table?.engineBindings?.length, `${period} 的决策表没有 engineBindings`)
      const objects = ['entities', 'measures', 'metrics', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules'].flatMap(k => library[k] ?? [])
      const problems = []
      for (const b of table.engineBindings) {
        const o = objects.find(x => x.id === b.target)
        if (!o) continue
        for (const [field, value] of Object.entries(b.set)) if (o[field] !== value) problems.push(`${b.target}.${field} 是 ${JSON.stringify(o[field])}，应为 ${JSON.stringify(value)}（重新应用决策表）`)
      }
      assert.deepEqual(problems, [])
      assert.ok(markedRules(library, 'violation').length > 0, '没有 violation 标记的计分规则')
    })
  })
}
