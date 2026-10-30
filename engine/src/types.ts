// Contract of @dsa/engine: pure functions from a library (dsa-metric-library/2) plus one month of
// station inputs to scores, grades and payouts, with a trace for every number.
// No dsh dependencies; runs under plain node (type stripping), so no enums or parameter properties.

import type { LibraryDoc } from '../../library-host/src/types.ts'
export type { LibraryDoc }

/** Why a value could not be computed. */
export interface Missing { kind: 'missing-measure' | 'missing-param' | 'divide-by-zero' | 'not-assessed' | 'no-evaluator' | 'locked'; detail: string }

/** One day of a station's data, for day-level overrides (must-day, bad weather, special day). */
export interface StationDay {
  date: string
  measures: Record<string, number | null>
  flags?: { badWeather?: 'bad' | 'severe' | null; specialDay?: boolean; mustDay?: boolean }
  /** Share (0-1) of the day's orders marked as peak-hour bad-weather orders; picks the bad-weather target band. */
  peakBadOrderShare?: number | null
  /** That day's schedule capacity rate; derived from the day's measures when absent. */
  capacityRate?: number | null
}

/** One station for one month. */
export interface StationInput {
  id: string
  name?: string
  /**
   * Grouping attributes used by targets and grade lines, e.g. { 站点难度: 'A', 新老城: '老城', 站点类型: 'A类站点', 排名区域: '广州-A', 城市: '广州' }.
   * 排名区域 defaults to `<city>-<difficulty>` before the mailed list arrives (decision ranking-regions); 站点类型 other than 'A类站点' means no A-rider items;
   * 站点类型 '测试站点' (or facts.testSite) takes no part in a scheme that excludes test sites (override_test_sites_excluded);
   * 城市 is the station's own city, read by the new-city clause (override_new_city_effective_capacity.change.cities) of a multi-city scheme.
   */
  group: Record<string, string>
  /** Monthly measure values by measure id (library.measures[].id). null = known missing. */
  measures: Record<string, number | null>
  /** Parameters issued per station (灯塔 targets such as X, Y, Z), by param name used in rule params. Keyed by scoring rule id, or '*' for all rules. */
  params?: Record<string, Record<string, number>>
  /** Facts that trigger overrides. */
  facts?: {
    /** Days since the station's first day with > 50 orders, counting that day as day 1 (new-station exemption: <= 14). */
    newStationDays?: number | null
    /** Date (YYYY-MM-DD) of that first day; derived from the last entry of `days` and newStationDays when absent. */
    newStationFirstDate?: string | null
    /** Force the 60-day weight migration (mid-month switched or replaced stations). */
    weightMigration?: boolean
    /** Must-day factor n (2-5) announced for this month, when the library has must-days. */
    mustDayFactor?: number | null
    /** Station takes part in the ground-promotion pilot (筹建站员工地推试点); the item is only assessed then. */
    groundPromotion?: boolean
    /** Ground-promotion data per road area; without it the station counts as one road area. */
    roadAreas?: Array<{ recruits: number; orders: number }>
    /** First operating month of the station. */
    firstMonth?: boolean
    /** Approved adjustments (审批调整), free-form, applied as written. */
    approvedAdjustments?: Array<{ rule?: string; score?: number; grade?: string; note: string }>
    /** Graded worst (极差) last month, for consecutive-downgrade rules. */
    previousGrade?: string | null
    /** The station is a test site; a scheme that excludes test sites leaves it out of scoring, grading and the bonus pool. */
    testSite?: boolean
    [key: string]: unknown
  }
  days?: StationDay[]
  /** Last month, for improvement metrics (本月对比上月) and 持续改善 exemption. */
  previous?: {
    measures?: Record<string, number | null>
    /** Last month's improvement values by improvement metric id (e.g. red_light_improvement). */
    improvement?: Record<string, number | null>
    /** The month before last; when `improvement` is not given, last month's improvement is computed from it. */
    previous?: { measures?: Record<string, number | null> }
  }
}

/** A city-month run. */
export interface CityInput {
  versionId: string
  stations: StationInput[]
  /** City-level facts, e.g. worst-ratio share computed elsewhere, accident waivers. */
  facts?: Record<string, unknown>
}

