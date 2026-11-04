/** Host service exposing the metric library (data/library) to the Web UI and to tools. */
import z from '@deepseek-ai/schemastery'
import { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService, Remote, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { LibraryStore, resolveLibraryRoot, resolveStateDir } from './store.ts'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ProposalService } from './proposals.ts'
import { AnnotationStore } from './annotations.ts'
import { ReviewStore } from './reviews.ts'
import { BoardStore } from './boards.ts'
import { RerunRegistry, ResultStore } from './session-results.ts'
import { RunStore } from './runs.ts'
import { CompareService } from './compare.ts'
import { ReconcileStore } from './reconciliations.ts'
import { SettlementStore } from './settlements.ts'
import type { AuditEntry, SettlementSummary } from './types.ts'
import { WhatIfService } from './whatif.ts'
import { LineageService, resolveColumn } from './lineage.ts'
import type {
  AnnotationFile, DataService, DataSourceEntry, MappingDraftInput, MappingSaveView, MappingTrialView, DataSourceInput, DataSourceList, DataSourceStatus, DataSourceTable, DataSourceTest, DecisionReview, DecisionTable, HealthView, LibraryDoc, LibraryObjectView, LibrarySummary, LineageNode, ObjectReview, Proposal, ProposalApproval, ProposalInput, ReviewFile,
  BoardPatch, BoardRecord, RerunOutcome, ResultEntry, ResultSnapshot, ReconciliationSummary, ReviewInput, RunInput, RunRecord, RunResults, RunSummary, SimulateRequest, SimulateView, SourceView, StationDiagnosis, TraceView, VersionComparison, Wire,
} from './types.ts'

export type * from './types.ts'
export { AUTO_PASS_CONFIDENCE, LibraryStore, resolveLibraryRoot, resolveStateDir } from './store.ts'
export { AUDIT_MIGRATIONS, AuditLog } from './audit.ts'
export { ProposalService } from './proposals.ts'
export { AnnotationStore } from './annotations.ts'
export { REVIEW_CHECKLIST, REVIEW_STEPS, ReviewStore } from './reviews.ts'
export { BoardStore, MAX_BOARDS, MAX_WIDGETS } from './boards.ts'
export { RERUNNABLE_TOOLS, RerunRegistry, ResultStore, sessionFile } from './session-results.ts'
export { RunStore, adaptSample, engineVersion, sampleDataStatus } from './runs.ts'
export { CompareService, deepDiff, diffLibraries } from './compare.ts'
export { ReconcileStore } from './reconciliations.ts'
export { SettlementStore, settlementChecks } from './settlements.ts'
export { WhatIfService } from './whatif.ts'
export { LineageService, resolveColumn }

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Metric library of performance-assessment schemes. */
    dsaLibrary: DsaLibraryService
  }
}

/** Configuration for the library host. */
export interface Config {
  /** Library root directory (holds index.json); omission uses DSA_LIBRARY_ROOT, then data/library above the package or the working directory. */
  libraryRoot?: string
  /** Reload when files under the root change; omission is true. */
  watch?: boolean
  /** Root of the data repository (scripts/, engine/, tests/) the proposal flow runs from; omission is two levels above the library root. */
  repoRoot?: string
  /** Runtime state directory (confirmations, reviews, annotations, proposals, runs, settlements, audit log); omission is DSA_STATE_DIR, then $DSH_HOME/dsa. */
  stateDir?: string
  /** Where engine runs are stored; omission is runs/ under the state directory. */
  runsRoot?: string
  /** Where settlement runs are stored; omission is settlements/ under the state directory. */
  settlementsRoot?: string
}

/** Run a proposal operation; its failure reaches the caller as a Remote bad-request with the message intact. */
/** Whether a directory holds any file, at any depth (missing directory: false). */
function hasFiles(dir: string): boolean {
  try {
    return readdirSync(dir, { withFileTypes: true }).some(entry => entry.isFile() ? !entry.name.startsWith('.') : entry.isDirectory() && hasFiles(join(dir, entry.name)))
  } catch { return false }
}

async function refusing<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof RemoteError) throw error
    throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : String(error), {})
  }
}

