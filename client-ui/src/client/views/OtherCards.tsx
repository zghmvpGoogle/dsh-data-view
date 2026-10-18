/**
 * Result cards of the analysis tools: data health card, scheme import and
 * validation, version diff with impact assessment, Excel export, and the
 * compact step body shared by lookup and compute tools.
 */
import { Button, CodeBlock, StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import { Tag } from '../parts/Tag.tsx'
import type { DiffMeta, ExportMeta, HealthMeta, ImportMeta, StepMeta } from '@dsa/fixtures'
import type { CardContext } from '../contract.ts'
import { Cell } from '../parts/Cell.tsx'
import { TaggedValue } from '../parts/TaggedValue.tsx'
import { describeDataSource } from '../parts/data-source.ts'
import css from './Cards.module.css'

const checkDot = (state: string): StateDotState => state === 'pass' || state === 'done' ? 'done' : state === 'warning' ? 'warning' : state === 'fail' ? 'error' : 'idle'

/**
 * Render the data health card placed at the head of an analysis.
 * @param props.meta - batch and check results.
 * @param props.context - copy and navigation.
 * @returns the health card.
 */
export function HealthCard({ meta, context }: { meta: HealthMeta; context: CardContext }) {
  const { t } = context
  return (
    <section className={css.card}>
      <header className={css.cardHeader}>
        <h3 className={css.cardTitle}>{t('health.title')}</h3>
        <span className={css.cardMeta}>{t('health.batch')} <code className={css.code}>{meta.batch}</code> · {t('health.coverage')} {meta.coverage}</span>
      </header>
      <ul className={css.checks}>
        {meta.checks.map(check => (
          <li key={check.name} className={css.check}>
            <StateDot state={checkDot(check.state)} />
            <span className={css.checkName}>{check.name}</span>
            <span className={css.checkDetail}>{check.detail}</span>
            <Tag tone={check.state === 'pass' ? 'success' : check.state === 'warning' ? 'warning' : 'danger'}>{t(`health.${check.state}` as const)}</Tag>
          </li>
        ))}
      </ul>
      <footer className={css.cardFooter}>
        <span className={css.footerLabel}>{t('health.tables')}</span>
        {meta.tables.map(table => (
          <span key={table.name} className={css.tableChip}><code className={css.code}>{table.name}</code> {t('health.rows', { rows: table.rows.toLocaleString('en-US') })}</span>
        ))}
      </footer>
    </section>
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
  return (
    <section className={css.card}>
      <header className={css.cardHeader}>
        <h3 className={css.cardTitle}>{t('import.title')}</h3>
        <span className={css.cardMeta}>{meta.file}</span>
      </header>
      <ol className={css.pipeline} aria-label={t('import.pipeline')}>
        {meta.steps.map((step, index) => (
          <li key={step.key} className={css.step} data-state={step.state}>
            <span className={css.stepHead}>
              <span className={css.stepIndex}>{index + 1}</span>
              <span className={css.stepName}>{step.name}</span>
              <span className={css.stepState}>{t(`import.step.${step.state}` as const)}</span>
            </span>
            <span className={css.stepDetail}>{step.detail}</span>
          </li>
        ))}
      </ol>
      <div className={css.stats}>
        <Stat label={t('import.items')} value={String(counts.items ?? 0)} detail={`${t('import.weight')} ${counts.weight ?? 0} · ${t('import.adjust')} ${counts.adjust ?? 0} · ${t('import.grade')} ${counts.grade ?? 0}`} />
        <Stat label={t('import.tests')} value={`${counts.testsPassed ?? 0}/${counts.tests ?? 0}`} detail={t('import.testsDetail', { low: counts.lowConfidence ?? 0, unmodeled: counts.unmodeled ?? 0 })} />
        <Stat label={t('import.issues')} value={String(meta.issues.length)} detail={`${meta.issues.filter(issue => issue.severity === 'error').length} ${t('import.error')} · ${meta.issues.filter(issue => issue.severity === 'warning').length} ${t('import.warn')}`} />
      </div>
      <div className={css.split}>
        <div className={css.splitCol}>
          <h4 className={css.subTitle}>{t('import.issues')}</h4>
          <ul className={css.issueList}>
            {meta.issues.map(issue => (
              <li key={issue.id} className={css.issue}>
                <Tag tone={issue.severity === 'error' ? 'danger' : 'warning'}>#{issue.id} {issue.kind}</Tag>
                <span className={css.issueLoc}>{issue.location}</span>
                <span className={css.issueText}>{issue.problem}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className={css.splitCol}>
          <h4 className={css.subTitle}>{t('import.checks')}</h4>
          <ul className={css.checks}>
            {meta.checks.map(check => (
              <li key={check.name} className={css.checkCompact}>
                <StateDot state={check.state === 'pass' ? 'done' : 'error'} />
                <span className={css.checkName}>{check.name}</span>
                {check.detail !== undefined ? <span className={css.checkDetail}>{check.detail}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      </div>
      <footer className={css.cardFooter}>
        <span className={css.footerLabel}>{meta.version}</span>
        <span className={css.grow} />
        <Button variant="primary" size="sm" className={css.smallButton} onClick={() => { context.openLibrary('issues') }}>{t('import.openLibrary')}</Button>
      </footer>
    </section>
  )
}

function Stat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className={css.stat}>
      <span className={css.statLabel}>{label}</span>
      <span className={css.statValue}>{value}</span>
      <span className={css.statDetail}>{detail}</span>
    </div>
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
            {meta.changes.map(change => (
              <tr key={`${change.type}${change.target}`}>
                <td><Tag tone="info">{change.type}</Tag></td>
                <td>{change.target}</td>
                <td className={css.before}>{change.before}</td>
                <td className={css.after}>{change.after}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h4 className={css.subTitleIndented}>{t('diff.impact')}</h4>
      <div className={css.stats}>
        <Stat label={t('diff.objects')} value={String(meta.impact.objects)} detail={t('diff.objectsDetail')} />
        <Stat label={t('diff.down')} value={String(meta.impact.gradeDown)} detail={`${t('diff.up')} ${meta.impact.gradeUp}`} />
        <div className={css.stat}>
          <span className={css.statLabel}>{t('diff.payout')}</span>
          <span className={css.statValue}><TaggedValue value={meta.impact.payoutDelta} traces={context.traces} openTrace={context.openTrace} t={t} emphasis /></span>
          <span className={css.statDetail}>{t('diff.payoutDetail')}</span>
        </div>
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
 * Render the exported workbook card.
 * @param props.meta - written file.
 * @param props.context - copy.
 * @returns the export card.
 */
export function ExportCard({ meta, context }: { meta: ExportMeta; context: CardContext }) {
  const { t } = context
  return (
    <section className={css.fileCard}>
      <span className={css.fileIcon} aria-hidden>XLSX</span>
      <span className={css.fileBody}>
        <span className={css.fileName}>{meta.fileName}</span>
        <span className={css.fileMeta}>{meta.path} · {meta.sizeKb} KB · {t('export.sheets')} {meta.sheets.map(sheet => `${sheet.name}（${sheet.rows}）`).join('、')}</span>
        {meta.source !== undefined ? <span className={css.fileSource} data-testid="dsa-export-source">来自计算 {meta.source.runId} · {meta.source.label} · 口径说明表列出 {meta.source.traceIds} 个 trace_id；{describeDataSource(null, meta.source.label).note}（演示导出，没有真实写出文件）</span> : null}
      </span>
    </section>
  )
}

/**
 * Render the expanded body of a lookup or compute step.
 * @param props.meta - step facts, preview, and code.
 * @param props.context - copy, traces, and navigation.
 * @returns the step body.
 */
export function StepBody({ meta, context }: { meta: StepMeta; context: CardContext }) {
  const { t } = context
  return (
    <div className={css.stepBody}>
      {meta.facts.length > 0 ? (
        <dl className={css.facts}>
          {meta.facts.map(fact => (
            <div key={fact.label} className={css.fact}>
              <dt>{fact.label}</dt>
              <dd>{typeof fact.value === 'string' ? fact.value : <TaggedValue value={fact.value} traces={meta.traces} openTrace={context.openTrace} t={t} />}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {meta.preview !== undefined ? (
        <div className={css.previewWrap}>
          <div className={css.tableScroll}>
            <table className={css.table}>
              <thead><tr>{meta.preview.columns.map(column => <th key={column.key} data-align={column.align}>{column.label}</th>)}</tr></thead>
              <tbody>
                {meta.preview.rows.map((row, index) => (
                  <tr key={index}>
                    {meta.preview?.columns.map(column => (
                      <td key={column.key} data-align={column.align}><Cell value={row[column.key]} traces={meta.traces} openTrace={context.openTrace} t={t} /></td>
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
    </div>
  )
}
