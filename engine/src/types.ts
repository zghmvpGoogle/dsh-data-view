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
}

/** One station for one month. */
export interface StationInput {
  id: string
  name?: string
  /** Grouping attributes used by targets and grade lines, e.g. { 站点难度: 'A', 排名区域: '广州', 城市类型: '老城' }. */
  group: Record<string, string>
  /** Monthly measure values by measure id (library.measures[].id). null = known missing. */
  measures: Record<string, number | null>
  /** Parameters issued per station (灯塔 targets such as X, Y, Z), by param name used in rule params. Keyed by scoring rule id, or '*' for all rules. */
  params?: Record<string, Record<string, number>>
  /** Facts that trigger overrides. */
  facts?: {
    /** Days since the station's first day with > 50 orders (new-station exemption). */
    newStationDays?: number | null
    /** First operating month of the station. */
    firstMonth?: boolean
    /** Approved adjustments (审批调整), free-form, applied as written. */
    approvedAdjustments?: Array<{ rule?: string; score?: number; grade?: string; note: string }>
    /** Graded worst (极差) last month, for consecutive-downgrade rules. */
    previousGrade?: string | null
    [key: string]: unknown
  }
  days?: StationDay[]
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
  /** Grade-level adjustments (调级项): number of grade steps, negative = down. */
  gradeSteps: number
  appliedOverrides: string[]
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
}

/** Collects trace nodes during a run. */
export interface TraceSink { add(trace: Trace): string; get(id: string): Trace | undefined; all(): Record<string, Trace> }
