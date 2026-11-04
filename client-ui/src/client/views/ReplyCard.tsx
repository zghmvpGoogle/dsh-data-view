/**
 * The `render` call's four-part reply (design doc §10.1): conclusion with key
 * numbers, evidence components, assumptions and definitions, doubts and risks.
 * The order is fixed so the analyst always finds each part in the same place.
 * By default it shows the conclusion, one evidence component at a time (tabs) and one line for the
 * assumptions and risks; the rest opens on demand (docs/ui-guidelines.md 4.10).
 */
import { Fragment, useId, useMemo, useState } from 'react'
import { Button, IconCheckOutlineRegular, IconInfoOutlineRegular, IconWarningTriangleOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AssumptionItem, DsaComponent, NumberTag, RenderMeta, RiskItem } from '@dsa/fixtures'
import { Badge, Collapsible, DisclosureRow, IdText, InfoTip, Notice } from '../library/common/ui.tsx'
import { SubTabs } from '../library/common/primitives.tsx'
import type { DecisionEntry } from '../library/data/hooks.ts'
import type { CardContext } from '../contract.ts'
import { Evidence } from '../parts/Evidence.tsx'
import { DecisionList } from '../parts/DecisionList.tsx'
import { useSchemeContext } from '../parts/lookups.ts'
import { ReadableText } from '../parts/ReadableText.tsx'
import { TaggedValue } from '../parts/TaggedValue.tsx'
import {
  assumptionBody, assumptionKeys, assumptionUrgent, clipChars, humanizeClauses, mappedName, splitRunIds,
} from '../parts/readable.ts'
import { replyOrigin } from './card-origin.ts'
import { evidenceTabLabels, topRisk } from './compact.ts'
import css from './Cards.module.css'

/** Evidence types the reply draws; the others are carried for other views. */
const DRAWN: ReadonlySet<DsaComponent['type']> = new Set(['table', 'trend', 'bars', 'distribution', 'tree'])

/** Order of the tag explanations in the footer tip. */
const TAG_ORDER: readonly NumberTag[] = ['computed', 'quoted', 'temporary', 'sampled', 'inferred', 'assumed']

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
  // Keys may be Chinese (`{总分}`); a brace pair that is not a number key stays as text.
  const parts = useMemo(() => meta.conclusion.text.split(/(\{[^{}\s]+\})/u), [meta.conclusion.text])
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
  const evidence = useMemo(() => meta.evidence.filter(component => DRAWN.has(component.type)), [meta.evidence])
  const scheme = useSchemeContext(meta.scheme || null)
  const known = useMemo(() => [...scheme.decisions.keys()], [scheme.decisions])
  const batch = splitRunIds(meta.batch)
  const isDone = (item: AssumptionItem): boolean => item.confirmed || confirmed.includes(item.text)
  // A mapping waiting for the analyst stays in view with its button; the rest of the assumptions fold.
  const toConfirm = meta.assumptions.filter(item => item.kind === 'mapping' && !item.confirmed)
  const folded = meta.assumptions.filter(item => !toConfirm.includes(item))
  const pending = folded.filter(item => assumptionUrgent(item, isDone(item), assumptionKeys(item.text, known))).length
  const lead = topRisk(meta.risks)
  const origin = replyOrigin(meta)
  const row = (item: AssumptionItem) => (
    <AssumptionRow item={item} known={known} lookup={scheme.decisions} done={isDone(item)} t={t} onConfirm={onConfirm} />
  )
  const legend = TAG_ORDER.filter(tag => tagsInUse.has(tag)).map(tag => `${t(`tag.${tag}` as const)}：${t(`tag.${tag}.hint` as const)}`).join('；')
  const tip = [
    batch.text ? `${t('reply.batch')} ${batch.text}` : '',
    batch.ids.length ? `运行 ${batch.ids.join('、')}` : '',
    legend ? `带下划线的数字可以点开看计算过程。${legend}` : '',
  ].filter(Boolean).join('。')
  return (
    <article className={css.reply}>
      {origin.partial ? <Notice text={origin.partial} action={{ label: t('result.fillMappings'), onClick: () => { context.openLibrary('measures') } }} /> : null}
      <section className={css.section} aria-label={t('reply.conclusion')}>
        <p className={css.conclusion}>
          {parts.map((part, index) => {
            const key = /^\{([^{}\s]+)\}$/u.exec(part)?.[1]
            const value = key === undefined ? undefined : meta.conclusion.numbers[key]
            if (value === undefined) return <Fragment key={index}>{part}</Fragment>
            return <TaggedValue key={index} value={value} traces={meta.traces} openTrace={context.openTrace} t={t} emphasis />
          })}
        </p>
      </section>

      {evidence.length > 0 ? <EvidenceTabs evidence={evidence} context={context} /> : null}

      {toConfirm.length > 0 ? (
        <section className={css.section} aria-label={t('reply.kind.mapping')}>
          <div className={css.list}>{toConfirm.map((item, index) => <Fragment key={index}>{row(item)}</Fragment>)}</div>
        </section>
      ) : null}

      {folded.length > 0 || meta.risks.length > 0 ? (
        <DisclosureRow
          lead={lead ? <RiskLead risk={lead} names={scheme.names} /> : undefined}
          items={[
            {
              id: 'assumptions',
              label: `${t('reply.assumptions')} ${folded.length} 条${pending ? `，${pending} 条待确认` : ''}`,
              openLabel: `收起${t('reply.assumptions')}`,
              content: folded.length ? <div className={css.list}>{folded.map((item, index) => <Fragment key={index}>{row(item)}</Fragment>)}</div> : null,
            },
            {
              id: 'risks',
              label: `${t('reply.risks')} ${meta.risks.length} 条`,
              openLabel: `收起${t('reply.risks')}`,
              content: meta.risks.length ? <div className={css.list}>{meta.risks.map((risk, index) => <RiskRow key={index} risk={risk} names={scheme.names} />)}</div> : null,
            },
          ]}
        />
      ) : null}

      <footer className={css.replyFooter}>
        <span className={css.replyMeta}>
          <span>{t('reply.scheme')} {meta.scheme}</span>
          {origin.fetched ? <span data-fetched>{origin.fetched}</span> : null}
          <InfoTip label="数据批次和数字说明" text={tip} />
        </span>
      </footer>
    </article>
  )
}

