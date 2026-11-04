/**
 * Keyed `tool.call.toolview` occupant for every analysis tool. Running calls
 * show one compact row; settled calls render their card: the four-part reply,
 * the health card, the import card, the diff card, and the export card stay
 * open in the transcript, while lookup and compute steps are disclosure rows.
 */
import { formatRatio } from '@dsa/fixtures'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { IconBranchOutlineRegular, IconChecklistOutlineRegular, IconChevronDownOutlineRegular, IconCodeOutlineRegular, IconCompareSplitOutlineRegular, IconDataOutlineRegular, IconDatabaseOutlineRegular, IconDeliverDocRegular, IconDownloadOutlineRegular, IconEditOutlineRegular, IconGaugeOutlineRegular, IconRightUpOutlineRegular, IconLinkOutlineRegular, IconSearchOutlineRegular, IconSparkleRegular, TextShimmer } from '@deepseek-ai/dsh-client-ui-primitives'
import { Badge } from '../library/common/ui.tsx'
import type { DsaMeta } from '@dsa/fixtures'
import type { CardContext, DsaToolProps } from '../contract.ts'
import { readMeta } from '../contract.ts'
import type { DsaKey } from '../locales.ts'
import { DiffCard, ExportCard, HealthCard, ImportCard, StepBody } from './OtherCards.tsx'
import { ProposalCard, statusLabel } from '../proposals/ProposalCard.tsx'
import { ReconcileCard } from './ReconcileCard.tsx'
import { ReplyCard } from './ReplyCard.tsx'
import { provenanceOfMeta, provenanceView } from '../parts/provenance.ts'
import { summaryWithoutSource } from '../parts/readable.ts'
import { ELAPSED_AFTER_MS } from '../parts/elapsed.ts'
import { useElapsed } from '../parts/use-elapsed.ts'
import css from './ToolView.module.css'

/** Analysis tool names this view claims, in design doc §3.2 order. */
export const DSA_TOOLS = [
  'scheme_import', 'scheme_diff', 'metric_search', 'metric_get', 'metric_lineage', 'metric_update', 'catalog_list',
  'catalog_describe', 'data_profile', 'mapping_propose', 'mapping_save', 'metric_compute', 'metric_query', 'score_compute', 'station_rank', 'grade_distribution', 'sql_query', 'render', 'answer', 'export_excel',
  'decision_get', 'decision_propose', 'decision_apply', 'reconcile',
] as const

const ICONS: Readonly<Record<string, (props: { size?: number }) => ReactNode>> = {
  scheme_import: IconDeliverDocRegular,
  scheme_diff: IconCompareSplitOutlineRegular,
  metric_search: IconSearchOutlineRegular,
  metric_get: IconGaugeOutlineRegular,
  metric_lineage: IconBranchOutlineRegular,
  metric_update: IconEditOutlineRegular,
  catalog_list: IconDatabaseOutlineRegular,
  catalog_describe: IconDatabaseOutlineRegular,
  data_profile: IconChecklistOutlineRegular,
  mapping_propose: IconLinkOutlineRegular,
  mapping_save: IconLinkOutlineRegular,
  metric_compute: IconDataOutlineRegular,
  metric_query: IconDataOutlineRegular,
  station_rank: IconGaugeOutlineRegular,
  grade_distribution: IconGaugeOutlineRegular,
  score_compute: IconGaugeOutlineRegular,
  sql_query: IconCodeOutlineRegular,
  render: IconSparkleRegular,
  answer: IconSparkleRegular,
  export_excel: IconDownloadOutlineRegular,
  decision_get: IconSearchOutlineRegular,
  decision_propose: IconEditOutlineRegular,
  decision_apply: IconChecklistOutlineRegular,
  reconcile: IconCompareSplitOutlineRegular,
}

function titleKey(tool: string): DsaKey {
  return (DSA_TOOLS as readonly string[]).includes(tool) ? `tool.${tool as typeof DSA_TOOLS[number]}` : 'tool.render'
}

/**
 * Render one analysis tool call.
 * @param props - keyed toolview owner data, copy, store, and workbench navigation.
 * @returns the call's row or card.
 */
