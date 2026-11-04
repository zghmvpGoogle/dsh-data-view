/**
 * Result cards of the analysis tools: data health card, scheme import and
 * validation, version diff with impact assessment, Excel export, and the
 * compact step body shared by lookup and compute tools.
 */
import { formatCount } from '@dsa/fixtures'
import { useState, type ReactNode } from 'react'
import { Button, CodeBlock, StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DiffMeta, ExportMeta, HealthMeta, ImportMeta, StepMeta, TaggedNumber } from '@dsa/fixtures'
import { Badge, Collapsible, DisclosureRow, IdText, InfoTip, KeyValue, StatLine } from '../library/common/ui.tsx'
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
import { FixedHead, LineageHeader } from '../lineage/LineagePopover.tsx'
import { columnContextOf } from '../lineage/present.ts'
import { DIFF_COLUMNS } from '../lineage/fixed-columns.ts'
import { checksLead, splitChecks } from './compact.ts'
import css from './Cards.module.css'

const checkDot = (state: string): StateDotState => state === 'pass' || state === 'done' ? 'done' : state === 'warning' ? 'warning' : state === 'fail' ? 'error' : 'idle'

const STEP_TONE = { done: 'ok', warning: 'warn', pending: 'warn', blocked: 'error' } as const
const STEP_DOT: Record<ImportMeta['steps'][number]['state'], StateDotState> = { done: 'done', warning: 'warning', pending: 'idle', blocked: 'error' }

/**
 * Render the data health card placed at the head of an analysis: the checks that need attention,
 * the passed ones and the table list folded (docs/ui-guidelines.md 4.10).
 * @param props.meta - batch and check results.
 * @param props.context - copy and navigation.
 * @returns the health card.
 */
