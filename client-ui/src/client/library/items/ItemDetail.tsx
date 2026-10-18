/** The middle column of 考核项: one item with formula, scoring, dependencies, issues, and provenance. */
import type { ReactNode } from 'react'
import { Tag } from '../../parts/Tag.tsx'
import { ConfBar, formatConf, ProvisionalMark } from '../common/primitives.tsx'
import type { ViewProps } from '../common/types.ts'
import { stepInfo, useLibraryObject, useModel, useReviews, type ItemModel } from '../data/index.ts'
import { ObjectReviewPanel } from '../review/ObjectReviewPanel.tsx'
import { AnchorChart } from './AnchorChart.tsx'
import common from '../common/common.module.css'
import css from './items.module.css'

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  )
}

/** Change-log entries of the rule and its metric, read through `dsaLibrary.object`. */
function Changes({ ruleId, metricId }: { ruleId: string; metricId: string | null }) {
  const rule = useLibraryObject(ruleId)
  const metric = useLibraryObject(metricId)
  const rows = [...(rule.data?.changes ?? []), ...(metric.data?.changes ?? [])].sort((a, b) => b.seq - a.seq)
  if (rule.loading || metric.loading) return <p className={css.hint}>正在读取变更记录…</p>
  if (rule.error || metric.error) return <p className={css.hint}>变更记录读取失败：{(rule.error ?? metric.error)?.message}</p>
  if (rows.length === 0) return <p className={css.hint}>没有针对这个考核项的变更记录。</p>
  return (
    <ul className={css.changes}>
      {rows.slice(0, 8).map(change => (
        <li key={change.seq}>
          <span className={common.mono}>#{change.seq}</span> <strong>{change.field}</strong>　{change.reason}
        </li>
      ))}
      {rows.length > 8 ? <li className={css.hint}>另有 {rows.length - 8} 条，见“变更”视图。</li> : null}
    </ul>
  )
}

/**
 * Render one item.
 * @param props.item - the item.
 * @returns the article.
 */
export function ItemDetail({ item, actions }: ViewProps & { item: ItemModel }) {
  const model = useModel()
  const { kpi } = model
  const rows: [string, string][] = [['口径', item.definition], ['粒度', item.granularity], ['时间口径', item.timeScope], ['适用范围', item.scope], ['单位', item.unit]]
  const issues = model.issues.filter(issue => item.issues.includes(issue.id))
  const ladder = item.provisional ? '● 已确认（代确认，暂定）' : item.confirmed ? '● 已确认' : '○ 已抽取'
  const review = stepInfo(useReviews().data?.objects[item.id]?.step)
  const showAst = item.formulaAst !== '' && item.formulaAst !== item.formulaDisplay
  return (
    <article className={css.detail} aria-label={item.name}>
      <header className={css.head}>
        <div className={common.row}>
          <h2 className={css.title}>{item.name}</h2>
          <Tag tone="neutral">{item.categoryName}</Tag>
          <Tag tone="neutral">{item.weight !== null ? `权重 ${item.weight}` : item.range ? `分值 ${item.range[0]} ~ ${item.range[1]}` : '调级'}</Tag>
          <Tag tone={item.provisional ? 'warning' : item.confirmed ? 'success' : 'neutral'}>{ladder}</Tag>
          {review.step !== 'extracted' ? <Tag tone={review.step === 'source-checked' ? 'info' : 'success'}>{review.glyph} {review.label}</Tag> : null}
          <ProvisionalMark provenance={item} />
        </div>
        <div className={common.row}>
          <span className={common.muted}>置信度</span>
          <ConfBar value={item.conf} wide />
          <strong>{formatConf(item.conf)}</strong>
          <span className={`${common.muted} ${common.small}`}>计分规则 {item.ruleConf} · 指标 {item.metricConf ?? '—'} · 竖线为 0.7 门槛</span>
        </div>
        <p className={css.hint}>
          {item.provisional
            ? '状态：已由助手按你的授权代为确认（暂定口径），决策和理由见下方相关疑点。'
            : item.confirmed ? '状态：已确认。' : '状态：已抽取，尚未确认。'}
        </p>
      </header>

      <ObjectReviewPanel key={item.id} objectId={item.id} />

      <dl className={css.fields}>
        {rows.filter(([, value]) => value).map(([label, value]) => <Field key={label} label={label}>{value}</Field>)}
        <Field label="公式">
          <code className={css.formula}>{item.formulaDisplay || item.formulaAst || '（未建模）'}</code>
          {showAst ? <span className={css.hint}>执行式：{item.formulaAst}</span> : null}
          {item.formulaMissing.length > 0 ? (
            <div className={css.warn}>
              <strong>展示式与执行式不一致。</strong>执行式里的“{item.formulaMissing.join('”“')}”在展示式中找不到。
            </div>
          ) : null}
        </Field>
      </dl>

      <section className={css.block}>
        <h3 className={common.blockTitle}>计分 · {item.templateName} · {item.direction}</h3>
        {item.anchors ? <AnchorChart anchors={item.anchors} /> : <p className={css.params}>{item.paramsText}</p>}
        <div className={common.row}>
          <Tag tone={item.evaluator && item.tests.passed === item.tests.total ? 'success' : 'warning'}>
            {item.evaluator ? `用例 ${item.tests.total} 条 · 通过 ${item.tests.passed}` : `用例 ${item.tests.total} 条 · 无求值器，未执行`}
          </Tag>
          <span className={css.hint}>用例与规则由同一模型抽取，只能证明自洽；每条规则还需至少 1 条来自原文的用例。</span>
        </div>
      </section>

      <section className={css.block}>
        <h3 className={common.blockTitle}>依赖度量</h3>
        {item.deps.length === 0 ? <p className={css.hint}>没有拆到度量层。</p> : (
          <ul className={css.deps}>
            {item.deps.map(dep => (
              <li key={dep.id} className={css.dep}>
                <span className={common.grow}>{dep.name}</span>
                <Tag tone={dep.mapped ? 'info' : 'warning'}>{dep.mapped ? '已映射 · 未验证' : kpi.mappingKnown ? '无映射 · 结果按假设' : '映射数据未接入'}</Tag>
              </li>
            ))}
          </ul>
        )}
      </section>

      {item.overrides.length > 0 ? (
        <section className={css.block}>
          <h3 className={common.blockTitle}>生效的覆盖规则</h3>
          <div className={common.chips}>{item.overrides.map(name => <Tag key={name} tone="outline">{name}</Tag>)}</div>
        </section>
      ) : null}

      {issues.length > 0 ? (
        <section className={css.block}>
          <h3 className={common.blockTitle}>相关疑点</h3>
          {issues.map(issue => (
            <button key={issue.id} type="button" className={css.issue} onClick={() => { actions.focus('review', issue.id) }}>
              <Tag tone={issue.severity === 'error' ? 'danger' : 'warning'}>#{issue.id} {issue.kind}</Tag>
              <span className={css.issueText}>{issue.problem}</span>
              <span className={css.issueState}>
                {issue.decided ? '已决策' : '待决策'}
                {issue.decided?.provisional ? <> · 代确认 <code className={common.key}>{issue.decided.decisionKey}</code></> : null}
              </span>
            </button>
          ))}
        </section>
      ) : null}

      <section className={css.block}>
        <h3 className={common.blockTitle}>变更记录</h3>
        <Changes ruleId={item.id} metricId={item.metricId} />
      </section>
    </article>
  )
}
