/**
 * Library navigation after 考核结果 moved to 数据分析.
 * A stored `view: 'results'` (localStorage, an old link, `openLibrary('results')`)
 * must not blank the library page: it falls back to 总览.
 */

/** Views the 指标库 page still shows. `results` is not one of them. */
export const LIBRARY_VIEWS = ['overview', 'items', 'review', 'measures', 'rules', 'changes', 'cases'] as const

/** One library view. */
export type LibraryView = typeof LIBRARY_VIEWS[number]

/** Tabs of the 数据分析 page. */
export type AnalysisTab = 'results' | 'reconcile' | 'impact' | 'boards'

const ANALYSIS_TABS: readonly AnalysisTab[] = ['results', 'reconcile', 'impact', 'boards']

/**
 * Map a stored or linked library view onto a view the page still has.
 * `results` and anything unknown land on 总览.
 * @param value - a view name from the store, a link, or localStorage.
 * @returns a library view.
 */
export function libraryViewOf(value: unknown): LibraryView {
  if (typeof value === 'string' && (LIBRARY_VIEWS as readonly string[]).includes(value)) return value as LibraryView
  return 'overview'
}

/**
 * The library view to open from a restored workbench blob.
 * @param stored - parsed store state; null when nothing was saved.
 * @returns a library view. `view: 'results'` becomes 总览.
 */
export function libraryViewFromStored(stored: { view?: unknown } | null | undefined): LibraryView {
  return libraryViewOf(stored?.view)
}

/**
 * Map a stored analysis tab onto one the page has.
 * @param value - a tab name.
 * @returns a tab; unknown values open 考核结果.
 */
export function analysisTabOf(value: unknown): AnalysisTab {
  if (typeof value === 'string' && (ANALYSIS_TABS as readonly string[]).includes(value)) return value as AnalysisTab
  return 'results'
}

/**
 * The month hint (docs/foundation-plan.md F1.5, decision 5): the source already has a month the library has no
 * scheme for. The page keeps showing the scheme's month and says why; the new month waits for its scheme.
 * @param dataMonth - newest month the source holds (YYYY-MM), or null.
 * @param periods - periods of the library versions.
 * @param shown - period of the version on screen.
 * @returns the line, or null when the source is not ahead of the newest scheme.
 */
export function monthHint(dataMonth: string | null | undefined, periods: readonly string[], shown: string): string | null {
  if (!dataMonth || periods.length === 0) return null
  const newest = [...periods].sort().at(-1)!
  if (dataMonth <= newest) return null
  return `数据源里已有 ${dataMonth} 的数据，指标库最新方案是 ${newest}。这里显示的是 ${shown || newest} 的考核；${dataMonth} 的方案导入后才能算这个月。`
}
