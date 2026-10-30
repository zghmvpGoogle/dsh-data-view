// City-month runner: score every station -> grade -> payout, collecting traces and skipped rules.

import type { CityInput, CityResult, LibraryDoc, StationInput } from './types.ts'
import { scoreStation } from './aggregate.ts'
import { decisionKeysOf, tid } from './decisions.ts'
import { skippedOverrides } from './overrides.ts'
import { clauseReview, overrideOf } from './executors.ts'
import { gradeStations } from './grade.ts'
import { computePayout } from './payout.ts'
import type { PayoutFacts } from './payout.ts'
import { createTraceSink } from './trace.ts'
import type { TraceSink } from './types.ts'

/**
 * Scope override override_test_sites_excluded (decision test-sites-excluded): the scheme does not cover test sites, so a station whose
 * group 站点类型 is 测试站点 (or whose facts.testSite is true) is left out of scoring, grading, the bonus pool and penalties.
 * Each one gets a trace and an entry in `excluded`; a library without the override keeps every station.
 */
export function splitTestSites(lib: LibraryDoc, stations: StationInput[], sink: TraceSink): { stations: StationInput[]; excluded: NonNullable<CityResult['excluded']> } {
  const override = overrideOf(lib, 'test_sites_excluded')
  if (!override) return { stations, excluded: [] }
  const type = override.change?.group?.['站点类型'] ?? '测试站点'
  const isTest = (st: StationInput): boolean => st.group?.['站点类型'] === type || st.facts?.testSite === true
  const keys = decisionKeysOf(lib, [override.id])
  const excluded: NonNullable<CityResult['excluded']> = []
  for (const st of stations.filter(isTest)) {
    const reason = `${override.change?.text ?? '测试站点不参加本方案'}（决策 ${keys.join('、') || override.id}）`
    const trace = tid(st.id, 'override', override.id)
    sink.add({
      id: trace, kind: 'override', object: override.id,
      inputs: [{ name: '站点类型', value: st.group?.['站点类型'] ?? null }, { name: 'testSite', value: st.facts?.testSite ?? null }],
      rule: `${override.name}：该站点不参加考核、评级、奖金包和扣罚`, overrides: [], decisionKeys: keys, value: 'excluded',
    })
    excluded.push({ station: st.id, override: override.id, reason, decisionKeys: keys, trace })
  }
  return { stations: stations.filter(st => !isTest(st)), excluded }
}

/**
 * Run one city-month. City facts understood: `accidentDeductions` (see PayoutFacts) and `excludeMeasures`.
 * Skipped entries are de-duplicated by object + reason.
 */
export function runCity(lib: LibraryDoc, input: CityInput): CityResult {
  const sink = createTraceSink()
  const skipped: CityResult['skipped'] = [...skippedOverrides(lib)]
  const { stations, excluded } = splitTestSites(lib, input.stations, sink)
  for (const e of excluded) skipped.push({ object: `${e.station}/${e.override}`, reason: e.reason })
  const scores = stations.map(st => scoreStation(lib, st, sink))
  for (const sc of scores) for (const s of sc.skipped ?? []) skipped.push(s)
  const grades = gradeStations(lib, scores, stations, sink, { skipped })
  const payoutFacts: PayoutFacts = {}
  if (Array.isArray(input.facts?.accidentDeductions)) payoutFacts.accidentDeductions = input.facts.accidentDeductions as PayoutFacts['accidentDeductions']
  if (Array.isArray(input.facts?.excludeMeasures)) payoutFacts.excludeMeasures = input.facts.excludeMeasures as string[]
  const payout = computePayout(lib, grades, scores, stations, sink, payoutFacts)
  for (const s of payout.skipped ?? []) skipped.push(s)
  const seen = new Set<string>()
  const unique = skipped.filter(s => {
    const key = `${s.object}\u0000${s.reason}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const review = clauseReview(lib)
  return { versionId: input.versionId, scores, grades, payout, traces: sink.all(), skipped: unique, ...(excluded.length ? { excluded } : {}), ...(review.length ? { clauseReview: review } : {}) }
}
