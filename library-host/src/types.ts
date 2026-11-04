// Contract between @dsa/library-host (Host) and its consumers (@dsa/tools, @dsa/client-ui).
// The library documents themselves follow data/library/<period>/<city>/library.json
// (format dsa-metric-library/2); they are passed through as plain JSON.

/** One entry of data/library/index.json. */
export interface LibraryIndexEntry {
  versionId: string
  label: string
  schemeId: string
  subject: string
  scope: { entity: string; values: string[] }
  period: string
  range: { from: string; to: string }
  dir: string
  state: 'draft' | 'current' | 'archived' | string
  logSeq: number
  importedAt: string
}

/** Summary returned by dsaLibrary.list(). */
export interface LibrarySummary extends LibraryIndexEntry {
  /** scheme.confirmation.provisional of the library: decisions made by the assistant on the user's behalf. */
  provisional: boolean
  counts: { objects: number; issues: number; openIssues: number; provisionalIssues: number }
}

/** A library document as stored on disk (dsa-metric-library/2). Kept loose on purpose. */
export interface LibraryDoc {
  format: string
  scheme: Record<string, any>
  sourceBlocks: SourceBlock[]
  entities: any[]
  measures: any[]
  metrics: any[]
  targets: any[]
  scoringRules: any[]
  aggregation: any
  gradeRules: any[]
  payoutRules: any[]
  overrides: any[]
  validationIssues: any[]
  testCases: any[]
  changeLog: any[]
}

export interface SourceBlock { id: string; block: number; cell: { r: number; c: number } | null; section: string; text: string }

/** Kind of a library object: which top-level array it lives in. */
export type ObjectKind = 'entity' | 'measure' | 'metric' | 'target' | 'scoringRule' | 'aggregation' | 'gradeRule' | 'payoutRule' | 'override' | 'testCase'

/** dsaLibrary.object(): an object plus everything needed to explain it. */
export interface LibraryObjectView {
  kind: ObjectKind
  object: any
  /** sourceBlocks referenced by object.meta.source, in order. */
  sources: SourceBlock[]
  /** validationIssues whose refs include the object id. */
  issues: any[]
  /** decisionKey of each resolved issue above. */
  decisionKeys: string[]
  /** True when any referencing issue was resolved provisionally (by the assistant). */
  provisional: boolean
  /** changeLog entries whose target is the object id, newest first. */
  changes: any[]
}

/** dsaLibrary.source(): the original scheme text at an address (b12, b12r3c4, b12i2, optional _n suffix). */
export interface SourceView {
  address: string
  section: string | null
  text: string
  /** Neighbouring blocks for context (same section), may be empty. */
  context: SourceBlock[]
}

/** One decision or engine interpretation in data/library/decisions/<period>.json. */
export interface DecisionEntry {
  key: string
  /** Chinese title shown in the UI (12–20 characters). Omitted entries fall back to the decision text; the bare key is not the label. */
  title?: string
  decision: string
  rationale: string
  /** 0–1, how sure the assistant was; at or above 0.8 the decision passes without review. */
  confidence?: number
}

/** The decision table data/library/decisions/<period>.json, passed through. Entries may carry `title`. */
export type DecisionTable = Record<string, any> & {
  decisions?: DecisionEntry[]
  interpretations?: DecisionEntry[]
}

/**
 * How far one decision of the table is settled. `confirmed`: a person pressed 确认 (decisions/<period>.confirmations.json).
 * `auto`: its computed impact is medium or low, or (no usable impact) its confidence is at least AUTO_PASS_CONFIDENCE. `engine`: an engine interpretation (the table's
 * `interpretations`), the engine's fixed reading where the text is silent; no issue, not in 审核队列, not 代确认.
 * `pending`: none of these (a high-impact decision stays pending whatever its confidence) — the only state shown as 代确认.
 */
export type DecisionReviewState = 'confirmed' | 'auto' | 'engine' | 'pending'

/**
 * Impact level of a decision (scripts/library/decision-impact.mjs, synthetic data, only for ordering): `high` an
 * alternative moves ≥ 3 grades or ≥ 1,000 元 (or cannot be computed); `medium` it moves something below that; `low` no
 * alternative changes anything; `untested` the synthetic month never reaches the objects it changes; `none` no
 * alternative could be computed.
 */
export type DecisionImpactLevel = 'high' | 'medium' | 'low' | 'untested' | 'none'

/** One alternative's largest effect over the cities. */
export interface DecisionAlternativeEffect {
  label: string
  decision?: string
  gradeStations: number
  totalStations: number
  payout: number
  maxStation: number
  error?: string
}

export interface DecisionImpactSummary {
  level: DecisionImpactLevel
  gradeStations: number
  totalStations: number
  payout: number
  maxStation: number
  alternatives: DecisionAlternativeEffect[]
  note?: string
}

/** decisions/<period>.impact.json. */
export interface DecisionImpactFile {
  format: 'dsa-decision-impact/1'
  period: string
  basis: string
  /** Hashes of what it was computed from; `table` must match the current decision table for the file to be used. */
  inputs?: { table?: string }
  decisions: Record<string, {
    level: DecisionImpactLevel; gradeStations: number; totalStations: number; payout: number; maxStation: number; note?: string
    alternatives: { label: string; decision?: string; source: string; cities: Record<string, { gradeStations?: number; totalStations?: number; payout?: number; maxStation?: number; exercised?: boolean; error?: string }> }[]
  }>
}

/** The review of one decision, overlaid on `issue.resolution.review` when a library is read. */
export interface DecisionReview {
  key: string
  state: DecisionReviewState
  confidence: number | null
  /** What settled the state: a person, the computed impact, or (no usable impact) the confidence. */
  basis?: 'person' | 'impact' | 'confidence'
  /** The decision's impact on the synthetic month (only for ordering and the level), when it was computed. */
  impact?: DecisionImpactSummary
  /** Who confirmed and when; only for `confirmed`. */
  by?: string
  at?: string
}

/** decisions/<period>.confirmations.json: decisions a person confirmed. The decision table itself is not changed. */
export interface DecisionConfirmations {
  format: 'dsa-decision-confirmations/1'
  period: string
  confirmed: Record<string, { by: string; at: string; sessionId?: string }>
}

