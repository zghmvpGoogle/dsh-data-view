/** The middle column of 考核项: definition, scoring, dependencies, issues, then the checklist. */
import type { ReactNode } from 'react'
import { Badge, Collapsible, DecisionLabel, IdText, KeyValue } from '../common/ui.tsx'
import type { ViewProps } from '../common/types.ts'
import { decisionsByKey, useDecisions, useLibraryObject, useModel, type DecisionEntry, type ItemModel } from '../data/index.ts'
import { readablePlain } from '../review/humanize.ts'
import { ObjectReviewPanel } from '../review/ObjectReviewPanel.tsx'
import { AnchorChart } from './AnchorChart.tsx'
import { categoryBadge, changeSummary, clockMinute, confidenceText, confirmBadge, isLowConfidence } from './labels.ts'
import css from './items.module.css'

interface ChangeRow {
  seq: number
  time: string
  field: string
  reason: string
}

function asChanges(rows: unknown): ChangeRow[] {
  if (!Array.isArray(rows)) return []
  return rows.flatMap(row => {
    if (!row || typeof row !== 'object') return []
    const change = row as Partial<ChangeRow>
    if (typeof change.seq !== 'number' || typeof change.field !== 'string') return []
    return [{ seq: change.seq, time: typeof change.time === 'string' ? change.time : '', field: change.field, reason: typeof change.reason === 'string' ? change.reason : '' }]
  })
}

