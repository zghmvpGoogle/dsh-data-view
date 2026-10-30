// Decision impact (review §6.7, scripts/library/decision-impact.mjs): every decision of the table has an impact entry
// computed from the current table, libraries and engine (合成数据, only for ordering); the levels follow the thresholds;
// the alternatives written in the table are well formed; the engine reads the switches those alternatives set.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { patchProblem } from '../../scripts/library/apply-decisions-core.mjs'
import { applyAlternative, compareRuns, IMPACT_FORMAT, IMPACT_THRESHOLDS, impactInputs, impactLevel } from '../../scripts/library/decision-impact.mjs'
import { scoreTemplate } from '../../engine/src/templates.ts'
import { REPO } from './temp-library.mjs'

const PERIOD = '2026-10'
const table = JSON.parse(readFileSync(join(REPO, 'data/library/decisions', `${PERIOD}.json`), 'utf8'))
const impact = JSON.parse(readFileSync(join(REPO, 'data/library/decisions', `${PERIOD}.impact.json`), 'utf8'))

describe('decision impact', () => {
  test('the impact file is current: same table, libraries and engine (else rerun the script)', () => {
    assert.equal(impact.format, IMPACT_FORMAT)
    assert.deepEqual(impact.inputs, impactInputs(PERIOD), `过期：node scripts/library/decision-impact.mjs --period ${PERIOD}`)
    assert.match(impact.basis, /合成数据，仅用于排序/)
  })

  test('every decision has an impact with numbers, and its level follows the thresholds', () => {
    assert.deepEqual(Object.keys(impact.decisions).sort(), table.decisions.map(d => d.key).sort())
    for (const [key, d] of Object.entries(impact.decisions)) {
      for (const field of ['gradeStations', 'totalStations', 'payout', 'maxStation']) assert.equal(typeof d[field], 'number', `${key}.${field}`)
      const effects = d.alternatives.flatMap(a => Object.values(a.cities).map(e => ({ ...e, ...(a.source === 'derived' ? { derived: true } : {}) })))
      assert.equal(d.level, impactLevel(effects), key)
      if (d.level === 'none') assert.match(d.note, /没有可计算的备选/, key)
    }
    const counts = Object.values(impact.decisions).reduce((c, d) => ({ ...c, [d.level]: (c[d.level] ?? 0) + 1 }), {})
    assert.ok(counts.high >= 1 && (counts.none ?? 0) <= 3, JSON.stringify(counts))
  })

  test('alternatives in the table are well formed and name objects the library has', () => {
    const lib = JSON.parse(readFileSync(join(REPO, 'data/library/2026-10/广州/library.json'), 'utf8'))
    for (const d of table.decisions.filter(x => x.alternatives)) {
      assert.ok(Array.isArray(d.alternatives) && d.alternatives.length, d.key)
      for (const alt of d.alternatives) {
        assert.match(alt.label, /\S/, d.key)
        for (const patch of alt.patches) {
          if (patch.op === 'remove') assert.ok(patch.target, d.key)
          else assert.equal(patchProblem(patch), null, d.key)
        }
        if (!alt.patches.length) assert.match(alt.note ?? '', /\S/, `${d.key}: an alternative that changes nothing says why`)
        if (!d.appliesTo || d.appliesTo.includes('广州')) applyAlternative(lib, alt.patches)
      }
    }
  })

  test('compareRuns counts grade, total and payout differences; the levels', () => {
    const run = (grade, total, net) => ({ grades: [{ station: 'a', grade }], scores: [{ station: 'a', total: { value: total } }], payout: { stations: [{ station: 'a', net }] } })
    assert.deepEqual(compareRuns(run('合格', 80, 100), run('合格', 80, 100)), { gradeStations: 0, totalStations: 0, payout: 0, maxStation: 0 })
    assert.deepEqual(compareRuns(run('合格', 80, 100), run('极差', 60, -400)), { gradeStations: 1, totalStations: 1, payout: 500, maxStation: 500 })
    assert.equal(impactLevel([]), 'none')
    assert.equal(impactLevel([{ gradeStations: IMPACT_THRESHOLDS.gradeStations, totalStations: 9, payout: 0 }]), 'high')
    assert.equal(impactLevel([{ gradeStations: 0, totalStations: 0, payout: IMPACT_THRESHOLDS.payout }]), 'high')
    assert.equal(impactLevel([{ error: '算不出' }]), 'high')
    assert.equal(impactLevel([{ gradeStations: 1, totalStations: 2, payout: 30 }]), 'medium')
    assert.equal(impactLevel([{ gradeStations: 0, totalStations: 0, payout: 0, exercised: true }]), 'low')
    assert.equal(impactLevel([{ gradeStations: 0, totalStations: 0, payout: 0, exercised: true, derived: true }]), 'untested', 'undoing the patches says nothing about the other reading')
    assert.equal(impactLevel([{ gradeStations: 0, totalStations: 0, payout: 0, exercised: false }]), 'untested')
  })

  test('the engine reads the switches the alternatives set (absent = the current decision)', () => {
    const rule = { template: 'daily_breach_penalty', params: { threshold: 0.001, perDay: -2, monthlyCap: -10 } }
    assert.equal(scoreTemplate(rule, [0.001, 0.002], {}).value, -2, 'cancel-threshold: at the threshold is not a breach')
    assert.equal(scoreTemplate({ ...rule, params: { ...rule.params, atThreshold: true } }, [0.001, 0.002], {}).value, -4)
  })
})

test('a decision table changed after the impact was computed is reviewed by confidence until the script runs again', async () => {
  const { tempLibrary } = await import('./temp-library.mjs')
  const { writeFileSync } = await import('node:fs')
  const t = tempLibrary()
  try {
    assert.equal(t.store.decisionReview(PERIOD, 'duration-2.1km-direction').state, 'pending', 'high impact')
    const file = join(t.root, 'decisions', `${PERIOD}.json`)
    writeFileSync(file, readFileSync(file, 'utf8').replace('"note":', '"note" :'))
    t.store.invalidate()
    const review = t.store.decisionReview(PERIOD, 'duration-2.1km-direction')
    assert.deepEqual([review.state, review.basis, review.impact], ['auto', 'confidence', undefined])
  } finally { t.cleanup() }
})
