/**
 * The left column of 审核队列: issues still to review first, then the ones a person confirmed and the ones passed
 * automatically (decision confidence ≥ 0.8), folded. Within a group issues keep their severity order.
 */
import clsx from 'clsx'
import { Badge } from '../common/ui.tsx'
import { arrowKeys } from '../common/keys.ts'
import type { ViewProps } from '../common/types.ts'
import type { IssueModel } from '../data/index.ts'
import { AUTO_PASS, issueState, reviewGroups } from './humanize.ts'
import css from './review.module.css'

function Rows({ issues, selectedId, actions }: { issues: IssueModel[]; selectedId: number; actions: ViewProps['actions'] }) {
  return (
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
              data-uniform=""
              onClick={() => { actions.selectIssue(issue.id) }}
            >
              <Badge tone={issue.severity === 'error' ? 'error' : 'warn'}>{severity}</Badge>
              <span className={css.queueText}>
                <span className={css.queueLabel}>{issue.kind}</span>
                <span className={css.queueSub}>{issue.location}</span>
              </span>
            </button>
          </li>
        )
      })}
    </ol>
  )
}

/** A folded group; it opens by itself when it holds the selected issue. */
function Folded({ title, tone, hint, issues, selectedId, actions }: { title: string; tone: 'ok' | 'warn'; hint: string; issues: IssueModel[]; selectedId: number; actions: ViewProps['actions'] }) {
  if (issues.length === 0) return null
  const holds = issues.some(issue => issue.id === selectedId)
  return (
    <details className={css.group} open={holds || undefined}>
      <summary className={css.groupSummary}>
        <Badge tone={tone}>{title}</Badge>
        <span className={css.hint}>{issues.length} 条 · {hint}</span>
      </summary>
      <Rows issues={issues} selectedId={selectedId} actions={actions} />
    </details>
  )
}

/**
 * Render the issue queue.
 * @param props.issues - all issues, sorted.
 * @param props.selectedId - the selected issue id.
 * @returns the column.
 */
export function IssueQueue({ issues, selectedId, actions }: ViewProps & { issues: IssueModel[]; selectedId: number }) {
  const groups = reviewGroups(issues)
  return (
    <div className={css.queue}>
      <div className={css.queueHead}>
        <h2 className={css.queueTitle}>待审</h2>
        <span className={css.hint}>{groups.pending.length} 条 · 共 {issues.length} 条疑点</span>
      </div>
      <p className={css.hint}>决策置信度 ≥ {AUTO_PASS} 的默认通过，不用逐条看。待审的逐条确认，不同意就提出异议。计算时点表头可以核对每一列的算法。</p>
      {groups.pending.length
        ? <Rows issues={groups.pending} selectedId={selectedId} actions={actions} />
        : <p className={css.groupEmpty}>没有待审的疑点。</p>}
      <Folded title="已确认" tone="ok" hint="你确认过的决策" issues={groups.confirmed} selectedId={selectedId} actions={actions} />
      <Folded title="自动通过" tone="ok" hint={`置信度 ≥ ${AUTO_PASS}`} issues={groups.auto} selectedId={selectedId} actions={actions} />
    </div>
  )
}
