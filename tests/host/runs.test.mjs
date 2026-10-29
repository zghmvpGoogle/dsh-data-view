// Run store: engine runs persisted under data/runs, reproducible by id, explainable after a reload.
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { RunStore, adaptSample, engineVersion } from '../../library-host/src/runs.ts'
import { ALL_VERSIONS, GZ, REPO, SZ, tempLibrary } from './temp-library.mjs'

function setup() {
  const t = tempLibrary()
  const dir = join(t.dir, 'data/runs')
  const make = () => new RunStore(t.store, { pipeline: () => t.service.pipeline(), sample: () => t.service.sample(), engineVersion: () => t.service.engineVersion(), dir, now: () => new Date('2026-10-18T08:00:00.000Z') })
  return { ...t, dir, runs: make(), make }
}

describe('runs', () => {
  test('compute runs the sample city for a version and stores it; the same library and input find the stored run', async () => {
    const t = setup()
    try {
      const a = await t.runs.compute(GZ)
      assert.match(a.id, /^run-[0-9a-f]{12}$/)
      assert.deepEqual([a.versionId, a.city, a.source, a.stations, a.createdAt], [GZ, '广州', 'sample', 20, '2026-10-18T08:00:00.000Z'])
      assert.match(a.label, /样例数据 · 广州 · 20 个站点/)
      assert.ok(a.traces > 1000)
      const file = join(t.dir, `${a.id}.json`)
      assert.ok(existsSync(file))
      const stored = JSON.parse(readFileSync(file, 'utf8'))
      assert.equal(stored.result.scores.length, 20)
      assert.equal(stored.stationNames.G01, '天河一站')
      const engineless = new RunStore(t.store, { pipeline: async () => { throw new Error('the engine must not run') }, sample: () => t.service.sample(), engineVersion: () => t.service.engineVersion(), dir: t.dir, now: () => new Date('2027-01-01') })
      assert.deepEqual(await engineless.compute(GZ), a, 'found on disk: no engine run, same createdAt')
      assert.deepEqual(readdirSync(t.dir), [`${a.id}.json`])
    } finally { t.cleanup() }
  })

  test('every library of the index runs on the sample city adapted to it; cities get their own runs', async () => {
    const t = setup()
    try {
      const ids = new Set()
      for (const versionId of ALL_VERSIONS) {
        const run = await t.runs.compute(versionId)
        assert.equal(run.versionId, versionId)
        assert.equal(run.stations, 20)
        ids.add(run.id)
      }
      assert.equal(ids.size, ALL_VERSIONS.length)
      assert.equal(t.runs.list().length, ALL_VERSIONS.length)
      const sample = JSON.parse(readFileSync(join(REPO, 'engine/fixtures/sample-city.json'), 'utf8'))
      const sz = adaptSample(sample, t.store.entry(SZ))
      assert.equal(sz.versionId, SZ)
      assert.deepEqual([...new Set(sz.stations.map(s => s.group['排名区域']))].sort(), ['深圳-A', '深圳-B', '深圳-C', '深圳-D'])
      assert.equal(sample.stations[0].group['排名区域'], '广州-A', 'the fixture itself is not modified')
    } finally { t.cleanup() }
  })

  test('the engine version is part of the run id: a changed engine gives a new run of the same library and input', async () => {
    const t = setup()
    try {
      const a = await t.runs.compute(GZ)
      assert.match(a.engineVersion, /^engine-[0-9a-f]{12}$/)
      assert.equal(a.engineVersion, engineVersion(REPO))
      const other = new RunStore(t.store, { pipeline: () => t.service.pipeline(), sample: () => t.service.sample(), engineVersion: () => 'engine-000000000000', dir: t.dir })
      const b = await other.compute(GZ)
      assert.notEqual(b.id, a.id)
      assert.equal(b.engineVersion, 'engine-000000000000')
      assert.deepEqual(readdirSync(t.dir).sort(), [`${a.id}.json`, `${b.id}.json`].sort())
      assert.deepEqual((await t.runs.compute(GZ)).id, a.id, 'the first engine still finds its own run')
    } finally { t.cleanup() }
  })

  test('engineVersion hashes every file below engine/src and changes with any of them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsa-engine-'))
    try {
      cpSync(join(REPO, 'engine/src'), join(dir, 'a/engine/src'), { recursive: true })
      cpSync(join(REPO, 'engine/src'), join(dir, 'b/engine/src'), { recursive: true })
      writeFileSync(join(dir, 'b/engine/src/grade.ts'), `${readFileSync(join(dir, 'b/engine/src/grade.ts'), 'utf8')}\n// changed\n`)
      assert.equal(engineVersion(join(dir, 'a')), engineVersion(REPO), 'same files, same version')
      assert.notEqual(engineVersion(join(dir, 'b')), engineVersion(REPO))
      assert.throws(() => engineVersion(join(dir, 'none')), /没有引擎源码/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('a changed library gives a new run, and the old run still explains its numbers', async () => {
    const t = setup()
    try {
      const a = await t.runs.compute(GZ)
      const traceId = 'G01/metric/delivery_on_time_rate'
      const before = await t.runs.trace(a.id, traceId)
      const libFile = join(t.root, '2026-10/广州/library.json')
      const lib = JSON.parse(readFileSync(libFile, 'utf8'))
      lib.metrics.find(m => m.id === 'delivery_on_time_rate').formula.ast = { op: 'div', args: [{ op: 'sub', args: [{ ref: 'pushed_delivery_orders' }, { op: 'mul', args: [{ ref: 'late_delivery_orders' }, { const: 2 }] }] }, { ref: 'pushed_delivery_orders' }] }
      writeFileSync(libFile, JSON.stringify(lib))
      t.store.invalidate()
      const b = await t.runs.compute(GZ)
      assert.notEqual(b.id, a.id)
      assert.notEqual(b.libraryHash, a.libraryHash)
      assert.equal((await t.runs.trace(a.id, traceId)).node.value, before.node.value, 'old run unchanged')
      assert.ok((await t.runs.trace(b.id, traceId)).node.value < before.node.value, 'two times the late orders lower the rate')
      assert.deepEqual(t.runs.list().map(r => r.id).sort(), [a.id, b.id].sort())
    } finally { t.cleanup() }
  })

  test('trace returns the explain tree with names, station, scheme text and decision keys, from a fresh store (reload)', async () => {
    const t = setup()
    try {
      const run = await t.runs.compute(GZ)
      const fresh = t.make()
      const view = await fresh.trace(run.id, 'G01/score/score_delivery_on_time_rate')
      assert.equal(view.runId, run.id)
      assert.deepEqual(view.station, { id: 'G01', name: '天河一站' })
      assert.equal(view.node.kind, 'score')
      assert.equal(view.node.object, 'score_delivery_on_time_rate')
      assert.equal(typeof view.node.value, 'number')
      assert.ok(view.node.children.length >= 1, 'the score comes from a metric trace')
      assert.equal(view.names.delivery_on_time_rate, '配送准时率')
      assert.equal(view.names.score_delivery_on_time_rate, '配送准时率')
      assert.ok(view.sources.length >= 1 && view.sources[0].text.length > 0)
      assert.ok(view.decisionKeys.includes('ontime-fake-orders') || view.decisionKeys.length > 0)
      const total = await fresh.trace(run.id, 'G01/total/aggregation_total')
      assert.equal(total.node.kind, 'total')
      assert.deepEqual(total.node.children.map(c => c.id), ['G01/total/weighted', 'G01/total/adjust'])
      assert.ok(total.node.children[0].children.length >= 9, 'the weighted sum lists the item scores')
      assert.equal(await fresh.trace(run.id, 'G01/score/nothing'), null)
      assert.equal(await fresh.trace('run-000000000000', 'G01/total/aggregation_total'), null)
      assert.equal(await fresh.trace('../../etc/passwd', 'x'), null)
    } finally { t.cleanup() }
  })

  test('input problems are refused; a custom input is stored as custom', async () => {
    const t = setup()
    try {
      await assert.rejects(t.runs.compute('no-such-version'), /没有指标库版本/)
      await assert.rejects(t.runs.compute(GZ, { stations: [] }), /至少一个站点/)
      await assert.rejects(t.runs.compute(GZ, { stations: [{ id: 'X' }] }), /需要 id、group 和 measures/)
      const sample = t.service.sample()
      const custom = await t.runs.compute(GZ, { stations: sample.stations.slice(0, 3), facts: {} })
      assert.equal(custom.source, 'custom')
      assert.equal(custom.stations, 3)
      const noSample = new RunStore(t.store, { pipeline: () => t.service.pipeline(), sample: () => null, engineVersion: () => t.service.engineVersion(), dir: join(t.dir, 'other') })
      await assert.rejects(noSample.compute(GZ), /没有样例城市/)
      rmSync(join(t.dir, 'other'), { recursive: true, force: true })
    } finally { t.cleanup() }
  })
})
