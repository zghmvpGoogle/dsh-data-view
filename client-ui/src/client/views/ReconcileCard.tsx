/**
 * 对账结果: the agreement rate of the engine with the official settlement, the differences by cause, and the
 * differing stations with a drill-down into the trace of the number that differs (opened in the 计算过程 tab).
 */
import { Tag } from '../parts/Tag.tsx'
import type { ReconcileMeta, ReconcileRow } from '@dsa/fixtures'
import type { CardContext } from '../contract.ts'
import css from './Cards.module.css'
import own from './ReconcileCard.module.css'

const CAUSE_TONE = { 映射: 'info', 规则: 'warning', 覆盖: 'neutral', 数据批次: 'danger' } as const

function Stat({ label, value, detail, tone }: { label: string; value: string; detail: string; tone?: 'pass' | undefined }) {
  return (
    <div className={css.stat}>
      <span className={css.statLabel}>{label}</span>
      <span className={tone === 'pass' ? `${css.statValue} ${own.pass}` : css.statValue}>{value}</span>
      <span className={css.statDetail}>{detail}</span>
    </div>
  )
}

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
  const pct = `${(meta.rate * 100).toFixed(2)}%`
  return (
    <section className={css.card} aria-label={t('reconcile.title')}>
      <header className={css.cardHeader}>
        <h3 className={css.cardTitle}>{t('reconcile.title')}</h3>
        <span className={css.cardMeta}>{meta.version} · <code className={css.code}>{meta.officialFile}</code> · {t('reconcile.tolerance', { value: String(meta.tolerance) })}</span>
      </header>
      {meta.sample ? (
        <div className={own.banner}>
          <Tag tone="warning">{t('reconcile.sample')}</Tag>
          <span>{t('reconcile.sampleHint')}</span>
        </div>
      ) : null}
      <div className={css.stats}>
        <Stat
          label={t('reconcile.rate')} value={pct} tone={meta.passed ? 'pass' : undefined}
          detail={`${t('reconcile.rateDetail', { agreed: String(meta.agreed), stations: String(meta.stations) })} · ${meta.passed ? t('reconcile.passed') : t('reconcile.failed')}`}
        />
        <Stat label={t('reconcile.diffs')} value={String(meta.totalDiffs)} detail={meta.byCause.filter(c => c.count).map(c => `${c.cause} ${c.count}`).join(' · ') || '—'} />
        <Stat label={t('reconcile.ambiguous')} value={String(meta.ambiguous)} detail={t('reconcile.ambiguousDetail')} />
      </div>
      {meta.rows.length === 0 ? <p className={own.note}>{t('reconcile.none')}</p> : (
        <div className={css.tableScroll}>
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
                  <td>{row.name}<br /><code className={css.code}>{row.station}</code></td>
                  <td>{row.field}</td>
                  <td data-align="end">{row.engine}</td>
                  <td data-align="end">{row.official}</td>
                  <td data-align="end">{row.delta}</td>
                  <td>
                    <span className={own.cause}>
                      <Tag tone={CAUSE_TONE[row.cause]}>{row.cause}</Tag>
                      {row.ambiguous ? <Tag tone="outline">{t('reconcile.ambiguous')}</Tag> : null}
                    </span>
                  </td>
                  <td className={own.basis}>
                    {basisOf(row)}
                    {row.decisionKeys.length ? <><br /><span className={own.keys}>{t('reconcile.decisions', { keys: row.decisionKeys.slice(0, 6).join('、') + (row.decisionKeys.length > 6 ? ` +${row.decisionKeys.length - 6}` : '') })}</span></> : null}
                    {row.candidates.length > 1 ? row.candidates.slice(1, 3).map(c => <span key={`${c.cause}${c.label}`}><br />{c.cause}：{c.label}</span>) : null}
                  </td>
                  <td>
                    {row.trace === null ? '—' : (
                      <button
                        type="button" className={own.trace} data-traceable
                        aria-label={t('reconcile.traceLabel', { name: row.name })}
                        onClick={() => { openTrace({ runId: meta.runId, traceId: row.trace as string }) }}
                      >
                        {t('reconcile.trace')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className={own.note}>
        {meta.totalDiffs > meta.rows.length ? `${t('reconcile.more', { total: String(meta.totalDiffs), shown: String(meta.rows.length) })}。` : ''}
        {meta.warnings.join(' ')}
      </p>
    </section>
  )
}
