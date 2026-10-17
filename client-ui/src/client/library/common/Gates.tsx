/** The seven release gates as a row of capsules. */
import clsx from 'clsx'
import type { Gate } from '../data/index.ts'
import css from './Gates.module.css'

const MARK = { done: '✓', active: '', blocked: '', todo: '' }

/**
 * Render the release gates.
 * @param props.gates - the gates in order.
 * @returns the list.
 */
export function Gates({ gates }: { gates: Gate[] }) {
  return (
    <ol className={css.gates} aria-label="发布门禁">
      {gates.map((gate, n) => (
        <li key={gate.label} className={clsx(css.gate, css[gate.state])}>
          <span className={css.mark} aria-hidden>{MARK[gate.state] || n + 1}</span>
          <span className={css.label}>{gate.label}</span>
          <span className={css.detail}>{gate.detail}</span>
        </li>
      ))}
    </ol>
  )
}
