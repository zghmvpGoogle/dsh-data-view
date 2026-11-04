/** The right column of 审核队列: one issue, the text it comes from, and the decision. */
import type { ReactNode } from 'react'
import { useContext, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { libraryRemote } from '../../remote.ts'
import { Badge, DecisionLabel, IdText } from '../common/ui.tsx'
import { SourceBlocks } from '../common/SourceBlocks.tsx'
import { ObjectionForm } from './ObjectionForm.tsx'
import { Readable } from './Readable.tsx'
import type { ViewProps } from '../common/types.ts'
import { clip, decisionsByKey, ReadOnlyContext, reloadLibrary, useDecisions, useModel, type DecisionEntry, type IssueDecision, type IssueModel } from '../data/index.ts'
import { clockMinute, fieldLabel } from '../items/labels.ts'
import { AUTO_PASS, decisionMetaLine, impactLine, issueState, objectKind, readablePlain, refChips, whoConfirmed, type ObjectKinds } from './humanize.ts'
import css from './review.module.css'
import { errorText } from '../../parts/error-text.ts'

function decisionNode(key: string, entry: DecisionEntry | undefined, fallback?: string) {
  const title = entry?.title?.trim()
  const text = entry?.decision?.trim() || fallback?.trim()
  return (
    <DecisionLabel
      decisionKey={key}
      {...(title ? { title } : {})}
      {...(text ? { text } : {})}
    />
  )
}

function valueText(value: unknown, nameOf: (id: string) => string): string {
  if (typeof value === 'string') return clip(readablePlain(value, nameOf), 100)
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (value === null || value === undefined) return '空'
  if (Array.isArray(value)) {
    const bits = value.flatMap(item => {
      if (typeof item !== 'string') return []
      const named = nameOf(item)
      return [named !== item ? named : readablePlain(item, nameOf)]
    }).filter(Boolean)
    return bits.length ? clip(bits.join('、'), 100) : '多项内容'
  }
  if (typeof value === 'object') {
    const name = (value as { name?: unknown }).name
    if (typeof name === 'string' && name.trim()) return name.trim()
    return '已按决策重写'
  }
  return ''
}

function verbOf(op: string | undefined): string {
  if (op === 'set') return '改为'
  if (op === 'copy') return '复制为'
  if (op === 'append') return '追加'
  if (op === 'addObject') return '新增'
  return '修改'
}

function Patches({ patches, nameOf }: { patches: unknown[]; nameOf: (id: string) => string }) {
  return (
    <ul className={css.patches}>
      {patches.map((patch, index) => {
        const row = patch as { op?: string; target?: string; path?: string; value?: unknown }
        const value = valueText(row.value, nameOf)
        if (row.op === 'addObject') {
          return <li key={index}>新增{value ? `：${value}` : '一项'}</li>
        }
        const target = row.target ?? ''
        const named = target ? nameOf(target) : ''
        const known = named !== '' && named !== target
        const field = fieldLabel(row.path ?? '')
        const subject = [known ? named : '', field].filter(Boolean).join('的') || '相关内容'
        return (
          <li key={index}>
            {subject}{verbOf(row.op)}
            {known ? null : target ? <> <IdText value={target} label="对象" /></> : null}
            {value ? `：${value}` : ''}
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Where the decision stands and what the analyst can do: confirm a pending one (it stops being 代确认 in every city
 * that uses it), or read why an auto-passed or confirmed one needs nothing more. Objections stay available below.
 */
function ReviewBar({ decided, period, readOnly }: { decided: IssueDecision; period: string; readOnly: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { review } = decided
  const conf = review.confidence === null ? '未知' : String(review.confidence)
  if (review.state === 'confirmed') {
    const when = review.at ? clockMinute(review.at) : ''
    return <p className={css.reviewNote}>{`${review.by ? whoConfirmed(review.by) : '已'}确认${when ? ` · ${when}` : ''}。这条决策不再需要审核。`}</p>
  }
  const impact = review.impact
  const alternatives = impact?.alternatives.length
    ? (
      <ul className={css.reviewNote}>
        {impact.alternatives.map(a => <li key={a.label}>{a.error ? `${a.label}：引擎算不出（${a.error}）` : `${a.label}：评级变化 ${a.gradeStations} 站，奖惩变化 ${Math.round(a.payout)} 元，单站最多 ${Math.round(a.maxStation)} 元`}</li>)}
        <li>合成数据算的，只用于排序，不是真实影响。</li>
      </ul>
    )
    : null
  if (review.state === 'auto') {
    const why = review.basis === 'impact'
      ? impact?.level === 'medium' ? `${impactLine(impact)}，低于必须确认的线，默认通过，每周抽审。` : '各种理解在合成数据上结果相同，默认通过。'
      : `决策置信度 ${conf} ≥ ${AUTO_PASS}，默认通过，不需要逐条确认。`
    return <>{<p className={css.reviewNote}>{`${why}计算时可以在表头核对这一项的算法，有问题再提出异议。`}</p>}{alternatives}</>
  }
  const key = decided.decisionKey
  const confirm = async () => {
    if (!key) return
    setBusy(true)
    setError('')
    try {
      await libraryRemote().confirmDecision(period, key)
      reloadLibrary()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={css.reviewActions}>
      <p className={css.reviewNote}>{`${review.basis === 'impact' && impact ? `高影响：${impactLine(impact)}（决策置信度 ${conf}，不再决定）` : `决策置信度 ${conf}，低于 ${AUTO_PASS}`}，需要你确认。确认后，用到这条决策的城市都不再标代确认。`}</p>
      {alternatives}
      {key && !readOnly ? <Button size="sm" variant="primary" className={css.confirmButton} disabled={busy} onClick={() => { void confirm() }}>{busy ? '正在确认…' : '确认这条决策'}</Button> : null}
      {error ? <p className={css.reviewError} role="alert">确认失败：{error}</p> : null}
    </div>
  )
}

/** The decision, its reasoning, and what it changed in the library. */
function Decision({ issue, period, versionId, actions }: { issue: IssueModel; period: string; versionId: string; actions: ViewProps['actions'] }) {
  const table = useDecisions(period || null)
  const readOnly = useContext(ReadOnlyContext)
  const model = useModel()
  const decided = issue.decided
  if (!decided) return <p className={css.banner} data-tone="open">这条疑点还没有决策。</p>
  const entry = decided.decisionKey ? decisionsByKey(table.data).get(decided.decisionKey) : undefined
  const time = clockMinute(decided.at)
  const state = issueState(issue)
  return (
    <section className={css.decision} {...(decided.provisional ? { 'data-provisional': '' } : {})}>
      <div className={css.decisionHead}>
        <span title={state.title}><Badge tone={state.tone}>{state.text}</Badge></span>
        {decided.decisionKey ? decisionNode(decided.decisionKey, entry, decided.decision) : null}
      </div>
      <p className={css.metaLine}>{decisionMetaLine(whoConfirmed(decided.by), time, entry?.confidence)}</p>
      <ReviewBar decided={decided} period={period} readOnly={readOnly} />
      <p className={css.decisionText}><Readable text={decided.decision} nameOf={model.nameOf} /></p>
      <div className={css.label}>理由</div>
      <p className={css.text}><Readable text={decided.rationale} nameOf={model.nameOf} /></p>
      {entry?.patches?.length ? (
        <>
          <div className={css.label}>这条决策改了 {entry.patches.length} 处</div>
          <Patches patches={entry.patches} nameOf={model.nameOf} />
        </>
      ) : null}
      {decided.decisionKey && table.data && !entry ? <p className={css.hint}>决策表里没有这条决策的说明。</p> : null}
      {table.error ? <p className={css.hint}>决策说明读取失败：{errorText(table.error)}</p> : null}
      {decided.decisionKey && entry && !readOnly ? (
        <ObjectionForm
          issueId={issue.id} decisionKey={decided.decisionKey} period={period} versionId={versionId}
          onOpenProposals={() => { actions.patch({ changesTab: 'proposals' }); actions.setView('changes') }}
        />
      ) : null}
      {readOnly
        ? <p className={css.hint}>这是归档版本，只读：不能提出异议或提案。要改口径，请切到当前月份的版本。</p>
        : <p className={css.hint}>提出异议会生成修改提案，你确认后才会生效。</p>}
    </section>
  )
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={css.col}>
      <h3 className={css.blockTitle}>{title}</h3>
      {children}
    </section>
  )
}

function kindIndex(model: { items: { id: string; metricId: string | null }[]; measures: { id: string }[]; overrides: { id: string }[]; grades: { id: string }[]; payouts: { id: string }[] }): ObjectKinds {
  return {
    rules: new Set(model.items.map(item => item.id)),
    metrics: new Set(model.items.flatMap(item => item.metricId ? [item.metricId] : [])),
    measures: new Set(model.measures.map(row => row.id)),
    overrides: new Set(model.overrides.map(row => row.id)),
    grades: new Set(model.grades.map(row => row.id)),
    payouts: new Set(model.payouts.map(row => row.id)),
  }
}

/**
 * Render one issue.
 * @param props.issue - the issue.
 * @param props.position - 1-based position in the queue.
 * @param props.total - queue length.
 * @returns the article.
 */
export function IssueDetail({ issue, position, total, actions }: ViewProps & { issue: IssueModel; position: number; total: number }) {
  const model = useModel()
  const items = new Map(model.items.flatMap(item => [[item.id, item.id], ...(item.metricId ? [[item.metricId, item.id] as [string, string]] : [])]))
  const kinds = kindIndex(model)
  const chips = refChips(issue.refs, id => objectKind(id, kinds))
  const severity = issue.severity === 'error' ? '错误' : '警告'
  return (
    <article className={css.detail} aria-label="当前疑点">
      <header className={css.detailHead}>
        <h2 className={css.problem}><Readable text={issue.problem} nameOf={model.nameOf} /></h2>
        <div className={css.detailMeta}>
          <Badge tone={issue.severity === 'error' ? 'error' : 'warn'}>{severity}</Badge>
          <Badge tone="neutral">{issue.kind}</Badge>
          {issue.location ? <span className={css.where}>位置：{issue.location}</span> : null}
          <span className={css.detailPos}>第 {position} / {total} 条</span>
        </div>
      </header>
      {issue.legacy ? <p className={css.banner}>旧记录：{clockMinute(issue.legacy.at)} 标为已解决{issue.legacy.same ? '，决策与机器建议相同' : ''}。</p> : null}
      <Decision issue={issue} period={model.entry?.period ?? ''} versionId={model.entry?.versionId ?? ''} actions={actions} />

      <div className={css.cols}>
        <Block title="原文">
          <p className={css.text}>{issue.original || '—'}</p>
          <SourceBlocks ids={issue.sources} empty="没有登记原文出处。" />
        </Block>
        <Block title="抽取草稿">
          <p className={css.text}>{issue.draft ? <Readable text={issue.draft} nameOf={model.nameOf} /> : '—'}</p>
        </Block>
        <Block title="机器建议">
          <p className={css.text}>{issue.suggestion ? <Readable text={issue.suggestion} nameOf={model.nameOf} /> : '—'}</p>
          {issue.options.length > 0 ? (
            <ul className={css.options}>
              {issue.options.map((option, index) => (
                <li key={index}><strong>方案 {'ABCD'.charAt(index) || String(index + 1)}</strong>　<Readable text={option} nameOf={model.nameOf} /></li>
              ))}
            </ul>
          ) : null}
        </Block>
      </div>

      <section className={css.refs}>
        <h3 className={css.blockTitle}>涉及对象</h3>
        <div className={css.refChips}>
          {chips.map(ref => {
            const itemId = items.get(ref.id)
            if (ref.name === ref.id) return <IdText key={ref.id} value={ref.id} label="对象" />
            return itemId
              ? <button key={ref.id} type="button" className={css.refButton} onClick={() => { actions.focus('items', itemId) }}>{ref.label}</button>
              : <span key={ref.id} className={css.refName}>{ref.label}</span>
          })}
          {issue.refs.length === 0 ? <span className={css.hint}>没有关联对象。</span> : null}
        </div>
      </section>
    </article>
  )
}
