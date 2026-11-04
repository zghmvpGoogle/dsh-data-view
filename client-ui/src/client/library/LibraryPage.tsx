/**
 * The 指标库 page: a global main panel opened from the left sidebar. It reads
 * the Host's metric libraries through `dsaLibrary` (see `data/`) and shows the
 * selected version in seven read-only views: 总览, 考核项, 审核队列, 规则, 变更,
 * 模板与用例 (度量与映射 opens inside 考核项). Calculated results live on 数据分析.
 * Objects settled by the assistant's pending decisions carry a 代确认 mark with the
 * decision key. View state (version, view, selection, filters) lives in the workbench store.
 */
import { useEffect, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { WorkbenchInjected } from '../contract.ts'
import type { NS } from '../locales.ts'
import { libraryViewOf } from '../analysis/library-view.ts'
import type { LibraryView, WorkbenchStore } from '../store.ts'
import { CasesView } from './cases/CasesView.tsx'
import { arrowKeys } from './common/keys.ts'
import { Badge } from './common/ui.tsx'
import { VersionPicker } from './common/VersionPicker.tsx'
import { ChangesView } from './changes/ChangesView.tsx'
import { ModelContext, ReadOnlyContext, useLibrary, useLogError, VersionContext, type LibraryModel } from './data/index.ts'
import { ItemsView } from './items/ItemsView.tsx'
import { OverviewView } from './overview/OverviewView.tsx'
import { extractedWhen, extractorText, periodParts, schemeStatus, sourceFileText } from './overview/source.ts'
import { ReviewView } from './review/ReviewView.tsx'
import { RulesView } from './rules/RulesView.tsx'
import { TraceDrawer } from '../trace/TraceDrawer.tsx'
import { ErrorState } from './common/ErrorState.tsx'
import css from './LibraryPage.module.css'

/** Props of the library page. */
export type LibraryPageProps = PropsRuntime<'main'>
  & PropsLocale<typeof NS>
  & PropsStore<WorkbenchStore>
  & InjectFace<WorkbenchInjected>

const VIEWS: { value: LibraryView; label: string }[] = [
  { value: 'overview', label: '总览' },
  { value: 'items', label: '考核项' },
  { value: 'review', label: '审核队列' },
  { value: 'rules', label: '规则' },
  { value: 'changes', label: '变更' },
  { value: 'cases', label: '模板与用例' },
]

/** Count shown beside a view in the navigation, with what it counts. */
function badgeOf(view: LibraryView, model: LibraryModel): { count: number; hint: string } {
  switch (view) {
    case 'review': { const n = model.kpi.issues - model.kpi.issuesDecided; return { count: n, hint: `${n} 个疑点待决` } }
    case 'changes': return { count: model.deviations.length, hint: `${model.deviations.length} 处偏离原文` }
    default: return { count: 0, hint: '' }
  }
}

function ViewSwitch({ view, props }: { view: LibraryView; props: LibraryPageProps }) {
  switch (view) {
    case 'overview': return <OverviewView {...props} />
    case 'items':
    case 'measures': return <ItemsView {...props} />
    case 'review': return <ReviewView {...props} />
    case 'rules': return <RulesView {...props} />
    case 'changes': return <ChangesView {...props} />
    case 'cases': return <CasesView />
    default: return <OverviewView {...props} />
  }
}

function SourceDisclosure({ file, by, at }: { file: string; by: string; at: string }) {
  const name = sourceFileText(file)
  const who = extractorText(by)
  const when = extractedWhen(at)
  return (
    <details className={css.source}>
      <summary className={css.sourceSummary} title={`原文 ${name} · ${who} · ${when}`}>来源</summary>
      <dl className={css.sourceList}>
        <div className={css.sourceRow}><dt>原文</dt><dd>{name}</dd></div>
        <div className={css.sourceRow}><dt>抽取</dt><dd>{who}</dd></div>
        <div className={css.sourceRow}><dt>时间</dt><dd>{when}</dd></div>
      </dl>
    </details>
  )
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className={css.page}>
      <div className={css.pageScroll}>
        <div className={css.pageContent}>{children}</div>
      </div>
    </div>
  )
}

