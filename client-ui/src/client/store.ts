/**
 * Workbench view state shared by the tool cards and the metric library page:
 * which library version, view, object, and filters are showing, plus the
 * field mappings confirmed from a reply. Library content is not kept here; it
 * comes from the Host through `library/data`.
 */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

/** The eight views of the library page. */
export type LibraryView = 'overview' | 'results' | 'items' | 'review' | 'measures' | 'rules' | 'changes' | 'cases'

/** Ascending or descending column sort on the 考核结果 view. */
export type ResultsSortDir = 'asc' | 'desc'

/**
 * Places other surfaces may open: a view, or one of the earlier tab names
 * (`metrics`, `issues`, `overrides`, `templates`, `diff`), mapped by `focus`.
 */
export type LibraryTab = LibraryView | 'metrics' | 'issues' | 'overrides' | 'templates' | 'diff'

export type ItemCategoryFilter = 'all' | 'weight' | 'adjust' | 'grade' | 'attention'
export type MeasureFilter = 'all' | 'unmapped' | 'mapped'
export type RulesTab = 'overrides' | 'grades' | 'payouts'
export type ChangesTab = 'deviations' | 'proposals' | 'log' | 'compare'

/** Shared workbench state. */
export interface WorkbenchState {
  /** Selected library version id; empty selects the current one. */
  versionId: string
  view: LibraryView
  /** Selected item (scoring rule id or metric id) on the 考核项 view. */
  itemId: string
  /** Selected validation issue id on the 审核队列 view. */
  issueId: number
  itemCategory: ItemCategoryFilter
  itemQuery: string
  measureFilter: MeasureFilter
  rulesTab: RulesTab
  changesTab: ChangesTab
  /** Field mappings confirmed from a reply, by mapping text. */
  confirmedMappings: string[]
  /** 考核结果: search, grade chip (`all`, a grade name, or `未评级`), and one group value. */
  resultsQuery: string
  resultsGrade: string
  resultsGroupKey: string
  resultsGroupValue: string
  resultsMissingOnly: boolean
  /** Sort column: name, region, total, grade, rank, bonus, penalty, or `rule:<id>`. */
  resultsSortKey: string
  resultsSortDir: ResultsSortDir
  /** Open station detail; empty when the panel is closed. */
  resultsStationId: string
}

type WorkbenchActions = {
  focus: (draft: WorkbenchState, tab: LibraryTab, target?: string | number) => void
  selectVersion: (draft: WorkbenchState, versionId: string) => void
  setView: (draft: WorkbenchState, view: LibraryView) => void
  selectItem: (draft: WorkbenchState, id: string) => void
  selectIssue: (draft: WorkbenchState, id: number) => void
  patch: (draft: WorkbenchState, change: Partial<Pick<WorkbenchState, 'itemCategory' | 'itemQuery' | 'measureFilter' | 'rulesTab' | 'changesTab' | 'resultsQuery' | 'resultsGrade' | 'resultsGroupKey' | 'resultsGroupValue' | 'resultsMissingOnly' | 'resultsSortKey' | 'resultsSortDir' | 'resultsStationId'>>) => void
  confirmMapping: (draft: WorkbenchState, mapping: string) => void
}

const LEGACY: Record<string, LibraryView> = { metrics: 'items', issues: 'review', overrides: 'rules', templates: 'cases', diff: 'changes' }

/**
 * Create the workbench store before the first render.
 * @returns the registration-owned store handle.
 */
export function createWorkbenchStore(): EngineStoreHandle<WorkbenchState, WorkbenchActions> {
  return defineStore({
    init: (): WorkbenchState => ({
      versionId: '', view: 'overview', itemId: '', issueId: 0,
      itemCategory: 'all', itemQuery: '', measureFilter: 'all', rulesTab: 'overrides', changesTab: 'deviations', confirmedMappings: [],
      resultsQuery: '', resultsGrade: 'all', resultsGroupKey: '', resultsGroupValue: '', resultsMissingOnly: false,
      resultsSortKey: 'total', resultsSortDir: 'desc', resultsStationId: '',
    }),
    actions: {
      // Open a view; `target` is an item id on 考核项 or an issue id on 审核队列.
      focus: (draft, tab: LibraryTab, target?: string | number) => {
        const view = LEGACY[tab] ?? tab as LibraryView
        draft.view = view
        if (target === undefined) return
        if (view === 'items') { draft.itemId = String(target); draft.itemCategory = 'all'; draft.itemQuery = '' }
        if (view === 'review') draft.issueId = Number(target)
      },
      selectVersion: (draft, versionId: string) => {
        draft.versionId = versionId
        draft.itemId = ''
        draft.issueId = 0
        draft.itemCategory = 'all'
        draft.itemQuery = ''
        draft.measureFilter = 'all'
        draft.resultsQuery = ''
        draft.resultsGrade = 'all'
        draft.resultsGroupKey = ''
        draft.resultsGroupValue = ''
        draft.resultsMissingOnly = false
        draft.resultsSortKey = 'total'
        draft.resultsSortDir = 'desc'
        draft.resultsStationId = ''
      },
      setView: (draft, view: LibraryView) => { draft.view = view },
      selectItem: (draft, id: string) => { draft.itemId = id },
      selectIssue: (draft, id: number) => { draft.issueId = id },
      patch: (draft, change) => { Object.assign(draft, change) },
      confirmMapping: (draft, mapping: string) => {
        if (!draft.confirmedMappings.includes(mapping)) draft.confirmedMappings.push(mapping)
      },
    },
  })
}

/** The store handle type consumed by component props. */
export type WorkbenchStore = ReturnType<typeof createWorkbenchStore>