/** One evidence component at a time: tabs when there are several, the component alone otherwise. */
function EvidenceTabs({ evidence, context }: { evidence: readonly DsaComponent[]; context: CardContext }) {
  const [active, setActive] = useState('0')
  const panel = useId()
  const labels = useMemo(() => evidenceTabLabels(evidence.map(component => ('title' in component ? component.title : ''))), [evidence])
  if (evidence.length === 1) return <Evidence component={evidence[0] as DsaComponent} context={context} />
  const index = Math.min(Number(active), evidence.length - 1)
  return (
    <section className={css.evidenceTabs} aria-label={context.t('reply.evidence')}>
      <SubTabs label={context.t('reply.evidence')} panelId={panel} tabs={labels.map((label, at) => ({ value: String(at), label }))} value={String(index)} onPick={setActive} />
      <div id={panel} role="tabpanel" aria-labelledby={`${panel}-tab-${index}`}>
        <Evidence key={index} component={evidence[index] as DsaComponent} context={context} bare />
      </div>
    </section>
  )
}

/** The risk the folded row leads with: icon and title, the detail in a tip. */
function RiskLead({ risk, names }: { risk: RiskItem; names: ReadonlyMap<string, string> }) {
  return (
    <span className={css.riskLead} data-level={risk.level}>
      <span className={css.riskIcon}>{risk.level === 'info' ? <IconInfoOutlineRegular size={14} /> : <IconWarningTriangleOutlineRegular size={14} />}</span>
      <ReadableText text={risk.title} names={names} />
    </span>
  )
}

function AssumptionRow({ item, known, lookup, done, t, onConfirm }: {
  item: AssumptionItem
  known: readonly string[]
  lookup: ReadonlyMap<string, DecisionEntry>
  done: boolean
  t: CardContext['t']
  onConfirm: (mapping: string) => void
}) {
  const keys = assumptionKeys(item.text, known)
  const urgent = assumptionUrgent(item, done, keys)
  const body = assumptionBody(item.text, keys)
  return (
    <div className={css.assumption} {...(urgent ? { 'data-urgent': '' } : {})}>
      <span className={css.assumptionHead}>
        {keys.length > 0 ? <DecisionList keys={keys} lookup={lookup} /> : <Badge tone="neutral">{t(`reply.kind.${item.kind}` as const)}</Badge>}
      </span>
      {body ? <Expandable text={body} /> : null}
      {item.kind === 'mapping' ? (
        done && !item.confirmed
          ? <span className={css.confirmedNote}><IconCheckOutlineRegular size={14} />{t('reply.confirmedNow')}</span>
          : done ? null : (
            <Button variant="outline" size="sm" className={css.smallButton} onClick={() => { onConfirm(item.text) }}>{t('reply.confirm')}</Button>
          )
      ) : null}
    </div>
  )
}

function Expandable({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const full = text.trim()
  const short = clipChars(full, 40)
  const long = short !== full
  return (
    <p className={css.assumptionText}>
      <span title={full}>{open || !long ? full : short}</span>
      {long ? (
        <button type="button" className={css.inlineButton} aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
          {open ? '收起' : '展开'}
        </button>
      ) : null}
    </p>
  )
}

function RiskRow({ risk, names }: { risk: RiskItem; names: ReadonlyMap<string, string> }) {
  return (
    <div className={css.risk} data-level={risk.level}>
      <span className={css.riskIcon}>{risk.level === 'info' ? <IconInfoOutlineRegular size={16} /> : <IconWarningTriangleOutlineRegular size={16} />}</span>
      <span className={css.riskBody}>
        <span className={css.riskTitle}><RiskText text={risk.title} names={names} /></span>
        <div className={css.riskDetail}><RiskText text={risk.detail} names={names} /></div>
      </span>
    </div>
  )
}

function RiskText({ text, names }: { text: string; names: ReadonlyMap<string, string> }) {
  const clauses = humanizeClauses(text, names)
  if (!clauses) return <ReadableText text={text} names={names} />
  return (
    <Collapsible
      items={clauses}
      render={clause => {
        const label = mappedName(clause.id, names)
        return (
          <p className={css.clauseLine}>
            {label ? <span>{label}</span> : <span className={css.clauseId}><IdText value={clause.id} /></span>}
            {clause.detail ? <span>：{clause.detail}</span> : null}
          </p>
        )
      }}
    />
  )
}

