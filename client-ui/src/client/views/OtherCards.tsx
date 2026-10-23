/**
 * Result cards of the analysis tools: data health card, scheme import and
 * validation, version diff with impact assessment, Excel export, and the
 * compact step body shared by lookup and compute tools.
 */
import { useState, type ReactNode } from 'react'
import { Button, CodeBlock, StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DiffMeta, ExportMeta, HealthMeta, ImportMeta, StepMeta, TaggedNumber } from '@dsa/fixtures'
import { Badge, Collapsible, IdText, KeyValue, StatCard, StatGrid } from '../library/common/ui.tsx'
import type { CardContext } from '../contract.ts'
import { Cell } from '../parts/Cell.tsx'
import { DecisionList } from '../parts/DecisionList.tsx'
import { useSchemeContext } from '../parts/lookups.ts'
import { ReadableText } from '../parts/ReadableText.tsx'
import { TaggedValue } from '../parts/TaggedValue.tsx'
import { termOf } from '../parts/terms.ts'
import {
  clipChars, factText, formatTemplate, looksLikeId, looksLikePath, parseDecisionKeys, parseOverrides,
  parseScorePoint, scoreHeadline, showDryRun, splitNameId, testBadge, translateJargon, type FactRow,
} from '../parts/readable.ts'
import { LineageHeader } from '../lineage/LineagePopover.tsx'
import css from './Cards.module.css'

const checkDot = (state: string): StateDotState => state === 'pass' || state === 'done' ? 'done' : state === 'warning' ? 'warning' : state === 'fail' ? 'error' : 'idle'

const STEP_TONE = { done: 'ok', warning: 'warn', pending: 'warn', blocked: 'error' } as const

/**
 * Render the data health card placed at the head of an analysis.
 * @param props.meta - batch and check results.
 * @param props.context - copy and navigation.
 * @returns the health card.
 */