export class DsaLibraryService extends TypertRemoteService {
  static Config: z<Config> = z.object({
    libraryRoot: z.string().default('').description('Library root directory, e.g. /path/to/repo/data/library; empty uses DSA_LIBRARY_ROOT or data/library above the working directory'),
    watch: z.boolean().default(true),
    repoRoot: z.string().default('').description('Data repository root used by decision proposals (scripts/, engine/, tests/); empty uses two levels above the library root'),
    stateDir: z.string().default('').description('Runtime state directory (confirmations, reviews, annotations, proposals, runs, settlements, audit log); empty uses DSA_STATE_DIR, then $DSH_HOME/dsa'),
    runsRoot: z.string().default('').description('Directory engine runs are stored in; empty uses runs/ under the state directory'),
    settlementsRoot: z.string().default('').description('Directory settlement runs are stored in; empty uses settlements/ under the state directory'),
  })

  /** Shared loader and query store; tools read the library through it. */
  readonly store: LibraryStore
  /** Decision-change proposals over the same store; the decision_* tools and the Remote methods below share it. */
  readonly proposalService: ProposalService
  /** Review ladder of library objects (data/library/reviews). */
  readonly reviewStore: ReviewStore
  /** Saved result boards (boards/index.json). A board stores what to show, not the numbers. */
  readonly boardStore: BoardStore
  /** The results each conversation showed (session-results/<session>.json): card meta and recipe, for the 结果 tab. */
  readonly resultStore: ResultStore
  /** Recipe runners by tool, registered by @dsa/tools: compute a result again without the model. */
  readonly rerun: RerunRegistry
  /** Aliases, notes and display names (data/library/annotations). Not part of the library and not used by the engine. */
  readonly annotationStore: AnnotationStore
  /** Stored engine runs (data/runs). compute without an input uses the data service when it has data, otherwise the sample city. */
  readonly runStore: RunStore
  /** Stored reconciliations with the official results (data/runs/reconcile-*.json). */
  readonly reconcileStore: ReconcileStore
  /** Settlement runs (data/settlements): a frozen month per city, published as the baseline of the tools and pages. */
  readonly settlementStore: SettlementStore
  /** Version comparison: scheme differences plus the engine impact on one input (dsaLibrary.compare). */
  readonly compareService: CompareService
  /** Station loss analysis and what-if scoring on a stored run (dsaLibrary.diagnose / simulate). */
  readonly whatIf: WhatIfService
  /** Column lineage: formula tokens, or the table and columns a leaf is read from (dsaLibrary.lineage). */
  readonly lineageService: LineageService

  constructor(ctx: Context, config: Config) {
    super(ctx, 'dsaLibrary')
    this.store = new LibraryStore(resolveLibraryRoot(config.libraryRoot), { stateDir: resolveStateDir(config.stateDir) })
    this.proposalService = new ProposalService(this.store, config.repoRoot ? { repoRoot: config.repoRoot } : {})
    this.reviewStore = new ReviewStore(this.store)
    this.boardStore = new BoardStore(this.store)
    this.resultStore = new ResultStore(this.store)
    this.rerun = new RerunRegistry()
    this.annotationStore = new AnnotationStore(this.store)
    this.runStore = new RunStore(this.store, {
      pipeline: () => this.proposalService.pipeline(), sample: () => this.proposalService.sample(),
      engineVersion: () => this.proposalService.engineVersion(),
      dir: config.runsRoot ? config.runsRoot : join(this.store.stateDir, 'runs'),
    })
    this.reconcileStore = new ReconcileStore(this.store, this.runStore.dir)
    this.settlementStore = new SettlementStore(this.store, config.settlementsRoot ? config.settlementsRoot : join(this.store.stateDir, 'settlements'))
    this.compareService = new CompareService(this.store, this.runStore)
    this.whatIf = new WhatIfService(this.runStore, this.proposalService)
    this.lineageService = new LineageService(this.store, this.runStore, this.proposalService)
    ctx.logger.info(`dsa-library-host: library root ${this.store.root}, state ${this.store.stateDir}`)
    if (config.watch !== false) ctx.effect(() => this.store.watch())
  }

  /** @returns Every library version with provisional flag and counts. */
  @Remote('list')
  async list(): Promise<Wire<LibrarySummary>[]> {
    return this.store.list()
  }

  /**
   * @param versionId - library version id from list().
   * @returns The library document; unknown versions fail.
   */
  @Remote('get')
  async get(versionId: string): Promise<Wire<LibraryDoc>> {
    const doc = this.store.get(versionId)
    if (!doc) throw new Error(`dsa-library-host: unknown library version "${versionId}"`)
    return doc
  }

