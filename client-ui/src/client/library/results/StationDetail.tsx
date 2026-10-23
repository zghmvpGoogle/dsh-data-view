/** Right-hand station panel. Below 1200px it is a drawer over the table. */
import { useEffect, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchInjected } from '../../contract.ts'
import type { ResultRule, ResultStation } from '../../remote.ts'
import { DataSourceBanner, IdText } from '../common/ui.tsx'
import { barPercent, formatMetric, formatMoney, formatPenalty, formatScore, regionText } from './derive.ts'
import { ImproveSim } from './ImproveSim.tsx'
import { LossAnalysis } from './LossAnalysis.tsx'
import { unrealNote } from './whatif-view.ts'
import { GradeTag, TraceNum } from './widgets.tsx'
import css from './ResultsView.module.css'

function trapTab(event: ReactKeyboardEvent<HTMLElement>): void {
  if (event.key !== 'Tab') return
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter(el => !el.hasAttribute('disabled'))
  const first = items[0]
  const last = items[items.length - 1]
  if (!first || !last) return
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

/** One sample/synthetic caution in the detail. Real warehouse data draws nothing. */
function SourceOnce({ source, synthetic, label }: { source: string; synthetic: boolean; label: string }) {
  const note = unrealNote(source, synthetic, label)
  if (!note) return null
  const kind = source === 'sample' || /样例/.test(label) ? 'sample' : 'synthetic'
  return <DataSourceBanner kind={kind} text={note} />
}

/**
 * Render one station: totals, every assessment item, and the run notes.
 * Numbers with a trace open the 计算过程 sidebar. Esc or 关闭 closes the panel.
 */
export function StationDetail({ station, rules, runId, source, synthetic, label, overlay, openTrace, onClose }: {
  station: ResultStation
  rules: readonly ResultRule[]
  runId: string
  source: string
  synthetic: boolean
  label: string
  /** Viewport under 1200px: dialog drawer, focus trapped. */
  overlay: boolean
  openTrace: WorkbenchInjected['openTrace']
  onClose: () => void
}) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const titleId = `results-detail-${station.id}`
  const gradeTrace = station.gradeTrace
  const region = regionText(station)

  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onCloseRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [station.id])

  return (
    <>
    {overlay ? (
      <button
        type="button"
        className={css.backdrop}
        aria-label="关闭站点详情"
        aria-hidden="true"
        tabIndex={-1}
        onMouseDown={event => { event.preventDefault() }}
        onClick={onClose}
      />
    ) : null}
    <aside
      className={css.detail}
      role={overlay ? 'dialog' : 'complementary'}
      aria-labelledby={titleId}
      {...(overlay ? { 'aria-modal': true as const } : {})}
      onKeyDown={overlay ? trapTab : undefined}
    >
      <div className={css.detailHead}>
        <div className={css.detailTitle}>
          <h2 id={titleId}>{station.name}</h2>
          <IdText value={station.id} label={station.name} />
        </div>
        <Button ref={closeRef} size="sm" aria-label="关闭站点详情" onClick={onClose}>关闭</Button>
      </div>
      <div className={css.detailBody}>
        <SourceOnce source={source} synthetic={synthetic} label={label} />
        <div className={css.detailStats}>
          <GradeTag
            grade={station.grade}
            {...(gradeTrace ? { onOpen: () => { openTrace({ runId, traceId: gradeTrace }) } } : {})}
          />
          <div className={css.detailTotal}>
            <span className={css.statLabel}>总分</span>
            <TraceNum text={formatScore(station.total)} trace={station.totalTrace} runId={runId} label="总分" openTrace={openTrace} />
          </div>
          <p className={css.detailMeta}>区域排名 {station.rank ?? '—'} · {region || '—'}</p>
          <p className={css.detailMeta}>
            奖金 <TraceNum text={formatMoney(station.bonus)} trace={station.payoutTrace} runId={runId} label="奖金" openTrace={openTrace} />
            <span aria-hidden> · </span>
            扣罚 <TraceNum text={formatPenalty(station.penalty)} trace={station.payoutTrace} runId={runId} label="扣罚" openTrace={openTrace} />
          </p>
        </div>
        <LossAnalysis runId={runId} stationId={station.id} openTrace={openTrace} />
        <ImproveSim key={station.id} runId={runId} stationId={station.id} rules={rules} openTrace={openTrace} />
        <h3 className={css.blockTitle}>考核项</h3>
        <ul className={css.items}>
          {rules.map(rule => {
            const item = station.items[rule.id]
            const trace = item?.trace ?? null
            const missing = item?.missing ?? null
            const exempt = item?.exempt === true
            return (
              <li key={rule.id}>
                <div className={css.itemHead}>
                  <span className={css.itemName}>{rule.name}</span>
                  <span className={css.itemMeta}>{rule.kind === 'weight' ? `权重 ${rule.weight ?? '—'}` : '调分项'}</span>
                </div>
                <div className={css.itemNums}>
                  <span>指标值 <TraceNum text={formatMetric(item?.metric ?? null, rule.unit ?? null)} trace={trace} runId={runId} label={`${rule.name}指标值`} openTrace={openTrace} /></span>
                  <span className={css.scoreLine}>
                    得分 <TraceNum text={exempt ? '免考' : formatScore(item?.score ?? null)} trace={trace} runId={runId} label={`${rule.name}得分`} openTrace={openTrace} />
                    <span className={css.bar} aria-hidden><span style={{ width: `${barPercent(exempt ? null : item?.score ?? null, 100)}%` }} /></span>
                  </span>
                </div>
                {exempt && missing ? <p className={css.exemptNote}>{missing}</p> : null}
                {!exempt && missing ? <p className={css.missing}>{missing}</p> : null}
              </li>
            )
          })}
        </ul>
        <h3 className={css.blockTitle}>说明</h3>
        {station.notes.length === 0 ? <p className={css.muted}>没有额外说明。</p> : (
          <ul className={css.notes}>
            {station.notes.map((note, index) => <li key={`${index}-${note}`}>{note}</li>)}
          </ul>
        )}
      </div>
    </aside>
    </>
  )
}
