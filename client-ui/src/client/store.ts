/**
 * Workbench viewing and interaction state shared by the tool cards and the
 * metric library page: library navigation, analyst decisions on validation
 * findings, and field mappings confirmed from a reply. In the prototype these
 * decisions stay in the browser; the production design writes them through
 * `metric_update` and the change log.
 */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

/** Library page tabs. */
export type LibraryTab = 'metrics' | 'issues' | 'overrides' | 'templates' | 'changes' | 'diff'

/** How the analyst handled one validation finding. */
export type IssueDecision = 'accept' | 'keep' | 'rewrite'

/** Shared workbench state. */
export interface WorkbenchState {
  tab: LibraryTab
  /** Selected metric id on the metrics tab. */
  metric: string
  /** Analyst decisions keyed by finding id. */
  decisions: Record<number, IssueDecision>
  /** Field mappings confirmed from a reply, by mapping text. */
  confirmedMappings: string[]
  /** Whether the reviewed draft was committed as the current version. */
  committed: boolean
}

type WorkbenchActions = {
  focus: (draft: WorkbenchState, tab: LibraryTab, metric?: string) => void
  decide: (draft: WorkbenchState, issue: number, decision: IssueDecision) => void
  confirmMapping: (draft: WorkbenchState, mapping: string) => void
  commit: (draft: WorkbenchState) => void
}

/**
 * Create the workbench store before the first render.
 * @returns the registration-owned store handle.
 */
export function createWorkbenchStore(): EngineStoreHandle<WorkbenchState, WorkbenchActions> {
  return defineStore({
    init: (): WorkbenchState => ({ tab: 'metrics', metric: 'ontime_rate', decisions: {}, confirmedMappings: [], committed: false }),
    actions: {
      focus: (draft, tab: LibraryTab, metric?: string) => {
        draft.tab = tab
        if (metric !== undefined) draft.metric = metric
      },
      decide: (draft, issue: number, decision: IssueDecision) => { draft.decisions[issue] = decision },
      confirmMapping: (draft, mapping: string) => {
        if (!draft.confirmedMappings.includes(mapping)) draft.confirmedMappings.push(mapping)
      },
      commit: (draft) => { draft.committed = true },
    },
  })
}

/** The store handle type consumed by component props. */
export type WorkbenchStore = ReturnType<typeof createWorkbenchStore>
