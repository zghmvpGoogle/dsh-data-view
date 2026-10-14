/**
 * The 指标库 page: a global main panel opened from the left sidebar. It shows
 * the current scheme version's assessment items with definitions, scoring
 * templates, anchors, field mappings, scheme sources, and lineage; the
 * findings waiting for analyst confirmation; overrides; templates; the change
 * log; and the version diff. The prototype reads the bundled Guangzhou
 * 2026-10 sample; decisions stay in the workbench store.
 */
import { useMemo, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  Button, IconCheckOutlineRegular, IconCompareSplitOutlineRegular, IconSearchOutlineRegular, Input, StateDot, Tag,
  type StateDotState, type TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import {
  CHANGE_LOG, ENTITIES, ISSUES, MEASURES, METRICS, OVERRIDES, SCHEME, TEMPLATES, VERSION_DIFF, VERSIONS,
  type ConfirmStatus, type MetricItem, type ValidationIssue,
} from '@dsa/fixtures'
import type { DsaT, WorkbenchInjected } from '../contract.ts'
import type { NS } from '../locales.ts'
import type { IssueDecision, LibraryTab, WorkbenchStore } from '../store.ts'
import css from './LibraryPage.module.css'

/** Props of the library page. */
export type LibraryPageProps = PropsRuntime<'main'>
  & PropsLocale<typeof NS>
  & PropsStore<WorkbenchStore>
  & InjectFace<WorkbenchInjected>

type CategoryFilter = 'all' | 'weight' | 'adjust' | 'grade' | 'attention'

const statusTone: Record<ConfirmStatus, TagTone> = { confirmed: 'success', pending: 'warning', conflict: 'danger', unmodeled: 'neutral' }
const statusDot: Record<ConfirmStatus, StateDotState> = { confirmed: 'done', pending: 'warning', conflict: 'error', unmodeled: 'idle' }

/**
 * Render the metric library page.
 * @param props - store, copy, and workbench navigation.
 * @returns the page.
 */
export function LibraryPage(props: LibraryPageProps) {
  const { t, useStore, actions } = props
  const tab = useStore(state => state.tab)
  const decisions = useStore(state => state.decisions)
  const committed = useStore(state => state.committed)
  const open = ISSUES.filter(issue => decisions[issue.id] === undefined).length
  const weightSum = METRICS.reduce((sum, metric) => sum + (metric.weight ?? 0), 0)
  const tabs: { value: LibraryTab; label: string; badge?: number }[] = [
    { value: 'metrics', label: t('library.tab.metrics') },
    { value: 'issues', label: t('library.tab.issues'), badge: open },
    { value: 'overrides', label: t('library.tab.overrides') },
    { value: 'templates', label: t('library.tab.templates') },
    { value: 'changes', label: t('library.tab.changes') },
    { value: 'diff', label: t('library.tab.diff') },
  ]
  return (
    <div className={css.page}>
      <div className={css.pageScroll}>
        <div className={css.pageContent}>
          <div className={css.pageHeading}>
            <div className={css.headingText}>
              <h1>{t('library.title')}</h1>
              <p className={css.subtitle}>
                {t('library.count', { count: METRICS.length })} · {t('library.weightSum', { sum: weightSum })} · {t('library.pendingCount', { count: open })}
              </p>
            </div>
            <div className={css.versions} role="list" aria-label={t('library.version')}>
              {VERSIONS.map(version => (
                <span key={version.id} role="listitem" className={css.version} data-current={version.state === 'current' || undefined}>
                  <span className={css.versionPeriod}>{version.period}</span>
                  <span className={css.versionState}>{version.state === 'current' ? t('library.current') : t('library.archived')}</span>
                </span>
              ))}
            </div>
          </div>
          <div className={css.schemeLine}>
            <Tag tone="info">{SCHEME.versionLabel}</Tag>
            <span>{SCHEME.cycle}</span>
            <span className={css.dot} aria-hidden />
            <span>{SCHEME.file}</span>
            <span className={css.dot} aria-hidden />
            <span>{t('library.entities')}：{ENTITIES.map(entity => entity.name).join(' › ')}</span>
            {committed ? <Tag tone="success">{t('library.committed')}</Tag> : null}
          </div>
          <div className={css.tabs} role="tablist" aria-label={t('library.title')}>
            {tabs.map(item => (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={tab === item.value}
                className={clsx(css.tab, tab === item.value && css.tabActive)}
                onClick={() => { actions.focus(item.value) }}
              >
                {item.label}
                {item.badge !== undefined && item.badge > 0 ? <span className={css.badge}>{item.badge}</span> : null}
              </button>
            ))}
          </div>
          {tab === 'metrics' ? <MetricsTab {...props} /> : null}
          {tab === 'issues' ? <IssuesTab t={t} decisions={decisions} committed={committed} onDecide={actions.decide} onCommit={actions.commit} /> : null}
          {tab === 'overrides' ? <OverridesTab t={t} /> : null}
          {tab === 'templates' ? <TemplatesTab t={t} /> : null}
          {tab === 'changes' ? <ChangesTab t={t} decisions={decisions} /> : null}
          {tab === 'diff' ? <DiffTab t={t} /> : null}
        </div>
      </div>
    </div>
  )
}

function MetricsTab({ t, useStore, actions }: LibraryPageProps) {
  const selectedId = useStore(state => state.metric)
  const decisions = useStore(state => state.decisions)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<CategoryFilter>('all')
  const rows = useMemo(() => {
    const needle = query.trim()
    return METRICS.filter(metric => (
      (filter === 'all' || (filter === 'attention' ? metric.status !== 'confirmed' : metric.category === filter))
      && (needle === '' || metric.name.includes(needle) || metric.aliases.some(alias => alias.includes(needle)))
    ))
  }, [query, filter])
  const selected = METRICS.find(metric => metric.id === selectedId)
  const filters: CategoryFilter[] = ['all', 'weight', 'adjust', 'grade', 'attention']
  return (
    <div className={css.metrics}>
      <div className={css.listPane}>
        <Input icon={<IconSearchOutlineRegular size={16} />} value={query} onChange={event => { setQuery(event.target.value) }} placeholder={t('library.search')} aria-label={t('library.search')} className={clsx(css.searchInput)} />
        <div className={css.chips}>
          {filters.map(item => (
            <button key={item} type="button" className={clsx(css.chip, filter === item && css.chipActive)} onClick={() => { setFilter(item) }}>
              {t(`library.filter.${item}` as const)}
            </button>
          ))}
        </div>
        <ul className={css.metricList}>
          {rows.map(metric => {
            const status = effectiveStatus(metric, decisions)
            return (
              <li key={metric.id}>
                <button
                  type="button"
                  className={clsx(css.metricRow, metric.id === selectedId && css.metricRowActive)}
                  onClick={() => { actions.focus('metrics', metric.id) }}
                >
                  <StateDot state={statusDot[status]} />
                  <span className={css.metricName}>{metric.name}</span>
                  <span className={css.metricMeta}>
                    {metric.category === 'weight' ? t('library.weight', { weight: metric.weight ?? 0 }) : t(`library.filter.${metric.category}` as const)}
                  </span>
                </button>
              </li>
            )
          })}
          {rows.length === 0 ? <li className={css.noMatch}>{t('library.noMatch')}</li> : null}
        </ul>
      </div>
      <div className={css.detailPane}>
        {selected === undefined ? <div className={css.noSelection}>{t('library.noSelection')}</div> : <MetricDetail metric={selected} t={t} status={effectiveStatus(selected, decisions)} onIssue={() => { actions.focus('issues') }} />}
      </div>
    </div>
  )
}

/** A metric whose findings are all handled reads as confirmed. */
function effectiveStatus(metric: MetricItem, decisions: Readonly<Record<number, IssueDecision>>): ConfirmStatus {
  if (metric.issues.length > 0 && metric.issues.every(id => decisions[id] !== undefined)) return 'confirmed'
  return metric.status
}

function MetricDetail({ metric, t, status, onIssue }: { metric: MetricItem; t: DsaT; status: ConfirmStatus; onIssue: () => void }) {
  const measures = MEASURES.filter(measure => metric.measures.includes(measure.id))
  const issues = ISSUES.filter(issue => metric.issues.includes(issue.id))
  return (
    <article className={css.detail} aria-label={metric.name}>
      <header className={css.detailHeader}>
        <div className={css.detailTitleRow}>
          <h2 className={css.detailTitle}>{metric.name}</h2>
          <Tag tone={statusTone[status]}>{t(`import.status.${status}` as const)}</Tag>
        </div>
        <div className={css.detailMeta}>
          <span>{t(`library.filter.${metric.category}` as const)}</span>
          {metric.weight !== undefined ? <span>{t('library.weight', { weight: metric.weight })}</span> : null}
          {metric.scoreRange !== undefined ? <span>{t('library.range', { min: metric.scoreRange[0], max: metric.scoreRange[1] })}</span> : null}
          {metric.aliases.length > 0 ? <span>{metric.aliases.join('、')}</span> : null}
          <span>{t('library.confidence')} {metric.confidence.toFixed(2)}</span>
        </div>
      </header>

      <dl className={css.fields}>
        <Field label={t('library.definition')} value={metric.definition} />
        <Field label={t('library.formula')} value={<code className={css.formula}>{metric.formula}</code>} />
        <Field label={t('library.granularity')} value={metric.granularity} />
        <Field label={t('library.timeScope')} value={metric.timeScope} />
        <Field label={t('library.scope')} value={metric.scope} />
        <Field label={t('library.direction')} value={t(`library.direction.${metric.direction}` as const)} />
        <Field label={t('library.unit')} value={metric.unit} />
        <Field label={t('library.template')} value={<><code className={css.formula}>{metric.template}</code> {metric.templateParams}</>} />
      </dl>

      {metric.anchors !== undefined ? (
        <section className={css.block}>
          <h3 className={css.blockTitle}>{t('library.anchors')}</h3>
          <AnchorChart anchors={metric.anchors} direction={metric.direction} />
        </section>
      ) : null}

      {measures.length > 0 ? (
        <section className={css.block}>
          <h3 className={css.blockTitle}>{t('library.measures')}</h3>
          <ul className={css.measures}>
            {measures.map(measure => (
              <li key={measure.id} className={css.measure}>
                <span className={css.measureName}>{measure.name}</span>
                <span className={css.measureFilter}>{measure.aggregation} · {measure.filter}</span>
                {measure.mapping !== null
                  ? <span className={css.mapping}><IconCheckOutlineRegular size={12} />{measure.mapping}</span>
                  : <span className={css.mappingPending} data-dsa-tag="assumed">{t('library.mappingPending')}</span>}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className={css.block}>
        <h3 className={css.blockTitle}>{t('library.lineage')}</h3>
        <Lineage metric={metric} measures={measures.map(measure => measure.name)} />
      </section>

      <section className={css.block}>
        <h3 className={css.blockTitle}>{t('library.source')}</h3>
        <blockquote className={css.quote}>
          <span className={css.quoteRef}>{metric.source.block} · {metric.source.section} · {SCHEME.versionLabel}</span>
          {metric.source.text}
        </blockquote>
      </section>

      {issues.length > 0 ? (
        <section className={css.block}>
          <h3 className={css.blockTitle}>{t('library.issues')}</h3>
          <ul className={css.issueLinks}>
            {issues.map(issue => (
              <li key={issue.id}>
                <button type="button" className={css.issueLink} onClick={onIssue}>
                  <Tag tone={issue.severity === 'error' ? 'danger' : 'warning'}>#{issue.id} {issue.kind}</Tag>
                  <span>{issue.problem}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  )
}

function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className={css.field}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

/** Piecewise anchors as a small line chart: value on x, score on y. */
function AnchorChart({ anchors, direction }: { anchors: MetricItem['anchors']; direction: MetricItem['direction'] }) {
  const points = [...(anchors ?? [])].sort((a, b) => direction === 'lower' ? b.value - a.value : a.value - b.value)
  const width = 560, height = 150, left = 40, right = 44, top = 24, bottom = 30
  const maxScore = Math.max(100, ...points.map(point => point.score))
  const x = (index: number): number => left + (points.length === 1 ? 0 : index / (points.length - 1)) * (width - left - right)
  const y = (score: number): number => top + (1 - score / maxScore) * (height - top - bottom)
  return (
    <svg className={css.anchorChart} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={points.map(point => `${point.label ?? point.value}→${point.score}`).join('，')}>
      {[0, 50, 100].concat(maxScore > 100 ? [maxScore] : []).map(score => (
        <g key={score}>
          <line className={css.anchorGrid} x1={left} x2={width - right} y1={y(score)} y2={y(score)} />
          <text className={css.anchorAxis} x={left - 8} y={y(score) + 4} textAnchor="end">{score}</text>
        </g>
      ))}
      <polyline className={css.anchorLine} points={points.map((point, index) => `${x(index)},${y(point.score)}`).join(' ')} />
      {points.map((point, index) => (
        <g key={`${point.value}-${point.score}`}>
          <circle className={css.anchorDot} cx={x(index)} cy={y(point.score)} r={4} data-dsa-tag="quoted" />
          <text className={css.anchorLabel} x={x(index)} y={height - 10} textAnchor="middle">{point.label ?? point.value}</text>
          <text className={css.anchorScore} x={x(index)} y={y(point.score) - 8} textAnchor="middle">{point.score}</text>
        </g>
      ))}
    </svg>
  )
}

/** Table → measures → metric → score → total, drawn as one flow. */
function Lineage({ metric, measures }: { metric: MetricItem; measures: readonly string[] }) {
  const columns: { kind: string; items: string[] }[] = [
    { kind: 'table', items: ['biz.orders', ...(metric.id.startsWith('shift') ? ['biz.rider_shift'] : [])] },
    { kind: 'measure', items: measures.length > 0 ? [...measures] : ['—'] },
    { kind: 'metric', items: [metric.name] },
    { kind: 'score', items: [`${metric.template}`] },
    { kind: 'total', items: [metric.category === 'grade' ? '评级' : metric.category === 'adjust' ? '调分 → 总分' : '加权总分 → 评级'] },
  ]
  return (
    <div className={css.lineage}>
      {columns.map((column, index) => (
        <div key={column.kind} className={css.lineageColumn}>
          {column.items.map(item => <span key={item} className={css.lineageNode} data-kind={column.kind}>{item}</span>)}
          {index < columns.length - 1 ? <span className={css.lineageArrow} aria-hidden>→</span> : null}
        </div>
      ))}
    </div>
  )
}

function IssuesTab({ t, decisions, committed, onDecide, onCommit }: {
  t: DsaT
  decisions: Readonly<Record<number, IssueDecision>>
  committed: boolean
  onDecide: (issue: number, decision: IssueDecision) => void
  onCommit: () => void
}) {
  const open = ISSUES.filter(issue => decisions[issue.id] === undefined).length
  return (
    <div className={css.issues}>
      <div className={css.issuesBar}>
        <span>{t('library.issueCount', { open, total: ISSUES.length })}</span>
        <span className={css.grow} />
        {committed
          ? <Tag tone="success">{t('library.committed')}</Tag>
          : <Button variant="primary" size="sm" className={css.commitButton} disabled={open > 0} onClick={onCommit} title={open > 0 ? t('library.commitHint') : undefined}>{t('library.commit')}</Button>}
      </div>
      {ISSUES.map(issue => <IssueCard key={issue.id} issue={issue} t={t} decision={decisions[issue.id]} onDecide={onDecide} />)}
    </div>
  )
}

function IssueCard({ issue, t, decision, onDecide }: { issue: ValidationIssue; t: DsaT; decision: IssueDecision | undefined; onDecide: (issue: number, decision: IssueDecision) => void }) {
  const metric = METRICS.find(item => item.id === issue.metricId)
  const actionLabel = decision === 'accept' ? t('library.accept') : decision === 'keep' ? t('library.keep') : t('library.rewrite')
  return (
    <section className={css.issueCard} data-resolved={decision !== undefined || undefined}>
      <header className={css.issueHeader}>
        <Tag tone={issue.severity === 'error' ? 'danger' : 'warning'}>#{issue.id} {issue.kind}</Tag>
        <span className={css.issueLocation}>{issue.location}{metric !== undefined ? ` · ${metric.name}` : ''}</span>
        <span className={css.grow} />
        {decision !== undefined ? <span className={css.resolved}><IconCheckOutlineRegular size={14} />{t('library.resolvedAs', { action: actionLabel })}</span> : null}
      </header>
      <p className={css.issueProblem}>{issue.problem}</p>
      <div className={css.compare}>
        <div className={css.compareCol}>
          <span className={css.compareLabel}>{t('library.original')}</span>
          <pre className={css.compareText} data-dsa-tag="quoted">{issue.original}</pre>
        </div>
        <div className={css.compareCol}>
          <span className={css.compareLabel}>{t('library.draft')}</span>
          <pre className={css.compareText} data-dsa-tag="temporary">{issue.draft}</pre>
        </div>
      </div>
      <div className={css.suggestion}>
        <span className={css.compareLabel}>{t('library.suggestion')}</span>
        <span>{issue.suggestion}</span>
      </div>
      {decision === undefined ? (
        <div className={css.issueActions}>
          <Button variant="primary" size="sm" className={css.actionButton} onClick={() => { onDecide(issue.id, 'accept') }}>{t('library.accept')}</Button>
          <Button variant="outline" size="sm" className={css.actionButton} onClick={() => { onDecide(issue.id, 'keep') }}>{t('library.keep')}</Button>
          <Button variant="ghost" size="sm" className={css.actionButton} onClick={() => { onDecide(issue.id, 'rewrite') }}>{t('library.rewrite')}</Button>
        </div>
      ) : null}
    </section>
  )
}

function OverridesTab({ t }: { t: DsaT }) {
  return (
    <div className={css.tableCard}>
      <table className={css.table}>
        <thead>
          <tr>
            <th />
            <th>{t('library.override.condition')}</th>
            <th>{t('library.override.layer')}</th>
            <th>{t('library.override.change')}</th>
            <th data-align="end">{t('library.override.priority')}</th>
          </tr>
        </thead>
        <tbody>
          {OVERRIDES.map(rule => (
            <tr key={rule.id}>
              <td className={css.strong}>{rule.name}</td>
              <td>{rule.condition}</td>
              <td><Tag tone="info">{rule.layer}</Tag></td>
              <td>{rule.change}</td>
              <td data-align="end">{rule.priority}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function TemplatesTab({ t }: { t: DsaT }) {
  return (
    <div className={css.templateGrid}>
      {TEMPLATES.map(template => (
        <section key={template.id} className={css.templateCard}>
          <header className={css.templateHeader}>
            <code className={css.formula}>{template.id}</code>
            <span className={css.templateUsed}>{t('library.template.used', { count: template.usedBy })}</span>
          </header>
          <span className={css.templateName}>{template.name}</span>
          <span className={css.templateRow}><span className={css.compareLabel}>{t('library.template.params')}</span>{template.params}</span>
          <span className={css.templateRow}><span className={css.compareLabel}>{t('library.template.example')}</span>{template.example}</span>
        </section>
      ))}
    </div>
  )
}

function ChangesTab({ t, decisions }: { t: DsaT; decisions: Readonly<Record<number, IssueDecision>> }) {
  // Decisions taken on the 待确认 tab land on top of the recorded log.
  const head = CHANGE_LOG[0]?.seq ?? 0
  const decided = ISSUES.filter(issue => decisions[issue.id] !== undefined).map((issue, index) => {
    const decision = decisions[issue.id]
    const metric = METRICS.find(item => item.id === issue.metricId)
    return {
      seq: head + index + 1,
      time: '刚刚',
      target: metric?.name ?? issue.location,
      field: issue.kind,
      before: issue.draft,
      after: decision === 'accept' ? issue.suggestion : decision === 'keep' ? issue.draft : t('library.rewrite'),
      reason: `${t('library.issues')} #${issue.id}`,
      origin: `${t('library.title')} · ${decision === 'accept' ? t('library.accept') : decision === 'keep' ? t('library.keep') : t('library.rewrite')}`,
    }
  }).reverse()
  return (
    <ol className={css.timeline}>
      {[...decided, ...CHANGE_LOG].map(entry => (
        <li key={entry.seq} className={css.timelineItem}>
          <span className={css.timelineSeq}>#{entry.seq}</span>
          <div className={css.timelineBody}>
            <div className={css.timelineHead}>
              <span className={css.strong}>{entry.target}</span>
              <Tag tone="neutral">{entry.field}</Tag>
              <span className={css.timelineTime}>{entry.time}</span>
            </div>
            <div className={css.timelineDiff}>
              <span className={css.before}>{entry.before}</span>
              <span aria-hidden>→</span>
              <span className={css.after}>{entry.after}</span>
            </div>
            <div className={css.timelineMeta}>{t('library.change.reason')}：{entry.reason} · {t('library.change.origin')}：{entry.origin}</div>
          </div>
          <Button variant="ghost" size="sm" className={css.actionButton}>{t('library.change.rollback')}</Button>
        </li>
      ))}
    </ol>
  )
}

function DiffTab({ t }: { t: DsaT }) {
  return (
    <div className={css.tableCard}>
      <div className={css.diffHead}>
        <IconCompareSplitOutlineRegular size={16} />
        <span>{VERSION_DIFF.from}</span>
        <span aria-hidden>→</span>
        <span className={css.strong}>{VERSION_DIFF.to}</span>
      </div>
      <table className={css.table}>
        <thead>
          <tr><th>{t('diff.type')}</th><th>{t('diff.target')}</th><th>{t('diff.before')}</th><th>{t('diff.after')}</th></tr>
        </thead>
        <tbody>
          {VERSION_DIFF.changes.map(change => (
            <tr key={`${change.type}${change.target}`}>
              <td><Tag tone="info">{change.type}</Tag></td>
              <td className={css.strong}>{change.target}</td>
              <td className={css.before}>{change.before}</td>
              <td>{change.after}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
