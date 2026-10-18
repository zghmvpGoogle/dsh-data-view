/** The left column of 审核队列: issues by severity, each with its decision state. */
import clsx from 'clsx'
import { Tag } from '../../parts/Tag.tsx'
import { arrowKeys } from '../common/keys.ts'
import type { ViewProps } from '../common/types.ts'
import type { IssueModel } from '../data/index.ts'
import css from './review.module.css'

/**
 * Render the issue queue.
 * @param props.issues - all issues, sorted.
 * @param props.selectedId - the selected issue id.
 * @returns the column.
 */
export function IssueQueue({ issues, selectedId, actions }: ViewProps & { issues: IssueModel[]; selectedId: number }) {
  const decided = issues.filter(i => i.decided).length
  return (
    <div className={css.queue}>
      <div className={css.queueHead}>
        <h2 className={css.queueTitle}>疑点</h2>
        <span className={css.hint}>已决策 {decided} / {issues.length}</span>
      </div>
      <p className={css.hint}>按严重程度排序。决策来自决策表，这里只读。</p>
      <ol className={css.queueList} onKeyDown={arrowKeys}>
        {issues.map(issue => (
          <li key={issue.id}>
            <button type="button" tabIndex={issue.id === selectedId ? 0 : -1} aria-current={issue.id === selectedId ? 'true' : undefined} className={clsx(css.queueRow, issue.id === selectedId && css.queueRowActive)} onClick={() => { actions.selectIssue(issue.id) }}>
              <Tag tone={issue.severity === 'error' ? 'danger' : 'warning'}>{issue.severity === 'error' ? '错误' : '警告'}</Tag>
              <span className={css.queueText}>
                <span className={css.queueLabel}>#{issue.id} {issue.kind}</span>
                <span className={css.queueSub}>{issue.location}</span>
              </span>
              <span className={css.queueMark} data-provisional={issue.decided?.provisional || undefined}>
                {issue.decided ? (issue.decided.provisional ? '代确认' : '✓') : ''}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  )
}