  /**
   * @param versionId - library version id.
   * @param id - object id in any library array.
   * @returns The object with sources, issues, decision keys and change history, or null.
   */
  @Remote('object')
  async object(versionId: string, id: string): Promise<Wire<LibraryObjectView> | null> {
    return this.store.object(versionId, id)
  }

  /**
   * @param versionId - library version id.
   * @returns The library's validation issues with their resolutions.
   */
  @Remote('issues')
  async issues(versionId: string): Promise<Wire<any[]>> {
    return this.store.issues(versionId)
  }

  /**
   * @param period - decision table period, e.g. 2026-10.
   * @returns The decision table, or null.
   */
  @Remote('decisions')
  async decisions(period: string): Promise<Wire<DecisionTable> | null> {
    return this.store.decisions(period)
  }

  /**
   * @param period - decision table period.
   * @returns Every decision of the period with its review state: confirmed, auto (confidence ≥ 0.8) or pending.
   */
  @Remote('decisionReviews')
  async decisionReviews(period: string): Promise<Wire<DecisionReview>[]> {
    return refusing(() => this.store.decisionReviews(period) as Wire<DecisionReview>[])
  }

  /**
   * Confirm one decision. Writes data/library/decisions/<period>.confirmations.json only; the decision table and the
   * libraries are unchanged, and the decision stops being 代确认 in every city that uses it. The actor is the dsh principal.
   */
  @Remote('confirmDecision')
  async confirmDecision(period: string, key: string): Promise<Wire<DecisionReview>> {
    const principal = (this.ctx as unknown as { invocation?: { peer?: { principal?: { kind?: string } } } }).invocation?.peer?.principal?.kind
    return refusing(() => this.store.confirmDecision(period, key, principal ?? 'user') as Wire<DecisionReview>)
  }

  /**
   * Extension beyond the DsaLibraryRemote contract (optional on the client).
   * @returns The field mappings in use: the connected data source's, else data/library/mappings.json.
   */
  @Remote('mappings')
  async mappings(): Promise<Wire<Record<string, any>[]>> {
    return this.runStore.mappings()
  }

  /** @returns Decision-change proposals (data/library/proposals/dp-*.json), newest first. */
  @Remote('proposals')
  async proposals(): Promise<Wire<Proposal>[]> {
    return this.proposalService.list()
  }

  /**
   * Create a proposal from user feedback; the same code path as the decision_propose tool.
   * Without patch ops a decision change is saved as needs-patch.
   * @param input - the decision or interpretation key, the change and the feedback behind it.
   * @returns The saved proposal; an unknown key or a change that does not apply cleanly fails.
   */
  @Remote('createProposal')
  async createProposal(input: Wire<ProposalInput>): Promise<Wire<Proposal>> {
    return refusing(() => this.proposalService.propose({ ...input, createdBy: input.createdBy ?? 'user' } as ProposalInput))
  }

  /**
   * Reject a pending or needs-patch proposal; nothing changes in the libraries.
   * @param id - proposal id (dp-...).
   * @param reason - why it was rejected.
   */
  @Remote('rejectProposal')
  async rejectProposal(id: string, reason: string): Promise<Wire<Proposal>> {
    return refusing(() => this.proposalService.reject(id, reason))
  }

  /**
   * Take back an applied proposal: creates the reverse proposal (decision table back to the pre-apply revision) that is
   * approved, applied and tested like any other. Nothing is written until that one is applied.
   * @param id - the applied proposal's id (dp-...).
   * @param reason - why it is taken back.
   * @returns the pending reverse proposal.
   */
  @Remote('revertProposal')
  async revertProposal(id: string, reason: string): Promise<Wire<Proposal>> {
    return refusing(() => this.proposalService.revert(id, reason))
  }

  /**
   * @param versionId - library version id.
   * @returns Aliases, notes and display names of the version (data/library/annotations/<period>/<city>.json). Unknown versions fail; a version nobody has annotated returns an empty file.
   */
  @Remote('annotations')
  async annotations(versionId: string): Promise<Wire<AnnotationFile>> {
    return refusing(() => {
      const file = this.annotationStore.read(versionId)
      if (!file) throw new Error(`没有指标库版本 ${versionId}`)
      return file as Wire<AnnotationFile>
    })
  }

