/** One displayed number with its provenance tag (design doc §10.3). */
import { createContext, useContext } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { NumberTag, TaggedNumber, TraceRecord } from '@dsa/fixtures'
import type { DsaT, TraceTarget } from '../contract.ts'
import css from './TaggedValue.module.css'

/** Every provenance tag in legend order. */
export const TAGS: readonly NumberTag[] = ['computed', 'quoted', 'temporary', 'sampled', 'inferred', 'assumed']

/**
 * Numbers a rerun changed (the 结果 tab after 按原条件重算): tagged number object → its number before, undefined when
 * the place is new. A number found here is marked and its hover says what it was.
 */
export const ChangedNumbers = createContext<ReadonlyMap<object, number | undefined> | null>(null)

/**
 * Format a tagged number's display text.
 * @param value - the tagged number.
 * @returns its display text.
 */
export function displayText(value: TaggedNumber): string {
  return value.text ?? String(value.v)
}

/**
 * Render a tagged number: a colored provenance rule under the digits, the tag
 * name on hover, and — when the number carries a trace — a button that opens
 * its computation in the right Sidebar. A number with `run` and `trace` opens
 * that trace of a stored engine run (fetched from the Host, so it survives a
 * reload); otherwise `trace` is looked up in the traces the result carries.
 * @param props.value - the number and its tag.
 * @param props.traces - traces carried by the enclosing result.
 * @param props.openTrace - opens one trace.
 * @param props.t - workbench copy.
 * @param props.emphasis - render at the conclusion's larger weight.
 * @returns the number element.
 */
export function TaggedValue({ value, traces, openTrace, t, emphasis = false }: {
  value: TaggedNumber
  traces: Readonly<Record<string, TraceRecord>>
  openTrace: (trace: TraceTarget) => void
  t: DsaT
  emphasis?: boolean
}) {
  const trace: TraceTarget | undefined = value.trace === undefined ? undefined : value.run !== undefined ? { runId: value.run, traceId: value.trace } : traces[value.trace]
  const changes = useContext(ChangedNumbers)
  const changed = changes?.has(value) ?? false
  const before = changes?.get(value)
  const was = changed ? ` · ${before === undefined ? t('tag.changedNew') : t('tag.changedFrom', { v: String(Number(before.toPrecision(12))) })}` : ''
  const label = `${t(`tag.${value.tag}` as const)} · ${t(`tag.${value.tag}.hint` as const)}${was}${trace !== undefined ? ` · ${t('tag.openTrace')}` : ''}`
  if (trace === undefined) {
    return (
      <Tooltip label={label} side="top" portal delayMs={250} maxWidth={260}>
        <span className={css.value} data-dsa-tag={value.tag} data-emphasis={emphasis || undefined} data-changed={changed || undefined} tabIndex={0}>{displayText(value)}</span>
      </Tooltip>
    )
  }
  return (
    <Tooltip label={label} side="top" portal delayMs={250} maxWidth={260}>
      <button
        type="button"
        className={css.value}
        data-dsa-tag={value.tag}
        data-emphasis={emphasis || undefined}
        data-changed={changed || undefined}
        data-traceable
        onClick={() => { openTrace(trace) }}
      >
        {displayText(value)}
      </button>
    </Tooltip>
  )
}

/**
 * Render the six-tag legend.
 * @param props.t - workbench copy.
 * @param props.only - restrict the legend to the tags present.
 * @returns the legend row.
 */
export function TagLegend({ t, only }: { t: DsaT; only?: ReadonlySet<NumberTag> }) {
  return (
    <div className={css.legend} aria-label={t('tag.legend')}>
      {TAGS.filter(tag => only === undefined || only.has(tag)).map(tag => (
        <span key={tag} className={css.legendItem} data-dsa-tag={tag}>
          <span className={css.swatch} aria-hidden />
          {t(`tag.${tag}` as const)}
        </span>
      ))}
    </div>
  )
}
