/**
 * Presentation metadata the data-analysis tools persist on `tool/result.meta`
 * and the Web Client renders. Types only; the Client imports them type-only.
 */
import type { NumberTag, TaggedNumber, TraceRecord } from './analysis.ts'

/** A table cell: plain text, a tagged number, or a status label. */
export type CellValue = string | TaggedNumber | { readonly status: 'ok' | 'warning' | 'danger' | 'info' | 'neutral'; readonly text: string }

/** One table column. */
export interface TableColumn {
  readonly key: string
  readonly label: string
  readonly align?: 'start' | 'end'
  /** Numeric unit appended in the header, e.g. `%`. */
  readonly unit?: string
  /** The library object the column shows; the header then opens its lineage (dsaLibrary.lineage). */
  readonly lineage?: { readonly versionId: string; readonly id: string }
}

/** Node of a metric decomposition tree. */
export interface TreeNode {
  readonly label: string
  readonly value: TaggedNumber
  readonly unit?: string
  readonly note?: string
  readonly children?: readonly TreeNode[]
}

/** One reply component (design doc §10.2). */
export type DsaComponent =
  | { readonly type: 'table'; readonly title: string; readonly resultId: string; readonly columns: readonly TableColumn[]; readonly rows: readonly Readonly<Record<string, CellValue>>[]; readonly totalRows: number; readonly note?: string }
  | { readonly type: 'tree'; readonly title: string; readonly root: TreeNode }
  | { readonly type: 'graph'; readonly title: string; readonly nodes: readonly { readonly id: string; readonly label: string; readonly kind: 'table' | 'measure' | 'metric' | 'score' }[]; readonly edges: readonly { readonly from: string; readonly to: string }[] }
  | { readonly type: 'trend'; readonly title: string; readonly unit: string; readonly x: readonly string[]; readonly series: readonly { readonly name: string; readonly values: readonly number[]; readonly tag: NumberTag; readonly trace?: string }[]; readonly band?: { readonly from: string; readonly to: string; readonly label: string }; readonly reference?: { readonly value: number; readonly label: string } }
  | { readonly type: 'bars'; readonly title: string; readonly unit: string; readonly rows: readonly { readonly label: string; readonly actual: TaggedNumber; readonly target: TaggedNumber }[] }
  | { readonly type: 'distribution'; readonly title: string; readonly unit: string; readonly buckets: readonly { readonly label: string; readonly count: number; readonly highlight: boolean }[]; readonly tag: NumberTag; readonly trace?: string; readonly note?: string }
  | { readonly type: 'process'; readonly trace: string }

/** One assumption or scope statement listed under 假设与口径. */
export interface AssumptionItem {
  readonly kind: 'mapping' | 'scope' | 'premise' | 'change'
  readonly text: string
  readonly confirmed: boolean
}

/** One item listed under 疑点与风险. */
export interface RiskItem {
  readonly level: 'error' | 'warning' | 'info'
  readonly title: string
  readonly detail: string
}

/** `render` meta: the fixed four-part reply (design doc §10.1). */
export interface RenderMeta {
  readonly kind: 'dsa/render'
  readonly conclusion: { readonly text: string; readonly numbers: Readonly<Record<string, TaggedNumber>> }
  readonly evidence: readonly DsaComponent[]
  readonly assumptions: readonly AssumptionItem[]
  readonly risks: readonly RiskItem[]
  readonly scheme: string
  readonly batch: string
  readonly traces: Readonly<Record<string, TraceRecord>>
  /** Stored engine run the numbers come from, and the trace ids the reply cites (real compute results only). */
  readonly runId?: string
  readonly traceIds?: readonly string[]
}

/** `data_profile` meta: the data health card. */
export interface HealthMeta {
  readonly kind: 'dsa/health'
  readonly batch: string
  readonly fingerprint: string
  readonly coverage: string
  readonly tables: readonly { readonly name: string; readonly rows: number; readonly updatedAt: string }[]
  readonly checks: readonly { readonly name: string; readonly state: 'pass' | 'warning' | 'fail'; readonly detail: string }[]
}

/** `scheme_import` meta: the five-step pipeline and its findings. */
export interface ImportMeta {
  readonly kind: 'dsa/import'
  readonly file: string
  readonly version: string
  readonly blocks: number
  readonly steps: readonly { readonly key: string; readonly name: string; readonly state: 'done' | 'warning' | 'pending' | 'blocked'; readonly detail: string }[]
  readonly counts: Readonly<Record<string, number>>
  readonly checks: readonly { readonly name: string; readonly state: 'pass' | 'fail'; readonly detail?: string }[]
  readonly issues: readonly { readonly id: number; readonly kind: string; readonly severity: 'error' | 'warning'; readonly location: string; readonly problem: string }[]
  readonly items: readonly { readonly name: string; readonly category: 'weight' | 'adjust' | 'grade'; readonly weight?: number; readonly template: string; readonly confidence: number; readonly status: 'confirmed' | 'pending' | 'conflict' | 'unmodeled' }[]
}

