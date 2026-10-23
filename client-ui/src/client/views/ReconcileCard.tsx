/**
 * 对账结果: the agreement rate of the engine with the official settlement, the differences by cause, and the
 * differing stations with a drill-down into the trace of the number that differs (opened in the 计算过程 tab).
 */
import { Badge, DataSourceBanner, IdText, StatCard, StatGrid } from '../library/common/ui.tsx'
import type { ReconcileMeta, ReconcileRow } from '@dsa/fixtures'
import type { CardContext } from '../contract.ts'
import { DecisionList } from '../parts/DecisionList.tsx'
import { useDecisionLookup } from '../parts/lookups.ts'
import { ReadableText } from '../parts/ReadableText.tsx'
import css from './Cards.module.css'
import own from './ReconcileCard.module.css'

const CAUSE_TONE = { 映射: 'neutral', 规则: 'warn', 覆盖: 'neutral', 数据批次: 'error' } as const

function basisOf(row: ReconcileRow): string {
  const top = row.candidates[0]
  return top ? top.label : row.note
}

/**
 * Render the reconciliation result.
 * @param props.meta - the reconciliation (summary and the first differing stations).
 * @param props.context - copy and navigation; `openTrace` opens a trace of the stored run.
 * @returns the card.
 */
export function ReconcileCard({ meta, context }: { meta: ReconcileMeta; context: CardContext }) {
  const { t, openTrace } = context
  const decisions = useDecisionLookup(meta.period || null)
  const pct = `${(meta.rate * 100).toFixed(2)}%`
  const causeNote = meta.byCause.filter(item => item.count).map(item => `${item.cause} ${item.count}`).join(' · ')
  return (
    <section className={css.card} aria-label={t('reconcile.title')}>
      <header className={css.cardHeader}>
        <h3 className={css.cardTitle}>{t('reconcile.title')}</h3>
        <span className={css.cardMeta}>{meta.version} · {t('reconcile.tolerance', { value: String(meta.tolerance) })}</span>
      </header>
      <p className={own.fileLine}><IdText value={meta.officialFile} label="官方结果" /></p>
      <div className={css.inset}>
      {meta.sample ? <DataSourceBanner kind="sample" text={t('reconcile.sampleHint')} /> : null}
      <StatGrid>
        <StatCard
          label={t('reconcile.rate')}
          value={pct}
          tone={meta.passed ? 'ok' : 'error'}
          note={`${meta.agreed}/${meta.stations} 一致 · ${meta.passed ? t('reconcile.passed') : t('reconcile.failed')}`}
        />
        <StatCard label={t('reconcile.diffs')} value={String(meta.totalDiffs)} note={causeNote || '没有差异'} tone={meta.totalDiffs > 0 ? 'warn' : 'ok'} />
        <StatCard label={t('reconcile.ambiguous')} value={String(meta.ambiguous)} note={t('reconcile.ambiguousDetail')} tone={meta.ambiguous > 0 ? 'warn' : 'neutral'} />
      </StatGrid>
      </div>
      {meta.rows.length === 0 ? <p className={own.note}>{t('reconcile.none')}</p> : (
        <>
          <div className={`${css.tableScroll} ${own.wide}`}>
            <table className={css.table} aria-label={t('reconcile.table')}>
              <thead>
                <tr>
                  <th>{t('reconcile.station')}</th><th>{t('reconcile.field')}</th>
                  <th data-align="end">{t('reconcile.engine')}</th><th data-align="end">{t('reconcile.official')}</th><th data-align="end">{t('reconcile.delta')}</th>
                  <th>{t('reconcile.cause')}</th><th>{t('reconcile.basis')}</th><th>{t('reconcile.trace')}</th>
                </tr>
              </thead>
              <tbody>
                {meta.rows.map(row => (
                  <tr key={row.station}>
                    <td><StationName row={row} /></td>
                    <td>{row.field}</td>
                    <td data-align="end" className={own.num}>{row.engine}</td>
                    <td data-align="end" className={own.num}>{row.official}</td>
                    <td data-align="end" className={own.num}>{row.delta}</td>
                    <td><Cause row={row} ambiguousLabel={t('reconcile.ambiguous')} /></td>
                    <td className={own.basis}><Basis row={row} decisions={decisions} /></td>
                    <td><TraceButton row={row} runId={meta.runId} openTrace={openTrace} label={t('reconcile.trace')} nameLabel={t('reconcile.traceLabel', { name: row.name })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className={own.narrow}>
            {meta.rows.map(row => (
              <li key={row.station} className={own.stationCard}>
                <div className={own.cardHead}>
                  <StationName row={row} />
                  <Cause row={row} ambiguousLabel={t('reconcile.ambiguous')} />
                </div>
                <dl className={own.nums}>
                  <div><dt>{t('reconcile.engine')}</dt><dd>{row.engine}</dd></div>
                  <div><dt>{t('reconcile.official')}</dt><dd>{row.official}</dd></div>
                  <div><dt>{t('reconcile.delta')}</dt><dd>{row.delta}</dd></div>
                </dl>
                <p className={own.basis}><ReadableText text={basisOf(row)} /></p>
                {row.decisionKeys.length > 0 ? <DecisionList keys={row.decisionKeys} lookup={decisions} /> : null}
                <TraceButton row={row} runId={meta.runId} openTrace={openTrace} label={t('reconcile.trace')} nameLabel={t('reconcile.traceLabel', { name: row.name })} />
              </li>
            ))}
          </ul>
        </>
      )}
      {meta.totalDiffs > meta.rows.length || meta.warnings.length > 0 ? (
        <p className={own.note}>
          {meta.totalDiffs > meta.rows.length ? `${t('reconcile.more', { total: String(meta.totalDiffs), shown: String(meta.rows.length) })}。` : ''}
          {meta.warnings.join(' ')}
        </p>
      ) : null}
    </section>
  )
}

function StationName({ row }: { row: ReconcileRow }) {
  return (
    <span className={own.station}>
      <span>{row.name}</span>
      <IdText value={row.station} label={row.name} />
    </span>
  )
}

function Cause({ row, ambiguousLabel }: { row: ReconcileRow; ambiguousLabel: string }) {
  return (
    <span className={own.cause}>
      <Badge tone={CAUSE_TONE[row.cause]}>{row.cause}</Badge>
      {row.ambiguous ? <Badge tone="warn">{ambiguousLabel}</Badge> : null}
    </span>
  )
}

function Basis({ row, decisions }: { row: ReconcileRow; decisions: ReturnType<typeof useDecisionLookup> }) {
  return (
    <>
      <ReadableText text={basisOf(row)} />
      {row.decisionKeys.length > 0 ? <DecisionList keys={row.decisionKeys} lookup={decisions} /> : null}
      {row.candidates.slice(1, 3).map(candidate => (
        <span key={`${candidate.cause}${candidate.label}`} className={own.alt}>{candidate.cause}：<ReadableText text={candidate.label} /></span>
      ))}
    </>
  )
}

function TraceButton({ row, runId, openTrace, label, nameLabel }: {
  row: ReconcileRow
  runId: string
  openTrace: CardContext['openTrace']
  label: string
  nameLabel: string
}) {
  if (row.trace === null) return <span>—</span>
  return (
    <button
      type="button"
      className={own.trace}
      data-traceable
      aria-label={nameLabel}
      onClick={() => { openTrace({ runId, traceId: row.trace as string }) }}
    >
      {label}
    </button>
  )
}
