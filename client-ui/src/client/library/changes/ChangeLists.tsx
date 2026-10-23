/** Proposals, the change log, and weight deviations. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ProposalView } from '@dsa/fixtures'
import { Badge, DataSourceBanner, DecisionLabel, EmptyState, IdText } from '../common/ui.tsx'
import { Chips } from '../common/primitives.tsx'
import { decisionsByKey, useDecisions, useProposals, type DeviationModel, type LibraryModel, type LogRow, type ProposalModel } from '../data/index.ts'
import { ProposalCard } from '../../proposals/ProposalCard.tsx'
import { FoldText } from './FoldText.tsx'
import {
  actorLabel, cleanReason, describeValue, fieldLabel, groupByDay, isPendingStatus, logInstant, objectLabel, showObjectId,
} from './fields.ts'
import css from './changes.module.css'

const LOG_PREVIEW = 12

/** Weight deviations from the scheme text. */
export function DeviationList({ rows }: { rows: DeviationModel[] }) {
  if (rows.length === 0) {
    return <EmptyState>没有偏离。权重与原文一致时，这里不会有记录。</EmptyState>
  }
  return (
    <div className={css.stack}>
      <p className={css.lead}>有 {rows.length} 处计权与原文不一致。</p>
      {rows.map(row => (
        <article key={row.id} className={css.card}>
          <div className={css.entryTop}>
            <h3 className={css.cardTitle}>{row.before} → {row.after}</h3>
            <Badge tone="error">偏离原文</Badge>
          </div>
          <div className={css.pair}>
            <div className={css.box}>
              <div className={css.k}>原文</div>
              <p className={css.text}>{row.original || '—'}</p>
            </div>
            <div className={css.box}>
              <div className={css.k}>实际执行</div>
              <p className={css.text}>强排与奖金按“{row.after}”计权，原文是“{row.before}”。</p>
            </div>
          </div>
          {row.targets.length > 0 ? <p className={css.text}><span className={css.k}>影响 </span>{row.targets.join('、')}</p> : null}
          {cleanReason(row.reason) ? <p className={css.text}><span className={css.k}>理由 </span>{cleanReason(row.reason)}</p> : null}
          {row.proposal ? (
            <p className={css.metaLine}>
              <IdText value={row.proposal} label="提案" />
              <span>{logInstant(row.at)}</span>
            </p>
          ) : null}
        </article>
      ))}
    </div>
  )
}

/** Decision-change proposals, then library proposals recorded in the change log. */
export function ProposalList({ rows }: { rows: ProposalModel[] }) {
  const proposals = useProposals()
  const list = proposals.data ?? []
  const open = list.filter(item => isPendingStatus(item.status)).length
  const sample = list.some(item => (item.impact?.engine.length ?? 0) > 0)
  if (proposals.error) {
    return <EmptyState>读取提案失败。重新打开这个页面再试。</EmptyState>
  }
  if (proposals.loading && list.length === 0 && rows.length === 0) {
    return <p className={css.note}>正在读取提案…</p>
  }
  if (!proposals.loading && list.length === 0 && rows.length === 0) {
    return <EmptyState>没有提案。在审核队列里对代确认决策提出异议会生成提案。</EmptyState>
  }
  return (
    <div className={css.stack}>
      {sample ? <DataSourceBanner kind="sample" text="提案里的站点分数来自样例城市，不是真实经营数据。" /> : null}
      {list.length > 0 ? (
        <p className={css.lead}>{open > 0 ? `有 ${open} 条待确认。确认后才会改决策并重新计算，失败会整单撤回。` : '没有待确认的提案。已处理的记在下面。'}</p>
      ) : (
        <p className={css.lead}>没有待确认的提案。在审核队列里对代确认决策提出异议会生成提案。</p>
      )}
      {list.map(item => (
        <ProposalCard
          key={item.id}
          proposal={item as unknown as ProposalView}
          compact={item.status !== 'pending' && item.status !== 'needs-patch'}
        />
      ))}
      {rows.length > 0 ? (
        <>
          <h3 className={css.sectionTitle}>库内记录</h3>
          {rows.map(item => (
            <article key={item.id} className={`${css.card} ${css.cardNeutral}`}>
              <div className={css.entryTop}>
                <h3 className={css.cardTitle}>{item.reason}</h3>
                <Badge tone="neutral">已记录</Badge>
              </div>
              <p className={css.metaLine}>
                <span>{item.changes} 处修改</span>
                <span>{logInstant(item.at)}</span>
                <IdText value={item.id} label="提案" />
              </p>
            </article>
          ))}
        </>
      ) : null}
    </div>
  )
}

