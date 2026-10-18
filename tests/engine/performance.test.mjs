// Batch performance guard: a whole city-month must stay fast enough to recompute on every proposal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runCity } from '../../engine/src/index.ts'

const read = path => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'))
const gz = read('data/library/2026-10/广州/library.json')
const sample = read('engine/fixtures/sample-city.json')

test('500 stations run in under 5 s, and replicated stations get identical results', () => {
  const stations = Array.from({ length: 500 }, (_, i) => ({ ...structuredClone(sample.stations[i % 20]), id: `S${i}` }))
  const start = performance.now()
  const result = runCity(gz, { versionId: sample.versionId, stations })
  const ms = performance.now() - start
  assert.ok(ms < 5000, `took ${Math.round(ms)} ms`)
  const total = id => result.scores.find(s => s.station === id).total.value
  for (let i = 20; i < 500; i += 97) assert.equal(total(`S${i}`), total(`S${i % 20}`))
})
