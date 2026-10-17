/**
 * The 指标库 page: a global main panel opened from the left sidebar. It reads
 * the Host's metric libraries through `dsaLibrary` (see `data/`) and shows the
 * selected version in seven read-only views: 总览, 考核项, 审核队列, 度量与映射,
 * 规则, 变更, 模板与用例. Objects settled by the assistant's provisional
 * decisions carry a 代确认 mark with the decision key. View state (version,
 * view, selection, filters) lives in the workbench store.
 */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { WorkbenchInjected } from '../contract.ts'
import type { NS } from '../locales.ts'
import type { LibraryView, WorkbenchStore } from '../store.ts'
import { CasesView } from './cases/CasesView.tsx'
import { ChangesView } from './changes/ChangesView.tsx'
import { ModelContext, useLibrary, useLogError, VersionContext, type LibraryModel } from './data/index.ts'
import { ItemsView } from './items/ItemsView.tsx'
import { MeasuresView } from './measures/MeasuresView.tsx'
import { OverviewView } from './overview/OverviewView.tsx'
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
  { value: 'items', label: '考核项' },
  { value: 'review', label: '审核队列' },
  { value: 'measures', label: '度量与映射' },
  { value: 'rules', label: '规则' },
  { value: 'changes', label: '变更' },
  { value: 'cases', label: '模板与用例' },
]

/** Count shown beside a view in the navigation. */
function badgeOf(view: LibraryView, model: LibraryModel): number {
  switch (view) {
    case 'review': return model.kpi.issues - model.kpi.issuesDecided
    case 'measures': return model.kpi.mappingKnown ? model.kpi.measures - model.kpi.mapped : 0
    case 'changes': return model.deviations.length
    default: return 0
  }
}

function ViewSwitch({ view, props }: { view: LibraryView; props: LibraryPageProps }) {
  switch (view) {
    case 'overview': return <OverviewView {...props} />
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
        <Frame>
          <div className={css.heading}>
            <h1 className={css.title}>指标库</h1>
            <div className={css.versions} role="group" aria-label="选择方案">
              {lib.versions.map(item => (
                <button key={item.versionId} type="button" aria-pressed={item.versionId === lib.versionId} className={clsx(css.version, item.versionId === lib.versionId && css.versionActive)} onClick={() => { actions.selectVersion(item.versionId) }}>
                  {item.scope.values.join('、')}
                </button>
              ))}
            </div>
            <Tag tone="outline">{version.period} · {version.state === 'current' ? '当前版本' : version.state === 'draft' ? '草稿' : '历史版本'}</Tag>
            {model.kpi.provisional ? <Tag tone="warning">代确认（暂定口径）</Tag> : null}
            <span className={css.grow} />
            <span className={css.meta}>原文 {model.file} · {model.extractedBy} 抽取于 {model.extractedAt}</span>
            <Button size="sm" onClick={lib.reload}>刷新</Button>
          </div>
          <p className={css.subtitle}>
            {version.label} · 考核周期 {version.range.from} 至 {version.range.to} · 权重项 {model.kpi.counts.weight} 项（合计 {model.kpi.weightSum}）· 调分项 {model.kpi.counts.adjust} 项 · 调级项 {model.kpi.counts.grade} 项
          </p>
          <div className={css.body}>
            <nav className={css.nav} aria-label="指标库导航">
              {VIEWS.map(item => {
                const badge = badgeOf(item.value, model)
                return (
                  <button key={item.value} type="button" aria-current={view === item.value ? 'page' : undefined} className={clsx(css.navItem, view === item.value && css.navActive)} onClick={() => { actions.setView(item.value) }}>
                    <span className={css.grow}>{item.label}</span>
                    {badge > 0 ? <span className={css.badge}>{badge}</span> : null}
                  </button>
                )
              })}
            </nav>
            <main className={css.main}>
              <ViewSwitch view={view} props={props} />
            </main>
          </div>
        </Frame>
      </ModelContext.Provider>
    </VersionContext.Provider>
  )
}