/** JSON value: the Remote wire carries no `any`. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

/** The wire form of a contract type: every `any` becomes JsonValue (Typert rejects unconstrained data). */
export type Wire<T> = 0 extends (1 & T) ? JsonValue
  : T extends (infer U)[] ? Wire<U>[]
  : T extends object ? { [K in keyof T]: Wire<T[K]> }
  : T

/** Lifecycle of a decision-change proposal (data/library/proposals/dp-*.json). */
export type ProposalStatus = 'pending' | 'needs-patch' | 'applied' | 'rejected' | 'failed'

/** What the user asked to change on one decision or interpretation. */
export interface ProposalInput {
  /** Key of the decision, or of the interpretation, in the decision table. */
  key: string
  /** Decision table period; omitted uses the period of the current library versions. */
  period?: string
  /** New decision text; omitted keeps the current one. */
  decision?: string
  /** New rationale; omitted keeps the current one. */
  rationale?: string
  /** Patch ops in the apply-decisions format; an op on the same target and path replaces the current one, others are appended. */
  patches?: any[]
  /** The user feedback that triggered the proposal. */
  feedback: string
  /** Validation issue the feedback was raised on, when it came from the review queue. */
  issueId?: number
  /** Library version of that issue. */
  versionId?: string
  /** Who raised it; omitted is the assistant. */
  createdBy?: 'assistant' | 'user'
  /** An existing needs-patch proposal to complete instead of creating a new one. */
  proposalId?: string
}

/** The editable part of a decision table entry. */
export interface ProposalEntry { decision: string; rationale: string; patches?: any[] }

/** One field the dry run changed on a library object. */
export interface ProposalFieldChange { field: string; before: any; after: any }

/** One library object the dry run changed. */
export interface ProposalObjectChange { id: string; kind: string; name: string; fields: ProposalFieldChange[] }

/** Effect of a proposal on one library version. */
export interface ProposalCityImpact {
  versionId: string
  city: string
  objects: ProposalObjectChange[]
  /** Issues whose resolution text changes. */
  issues: { id: number; decisionKey: string }[]
}

/** One station whose numbers differ in the sample city. */
export interface ProposalStationDiff {
  station: string
  name: string
  total: [number | null, number | null]
  grade: [string | null, string | null]
  net: [number | null, number | null]
}

/** Engine before/after on the sample city for one library version. */
export interface ProposalEngineImpact {
  versionId: string
  city: string
  stations: number
  changed: number
  rows: ProposalStationDiff[]
  pool: [number | null, number | null]
  /** Digest of the after run, re-checked when the proposal is applied. */
  afterDigest: string
  error?: string
}

/** What a proposal changes, computed by a dry run against every library of the period. */
export interface ProposalImpact {
  cities: ProposalCityImpact[]
  engine: ProposalEngineImpact[]
  sample: string | null
  /** Test files that mention the decision key and may pin the old behaviour. */
  testFiles: string[]
}

/** Approval evidence a proposal was applied under. */
export interface ProposalApproval {
  outcome: 'allowed-once'; via: string; at: string; sessionId?: string; callId?: string
  /** Deviations from the scheme text that were shown to the approver (see ProposalService.deviations). */
  deviations?: string[]
}

/** Outcome of the apply flow, kept on the proposal. */
export interface ProposalResult {
  at: string
  cities: { versionId: string; city: string; newChanges: number }[]
  engine: { versionId: string; stations: number }[]
  tests: { pass: number; fail: number; durationMs: number }
}

/** What the failed apply restored. */
export interface ProposalRollback { files: number; verified: boolean }

/** A proposal to change one decision (or interpretation), stored as data/library/proposals/dp-<hash>.json. */
export interface Proposal {
  id: string
  status: ProposalStatus
  period: string
  kind: 'decision' | 'interpretation'
  key: string
  createdAt: string
  createdBy: 'assistant' | 'user'
  feedback: string
  issueId?: number
  versionId?: string
  /** Hash of the decision table entry the proposal was computed against; a changed entry makes the proposal stale. */
  baseHash: string
  before: ProposalEntry
  after: ProposalEntry
  validation: { ok: boolean; errors: string[]; warnings: string[] }
  impact: ProposalImpact | null
  approval?: ProposalApproval
  result?: ProposalResult
  error?: string
  /** Last lines of the test run that made an apply fail. */
  testTail?: string
  rollback?: ProposalRollback
  rejection?: { reason: string; at: string }
  /** For a reverse proposal: the applied proposal whose change it takes back. */
  reverts?: string
  /** For an applied proposal: the reverse proposal that took it back (set when that one is applied). */
  revertedBy?: string
  updatedAt: string
}

// --- review ladder (data/library/reviews/<period>/<city>.json) ---------------------------------------------

/** Steps of an object's review, in order: extracted by the pipeline, then checked by an analyst. */
export type ReviewStep = 'extracted' | 'source-checked' | 'verified' | 'published'

/** What the analyst submits for one object. Omitting `step` saves the checklist without moving the ladder. */
export interface ReviewInput {
  step?: ReviewStep
  /** Checklist ticks by key (the four of REVIEW_CHECKLIST in reviews.ts); keys not given keep their value. */
  checklist?: Record<string, boolean>
  /** What was looked at: scheme text quotes, test names, links. Required to move up. */
  evidence?: string[]
  note?: string
  /** The conversation the analyst works in, when known. */
  sessionId?: string
}

/** One recorded review action. */
export interface ReviewEntry {
  step: ReviewStep
  checklist: Record<string, boolean>
  evidence: string[]
  note: string
  /** The dsh principal that submitted it (`owner` for the local user). */
  by: string
  sessionId?: string
  at: string
}

/** Review state of one object: where it stands and how it got there. */
export interface ObjectReview {
  step: ReviewStep
  checklist: Record<string, boolean>
  history: ReviewEntry[]
}

/** The review file of one library version. */
export interface ReviewFile {
  format: 'dsa-library-review/1'
  versionId: string
  objects: Record<string, ObjectReview>
}

// --- annotations (data/library/annotations/<period>/<city>.json) -----------------------------------------

/** Fields metric_update may write. They do not change what a number means and never touch library.json. */
export type AnnotationField = 'aliases' | 'notes' | 'displayName'

/** One recorded annotation change. */
export interface AnnotationChange {
  field: AnnotationField
  /** Previous annotation value; null when the field was unset. Aliases are the annotation list, not the library's. */
  before: string | string[] | null
  after: string | string[] | null
  reason: string
  /** The principal that submitted it (`owner` when the call has none). */
  by: string
  sessionId?: string
  at: string
}

