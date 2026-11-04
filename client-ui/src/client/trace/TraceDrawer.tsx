/**
 * The page drawer for 计算过程 (docs/foundation-plan.md F0.2), mounted on the 数据分析 and 指标库 pages.
 * Esc or the close button closes it and focus returns to the number that opened it.
 */
import { useSyncExternalStore } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DsaT } from '../contract.ts'
import { RunTrace } from './RunTrace.tsx'
import { TraceBody } from './TracePanel.tsx'
import { closePageTrace, openPageTrace, pageTrace, subscribePageTrace } from './page-trace.ts'
import css from './TracePanel.module.css'

/**
 * Render the page's trace drawer while a trace is open.
 * @param props - copy.
 * @returns the drawer, or null.
 */
export function TraceDrawer({ t }: { t: DsaT }) {
  const state = useSyncExternalStore(subscribePageTrace, pageTrace, pageTrace)
  if (state === null) return null
  const { target } = state
  return (
    <aside className={css.drawer} aria-label={t('widget.trace')} onKeyDown={event => { if (event.key !== 'Escape') return; event.stopPropagation(); closePageTrace() }}>
      <div className={css.drawerHeader}>
        <strong>{t('widget.trace')}</strong>
        <Button size="sm" variant="ghost" onClick={closePageTrace} autoFocus>{t('widget.closeTrace')}</Button>
      </div>
      {'runId' in target
        ? <RunTrace runId={target.runId} traceId={target.traceId} open={traceId => { openPageTrace({ runId: target.runId, traceId }) }} />
        : <TraceBody trace={target} t={t} />}
    </aside>
  )
}
