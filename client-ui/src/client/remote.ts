/**
 * The typed client of the Host's `dsaLibrary` Remote namespace.
 *
 * The contract is `library-host/src/types.ts`, imported type-only through the
 * workspace dependency `@dsa/library-host` (the generated
 * `@dsa/library-host/remote` face is not needed for the shapes alone). The
 * generated methods resolve to `RemoteResult<T>`; this module unwraps them so the
 * data layer sees plain promises that reject with the Remote failure.
 *
 * `bindLibraryRemote` is called once from the client plugin body with a getter
 * for `ctx.remote.dsaLibrary`; the getter is read per call, so the namespace may
 * be mounted after this plugin starts.
 */
import type { DsaLibraryRemote } from '@dsa/library-host/src/types.ts'
import libraryRemoteContribution from '@dsa/library-host/remote'

export type {
  DataSourceStatus, DataSourceTable, DecisionReview, DecisionReviewState, DecisionTable, DiagnosisItem, DiagnosisOverride, DsaLibraryRemote, GradePair, HealthView, FormulaToken, LibraryDoc, LibraryIndexEntry, LineageKind, LineageLink, LineageNode, LineageRef, LineageSource, LibraryObjectView, LibrarySummary, MappingDraftInput, MappingSaveView, MappingTrialView, MeasureEdit, MoneyPair, NextGradeView, NumberPair, ObjectKind,
  BoardPatch, BoardRecord, BoardWidget, ObjectReview, Proposal, ResultEntry, ResultSnapshot, RerunOutcome, ProposalInput, ProposalStatus, ReconciliationSummary, ResultRule, ResultStation, ReviewEntry, ReviewFile, ReviewInput, ReviewStep, RunResults, RunSummary, SimulateRequest, SimulateView, SourceBlock, SourceView, StationDiagnosis, StationShift,
  TraceNode, TraceView, VersionComparison,
} from '@dsa/library-host/src/types.ts'

/** One row of data/library/mappings.json, passed through (optional Remote extension). */
export interface MappingEntry {
  kind: string
  target: string
  table?: string
  value?: string
  sql?: string
  note?: string
  origin?: string
  updatedAt?: string
  columns?: unknown[]
  keyColumn?: string
  dateColumn?: string
  monthColumn?: string
  filter?: string
  verification?: unknown
  [key: string]: unknown
}

/** The Remote as the data layer uses it; `mappings` exists only when the Host provides it. */
export interface LibraryClient extends DsaLibraryRemote {
  mappings?: () => Promise<MappingEntry[]>
}

type Result = { readonly ok: boolean; readonly value?: unknown; readonly error?: unknown }

function isResult(value: unknown): value is Result {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && typeof (value as Result).ok === 'boolean' && ('value' in value || 'error' in value)
}

/** Unwrap a `RemoteResult`; a plain value passes through. */
function unwrap(result: unknown): unknown {
  if (!isResult(result)) return result
  if (result.ok) return result.value
  throw result.error instanceof Error ? result.error : new Error(String((result.error as { message?: unknown } | undefined)?.message ?? result.error))
}

/**
 * Mount the generated `dsaLibrary` contribution on the client Remote. A Host
 * without the library service rejects or lacks the namespace; the page then shows
 * its error state instead of the whole workbench failing to load.
 * @param ctx - the client context carrying `remote`.
 * @returns a disposer for the mount.
 */
export async function mountLibraryRemote(ctx: unknown): Promise<() => Promise<void>> {
  const remote = (ctx as { remote?: { $mount?: (contribution: unknown) => Promise<() => Promise<void>> } }).remote
  try {
    const unmount = await remote?.$mount?.(libraryRemoteContribution)
    return unmount ?? (async () => {})
  } catch (error) {
    console.warn('[dsa] dsaLibrary Remote not mounted:', error)
    return async () => {}
  }
}

let source: () => Record<string, unknown> | undefined = () => undefined

/**
 * Point the data layer at the mounted namespace.
 * @param getter - returns `ctx.remote.dsaLibrary` (or `undefined` while unmounted).
 */
export function bindLibraryRemote(getter: () => unknown): void {
  source = getter as typeof source
}

/** Alias of `bindLibraryRemote` for tests and the offline demo. */
export const setLibraryRemote = bindLibraryRemote

const METHODS = [
  'list', 'get', 'object', 'issues', 'decisions', 'decisionReviews', 'confirmDecision', 'source', 'mappings', 'proposals', 'createProposal', 'applyProposal', 'rejectProposal',
  'revertProposal', 'reviews', 'review', 'sessionResults', 'result', 'rerunResult', 'trialResult', 'boards', 'board', 'saveResultToBoard', 'updateBoard', 'removeBoard', 'runWidget', 'compute', 'runs', 'dataSource', 'health', 'results', 'diagnose', 'simulate', 'trace', 'reconciliations', 'starterState', 'latestDataMonth', 'compare', 'lineage',
  'dataSources', 'saveDataSource', 'removeDataSource', 'setPrimaryDataSource', 'testDataSource', 'dataSourceTables',
  'mappingTrial', 'saveMapping', 'removeMapping',
] as const

/**
 * Get the library client. Every call re-resolves the namespace, so an unmounted
 * namespace surfaces as a rejected promise rather than a crash at render time.
 * @returns the client.
 */
export function libraryRemote(): LibraryClient {
  const client: Record<string, unknown> = {}
  for (const name of METHODS) {
    client[name] = async (...args: unknown[]) => {
      const namespace = source()
      const method = namespace?.[name]
      if (typeof method !== 'function') {
        if (name === 'mappings' || name === 'proposals' || name === 'runs' || name === 'reconciliations' || name === 'boards' || name === 'sessionResults') return []
        if (name === 'reviews') return { format: 'dsa-library-review/1', versionId: String(args[0] ?? ''), objects: {} }
        throw new Error('指标库服务不可用：Host 尚未挂载 dsaLibrary')
      }
      return unwrap(await (method as (...a: unknown[]) => unknown).apply(namespace, args))
    }
  }
  return client as unknown as LibraryClient
}

/** Whether the Host provides the optional `mappings` method. */
export function hasMappings(): boolean {
  return typeof source()?.mappings === 'function'
}