/** Annotation state of one object: the non-口径 fields and how they got there. */
export interface ObjectAnnotation {
  aliases?: string[]
  notes?: string
  displayName?: string
  history: AnnotationChange[]
}

/** The annotation file of one library version. */
export interface AnnotationFile {
  format: 'dsa-library-annotations/1'
  versionId: string
  objects: Record<string, ObjectAnnotation>
}

// --- runs (data/runs/<runId>.json) ---------------------------------------------------------------------

/** A city-month input for the engine, as `runCity` takes it. */
export interface RunInput { versionId?: string; stations: any[]; facts?: Record<string, any> }

/** Where a stored run's stations came from. `warehouse` is the connected data source, not the sample city. */
export type RunSource = 'sample' | 'custom' | 'warehouse'

/** What dsaLibrary.runs() lists about a stored engine run. */
export interface RunSummary {
  id: string
  versionId: string
  city: string
  createdAt: string
  /** `sample` is the built-in sample city; `warehouse` is the connected data source; `custom` is caller-supplied. */
  source: RunSource
  label: string
  stations: number
  traces: number
  /** Hash of the library document the run was computed from. */
  libraryHash: string
  /** Version of the engine that computed it (`engine-` + 12 hex of engine/src). Absent in runs stored before it was recorded. */
  engineVersion?: string
  /** Last change-log sequence of that library. */
  logSeq: number
  /** A what-if scenario (score_simulate / dsaLibrary.simulate): the run whose input was edited. Same `source` as that run. */
  scenarioOf?: string
  /** When the input was last read from the warehouse (ISO). A later fetch of the same data finds this run and moves it. */
  fetchedAt?: string
  /** Measures the last fetch had no mapping for (ids); absent when every measure was mapped or the run is not a fetch. */
  unmapped?: string[]
}

/** Where a run's numbers came from, as the cards carry it (fixtures DataProvenance; docs/foundation-plan.md F2.4). */
export interface RunProvenance {
  kind: 'sample' | 'synthetic' | 'warehouse' | 'custom'
  label: string
  fetchedAt?: string
  partial?: { unmapped: number; measures: number; items: number }
  baseline: 'trial' | 'settlement'
}

/** What compute() is told about the fetch an input came from (docs/foundation-plan.md F1.2, F2.3). */
export interface RunFetch {
  fetchedAt: string
  unmapped: string[]
}

/** A stored run: the summary, the engine result and the station names. */
export interface RunRecord extends RunSummary {
  stationNames: Record<string, string>
  result: any
  /** The city-month input the engine ran on; lets a reconciliation re-run the city with one override removed. Absent in older runs. */
  input?: RunInput
}

/** One node of the explain tree (engine `explain()`), with library names attached by dsaLibrary.trace(). */
export interface TraceNode {
  id: string
  kind: string
  object: string
  rule: string
  inputs: { name: string; value: any; from?: string }[]
  overrides: string[]
  decisionKeys: string[]
  value: any
  missing?: { kind: string; detail: string }
  children: TraceNode[]
  repeated?: boolean
}

/** dsaLibrary.trace(): the calculation behind one number of a stored run. */
export interface TraceView {
  runId: string
  traceId: string
  versionId: string
  city: string
  createdAt: string
  source: RunSource
  label: string
  /** Station id and name when the trace belongs to one station. */
  station: { id: string; name: string } | null
  node: TraceNode
  /** Library object names by id, for every object in the tree. */
  names: Record<string, string>
  /** Scheme text behind the root object. */
  sources: SourceBlock[]
  /** Every decision key the tree relies on. */
  decisionKeys: string[]
}

// --- data source and assessment results (dsaLibrary.dataSource / health / results) ---------------------------

/** dsaLibrary.dataSource(): where compute() reads when no input is given. */
export interface DataSourceStatus {
  kind: 'sample' | 'warehouse'
  label: string
  /** True when the warehouse holds synthetic data. Sample is a separate kind, not a synthetic warehouse. */
  synthetic: boolean
  note: string
  mappings: {
    total: number
    measures: number
    verified: number
    file: string | null
    /** Measure mappings by library measure id, so a page can tell which measures the source covers. */
    measureIds: { id: string; verified: boolean }[]
    /** Whether the station list (kind `entity`) is mapped; absent on the sample city. */
    entity?: boolean
  }
  error: string | null
  /** SQL dialect of the warehouse, when one is connected. */
  dialect?: 'postgres' | 'sqlite'
  /** Id of the primary connection on the 数据源 page (`env` for the startup source). */
  sourceId?: string
}

/**
 * Adapter the tools register on the library service. Not a Remote method: the host stays free of the
 * datasource package and only calls this when compute() is given no input.
 */
export interface DataService {
  status(): Promise<DataSourceStatus>
  /** City-month input for one version, or null when no source is connected. `report.missing` is a count. */
  input(entry: LibraryIndexEntry, doc: LibraryDoc, options?: { refresh?: boolean }): Promise<{ input: RunInput; report: { stations: number; missing: number }; fetch?: RunFetch } | null>
  /** The newest month (YYYY-MM) the connected source holds, or null when it cannot tell. */
  latestMonth?(): Promise<string | null>
  /** Health card (kind `dsa/health`), or null on the sample city. */
  health(entry: LibraryIndexEntry): Promise<any | null>
  /** Field mappings the connected source reads with, or null when none is connected (the library's own file applies). */
  mappings?(): Promise<Record<string, any>[] | null>
  /** The 数据源 page's connections, kept by the tools; absent when the tools manage none. */
  sources?: DataSourceManager
  /** Try, save and remove field mappings on the primary source; absent when the tools manage none. */
  mappingEditor?: MappingEditor
}

// --- field mapping editor (dsaLibrary.mappingTrial / saveMapping / removeMapping, the 度量与映射 page) -----------

/** What the page fills in for one measure (or the station list, kind `entity`, which takes `sql` only). */
export interface MappingDraftInput {
  kind?: 'measure' | 'entity'
  table?: string
  /** Value expression, e.g. sum("推配单量") or sum("分子") / nullif(sum("分母"), 0). */
  value?: string
  keyColumn?: string
  dateColumn?: string
  monthColumn?: string
  filter?: string
  sql?: string
  note?: string
}