/** Trace node: every computed number has one. Ids are stable: `<stationId>/<kind>/<objectId>`. */
export interface Trace {
  id: string
  kind: 'measure' | 'metric' | 'score' | 'override' | 'total' | 'grade' | 'payout'
  /** Library object id the step evaluates (metric, scoring rule, override, grade rule, payout rule). */
  object: string
  /** Inputs by name with their values and the trace ids they came from. */
  inputs: Array<{ name: string; value: unknown; from?: string }>
  /** Human-readable formula or rule applied, Chinese. */
  rule: string
  /** Overrides that changed this step, in order. */
  overrides: string[]
  /** decisionKey of every provisional decision this step relies on (from validationIssues refs). */
  decisionKeys: string[]
  value: unknown
  missing?: Missing
}

export interface Computed<T = number> { value: T | null; missing?: Missing; trace: string }

/** Per scoring rule result for a station. */
export interface ItemScore {
  rule: string
  item: string
  category: 'weight' | 'adjust' | 'grade_adjust' | string
  /** Weight from the library, and after reweighting overrides. */
  weight: number | null
  effectiveWeight: number | null
  assessed: boolean
  /** Metric value the score is based on. */
  metric: Computed
  score: Computed
}

export interface StationScore {
  station: string
  items: ItemScore[]
  /** Σ score × effectiveWeight ÷ weightScale. */
  weighted: Computed
  /** Σ adjust items (after clamping). */
  adjust: Computed
  total: Computed
  /** Grade-level adjustments (调级项): number of grade steps, negative = down. 'to_worst' counts as -3 (the ladder has 4 grades). */
  gradeSteps: number
  appliedOverrides: string[]
  /** Overrides that could not run for this station, with reason (never silently ignored). */
  skipped?: Array<{ object: string; reason: string }>
  /** Triggered 调级 items in library order; 'to_worst' drops straight to the lowest grade. */
  gradeAdjust?: Array<{ rule: string; steps: 1 | 'to_worst' }>
  /** Grade fixed by an approved adjustment (facts.approvedAdjustments[].grade), applied by overrides-grade. */
  approvedGrade?: string | null
  /** Trace id of the total. */
  trace?: string
}

export interface StationGrade {
  station: string
  grade: string | null
  /** Grade before 调级 / overrides. */
  baseGrade: string | null
  line: { targetLine: number; safetyLine: number } | null
  rankPosition: number | null
  /** Ranking region the station was ranked in (null if not ranked). */
  region?: string | null
  /** Grade steps applied (调级), negative = down. */
  steps?: number
  trace: string
}

export interface StationPayout { station: string; multiple: number | null; bonus: number; penalty: number; net: number; trace: string }

export interface PayoutResult {
  pool: Computed
  stations: StationPayout[]
  /** Penalties collected from 极差 stations, flowing into the pool. */
  penaltyIntoPool: number
  /** Part of the pool nobody could receive (no 优秀/良好/合格 station). */
  undistributed?: number
  /** Accident-waiver outcome per station (only when accident deductions were supplied). */
  accidentDeducted?: number
  /** Payout parts that could not be executed, with reason. */
  skipped?: Array<{ object: string; reason: string }>
}

export interface CityResult {
  versionId: string
  scores: StationScore[]
  grades: StationGrade[]
  payout: PayoutResult
  traces: Record<string, Trace>
  /** Rules or overrides that could not be executed, with reason. */
  skipped: Array<{ object: string; reason: string }>
  /** Stations left out of the run by a scope override (test sites), with the override and the decisions behind it. Absent when none. */
  excluded?: Array<{ station: string; override: string; reason: string; decisionKeys: string[]; trace: string }>
  /** Executors whose library object cites a clause text they were not reviewed against (engine/src/executors.ts): the run needs an engineer before it can settle. Absent when every clause is registered. */
  clauseReview?: Array<{ executor: string; object: string; fingerprint: string; source: string[] }>
}

/** Collects trace nodes during a run. */
export interface TraceSink { add(trace: Trace): string; get(id: string): Trace | undefined; all(): Record<string, Trace> }
