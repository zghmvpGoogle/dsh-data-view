/**
 * Workbench view state shared by the tool cards and the metric library page:
 * which library version, view, object, and filters are showing, plus the
 * field mappings confirmed from a reply. Library content is not kept here; it
 * comes from the Host through `library/data`.
 */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import { analysisTabOf, libraryViewOf, type AnalysisTab, type LibraryView } from './analysis/library-view.ts'
import { libraryPlace, type ItemsSub } from './library/items/formula.ts'

/**
 * Library page views. `measures` is legacy: focus, setView, and a restored
 * snapshot with that view open 考核项 → 度量与映射 (`itemsSub`).
 */
export type { AnalysisTab, LibraryView }

export type { ItemsSub } from './library/items/formula.ts'

/** Ascending or descending column sort on the 考核结果 view. */
export type ResultsSortDir = 'asc' | 'desc'

/**
 * Places other surfaces may open: a view, or one of the earlier tab names
 * (`metrics`, `issues`, `overrides`, `templates`, `diff`), mapped by `focus`.
 */
export type LibraryTab = LibraryView | 'metrics' | 'issues' | 'overrides' | 'templates' | 'diff' | 'results'

export type ItemCategoryFilter = 'all' | 'weight' | 'adjust' | 'grade' | 'attention'
export type MeasureFilter = 'all' | 'unmapped' | 'mapped'
export type RulesTab = 'overrides' | 'grades' | 'payouts'
export type ChangesTab = 'deviations' | 'proposals' | 'log' | 'compare'

/** Shared workbench state. */
export interface WorkbenchState {
  /** Selected library version id; empty selects the current one. */
  versionId: string
  view: LibraryView
  /** Tab of the 数据分析 page. Shared with the library version picker. */
  analysisTab: AnalysisTab
  /** Selected item (scoring rule id or metric id) on the 考核项 view. */
  itemId: string
  /** Selected validation issue id on the 审核队列 view. */
  issueId: number
  itemCategory: ItemCategoryFilter
  itemQuery: string
  /** '' on the item list; 'measures' opens 度量与映射 inside 考核项. */
  itemsSub: ItemsSub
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
  setAnalysisTab: (draft: WorkbenchState, tab: AnalysisTab) => void
  selectItem: (draft: WorkbenchState, id: string) => void
  selectIssue: (draft: WorkbenchState, id: number) => void
  patch: (draft: WorkbenchState, change: Partial<Pick<WorkbenchState, 'itemCategory' | 'itemQuery' | 'itemsSub' | 'measureFilter' | 'rulesTab' | 'changesTab' | 'resultsQuery' | 'resultsGrade' | 'resultsGroupKey' | 'resultsGroupValue' | 'resultsMissingOnly' | 'resultsSortKey' | 'resultsSortDir' | 'resultsStationId'>>) => void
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
      versionId: '', view: 'overview', analysisTab: 'results', itemId: '', issueId: 0,
      itemCategory: 'all', itemQuery: '', itemsSub: '', measureFilter: 'all', rulesTab: 'overrides', changesTab: 'deviations', confirmedMappings: [],
      resultsQuery: '', resultsGrade: 'all', resultsGroupKey: '', resultsGroupValue: '', resultsMissingOnly: false,
      resultsSortKey: 'total', resultsSortDir: 'desc', resultsStationId: '',
    }),
    actions: {
      // Open a view; `target` is an item id on 考核项 or an issue id on 审核队列.
      focus: (draft, tab: LibraryTab, target?: string | number) => {
        // An old link that opened 考核结果 must not blank the library. The panel switch lives in openLibrary.
        if (tab === 'results') {
          draft.view = 'overview'
          draft.analysisTab = 'results'
          return
        }
        // Old links and 总览 blockers still say view/tab 'measures'.
        if (tab === 'measures') {
          const place = libraryPlace({ view: 'measures', measureFilter: draft.measureFilter })
          draft.view = place.view
          draft.itemsSub = place.itemsSub
          return
        }
        const view = LEGACY[tab] ?? libraryViewOf(tab)
        draft.view = view
        if (view === 'items') draft.itemsSub = ''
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
      setView: (draft, view: LibraryView) => {
        if (view === 'measures') {
          const place = libraryPlace({ view: 'measures', measureFilter: draft.measureFilter })
          draft.view = place.view
          draft.itemsSub = place.itemsSub
          return
        }
        draft.view = libraryViewOf(view)
        // 考核项 in the nav returns to the list; the subpage is the button or focus('measures').
        if (view === 'items') draft.itemsSub = ''
      },
      setAnalysisTab: (draft, tab: AnalysisTab) => { draft.analysisTab = analysisTabOf(tab) },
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
