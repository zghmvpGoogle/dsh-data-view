// City-month runner: score every station -> grade -> payout, collecting traces and skipped rules.

import type { CityInput, CityResult, LibraryDoc } from './types.ts'
import { scoreStation } from './aggregate.ts'
import { skippedOverrides } from './overrides.ts'
import { gradeStations } from './grade.ts'
import { computePayout } from './payout.ts'
import type { PayoutFacts } from './payout.ts'
import { createTraceSink } from './trace.ts'

/**
 * Run one city-month. City facts understood: `accidentDeductions` (see PayoutFacts) and `excludeMeasures`.
 * Skipped entries are de-duplicated by object + reason.
 */
export function runCity(lib: LibraryDoc, input: CityInput): CityResult {
  const sink = createTraceSink()
  const skipped: CityResult['skipped'] = [...skippedOverrides(lib)]
  const scores = input.stations.map(st => scoreStation(lib, st, sink))
  for (const sc of scores) for (const s of sc.skipped ?? []) skipped.push(s)
  const grades = gradeStations(lib, scores, input.stations, sink, { skipped })
  const payoutFacts: PayoutFacts = {}
  if (Array.isArray(input.facts?.accidentDeductions)) payoutFacts.accidentDeductions = input.facts.accidentDeductions as PayoutFacts['accidentDeductions']
  if (Array.isArray(input.facts?.excludeMeasures)) payoutFacts.excludeMeasures = input.facts.excludeMeasures as string[]
  const payout = computePayout(lib, grades, scores, input.stations, sink, payoutFacts)
  for (const s of payout.skipped ?? []) skipped.push(s)
  const seen = new Set<string>()
  const unique = skipped.filter(s => {
    const key = `${s.object}\u0000${s.reason}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return { versionId: input.versionId, scores, grades, payout, traces: sink.all(), skipped: unique }
}