type LogFilter = 'all' | 'decisions'

function LogEntry({ row, model, decisionTitle, decisionText }: {
  row: LogRow
  model: LibraryModel
  decisionTitle?: string | undefined
  decisionText?: string | undefined
}) {
  const object = objectLabel(row.target, id => {
    const named = model.nameOf(id)
    if (named !== id) return named
    const issue = /^validationIssues\[(\d+)\]$/.exec(id)
    if (!issue) return undefined
    const found = model.issues.find(item => item.id === Number(issue[1]))
    return found ? `疑点 ${found.id} · ${found.kind}` : undefined
  })
  const field = fieldLabel(row.field)
  const reason = cleanReason(row.reason)
  const before = describeValue(row.before, model.nameOf)
  const after = describeValue(row.after, model.nameOf)
  return (
    <article className={css.entry}>
      <div className={css.entryTop}>
        <span className={css.time}>{logInstant(row.time)}</span>
        <span className={css.who}>{actorLabel(row.origin)}</span>
        <span className={css.grow} />
        <IdText value={String(row.seq)} label="变更序号" />
      </div>
      <div className={css.what}>
        <span className={css.object}>{object.name}</span>
        {showObjectId(object) && object.id ? <IdText value={object.id} label={object.name} /> : null}
        <span className={css.field} aria-hidden>·</span>
        <span className={css.field}>{field.label}</span>
        {field.id ? <IdText value={field.id} label={field.label} /> : null}
      </div>
      <div className={css.delta}>
        <span className={css.before}><FoldText text={before} /></span>
        <span aria-hidden>→</span>
        <FoldText text={after} />
      </div>
      {row.decisionKey ? (
        <DecisionLabel
          decisionKey={row.decisionKey}
          title={decisionTitle}
          text={decisionText ?? (row.field === 'resolution' ? row.after : undefined)}
        />
      ) : null}
      {reason ? <p className={css.reason}>{reason}</p> : null}
    </article>
  )
}

/** The change log, newest first, grouped by day. */
export function ChangeLog({ model }: { model: LibraryModel }) {
  const [filter, setFilter] = useState<LogFilter>('all')
  const [all, setAll] = useState(false)
  const period = model.entry?.period ?? null
  const decisions = useDecisions(period)
  const byKey = decisionsByKey(decisions.data)
  const assistant = model.log.filter(row => row.origin === 'assistant').length
  const rows = model.log.filter(row => filter === 'all' || row.origin === 'assistant')
  const shown = all ? rows : rows.slice(0, LOG_PREVIEW)
  const groups = groupByDay(shown)
  const chips: { value: LogFilter; label: string }[] = [
    { value: 'all', label: `全部 ${model.log.length}` },
    { value: 'decisions', label: `代确认 ${assistant}` },
  ]
  return (
    <div className={css.stack}>
      <p className={css.lead}>
        {model.log.length === 0
          ? '还没有修改记录。'
          : `共 ${model.log.length} 条修改，${assistant} 条由助手代确认。`}
      </p>
      {model.kpi.statusChanges > 0 ? <p className={css.note}>另有 {model.kpi.statusChanges} 条只改了确认状态，没有列在这里。</p> : null}
      <Chips options={chips} value={filter} onPick={value => { setFilter(value); setAll(false) }} label="筛选" />
      {rows.length === 0 ? (
        <EmptyState>
          {filter === 'decisions'
            ? '没有助手代确认的变更。切回“全部”可以看到导入记录。'
            : '没有变更记录。导入方案或确认决策后，每次修改会列在这里。'}
        </EmptyState>
      ) : (
        groups.map(group => (
          <section key={group.title} className={css.stack}>
            <h3 className={css.day}>{group.title}</h3>
            {group.items.map(row => {
              const entry = row.decisionKey ? byKey.get(row.decisionKey) : undefined
              return (
                <LogEntry
                  key={row.seq}
                  row={row}
                  model={model}
                  decisionTitle={entry?.title}
                  decisionText={entry?.decision}
                />
              )
            })}
          </section>
        ))
      )}
      {rows.length > LOG_PREVIEW ? (
        <Button size="sm" onClick={() => { setAll(value => !value) }}>
          {all ? '收起' : `展开其余 ${rows.length - LOG_PREVIEW} 条`}
        </Button>
      ) : null}
    </div>
  )
}
