/** Proposals, the change log, and weight deviations. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ProposalView } from '@dsa/fixtures'
import { Badge, Collapsible, DataSourceBanner, DecisionLabel, EmptyState, IdText } from '../common/ui.tsx'
import { Chips } from '../common/primitives.tsx'
import { decisionsByKey, useDecisions, useProposals, type DecisionEntry, type DeviationModel, type LibraryModel, type LogRow, type ProposalModel } from '../data/index.ts'
import { ProposalCard } from '../../proposals/ProposalCard.tsx'
import { FoldText } from './FoldText.tsx'
import {
  actorLabel, cleanReason, describeValue, fieldLabel, groupByDay, groupLogRuns, logInstant, logRunTitle, objectLabel, showObjectId,
  type LogRun,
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
  const pending = list.filter(item => item.status === 'pending').length
  const missing = list.filter(item => item.status === 'needs-patch').length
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
        <p className={css.lead}>
          {pending === 0 && missing === 0
            ? '没有待确认的提案。已处理的记在下面。'
            : missing > 0 && pending > 0
              ? `有 ${pending} 条待确认，${missing} 条缺修改操作。确认后才会改决策并重新计算。`
              : missing > 0
                ? `有 ${missing} 条缺修改操作。补上后才能确认。`
                : `有 ${pending} 条待确认。确认后才会改决策并重新计算，失败会整单撤回。`}
        </p>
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

const VALUE_LIMIT = 28

function objectOf(row: LogRow, model: LibraryModel) {
  return objectLabel(row.target, id => {
    const named = model.nameOf(id)
    if (named !== id) return named
    const issue = /^validationIssues\[(\d+)\]$/.exec(id)
    if (!issue) return undefined
    const found = model.issues.find(item => item.id === Number(issue[1]))
    return found ? `疑点 ${found.id} · ${found.kind}` : undefined
  })
}

function decisionProps(row: LogRow, byKey: Map<string, DecisionEntry>): { title?: string; text?: string } {
  const entry = row.decisionKey ? byKey.get(row.decisionKey) : undefined
  const text = entry?.decision ?? (row.field === 'resolution' ? row.after : undefined)
  return {
    ...(entry?.title !== undefined ? { title: entry.title } : {}),
    ...(text !== undefined ? { text } : {}),
  }
}

/** Identifiers sit at the end of the line, not beside the name. */
function RowTail({ objectId, objectName, fieldId, fieldName, seq }: {
  objectId?: string
  objectName?: string
  fieldId?: string
  fieldName?: string
  seq?: number
}) {
  if (!objectId && !fieldId && seq === undefined) return null
  return (
    <span className={css.tail}>
      {objectId ? <IdText value={objectId} {...(objectName ? { label: objectName } : {})} /> : null}
      {fieldId ? <IdText value={fieldId} {...(fieldName ? { label: fieldName } : {})} /> : null}
      {seq !== undefined ? <IdText value={String(seq)} label="变更序号" /> : null}
    </span>
  )
}

function LogEntry({ row, model, byKey }: { row: LogRow; model: LibraryModel; byKey: Map<string, DecisionEntry> }) {
  const object = objectOf(row, model)
  const field = fieldLabel(row.field)
  const reason = cleanReason(row.reason)
  const before = describeValue(row.before, model.nameOf)
  const after = describeValue(row.after, model.nameOf)
  const decision = row.decisionKey ? decisionProps(row, byKey) : undefined
  return (
    <article className={css.entry} aria-label={`${object.name} ${field.label} ${before} 改为 ${after}`}>
      <div className={css.line1}>
        <span className={css.object}>{object.name}</span>
        <span className={css.sep} aria-hidden>·</span>
        <span className={css.field}>{field.label}</span>
        <FoldText text={before} limit={VALUE_LIMIT} strike />
        <span aria-hidden>→</span>
        <FoldText text={after} limit={VALUE_LIMIT} />
        <RowTail
          {...(showObjectId(object) && object.id ? { objectId: object.id, objectName: object.name } : {})}
          {...(field.id ? { fieldId: field.id, fieldName: field.label } : {})}
          seq={row.seq}
        />
      </div>
      <p className={css.line2}>
        <span className={css.time}>{logInstant(row.time)}</span>
        <span> · {actorLabel(row.origin)}</span>
        {!decision && reason ? <span> · {reason}</span> : null}
      </p>
      {/* A decision title is long enough to wrap; on its own line it never leaves a dangling “·”. */}
      {decision ? (
        <p className={css.line2}>
          <span>依据决策：</span>
          <DecisionLabel decisionKey={row.decisionKey} {...decision} />
        </p>
      ) : null}
    </article>
  )
}