export function HealthCard({ meta, context }: { meta: HealthMeta; context: CardContext }) {
  const { t } = context
  const { problems, passed } = splitChecks(meta.checks)
  const failed = problems.some(check => check.state === 'fail')
  const tip = [`${t('health.batch')} ${meta.batch}`, meta.fingerprint ? `${t('health.fingerprint')} ${meta.fingerprint}` : ''].filter(Boolean).join('。')
  return (
    <section className={css.card}>
      <header className={css.cardHeader}>
        <h3 className={css.cardTitle}>
          {t('health.title')}
          <span className={css.titleLead} data-tone={failed ? 'error' : problems.length ? 'warn' : 'ok'}>{checksLead(meta.checks)}</span>
        </h3>
        <span className={css.cardMeta}>
          {t('health.coverage')} {meta.coverage}
          <InfoTip label={t('health.batch')} text={tip} />
        </span>
      </header>
      {problems.length > 0 ? (
        <ul className={css.checks}>
          {problems.map(check => <CheckLine key={check.name} check={check} t={t} />)}
        </ul>
      ) : null}
      <div className={css.disclosureInset}>
        <DisclosureRow items={[
          {
            id: 'passed',
            label: problems.length ? `其余 ${passed.length} 项通过` : `查看 ${passed.length} 项检查`,
            openLabel: '收起通过的检查',
            content: passed.length ? <ul className={css.checks}>{passed.map(check => <CheckLine key={check.name} check={check} t={t} />)}</ul> : null,
          },
          {
            id: 'tables',
            label: `${meta.tables.length} 张数据表`,
            openLabel: '收起数据表',
            content: meta.tables.length ? (
              <ul className={css.tableList}>
                {meta.tables.map(table => (
                  <li key={table.name} className={css.tableRow}>
                    <span className={css.tableName}><IdText value={table.name} /></span>
                    <span className={css.tableRows}>{t('health.rows', { rows: formatCount(table.rows) })}</span>
                  </li>
                ))}
              </ul>
            ) : null,
          },
        ]} />
      </div>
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
 * Render the scheme import pipeline, counts, findings, and extracted items. The steps are one row;
 * only the steps and checks that need attention show their detail (docs/ui-guidelines.md 4.10).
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
  const { problems, passed } = splitChecks(meta.checks)
  const open = meta.steps.filter(step => step.state !== 'done')
  const tests = counts.tests ?? 0, testsPassed = counts.testsPassed ?? 0
  return (
    <section className={css.card}>
      <header className={css.cardHeader}>
        <h3 className={css.cardTitle}>{t('import.title')}</h3>
        <span className={css.cardMeta}>
          {meta.version}
          <InfoTip label="方案文件" text={`方案文件 ${meta.file}`} />
        </span>
      </header>
      <ol className={css.stepper} aria-label={t('import.pipeline')}>
        {meta.steps.map(step => {
          const status = t(`import.step.${step.state}` as const)
          const detail = showDryRun(step.detail)
          return (
            <li key={step.key} className={css.stepperItem} data-state={step.state} title={detail} aria-label={`${step.name}，${status}，${detail}`}>
              <StateDot state={STEP_DOT[step.state]} />
              <span className={css.stepName}>{step.name}</span>
              {step.state === 'done' ? null : <Badge tone={STEP_TONE[step.state]}>{status}</Badge>}
            </li>
          )
        })}
      </ol>
      {open.length > 0 ? (
        <ul className={css.stepNotes}>
          {open.map(step => <li key={step.key}><span className={css.stepNoteName}>{step.name}</span>{showDryRun(step.detail)}</li>)}
        </ul>
      ) : null}
      <div className={css.inset}>
        <StatLine items={[
          { label: t('import.items'), value: String(counts.items ?? 0), note: `${t('import.weight')} ${counts.weight ?? 0} · ${t('import.adjust')} ${counts.adjust ?? 0} · ${t('import.grade')} ${counts.grade ?? 0}` },
          { label: t('import.tests'), value: `${testsPassed}/${tests}`, note: t('import.testsDetail', { low: counts.lowConfidence ?? 0, unmodeled: counts.unmodeled ?? 0 }), tone: tests > 0 && testsPassed === tests ? 'ok' : 'warn' },
          ...(issueCount > 0 ? [{ label: t('import.issues'), value: String(issueCount), note: `${errors} ${t('import.error')} · ${warnings} ${t('import.warn')}`, tone: errors > 0 ? 'error' as const : 'warn' as const }] : []),
        ]} />
      </div>
      {problems.length > 0 ? (
        <ul className={css.checks}>
          {problems.map(check => <ImportCheck key={check.name} check={check} />)}
        </ul>
      ) : null}
      {issueCount > 0 ? (
        <div className={css.issueBlock}>
          <h4 className={css.subTitle}>{t('import.issues')}</h4>
          <ul className={css.issueList}>
            <Collapsible items={meta.issues} initial={3} moreLabel={rest => `展开其余 ${rest} 条疑点`} render={issue => <ImportIssue issue={issue} t={t} />} />
          </ul>
        </div>
      ) : null}
      <div className={css.disclosureInset}>
        <DisclosureRow
          lead={problems.length === 0 ? <span className={css.okLead}>{checksLead(meta.checks)}{issueCount === 0 ? '，没有机器校验疑点' : ''}</span> : undefined}
          items={[{
            id: 'passed',
            label: problems.length ? `其余 ${passed.length} 项校验通过` : '查看校验项',
            openLabel: '收起校验项',
            content: passed.length ? <ul className={css.checks}>{passed.map(check => <ImportCheck key={check.name} check={check} />)}</ul> : null,
          }]}
        />
      </div>
      <footer className={css.cardFooter}>
        <span className={css.grow} />
        <Button variant="primary" size="sm" className={css.smallButton} onClick={() => { context.openLibrary('issues') }}>{t('import.openLibrary')}</Button>
      </footer>
    </section>
  )
}

function ImportCheck({ check }: { check: ImportMeta['checks'][number] }) {
  return (
    <li className={css.checkCompact}>
      <StateDot state={check.state === 'pass' ? 'done' : 'error'} />
      <span className={css.checkName}>{check.name}</span>
      {check.detail !== undefined ? <span className={css.checkDetail}>{check.detail}</span> : null}
    </li>
  )
}

function ImportIssue({ issue, t }: { issue: ImportMeta['issues'][number]; t: CardContext['t'] }) {
  const kind = termOf(issue.kind)
  const kindLabel = /[\u4e00-\u9fff]/.test(kind) ? clipChars(kind, 6) : (issue.severity === 'error' ? t('import.error') : t('import.warn'))
  return (
    <li className={css.issue}>
      <Badge tone={issue.severity === 'error' ? 'error' : 'warn'}>{kindLabel}</Badge>
      <IdText value={String(issue.id)} label={kindLabel} />
      {looksLikeId(issue.location) || looksLikePath(issue.location) ? <IdText value={issue.location} /> : <span className={css.issueLoc}>{issue.location}</span>}
      <span className={css.issueText}>{issue.problem}</span>
    </li>
  )
}

/** Diff rows shown before the analyst expands the table. */
const DIFF_FOLD = 5

/**
 * Render the version diff table with its impact assessment: the first changes and the impact numbers;
 * the grade movement and the examples open on demand (docs/ui-guidelines.md 4.10).
 * @param props.meta - diff and impact.
 * @param props.context - copy, traces, and navigation.
 * @returns the diff card.
 */
export function DiffCard({ meta, context }: { meta: DiffMeta; context: CardContext }) {
  const { t } = context
  const [all, setAll] = useState(false)
  const max = Math.max(1, ...meta.impact.movement.map(item => item.count))
  const changes = all ? meta.changes : meta.changes.slice(0, DIFF_FOLD)
  const rest = meta.changes.length - DIFF_FOLD
  return (
    <section className={css.card}>
      <header className={css.cardHeader}>
        <h3 className={css.cardTitle}>{t('diff.title')}<span className={css.titleLead} data-tone="neutral">{meta.changes.length} 处不同</span></h3>
        <span className={css.cardMeta}>{meta.from} → {meta.to}</span>
      </header>
      <div className={css.inset}>
        <StatLine items={[
          { label: t('diff.objects'), value: String(meta.impact.objects) },
          { label: t('diff.down'), value: String(meta.impact.gradeDown), note: `${t('diff.up')} ${meta.impact.gradeUp}`, tone: meta.impact.gradeDown > 0 ? 'warn' : 'neutral' },
          { label: t('diff.payout'), value: <TaggedValue value={meta.impact.payoutDelta} traces={context.traces} openTrace={context.openTrace} t={t} emphasis /> },
        ]} />
      </div>
      <div className={css.tableScroll}>
        <table className={css.table}>
          <thead>
            <tr>{(['type', 'target', 'before', 'after'] as const).map(key => <th key={key}><FixedHead lineage={DIFF_COLUMNS} column={key}>{t(`diff.${key}`)}</FixedHead></th>)}</tr>
          </thead>
          <tbody>
            {changes.map(change => {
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
      <div className={css.disclosureInset} data-after-table>
        {rest > 0 ? (
          <button type="button" className={css.textToggle} aria-expanded={all} onClick={() => { setAll(value => !value) }}>
            {all ? `收起，只看前 ${DIFF_FOLD} 处` : `展开其余 ${rest} 处不同`}
          </button>
        ) : null}
        <DisclosureRow items={[
          {
            id: 'movement',
            label: t('diff.movement'),
            openLabel: `收起${t('diff.movement')}`,
            content: meta.impact.movement.length ? (
              <div className={css.movement}>
                {meta.impact.movement.map(item => (
                  <div key={item.label} className={css.movementRow}>
                    <span className={css.movementLabel}>{item.label}</span>
                    <span className={css.movementTrack}><span className={css.movementBar} data-highlight={item.highlight || undefined} style={{ width: `${item.count / max * 100}%` }} /></span>
                    <span className={css.movementCount}>{item.count}</span>
                  </div>
                ))}
              </div>
            ) : null,
          },
          {
            id: 'examples',
            label: `${t('diff.examples')} ${meta.impact.examples.length} 个`,
            openLabel: `收起${t('diff.examples')}`,
            content: meta.impact.examples.length ? (
              <ul className={css.issueList}>
                {meta.impact.examples.map(example => (
                  <li key={example.name} className={css.issue}>
                    <span className={css.exampleName}>{example.name}</span>
                    <span className={css.issueLoc}>{example.before} → {example.after}</span>
                    <span className={css.issueText}>{example.reason}</span>
                  </li>
                ))}
              </ul>
            ) : null,
          },
        ]} />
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
  const previewColumns = meta.preview ? columnContextOf(meta.preview.columns) : {}
  return (
    <>
      {meta.preview !== undefined ? (
        <div className={css.previewWrap}>
          <div className={css.tableScroll}>
            <table className={css.table}>
              <thead><tr>{meta.preview.columns.map(column => <th key={column.key} data-align={column.align}>{column.lineage !== undefined ? <LineageHeader target={column.lineage} columns={previewColumns} column={column.key}>{column.label}</LineageHeader> : column.label}</th>)}</tr></thead>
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