function decisionNode(key: string, byKey: Map<string, DecisionEntry>, fallback?: string) {
  const entry = byKey.get(key)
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

/** Change-log entries of the rule and its metric, read through `dsaLibrary.object`. */
function Changes({ ruleId, metricId, byKey }: { ruleId: string; metricId: string | null; byKey: Map<string, DecisionEntry> }) {
  const rule = useLibraryObject(ruleId)
  const metric = useLibraryObject(metricId)
  const rows = asChanges([...(rule.data?.changes ?? []), ...(metric.data?.changes ?? [])]).sort((a, b) => b.seq - a.seq)
  if (rule.loading || metric.loading) return <p className={css.hint}>正在读取变更记录…</p>
  if (rule.error || metric.error) return <p className={css.hint}>变更记录读取失败：{(rule.error ?? metric.error)?.message}</p>
  if (rows.length === 0) return <p className={css.hint}>没有针对这个考核项的变更记录。</p>
  return (
    <div className={css.changes}>
      <Collapsible
        items={rows}
        render={change => {
          const summary = changeSummary(change.field, change.reason)
          const time = clockMinute(change.time)
          return (
            <div className={css.change}>
              <IdText value={`#${change.seq}`} label="变更序号" />
              <p className={css.changeText}>
                {summary.text}
                {time ? <span className={css.time}> · {time}</span> : null}
              </p>
              {summary.decisionKey ? decisionNode(summary.decisionKey, byKey) : null}
            </div>
          )
        }}
      />
    </div>
  )
}

function templateLabel(name: string): string {
  return /\p{Script=Han}/u.test(name) ? name : ''
}

/**
 * Render one item.
 * @param props.item - the item.
 * @returns the article.
 */
export function ItemDetail({ item, actions }: ViewProps & { item: ItemModel }) {
  const model = useModel()
  const table = useDecisions(model.entry?.period ?? null)
  const byKey = decisionsByKey(table.data)
  const { kpi } = model
  const issues = model.issues.filter(issue => item.issues.includes(issue.id))
  const category = categoryBadge(item)
  const confirm = confirmBadge(item)
  const low = isLowConfidence(item.conf)
  const shownKeys = new Set(issues.flatMap(issue => issue.decided?.decisionKey ? [issue.decided.decisionKey] : []))
  const extraKeys = item.decisionKeys.filter(key => !shownKeys.has(key))
  const showIssues = issues.length > 0 || extraKeys.length > 0
  const formula = readablePlain(item.formulaDisplay || item.formulaAst, model.nameOf)
  const astText = readablePlain(item.formulaAst, model.nameOf)
  const showAst = item.formulaAst !== '' && item.formulaAst !== item.formulaDisplay
  const template = templateLabel(item.templateName)
  const scoringTitle = ['计分', template, item.anchors ? '' : item.direction].filter(Boolean).join(' · ')
  const fields: { label: string; value: ReactNode }[] = [
    { label: '口径', value: item.definition },
    { label: '粒度', value: item.granularity },
    { label: '时间口径', value: item.timeScope },
    { label: '适用范围', value: item.scope },
    { label: '单位', value: item.unit },
    {
      label: '公式',
      value: (
        <span className={css.formulaWrap}>
          <code className={css.formula}>{formula || '还没有公式'}</code>
          {showAst ? <span className={css.hint}>计算时按：{astText}</span> : null}
          {item.formulaMissing.length > 0 ? (
            <span className={css.warn}>注意：展示的公式里找不到“{item.formulaMissing.join('”“')}”，和实际计算不一致。</span>
          ) : null}
        </span>
      ),
    },
  ].filter(row => row.value !== '' && row.value !== null)
  const testsFailed = item.evaluator && item.tests.passed < item.tests.total
  return (
    <article className={css.detail} aria-label={item.name}>
      <header className={css.head}>
        <div className={css.titleRow}>
          <h2 className={css.title}>{item.name}</h2>
          <span title={category.title}><Badge tone="neutral">{category.text}</Badge></span>
          <span title={confirm.title}><Badge tone={confirm.tone}>{confirm.text}</Badge></span>
        </div>
        <p className={css.confLine} {...(low ? { 'data-low': '' } : {})}>
          <span>{confidenceText(item.conf)}</span>
          {low ? <Badge tone="warn">低置信</Badge> : null}
        </p>
        <span className={css.confTrack} aria-hidden="true">
          <span className={css.confFill} {...(low ? { 'data-low': '' } : {})} style={{ width: `${Math.round(Math.min(1, Math.max(0, item.conf)) * 100)}%` }} />
        </span>
      </header>

      <div className={css.prose}>
        <KeyValue rows={fields} />
      </div>

      <section className={css.block}>
        <h3 className={css.sectionTitle}>{scoringTitle}</h3>
        {item.anchors ? <AnchorChart anchors={item.anchors} direction={item.direction} /> : <p className={css.params}>{item.paramsText || '没有锚点曲线。'}</p>}
        <p className={css.testLine} {...(testsFailed || !item.evaluator ? { 'data-low': '' } : {})}>
          {testsFailed ? <Badge tone="error">未通过</Badge> : null}
          {!item.evaluator ? <Badge tone="warn">未验算</Badge> : null}
          <span>
            {item.evaluator
              ? `用例 ${item.tests.total} 条，通过 ${item.tests.passed} 条。`
              : `用例 ${item.tests.total} 条，还不能自动验算。`}
            这些用例和规则一起抽出，只能说明前后自洽。
          </span>
        </p>
      </section>

      <section className={css.block}>
        <h3 className={css.sectionTitle}>依赖度量</h3>
        {item.deps.length === 0 ? <p className={css.hint}>没有依赖的度量。</p> : (
          <ul className={css.deps}>
            {item.deps.map(dep => {
              const badge = dep.mapped
                ? { tone: 'neutral' as const, text: '已映射' }
                : kpi.mappingKnown
                  ? { tone: 'warn' as const, text: '未映射' }
                  : { tone: 'neutral' as const, text: '未知' }
              const note = dep.mapped ? '还没验证' : kpi.mappingKnown ? '计算时按假设' : '还不能判断是否已映射'
              return (
                <li key={dep.id} className={css.dep}>
                  <span className={css.depName}>{dep.name}</span>
                  <Badge tone={badge.tone}>{badge.text}</Badge>
                  <span className={css.hint}>{note}</span>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {item.overrides.length > 0 ? (
        <section className={css.block}>
          <h3 className={css.sectionTitle}>生效的覆盖规则</h3>
          <Collapsible items={item.overrides} render={name => <p className={css.override}>{name}</p>} />
        </section>
      ) : null}

      {showIssues ? (
        <section className={css.block}>
          <h3 className={css.sectionTitle}>相关疑点与代确认决策</h3>
          <Collapsible
            items={issues}
            render={issue => {
              const key = issue.decided?.decisionKey
              return (
                <div className={css.issue}>
                  <button type="button" className={css.issueMain} onClick={() => { actions.focus('review', issue.id) }}>
                    <Badge tone={issue.severity === 'error' ? 'error' : 'warn'}>{issue.severity === 'error' ? '错误' : '警告'}</Badge>
                    <span className={css.issueKind}>{issue.kind}</span>
                    <span className={css.issueText}>{issue.problem}</span>
                  </button>
                  <div className={css.issueFoot}>
                    {key ? decisionNode(key, byKey, issue.decided?.decision) : <span className={css.hint}>{issue.decided ? '已决策' : '待决策'}</span>}
                  </div>
                </div>
              )
            }}
          />
          {extraKeys.length > 0 ? (
            <div className={css.extraKeys}>
              {extraKeys.map(key => <span key={key}>{decisionNode(key, byKey)}</span>)}
            </div>
          ) : null}
        </section>
      ) : null}

      <section className={css.block}>
        <h3 className={css.sectionTitle}>变更记录</h3>
        <Changes ruleId={item.id} metricId={item.metricId} byKey={byKey} />
      </section>

      <ObjectReviewPanel key={item.id} objectId={item.id} />
    </article>
  )
}
