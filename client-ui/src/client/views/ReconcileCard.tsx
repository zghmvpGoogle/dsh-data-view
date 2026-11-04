/**
 * 对账结果: the agreement rate of the engine with the official settlement, the differences by cause, and the
 * differing stations with a drill-down into the trace of the number that differs (opened in the 计算过程 tab):
 * on a wide card the engine value itself opens it, so the table needs no column of its own.
 */
import { formatRatio } from '@dsa/fixtures'
import { useState } from 'react'
import { Badge, DataSourceBanner, DisclosureRow, IdText, InfoTip, StatLine } from '../library/common/ui.tsx'
import type { ReconcileMeta, ReconcileRow } from '@dsa/fixtures'
import type { CardContext } from '../contract.ts'
import { DecisionList } from '../parts/DecisionList.tsx'
import { useDecisionLookup } from '../parts/lookups.ts'
import { ReadableText } from '../parts/ReadableText.tsx'
import { LineageHeader } from '../lineage/LineagePopover.tsx'
import { columnContextOf } from '../lineage/present.ts'
import { basisMore, uniformBasis } from './compact.ts'
import css from './Cards.module.css'
import own from './ReconcileCard.module.css'

const CAUSE_TONE = { 映射: 'neutral', 规则: 'warn', 覆盖: 'neutral', 数据批次: 'error' } as const

/** Differing stations shown before the analyst expands the list (docs/ui-guidelines.md 4.10). */
const FOLD = 5

/** The numeric columns, right-aligned in the wide table. */
const END_ALIGNED = new Set(['engine', 'official', 'delta'])

function basisOf(row: ReconcileRow): string {
  const top = row.candidates[0]
  return top ? top.label : row.note
}

/**
 * Render the reconciliation result: the rate and counts on one line, the first differing stations, and —
 * when every difference has the same item, cause and basis — that basis said once instead of on every row.
 * @param props.meta - the reconciliation (summary and the first differing stations).
 * @param props.context - copy and navigation; `openTrace` opens a trace of the stored run.
 * @returns the card.
 */
