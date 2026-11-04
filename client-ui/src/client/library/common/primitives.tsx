/** Small shared pieces of the library views. */
import { formatNumber } from '@dsa/fixtures'
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Tag } from '../../parts/Tag.tsx'
import type { Provenance } from '../data/index.ts'
import { arrowKeys } from './keys.ts'
import css from './common.module.css'

/**
 * Mark an object or issue decided provisionally by the assistant, naming each decision.
 * @param props.provenance - the provenance of the object.
 * @param props.compact - show only the tag, keys in its tooltip.
 * @returns the marker, or nothing when the object has none.
 */
export function ProvisionalMark({ provenance, compact }: { provenance: Provenance; compact?: boolean }) {
  if (!provenance.provisional) return null
  const keys = provenance.decisionKeys
  return (
    <span className={css.keys} title={keys.length ? `代确认决策：${keys.join('、')}` : '代确认（暂定口径）'}>
      <Tag tone="warning">代确认</Tag>
      {compact ? null : keys.map(key => <code key={key} className={css.key}>{key}</code>)}
    </span>
  )
}

/**
 * Confidence meter; the vertical mark of the wide form is the 0.7 threshold.
 * @param props.value - confidence in [0, 1].
 * @param props.wide - the larger form with the threshold mark.
 * @returns the bar.
 */
export function ConfBar({ value, wide }: { value: number; wide?: boolean }) {
  const level = value < 0.5 ? css.confBad : value < 0.7 ? css.confLow : undefined
  return (
    <span className={clsx(css.conf, wide && css.confWide)} title={`置信度 ${value}`} aria-hidden>
      <span className={clsx(css.confFill, level)} style={{ width: `${Math.round(value * 100)}%` }} />
      {wide ? <span className={css.confMark} /> : null}
    </span>
  )
}

/**
 * A group of filter chips.
 * @param props.options - value, label pairs.
 * @param props.value - the active value.
 * @param props.onPick - called with the picked value.
 * @returns the chip row.
 */
export function Chips<T extends string>({ options, value, onPick, label }: { options: { value: T; label: string }[]; value: T; onPick: (value: T) => void; label: string }) {
  return (
    <div className={css.chips} role="group" aria-label={label} onKeyDown={arrowKeys}>
      {options.map(option => (
        <button key={option.value} type="button" aria-pressed={value === option.value} className={clsx(css.chip, value === option.value && css.chipActive)} onClick={() => { onPick(option.value) }}>
          {option.label}
        </button>
      ))}
    </div>
  )
}

/**
 * A row of sub-tabs.
 * @param props.tabs - value, label pairs.
 * @param props.value - the active value.
 * @param props.onPick - called with the picked value.
 * @param props.panelId - id of the panel the tabs control; each tab gets the id `<panelId>-tab-<value>`.
 * @returns the tab row.
 */
export function SubTabs<T extends string>({ tabs, value, onPick, label, panelId }: { tabs: { value: T; label: string }[]; value: T; onPick: (value: T) => void; label: string; panelId?: string | undefined }) {
  return (
    <div className={css.subTabs} role="tablist" aria-label={label} onKeyDown={event => { arrowKeys(event, '[role=tab]') }}>
      {tabs.map(tab => (
        <button key={tab.value} id={panelId ? `${panelId}-tab-${tab.value}` : undefined} aria-controls={panelId} type="button" role="tab" tabIndex={value === tab.value ? 0 : -1} aria-selected={value === tab.value} className={clsx(css.subTab, value === tab.value && css.subTabActive)} onClick={() => { onPick(tab.value) }}>
          {tab.label}
        </button>
      ))}
    </div>
  )
}

/** A bordered panel. */
export function Panel({ title, children, className }: { title?: string; children: ReactNode; className?: string | undefined }) {
  return (
    <section className={clsx(css.panel, className)}>
      {title ? <h2 className={css.panelTitle}>{title}</h2> : null}
      {children}
    </section>
  )
}

/** Format a confidence value to two decimals. */
export function formatConf(value: number): string {
  return formatNumber(value, 2)
}
