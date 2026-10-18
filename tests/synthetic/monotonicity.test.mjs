// Property check on every city library: making a station's ratio metric better (cutting a measure that only
// hurts it by 20%) never lowers that weight item's score. 合成数据，不是真实经营数据。
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runCity } from '../../engine/src/index.ts'
import { generateTruth } from '../../scripts/synthetic/warehouse.mjs'
import { readJson } from './helpers.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const PERIOD = '2026-10'
const cities = readdirSync(join(ROOT, 'data/library', PERIOD), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)

/** A measure of a `num / den` metric that only makes it worse, so cutting it makes the metric better. */
function hurtingMeasure(lib, metric) {
  const ast = metric?.formula?.ast
  if (!ast || ast.op !== 'div' || !ast.args?.[1]?.ref) return null
  const den = ast.args[1].ref
  const signed = []
  const walk = (n, sign) => {
    if (n.ref) signed.push([n.ref, sign])
    else if (n.op === 'add') n.args.forEach(a => walk(a, sign))
    else if (n.op === 'sub') n.args.forEach((a, i) => walk(a, i === 0 ? sign : -sign))
    else if (n.op === 'mul' && n.args.length === 2 && n.args[1].const > 0) walk(n.args[0], sign)
  }
  walk(ast.args[0], 1)
  const lower = metric.direction !== 'higher'
  return signed.find(([r, sg]) => r !== den && (lower ? sg > 0 : sg < 0) && lib.measures.some(m => m.id === r))?.[0] ?? null
}

const itemScore = (result, station, rule) =>
  result.scores.find(x => x.station === station).items.find(i => i.rule === rule)?.score.value

test('各城市：比率指标变好，权重项得分不降', { timeout: 300_000 }, () => {
  let checks = 0
  let rose = 0
  const fails = []
  for (const city of cities) {
    const lib = readJson(ROOT, `data/library/${PERIOD}/${city}/library.json`)
    const truth = generateTruth({ city, period: PERIOD, stations: 24, seed: 9 })
    const base = runCity(lib, truth)
    for (const rule of lib.scoringRules.filter(r => r.category === 'weight')) {
      const metric = lib.metrics.find(m => m.id === rule.metric)
      const measure = hurtingMeasure(lib, metric)
      if (!measure) continue
      for (const station of truth.stations.slice(0, 12)) {
        const v = station.measures[measure]
        if (!(v > 0)) continue
        const input = structuredClone(truth)
        const s = input.stations.find(x => x.id === station.id)
        s.measures[measure] = Math.floor(v * 0.8)
        if (s.days) for (const d of s.days) delete d.measures?.[measure]
        const before = itemScore(base, station.id, rule.id)
        const after = itemScore(runCity(lib, input), station.id, rule.id)
        checks++
        if (before != null && after == null) fails.push(`${city} ${station.id} ${rule.id}: 得分变为空`)
        else if (before != null && after < before - 1e-9) fails.push(`${city} ${station.id} ${rule.id} ${measure} ${v}→${s.measures[measure]}: ${before} → ${after}`)
        else if (before != null && after > before + 1e-9) rose++
      }
    }
  }
  assert.deepEqual(fails, [])
  assert.ok(checks >= 200, `检查次数太少：${checks}`)
  assert.ok(rose >= checks / 2, `得分上升太少，扰动可能没有生效：${rose} / ${checks}`)
})
