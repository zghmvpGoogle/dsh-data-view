/** Right-hand station panel. Below 1200px it is a drawer over the table. */
import { useEffect, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchInjected } from '../../contract.ts'
import type { ResultRule, ResultStation } from '../../remote.ts'
import { DataSourceBanner, IdText } from '../common/ui.tsx'
import { cellLabel, detailView, type Cell } from './derive.ts'
import { ImproveSim } from './ImproveSim.tsx'
import { LossAnalysis } from './LossAnalysis.tsx'
import { provenanceOfRun, unrealText } from '../../parts/provenance.ts'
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
  const provenance = provenanceOfRun({ source, synthetic, label })
  const note = unrealText(provenance)
  if (!note) return null
  return <DataSourceBanner kind={provenance.kind} text={note} />
}

/** Bonus or penalty: a computed amount opens its trace; a missing one is “—” with the reason as its name. */
function Money({ cell, trace, runId, label, openTrace }: {
  cell: Cell
  trace: string | null
  runId: string
  label: string
  openTrace: WorkbenchInjected['openTrace']
}) {
  if (cell.reason) return <span className={css.muted} title={cell.reason} aria-label={`${label}${cellLabel(cell)}`}>{cell.text}</span>
  return <TraceNum text={cell.text} trace={trace} runId={runId} label={label} openTrace={openTrace} />
}

/**
 * Render one station: totals once, the item rows (失分分析, metric value included), and notes not said elsewhere.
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
  const view = detailView(station, rules)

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
            <TraceNum text={view.total.text} trace={station.totalTrace} runId={runId} label="总分" openTrace={openTrace} />
          </div>
          {view.totalReason ? <p className={css.missing}>{view.totalReason}</p> : null}
          <p className={css.detailMeta}>{view.rankLine}</p>
          <p className={css.detailMeta}>
            奖金 <Money cell={view.bonus} trace={station.payoutTrace} runId={runId} label="奖金" openTrace={openTrace} />
            <span aria-hidden> · </span>
            扣罚 <Money cell={view.penalty} trace={station.payoutTrace} runId={runId} label="扣罚" openTrace={openTrace} />
          </p>
        </div>
        <LossAnalysis runId={runId} stationId={station.id} station={station} rules={rules} openTrace={openTrace} />
        {view.simBlocked ? (
          <section aria-label="改善模拟">
            <h3 className={css.blockTitle}>改善模拟</h3>
            <p className={css.muted}>{view.simBlocked}</p>
          </section>
        ) : <ImproveSim key={station.id} runId={runId} stationId={station.id} rules={rules} openTrace={openTrace} />}
        <h3 className={css.blockTitle}>说明</h3>
        {view.notes.length === 0 ? <p className={css.muted}>没有额外说明。</p> : (
          <ul className={css.notes}>
            {view.notes.map((note, index) => <li key={`${index}-${note}`}>{note}</li>)}
          </ul>
        )}
      </div>
    </aside>
    </>
  )
}
