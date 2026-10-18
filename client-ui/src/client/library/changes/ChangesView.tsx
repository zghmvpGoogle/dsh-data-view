/** 变更: deviations, proposals, and the change log. */
import { SubTabs } from '../common/primitives.tsx'
import type { ViewProps } from '../common/types.ts'
import { useModel, useProposals } from '../data/index.ts'
import type { ChangesTab } from '../../store.ts'
import { CompareView } from '../compare/CompareView.tsx'
import { ChangeLog, DeviationList, ProposalList } from './ChangeLists.tsx'
import css from './changes.module.css'

/**
 * Render the changes view.
 * @param props - the shared view-state store.
 * @returns the view.
 */
export function ChangesView({ useStore, actions }: ViewProps) {
  const model = useModel()
  const proposals = useProposals().data ?? []
  const tab = useStore(state => state.changesTab)
  const tabs: { value: ChangesTab; label: string }[] = [
    { value: 'deviations', label: `偏离 ${model.deviations.length}` },
    { value: 'proposals', label: `提案 ${proposals.length + model.proposals.length}` },
    { value: 'log', label: '变更日志' },
    { value: 'compare', label: '版本对比' },
  ]
  return (
    <section className={css.view} aria-label="变更">
      <SubTabs tabs={tabs} value={tab} onPick={value => { actions.patch({ changesTab: value }) }} label="变更类型" />
      {tab === 'deviations' ? <DeviationList rows={model.deviations} /> : null}
      {tab === 'proposals' ? <ProposalList rows={model.proposals} /> : null}
      {tab === 'log' ? <ChangeLog model={model} /> : null}
      {tab === 'compare' ? <CompareView /> : null}
    </section>
  )
}