  /**
   * @param versionId - library version id.
   * @returns The review state of every object of the version (data/library/reviews/<period>/<city>.json); unknown versions fail.
   */
  @Remote('reviews')
  async reviews(versionId: string): Promise<Wire<ReviewFile>> {
    return refusing(() => {
      const file = this.reviewStore.read(versionId)
      if (!file) throw new Error(`没有指标库版本 ${versionId}`)
      return file as Wire<ReviewFile>
    })
  }

  /**
   * The results a conversation showed, oldest first, without their meta.
   * @param sessionId - the conversation.
   */
  @Remote('sessionResults')
  async sessionResults(sessionId: string): Promise<Wire<ResultEntry[]>> {
    return this.resultStore.list(String(sessionId)) as Wire<ResultEntry[]>
  }

  /**
   * One result of a conversation with the card meta it showed.
   * @param sessionId - the conversation.
   * @param ref - the card's `resultRef`.
   * @returns the snapshot, or null when it was cleared or never existed.
   */
  @Remote('result')
  async result(sessionId: string, ref: string): Promise<Wire<ResultSnapshot> | null> {
    return this.resultStore.get(String(sessionId), String(ref)) as Wire<ResultSnapshot> | null
  }

  /**
   * Compute a conversation result again from its recipe on the current data.
   * @param sessionId - the conversation.
   * @param ref - the card's `resultRef`.
   * @returns the new meta, or why it could not be computed.
   */
  @Remote('rerunResult')
  async rerunResult(sessionId: string, ref: string): Promise<Wire<RerunOutcome>> {
    const snapshot = this.resultStore.get(String(sessionId), String(ref))
    if (!snapshot) return { ok: false, reason: '这个结果已经清理，可以在对话里重新问一次。', at: new Date().toISOString() }
    if (!snapshot.recipe) return { ok: false, reason: '这个结果不能重算：它的数字不是工具算出来的。', at: new Date().toISOString() }
    return await this.rerun.run(snapshot.recipe) as Wire<RerunOutcome>
  }

  /**
   * 按当前数据试算: compute a result whose baseline is the month's published settlement again on the current warehouse
   * data, not the settlement's frozen input. The outcome is a trial (试算), never the settlement.
   * @param sessionId - the conversation.
   * @param ref - the card's `resultRef`.
   * @returns the new meta, or why it could not be computed.
   */
  @Remote('trialResult')
  async trialResult(sessionId: string, ref: string): Promise<Wire<RerunOutcome>> {
    const snapshot = this.resultStore.get(String(sessionId), String(ref))
    if (!snapshot) return { ok: false, reason: '这个结果已经清理，可以在对话里重新问一次。', at: new Date().toISOString() }
    if (!snapshot.recipe) return { ok: false, reason: '这个结果不能重算：它的数字不是工具算出来的。', at: new Date().toISOString() }
    return await this.rerun.run(snapshot.recipe, { live: true }) as Wire<RerunOutcome>
  }

  /** Saved boards, most recently changed first. */
  @Remote('boards')
  async boards(): Promise<Wire<BoardRecord[]>> {
    return this.boardStore.list() as Wire<BoardRecord[]>
  }

  /** One board, or null. */
  @Remote('board')
  async board(id: string): Promise<Wire<BoardRecord> | null> {
    return this.boardStore.get(String(id)) as Wire<BoardRecord> | null
  }

  /**
   * Save a conversation result as a board widget: its recipe, not its numbers.
   * @param input - the result, the widget title, and the board to add to (or a new board's title and month rule).
   */
  @Remote('saveResultToBoard')
  async saveResultToBoard(input: Wire<{ sessionId: string; ref: string; title: string; boardId?: string; boardTitle?: string; follow?: 'fixed' | 'latest' }>): Promise<Wire<BoardRecord>> {
    return refusing(() => {
      const snapshot = this.resultStore.get(String(input.sessionId), String(input.ref))
      if (!snapshot) throw new Error('这个结果已经清理，不能再存为看板')
      return this.boardStore.saveResult(snapshot, {
        title: String(input.title ?? ''),
        ...(input.boardId ? { boardId: String(input.boardId) } : {}),
        ...(input.boardTitle ? { boardTitle: String(input.boardTitle) } : {}),
        ...(input.follow === 'latest' || input.follow === 'fixed' ? { follow: input.follow } : {}),
      }) as Wire<BoardRecord>
    })
  }

