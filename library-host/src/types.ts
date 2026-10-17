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

/** Methods exposed over Typert Remote under the namespace `dsaLibrary`. */
export interface DsaLibraryRemote {
  list(): Promise<LibrarySummary[]>
  get(versionId: string): Promise<LibraryDoc>
  object(versionId: string, id: string): Promise<LibraryObjectView | null>
  issues(versionId: string): Promise<any[]>
  decisions(period: string): Promise<DecisionTable | null>
  source(versionId: string, address: string): Promise<SourceView | null>
}
