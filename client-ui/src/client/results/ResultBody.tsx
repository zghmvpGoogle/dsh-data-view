/**
 * One result, drawn from its ResultView (docs/board-redesign-plan.md §4.1 items 4–8): conclusion, stat strip, view
 * switch, the view, and one line for assumptions and risks. Shared by the 结果 tab and the board widgets.
 */
import { Fragment, useId, useMemo, useState, type CSSProperties } from 'react'
import type { DsaMeta } from '@dsa/fixtures'
import type { CardContext } from '../contract.ts'
import { DisclosureRow } from '../library/common/ui.tsx'
import { SubTabs } from '../library/common/primitives.tsx'
import { Evidence } from '../parts/Evidence.tsx'
import { TaggedValue } from '../parts/TaggedValue.tsx'
import { ReconcileCard } from '../views/ReconcileCard.tsx'
import type { RankedBars, ResultView } from './adapters.ts'
import css from './ResultBody.module.css'

/**
 * Render a result.
 * @param props.view - what to show.
 * @param props.meta - the card meta the view came from (the reconcile card draws itself).
 * @param props.context - copy, traces, navigation.
 * @param props.fold - table rows before 展开.
 * @param props.note - one line under the conclusion (a rerun's note).
 * @param props.initialView - view id to start on (a board widget remembers it).
 * @param props.onView - called when the reader picks another view.
 */
export function ResultBody({ view, meta, context, fold = 20, note, initialView, onView }: {
  view: ResultView
  meta: DsaMeta
  context: CardContext
  fold?: number
  note?: string | undefined
  initialView?: string | undefined
  onView?: ((id: string) => void) | undefined
}) {
  const { t } = context
  const [active, setActive] = useState(initialView && view.views.some(item => item.id === initialView) ? initialView : (view.views[0]?.id ?? ''))
  const pickView = (id: string) => {
    setActive(id)
    onView?.(id)
  }
  const panel = useId()
  const current = view.views.find(item => item.id === active) ?? view.views[0]
  const parts = useMemo(() => (view.conclusion ? view.conclusion.text.split(/(\{[^{}\s]+\})/u) : []), [view.conclusion])
  const traced: CardContext = { ...context, traces: view.traces }

  // the rerun note too: without it 按原条件重算 on a reconciliation said nothing at all
  if (meta.kind === 'dsa/reconcile') {
    return (
      <div className={css.body}>
        {note ? <p className={css.note} role="status">{note}</p> : null}
        <ReconcileCard meta={meta} context={traced} />
      </div>
    )
  }

  return (
    <div className={css.body}>
      {view.conclusion ? (
        <p className={css.conclusion}>
          {parts.map((part, index) => {
            const key = /^\{([^{}\s]+)\}$/u.exec(part)?.[1]
            const value = key === undefined ? undefined : view.conclusion?.numbers[key]
            if (value === undefined) return <Fragment key={index}>{part}</Fragment>
            return <TaggedValue key={index} value={value} traces={view.traces} openTrace={context.openTrace} t={t} emphasis />
          })}
        </p>
      ) : null}
      {note ? <p className={css.note} role="status">{note}</p> : null}

      {view.stats.length > 0 ? (
        <dl className={css.stats}>
          {view.stats.map(stat => (
            <div key={stat.label} className={css.stat}>
              <dt className={css.statLabel}>{stat.label}</dt>
              <dd className={css.statValue}>
                {typeof stat.value === 'string' ? stat.value : <TaggedValue value={stat.value} traces={view.traces} openTrace={context.openTrace} t={t} />}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {view.views.length > 1 ? (
        <SubTabs label={t('result.views')} panelId={panel} tabs={view.views.map(item => ({ value: item.id, label: item.label }))} value={current?.id ?? ''} onPick={pickView} />
      ) : null}
      {current ? (
        <div id={view.views.length > 1 ? panel : undefined} role={view.views.length > 1 ? 'tabpanel' : undefined} aria-labelledby={view.views.length > 1 ? `${panel}-tab-${current.id}` : undefined} className={css.view}>
          {current.component.type === 'ranked'
            ? <Ranked bars={current.component} context={traced} />
            : <Evidence key={current.id} component={current.component} context={traced} bare={view.views.length > 1} fold={fold} />}
        </div>
      ) : null}

      {view.assumptions.length > 0 || view.risks.length > 0 ? (
        <DisclosureRow
          items={[
            ...(view.assumptions.length ? [{
              id: 'assumptions',
              label: t('result.assumptions', { count: String(view.assumptions.length) }),
              content: <ul className={css.list}>{view.assumptions.map((item, index) => <li key={index}>{item.text}</li>)}</ul>,
            }] : []),
            ...(view.risks.length ? [{
              id: 'risks',
              label: t('result.risks', { count: String(view.risks.length) }),
              content: <ul className={css.list}>{view.risks.map((risk, index) => <li key={index}><strong>{risk.title}</strong>{risk.detail ? `：${risk.detail}` : ''}</li>)}</ul>,
            }] : []),
          ]}
        />
      ) : null}
    </div>
  )
}

/** Ranked bars: one numeric column, bars from zero, sorted as the table was. Values open their traces. */
function Ranked({ bars, context }: { bars: RankedBars; context: CardContext }) {
  const values = bars.rows.map(row => row.value.v).filter(v => Number.isFinite(v))
  const hi = Math.max(0, ...values), lo = Math.min(0, ...values)
  const span = hi - lo || 1
  return (
    <figure className={css.ranked} aria-label={`${bars.title}，${bars.valueLabel}`}>
      <figcaption className={css.rankedCaption}>{bars.valueLabel}{bars.unit ? `（${bars.unit}）` : ''}</figcaption>
      {bars.rows.map((row, index) => (
        <div key={`${row.label}-${index}`} className={css.rankedRow}>
          <span className={css.rankedLabel} title={row.label}>{row.label}</span>
          <span className={css.rankedTrack}>
            <span className={css.rankedFill} style={{ '--dsa-from': `${((Math.min(row.value.v, 0) - lo) / span) * 100}%`, '--dsa-w': `${(Math.abs(row.value.v) / span) * 100}%` } as CSSProperties} />
          </span>
          <span className={css.rankedValue}><TaggedValue value={row.value} traces={context.traces} openTrace={context.openTrace} t={context.t} /></span>
        </div>
      ))}
    </figure>
  )
}