  /** Rename, note, rescope, reorder or remove widgets, change a widget's title, view or width. */
  @Remote('updateBoard')
  async updateBoard(id: string, patch: Wire<BoardPatch>): Promise<Wire<BoardRecord>> {
    return refusing(() => this.boardStore.update(String(id), patch as BoardPatch) as Wire<BoardRecord>)
  }

  /** Delete a board. */
  @Remote('removeBoard')
  async removeBoard(id: string): Promise<boolean> {
    return this.boardStore.remove(String(id))
  }

  /**
   * Compute one widget again, on the board's version (or its city's newest with follow: latest), or on `versionId`.
   * @returns the new card meta, or why it could not be computed; only the time and run are recorded, not the numbers.
   */
  @Remote('runWidget')
  async runWidget(boardId: string, widgetId: string, versionId?: string): Promise<Wire<RerunOutcome>> {
    const board = this.boardStore.get(String(boardId))
    const widget = board?.widgets.find(w => w.id === String(widgetId))
    const at = new Date().toISOString()
    if (!board || !widget) return { ok: false, reason: '这个组件已经不在看板上', at }
    const target = this.boardStore.runTarget(board, widget, versionId ? String(versionId) : undefined)
    if ('reason' in target) return { ok: false, reason: target.reason, at }
    const out = await this.rerun.run(widget.recipe, target.override)
    if (out.ok) this.boardStore.noteRun(board.id, widget.id, { at: out.at, ...(out.runId ? { runId: out.runId } : {}), ...(out.versionId ? { versionId: out.versionId } : {}) })
    return out as Wire<RerunOutcome>
  }

  /**
   * Record one review action (checklist ticks, a step up the ladder with its evidence, or a step back with a reason).
   * Nothing in library.json changes. The actor is the dsh principal of the call.
   * @param versionId - library version id.
   * @param objectId - the object (a scoring rule, metric, ...) being reviewed.
   * @returns The object's new review state; a step that is not allowed fails with the reason.
   */
  @Remote('review')
  async review(versionId: string, objectId: string, input: Wire<ReviewInput>): Promise<Wire<ObjectReview>> {
    const principal = (this.ctx as unknown as { invocation?: { peer?: { principal?: { kind?: string } } } }).invocation?.peer?.principal?.kind
    return refusing(() => this.reviewStore.record(versionId, objectId, input as ReviewInput, principal ?? 'user') as Wire<ObjectReview>)
  }

  /**
   * Run the engine on a version and store the run (data/runs/<runId>.json). The same library and input find the stored run.
   * @param versionId - library version id.
   * @param input - city-month input; omitted (or null) asks the registered data service, then the sample city.
   * @param options - `refresh`: the data service reads the source again (重新计算).
   * @returns The run's summary.
   */
  @Remote('compute')
  async compute(versionId: string, input?: Wire<RunInput>, options?: Wire<{ refresh?: boolean }>): Promise<Wire<RunSummary>> {
    // without an input the month's published settlement is the result, frozen; 重新计算 then gives the same run
    if (input === undefined || input === null) {
      const run = this.publishedRun(versionId)
      if (run) {
        const { stationNames: _names, result: _result, input: _input, ...summary } = run
        return summary
      }
    }
    // refresh (重新计算): read the warehouse again instead of reusing the last fetch (docs/foundation-plan.md F1.2)
    return refusing(() => this.runStore.compute(versionId, (input ?? undefined) as RunInput | undefined, options?.refresh === true ? { refresh: true } : undefined))
  }

  /** The frozen run of the version's published settlement, put back in the run store; null without one. */
  private publishedRun(versionId: string): RunRecord | null {
    const entry = this.store.resolveVersion(versionId)
    const published = entry ? this.settlementStore.published(entry.scope.values.join('、'), entry.period) : null
    const run = published && published.versionId === entry!.versionId ? this.settlementStore.run(published.id) : null
    if (run) this.runStore.restore(run)
    return run
  }

  /**
   * @param city - only this city's settlements; omit for all.
   * @param period - only this period's; omit for all.
   * @returns Settlement runs, newest first, with their checks and state.
   */
  @Remote('settlements')
  async settlements(city?: string, period?: string): Promise<Wire<SettlementSummary>[]> {
    return this.settlementStore.list({ ...(city ? { city } : {}), ...(period ? { period } : {}) })
  }

