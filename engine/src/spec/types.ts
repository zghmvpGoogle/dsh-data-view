// The assessment spec `dsa-assessment/1` (docs/assessment-spec.md): one city-month, written by the model from the
// scheme file. The engine knows this format and the expression language only; no scheme concept lives in code.

/** Where an object comes from in the scheme text, and how sure the model is. */
export interface SpecMeta {
  /** Source block addresses (b<n>, b<n>r<r>c<c>); quotes are checked verbatim (check C1). */
  source: string[]
  confidence: number
  status: 'pending' | 'confirmed'
  /** Provisional decisions (data/library/decisions/<period>.json) this object relies on. */
  decisions?: string[]
}

export interface SpecScheme {
  versionId: string
  label: string
  brand?: string
  title: string
  city: string
  period: string
  range: { from: string; to: string }
  scope: { entity: string; values: string[] }
  source: { tree: string; sha256: string }
}

/** An attribute of the assessed object: read by the mapping, or a default expression when not read. */
export interface SpecAttribute {
  id: string
  type?: 'text' | 'number' | 'date'
  values?: string[]
  default?: string
  meta: SpecMeta
}

export interface SpecEntity {
  id: string
  name: string
  attributes: SpecAttribute[]
  /** Boolean expression per object: false leaves the object out of every node (with excludeReason). */
  include?: string
  excludeReason?: string
  meta: SpecMeta
}

/** A window bound: period.start, period.end, period.day(28), prev_month.day(29). */
export type WindowBound = string

export interface SpecMeasure {
  /** Reuse an existing id for the same meaning (mappings join on it); a new meaning gets a new id. */
  id: string
  name: string
  unit: string
  definition: string
  grain: 'month' | 'day'
  /** For grain day: how the month value comes from the days (default sum; none = days only). */
  monthly?: 'sum' | 'avg' | 'last' | 'none'
  window?: { from: WindowBound; to: WindowBound }
  /** The previous period is read too (prev()). */
  previous?: boolean
  meta: SpecMeta
}

export type ParamValue = number | string | { by: string; map: Record<string, number | string> }

export interface SpecParam {
  id: string
  name: string
  /** scheme: constant in the text (value required); issued: given per object or for all by someone else (read by mapping); pending: announced later, not given yet. */
  origin: 'scheme' | 'issued' | 'pending'
  value?: ParamValue
  per?: 'entity' | 'all'
  issuer?: string
  note?: string
  meta: SpecMeta
}

export interface SpecFact {
  id: string
  name?: string
  grain: 'month' | 'day' | 'all'
  type: 'text' | 'number' | 'boolean' | 'date'
  values?: string[]
  /** data: read by mapping; manual: entered by the user on the page. */
  origin: 'data' | 'manual'
  meta: SpecMeta
}

export interface SpecScale {
  id: string
  /** Best first. */
  values: string[]
  meta?: SpecMeta
}

export interface SpecNode {
  id: string
  name: string
  /** entity: one value per object; day: one per object per day; all: one value. */
  over: 'entity' | 'day' | 'all'
  /** Expression in the spec language (docs/assessment-spec.md section 6). */
  expr: string
  unit?: string
  /** The scheme's own category name (权重项…), shown only; code never interprets it. */
  label?: string
  meta: SpecMeta
}

export interface SpecRoles {
  total: string
  grade?: string
  scale?: string
  money?: Array<{ node: string; label: string; sign?: 1 | -1 }>
  items: Array<{ score: string; weight?: string; metric?: string; label: string; max?: number }>
  lines?: Array<{ node: string; label: string }>
  groupBy?: string
  basis?: string
}

export interface SpecTestCase {
  id: string
  node: string
  /** Values of the names the node reads directly. */
  inputs?: Record<string, unknown>
  /** For group functions: every object of the case with its values. */
  entities?: Array<{ id: string; values: Record<string, unknown> }>
  /** The object whose value is checked, for an entities case. */
  entity?: string
  expected: unknown
  tolerance?: number
  note?: string
  meta: SpecMeta
}

