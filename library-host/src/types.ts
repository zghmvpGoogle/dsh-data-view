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
  updatedAt: string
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
}