export function HealthCard({ meta, context }: { meta: HealthMeta; context: CardContext }) {
  const { t } = context
  const failed = meta.checks.filter(check => check.state === 'fail').length
  const warned = meta.checks.filter(check => check.state === 'warning').length
  const lead = failed > 0 ? `${failed} 项未通过` : warned > 0 ? `${warned} 项需注意` : `${meta.checks.length} 项检查通过`
  return (
    <section className={css.card}>
      <header className={css.cardHeader}>
        <h3 className={css.cardTitle}>{t('health.title')}</h3>
        <span className={css.cardMeta}>{t('health.coverage')} {meta.coverage}</span>
      </header>
      <p className={css.lead}>{lead}</p>
      <p className={css.noteLine}>
        <span className={css.rangeLabel}>{t('health.batch')}</span>
        <IdText value={meta.batch} label={t('health.batch')} />
      </p>
      {meta.checks.length > 0 ? (
        <ul className={css.checks}>
          {meta.checks.map(check => <CheckLine key={check.name} check={check} t={t} />)}
        </ul>
      ) : null}
      {meta.tables.length > 0 ? (
        <div className={css.tablesBlock}>
          <h4 className={css.subTitle}>{t('health.tables')}</h4>
          <ul className={css.tableList}>
            {meta.tables.map(table => (
              <li key={table.name} className={css.tableRow}>
                <span className={css.tableName}><IdText value={table.name} /></span>
                <span className={css.tableRows}>{t('health.rows', { rows: table.rows.toLocaleString('en-US') })}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

function CheckLine({ check, t }: {
  check: HealthMeta['checks'][number]
  t: CardContext['t']
}) {
  const [open, setOpen] = useState(false)
  const full = check.detail.trim()
  const short = clipChars(full, 40)
  const long = short !== full
  return (
    <li className={css.check} {...(open ? { 'data-open': '' } : {})}>
      <StateDot state={checkDot(check.state)} />
      <span className={css.checkName}>{check.name}</span>
      <span className={css.checkDetail}>
        {long ? (
          <button type="button" className={css.detailToggle} aria-expanded={open} title={full} onClick={() => { setOpen(value => !value) }}>
            <span>{open ? full : short}</span>
            <span className={css.detailAction}>{open ? '收起' : '展开'}</span>
          </button>
        ) : full}
      </span>
      <Badge tone={check.state === 'pass' ? 'ok' : check.state === 'warning' ? 'warn' : 'error'}>{t(`health.${check.state}` as const)}</Badge>
    </li>
  )
}

/**
 * Render the scheme import pipeline, counts, findings, and extracted items.
 * @param props.meta - pipeline outcome.
 * @param props.context - copy and navigation.
 * @returns the import card.
 */
export function ImportCard({ meta, context }: { meta: ImportMeta; context: CardContext }) {
  const { t } = context
  const counts = meta.counts
  const issueCount = meta.issues.length
  const errors = meta.issues.filter(issue => issue.severity === 'error').length
  const warnings = meta.issues.filter(issue => issue.severity === 'warning').length
  const checks = meta.checks.length === 0 && issueCount > 0 ? null : (
    <div className={issueCount > 0 ? css.splitCol : css.fullCol}>
      <h4 className={css.subTitle}>{t('import.checks')}</h4>
      <ul className={css.checks}>
        {meta.checks.map(check => (
          <li key={check.name} className={css.checkCompact}>
            <StateDot state={check.state === 'pass' ? 'done' : 'error'} />
            <span className={css.checkName}>{check.name}</span>
            {check.detail !== undefined ? <span className={css.checkDetail}>{check.detail}</span> : null}
          </li>
        ))}
        {issueCount === 0 ? (
          <li className={css.checkCompact}>
            <StateDot state="done" />
            <span className={css.checkName}>没有机器校验疑点</span>
          </li>
        ) : null}
      </ul>
    </div>
  )
  return (
    <section className={css.card}>
      <header className={css.cardHeader}>
        <h3 className={css.cardTitle}>{t('import.title')}</h3>
        <span className={css.cardMeta}>{meta.version}</span>
      </header>
      <p className={css.noteLine}><IdText value={meta.file} label={meta.version} /></p>
      <ol className={css.pipeline} aria-label={t('import.pipeline')}>
        {meta.steps.map(step => {
          const tone = STEP_TONE[step.state]
          const status = t(`import.step.${step.state}` as const)
          const detail = showDryRun(step.detail)
          const shown = clipChars(detail, 30)
          return (
            <li key={step.key} className={css.step} data-state={step.state} title={detail} aria-label={`${step.name}，${status}，${detail}`}>
              <span className={css.stepHead}>
                <span className={css.stepName}>{step.name}</span>
                <span className={css.stepBadge}><Badge tone={tone}>{status}</Badge></span>
              </span>
              <span className={css.stepDetail}>{shown}</span>
            </li>
          )
        })}
      </ol>
      <div className={css.inset}>
      <StatGrid>
        <StatCard label={t('import.items')} value={String(counts.items ?? 0)} note={`${t('import.weight')} ${counts.weight ?? 0} · ${t('import.adjust')} ${counts.adjust ?? 0} · ${t('import.grade')} ${counts.grade ?? 0}`} />
        <StatCard
          label={t('import.tests')}
          value={`${counts.testsPassed ?? 0}/${counts.tests ?? 0}`}
          note={t('import.testsDetail', { low: counts.lowConfidence ?? 0, unmodeled: counts.unmodeled ?? 0 })}
          tone={(counts.tests ?? 0) > 0 && (counts.testsPassed ?? 0) === counts.tests ? 'ok' : 'warn'}
        />
        {issueCount > 0 ? (
          <StatCard
            label={t('import.issues')}
            value={String(issueCount)}
            note={`${errors} ${t('import.error')} · ${warnings} ${t('import.warn')}`}
            tone={errors > 0 ? 'error' : 'warn'}
          />
        ) : null}
      </StatGrid>
      </div>
      {issueCount > 0 ? (
        <div className={css.split}>
          <div className={css.splitCol}>
            <h4 className={css.subTitle}>{t('import.issues')}</h4>
            <ul className={css.issueList}>
              {meta.issues.map(issue => {
                const kind = termOf(issue.kind)
                const kindLabel = /[\u4e00-\u9fff]/.test(kind) ? clipChars(kind, 6) : (issue.severity === 'error' ? t('import.error') : t('import.warn'))
                return (
                  <li key={issue.id} className={css.issue}>
                    <Badge tone={issue.severity === 'error' ? 'error' : 'warn'}>{kindLabel}</Badge>
                    <IdText value={String(issue.id)} label={kindLabel} />
                    {looksLikeId(issue.location) || looksLikePath(issue.location) ? <IdText value={issue.location} /> : <span className={css.issueLoc}>{issue.location}</span>}
                    <span className={css.issueText}>{issue.problem}</span>
                  </li>
                )
              })}
            </ul>
          </div>
          {checks}
        </div>
      ) : checks}
      <footer className={css.cardFooter}>
        <span className={css.grow} />
        <Button variant="primary" size="sm" className={css.smallButton} onClick={() => { context.openLibrary('issues') }}>{t('import.openLibrary')}</Button>
      </footer>
    </section>
  )
}

/**
 * Render the version diff table with its impact assessment.
 * @param props.meta - diff and impact.
 * @param props.context - copy, traces, and navigation.
 * @returns the diff card.
 */
export function DiffCard({ meta, context }: { meta: DiffMeta; context: CardContext }) {
  const { t } = context
  const max = Math.max(1, ...meta.impact.movement.map(item => item.count))
  return (
    <section className={css.card}>
      <header className={css.cardHeader}>
        <h3 className={css.cardTitle}>{t('diff.title')}</h3>
        <span className={css.cardMeta}>{meta.from} → {meta.to}</span>
      </header>
      <div className={css.tableScroll}>
        <table className={css.table}>
          <thead>
            <tr><th>{t('diff.type')}</th><th>{t('diff.target')}</th><th>{t('diff.before')}</th><th>{t('diff.after')}</th></tr>
          </thead>
          <tbody>
            {meta.changes.map(change => {
              const type = termOf(change.type)
              const label = /[\u4e00-\u9fff]/.test(type) ? clipChars(type, 6) : '变更'
              return (
                <tr key={`${change.type}${change.target}`}>
                  <td><Badge tone="neutral">{label}</Badge></td>
                  <td>{looksLikeId(change.target) ? <IdText value={change.target} /> : change.target}</td>
                  <td className={css.before}>{change.before}</td>
                  <td className={css.after}>{change.after}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <h4 className={css.subTitleIndented}>{t('diff.impact')}</h4>
      <div className={css.inset}>
      <StatGrid>
        <StatCard label={t('diff.objects')} value={String(meta.impact.objects)} note={t('diff.objectsDetail')} />
        <StatCard label={t('diff.down')} value={String(meta.impact.gradeDown)} note={`${t('diff.up')} ${meta.impact.gradeUp}`} tone={meta.impact.gradeDown > 0 ? 'warn' : 'neutral'} />
        <StatCard
          label={t('diff.payout')}
          value={<TaggedValue value={meta.impact.payoutDelta} traces={context.traces} openTrace={context.openTrace} t={t} emphasis />}
          note={t('diff.payoutDetail')}
        />
      </StatGrid>
      </div>
      <div className={css.split}>
        <div className={css.splitCol}>
          <h4 className={css.subTitle}>{t('diff.movement')}</h4>
          <div className={css.movement}>
            {meta.impact.movement.map(item => (
              <div key={item.label} className={css.movementRow}>
                <span className={css.movementLabel}>{item.label}</span>
                <span className={css.movementTrack}><span className={css.movementBar} data-highlight={item.highlight || undefined} style={{ width: `${item.count / max * 100}%` }} /></span>
                <span className={css.movementCount}>{item.count}</span>
              </div>
            ))}
          </div>
        </div>
        <div className={css.splitCol}>
          <h4 className={css.subTitle}>{t('diff.examples')}</h4>
          <ul className={css.issueList}>
            {meta.impact.examples.map(example => (
              <li key={example.name} className={css.issue}>
                <span className={css.exampleName}>{example.name}</span>
                <span className={css.issueLoc}>{example.before} → {example.after}</span>
                <span className={css.issueText}>{example.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}

/**
 * Render the exported workbook card. The file name is the main text; the path is copyable.
 * @param props.meta - written file.
 * @param props.context - copy.
 * @returns the export card.
 */
export function ExportCard({ meta, context }: { meta: ExportMeta; context: CardContext }) {
  const { t } = context
  const sheets = meta.sheets.map(sheet => `${sheet.name} ${sheet.rows}`).join(' · ')
  return (
    <section className={css.fileCard}>
      <span className={css.fileIcon} aria-hidden>XLSX</span>
      <span className={css.fileBody}>
        <span className={css.fileName}>{meta.fileName}</span>
        <IdText value={meta.path} label={meta.fileName} />
        <span className={css.fileMeta}>{meta.sizeKb} KB · {t('export.sheets')} {sheets}</span>
        {meta.source !== undefined ? (
          <span className={css.fileSource} data-testid="dsa-export-source">
            来自计算 <IdText value={meta.source.runId} label="运行" />
            <span> · {meta.source.label}</span>
          </span>
        ) : null}
      </span>
    </section>
  )
}

const HIDDEN_FACTS = new Set(['标签', '代确认决策', '涉及代确认决策'])

/**
 * Render the expanded body of a lookup or compute step.
 * @param props.meta - step facts, preview, and code.
 * @param props.context - copy, traces, and navigation.
 * @returns the step body.
 */
export function StepBody({ meta, context }: { meta: StepMeta; context: CardContext }) {
  const version = factText(meta.facts.find(fact => fact.label === '方案版本')?.value)
  const scheme = useSchemeContext(version || null)
  if (meta.tool === 'score_compute') return <ScoreBody meta={meta} context={context} />
  const decisions = [
    ...parseDecisionKeys(factText(meta.facts.find(fact => fact.label === '代确认决策')?.value)),
    ...parseDecisionKeys(factText(meta.facts.find(fact => fact.label === '涉及代确认决策')?.value)),
  ]
  const facts = meta.facts.filter(fact => !HIDDEN_FACTS.has(fact.label))
  return (
    <div className={css.stepBody}>
      {facts.length > 0 ? (
        <dl className={css.facts}>
          {facts.map(fact => (
            <div key={fact.label} className={css.fact}>
              <dt>{fact.label}</dt>
              <dd><FactValue fact={fact} context={context} traces={meta.traces} names={scheme.names} /></dd>
            </div>
          ))}
        </dl>
      ) : null}
      {decisions.length > 0 ? (
        <div className={css.foldBlock}>
          <h4 className={css.foldTitle}>代确认决策</h4>
          <DecisionList keys={[...new Set(decisions)]} lookup={scheme.decisions} />
        </div>
      ) : null}
      <StepPreview meta={meta} context={context} names={scheme.names} />
    </div>
  )
}

function FactValue({ fact, context, traces, names }: {
  fact: FactRow
  context: CardContext
  traces: StepMeta['traces']
  names: ReadonlyMap<string, string>
}) {
  const text = factText(fact.value)
  if (fact.label === '运行' || fact.label === '结果') return <IdText value={text} />
  if (fact.label === '模板' || fact.label === '计分模板') {
    const view = formatTemplate(translateJargon(text))
    return <span>{view.name}{view.anchors ? <span className={css.anchorLine}> {view.anchors}</span> : null}</span>
  }
  if (fact.label === '站点' || fact.label === '方案版本') {
    const split = splitNameId(text)
    if (split.id) return <span>{split.name} <IdText value={split.id} label={split.name} /></span>
  }
  if (typeof fact.value !== 'string') return <TaggedValue value={fact.value} traces={traces} openTrace={context.openTrace} t={context.t} />
  return <ReadableText text={text} names={names} />
}

/**
 * Score card: a conclusion line, then template / range / cases, then folded rules and decisions.
 * @param props.meta - score_compute step.
 * @param props.context - copy and navigation.
 * @returns the expanded body.
 */
function ScoreBody({ meta, context }: { meta: StepMeta; context: CardContext }) {
  const version = factText(meta.facts.find(fact => fact.label === '方案版本')?.value)
  const scheme = useSchemeContext(version || null)
  const headline = scoreHeadline(meta.facts)
  const template = formatTemplate(factText(meta.facts.find(fact => fact.label === '模板')?.value))
  const testsRaw = factText(meta.facts.find(fact => fact.label === '原文测试用例')?.value)
  const tests = testsRaw ? testBadge(testsRaw) : null
  const overrides = parseOverrides(factText(meta.facts.find(fact => fact.label === '覆盖规则')?.value))
  const keys = parseDecisionKeys(factText(meta.facts.find(fact => fact.label === '代确认决策')?.value))
  const notes = meta.facts.filter(fact => fact.label === '未计分' || fact.label === '取数缺值')
  const rows = [
    template.name ? { label: '模板', value: <span>{template.name}{template.anchors ? <span className={css.anchorLine}> {template.anchors}</span> : null}</span> } : null,
    rangeRow(meta, context),
    tests ? { label: '原文用例', value: <span className={css.badgeLine} title={tests.title}><Badge tone={tests.tone}>{tests.label}</Badge></span> } : null,
    version ? { label: '方案版本', value: version } : null,
  ].filter((row): row is { label: string; value: ReactNode } => row !== null)
  return (
    <div className={css.stepBody}>
      {headline ? <p className={css.lead}>{headline}</p> : null}
      <KeyValue rows={rows} />
      <div className={css.foldBlock}>
        <h4 className={css.foldTitle}>覆盖规则</h4>
        {overrides.empty ? <p className={css.noteLine}>{overrides.note || '未命中'}</p> : (
          <Collapsible
            items={overrides.items}
            render={item => (
              <div className={css.overrideRow}>
                <span>{item.name}</span>
                {item.detail ? <span className={css.rangeName}>{item.detail}</span> : null}
              </div>
            )}
          />
        )}
      </div>
      {keys.length > 0 ? (
        <div className={css.foldBlock}>
          <h4 className={css.foldTitle}>代确认决策</h4>
          <DecisionList keys={keys} lookup={scheme.decisions} />
        </div>
      ) : null}
      {notes.map(note => (
        <p key={note.label} className={css.noteLine}>
          <span className={css.rangeLabel}>{note.label}</span>
          <ReadableText text={factText(note.value)} names={scheme.names} />
        </p>
      ))}
      <StepPreview meta={meta} context={context} names={scheme.names} />
    </div>
  )
}

function rangeRow(meta: StepMeta, context: CardContext): { label: string; value: ReactNode } | null {
  const low = meta.facts.find(fact => fact.label === '得分最低')
  const mid = meta.facts.find(fact => fact.label === '中位数')
  const high = meta.facts.find(fact => fact.label === '得分最高')
  if (!low && !mid && !high) return null
  return {
    label: '得分范围',
    value: (
      <span className={css.range}>
        {low ? <ScorePoint label="最低" fact={low} context={context} traces={meta.traces} /> : null}
        {mid ? <ScorePoint label="中位" fact={mid} context={context} traces={meta.traces} /> : null}
        {high ? <ScorePoint label="最高" fact={high} context={context} traces={meta.traces} /> : null}
      </span>
    ),
  }
}

function ScorePoint({ label, fact, context, traces }: {
  label: string
  fact: FactRow
  context: CardContext
  traces: StepMeta['traces']
}) {
  const point = parseScorePoint(factText(fact.value))
  const value = typeof fact.value === 'string' ? null : scoreNumber(fact.value, point.value)
  return (
    <span className={css.rangePoint}>
      <span className={css.rangeLabel}>{label}</span>
      {value ? <TaggedValue value={value} traces={traces} openTrace={context.openTrace} t={context.t} /> : <span className={css.rangeNum}>{point.value}</span>}
      {point.name ? <span className={css.rangeName}>{point.name}</span> : null}
    </span>
  )
}

function scoreNumber(value: TaggedNumber, text: string): TaggedNumber {
  if (!text || text === value.text) return value
  return { ...value, text }
}

function StepPreview({ meta, context, names }: { meta: StepMeta; context: CardContext; names: ReadonlyMap<string, string> }) {
  const { t } = context
  if (meta.preview === undefined && meta.code === undefined) return null
  return (
    <>
      {meta.preview !== undefined ? (
        <div className={css.previewWrap}>
          <div className={css.tableScroll}>
            <table className={css.table}>
              <thead><tr>{meta.preview.columns.map(column => <th key={column.key} data-align={column.align}>{column.lineage !== undefined ? <LineageHeader target={column.lineage}>{column.label}</LineageHeader> : column.label}</th>)}</tr></thead>
              <tbody>
                {meta.preview.rows.map((row, index) => (
                  <tr key={index}>
                    {meta.preview?.columns.map(column => (
                      <td key={column.key} data-align={column.align}>
                        <Cell value={row[column.key]} traces={meta.traces} openTrace={context.openTrace} t={t} names={names} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {meta.preview.totalRows > meta.preview.rows.length
            ? <div className={css.previewNote}>{t('tool.moreRows', { total: meta.preview.totalRows, shown: meta.preview.rows.length })}</div>
            : null}
        </div>
      ) : null}
      {meta.code !== undefined ? (
        <CodeBlock code={meta.code.text} lang={meta.code.language} copyLabel={t('trace.copySql')} copiedLabel={t('trace.copied')} toolbarLabels={{ codeLabel: t('tool.code'), wrapLabel: t('code.wrap'), unwrapLabel: t('code.unwrap') }} />
      ) : null}
    </>
  )
}