  /**
   * Publish a draft settlement (the page's approval): it becomes the month's baseline and the one before is superseded.
   * @param id - settlement id (stl-…).
   * @param by - who approves.
   * @returns The published settlement; a failing check, an unknown id or a non-draft refuses.
   */
  @Remote('settlementPublish')
  async settlementPublish(id: string, by: string): Promise<Wire<SettlementSummary>> {
    return refusing(() => this.settlementStore.publish(id, by || 'page'))
  }

  /**
   * @param target - only this target's records (`settlement:stl-…`, `decision:2026-10:key`; a trailing * matches a prefix).
   * @param limit - at most this many (default 100).
   * @returns Audit records of the runtime state, newest first.
   */
  @Remote('audit')
  async audit(target?: string, limit?: number): Promise<Wire<AuditEntry>[]> {
    return this.store.audit.list({ ...(target ? { target } : {}), ...(limit ? { limit } : {}) })
  }

  /** @returns Stored engine runs, newest first. */
  @Remote('runs')
  async runs(): Promise<Wire<RunSummary>[]> {
    return this.runStore.list()
  }

  /**
   * Register the data-source adapter used when compute() is called without an input. Not a Remote method.
   * Tools call this from their plugin; null clears it and compute falls back to the sample city.
   */
  setDataService(service: DataService | null): void {
    this.runStore.setDataService(service)
  }

  /**
   * Where compute() reads city data when no input is given.
   * @returns Sample status (label 样例数据) when no data service is registered.
   */
  @Remote('dataSource')
  async dataSource(): Promise<Wire<DataSourceStatus>> {
    return refusing(() => this.runStore.dataSource())
  }

  /** @returns The 数据源 page's connections, which one is primary, and whether passwords can be saved. */
  @Remote('dataSources')
  async dataSources(): Promise<Wire<DataSourceList>> {
    return refusing(() => this.runStore.sources().list())
  }

  /**
   * Create or edit a PostgreSQL connection. The password goes to the credential store and is never returned.
   * @param input - connection settings; no id creates one, and the first connection becomes primary.
   */
  @Remote('saveDataSource')
  async saveDataSource(input: Wire<DataSourceInput>): Promise<Wire<DataSourceEntry>> {
    return refusing(() => this.runStore.sources().save(input as DataSourceInput))
  }

  /** @param id - connection to remove; the primary one only when it is the last. */
  @Remote('removeDataSource')
  async removeDataSource(id: string): Promise<Wire<DataSourceList>> {
    return refusing(() => this.runStore.sources().remove(id))
  }

  /** @param id - connection every read goes to from now on. */
  @Remote('setPrimaryDataSource')
  async setPrimaryDataSource(id: string): Promise<Wire<DataSourceList>> {
    return refusing(() => this.runStore.sources().setPrimary(id))
  }

  /** @param target - a saved connection id, or unsaved settings. A failed connection is a result, not an error. */
  @Remote('testDataSource')
  async testDataSource(target: string | Wire<DataSourceInput>): Promise<Wire<DataSourceTest>> {
    return refusing(() => this.runStore.sources().test(target as string | DataSourceInput))
  }

  /** @param id - connection whose tables and columns to list. */
  @Remote('dataSourceTables')
  async dataSourceTables(id: string): Promise<Wire<DataSourceTable>[]> {
    return refusing(() => this.runStore.sources().tables(id))
  }

  /**
   * Try a field mapping on the primary data source, read the way compute reads; nothing is written.
   * @param versionId - library version whose cities and period to read.
   * @param measure - measure id, name or alias (ignored for kind `entity`).
   */
  @Remote('mappingTrial')
  async mappingTrial(versionId: string, measure: string, draft: Wire<MappingDraftInput>): Promise<Wire<MappingTrialView>> {
    return refusing(() => this.runStore.mappingEditor().trial(versionId, measure, draft as MappingDraftInput))
  }

  /** Trial, then save a passing draft into the primary source's mapping file (verified by trial, origin user). */
  @Remote('saveMapping')
  async saveMapping(versionId: string, measure: string, draft: Wire<MappingDraftInput>): Promise<Wire<MappingSaveView>> {
    return refusing(() => this.runStore.mappingEditor().save(versionId, measure, draft as MappingDraftInput, 'user'))
  }

