/** 变更: proposals, the change log, deviations, and version compare. */
import { useEffect, type KeyboardEvent } from 'react'
import clsx from 'clsx'
import type { ChangesTab } from '../../store.ts'
import { arrowKeys } from '../common/keys.ts'
import type { ViewProps } from '../common/types.ts'
import { useModel, useProposals } from '../data/index.ts'
import { CompareView } from '../compare/CompareView.tsx'
import { ChangeLog, DeviationList, ProposalList } from './ChangeLists.tsx'
import { defaultChangesTab, isPendingStatus, visibleChangesTab } from './fields.ts'
import css from './changes.module.css'

/**
 * The store starts on 偏离. That is not a user choice: the first visit opens the
 * first tab that has content. A later pick, or 审核队列 opening 提案, is kept.
 */
let defaultApplied = false

/**
 * Render the changes view.
 * @param props - the shared view-state store.
 * @returns the view.
 */
export function ChangesView({ useStore, actions }: ViewProps) {
  const model = useModel()
  const remote = useProposals()
  const list = remote.data ?? []
  const storeTab = useStore(state => state.changesTab)
  const pending = list.filter(item => isPendingStatus(item.status)).length
  const preferred = defaultChangesTab({
    pendingProposals: remote.loading ? 0 : pending,
    log: model.log.length,
    deviations: model.deviations.length,
  })
  const tab = visibleChangesTab(storeTab, preferred, defaultApplied)

  useEffect(() => {
    if (defaultApplied || remote.loading) return
    defaultApplied = true
    if (storeTab === 'deviations' && preferred !== storeTab) actions.patch({ changesTab: preferred })
  }, [actions, preferred, remote.loading, storeTab])

  function pick(value: ChangesTab) {
    defaultApplied = true
    actions.patch({ changesTab: value })
  }

  const tabs: { value: ChangesTab; label: string; count?: number }[] = [
    { value: 'proposals', label: '提案', ...(remote.loading ? {} : { count: list.length + model.proposals.length }) },
    { value: 'log', label: '变更日志', count: model.log.length },
    { value: 'deviations', label: '偏离', count: model.deviations.length },
    { value: 'compare', label: '版本对比' },
  ]

  function onKeys(event: KeyboardEvent<HTMLDivElement>) {
    arrowKeys(event, '[role=tab]')
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    const current = document.activeElement
    if (!(current instanceof HTMLButtonElement)) return
    const value = current.dataset.value
    if (value === 'proposals' || value === 'log' || value === 'deviations' || value === 'compare') pick(value)
  }

  return (
    <section className={css.view} aria-label="变更">
      <div className={css.tabs} role="tablist" aria-label="变更类型" onKeyDown={onKeys}>
        {tabs.map(item => {
          const selected = tab === item.value
          const empty = item.count === 0
          return (
            <button
              key={item.value}
              type="button"
              role="tab"
              id={`changes-tab-${item.value}`}
              data-value={item.value}
              aria-controls={`changes-panel-${item.value}`}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              {...(empty ? { 'data-empty': '' } : {})}
              className={clsx(css.tab, selected && css.tabOn, empty && css.tabZero)}
              onClick={() => { pick(item.value) }}
            >
              <span>{item.label}</span>
              {item.count !== undefined ? <span className={css.count}>{item.count}</span> : null}
            </button>
          )
        })}
      </div>
      <div className={css.panel} role="tabpanel" id={`changes-panel-${tab}`} aria-labelledby={`changes-tab-${tab}`}>
        {tab === 'proposals' ? <ProposalList rows={model.proposals} /> : null}
        {tab === 'log' ? <ChangeLog model={model} /> : null}
        {tab === 'deviations' ? <DeviationList rows={model.deviations} /> : null}
        {tab === 'compare' ? <CompareView /> : null}
      </div>
    </section>
  )
}
