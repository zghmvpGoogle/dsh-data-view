/** 总览: conclusion cards, release steps, what blocks release, issue kinds, and the status legend. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchInjected } from '../../contract.ts'
import { Gates } from '../common/Gates.tsx'
import { LadderIcon, ladderIconStep } from '../common/LadderIcon.tsx'
import { Panel } from '../common/primitives.tsx'
import type { ViewProps } from '../common/types.ts'
import { Badge, DataSourceBanner, StatCard, StatGrid, type StatusTone } from '../common/ui.tsx'
import { LADDER, rankOf, useLogError, useModel, useReconciliations, useReviews } from '../data/index.ts'
import { useDataSource } from '../results/hooks.ts'
import { deriveBlockers, type Blocker, type BlockerTone } from './blockers.ts'
import {
  caseCard, confirmCard, coverageOf, historyGate, issueCard, mappingTile, reviewCard, sourceBanner,
  type Tone,
} from './source.ts'
import css from './OverviewView.module.css'

function cardTone(tone: Tone): StatusTone {
  switch (tone) {
    case 'ok': return 'ok'
    case 'warn': return 'warn'
    case 'bad': return 'error'
    case 'plain': return 'neutral'
  }
}

function badgeTone(tone: BlockerTone): StatusTone {
  switch (tone) {
    case 'danger': return 'error'
    case 'warning': return 'warn'
    case 'neutral': return 'neutral'
  }
}

function confirmationPoints(provisional: boolean, open: number, pending: number): string[] {
  if (provisional) {
    return [
      `助手已按授权代为确认，其中 ${pending} 条置信度偏低，待你审核。`,
      '置信度高的默认通过，你确认过的不再审核。',
      '发现问题，在审核队列里对决策提出异议。',
    ]
  }
  return [
    '还没有代为确认，需要人工核对。',
    open > 0 ? `${open} 条疑点还没决定。` : '疑点都已有决定。',
    '核对原文之后，才能验证和发布。',
  ]
}

/**
 * Render the overview of the selected library.
 * @param props - the shared view-state store.
 * @returns the view.
 */
export function OverviewView({ actions, openAnalysis }: ViewProps & Pick<WorkbenchInjected, 'openAnalysis'>) {
  const model = useModel()
  const { kpi } = model
  const sourceState = useDataSource(0)
  useLogError(sourceState.error)
  const source = sourceState.data
  const coverage = coverageOf(model, source)
  const blockers = deriveBlockers(model, coverage)
  const reviewed = Object.entries(useReviews().data?.objects ?? {}).filter(([id]) => model.items.some(item => item.id === id))
  const atLeast = (rank: number): number => reviewed.filter(([, review]) => rankOf(review.step) >= rank).length
  const latest = useReconciliations().data?.[0]
  const gates = model.gates.map(gate => (gate.label === '历史对账' ? { ...gate, ...historyGate(latest) } : gate))
  const gatesDone = gates.filter(gate => gate.state === 'done').length
  const stuck = gates.find(gate => gate.state !== 'done')
  const gateLead = gates.length === 0
    ? '还没有发布门禁。'
    : stuck
      ? `已通过 ${gatesDone} / ${gates.length} 步，卡在${stuck.label}。`
      : `${gates.length} 步都已通过。`
  const open = kpi.issues - kpi.issuesDecided
  const errors = model.issues.filter(issue => issue.severity === 'error').length
  const cards = [
    confirmCard(kpi.provisional, model.items.length),
    issueCard(open, errors, kpi.issuesPending),
    reviewCard(atLeast(1), model.items.length),
    mappingTile(kpi, coverage),
    caseCard(kpi.tests),
  ]
  const kinds = new Map<string, number>()
  for (const issue of model.issues) kinds.set(issue.kind, (kinds.get(issue.kind) ?? 0) + 1)
  const kindRows = [...kinds].sort((a, b) => b[1] - a[1])
  const maxKind = kindRows[0]?.[1] ?? 1
  const reported = sourceBanner(source)
  // Synthetic-data caution moved off the library. A failed source still warns. Sample data still does.
  const banner = reported && reported.kind !== 'synthetic'
    ? reported
    : !reported && sourceState.error
      ? { kind: 'custom' as const, text: '数据源暂时不可用，请稍后重试。' }
      : null
  const go = (blocker: Blocker) => {
    if (blocker.go.measureFilter) actions.patch({ measureFilter: blocker.go.measureFilter })
    if (blocker.go.itemCategory) actions.patch({ itemCategory: blocker.go.itemCategory })
    actions.focus(blocker.go.view, blocker.go.target)
  }
  const points = confirmationPoints(kpi.provisional, open, kpi.issuesPending)
  return (
    <section className={css.view} aria-label="总览">
      {banner ? <DataSourceBanner kind={banner.kind} text={banner.text} /> : null}

      <StatGrid>
        {cards.map(card => (
          <StatCard key={card.label} label={card.label} value={card.value} note={card.sub} tone={cardTone(card.tone)} />
        ))}
      </StatGrid>

      <Panel title="发布门禁">
        <p className={css.lead}>{gateLead}</p>
        <Gates
          gates={gates}
          extra={gate => gate.label === '历史对账' ? (
            <Button size="sm" onClick={() => { openAnalysis('reconcile') }}>去数据分析查看</Button>
          ) : null}
        />
      </Panel>

      <Panel title="发布前需要解决">
        {blockers.length === 0 ? <p className={css.quiet}>没有待解决的事项。</p> : (
          <ul className={css.blockers}>
            {blockers.map((blocker, index) => (
              <li key={`${blocker.tag}-${blocker.title}-${index}`} className={css.blocker}>
                <Badge tone={badgeTone(blocker.tone)}>{blocker.tag}</Badge>
                <div className={css.blockerText}>
                  <div className={css.blockerTitle}>{blocker.title}</div>
                  {blocker.detail ? <p className={css.blockerDetail}>{blocker.detail}</p> : null}
                </div>
                <div className={css.blockerAction}>
                  <Button size="sm" onClick={() => { go(blocker) }}>{blocker.action}</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <div className={css.pair}>
        {kindRows.length > 0 ? (
          <Panel title="疑点类型">
            {kindRows.map(([kind, count]) => (
              <div key={kind} className={css.kindRow}>
                <span className={css.kindName}>{kind}</span>
                <span className={css.kindTrack} aria-hidden>
                  <span className={css.kindFill} style={{ width: `${Math.round(count / maxKind * 100)}%` }} />
                </span>
                <span className={css.kindCount}>{count}</span>
                <span className={css.kindUnit}>个</span>
              </div>
            ))}
          </Panel>
        ) : null}
        <Panel title="确认状态">
          <ul className={css.points}>
            {points.map(point => <li key={point}>{point}</li>)}
          </ul>
          <p className={css.legendLabel}>状态阶梯</p>
          <ol className={css.ladder} aria-label="确认状态阶梯">
            {LADDER.map((step, index) => (
              <li key={step.step} className={css.ladderStep}>
                {index > 0 ? <span className={css.ladderArrow} aria-hidden>→</span> : null}
                <LadderIcon step={ladderIconStep(step.step)} />
                <span className={css.ladderLabel}>{step.label}</span>
              </li>
            ))}
          </ol>
        </Panel>
      </div>
    </section>
  )
}
