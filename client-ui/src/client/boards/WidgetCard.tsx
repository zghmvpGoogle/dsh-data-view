/**
 * One board widget (docs/board-redesign-plan.md §4.6): computes its recipe again when shown, then draws the result
 * with the same ResultBody as the 结果 tab. A failure says why in words and offers a retry; it never shows another table.
 */
import type { DataProvenance } from '@dsa/fixtures'
import { provenanceView } from '../parts/provenance.ts'
import { ErrorState } from '../library/common/ErrorState.tsx'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DsaMeta } from '@dsa/fixtures'
import type { CardContext, DsaT, TraceTarget } from '../contract.ts'
import { formatTime } from '../parts/terms.ts'
import { libraryRemote, type BoardWidget, type RerunOutcome } from '../remote.ts'
import { viewOf } from '../results/adapters.ts'
import { ResultBody } from '../results/ResultBody.tsx'
import css from './Boards.module.css'
import { errorDetail } from '../parts/error-text.ts'

export interface WidgetActions {
  readonly up?: (() => void) | undefined
  readonly down?: (() => void) | undefined
  readonly resize: () => void
  readonly remove: () => void
  readonly view: (mode: string) => void
}

/**
 * Render a widget.
 * @param props.boardId - its board.
 * @param props.widget - recipe, title, view.
 * @param props.versionId - the version the board shows now (the widget computes on it).
 * @param props.nonce - bumped by 全部刷新.
 * @param props.openTrace - opens a number's computation in the page's drawer.
 * @param props.onSource - reports where the result's numbers came from (the page shows one banner for all widgets).
 */
export function WidgetCard({ t, boardId, widget, versionId, nonce, openTrace, onSource, actions }: {
  t: DsaT
  boardId: string
  widget: BoardWidget
  versionId: string
  nonce: number
  openTrace: (target: TraceTarget) => void
  onSource: (widgetId: string, provenance: DataProvenance | null) => void
  actions: WidgetActions
}) {
  const [out, setOut] = useState<RerunOutcome | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)

  const run = useCallback(() => {
    let cancel = false
    setBusy(true)
    void libraryRemote().runWidget(boardId, widget.id, versionId || undefined).then(next => { if (!cancel) setOut(next) }).catch((reason: unknown) => {
      if (!cancel) setOut({ ok: false, reason: errorDetail(reason), at: new Date().toISOString() })
    }).finally(() => { if (!cancel) setBusy(false) })
    return () => { cancel = true }
  }, [boardId, widget.id, versionId])
  useEffect(() => run(), [run, nonce])

  const meta = out?.ok ? out.meta as DsaMeta : null
  const view = meta ? viewOf(meta, out?.tables ?? [], widget.title) : null
  const context: CardContext = { t, openTrace, openLibrary: () => {}, traces: view?.traces ?? {} }
  const provenance = view?.provenance ?? null
  const origin = provenance ? provenanceView(provenance) : null
  const key = provenance ? JSON.stringify(provenance) : ''
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for the provenance's content
  useEffect(() => { onSource(widget.id, provenance) }, [onSource, widget.id, key])

  return (
    <section className={css.widget} data-size={widget.view.size} aria-label={widget.title} aria-busy={busy}>
      <header className={css.widgetHeader}>
        <h3 className={css.widgetTitle}>{widget.title}</h3>
        <div className={css.widgetTools}>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { run() }}>{t('widget.refresh')}</Button>
          {actions.up ? <Button size="sm" variant="ghost" onClick={actions.up}>{t('widget.up')}</Button> : null}
          {actions.down ? <Button size="sm" variant="ghost" onClick={actions.down}>{t('widget.down')}</Button> : null}
          <Button size="sm" variant="ghost" onClick={actions.resize}>{widget.view.size === 'full' ? t('widget.half') : t('widget.full')}</Button>
          {confirm
            ? <Button size="sm" variant="outline" onClick={actions.remove} onBlur={() => { setConfirm(false) }}>{t('widget.confirmRemove')}</Button>
            : <Button size="sm" variant="ghost" onClick={() => { setConfirm(true) }}>{t('widget.remove')}</Button>}
        </div>
      </header>
      {busy && !view ? <p className={css.muted} role="status">{t('widget.running')}</p> : null}
      {out && !out.ok ? <ErrorState error={out.reason ?? ''} title={t('widget.failedTitle')} actions={{ retry: () => { run() } }} /> : null}
      {view && view.scope.length ? <p className={css.muted}>{view.scope.join(' · ')}</p> : null}
      {view && meta ? <ResultBody view={view} meta={meta} context={context} fold={10} initialView={widget.view.mode} onView={actions.view} /> : null}
      {origin?.partial ? <p className={css.muted} data-partial>{origin.partial}</p> : null}
      {out?.ok ? <p className={css.muted}>{[t('widget.ranAt', { at: formatTime(out.at) }), origin?.fetched].filter(Boolean).join(' · ')}</p> : null}
    </section>
  )
}