/**
 * A trial on the primary source for the version's cities and period, read the way compute reads. `ok`: the query ran,
 * at least one station got a value, none is negative. Saving needs ok, and a saved mapping counts as verified.
 */
export interface MappingTrialView {
  ok: boolean
  kind: 'measure' | 'entity'
  target: { id: string; name: string }
  versionId: string
  cities: string[]
  period: string
  source: { id: string; label: string; synthetic: boolean; file: string }
  sql: string
  stations: number
  withValue: number
  missing: string[]
  missingCount: number
  negatives: { station: string; value: number }[]
  sample: { station: string; name: string; value: number | null }[]
  problems: string[]
  warnings: string[]
  elapsedMs: number
}

export interface MappingSaveView {
  trial: MappingTrialView
  file: string
  replaced: boolean
}

export interface MappingEditor {
  trial(versionId: string, measure: string, draft: MappingDraftInput): Promise<MappingTrialView>
  /** Fails with the trial's problems when it does not pass. */
  save(versionId: string, measure: string, draft: MappingDraftInput, origin: 'user' | 'model', sessionId?: string): Promise<MappingSaveView>
  remove(kind: 'measure' | 'entity', target: string): Promise<{ file: string; removed: number }>
}

// --- data source connections (dsaLibrary.dataSources …, the 数据源 page) --------------------------------------

/** How a PostgreSQL connection uses TLS. */
export type DataSourceSsl = 'disable' | 'require' | 'verify-full'

/**
 * One connection on the 数据源 page. The password never crosses the wire: `password` only says one is saved.
 * The source configured at startup (DSA_DATASOURCE) is listed too, with origin `env`; it cannot be edited or removed.
 */
export interface DataSourceEntry {
  id: string
  label: string
  driver: 'postgres' | 'sqlite'
  origin: 'page' | 'env'
  host: string
  port: number
  database: string
  user: string
  schema: string
  ssl: DataSourceSsl
  /** Field mapping file, relative to the data repository. */
  mappings: string
  /** Exactly one entry is primary whenever any exists: every read goes to it. */
  primary: boolean
  /** A password is saved in the credential store. */
  password: boolean
  createdAt?: string
  updatedAt?: string
}

/** Create (no id) or edit a connection. `password` empty or omitted keeps the saved one; `clearPassword` removes it. */
export interface DataSourceInput {
  id?: string
  label: string
  host: string
  port?: number
  database: string
  user: string
  password?: string
  clearPassword?: boolean
  schema?: string
  ssl?: DataSourceSsl
  mappings?: string
}

/** dsaLibrary.dataSources(): the page's list. */
export interface DataSourceList {
  sources: DataSourceEntry[]
  /** Id of the primary source, or null when none is configured (the sample city is read). */
  primary: string | null
  /** Passwords can be saved: the dsh credential store is loaded. */
  credentials: boolean
  /** Mapping files the page offers. */
  mappingFiles: string[]
}

/** Outcome of a connection test; a failure is a result, not an error. */
export interface DataSourceTest {
  ok: boolean
  message: string
  elapsedMs: number
  dialect: 'postgres' | 'sqlite'
  /** Server version, e.g. `PostgreSQL 16.4`. */
  version?: string
  tables?: number
}

/** One table of a source, for browsing on the page. */
export interface DataSourceTable {
  name: string
  columns: { name: string; type: string | null }[]
  rows: number
  rowsEstimated?: boolean
}

/** What the tools implement for the page. Every method fails with a Chinese message on bad input. */
export interface DataSourceManager {
  list(): Promise<DataSourceList>
  save(input: DataSourceInput): Promise<DataSourceEntry>
  remove(id: string): Promise<DataSourceList>
  setPrimary(id: string): Promise<DataSourceList>
  /** Test a saved connection by id, or unsaved settings (with an id, a blank password uses the saved one). */
  test(target: string | DataSourceInput): Promise<DataSourceTest>
  tables(id: string): Promise<DataSourceTable[]>
}

/** dsaLibrary.health(): the data_profile batch card. `any` fields are not used; the shape is fixed. */
export interface HealthView {
  kind: 'dsa/health'
  batch: string
  fingerprint: string
  coverage: string
  tables: { name: string; rows: number; updatedAt: string }[]
  checks: { name: string; state: 'pass' | 'warning' | 'fail'; detail: string }[]
}

/** One scoring column of dsaLibrary.results(). Weight rules first (library order), then adjust rules. */
export interface ResultRule {
  id: string
  name: string
  kind: 'weight' | 'adjust'
  weight: number | null
  /** Unit of the item's metric (ratio, minute, order, count, point), or null when the item has no metric. */
  unit: string | null
}

/** One assessment item of a station. `trace` opens the score (or the metric, when there is no score). */
export interface ResultItem {
  score: number | null
  metric: number | null
  trace: string | null
  missing: string | null
  /** Not assessed for this station (e.g. 新站免考): an exemption, not missing data. */
  exempt: boolean
}

/** One station row of dsaLibrary.results(). */
export interface ResultStation {
  id: string
  name: string
  group: Record<string, string>
  total: number | null
  totalTrace: string | null
  grade: string | null
  baseGrade: string | null
  gradeTrace: string | null
  region: string | null
  /** Place by total within the ranking region (1 = highest; ties share a place). Null without a total. */
  rank: number | null
  bonus: number
  penalty: number
  /** False when the run has no payout row for the station (奖金、扣罚 not computed, not 0). Absent in older runs. */
  paid?: boolean
  /** Why the station is not assessed at all (不参评), from the engine's excluded list. */
  excluded?: string | null
  payoutTrace: string | null
  /** Keyed by scoring rule id. Covers every rule in `rules`. */
  items: Record<string, ResultItem>
  /** Override hits, missing reasons and grade changes, one Chinese line each. */
  notes: string[]
}

