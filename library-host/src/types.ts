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

/** The decision table data/library/decisions/<period>.json, passed through. */
export type DecisionTable = Record<string, any>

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

// --- runs (data/runs/<runId>.json) ---------------------------------------------------------------------

/** A city-month input for the engine, as `runCity` takes it. */
export interface RunInput { versionId?: string; stations: any[]; facts?: Record<string, any> }

/** What dsaLibrary.runs() lists about a stored engine run. */
export interface RunSummary {
  id: string
  versionId: string
  city: string
  createdAt: string
  /** `sample` is the built-in sample city adapted to the version's city. */
  source: 'sample' | 'custom'
  label: string
  stations: number
  traces: number
  /** Hash of the library document the run was computed from. */
  libraryHash: string
  /** Last change-log sequence of that library. */
  logSeq: number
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
  source: 'sample' | 'custom'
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

/** Methods exposed over Typert Remote under the namespace `dsaLibrary`. */
export interface DsaLibraryRemote {
  list(): Promise<LibrarySummary[]>
  get(versionId: string): Promise<LibraryDoc>
  object(versionId: string, id: string): Promise<LibraryObjectView | null>
  issues(versionId: string): Promise<any[]>
  decisions(period: string): Promise<DecisionTable | null>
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
  /** Record a review action on one object; returns its new state. */
  review(versionId: string, objectId: string, input: ReviewInput): Promise<ObjectReview>
  /** Run the engine for a version (sample city by default) and store the result; the same library and input give the same run. */
  compute(versionId: string, input?: RunInput): Promise<RunSummary>
  /** Stored runs, newest first. */
  runs(): Promise<RunSummary[]>
  /** The explain tree of one trace id of a stored run, or null. */
  trace(runId: string, traceId: string): Promise<TraceView | null>
  /** Stored reconciliations with the official results, newest first; a version id limits them to that version. */
  reconciliations(versionId?: string): Promise<ReconciliationSummary[]>
  /** Compare two versions (two months of one city, or two cities): scheme differences and the engine impact on the same input. */
  compare(fromVersionId: string, toVersionId: string, input?: RunInput): Promise<VersionComparison>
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
  /** `sample` runs compare the built-in sample city, not real data. */
  source: 'sample' | 'custom'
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
export interface FieldDelta { path: string; change: 'added' | 'removed' | 'changed'; from?: unknown; to?: unknown }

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
  /** The input both versions ran on: `sample` is the built-in sample city, adapted to each version's city. */
  input: 'sample' | 'custom'
  runs: { from: RunSummary; to: RunSummary }
  impact: {
    stations: StationImpact[]
    summary: { stations: number; totalChanged: number; gradeChanged: number; payoutChanged: number; maxTotalDelta: number; poolBefore: number | null; poolAfter: number | null; netBefore: number; netAfter: number }
  }
}
