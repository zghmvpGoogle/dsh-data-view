/**
 * The `render` call's four-part reply (design doc §10.1): conclusion with key
 * numbers, evidence components, assumptions and definitions, doubts and risks.
 * The order is fixed so the analyst always finds each part in the same place.
 */
import { Fragment, useMemo } from 'react'
import { Button, IconCheckOutlineRegular, IconInfoOutlineRegular, IconWarningTriangleOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { Tag } from '../parts/Tag.tsx'
import type { DsaComponent, NumberTag, RenderMeta } from '@dsa/fixtures'
import type { CardContext } from '../contract.ts'
import { Evidence } from '../parts/Evidence.tsx'
import { TagLegend, TaggedValue } from '../parts/TaggedValue.tsx'
import css from './Cards.module.css'

/** Components that take the full reply width; the rest pair up two per row. */
const WIDE: ReadonlySet<DsaComponent['type']> = new Set(['table', 'trend', 'bars'])

/**
 * Lay evidence out in order: wide components alone, consecutive narrow ones in pairs.
 * @param evidence - components in reply order.
 * @returns rows of one wide or up to two narrow components.
 */
function evidenceRows(evidence: readonly DsaComponent[]): DsaComponent[][] {
  const rows: DsaComponent[][] = []
  for (const component of evidence) {
    const last = rows[rows.length - 1]
    if (WIDE.has(component.type)) { rows.push([component]); continue }
    if (last !== undefined && last.length === 1 && !WIDE.has(last[0]?.type ?? 'table')) last.push(component)
    else rows.push([component])
  }
  return rows
}

/**
 * Render the four-part reply.
 * @param props.meta - resolved reply data.
 * @param props.context - copy, traces, and navigation.
 * @param props.confirmed - mapping texts the analyst already confirmed.
 * @param props.onConfirm - confirm one field mapping.
 * @returns the reply card.
 */
export function ReplyCard({ meta, context, confirmed, onConfirm }: {
  meta: RenderMeta
  context: CardContext
  confirmed: readonly string[]
  onConfirm: (mapping: string) => void
}) {
  const { t } = context
  const parts = useMemo(() => meta.conclusion.text.split(/(\{\w+\})/), [meta.conclusion.text])
  const tagsInUse = useMemo(() => {
    const tags = new Set<NumberTag>()
    for (const value of Object.values(meta.conclusion.numbers)) tags.add(value.tag)
    for (const component of meta.evidence) {
      if (component.type === 'table') {
        for (const row of component.rows) for (const cell of Object.values(row)) if (typeof cell === 'object' && 'tag' in cell) tags.add(cell.tag)
      }
      if (component.type === 'trend') for (const series of component.series) tags.add(series.tag)
    }
    if (meta.assumptions.some(item => !item.confirmed)) tags.add('assumed')
    return tags
  }, [meta])
  const rows = useMemo(() => evidenceRows(meta.evidence), [meta.evidence])
  return (
    <article className={css.reply}>
      <section className={css.section} aria-labelledby="dsa-conclusion">
        <h3 id="dsa-conclusion" className={css.sectionTitle}><span className={css.sectionIndex}>1</span>{t('reply.conclusion')}</h3>
        <p className={css.conclusion}>
          {parts.map((part, index) => {
            const key = /^\{(\w+)\}$/.exec(part)?.[1]
            const value = key === undefined ? undefined : meta.conclusion.numbers[key]
            if (value === undefined) return <Fragment key={index}>{part}</Fragment>
            return <TaggedValue key={index} value={value} traces={meta.traces} openTrace={context.openTrace} t={t} emphasis />
          })}
        </p>
      </section>

      <section className={css.section} aria-labelledby="dsa-evidence">
        <h3 id="dsa-evidence" className={css.sectionTitle}><span className={css.sectionIndex}>2</span>{t('reply.evidence')}</h3>
        <div className={css.evidence}>
          {rows.map((row, index) => row.length === 1 && WIDE.has(row[0]?.type ?? 'table')
            ? <Evidence key={index} component={row[0] as DsaComponent} context={context} />
            : (
              <div key={index} className={css.evidenceGrid}>
                {row.map((component, cell) => <Evidence key={cell} component={component} context={context} />)}
              </div>
            ))}
        </div>
      </section>

      <section className={css.section} aria-labelledby="dsa-assumptions">
        <h3 id="dsa-assumptions" className={css.sectionTitle}><span className={css.sectionIndex}>3</span>{t('reply.assumptions')}</h3>
        <ul className={css.list}>
          {meta.assumptions.map(item => {
            const done = item.confirmed || confirmed.includes(item.text)
            return (
              <li key={item.text} className={css.assumption} data-dsa-tag={done ? undefined : 'assumed'}>
                <Tag tone={done ? 'neutral' : 'danger'}>{t(`reply.kind.${item.kind}` as const)}</Tag>
                <span className={css.assumptionText}>{item.text}</span>
                {item.kind === 'mapping' ? (
                  done && !item.confirmed
                    ? <span className={css.confirmedNote}><IconCheckOutlineRegular size={14} />{t('reply.confirmedNow')}</span>
                    : done ? null : (
                      <Button variant="outline" size="sm" className={css.smallButton} onClick={() => { onConfirm(item.text) }}>{t('reply.confirm')}</Button>
                    )
                ) : null}
              </li>
            )
          })}
        </ul>
      </section>

      <section className={css.section} aria-labelledby="dsa-risks">
        <h3 id="dsa-risks" className={css.sectionTitle}><span className={css.sectionIndex}>4</span>{t('reply.risks')}</h3>
        <ul className={css.list}>
          {meta.risks.map(risk => (
            <li key={risk.title} className={css.risk} data-level={risk.level}>
              <span className={css.riskIcon}>{risk.level === 'info' ? <IconInfoOutlineRegular size={16} /> : <IconWarningTriangleOutlineRegular size={16} />}</span>
              <span className={css.riskBody}>
                <span className={css.riskTitle}>{risk.title}</span>
                <span className={css.riskDetail}>{risk.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <footer className={css.replyFooter}>
        <span className={css.replyMeta}>{t('reply.scheme')} {meta.scheme} · {t('reply.batch')} {meta.batch}</span>
        <TagLegend t={t} only={tagsInUse} />
      </footer>
    </article>
  )
}