  /** @param target - measure id, or `station` with kind `entity`. */
  @Remote('removeMapping')
  async removeMapping(target: string, kind?: 'measure' | 'entity'): Promise<Wire<{ file: string; removed: number }>> {
    return refusing(() => this.runStore.mappingEditor().remove(kind === 'entity' ? 'entity' : 'measure', target))
  }

  /**
   * Data health of one version's period on the connected source.
   * @param versionId - library version id.
   * @returns A dsa/health card, or null when the source is the sample city.
   */
  @Remote('health')
  async health(versionId: string): Promise<Wire<HealthView> | null> {
    return refusing(async () => {
      const health = await this.runStore.health(versionId)
      return health as Wire<HealthView> | null
    })
  }

  /**
   * Table-shaped scores, grades and payout of a stored run.
   * @param runId - run id (run-...).
   * @returns The rows, or null when the run is unknown.
   */
  @Remote('results')
  async results(runId: string): Promise<Wire<RunResults> | null> {
    const view = this.runStore.results(runId)
    if (!view) return null
    // whether these numbers are the month's settlement or a trial (试算)
    const entry = this.store.entry(view.versionId)
    const published = entry ? this.settlementStore.published(entry.scope.values.join('、'), entry.period) : null
    const own = this.settlementStore.list({ city: view.city }).find(s => s.runId === runId)
    return {
      ...view,
      settlement: own ? { id: own.id, state: own.state, at: own.history.at(-1)?.at ?? own.createdAt } : null,
      publishedSettlement: published ? published.id : null,
    }
  }

  /**
   * Item losses of one station in a stored run. Null when the run is unknown.
   * Source fields match results() of the same run. An unknown station fails with a Chinese message.
   * @param runId - run id (run-...).
   * @param station - station id.
   */
  @Remote('diagnose')
  async diagnose(runId: string, station: string): Promise<Wire<StationDiagnosis> | null> {
    return refusing(() => this.whatIf.diagnose(runId, station))
  }

  /**
   * What-if on a stored run. The baseline is the stored result, not a fresh engine run.
   * `nextGrade` searches the smallest measure change; when measures change, the scenario is stored via compute().
   * An empty request, an unknown measure, or an unknown assessment item fails with a Chinese message.
   * @param runId - run id (run-...).
   * @param station - station id.
   * @param request - measure edits and/or an assessment item to lift to the next grade.
   */
  @Remote('simulate')
  async simulate(runId: string, station: string, request: Wire<SimulateRequest>): Promise<Wire<SimulateView>> {
    return refusing(() => this.whatIf.simulate(runId, station, request as SimulateRequest))
  }

  /**
   * Compare two versions (two months of one city, or two cities): which objects and fields differ, and what the engine
   * gives each station under each version on the same input (the connected data source when one is registered, otherwise the sample city).
   * Archived versions can be compared; nothing is written to the libraries.
   * @param fromVersionId - the version to compare from ("before").
   * @param toVersionId - the version to compare to ("after").
   * @param input - city-month input both versions run on; omitted uses the connected data source, or the sample city when none is registered.
   */
  @Remote('compare')
  async compare(fromVersionId: string, toVersionId: string, input?: Wire<RunInput>): Promise<Wire<VersionComparison>> {
    return refusing(() => this.compareService.compare(fromVersionId, toVersionId, input as RunInput | undefined))
  }

  /**
   * One step of a column's lineage: how an object is computed (formula with openable references) or, for a measure,
   * parameter or the station list, which table and columns it is read from.
   * @param versionId - library version id.
   * @param id - library object id, `station`, or `param:<ruleId>:<name>`.
   * @returns The node, or null when the version or object is unknown.
   */
  @Remote('lineage')
  async lineage(versionId: string, id: string): Promise<Wire<LineageNode> | null> {
    return refusing(() => this.lineageService.node(versionId, id))
  }

  /**
   * @param versionId - library version id; omitted lists every version's.
   * @returns Stored reconciliations with the official results, newest first (summary, no per-station differences).
   */
  /**
   * What the blank-session starter questions may offer (docs/foundation-plan.md F1.3): reconciliation needs an
   * official settlement file under data/official/, or sample or synthetic data (which get a synthetic settlement).
   */
  @Remote('starterState')
  async starterState(): Promise<{ official: boolean }> {
    let kind = 'sample', synthetic = false
    try { const status = await this.runStore.dataSource(); kind = status.kind; synthetic = status.synthetic } catch { /* no source: sample */ }
    if (kind === 'sample' || synthetic) return { official: true }
    return { official: hasFiles(join(this.proposalService.repoRoot, 'data/official')) }
  }