/** dsaLibrary.results(): a stored run shaped for the assessment table. */
export interface RunResults {
  runId: string
  /** The settlement this run was frozen as (dsaLibrary.results fills it), or null for a trial. */
  settlement?: { id: string; state: 'draft' | 'published' | 'superseded'; at: string } | null
  /** The month's published settlement, when there is one. */
  publishedSettlement?: string | null
  versionId: string
  city: string
  source: RunSource
  label: string
  /** True when the run's input marks itself as synthetic warehouse data. */
  synthetic: boolean
  /** When the input was read from the warehouse (ISO); null for the sample city and custom input. */
  fetchedAt: string | null
  /** Set when the result is incomplete: measures without a mapping and weight items no station could be scored on. */
  partial: { unmapped: number; measures: number; items: number } | null
  summary: {
    stations: number
    graded: number
    grades: Record<string, number>
    pool: number | null
    bonus: number
    penalty: number
    /** Stations with a missing total or a weight item that has no score. */
    missing: number
    skipped: { object: string; reason: string }[]
  }
  rules: ResultRule[]
  stations: ResultStation[]
}

// --- station diagnosis and what-if (dsaLibrary.diagnose / simulate) ------------------------------------

/** An override that hit one scoring item. `name` is the library name, or the id when the library has none. */
export interface DiagnosisOverride {
  id: string
  /** Rule text of that station's override trace, or the id when the trace was not recorded. */
  note: string
  name: string
}

/** One scoring item of dsaLibrary.diagnose(), largest `lost` first. Mirrors the engine diagnosis item. */
export interface DiagnosisItem {
  rule: string
  /** 考核项名. */
  item: string
  /** Effective weight. Null for 调分 / 调级 items. */
  weight: number | null
  score: number | null
  /** Points below a full mark: weight × (100 − score) ÷ 100. Negative when the score is above 100. */
  lost: number
  regionMedian: number | null
  regionBest: number | null
  cityMedian: number | null
  overrides: DiagnosisOverride[]
  traceId: string
  assessed: boolean
  /** Why `lost` is 0. Absent when the item was scored. */
  reason?: string
}

/**
 * dsaLibrary.diagnose(): one station's item losses from a stored run.
 * Source fields (`source`, `label`, `synthetic`) match dsaLibrary.results() of the same run.
 * Null when the run does not exist. An unknown station is an error, not null.
 */
export interface StationDiagnosis {
  runId: string
  versionId: string
  city: string
  source: RunSource
  label: string
  synthetic: boolean
  /** Short source tag: 样例数据 / 合成数据 / the warehouse name / 自定义数据. */
  dataLabel: string
  station: string
  name: string
  total: number | null
  grade: string | null
  fullMark: number
  items: DiagnosisItem[]
  adjustment: number | null
  /** 0 when Σ lost = fullMark − total + adjustment. Null when total is missing. */
  gap: number | null
  gapReason?: string
  region: string | null
  traceId?: string
}

/** One monthly-measure edit on the station named in simulate(). `value` wins when both are set. */
export interface MeasureEdit {
  /** Measure id. A metric id is not accepted: the engine cannot override a metric value. */
  measure: string
  value?: number
  delta?: number
}

/** dsaLibrary.simulate() request. At least one of `changes` or `nextGrade` is required. */
export interface SimulateRequest {
  /** Edits to this station's monthly measures. Omitted or empty means none. */
  changes?: MeasureEdit[]
  /** Scoring rule id or 考核项名: smallest measure change that reaches the next grade. */
  nextGrade?: string
}

/** A number before and after. `trace` is the after value; `beforeTrace` is the baseline value. */
export interface NumberPair {
  before: number | null
  after: number | null
  delta: number | null
  trace: string | null
  beforeTrace?: string
}

/** A grade before and after. Traces open the grade, not the total. */
export interface GradePair {
  before: string | null
  after: string | null
  trace: string | null
  beforeTrace?: string
}

/** Bonus or penalty, in yuan. */
export interface MoneyPair {
  before: number
  after: number
  delta: number
  trace: string | null
  beforeTrace?: string
}

/** One station that moved, or the station the request named. */
export interface StationShift {
  station: string
  name: string
  total: NumberPair
  grade: GradePair
  bonus: MoneyPair
  penalty: MoneyPair
}

/** Smallest measure change that lifts the station one grade. Unreachable is a result, not an error. */
export interface NextGradeView {
  reachable: boolean
  measure: string | null
  /** Library name of `measure`, or the id, or null when no measure was chosen. */
  measureName: string | null
  from: number | null
  to: number | null
  gradeBefore: string | null
  gradeAfter: string | null
  totalAfter: number | null
  step: number | null
  note: string
}

/**
 * dsaLibrary.simulate(): what-if on a stored run. The baseline is that run's stored result, not a fresh engine run.
 * A scenario is stored only when measures actually change. `label` / `source` / `synthetic` are the baseline run's,
 * the same fields as dsaLibrary.results().
 */
export interface SimulateView {
  baselineRunId: string
  /** Present only when a scenario run was stored. */
  scenarioRunId?: string
  /** Run the after-traces belong to: the scenario when one was stored, otherwise the baseline. */
  runId: string
  versionId: string
  city: string
  source: RunSource
  label: string
  synthetic: boolean
  dataLabel: string
  nextGrade?: NextGradeView
  station: StationShift
  /** Stations whose total, grade, bonus or penalty moved, plus the named station. Largest |total delta| first. */
  changed: StationShift[]
  pool: { before: number | null; after: number | null }
}

// --- conversation results and their recipes (docs/board-redesign-plan.md §3) --------------------------------------

/** Tools whose result can be computed again from its recipe, without the model (RERUNNABLE_TOOLS in session-results.ts). */
export type RerunnableTool = 'metric_compute' | 'score_compute' | 'metric_query' | 'station_rank' | 'grade_distribution'
  | 'station_diagnose' | 'score_simulate' | 'reconcile' | 'sql_query' | 'answer'

/** How to compute one tool result again: the tool and its normalized arguments. */
export interface RecipeBase {
  tool: RerunnableTool
  /** Normalized arguments: no run or result ids (a rerun computes on the data of the day), versionId resolved. */
  args: Record<string, any>
  versionId?: string
  /** Days read, when the result is a date-range trial. */
  range?: { from: string; to: string }
  /** What the numbers stood on when the result was made. A rerun with the same arguments lands on the same kind. */
  baseline: { kind: 'trial' } | { kind: 'settlement'; id: string } | { kind: 'sample' }
}

/**
 * How to compute one result again. An answer also lists the tool tables and query results it cited, each with the
 * recipe that made it and its position among the refs that call made; a rerun runs each recipe once and maps `ref`
 * to the new id at the same position. A source is always a tool's table, never another answer, so this does not nest.
 */
