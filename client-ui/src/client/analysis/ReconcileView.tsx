/** 对账与回测: stored reconciliations of the selected version, newest first. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DsaT } from '../contract.ts'
import { Badge, DataSourceBanner, EmptyState } from '../library/common/ui.tsx'
import { useLogError, useReconciliations } from '../library/data/index.ts'
import { EMPTY_RECONCILE, reconciliationList, type ReconciliationRow } from './reconcile.ts'
import css from './ReconcileView.module.css'

function RowFacts({ row }: { row: ReconciliationRow }) {
  return (
    <>
      <span className={css.line}>
        <Badge tone={row.tone}>{row.badge}</Badge>
        <span>{row.reachedText}</span>
      </span>
      {row.practiceNote ? <span className={css.practice}>{row.practiceNote}</span> : null}
    </>
  )
}

/**
 * Render the reconciliations of the selected version.
 * @param props.t - copy for the empty, loading, and error states.
 * @returns the list, or a one-line empty state.
 */
export function ReconcileView({ t }: { t: DsaT }) {
  const rec = useReconciliations()
  useLogError(rec.error)
  if (rec.loading && !rec.data) return <p className={css.note}>{t('analysis.loading')}</p>
  if (rec.error) {
    return (
      <div className={css.stack}>
        <p className={css.error} role="alert">{t('analysis.failed')}</p>
        <Button size="sm" onClick={rec.reload}>{t('analysis.retry')}</Button>
      </div>
    )
  }
  const model = reconciliationList(rec.data ?? [])
  if (model.rows.length === 0) return <EmptyState>{EMPTY_RECONCILE}</EmptyState>
  const newest = model.rows[0]
  return (
    <section className={css.stack} aria-label="对账与回测">
      {model.banner ? <DataSourceBanner kind={model.banner.kind} text={model.banner.text} /> : null}
      <p className={css.lead}>{model.rows.length} 条对账记录{newest ? `，最近 ${newest.time}` : ''}。</p>
      <div className={css.wide}>
        <table className={css.table}>
          <thead>
            <tr>
              <th>时间</th>
              <th>官方文件</th>
              <th className={css.num}>站点</th>
              <th className={css.num}>一致</th>
              <th className={css.num}>一致率</th>
              <th>是否达 99.5%</th>
              <th className={css.num}>差异</th>
              <th>原因</th>
            </tr>
          </thead>
          <tbody>
            {model.rows.map(row => (
              <tr key={row.id}>
                <td className={css.time}>{row.time}</td>
                <td>{row.file}</td>
                <td className={css.num}>{row.stations}</td>
                <td className={css.num}>{row.agreed}</td>
                <td className={css.num}>{row.rate}</td>
                <td><RowFacts row={row} /></td>
                <td className={css.num}>{row.differences}</td>
                <td>{row.causeText}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className={css.narrow}>
        {model.rows.map(row => (
          <li key={row.id} className={css.card}>
            <div className={css.cardHead}>
              <span className={css.file}>{row.file}</span>
              <span className={css.time}>{row.time}</span>
            </div>
            <RowFacts row={row} />
            <dl className={css.metrics}>
              <div><dt>站点</dt><dd>{row.stations}</dd></div>
              <div><dt>一致</dt><dd>{row.agreed}</dd></div>
              <div><dt>一致率</dt><dd>{row.rate}</dd></div>
              <div><dt>差异</dt><dd>{row.differences}</dd></div>
            </dl>
            <p className={css.causes}><span className={css.causeLabel}>原因</span>{row.causeText}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}
