/**
 * 数据分析: assessment results, reconciliations, and version impact for the
 * scheme version selected in the workbench store (the same version as 指标库).
 */
import { useEffect, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { WorkbenchInjected } from '../contract.ts'
import type { NS } from '../locales.ts'
import type { WorkbenchStore } from '../store.ts'
import { arrowKeys } from '../library/common/keys.ts'
import { VersionPicker } from '../library/common/VersionPicker.tsx'
import { ModelContext, ReadOnlyContext, useLibrary, useLogError, VersionContext } from '../library/data/index.ts'
import { ResultsView } from '../library/results/ResultsView.tsx'
import { BoardsPage } from '../boards/BoardsPage.tsx'
import { TraceDrawer } from '../trace/TraceDrawer.tsx'
import { analysisTabOf, monthHint, type AnalysisTab } from './library-view.ts'
import { Notice } from '../library/common/ui.tsx'
import { ErrorState } from '../library/common/ErrorState.tsx'
import { useCached } from '../library/data/cache.ts'
import { libraryRemote } from '../remote.ts'
import { ImpactView } from './ImpactView.tsx'
import { ReconcileView } from './ReconcileView.tsx'
import frame from '../library/LibraryPage.module.css'

/** Props of the analysis page. */
export type AnalysisPageProps = PropsRuntime<'main'>
  & PropsLocale<typeof NS>
  & PropsStore<WorkbenchStore>
  & InjectFace<WorkbenchInjected>

const TABS: { value: AnalysisTab; key: 'analysis.tab.results' | 'analysis.tab.reconcile' | 'analysis.tab.impact' | 'analysis.tab.boards' }[] = [
  { value: 'results', key: 'analysis.tab.results' },
  { value: 'boards', key: 'analysis.tab.boards' },
  { value: 'reconcile', key: 'analysis.tab.reconcile' },
  { value: 'impact', key: 'analysis.tab.impact' },
]

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className={frame.page}>
      <div className={frame.pageScroll}>
        <div className={frame.pageContent} data-page="analysis">{children}</div>
      </div>
    </div>
  )
}

/**
 * Render the data-analysis page.
 * @param props - store, copy, and workbench navigation.
 * @returns the page.
 */
export function AnalysisPage(props: AnalysisPageProps) {
  const { t, useStore, actions } = props
  const wanted = useStore(state => state.versionId)
  const storedTab = useStore(state => state.analysisTab)
  const tab = analysisTabOf(storedTab)
  const lib = useLibrary(wanted)
  useLogError(lib.error)
  const dataMonth = useCached('latest-data-month', () => libraryRemote().latestDataMonth())
  useEffect(() => {
    if (storedTab !== tab) actions.setAnalysisTab(tab)
  }, [actions, storedTab, tab])

  if (lib.error) {
    return (
      <Frame>
        <h1 className={frame.title}>{t('analysis.title')}</h1>
        <ErrorState error={lib.error} title="方案没有读出来" actions={{ retry: lib.reload }} />
      </Frame>
    )
  }
  if (!lib.model || !lib.version) {
    return (
      <Frame>
        <h1 className={frame.title}>{t('analysis.title')}</h1>
        <p className={frame.status}>{lib.loading ? '正在读取方案…' : '还没有方案版本。'}</p>
      </Frame>
    )
  }

  return (
    <VersionContext.Provider value={lib.versionId}>
      <ModelContext.Provider value={lib.model}>
        <ReadOnlyContext.Provider value={lib.version.state === 'archived'}>
          <Frame>
            <header className={frame.header}>
              <div className={frame.heading}>
                <h1 className={frame.title}>{t('analysis.title')}</h1>
                <div className={frame.tools}>
                  <div className={frame.picker}>
                    <VersionPicker versions={lib.versions} value={lib.versionId} onPick={id => { actions.selectVersion(id) }} />
                  </div>
                  <Button size="sm" variant="outline" className={frame.refresh} onClick={lib.reload} aria-label={t('analysis.refresh')} title={t('analysis.refresh')} icon={<IconRefreshOutlineRegular size={16} />} />
                </div>
              </div>
              {(() => {
                const hint = monthHint(dataMonth.data, lib.versions.map(v => v.period), lib.version.period)
                return hint ? <Notice text={hint} /> : null
              })()}
            </header>
            <div className={frame.body}>
              <nav className={frame.nav} aria-label="数据分析" onKeyDown={arrowKeys}>
                {TABS.map(item => (
                  <button
                    key={item.value}
                    type="button"
                    tabIndex={tab === item.value ? 0 : -1}
                    aria-current={tab === item.value ? 'page' : undefined}
                    className={clsx(frame.navItem, tab === item.value && frame.navActive)}
                    onClick={() => { actions.setAnalysisTab(item.value) }}
                  >
                    <span className={frame.grow}>{t(item.key)}</span>
                  </button>
                ))}
              </nav>
              <main className={frame.main}>
                {tab === 'results' ? <ResultsView {...props} /> : null}
                {tab === 'boards' ? <BoardsPage t={t} /> : null}
                {tab === 'reconcile' ? <ReconcileView t={t} /> : null}
                {tab === 'impact' ? <ImpactView /> : null}
              </main>
            </div>
            <TraceDrawer t={t} />
          </Frame>
        </ReadOnlyContext.Provider>
      </ModelContext.Provider>
    </VersionContext.Provider>
  )
}