/**
 * Render the metric library page.
 * @param props - store and workbench navigation.
 * @returns the page.
 */
export function LibraryPage(props: LibraryPageProps) {
  const { useStore, actions } = props
  const wanted = useStore(state => state.versionId)
  const storedView = useStore(state => state.view)
  // A restored `results` (or any unknown view) must not blank the page; a restored `measures` is 考核项 → 度量与映射.
  const known = libraryViewOf(storedView)
  const view = known === 'measures' ? 'items' : known
  useEffect(() => {
    if (storedView !== view) actions.setView(known)
  }, [actions, storedView, view, known])
  const lib = useLibrary(wanted)
  useLogError(lib.error)
  const { model, version } = lib

  if (lib.error) {
    return (
      <Frame>
        <h1 className={css.title}>指标库</h1>
        <ErrorState error={lib.error} title="指标库没有读出来" actions={{ retry: lib.reload }} />
      </Frame>
    )
  }
  if (!model || !version) {
    return (
      <Frame>
        <h1 className={css.title}>指标库</h1>
        <p className={css.status}>{lib.loading ? '正在读取指标库…' : '指标库里还没有方案版本。'}</p>
      </Frame>
    )
  }

  const status = schemeStatus(version.state, model.kpi.provisional)
  const rawExtracted = lib.doc?.scheme?.extractedAt
  const extractedAt = typeof rawExtracted === 'string' && rawExtracted.trim() ? rawExtracted : model.extractedAt
  return (
    <VersionContext.Provider value={lib.versionId}>
      <ModelContext.Provider value={model}>
        <ReadOnlyContext.Provider value={version.state === 'archived'}>
        <Frame>
          <header className={css.header}>
            <div className={css.heading}>
              <h1 className={css.title} title={version.label.trim() || '指标库'}>{version.label.trim() || '指标库'}</h1>
              <div className={css.tools}>
                <div className={css.picker}>
                  <VersionPicker versions={lib.versions} value={lib.versionId} onPick={id => { actions.selectVersion(id) }} triggerState={false} />
                </div>
                <span className={css.statusTag} title={status.tip}><Badge tone={status.tone}>{status.text}</Badge></span>
                <Button size="sm" variant="outline" className={css.refresh} onClick={lib.reload} aria-label="刷新" title="刷新" icon={<IconRefreshOutlineRegular size={16} />} />
              </div>
            </div>
            <p className={css.facts}>
              {periodParts(version.range, model.kpi.counts).map((part, index) => (
                <span key={`${index}-${part}`} className={css.fact}>{part}</span>
              ))}
            </p>
            <SourceDisclosure file={model.file} by={model.extractedBy} at={extractedAt} />
          </header>
          <div className={css.body}>
            <nav className={css.nav} aria-label="指标库导航" onKeyDown={arrowKeys}>
              {VIEWS.map(item => {
                const badge = badgeOf(item.value, model)
                return (
                  <button key={item.value} type="button" tabIndex={view === item.value ? 0 : -1} aria-current={view === item.value ? 'page' : undefined} className={clsx(css.navItem, view === item.value && css.navActive)} onClick={() => { actions.setView(item.value) }}>
                    <span className={css.grow}>{item.label}</span>
                    {badge.count > 0 ? <span className={css.badge} title={badge.hint} aria-label={badge.hint}>{badge.count}</span> : null}
                  </button>
                )
              })}
            </nav>
            <main className={css.main}>
              <ViewSwitch view={view} props={props} />
            </main>
          </div>
          <TraceDrawer t={props.t} />
        </Frame>
        </ReadOnlyContext.Provider>
      </ModelContext.Provider>
    </VersionContext.Provider>
  )
}