export interface OutlineEntry {
  name: string
  label?: string
  weight?: number
  scoreRange?: [number, number]
  method: string
  source: string[]
}

export interface SpecOutline {
  items: OutlineEntry[]
  exceptions: Array<{ name: string; effect: string; source: string[] }>
  total: { method: string; source: string[] }
  grade?: { method: string; source: string[] }
  payout?: { method: string; source: string[] }
  changesFromPrevious?: Array<{ kind: 'added' | 'removed' | 'changed'; what: string; detail: string; source: string[] }>
}

export interface AssessmentSpec {
  format: 'dsa-assessment/1'
  scheme: SpecScheme
  outline: SpecOutline
  sourceBlocks: Array<{ id: string; block: number; cell: string | null; section: string | null; text: string }>
  entity: SpecEntity
  inputs: { measures: SpecMeasure[]; params: SpecParam[]; facts: SpecFact[] }
  scales: SpecScale[]
  nodes: SpecNode[]
  roles: SpecRoles
  validationIssues: unknown[]
  testCases: SpecTestCase[]
  /** Source blocks that take no part in any computation, each with the reason (check C3). */
  notInvolved: Array<{ source: string; reason: string }>
  changeLog: unknown[]
}

// ---------------------------------------------------------------- evaluation

/** Why a value could not be computed. */
export interface SpecMissing {
  kind: 'missing-measure' | 'missing-param' | 'missing-fact' | 'pending-param' | 'divide-by-zero' | 'excluded' | 'error'
  detail: string
}

/** One evaluated node for one object (or day, or all): the calculation-process entry. */
export interface SpecTrace {
  /** `<entity>/<node>`, `<entity>/<node>@<date>`; an `all` node uses `*` as the entity. */
  id: string
  node: string
  name: string
  entity: string
  date: string | null
  expr: string
  inputs: Array<{ name: string; value: unknown; from?: string }>
  value: unknown
  missing: SpecMissing | null
  source: string[]
  decisions: string[]
}

/** One check finding (docs/assessment-spec.md section 10). */
export interface SpecCheckError {
  check: 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6'
  path: string
  message: string
  hint: string
}

/** Input of one object for one period, as the data layer reads it from the spec's inputs. */
export interface SpecObjectInput {
  id: string
  name?: string
  attributes: Record<string, string | number | null>
  measures: Record<string, number | null>
  params?: Record<string, number | string | null>
  facts?: Record<string, unknown>
  days?: Array<{ date: string; measures: Record<string, number | null>; facts?: Record<string, unknown> }>
  previous?: { measures?: Record<string, number | null>; nodes?: Record<string, unknown> }
}

export interface SpecRunInput {
  versionId: string
  objects: SpecObjectInput[]
  params?: Record<string, number | string | null>
  facts?: Record<string, unknown>
}

export interface SpecRunResult {
  versionId: string
  /** Node values by object id, then node id (day nodes keyed `<node>@<date>`). */
  values: Record<string, Record<string, unknown>>
  /** Values of `all` nodes. */
  all: Record<string, unknown>
  excluded: Array<{ id: string; reason: string }>
  traces: SpecTrace[]
}

// ---------------------------------------------------------------- scheme file

/** A parsed scheme file, `reference/<period>/<city>.json`: the input the model reads. Addresses: `b<n>` a block,
 * `b<n>r<r>c<c>` a table cell, `b<n>i<i>` a list item. */
export interface SchemeTree {
  schemeIdentity: { brand?: string; title: string; city: string; period: string }
  source: { path?: string; pages?: number }
  blocks: Array<
    | { kind: 'heading'; level: number; text: string }
    | { kind: 'paragraph'; text: string }
    | { kind: 'list'; items: Array<{ text: string }> }
    | { kind: 'table'; rows: number; cols: number; cells: Array<{ r: number; c: number; rowSpan?: number; colSpan?: number; text: string }> }
  >
  problems?: unknown[]
}