/** The snapshot ref a result card carries (render, step, reconcile), or undefined. */
export function resultRefOf(meta: DsaMeta | undefined): string | undefined {
  if (!meta || !('resultRef' in meta)) return undefined
  return typeof meta.resultRef === 'string' && meta.resultRef ? meta.resultRef : undefined
}

export function DsaToolView(props: DsaToolProps) {
  const { t, toolName, openTrace, openLibrary, openResult, noteResult, sessionId } = props
  const Icon = ICONS[toolName] ?? IconDataOutlineRegular
  const title = t(titleKey(toolName))
  const settled = props.phase === 'result'
  const meta = props.phase === 'result' ? readMeta(props.block) : undefined
  const failed = props.phase === 'result' && props.block.isError
  // A call this page watched run went through a running phase in this view; a history card mounts settled (§4.3).
  const watched = useRef(props.phase !== 'result')
  if (props.phase !== 'result') watched.current = true
  const ref = resultRefOf(meta)
  useEffect(() => {
    if (!settled || failed || !ref || !sessionId) return
    noteResult(sessionId, ref, watched.current)
  }, [settled, failed, ref, sessionId, noteResult])
  const confirmed = props.useStore(state => state.confirmedMappings)
  // F4.3: a step still running after 2 s says how long it has run
  const elapsed = useElapsed(props.phase !== 'result')
  const waited = props.phase !== 'result' && elapsed >= ELAPSED_AFTER_MS ? t('tool.elapsed', { seconds: String(Math.floor(elapsed / 1000)) }) : null
  const context: CardContext | undefined = useMemo(() => meta === undefined ? undefined : ({
    t, openTrace, openLibrary, openResult, ...(sessionId !== undefined ? { sessionId } : {}), traces: 'traces' in meta ? meta.traces : {},
  }), [meta, t, openTrace, openLibrary, openResult, sessionId])

  if (!settled || meta === undefined || context === undefined || failed) {
    const status = props.phase === 'preparing' ? t('tool.preparing') : !settled ? (waited ? `${t('tool.running')} · ${waited}` : t('tool.running')) : failed ? t('tool.failed') : ''
    return (
      <div className={css.row} data-state={failed ? 'error' : settled ? 'ok' : 'running'}>
        <span className={css.leading}><Icon size={14} /></span>
        <TextShimmer active={!settled}>
          <span className={css.title}><TextShimmer>{title}</TextShimmer></span>
          {status !== '' ? <><span className={css.separator} data-shimmer-decoration aria-hidden /><span className={css.summary}><TextShimmer>{status}</TextShimmer></span></> : null}
        </TextShimmer>
      </div>
    )
  }

  const summary = summaryOf(meta)
  const aside = ref && sessionId ? <OpenRight label={t('result.openHere')} onOpen={() => { openResult(sessionId, ref) }} /> : null
  if (meta.kind === 'dsa/step') return <StepRow icon={<Icon size={14} />} title={title} meta={meta} context={context} aside={aside} />
  return (
    <DisclosureCard icon={<Icon size={14} />} title={title} summary={summary} aside={aside}>
      <ResultCard meta={meta} context={context} confirmed={confirmed} onConfirm={props.actions.confirmMapping} />
    </DisclosureCard>
  )
}

/**
 * One-line summary of a card meta for its Tool row.
 * @param meta - settled card meta.
 * @returns row summary text.
 */
function summaryOf(meta: DsaMeta): string {
  switch (meta.kind) {
    case 'dsa/render': return meta.scheme
    case 'dsa/health': return meta.batch
    case 'dsa/import': return meta.version
    case 'dsa/diff': return `${meta.from} → ${meta.to}`
    case 'dsa/export': return meta.fileName
    case 'dsa/step': return meta.summary
    case 'dsa/proposal': return `${meta.proposal.key} · ${statusLabel(meta.proposal.status)}`
    case 'dsa/reconcile': return `${formatRatio(meta.rate)} · ${meta.agreed} / ${meta.stations}`
    default: return ''
  }
}

/**
 * Render the full card of one Turn-level result.
 * @param props.meta - settled meta.
 * @param props.context - copy, traces, and navigation.
 * @param props.confirmed - mappings confirmed by the analyst.
 * @param props.onConfirm - confirm one mapping.
 * @returns the card, or null for step metas.
 */