export interface Recipe extends RecipeBase {
  sources?: { ref: string; recipe: RecipeBase; index: number }[]
}

/** One result a conversation showed: the card's meta as it was (with its numbers) and, when it can be rerun, the recipe. */
export interface ResultSnapshot {
  /** rs_<12 hex>; the card's meta carries it as `resultRef`. */
  ref: string
  sessionId: string
  tool: string
  /** Business title, e.g. 配送准时率 · 10-01 至 10-10. */
  title: string
  createdAt: string
  versionId?: string
  runId?: string
  /** The card meta (dsa/render, dsa/step, dsa/reconcile …); `any` so that Wire carries it as JsonValue. */
  meta: any
  recipe?: Recipe
  /**
   * The tool tables the call registered, with all their rows (a step card carries a 5-row preview only): the 结果 tab
   * shows the whole table. `columns` and `rows` are the card's TableColumn and CellValue shapes.
   */
  tables?: { id: string; columns: any; rows: any }[]
  /** Tables of the meta were cut to their first rows to keep the snapshot small. */
  truncated?: boolean
}

/** What dsaLibrary.sessionResults lists: a snapshot without its meta. */
export type ResultEntry = Omit<ResultSnapshot, 'meta' | 'recipe' | 'tables'> & { rerunnable: boolean }

/** `session-results/<session>.json` in the state directory, oldest first. */
export interface ResultFile {
  format: 'dsa-results/1'
  sessionId: string
  results: ResultSnapshot[]
}

/** A recipe computed again: the new card meta, the tool tables that call registered, and where its data came from. */
export interface RerunOutcome {
  ok: boolean
  meta?: any
  /** Why it could not be computed, in words (unknown object in that month, official file gone …). */
  reason?: string
  /** Version actually used (a scope change replaces the recipe's). */
  versionId?: string
  runId?: string
  at: string
  /**
   * The tool tables this rerun registered, with all their rows. Same shape as ResultSnapshot.tables
   * (`{ id, columns, rows }`, in the order the call registered them): the 结果 tab and a board widget draw the
   * whole table from these, not from the card meta's preview.
   */
  tables?: { id: string; columns: any; rows: any }[]
  /** Tables were cut to their first rows (the same row cap as a snapshot, default 500) to keep the outcome small. */
  truncated?: boolean
}

/** How a board widget shows its result: which view of the result, and its width in the grid. */
export interface BoardWidgetView {
  /** Id of the view in the result's view switch (v0 = the first). */
  mode: string
  size: 'half' | 'full'
}

/** One widget of a board: a result's recipe, never its numbers. Opening the board computes the recipe again. */
export interface BoardWidget {
  id: string
  title: string
  recipe: Recipe
  view: BoardWidgetView
  /** When the widget last computed and on which data; no numbers. */
  lastRun?: { at: string; runId?: string; versionId?: string }
  /** The conversation result it was saved from. */
  origin?: { sessionId: string; ref: string }
}

/** A saved board: a group of widgets on one city and month (or following the city's newest month). */
export interface BoardRecord {
  id: string
  title: string
  note?: string
  /** The version the widgets compute on; `follow: latest` moves to the city's newest current version when opened. */
  scope: { versionId: string; city: string; period: string; follow: 'fixed' | 'latest' }
  widgets: BoardWidget[]
  createdAt: string
  updatedAt: string
  /** Reserved for boards per person (§9 item 5); not used yet. */
  owner?: string
}

/** `boards/index.json` in the state directory. */
export interface BoardFile {
  format: 'dsa-boards/2'
  boards: BoardRecord[]
}

/** What a board change may touch. */
export interface BoardPatch {
  title?: string
  note?: string
  scope?: { versionId?: string; follow?: 'fixed' | 'latest' }
  /** Widget ids in their new order; ids left out are removed. */
  order?: string[]
  /** Per-widget changes by id. */
  widgets?: Record<string, { title?: string; mode?: string; size?: 'half' | 'full' }>
}

