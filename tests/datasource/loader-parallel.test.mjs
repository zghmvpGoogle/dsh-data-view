// F1.1（docs/foundation-plan.md）：加载器里互不依赖的查询并发（上限 4）。每条查询加 40 ms 延迟模拟远程库，
// 单城取数应比串行快 2 倍以上，结果与不加延迟时逐值相同。合成数仓，数字不是真实考核结果。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { LOAD_PARALLEL, mapLimit } from '../../datasource/src/loader.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'

const REPO = join(import.meta.dirname, '../..')
let dir, ds, lib, mappings
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'dsa-parallel-'))
  generateWarehouse(join(dir, 'w.db'), { city: '广州', period: '2026-10', stations: 12, seed: 20261104 })
  ds = openDataSource({ id: 't', driver: 'sqlite', path: join(dir, 'w.db'), label: '合成数仓' })
  lib = JSON.parse(readFileSync(join(REPO, 'data/library/2026-10/广州/library.json'), 'utf8'))
  mappings = JSON.parse(readFileSync(join(REPO, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings
})
after(async () => { await ds?.close(); rmSync(dir, { recursive: true, force: true }) })

test('mapLimit：同时最多 limit 个，结果按输入顺序', async () => {
  let running = 0, peak = 0
  const out = await mapLimit([5, 1, 4, 2, 3, 0], 2, async n => { running++; peak = Math.max(peak, running); await new Promise(r => setTimeout(r, n)); running--; return n * 10 })
  assert.deepEqual(out, [50, 10, 40, 20, 30, 0])
  assert.equal(peak, 2)
  assert.deepEqual(await mapLimit([], 4, async x => x), [])
})

test('加延迟的数据源上并发取数快 2 倍以上，结果逐值相同，同时在跑的查询不超过 4 条', async () => {
  const DELAY = 40
  let running = 0, peak = 0
  const slow = Object.create(ds)
  slow.query = async (...args) => {
    running++; peak = Math.max(peak, running)
    try { await new Promise(r => setTimeout(r, DELAY)); return await ds.query(...args) } finally { running-- }
  }
  const opts = { mappings, lib, city: '广州', period: '2026-10', versionId: 'v', synthetic: true }
  const plain = await buildCityInput({ ...opts, ds })
  const started = Date.now()
  const delayed = await buildCityInput({ ...opts, ds: slow })
  const elapsed = Date.now() - started
  const serial = delayed.report.queries * DELAY
  assert.deepEqual(delayed.input, plain.input)
  assert.ok(elapsed * 2 <= serial, `并发 ${elapsed} ms，串行至少 ${serial} ms`)
  assert.ok(peak <= LOAD_PARALLEL && peak > 1, `同时在跑 ${peak} 条`)
})