  /** The newest month (YYYY-MM) the primary data source holds, or null; the 数据分析 page compares it with the newest scheme. */
  @Remote('latestDataMonth')
  async latestDataMonth(): Promise<string | null> {
    return this.runStore.latestDataMonth()
  }

  @Remote('reconciliations')
  async reconciliations(versionId?: string): Promise<Wire<ReconciliationSummary>[]> {
    return this.reconcileStore.list(versionId)
  }

  /**
   * @param runId - run id (run-...).
   * @param traceId - trace id such as G01/score/score_delivery_on_time_rate.
   * @returns The explain tree of that number, or null when the run or trace is unknown.
   */
  @Remote('trace')
  async trace(runId: string, traceId: string): Promise<Wire<TraceView> | null> {
    return refusing(() => this.runStore.trace(runId, traceId) as Promise<Wire<TraceView> | null>)
  }

  /**
   * Apply a pending proposal after dsh approval (`ctx.approval`). The approval request is tied to the agent of
   * `sessionId` and needs an open turn there; outside one the call fails closed. In a conversation the
   * decision_apply tool is the usual way in (its pre-execute ask goes through the same approval service).
   * @param id - proposal id (dp-...).
   * @param sessionId - conversation the approval is asked in.
   * @returns The proposal: `applied`, or `failed` with the error and rollback evidence.
   */
  @Remote('applyProposal')
  async applyProposal(id: string, sessionId?: string): Promise<Wire<Proposal>> {
    return refusing(async () => {
      const proposal = this.proposalService.get(id)
      if (!proposal) throw new Error(`没有提案 ${id}`)
      const approval = await this.askApproval(proposal, sessionId)
      return this.proposalService.apply(id, approval)
    })
  }

  /** Ask dsh for approval to apply a proposal; fails closed when there is no agent, no open turn, or no answer. */
  private async askApproval(proposal: Proposal, sessionId: string | undefined): Promise<ProposalApproval> {
    const get = (name: string): any => (this.ctx as unknown as { get(name: string): unknown }).get(name)
    const approval = get('approval'), agents = get('agents')
    if (!approval || !agents) throw new Error('没有 dsh 审批服务（ctx.approval），不能应用提案')
    const agent = sessionId ? agents.get(sessionId) : undefined
    if (!agent) throw new Error('应用提案需要在一个对话里审批；请在对话中确认提案卡片，或让助手调用 decision_apply')
    let outcome: string
    let evidence: string[] = []
    try {
      const deviations = this.proposalService.deviations(proposal)
      const note = deviations.length ? `。注意：该提案偏离方案原文：${deviations.join('；')}` : ''
      outcome = await approval.request({
        agent, toolName: 'decision_apply',
        reason: `应用决策提案 ${proposal.id}：修改 ${proposal.key}，并对 ${proposal.period} 的全部指标库重新应用决策表、跑引擎回归和库校验（tests/library）${note}`,
        displayReason: { en: `Apply decision proposal ${proposal.id} (${proposal.key})${deviations.length ? ' — deviates from the scheme text' : ''}`, zh: `应用决策提案 ${proposal.id}（${proposal.key}）：改决策表、重新应用到全部指标库并跑测试${note}` },
      })
      evidence = deviations
    } catch (error) {
      throw new Error(`无法发起审批（需要处于对话回合内）：${error instanceof Error ? error.message : String(error)}`)
    }
    if (outcome !== 'allowed-once') throw new Error(`审批未通过（${outcome}），提案未应用`)
    return { outcome: 'allowed-once', via: 'ctx.approval', at: new Date().toISOString(), ...(sessionId ? { sessionId } : {}), ...(evidence.length ? { deviations: evidence } : {}) }
  }

  /**
   * @param versionId - library version id.
   * @param address - source address such as b12, b12r3c4, b12i2, optionally with a _n suffix.
   * @returns The original scheme text with neighbouring blocks, or null.
   */
  @Remote('source')
  async source(versionId: string, address: string): Promise<Wire<SourceView> | null> {
    return this.store.source(versionId, address)
  }
}

export default DsaLibraryService