export function ResultCard({ meta, context, confirmed, onConfirm }: {
  meta: DsaMeta
  context: CardContext
  confirmed: readonly string[]
  onConfirm: (mapping: string) => void
}) {
  switch (meta.kind) {
    case 'dsa/render': return <ReplyCard meta={meta} context={context} confirmed={confirmed} onConfirm={onConfirm} />
    case 'dsa/health': return <HealthCard meta={meta} context={context} />
    case 'dsa/import': return <ImportCard meta={meta} context={context} />
    case 'dsa/diff': return <DiffCard meta={meta} context={context} />
    case 'dsa/export': return <ExportCard meta={meta} context={context} />
    case 'dsa/reconcile': return <ReconcileCard meta={meta} context={context} />
    case 'dsa/proposal': return <ProposalCard proposal={meta.proposal} {...(context.sessionId !== undefined ? { sessionId: context.sessionId } : {})} />
    default: return null
  }
}

/** Disclosure row whose body is the full card; the Turn tail shows the same card open. */
function DisclosureCard({ icon, title, summary, aside, children }: { icon: ReactNode; title: string; summary: string; aside?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={css.cardWrap}>
      <div className={css.rowLine}>
      <div
        className={css.row}
        data-state="ok"
        data-expandable
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => { setOpen(value => !value) }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          setOpen(value => !value)
        }}
      >
        <span className={css.leading}>
          {open ? <IconChevronDownOutlineRegular className={css.chevron} /> : (
            <>
              <span className={css.iconIdle}>{icon}</span>
              <IconChevronDownOutlineRegular className={`${css.chevron} ${css.chevronHover}`} />
            </>
          )}
        </span>
        <span className={css.title}>{title}</span>
        <span className={css.separator} aria-hidden />
        <span className={css.summary}>{summary}</span>
      </div>
      {aside}
      </div>
      {open ? <div className={css.cardBody}>{children}</div> : null}
    </div>
  )
}

/** Disclosure row for lookup and compute steps. Closed by default: the badge says when a step needs a look (docs/ui-guidelines.md 4.10). */
function StepRow({ icon, title, meta, context, aside }: { icon: ReactNode; title: string; meta: Extract<NonNullable<ReturnType<typeof readMeta>>, { kind: 'dsa/step' }>; context: CardContext; aside?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const summary = summaryWithoutSource(meta.summary, meta.dataSource)
  const provenance = provenanceOfMeta(meta)
  const origin = provenance ? provenanceView(provenance) : null
  return (
    <div className={css.cardWrap}>
      <div className={css.rowLine}>
      <div
        className={css.row}
        data-state="ok"
        data-expandable
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => { setOpen(value => !value) }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          setOpen(value => !value)
        }}
      >
        <span className={css.leading}>
          {open ? <IconChevronDownOutlineRegular className={css.chevron} /> : (
            <>
              <span className={css.iconIdle}>{icon}</span>
              <IconChevronDownOutlineRegular className={`${css.chevron} ${css.chevronHover}`} />
            </>
          )}
        </span>
        <span className={css.title}>{title}</span>
        {summary !== '' ? <span className={css.separator} aria-hidden /> : null}
        {summary !== '' ? <span className={css.summary}>{summary}</span> : null}
        <span className={css.tags}>
          {origin ? <Badge tone={origin.kind === 'warehouse' ? 'neutral' : 'warn'}>{origin.tag}</Badge> : null}
          {origin?.fetched ? <span className={css.summary} data-fetched>{origin.fetched}</span> : null}
          {meta.status === 'assumption' ? <Badge tone="error">{meta.dataSource !== undefined ? '假设' : context.t('tool.needsConfirm')}</Badge> : null}
          {meta.status === 'warning' ? <Badge tone="warn">{context.t('tool.tempLabel')}</Badge> : null}
        </span>
      </div>
      {aside}
      </div>
      {open ? <div className={css.stepWrap}><StepBody meta={meta} context={context} /></div> : null}
    </div>
  )
}

/** Icon button beside a result row: opens the 结果 tab on this result. A sibling of the row, not inside its button. */
export function OpenRight({ label, onOpen }: { label: string; onOpen: () => void }) {
  return (
    <button type="button" className={css.openRight} aria-label={label} title={label} onClick={onOpen}>
      <IconRightUpOutlineRegular size={14} />
    </button>
  )
}