function LogMember({ row, model }: { row: LogRow; model: LibraryModel }) {
  const object = objectOf(row, model)
  const field = fieldLabel(row.field)
  const before = describeValue(row.before, model.nameOf)
  const after = describeValue(row.after, model.nameOf)
  const generic = showObjectId(object)
  return (
    <div className={css.member}>
      <span className={css.object}>{object.name}</span>
      {generic ? (
        <>
          <span className={css.sep} aria-hidden>·</span>
          <span className={css.field}>{field.label}</span>
        </>
      ) : null}
      <FoldText text={before} limit={36} strike />
      <span aria-hidden>→</span>
      <FoldText text={after} limit={36} />
      <RowTail {...(generic && object.id ? { objectId: object.id, objectName: object.name } : {})} />
    </div>
  )
}

function LogGroup({ run, model, byKey }: { run: LogRun<LogRow>; model: LibraryModel; byKey: Map<string, DecisionEntry> }) {
  const head = run.items[0]
  if (!head) return null
  const title = logRunTitle(head.field, head.reason, run.items.length)
  const decision = head.decisionKey ? decisionProps(head, byKey) : undefined
  const preview = run.items.length > 5 ? 3 : run.items.length
  return (
    <article className={css.entry} aria-label={title}>
      <div className={css.line1}>
        <span className={css.object}>{title}</span>
      </div>
      <p className={css.line2}>
        <span className={css.time}>{logInstant(head.time)}</span>
        <span> · {actorLabel(head.origin)}</span>
        {decision ? (
          <>
            <span> · </span>
            <DecisionLabel decisionKey={head.decisionKey} {...decision} />
          </>
        ) : null}
      </p>
      <div className={css.members}>
        <Collapsible
          items={run.items}
          initial={preview}
          moreLabel={rest => `展开其余 ${rest} 个`}
          render={row => <LogMember row={row} model={model} />}
        />
      </div>
    </article>
  )
}

/** The change log, newest first, grouped by day, with identical runs folded. */
export function ChangeLog({ model }: { model: LibraryModel }) {
  const [filter, setFilter] = useState<LogFilter>('all')
  const [all, setAll] = useState(false)
  const period = model.entry?.period ?? null
  const decisions = useDecisions(period)
  const byKey = decisionsByKey(decisions.data)
  const assistant = model.log.filter(row => row.origin === 'assistant').length
  const rows = model.log.filter(row => filter === 'all' || row.origin === 'assistant')
  const runs = groupLogRuns(rows)
  const shownRuns = all ? runs : runs.slice(0, LOG_PREVIEW)
  const days = groupByDay(shownRuns.flatMap(run => {
    const head = run.items[0]
    return head ? [{ time: head.time, run }] : []
  }))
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
        days.map(day => (
          <section key={day.title} className={css.dayBlock}>
            <h3 className={css.day}>{day.title}</h3>
            <div className={css.logList}>
              {day.items.map(item => {
                const head = item.run.items[0]
                if (!head) return null
                return item.run.items.length > 1
                  ? <LogGroup key={head.seq} run={item.run} model={model} byKey={byKey} />
                  : <LogEntry key={head.seq} row={head} model={model} byKey={byKey} />
              })}
            </div>
          </section>
        ))
      )}
      {runs.length > LOG_PREVIEW ? (
        <Button size="sm" onClick={() => { setAll(value => !value) }}>
          {all ? '收起' : `展开其余 ${runs.length - shownRuns.length} 组`}
        </Button>
      ) : null}
    </div>
  )
}
