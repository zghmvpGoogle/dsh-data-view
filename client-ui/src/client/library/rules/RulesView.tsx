/** 规则: overrides, grade rules, and payout rules in three tabs. */
import { SubTabs } from '../common/primitives.tsx'
import type { ViewProps } from '../common/types.ts'
import { useModel } from '../data/index.ts'
import type { RulesTab } from '../../store.ts'
import { GradeList, OverrideList, PayoutList } from './RuleLists.tsx'
import css from './rules.module.css'

/**
 * Render the rules view.
 * @param props - the shared view-state store.
 * @returns the view.
 */
export function RulesView({ useStore, actions }: ViewProps) {
  const model = useModel()
  const tab = useStore(state => state.rulesTab)
  const tabs: { value: RulesTab; label: string }[] = [
    { value: 'overrides', label: `覆盖规则 ${model.overrides.length}` },
    { value: 'grades', label: `评级 ${model.grades.length}` },
    { value: 'payouts', label: `奖惩 ${model.payouts.length}` },
  ]
  return (
    <section className={css.view} aria-label="规则">
      <SubTabs tabs={tabs} value={tab} onPick={value => { actions.patch({ rulesTab: value }) }} label="规则类型" />
      {tab === 'overrides' ? <OverrideList rows={model.overrides} /> : null}
      {tab === 'grades' ? <GradeList rows={model.grades} /> : null}
      {tab === 'payouts' ? <PayoutList rows={model.payouts} /> : null}
    </section>
  )
}
