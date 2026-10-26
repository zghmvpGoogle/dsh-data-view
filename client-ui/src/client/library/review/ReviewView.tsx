/** 审核队列: every validation issue with its source text, the decision made, and the reasoning. */
import { EmptyState } from '../common/ui.tsx'
import { Panel } from '../common/primitives.tsx'
import type { ViewProps } from '../common/types.ts'
import { useModel } from '../data/index.ts'
import { IssueDetail } from './IssueDetail.tsx'
import { IssueQueue } from './IssueQueue.tsx'
import { reviewGroups } from './humanize.ts'
import css from './review.module.css'

/**
 * Render the review queue.
 * @param props - the shared view-state store.
 * @returns the view.
 */
export function ReviewView(props: ViewProps) {
  const { useStore } = props
  const { issues } = useModel()
  const issueId = useStore(state => state.issueId)
  // nothing picked yet: open the first issue still to review
  const picked = issues.findIndex(issue => issue.id === issueId)
  const first = reviewGroups(issues).pending[0] ?? issues[0]
  const index = picked >= 0 ? picked : Math.max(0, issues.findIndex(issue => issue.id === first?.id))
  const selected = issues[index]
  return (
    <section className={css.view} aria-label="审核队列">
      <div className={css.columns}>
        <Panel className={css.queuePanel}>
          <IssueQueue {...props} issues={issues} selectedId={selected?.id ?? 0} />
        </Panel>
        {selected ? <IssueDetail {...props} issue={selected} position={index + 1} total={issues.length} /> : <EmptyState>没有疑点。</EmptyState>}
      </div>
    </section>
  )
}
