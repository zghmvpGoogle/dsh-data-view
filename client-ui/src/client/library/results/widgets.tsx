/** Small pieces shared by the results table and the station detail. */
import clsx from 'clsx'
import type { WorkbenchInjected } from '../../contract.ts'
import { gradeKey, gradeLabel } from './derive.ts'
import { unrealNote } from './whatif-view.ts'
import css from './ResultsView.module.css'

/** Colour chip with the grade name always visible. A trace makes the chip a button. */
export function GradeTag({ grade, onOpen, openLabel }: { grade: string | null; onOpen?: () => void; openLabel?: string }) {
  const text = gradeLabel(grade)
  if (!onOpen) return <span className={css.grade} data-grade={gradeKey(grade)}>{text}</span>
  return (
    <button
      type="button"
      className={clsx(css.grade, css.gradeButton)}
      data-grade={gradeKey(grade)}
      data-traceable
      aria-label={openLabel ?? `评级 ${text}，打开计算过程`}
      onClick={onOpen}
    >
      {text}
    </button>
  )
}

/**
 * A number that opens its trace. Without a trace it is plain text.
 * The dashed underline matches the conversation cards' traceable numbers.
 */
export function TraceNum({ text, trace, runId, label, openTrace }: {
  text: string
  trace: string | null
  runId: string
  label: string
  openTrace: WorkbenchInjected['openTrace']
}) {
  if (!trace) return <span>{text}</span>
  return (
    <button
      type="button"
      className={css.trace}
      data-traceable
      aria-label={`${label} ${text}，打开计算过程`}
      onClick={() => { openTrace({ runId, traceId: trace }) }}
    >
      {text}
    </button>
  )
}

/** Sample or synthetic runs are not a real settlement. Hidden for any other source. */
export function SourceCaution({ source, synthetic, label = '' }: { source: string; synthetic: boolean; label?: string }) {
  const note = unrealNote(source, synthetic, label)
  if (!note) return null
  return <p className={css.caution} role="note">{note}</p>
}

/** A few grey bars. Shown while compute / results are in flight, never a blank view. */
export function Skeleton({ label }: { label: string }) {
  return (
    <div className={css.skeleton} aria-busy="true" aria-label={label}>
      <span className={css.skel} />
      <span className={css.skelMid} />
      <span className={css.skelShort} />
      <span className={css.skel} />
      <span className={clsx(css.skel, css.skelMid)} />
    </div>
  )
}
