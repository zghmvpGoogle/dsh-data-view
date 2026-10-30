/** View models derived from one library document (see derive.ts). */
import type { LibrarySummary, SourceBlock } from '../../remote.ts'

/** Which decisions stand behind an object or issue. */
export interface Provenance {
  /** True when any referencing issue was resolved provisionally (by the assistant). */
  provisional: boolean
  /** decisionKey of each such issue. */
  decisionKeys: string[]
}

export interface Anchor { label: string; score: number; x: number; y: number }
export interface TestTotals { total: number; executable: number; passed: number }

export interface MappingRow {
  table: string
  value: string
  note: string
  /** 模型提出 / 分析师, or empty when the row does not say. */
  origin: string
  updatedAt: string
  columns: number
  /** Last verification of the mapping; `synthetic` when it ran on synthetic data (does not count for release). */
  verification: { passed: boolean; synthetic: boolean; text: string } | null
}

export interface ItemModel extends Provenance {
  id: string
  metricId: string | null
  name: string
  category: 'weight' | 'adjust' | 'grade' | string
  categoryName: string
  weight: number | null
  range: [number, number] | null
  template: string
  templateName: string
  direction: string
  unit: string
  definition: string
  /** Display formula written by the extraction (metric.formula.display). */
  formulaDisplay: string
  /** Formula rendered from the executable AST. */
  formulaAst: string
  /** Measure names in the AST that the display formula does not mention. */
  formulaMissing: string[]
  granularity: string
  timeScope: string
  scope: string
  conf: number
  ruleConf: number
  metricConf: number | null
  anchors: Anchor[] | null
  paramsText: string
  sources: string[]
  deps: { id: string; name: string; mapped: boolean }[]
  overrides: string[]
  issues: number[]
  tests: TestTotals
  evaluator: boolean
  confirmed: boolean
}

export interface MeasureModel extends Provenance {
  id: string
  name: string
  aliases: string[]
  aggregation: string
  filter: string
  unit: string
  conf: number
  sources: string[]
  mapping: MappingRow | null
  usedBy: string[]
}

/**
 * How far a decision is settled: `confirmed` (a person pressed 确认), `auto` (confidence ≥ 0.8, passed without review),
 * `pending` (still to review — the only state shown as 代确认).
 */
export type ReviewState = 'confirmed' | 'auto' | 'pending'

/** One alternative reading of a decision and how far it moves the synthetic month (合成数据, only for ordering). */
export interface DecisionAlternativeModel { label: string; gradeStations: number; payout: number; maxStation: number; error?: string }

/** A decision's impact (decisions/<period>.impact.json): the level decides the review state when it is computed. */
export interface DecisionImpactModel {
  level: 'high' | 'medium' | 'low' | 'untested' | 'none'
  gradeStations: number
  payout: number
  alternatives: DecisionAlternativeModel[]
}

export interface DecisionReviewModel {
  state: ReviewState; confidence: number | null; by?: string; at?: string
  /** What settled the state: a person, the impact, or (no usable impact) the confidence. */
  basis?: 'person' | 'impact' | 'confidence'
  impact?: DecisionImpactModel
}

export interface IssueDecision {
  decision: string; rationale: string; decisionKey: string | null
  /** True only while the decision is pending. */
  provisional: boolean
  at: string; by: string
  review: DecisionReviewModel
}

export interface IssueModel {
  id: number
  kind: string
  severity: 'error' | 'warning' | string
  location: string
  problem: string
  original: string
  draft: string
  suggestion: string
  options: string[]
  refs: { id: string; name: string }[]
  sources: string[]
  blockingHint: boolean
  decided: IssueDecision | null
  /** A resolution recorded before the decision-table workflow (not by the assistant). */
  legacy: { at: string; same: boolean } | null
}

export interface OverrideModel extends Provenance {
  id: string; name: string; condition: string; layer: string; change: string; priority: number; conf: number
  targets: string[]; sources: string[]
}

export interface GradeModel extends Provenance {
  id: string; name: string; groupBy: string; conf: number; sources: string[]
  lines: { group: string; target: number; safety: number }[]
  grades: { name: string; rule: string }[]
  template: string; weight: string; deviated: boolean
}

export interface PayoutModel extends Provenance {
  id: string; name: string; kind: string; formula: string; conf: number; sources: string[]
  template: string; weight: string; deviated: boolean
}

export interface DeviationModel {
  id: string; proposal: string | null; before: string; after: string; original: string; reason: string; at: string; targets: string[]
}

export interface LogRow { seq: number; time: string; target: string; field: string; before: string; after: string; reason: string; origin: string; proposal: string; decisionKey: string }

export interface ProposalModel { id: string; changes: number; reason: string; at: string }

export interface TemplateModel { id: string; name: string; usedBy: number; evaluator: boolean; tests: TestTotals }

export interface CaseRow {
  id: string; rule: string; ruleName: string; template: string; input: string; expected: string; got: string | null
  /** pass / fail / none (no evaluator). */
  result: 'pass' | 'fail' | 'none'
  note: string; sources: string[]
}

export type GateState = 'done' | 'active' | 'blocked' | 'todo'
export interface Gate { label: string; detail: string; state: GateState }

export interface LibraryKpi {
  objects: number
  provisional: boolean
  resolved: number
  lowConf: number
  minConf: number
  measures: number
  mapped: number
  /** Mappings verified on real data. */
  verified: number
  /** Mappings verified only on synthetic data. */
  verifiedSynthetic: number
  mappingKnown: boolean
  tests: TestTotals
  issues: number
  issuesDecided: number
  /** Decided issues whose decision is still pending (neither confirmed nor auto-passed). */
  issuesPending: number
  weightSum: number
  counts: { weight: number; adjust: number; grade: number }
  statusChanges: number
}

export interface LibraryModel {
  entry: LibrarySummary | undefined
  versionId: string
  title: string
  file: string
  issuer: string
  extractedBy: string
  extractedAt: string
  confirmationNote: string
  decisionsFile: string
  kpi: LibraryKpi
  items: ItemModel[]
  measures: MeasureModel[]
  issues: IssueModel[]
  overrides: OverrideModel[]
  grades: GradeModel[]
  payouts: PayoutModel[]
  deviations: DeviationModel[]
  proposals: ProposalModel[]
  log: LogRow[]
  templates: TemplateModel[]
  cases: CaseRow[]
  gates: Gate[]
  blocks: Map<string, SourceBlock>
  nameOf: (id: string) => string
}