/** `scheme_diff` meta: version diff table plus impact assessment. */
export interface DiffMeta {
  readonly kind: 'dsa/diff'
  readonly traces: Readonly<Record<string, TraceRecord>>
  readonly from: string
  readonly to: string
  readonly changes: readonly { readonly type: string; readonly target: string; readonly before: string; readonly after: string }[]
  readonly impact: {
    readonly objects: number
    readonly gradeDown: number
    readonly gradeUp: number
    readonly payoutDelta: TaggedNumber
    readonly movement: readonly { readonly label: string; readonly count: number; readonly highlight: boolean }[]
    readonly examples: readonly { readonly name: string; readonly before: string; readonly after: string; readonly reason: string }[]
  }
}

/** Compact result meta shared by lookup and compute tools. */
export interface StepMeta {
  readonly kind: 'dsa/step'
  readonly tool: string
  /** One-line row summary. */
  readonly summary: string
  readonly status: 'ok' | 'assumption' | 'warning'
  /** Key/value facts shown in the expanded body. */
  readonly facts: readonly { readonly label: string; readonly value: string | TaggedNumber }[]
  /** Optional preview table. */
  readonly preview?: { readonly columns: readonly TableColumn[]; readonly rows: readonly Readonly<Record<string, CellValue>>[]; readonly totalRows: number }
  /** Optional SQL or formula listing. */
  readonly code?: { readonly language: string; readonly text: string }
  readonly traces: Readonly<Record<string, TraceRecord>>
  /** Stored engine run the numbers come from (real compute results), and where its data came from. */
  readonly runId?: string
  readonly dataSource?: string
}

/** `export_excel` meta: the written workbook. */
export interface ExportMeta {
  readonly kind: 'dsa/export'
  readonly path: string
  readonly fileName: string
  readonly sizeKb: number
  readonly sheets: readonly { readonly name: string; readonly rows: number }[]
  /** The engine run the workbook was made from and how many of its traces the definitions sheet lists. */
  readonly source?: { readonly runId: string; readonly label: string; readonly traceIds: number }
}

/** The part of a decision-change proposal the 决策修改提案 card shows (a snapshot of data/library/proposals/dp-*.json). */
export interface ProposalView {
  readonly id: string
  readonly status: 'pending' | 'needs-patch' | 'applied' | 'rejected' | 'failed'
  readonly kind: 'decision' | 'interpretation'
  readonly key: string
  readonly period: string
  readonly feedback: string
  readonly before: { readonly decision: string; readonly rationale: string; readonly patches?: readonly unknown[] }
  readonly after: { readonly decision: string; readonly rationale: string; readonly patches?: readonly unknown[] }
  readonly validation: { readonly ok: boolean; readonly errors: readonly string[]; readonly warnings: readonly string[] }
  readonly impact: {
    readonly cities: readonly { readonly versionId: string; readonly city: string; readonly objects: readonly { readonly id: string; readonly kind: string; readonly name: string; readonly fields: readonly { readonly field: string; readonly before: unknown; readonly after: unknown }[] }[]; readonly issues: readonly { readonly id: number; readonly decisionKey: string }[] }[]
    readonly engine: readonly { readonly versionId: string; readonly city: string; readonly stations: number; readonly changed: number; readonly rows: readonly { readonly station: string; readonly name: string; readonly total: readonly [number | null, number | null]; readonly grade: readonly [string | null, string | null]; readonly net: readonly [number | null, number | null] }[]; readonly pool: readonly [number | null, number | null]; readonly error?: string }[]
    readonly sample: string | null
    readonly testFiles: readonly string[]
  } | null
}

/** `decision_propose` / `decision_apply` meta: the 决策修改提案 card. */
export interface ProposalMeta {
  readonly kind: 'dsa/proposal'
  readonly proposal: ProposalView
}

/** Every meta the data-analysis tools persist. */
export type DsaMeta = RenderMeta | HealthMeta | ImportMeta | DiffMeta | StepMeta | ExportMeta | ProposalMeta | ReconcileMeta

/** One differing station of the 对账结果 card. */
export interface ReconcileRow {
  readonly station: string
  readonly name: string
  /** What differs, e.g. 总分 / 评级 / 奖金 / 扣罚 / 站点名单. */
  readonly field: string
  readonly engine: string
  readonly official: string
  readonly delta: string
  readonly cause: '映射' | '规则' | '覆盖' | '数据批次'
  readonly ambiguous: boolean
  readonly candidates: readonly { readonly cause: string; readonly label: string; readonly keys: readonly string[]; readonly strength: number }[]
  readonly decisionKeys: readonly string[]
  /** Trace id (in `runId`) behind the difference; null when the engine has no such station. */
  readonly trace: string | null
  readonly note: string
}

/** `reconcile` meta: the 对账结果 card (agreement rate, differences by cause, differing stations with a drill-down into their traces). */
export interface ReconcileMeta {
  readonly kind: 'dsa/reconcile'
  readonly traces: Readonly<Record<string, TraceRecord>>
  readonly id: string
  readonly version: string
  readonly period: string
  readonly runId: string
  readonly officialFile: string
  /** The engine side ran on the built-in sample city, not real data. */
  readonly sample: boolean
  readonly tolerance: number
  readonly stations: number
  readonly agreed: number
  readonly rate: number
  readonly passed: boolean
  readonly byCause: readonly { readonly cause: string; readonly count: number }[]
  readonly ambiguous: number
  readonly totalDiffs: number
  readonly rows: readonly ReconcileRow[]
  readonly warnings: readonly string[]
}