/** Methods exposed over Typert Remote under the namespace `dsaLibrary`. */
export interface DsaLibraryRemote {
  list(): Promise<LibrarySummary[]>
  get(versionId: string): Promise<LibraryDoc>
  object(versionId: string, id: string): Promise<LibraryObjectView | null>
  issues(versionId: string): Promise<any[]>
  decisions(period: string): Promise<DecisionTable | null>
  /** The review state of every decision of the period (confirmed, auto-passed at confidence ≥ 0.8, or pending). */
  decisionReviews(period: string): Promise<DecisionReview[]>
  /** Confirm one decision as a person: it stops being 代确认 in every city that uses it. Unknown keys fail. */
  confirmDecision(period: string, key: string): Promise<DecisionReview>
  source(versionId: string, address: string): Promise<SourceView | null>
  /** Decision-change proposals, newest first. */
  proposals(): Promise<Proposal[]>
  /** Create a proposal from user feedback (same path as the decision_propose tool); with no patch ops the status is needs-patch. */
  createProposal(input: ProposalInput): Promise<Proposal>
  /** Apply a pending proposal; only allowed inside a conversation turn, after dsh approval. */
  applyProposal(id: string, sessionId?: string): Promise<Proposal>
  /** Reject a pending or needs-patch proposal. */
  rejectProposal(id: string, reason: string): Promise<Proposal>
  /** Create the reverse proposal of an applied one (decision table back to the pre-apply revision); it is approved and applied like any other. */
  revertProposal(id: string, reason: string): Promise<Proposal>
  /** The review state of every object of a version, from data/library/reviews. */
  reviews(versionId: string): Promise<ReviewFile>
  /** Aliases, notes and display names of a version, from data/library/annotations. Does not affect calculation. */
  annotations(versionId: string): Promise<AnnotationFile>
  /** Record a review action on one object; returns its new state. */
  review(versionId: string, objectId: string, input: ReviewInput): Promise<ObjectReview>
  /** Run the engine for a version and store the result. Without input, uses the registered data source when it has this version's city, otherwise the sample city. The same library and input give the same run. */
  compute(versionId: string, input?: RunInput | null, options?: { refresh?: boolean }): Promise<RunSummary>
  /** Stored runs, newest first. */
  runs(): Promise<RunSummary[]>
  /** Where compute() reads when no input is given. Sample (label 样例数据) when no data service is registered. */
  dataSource(): Promise<DataSourceStatus>
  /** The 数据源 page: connections, which one is primary, whether passwords can be saved. */
  dataSources(): Promise<DataSourceList>
  /** Create or edit a PostgreSQL connection; the first one becomes primary. */
  saveDataSource(input: DataSourceInput): Promise<DataSourceEntry>
  /** Remove a connection; the primary one goes only when it is the last, or after another is made primary. */
  removeDataSource(id: string): Promise<DataSourceList>
  /** Make one connection the primary source; the previous primary stops being read. */
  setPrimaryDataSource(id: string): Promise<DataSourceList>
  /** Try a saved connection (by id) or unsaved settings. */
  testDataSource(target: string | DataSourceInput): Promise<DataSourceTest>
  /** Tables and columns of one connection. */
  dataSourceTables(id: string): Promise<DataSourceTable[]>
  /** Try a field mapping draft on the primary source (nothing is written). */
  mappingTrial(versionId: string, measure: string, draft: MappingDraftInput): Promise<MappingTrialView>
  /** Trial, then save a passing draft into the primary source's mapping file as verified. */
  saveMapping(versionId: string, measure: string, draft: MappingDraftInput): Promise<MappingSaveView>
  /** Remove one mapping (kind `measure` by measure id, or `entity` with target `station`). */
  removeMapping(target: string, kind?: 'measure' | 'entity'): Promise<{ file: string; removed: number }>
  /** Data health of one version's period, or null on the sample city. */
  health(versionId: string): Promise<HealthView | null>
  /** Table-shaped scores, grades and payout of a stored run, or null when the run is unknown. */
  results(runId: string): Promise<RunResults | null>
  /**
   * Item losses of one station in a stored run (engine diagnose, station id). Null when the run is unknown.
   * Source fields match results() of the same run. An unknown station fails with a Chinese message.
   */
  diagnose(runId: string, station: string): Promise<StationDiagnosis | null>
  /**
   * What-if on a stored run: measure edits and/or the smallest change that reaches the next grade.
   * The baseline is the stored result. A scenario with measure changes is stored and openable via results().
   * An empty request, an unknown measure, or an unknown assessment item fails with a Chinese message.
   */
  simulate(runId: string, station: string, request: SimulateRequest): Promise<SimulateView>
  /** The explain tree of one trace id of a stored run, or null. */
  trace(runId: string, traceId: string): Promise<TraceView | null>
  /** Stored reconciliations with the official results, newest first; a version id limits them to that version. */
  reconciliations(versionId?: string): Promise<ReconciliationSummary[]>
  /** Whether the starter questions may offer reconciliation (an official file, or sample / synthetic data). */
  starterState(): Promise<{ official: boolean }>
  /** The newest month (YYYY-MM) the primary data source holds, or null. */
  latestDataMonth(): Promise<string | null>
  /** Compare two versions (two months of one city, or two cities): scheme differences and the engine impact on the same input. */
  compare(fromVersionId: string, toVersionId: string, input?: RunInput): Promise<VersionComparison>
  /** The results a conversation showed, oldest first (without their meta). */
  sessionResults(sessionId: string): Promise<ResultEntry[]>
  /** One result of a conversation, with the card meta it showed; null when it was cleared or never existed. */
  result(sessionId: string, ref: string): Promise<ResultSnapshot | null>
  /** Compute a conversation result again from its recipe, on the current data. */
  rerunResult(sessionId: string, ref: string): Promise<RerunOutcome>
  /** 按当前数据试算: the result on the current warehouse data rather than the published settlement's frozen input. */
  trialResult(sessionId: string, ref: string): Promise<RerunOutcome>
  /** Saved result boards, newest first. */
  boards(): Promise<BoardRecord[]>
  /** One board, or null. */
  board(id: string): Promise<BoardRecord | null>
  /** Save a conversation result as a widget: into a new board (no boardId), or appended to an existing one. */
  saveResultToBoard(input: { sessionId: string; ref: string; title: string; boardId?: string; boardTitle?: string; follow?: 'fixed' | 'latest' }): Promise<BoardRecord>
  /** Rename, note, rescope, reorder or remove widgets, change a widget's title, view or width. */
  updateBoard(id: string, patch: BoardPatch): Promise<BoardRecord>
  /** Delete a board. */
  removeBoard(id: string): Promise<boolean>
  /** Compute one widget again on the board's version, or on `versionId`; records when it ran, not the numbers. */
  runWidget(boardId: string, widgetId: string, versionId?: string): Promise<RerunOutcome>
  /**
   * One step of a column's lineage: how an object is computed (formula with openable references) or, for a measure,
   * parameter or the station list, which table and columns it is read from. Null when the version or object is unknown.
   */
  lineage(versionId: string, id: string): Promise<LineageNode | null>
}

// --- lineage (dsaLibrary.lineage) --------------------------------------------------------------------

/** What a lineage node is. Library kinds, plus `param` (a scoring-rule parameter such as X) and `station` (the station list). */
export type LineageKind = 'metric' | 'measure' | 'scoringRule' | 'aggregation' | 'gradeRule' | 'payoutRule' | 'override' | 'target' | 'param' | 'station'

/** One piece of a formula: plain text, or a reference that opens the next node (`ref` is a lineage id). */
export type FormulaToken = { text: string; ref?: undefined } | { text: string; ref: string }

/** An object a node is computed from, listed under the formula. */
export interface LineageRef {
  id: string
  name: string
  kind: LineageKind
}

/** Where a measure, parameter or the station list is read from (a field mapping of the data source in use). */
export interface LineageSource {
  /** Data source label: 合成数仓 / the connection's label / 样例数据. */
  dataSource: string
  /** The data source in use holds synthetic data. */
  synthetic: boolean
  /** No data source is connected: values come from the sample city, the mapping shown is the library's own draft. */
  sample: boolean
  /** Table the value is read from; for a mapping written as a whole query, the tables after from / join, joined by 、. */
  table?: string
  /** Columns the value expression and filter read, in order of appearance, without quotes. */
  columns: string[]
  /** Aggregation expression, e.g. `sum("推配单量")`. */
  expression?: string
  keyColumn?: string
  dateColumn?: string
  monthColumn?: string
  filter?: string
  /** Statistics window in words, e.g. 上月 26 日至本月 25 日; absent for the calendar month. */
  window?: string
  /** `previous`: the value is read for the previous month. */
  period?: string
  /** The full query the loader runs, with {from}/{to}/{period}/{city} placeholders. */
  sql: string
  /** The mapping's own note. */
  note?: string
  /** 已验证 / 已映射 (not verified) / 草稿. */
  state: string
  /** Verification facts when verified: dataset, rows, nulls, matchesTruth. */
  verification?: { dataset?: string; at?: string; rows?: number; nulls?: number; matchesTruth?: boolean }
}

