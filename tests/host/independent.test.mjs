// Phase 3.2 独立复算（合成数据）：data/independent/<期间>/ 的比对计数是最新的，每个有分歧的字段都写了结论。
// 改了引擎、库或决策表后重跑 node scripts/verify/independent-run.mjs。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { conclusionProblems, independentSummary } from '../../scripts/verify/independent-run.mjs'
import { REPO } from './temp-library.mjs'

const PERIOD = '2026-10'
const dir = join(REPO, 'data/independent', PERIOD)

test('独立复算比对计数是最新的，分歧字段都有结论（合成数据）', { timeout: 600_000 }, async () => {
  const summary = await independentSummary(PERIOD)
  assert.equal(Object.keys(summary.cities).length, 10, '10 个城市都有复算')
  assert.equal(`${JSON.stringify(summary, null, 2)}\n`, readFileSync(join(dir, 'summary.json'), 'utf8'), 'summary.json 过期，重跑 node scripts/verify/independent-run.mjs')
  assert.deepEqual(conclusionProblems(summary, JSON.parse(readFileSync(join(dir, 'conclusions.json'), 'utf8'))), [])
})
