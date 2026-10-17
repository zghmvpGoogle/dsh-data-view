/** Host service exposing the metric library (data/library) to the Web UI and to tools. */
import z from '@deepseek-ai/schemastery'
import { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService, Remote, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { LibraryStore, resolveLibraryRoot } from './store.ts'
import { ProposalService } from './proposals.ts'
import type {
  DecisionTable, LibraryDoc, LibraryObjectView, LibrarySummary, Proposal, ProposalApproval, ProposalInput, SourceView, Wire,
} from './types.ts'

export type * from './types.ts'
export { LibraryStore, resolveLibraryRoot } from './store.ts'
export { ProposalService } from './proposals.ts'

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
}

/** Run a proposal operation; its failure reaches the caller as a Remote bad-request with the message intact. */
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
  })

  /** Shared loader and query store; tools read the library through it. */
  readonly store: LibraryStore
  /** Decision-change proposals over the same store; the decision_* tools and the Remote methods below share it. */
  readonly proposalService: ProposalService

  constructor(ctx: Context, config: Config) {
    super(ctx, 'dsaLibrary')
    this.store = new LibraryStore(resolveLibraryRoot(config.libraryRoot))
    this.proposalService = new ProposalService(this.store, config.repoRoot ? { repoRoot: config.repoRoot } : {})
    ctx.logger.info(`dsa-library-host: library root ${this.store.root}`)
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
   * Extension beyond the DsaLibraryRemote contract (optional on the client).
   * @returns The field-mapping rows of data/library/mappings.json.
   */
  @Remote('mappings')
  async mappings(): Promise<Wire<Record<string, any>[]>> {
    return this.store.mappings()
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
        reason: `应用决策提案 ${proposal.id}：修改 ${proposal.key}，并对 ${proposal.period} 的全部指标库重新应用决策表、跑引擎回归和 npm test${note}`,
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