/** dsaLibrary.lineage(): one node of a column's lineage. */
export interface LineageNode {
  versionId: string
  /** Lineage id: a library object id, `station`, or `param:<ruleId>:<name>`. `lineage()` also accepts `total`, `grade`, `bonus` and `penalty` (the aggregation, the first grade rule, the payout rules a station's bonus and penalty come from). */
  id: string
  kind: LineageKind
  /** Chinese kind label: 指标 / 度量 / 考核项计分 / 总分 / 评级 / 奖惩 / 覆盖规则 / 目标值 / 参数 / 站点. */
  kindLabel: string
  name: string
  /** Unit in words (%, 单, 分钟, 分), when the object has one. */
  unit?: string
  /**
   * The formula as tokens, with the result on the left, e.g. 配送客诉率 = 客诉单量 ÷ 推配送订单.
   * Absent for a measure, parameter or station list read straight from the data source.
   */
  formula?: FormulaToken[]
  /** The rule or definition in words (scoring template text, definition, grade lines). */
  description?: string
  /** Short label/value facts: 统计口径, 粒度, 权重, 计分方式, 筛选条件… */
  facts: { label: string; value: string }[]
  /** Objects the formula reads, each openable; empty for a leaf. */
  inputs: LineageRef[]
  /** Leaf nodes: the field mapping it is read with; null when the measure has no mapping. Absent for computed nodes. */
  source?: LineageSource | null
  /** First words of the scheme text the object was extracted from. */
  quote?: string
  provisional: boolean
  /** Decision titles (or keys) the object depends on. */
  decisions: string[]
}

/** A table column's link to its lineage (carried on TableColumn.lineage). */
export interface LineageLink {
  versionId: string
  id: string
}

// --- reconciliations (data/runs/reconcile-<id>.json) ---------------------------------------------------

/** What dsaLibrary.reconciliations() lists about a stored reconciliation of a run with the official results. */
export interface ReconciliationSummary {
  id: string
  versionId: string
  city: string
  period: string
  runId: string
  createdAt: string
  /** Official file as given to the tool (path relative to the repository when inside it). */
  officialFile: string
  /** `sample` is the built-in sample city; `warehouse` is the connected data source. Neither is real official data. */
  source: RunSource
  tolerance: number
  stations: number
  agreed: number
  /** agreed / stations, 0-1. */
  rate: number
  /** rate reached the 99.5% line. */
  passed: boolean
  differences: number
  byCause: Record<string, number>
  ambiguous: number
  /** The engine side read a synthetic warehouse: the rate checks the tools, not the library. Absent on older records. */
  synthetic?: boolean
  /** One-line Chinese summary. */
  text: string
}

/** A stored reconciliation: the summary plus the engine's full report (differences with candidates and traces). */
export interface ReconciliationRecord extends ReconciliationSummary {
  report: any
}

// --- version comparison (dsaLibrary.compare) -----------------------------------------------------------

/** A library version as named in a comparison. */
export interface VersionRef { versionId: string; label: string; city: string; period: string; state: string }

/** One field-level difference of an object; `path` is dotted, keyed array elements are written `[id]`. */
export interface FieldDelta { path: string; change: 'added' | 'removed' | 'changed'; from?: any; to?: any }

/** An object that was added, removed or changed between two versions (`meta` is ignored). */
export interface ObjectDelta { kind: ObjectKind; id: string; name: string; change: 'added' | 'removed' | 'changed'; fieldCount?: number; fields?: FieldDelta[] }

/** What the engine gave one station under one version. */
export interface StationOutcome { total: number | null; grade: string | null; net: number | null }

/** One station before (version `from`) and after (version `to`) on the same input. */
export interface StationImpact { station: string; name: string; before: StationOutcome | null; after: StationOutcome | null; totalDelta: number | null; gradeChanged: boolean; netDelta: number | null }

/** dsaLibrary.compare(): scheme differences plus the engine impact of running both versions on one input. */
export interface VersionComparison {
  from: VersionRef
  to: VersionRef
  /** True when both versions are the same city's (two months); false for two cities. */
  sameCity: boolean
  diff: { counts: { added: number; removed: number; changed: number; unchanged: number }; objects: ObjectDelta[]; truncated: boolean }
  /** The input both versions ran on. `warehouse` is the connected data source, not the sample city. */
  input: RunSource
  runs: { from: RunSummary; to: RunSummary }
  impact: {
    stations: StationImpact[]
    summary: { stations: number; totalChanged: number; gradeChanged: number; payoutChanged: number; maxTotalDelta: number; poolBefore: number | null; poolAfter: number | null; netBefore: number; netAfter: number }
  }
}

// Settlement runs (settlements.ts): the frozen month the tools and the page read as their baseline.
export type SettlementState = 'draft' | 'published' | 'superseded'
export type CheckState = 'pass' | 'warning' | 'fail'

/** One pre-publication check: a fail blocks publishing, a warning is shown in the approval. */
export interface SettlementCheck { id: string; label: string; state: CheckState; detail: string }

/** Field mappings the input was read with, as the data service reports them. */
export interface MappingFacts { file: string | null; hash: string | null; measures: number; verified: number }

export interface SettlementTransition { state: SettlementState; at: string; by: string; note?: string }

export interface SettlementSummary {
  id: string
  city: string
  period: string
  versionId: string
  runId: string
  library: { versionId: string; hash: string; state: string }
  engine: string
  input: { hash: string; source: string; label: string; fetchedAt: string; stations: number; mappings: MappingFacts | null }
  checks: SettlementCheck[]
  createdAt: string
  createdBy: string
  state: SettlementState
  history: SettlementTransition[]
}

/** One audit record (audit.ts): who changed which runtime record, and when. */
export interface AuditEntry {
  seq: number
  at: string
  actor: string
  action: string
  target: string
  /** What changed, as JSON text (session id, city, the checks, a note). */
  detail: string
}