export function ReconcileCard({ meta, context }: { meta: ReconcileMeta; context: CardContext }) {
  const { t, openTrace } = context
  const decisions = useDecisionLookup(meta.period || null)
  const [all, setAll] = useState(false)
  const pct = formatRatio(meta.rate)
  const causeNote = meta.byCause.filter(item => item.count).map(item => `${item.cause} ${item.count}`).join(' · ')
  // The rows may be narrowed to what the user asked about; the rate and the counts stay over all stations.
  const filter = meta.filter
  const condition = filter
    ? [filter.fields?.length ? t('reconcile.filteredFields', { fields: filter.fields.join('、') }) : '', filter.causes?.length ? t('reconcile.filteredCauses', { causes: filter.causes.join('、') }) : ''].filter(Boolean).join(' · ')
    : ''
  const shownTotal = filter ? filter.matched : meta.totalDiffs
  const shared = uniformBasis(meta.rows)
  const rows = all ? meta.rows : meta.rows.slice(0, FOLD)
  const labels: Record<string, string> = {
    station: t('reconcile.station'), field: t('reconcile.field'), engine: t('reconcile.engine'), official: t('reconcile.official'),
    delta: t('reconcile.delta'), cause: t('reconcile.cause'), basis: t('reconcile.basis'),
  }
  const lineage = meta.columns ?? {}
  const columns = columnContextOf(Object.entries(labels).map(([key, label]) => ({ key, label, lineage: lineage[key] })))
  const headLabel = (key: string) => {
    const target = lineage[key]
    const label = labels[key] ?? key
    return target ? <LineageHeader target={target} columns={columns} column={key}>{label}</LineageHeader> : label
  }
  const keys = ['station', ...(shared ? [] : ['field']), 'engine', 'official', 'delta', ...(shared ? [] : ['cause', 'basis'])]
  const rest = meta.rows.length - FOLD
  const trace = (row: ReconcileRow, label = t('reconcile.trace')) => <TraceButton row={row} runId={meta.runId} openTrace={openTrace} label={label} nameLabel={t('reconcile.traceLabel', { name: row.name })} />
  return (
    <section className={css.card} aria-label={t('reconcile.title')}>
      <header className={css.cardHeader}>
        <h3 className={css.cardTitle}>
          {t('reconcile.title')}
          <span className={css.titleLead} data-tone={meta.passed ? 'ok' : 'error'}>{meta.passed ? t('reconcile.passed') : t('reconcile.failed')}</span>
        </h3>
        <span className={css.cardMeta}>
          {meta.version} · {t('reconcile.tolerance', { value: String(meta.tolerance) })}
          <InfoTip label="官方结果文件" text={`官方结果文件 ${meta.officialFile}`} />
        </span>
      </header>
      <div className={css.inset}>
        {meta.sample ? <DataSourceBanner kind="sample" text={t('reconcile.sampleHint')} /> : meta.synthetic ? <DataSourceBanner kind="synthetic" text={t('reconcile.syntheticHint')} /> : null}
        <StatLine items={[
          { label: t('reconcile.rate'), value: pct, note: `${meta.agreed}/${meta.stations} 一致`, tone: meta.passed ? 'ok' : 'error' },
          { label: t('reconcile.diffs'), value: String(meta.totalDiffs), note: causeNote || '没有差异', tone: meta.totalDiffs > 0 ? 'warn' : 'ok' },
          ...(meta.ambiguous > 0 ? [{ label: t('reconcile.ambiguous'), value: String(meta.ambiguous), note: t('reconcile.ambiguousDetail'), tone: 'warn' as const }] : []),
        ]} />
        {filter ? (
          <p className={own.note}>
            {filter.matched === 0 ? t('reconcile.filteredNone') : t('reconcile.filtered', { condition, matched: String(filter.matched), total: String(meta.totalDiffs) })}
          </p>
        ) : null}
        {shared ? (
          <p className={own.shared}>
            {meta.rows.length === shownTotal ? '全部' : `前 ${meta.rows.length} 个`}差异都是「{shared.field}」，归因 <Badge tone={CAUSE_TONE[shared.cause as ReconcileRow['cause']] ?? 'neutral'}>{shared.cause}</Badge>：<ReadableText text={shared.basis} />
          </p>
        ) : null}
      </div>
      {meta.rows.length === 0 ? (filter ? null : <p className={own.note}>{t('reconcile.none')}</p>) : (
        <>
          <div className={`${css.tableScroll} ${own.wide}`}>
            <table className={css.table} aria-label={t('reconcile.table')}>
              <thead>
                <tr>
                  {keys.map(key => <th key={key} data-align={END_ALIGNED.has(key) ? 'end' : undefined}>{headLabel(key)}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.station}>
                    <td><StationName row={row} /></td>
                    {shared ? null : <td>{row.field}</td>}
                    <td data-align="end" className={own.num}>{trace(row, row.engine)}</td>
                    <td data-align="end" className={own.num}>{row.official}</td>
                    <td data-align="end" className={own.num}>{row.delta}</td>
                    {shared ? null : (
                      <>
                        <td><Cause row={row} ambiguousLabel={t('reconcile.ambiguous')} /></td>
                        <td className={own.basis}><Basis row={row} decisions={decisions} /></td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* the station cards stack; their column names stay as one line above them, each opening its lineage */}
          <div className={own.narrowHead} data-column-heads>
            {keys.map(key => <span key={key} data-column-head>{headLabel(key)}</span>)}
          </div>
          <ul className={own.narrow}>
            {rows.map(row => (
              <li key={row.station} className={own.stationCard}>
                <div className={own.cardHead}>
                  <StationName row={row} />
                  {shared ? null : <Cause row={row} ambiguousLabel={t('reconcile.ambiguous')} />}
                </div>
                <dl className={own.nums}>
                  <div><dt>{t('reconcile.engine')}</dt><dd>{row.engine}</dd></div>
                  <div><dt>{t('reconcile.official')}</dt><dd>{row.official}</dd></div>
                  <div><dt>{t('reconcile.delta')}</dt><dd>{row.delta}</dd></div>
                </dl>
                {shared ? null : <div className={own.basis}><Basis row={row} decisions={decisions} /></div>}
                {trace(row)}
              </li>
            ))}
          </ul>
        </>
      )}
      {rest > 0 || (all && shownTotal > meta.rows.length) || meta.warnings.length > 0 ? (
        <div className={css.disclosureInset} data-after-table>
          {rest > 0 ? (
            <button type="button" className={css.textToggle} aria-expanded={all} onClick={() => { setAll(value => !value) }}>
              {all ? `收起，只看前 ${FOLD} 个站点` : `展开其余 ${rest} 个站点（共 ${shownTotal} 个差异）`}
            </button>
          ) : null}
          {(all || rest <= 0) && shownTotal > meta.rows.length ? <p className={own.more}>{t('reconcile.more', { total: String(shownTotal), shown: String(meta.rows.length) })}。</p> : null}
          {meta.warnings.length > 0 ? <p className={own.more}>{meta.warnings.join(' ')}</p> : null}
        </div>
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

/** The top candidate in a line; the decisions and the other candidates fold behind one button (ui-guidelines 4.10). */
function Basis({ row, decisions }: { row: ReconcileRow; decisions: ReturnType<typeof useDecisionLookup> }) {
  const more = basisMore(row)
  return (
    <>
      <ReadableText text={basisOf(row)} />
      {more ? (
        <DisclosureRow items={[{
          id: 'basis',
          label: more,
          openLabel: '收起',
          content: (
            <>
              {row.decisionKeys.length > 0 ? <DecisionList keys={row.decisionKeys} lookup={decisions} /> : null}
              {row.candidates.slice(1, 3).map(candidate => (
                <span key={`${candidate.cause}${candidate.label}`} className={own.alt}>{candidate.cause}：<ReadableText text={candidate.label} /></span>
              ))}
            </>
          ),
        }]} />
      ) : null}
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
  if (row.trace === null) return <span>{label === row.engine ? label : '—'}</span>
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
