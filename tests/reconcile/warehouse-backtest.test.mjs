// Stage H: synthetic warehouse -> backtest -> official file, with and without planted differences.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
const BACKTEST = join(REPO, 'scripts/reconcile/backtest.mjs')
const WAREHOUSE = join(REPO, 'scripts/synthetic/warehouse.mjs')
const OFFICIAL = join(REPO, 'scripts/synthetic/official.mjs')
const CAUSES = ['映射', '规则', '覆盖', '数据批次']

function run(script, args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: REPO })
}

describe('合成数仓回测', { timeout: 180_000 }, () => {
  test('--warehouse 与 --input 同时给时退出码 2', () => {
    const both = run(BACKTEST, ['2026-10', '广州', '--warehouse', 'x.db', '--input', 'y.json', '--official', 'z.csv'])
    assert.equal(both.status, 2, both.stderr)
    assert.match(both.stderr, /--warehouse 和 --input 不能同时给/)
  })

  test('无植入一致率 100%，有植入的差异全部按 manifest 归因', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsa-wh-backtest-'))
    const planted = join(dir, 'planted')
    try {
      const generated = run(WAREHOUSE, [dir, '--city', '广州', '--period', '2026-10', '--stations', '60', '--seed', '20261018'])
      assert.equal(generated.status, 0, generated.stderr)
      const plain = run(OFFICIAL, [dir, '--city', '广州', '--period', '2026-10'])
      assert.equal(plain.status, 0, plain.stderr)
      const runs = join(dir, 'runs')
      const clean = run(BACKTEST, [
        '2026-10', '广州', '--warehouse', join(dir, 'warehouse.db'), '--official', join(dir, 'official.csv'),
        '--runs', runs, '--no-save',
      ])
      assert.equal(clean.status, 0, clean.stdout + clean.stderr)
      assert.match(clean.stdout, /合成数仓数据（不是真实经营数据）/)
      assert.match(clean.stdout, /一致率 100\.00%（60 \/ 60/)
      assert.match(clean.stdout, /取数缺值 0/)

      const again = run(WAREHOUSE, [planted, '--city', '广州', '--period', '2026-10', '--stations', '60', '--seed', '20261018'])
      assert.equal(again.status, 0, again.stderr)
      const plantedOfficial = run(OFFICIAL, [planted, '--plant', '--city', '广州', '--period', '2026-10'])
      assert.equal(plantedOfficial.status, 0, plantedOfficial.stderr)
      const manifest = JSON.parse(readFileSync(join(planted, 'manifest.json'), 'utf8'))
      assert.equal(new Set(manifest.map(item => item.cause)).size, CAUSES.length)
      for (const cause of CAUSES) assert.ok(manifest.some(item => item.cause === cause), cause)
      assert.ok(manifest.filter(item => item.cause === '映射').length >= 2)
      assert.ok(manifest.filter(item => item.cause === '数据批次').length >= 2)
      for (const item of manifest) assert.equal(typeof item.how, 'string')
      assert.equal(new Set(manifest.map(item => item.station)).size, manifest.length)

      const bad = run(BACKTEST, [
        '2026-10', '广州', '--warehouse', join(planted, 'warehouse.db'), '--official', join(planted, 'official.csv'),
        '--runs', join(dir, 'runs-plant'), '--no-save', '--json',
      ])
      assert.equal(bad.status, 1, bad.stderr)
      const record = JSON.parse(bad.stdout)
      const report = record.report
      const plantedIds = new Set(manifest.map(item => item.station))
      assert.equal(report.passed, false)
      assert.equal(report.diffs.length, manifest.length)
      assert.equal(report.agreed, report.stations - manifest.length)
      assert.ok(Math.abs(report.rate - report.agreed / report.stations) < 1e-12)
      assert.ok(report.rate < 0.995)
      const byStation = new Map(report.diffs.map(diff => [diff.station, diff]))
      for (const item of manifest) {
        const diff = byStation.get(item.station)
        assert.ok(diff, item.station)
        const preferred = diff.candidates?.[0]?.cause
        assert.ok(diff.cause === item.cause || preferred === item.cause, `${item.station} 期望 ${item.cause}，实际 ${diff.cause} / ${preferred}`)
      }
      for (const diff of report.diffs) assert.ok(plantedIds.has(diff.station), diff.station)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
