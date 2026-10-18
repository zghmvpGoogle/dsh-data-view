/**
 * The 指标库 page: a global main panel opened from the left sidebar. It reads
 * the Host's metric libraries through `dsaLibrary` (see `data/`) and shows the
 * selected version in eight read-only views: 总览, 考核结果, 考核项, 审核队列, 度量与映射,
 * 规则, 变更, 模板与用例. Objects settled by the assistant's provisional
 * decisions carry a 代确认 mark with the decision key. View state (version,
 * view, selection, filters) lives in the workbench store.
 */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { Tag } from '../parts/Tag.tsx'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { WorkbenchInjected } from '../contract.ts'
import type { NS } from '../locales.ts'
import type { LibraryView, WorkbenchStore } from '../store.ts'
import { CasesView } from './cases/CasesView.tsx'
import { arrowKeys } from './common/keys.ts'
import { VersionPicker } from './common/VersionPicker.tsx'
import { ChangesView } from './changes/ChangesView.tsx'
import { ModelContext, ReadOnlyContext, useLibrary, useLogError, VersionContext, type LibraryModel } from './data/index.ts'
import { ItemsView } from './items/ItemsView.tsx'
import { MeasuresView } from './measures/MeasuresView.tsx'
import { OverviewView } from './overview/OverviewView.tsx'
import { ResultsView } from './results/ResultsView.tsx'
import { ReviewView } from './review/ReviewView.tsx'
import { RulesView } from './rules/RulesView.tsx'
import css from './LibraryPage.module.css'

/** Props of the library page. */
export type LibraryPageProps = PropsRuntime<'main'>
  & PropsLocale<typeof NS>
  & PropsStore<WorkbenchStore>
  & InjectFace<WorkbenchInjected>

const VIEWS: { value: LibraryView; label: string }[] = [
  { value: 'overview', label: '总览' },
  { value: 'results', label: '考核结果' },
  { value: 'items', label: '考核项' },
  { value: 'review', label: '审核队列' },
  { value: 'measures', label: '度量与映射' },
  { value: 'rules', label: '规则' },
  { value: 'changes', label: '变更' },
  { value: 'cases', label: '模板与用例' },
]

/** Count shown beside a view in the navigation, with what it counts. */
function badgeOf(view: LibraryView, model: LibraryModel): { count: number; hint: string } {
  switch (view) {
    case 'review': { const n = model.kpi.issues - model.kpi.issuesDecided; return { count: n, hint: `${n} 个疑点待决` } }
    case 'measures': { const n = model.kpi.mappingKnown ? model.kpi.measures - model.kpi.mapped : 0; return { count: n, hint: `${n} 个度量没有字段映射` } }
    case 'changes': return { count: model.deviations.length, hint: `${model.deviations.length} 处偏离原文` }
    default: return { count: 0, hint: '' }
  }
}

function ViewSwitch({ view, props }: { view: LibraryView; props: LibraryPageProps }) {
  switch (view) {
    case 'overview': return <OverviewView {...props} />
    case 'results': return <ResultsView {...props} />
    case 'items': return <ItemsView {...props} />
    case 'review': return <ReviewView {...props} />
    case 'measures': return <MeasuresView {...props} />
    case 'rules': return <RulesView {...props} />
    case 'changes': return <ChangesView {...props} />
    case 'cases': return <CasesView />
  }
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
  const view = useStore(state => state.view)
  const lib = useLibrary(wanted)
  useLogError(lib.error)
  const { model, version } = lib

  if (lib.error) {
    return (
      <Frame>
        <h1 className={css.title}>指标库</h1>
        <p className={css.error}>指标库读取失败：{lib.error.message}</p>
        <Button size="sm" onClick={lib.reload}>重试</Button>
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

  return (
    <VersionContext.Provider value={lib.versionId}>
      <ModelContext.Provider value={model}>
        <ReadOnlyContext.Provider value={version.state === 'archived'}>
        <Frame>
          <div className={css.heading}>
            <h1 className={css.title}>指标库</h1>
            <VersionPicker versions={lib.versions} value={lib.versionId} onPick={id => { actions.selectVersion(id) }} />
            {version.state === 'archived' ? <Tag tone="outline">历史版本（归档，只读）</Tag> : null}
            {model.kpi.provisional ? <Tag tone="warning">代确认（暂定口径）</Tag> : null}
            <span className={css.grow} />
            <Button size="sm" variant="ghost" onClick={lib.reload} aria-label="重新读取指标库">刷新</Button>
          </div>
          <p className={css.subtitle}>
            {version.label} · 考核周期 {version.range.from} 至 {version.range.to} · 权重项 {model.kpi.counts.weight} 项（合计 {model.kpi.weightSum}）· 调分项 {model.kpi.counts.adjust} 项 · 调级项 {model.kpi.counts.grade} 项
            <span className={css.meta}> · 原文 {model.file} · {model.extractedBy} 抽取于 {model.extractedAt}</span>
          </p>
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
        </Frame>
        </ReadOnlyContext.Provider>
      </ModelContext.Provider>
    </VersionContext.Provider>
  )
}
