// Executors and the clauses they implement (review §6.4.2–3). The engine finds the library objects it executes specially
// by their `kind` (overrides, grade rules) or by a mark (`violation`, `groundPromotionGate` on
// scoring rules), never by object id; the decision table's `engineBindings` writes those fields into every city library
// (scripts/library/apply-decisions-core.mjs). Each executor registers the clause it was written for: the fingerprint of
// the normalized source text its library object cites (clause-fingerprints.ts). A run whose library cites a clause text
// no executor was reviewed against carries `clauseReview`, and a settlement of it cannot be published.

import { createHash } from 'node:crypto'
import { CLAUSE_FINGERPRINTS } from './clause-fingerprints.ts'
import type { LibraryDoc } from './types.ts'

/** Override kinds, each with one executor in overrides.ts, overrides-grade.ts, grade.ts, payout.ts or run.ts. */
export const OVERRIDE_KINDS = [
  'new_station_exemption', 'low_achievement_as_met', 'weight_migration', 'new_city_capacity', 'first_month_grade',
  'new_station_no_penalty', 'new_station_independent', 'must_day', 'bad_weather_target', 'bad_weather_blend',
  'bad_weather_no_exclusion', 'special_day', 'worst_ratio_exemption', 'violation_no_exemption', 'consecutive_downgrade',
  'approved_adjustment', 'test_sites_excluded',
] as const
export type OverrideKind = typeof OVERRIDE_KINDS[number]

/** Grade rule kinds: the monthly grade (score lines and forced ranking) and the special-day grade bands. */
export const GRADE_KINDS = ['monthly', 'special_day'] as const
export type GradeKind = typeof GRADE_KINDS[number]

/** Marks on scoring rules: a triggered downgrade of a `violation` rule makes a violator; `groundPromotionGate` scores only ground-promotion pilot stations. */
export const MARKS = ['violation', 'groundPromotionGate'] as const
export type Mark = typeof MARKS[number]

/** Payout rules with an executor of their own in payout.ts (still found by id: their `kind` is the payout category). */
export const PAYOUT_EXECUTORS = ['payout_bonus_pool', 'payout_allocation', 'payout_penalty', 'payout_accident_waiver'] as const

/** The override of a kind, if the library has one. */
export function overrideOf(lib: LibraryDoc, kind: OverrideKind): any | undefined {
  return (lib.overrides ?? []).find((o: any) => o.kind === kind)
}

/** The grade rule of a kind, if the library has one. */
export function gradeRuleOf(lib: LibraryDoc, kind: GradeKind): any | undefined {
  return (lib.gradeRules ?? []).find((g: any) => g.kind === kind)
}

/** Ids of the scoring rules carrying a mark, in library order. */
export function markedRules(lib: LibraryDoc, mark: Mark): string[] {
  return (lib.scoringRules ?? []).filter((r: any) => r[mark] === true).map((r: any) => r.id)
}

/** Every (executor, library object) pair the library binds. */
export function executorObjects(lib: LibraryDoc): Array<{ executor: string; object: any }> {
  const out: Array<{ executor: string; object: any }> = []
  for (const kind of OVERRIDE_KINDS) { const o = overrideOf(lib, kind); if (o) out.push({ executor: `override:${kind}`, object: o }) }
  for (const kind of GRADE_KINDS) { const g = gradeRuleOf(lib, kind); if (g) out.push({ executor: `grade:${kind}`, object: g }) }
  for (const mark of MARKS) for (const r of (lib.scoringRules ?? []).filter((x: any) => x[mark] === true)) out.push({ executor: `mark:${mark}`, object: r })
  for (const id of PAYOUT_EXECUTORS) { const p = (lib.payoutRules ?? []).find((x: any) => x.id === id); if (p) out.push({ executor: `payout:${id}`, object: p }) }
  return out
}

/**
 * The clause text an object cites, normalized: its source blocks in citation order, whitespace removed, every number
 * replaced by `#`. Numbers are not part of the clause: they reach the library as parameters and decisions, and the
 * engine reads them from there; a changed number does not need an engineer, a changed sentence does.
 */
export function clauseText(lib: LibraryDoc, object: any): string {
  const blocks = new Map((lib.sourceBlocks ?? []).map((b: any) => [b.id, b.text]))
  return (object?.meta?.source ?? []).map((id: string) => String(blocks.get(id) ?? '')).join('\n').replace(/\s+/g, '').replace(/\d+(?:\.\d+)?/g, '#')
}

/** sha256 of the normalized clause text, first 16 hex digits. */
export function clauseFingerprint(lib: LibraryDoc, object: any): string {
  return createHash('sha256').update(clauseText(lib, object)).digest('hex').slice(0, 16)
}

export interface ClauseReview { executor: string; object: string; fingerprint: string; source: string[] }

/** Executors whose library object cites a clause text they were not reviewed against (empty: every clause is registered). */
export function clauseReview(lib: LibraryDoc, registry: Record<string, Record<string, string>> = CLAUSE_FINGERPRINTS): ClauseReview[] {
  return executorObjects(lib)
    .map(({ executor, object }) => ({ executor, object: object.id as string, fingerprint: clauseFingerprint(lib, object), source: [...(object.meta?.source ?? [])] }))
    .filter(r => !registry[r.executor]?.[r.fingerprint])
}

/** Days in the month of the library's period (`scheme.period` YYYY-MM). */
export function periodDays(lib: LibraryDoc): number {
  const m = /^(\d{4})-(\d{2})$/.exec(String(lib.scheme?.period ?? ''))
  if (!m) throw new Error(`指标库的 scheme.period 不是 YYYY-MM：${String(lib.scheme?.period)}`)
  return new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate()
}
