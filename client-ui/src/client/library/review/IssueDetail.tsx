/** The right column of 审核队列: one issue with the text it comes from and the decision made on it. */
import { useContext } from 'react'
import { Tag } from '../../parts/Tag.tsx'
import common from '../common/common.module.css'
import { SourceBlocks } from '../common/SourceBlocks.tsx'
import { ObjectionForm } from './ObjectionForm.tsx'
import type { ViewProps } from '../common/types.ts'
import { clip, decisionsByKey, ReadOnlyContext, useDecisions, useModel, type IssueModel } from '../data/index.ts'
import css from './review.module.css'

function Patches({ patches }: { patches: unknown[] }) {
  return (
    <ul className={css.patches}>
      {patches.map((patch, n) => {
        const p = patch as { op?: string; target?: string; path?: string; value?: unknown }
        const value = typeof p.value === 'string' ? p.value : JSON.stringify(p.value)
        return <li key={n}><span className={common.mono}>{p.op} {p.target}.{p.path}</span>　{clip(value, 160)}</li>
      })}
    </ul>
  )
}

/** The decision, its reasoning, and what it changed in the library. */
function Decision({ issue, period, versionId, actions }: { issue: IssueModel; period: string; versionId: string; actions: ViewProps['actions'] }) {
  const table = useDecisions(period)
  const readOnly = useContext(ReadOnlyContext)
  const decided = issue.decided
  if (!decided) return <p className={css.banner} data-tone="open">这条疑点还没有决策。</p>
  const entry = decided.decisionKey ? decisionsByKey(table.data).get(decided.decisionKey) : undefined
  return (
    <section className={css.decision} data-provisional={decided.provisional || undefined}>
      <div className={common.row}>
        <Tag tone={decided.provisional ? 'warning' : 'success'}>{decided.provisional ? '代确认（暂定口径）' : '已决策'}</Tag>
        {decided.decisionKey ? <code className={common.key}>{decided.decisionKey}</code> : null}
        <span className={css.hint}>{decided.by === 'assistant' ? '助手代为确认' : decided.by} · {decided.at.slice(0, 16).replace('T', ' ')}{entry?.confidence !== undefined ? ` · 决策置信度 ${entry.confidence}` : ''}</span>
      </div>
      <p className={css.decisionText}>{decided.decision}</p>
      <div className={css.label}>理由</div>
      <p className={css.text}>{decided.rationale}</p>
      {entry?.patches?.length ? (
        <>
          <div className={css.label}>这条决策对库做的修改（{entry.patches.length}）</div>
          <Patches patches={entry.patches} />
        </>
      ) : null}
      {decided.decisionKey && table.data && !entry ? <p className={css.hint}>决策表 {period} 里没有找到 {decided.decisionKey}。</p> : null}
      {table.error ? <p className={css.hint}>决策表读取失败：{table.error.message}</p> : null}
      {decided.decisionKey && entry && !readOnly ? (
        <ObjectionForm
          issueId={issue.id} decisionKey={decided.decisionKey} period={period} versionId={versionId}
          onOpenProposals={() => { actions.patch({ changesTab: 'proposals' }); actions.setView('changes') }}
        />
      ) : null}
      {readOnly ? <p className={css.hint}>这是归档版本，只读：不能提出异议或提案。要改口径，请切到当前月份的版本。</p> : null}
      <p className={css.hint}>修改决策走提案：确认后由 dsh 审批并写入决策表（data/library/decisions/{period}.json）、重新应用到各城市库并跑测试，不要直接改库。</p>
    </section>
  )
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
  return (
    <article className={css.detail} aria-label="当前疑点">
      <div className={common.row}>
        <Tag tone={issue.severity === 'error' ? 'danger' : 'warning'}>#{issue.id} {issue.kind} · {issue.severity === 'error' ? '错误' : '警告'}</Tag>
        <span className={css.hint}>{issue.location}</span>
        <span className={common.grow} />
        <span className={css.hint}>第 {position} / {total} 条</span>
      </div>
      <h2 className={css.problem}>{issue.problem}</h2>
      {issue.legacy ? <p className={css.banner}>旧记录：{issue.legacy.at.slice(0, 16).replace('T', ' ')} 标为已解决{issue.legacy.same ? '，决策与机器建议逐字相同' : ''}。</p> : null}
      <Decision issue={issue} period={model.entry?.period ?? ''} versionId={model.entry?.versionId ?? ''} actions={actions} />

      <div className={css.cols}>
        <div className={css.col}>
          <div className={css.label}>原文</div>
          <p className={css.text}>{issue.original || '—'}</p>
          <SourceBlocks ids={issue.sources} empty="没有登记原文出处。" />
        </div>
        <div className={css.col}>
          <div className={css.label}>抽取草稿</div>
          <p className={css.text}>{issue.draft || '—'}</p>
          <div className={css.label}>机器建议</div>
          <p className={css.text}>{issue.suggestion || '—'}</p>
          {issue.options.length > 0 ? (
            <ul className={css.options}>{issue.options.map((option, n) => <li key={n}><strong>方案 {'ABCD'.charAt(n)}</strong>　{option}</li>)}</ul>
          ) : null}
        </div>
      </div>

      <section className={css.refs}>
        <div className={css.label}>涉及对象</div>
        <div className={common.chips}>
          {issue.refs.map(ref => {
            const itemId = items.get(ref.id)
            return itemId
              ? <button key={ref.id} type="button" className={common.chip} onClick={() => { actions.focus('items', itemId) }}>{ref.name}</button>
              : <Tag key={ref.id} tone="outline">{ref.name}</Tag>
          })}
          {issue.refs.length === 0 ? <span className={css.hint}>—</span> : null}
        </div>
      </section>
    </article>
  )
}
