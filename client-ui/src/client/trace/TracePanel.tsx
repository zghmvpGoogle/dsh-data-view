/**
 * Right-Sidebar 计算过程 tab (design doc §9.4, §10.2): formula, intermediate
 * values, parameter sources, SQL, data batch, change-log position, and the
 * scheme text behind one tagged number. The prototype carries the trace in
 * the tab's navigation parameters; a restored tab without parameters shows
 * the empty state.
 */
import type { ReactNode } from 'react'
import { CodeBlock, IconGaugeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { Tag, type TagTone } from '../parts/Tag.tsx'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SidebarRightNavigationParams } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { NumberTag, TraceRecord } from '@dsa/fixtures'
import type { NS } from '../locales.ts'
import css from './TracePanel.module.css'

/** Tab kind and registration id of the computation tab. */
export const TRACE_KIND = 'dsa-trace'
export const TRACE_TYPE_ID = '@dsa/client-ui/trace'

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    /** The computation shown by the 计算过程 tab. */
    'dsa-trace': { trace: TraceRecord }
  }
}

/** Tag tone per provenance tag; violet and orange fall back to the nearest tone. */
const TAG_TONE: Record<NumberTag, TagTone> = { computed: 'success', quoted: 'info', temporary: 'warning', sampled: 'info', inferred: 'warning', assumed: 'danger' }

type TracePanelProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS>

/**
 * Narrow navigation parameters to a trace.
 * @param params - the tab's navigation parameters.
 * @returns the trace, when the tab was opened with one.
 */
function traceOf(params: SidebarRightNavigationParams): TraceRecord | undefined {
  if (params === undefined || !('trace' in params)) return undefined
  return params.trace
}

/**
 * Render the computation behind one tagged number.
 * @param props - tab information and copy.
 * @returns the trace card, or the empty state.
 */
export function TracePanel({ useTabInfo, t }: TracePanelProps) {
  const info = useTabInfo()
  const trace = traceOf(info.tab.navigation.params)
  if (trace === undefined) {
    return <div className={css.empty}><IconGaugeOutlineRegular size={20} /><span>{t('trace.empty')}</span></div>
  }
  return <TraceBody trace={trace} t={t} />
}

/**
 * The trace card itself, shared by the right-column tab and the page drawer.
 * @param props - the trace and copy.
 * @returns the card.
 */
export function TraceBody({ trace, t }: { trace: TraceRecord; t: TracePanelProps['t'] }) {
  return (
    <article className={css.panel} aria-label={trace.title}>
      <header className={css.header}>
        <span className={css.title}>{trace.title}</span>
        <span className={css.result} data-dsa-tag={trace.tag}>{trace.result}</span>
        <span className={css.tags}>
          <Tag tone={TAG_TONE[trace.tag]}>{t(`tag.${trace.tag}` as const)}</Tag>
          <Tag tone="neutral">{trace.path}</Tag>
          <code className={css.id}>{trace.id}</code>
        </span>
      </header>

      <Section title={t('trace.formula')}>
        <div className={css.formula}>{trace.formula}</div>
      </Section>

      <Section title={t('trace.intermediates')}>
        <dl className={css.rows}>
          {trace.intermediates.map(item => <Row key={item.label} label={item.label} value={item.value} />)}
        </dl>
      </Section>

      <Section title={t('trace.params')}>
        <dl className={css.rows}>
          {trace.params.map(item => <Row key={item.label} label={item.label} value={item.value} />)}
          {trace.template !== undefined ? <Row label={t('trace.template')} value={trace.template} /> : null}
        </dl>
      </Section>

      <Section title={t('trace.sql')}>
        <CodeBlock code={trace.sql} lang="sql" copyLabel={t('trace.copySql')} copiedLabel={t('trace.copied')} toolbarLabels={{ codeLabel: 'SQL', wrapLabel: t('code.wrap'), unwrapLabel: t('code.unwrap') }} />
      </Section>

      <Section title={t('trace.source')}>
        <blockquote className={css.quote}>
          <span className={css.quoteRef}>{trace.source.block} · {trace.source.section}</span>
          {trace.source.text}
        </blockquote>
      </Section>

      <dl className={css.rows}>
        <Row label={t('trace.version')} value={trace.version} />
        <Row label={t('trace.batch')} value={trace.batch} />
        <Row label={t('trace.changeLog')} value={`#${trace.changeLogSeq}`} />
      </dl>
      <footer className={css.footer}>{t('trace.timing', { ms: trace.elapsedMs, at: trace.computedAt })}</footer>
    </article>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={css.section}>
      <h4 className={css.sectionTitle}>{title}</h4>
      {children}
    </section>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className={css.row}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

/**
 * Render the tab chip: a gauge glyph and the localized tab name.
 * @param props - tab information and copy.
 * @returns the chip content.
 */
export function TraceTitle({ t }: PropsRuntime<'sidebar.right.pane.tab.title'> & PropsLocale<typeof NS>) {
  return <><IconGaugeOutlineRegular size={14} className={css.titleIcon} />{t('trace.tab')}</>
}
