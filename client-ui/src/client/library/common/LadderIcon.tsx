/** Status-ladder marks. Always decorative: a text label sits beside the icon. */
import type { ReactNode } from 'react'
import css from './LadderIcon.module.css'

/** `checked` is 已核对原文 (review file key `source-checked`). */
export type LadderIconStep = 'extracted' | 'checked' | 'verified' | 'published'

/**
 * Map a review step onto the icon step. Unknown values draw the hollow circle.
 * @param step - `extracted` | `checked` | `source-checked` | `verified` | `published`.
 * @returns the icon step.
 */
export function ladderIconStep(step: string | undefined): LadderIconStep {
  switch (step) {
    case 'checked':
    case 'source-checked':
      return 'checked'
    case 'verified':
      return 'verified'
    case 'published':
      return 'published'
    default:
      return 'extracted'
  }
}

function mark(step: LadderIconStep): ReactNode {
  switch (step) {
    case 'extracted':
      return <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
    case 'checked':
      return (
        <>
          <path d="M6 1a5 5 0 0 0 0 10Z" fill="currentColor" />
          <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </>
      )
    case 'verified':
      return <circle cx="6" cy="6" r="5" fill="currentColor" />
    case 'published':
      return <path d="M6 1L7.18 4.38L10.76 4.45L7.9 6.62L8.94 10.05L6 8L3.06 10.05L4.1 6.62L1.24 4.45L4.82 4.38Z" fill="currentColor" />
    default:
      return <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
  }
}

/**
 * One ladder mark: hollow circle, left-half circle, filled circle, or star.
 * All four share a 12px box and `currentColor`. The name is always written next to it.
 * @param props.step - which mark to draw.
 * @param props.size - pixel box. Default 12.
 * @returns the decorative icon.
 */
export function LadderIcon({ step, size = 12 }: { step: LadderIconStep; size?: number | undefined }) {
  const box = Number.isFinite(size) && size > 0 ? size : 12
  return (
    <svg className={css.icon} width={box} height={box} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      {mark(step)}
    </svg>
  )
}
