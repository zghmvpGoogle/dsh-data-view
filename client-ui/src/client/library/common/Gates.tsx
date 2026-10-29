/** The release gates as a vertical stepper. The first step that is not done is the current one. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import type { Gate, GateState } from '../data/index.ts'
import { readableGateDetail } from '../overview/source.ts'
import { Badge, type StatusTone } from './ui.tsx'
import css from './Gates.module.css'

interface StepStatus { text: string; tone: StatusTone }

function stepStatus(state: GateState): StepStatus {
  switch (state) {
    case 'done': return { text: '✓ 通过', tone: 'ok' }
    case 'active': return { text: '● 进行中', tone: 'neutral' }
    case 'blocked': return { text: '✕ 未通过', tone: 'error' }
    case 'todo': return { text: '○ 未开始', tone: 'neutral' }
    default: return { text: '○ 未开始', tone: 'neutral' }
  }
}

function stateClass(state: GateState): string | undefined {
  switch (state) {
    case 'done': return css.done
    case 'active': return css.active
    case 'blocked': return css.blocked
    case 'todo': return undefined
    default: return undefined
  }
}

/**
 * Render the release gates.
 * @param props.gates - the gates in order.
 * @param props.extra - optional control under a step, such as the link off 历史对账.
 * @returns the stepper.
 */
export function Gates({ gates, extra }: { gates: Gate[]; extra?: (gate: Gate) => ReactNode }) {
  const current = gates.findIndex(gate => gate.state !== 'done')
  return (
    <ol className={css.steps} aria-label="发布门禁">
      {gates.map((gate, index) => {
        const status = stepStatus(gate.state)
        const stuck = index === current
        const detail = readableGateDetail(gate.detail)
        const action = extra?.(gate)
        return (
          <li key={gate.label} className={clsx(css.step, stateClass(gate.state), stuck && css.current)} {...(stuck ? { 'aria-current': 'step' as const } : {})}>
            <span className={css.index} aria-hidden>{index + 1}</span>
            <div className={css.body}>
              <div className={css.head}>
                <span className={css.name}>{gate.label}</span>
                <span className={css.badges}>
                  <Badge tone={status.tone}>{status.text}</Badge>
                  {stuck ? <Badge tone="warn">当前</Badge> : null}
                </span>
              </div>
              {detail ? <p className={css.detail}>{detail}</p> : null}
              {action ? <div className={css.extra}>{action}</div> : null}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
