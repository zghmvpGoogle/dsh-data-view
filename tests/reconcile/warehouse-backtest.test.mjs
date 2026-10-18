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
      assert.equal(record.synthetic, true, 'a synthetic warehouse run is recorded as synthetic')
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

  // Every 2026-10 version, including ones over several cities (the backtest reads every city in scope) and ones
  // without the worst-ratio exemption (the planted 覆盖 difference uses another override).
  for (const city of ['深圳', '上海', '东莞', '中山', '南昌', '太原', '宁波', '岳阳', '长沙']) {
    test(`${city}：无植入 100%，植入差异全部归因正确`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'dsa-wh-city-'))
      try {
        const gen = args => run(WAREHOUSE, [...args, '--city', city, '--period', '2026-10', '--stations', '60', '--seed', '7'])
        const clean = join(dir, 'clean')
        assert.equal(gen([clean]).status, 0)
        assert.equal(run(OFFICIAL, [clean, '--city', city, '--period', '2026-10']).status, 0)
        const plain = run(BACKTEST, [
          '2026-10', city, '--warehouse', join(clean, 'warehouse.db'), '--official', join(clean, 'official.csv'),
          '--runs', join(dir, 'runs'), '--no-save',
        ])
        assert.equal(plain.status, 0, plain.stdout + plain.stderr)
        assert.match(plain.stdout, /一致率 100\.00%/)

        const planted = join(dir, 'planted')
        assert.equal(gen([planted]).status, 0)
        const made = run(OFFICIAL, [planted, '--plant', '--city', city, '--period', '2026-10'])
        assert.equal(made.status, 0, made.stderr)
        const manifest = JSON.parse(readFileSync(join(planted, 'manifest.json'), 'utf8'))
        for (const cause of CAUSES) assert.ok(manifest.some(item => item.cause === cause), cause)
        const bad = run(BACKTEST, [
          '2026-10', city, '--warehouse', join(planted, 'warehouse.db'), '--official', join(planted, 'official.csv'),
          '--runs', join(dir, 'runs-plant'), '--no-save', '--json',
        ])
        const { report } = JSON.parse(bad.stdout)
        assert.equal(report.diffs.length, manifest.length)
        const byStation = new Map(report.diffs.map(diff => [diff.station, diff]))
        for (const item of manifest) {
          const diff = byStation.get(item.station)
          assert.ok(diff && (diff.cause === item.cause || diff.candidates?.[0]?.cause === item.cause), `${item.station} 期望 ${item.cause}，实际 ${diff?.cause}`)
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})
