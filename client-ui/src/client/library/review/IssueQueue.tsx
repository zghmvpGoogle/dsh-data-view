/** The left column of 审核队列: issues by severity, each with its decision state. */
import clsx from 'clsx'
import { Badge } from '../common/ui.tsx'
import { arrowKeys } from '../common/keys.ts'
import type { ViewProps } from '../common/types.ts'
import type { IssueModel } from '../data/index.ts'
import { issueState, uniformStateLabel } from './humanize.ts'
import css from './review.module.css'

/**
 * Render the issue queue.
 * @param props.issues - all issues, sorted.
 * @param props.selectedId - the selected issue id.
 * @returns the column.
 */
export function IssueQueue({ issues, selectedId, actions }: ViewProps & { issues: IssueModel[]; selectedId: number }) {
  const decided = issues.filter(issue => issue.decided).length
  const shared = uniformStateLabel(issues)
  return (
    <div className={css.queue}>
      <div className={css.queueHead}>
        <h2 className={css.queueTitle}>疑点</h2>
        {shared ? <span title={shared.title}><Badge tone={shared.tone}>{shared.text}</Badge></span> : null}
        <span className={css.hint}>已决策 {decided} / {issues.length}</span>
      </div>
      <p className={css.hint}>按严重程度排序。打开一条可查看决策，不同意可以提出异议。</p>
      <ol className={css.queueList} onKeyDown={arrowKeys}>
        {issues.map(issue => {
          const severity = issue.severity === 'error' ? '错误' : '警告'
          const state = issueState(issue)
          return (
            <li key={issue.id}>
              <button
                type="button"
                tabIndex={issue.id === selectedId ? 0 : -1}
                aria-current={issue.id === selectedId ? 'true' : undefined}
                aria-label={`${issue.kind}，${severity}，${state.text}，${issue.location}`}
                className={clsx(css.queueRow, issue.id === selectedId && css.queueRowActive)}
                {...(shared ? { 'data-uniform': '' } : {})}
                onClick={() => { actions.selectIssue(issue.id) }}
              >
                <Badge tone={issue.severity === 'error' ? 'error' : 'warn'}>{severity}</Badge>
                <span className={css.queueText}>
                  <span className={css.queueLabel}>{issue.kind}</span>
                  <span className={css.queueSub}>{issue.location}</span>
                </span>
                {shared ? null : <Badge tone={state.tone}>{state.text}</Badge>}
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
