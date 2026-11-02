/**
 * 数据分析 → 看板 (docs/board-redesign-plan.md §4.6): the list of saved boards and one board in the main area. The page
 * has no conversation on screen and so no right column: a number's computation opens in a drawer on the page.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, IconChevronLeftOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DsaT, TraceTarget } from '../contract.ts'
import { DataSourceBanner } from '../library/common/ui.tsx'
import { describeDataSource } from '../parts/data-source.ts'
import { formatTime } from '../parts/terms.ts'
import { libraryRemote, type BoardPatch, type BoardRecord, type LibrarySummary } from '../remote.ts'
import { RunTrace } from '../trace/RunTrace.tsx'
import { onBoardRequest, takeRequestedBoard } from './nav.ts'
import { WidgetCard } from './WidgetCard.tsx'
import css from './Boards.module.css'

/**
 * Render the boards tab.
 * @param props.t - copy.
 */
export function BoardsPage({ t }: { t: DsaT }) {
  const [boards, setBoards] = useState<BoardRecord[] | null>(null)
  const [error, setError] = useState('')
  const [openId, setOpenId] = useState(() => takeRequestedBoard())

  const load = useCallback(() => {
    void libraryRemote().boards().then(list => { setBoards(list); setError('') }).catch((reason: unknown) => {
      setError(t('boards.loadFailed', { reason: reason instanceof Error ? reason.message : String(reason) }))
      setBoards([])
    })
  }, [t])
  useEffect(load, [load])
  useEffect(() => onBoardRequest(() => { setOpenId(takeRequestedBoard()); load() }), [load])

  if (openId) return <BoardDetail t={t} id={openId} onBack={() => { setOpenId(''); load() }} />
  return <BoardList t={t} boards={boards} error={error} onOpen={setOpenId} reload={load} />
}

function BoardList({ t, boards, error, onOpen, reload }: { t: DsaT; boards: BoardRecord[] | null; error: string; onOpen: (id: string) => void; reload: () => void }) {
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState('')
  const [name, setName] = useState('')
  const [confirm, setConfirm] = useState('')
  const [failure, setFailure] = useState('')
  const list = boards ?? []
  const shown = query.trim() ? list.filter(b => `${b.title} ${b.scope.city} ${b.scope.period}`.includes(query.trim())) : list

  const act = async (work: () => Promise<unknown>) => {
    setFailure('')
    try { await work(); reload() } catch (reason) { setFailure(reason instanceof Error ? reason.message : String(reason)) }
  }

  if (boards !== null && list.length === 0 && !error) return <p className={css.lead}>{t('boards.empty')}</p>
  return (
    <section className={css.stack} aria-label={t('analysis.tab.boards')}>
      <p className={css.lead}>{t('boards.lead', { count: String(list.length) })}</p>
      {list.length > 6 ? <div className={css.search}><Input aria-label={t('boards.search')} placeholder={t('boards.search')} value={query} onChange={event => { setQuery(event.target.value) }} /></div> : null}
      {error || failure ? <p className={css.error} role="alert">{error || failure}</p> : null}
      <ul className={css.grid}>
        {shown.map(board => (
          <li key={board.id} className={css.card}>
            {renaming === board.id ? (
              <form className={css.rename} onSubmit={event => { event.preventDefault(); setRenaming(''); void act(() => libraryRemote().updateBoard(board.id, { title: name })) }} onKeyDown={event => { if (event.key === 'Escape') setRenaming('') }}>
                <Input aria-label={t('boards.rename')} value={name} onChange={event => { setName(event.target.value) }} autoFocus />
                <Button size="sm" type="submit" disabled={name.trim() === ''}>{t('board.save.submit')}</Button>
              </form>
            ) : (
              <button type="button" className={css.cardTitle} onClick={() => { onOpen(board.id) }}>{board.title}</button>
            )}
            <p className={css.muted}>
              {[board.scope.city, board.scope.follow === 'latest' ? t('boards.followLatest') : board.scope.period, t('boards.widgets', { count: String(board.widgets.length) })].filter(Boolean).join(' · ')}
            </p>
            <p className={css.muted}>{t('boards.updated', { at: formatTime(board.updatedAt) })}</p>
            <div className={css.cardActions}>
              <Button size="sm" onClick={() => { onOpen(board.id) }}>{t('boards.open')}</Button>
              <Button size="sm" variant="ghost" onClick={() => { setRenaming(board.id); setName(board.title) }}>{t('boards.rename')}</Button>
              {confirm === board.id
                ? <Button size="sm" variant="outline" onClick={() => { setConfirm(''); void act(() => libraryRemote().removeBoard(board.id)) }} onBlur={() => { setConfirm('') }}>{t('boards.confirmRemove')}</Button>
                : <Button size="sm" variant="ghost" onClick={() => { setConfirm(board.id) }}>{t('boards.remove')}</Button>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

function BoardDetail({ t, id, onBack }: { t: DsaT; id: string; onBack: () => void }) {
  const [board, setBoard] = useState<BoardRecord | null | undefined>(undefined)
  const [versions, setVersions] = useState<LibrarySummary[]>([])
  const [error, setError] = useState('')
  const [nonce, setNonce] = useState(0)
  const [trace, setTrace] = useState<{ runId: string; traceId: string } | null>(null)
  const [sources, setSources] = useState<Record<string, string>>({})
  const onSource = useCallback((widgetId: string, label: string) => { setSources(prev => (prev[widgetId] === label ? prev : { ...prev, [widgetId]: label })) }, [])

  useEffect(() => {
    void libraryRemote().board(id).then(setBoard).catch((reason: unknown) => { setError(reason instanceof Error ? reason.message : String(reason)); setBoard(null) })
    void libraryRemote().list().then(setVersions).catch(() => { setVersions([]) })
  }, [id])

  const patch = async (change: BoardPatch) => {
    if (!board) return
    setError('')
    try { setBoard(await libraryRemote().updateBoard(board.id, change)) } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }
  const sameCity = useMemo(() => (board ? versions.filter(v => v.scope.values.join('、') === board.scope.city) : []), [versions, board])
  const openTrace = (target: TraceTarget) => { if ('runId' in target) setTrace({ runId: target.runId, traceId: target.traceId }) }

  if (board === undefined) return <p className={css.muted} role="status">{t('result.loading')}</p>
  if (board === null) return <div className={css.stack}><BackButton t={t} onBack={onBack} /><p className={css.lead}>{error || t('boards.gone')}</p></div>

  const order = board.widgets.map(w => w.id)
  const move = (index: number, by: number) => {
    const next = [...order]
    const [item] = next.splice(index, 1)
    next.splice(index + by, 0, item as string)
    void patch({ order: next })
  }
  // one banner for the page (ui-guidelines 4.8): sample data outranks synthetic data
  const tags = Object.values(sources).filter(Boolean).map(label => describeDataSource(null, label))
  const caution = tags.find(x => x.tag === '样例数据') ?? tags.find(x => x.tag === '合成数据')
  // follow: latest computes on the city's newest version (the host resolves it); fixed computes on the board's own
  const versionId = board.scope.follow === 'latest' ? '' : board.scope.versionId

  return (
    <section className={css.stack} aria-label={board.title}>
      <BackButton t={t} onBack={onBack} />
      <header className={css.detailHeader}>
        <h2 className={css.detailTitle}>{board.title}</h2>
        <div className={css.detailTools}>
          <label className={css.field}>
            <span>{t('boards.month')}</span>
            <select className={css.select} value={board.scope.versionId} onChange={event => { void patch({ scope: { versionId: event.target.value } }) }} disabled={board.scope.follow === 'latest'}>
              {(sameCity.length ? sameCity : versions).map(v => <option key={v.versionId} value={v.versionId}>{`${v.scope.values.join('、')} ${v.period}`}</option>)}
            </select>
          </label>
          <label className={css.check}>
            <input type="checkbox" checked={board.scope.follow === 'latest'} onChange={event => { void patch({ scope: { follow: event.target.checked ? 'latest' : 'fixed' } }) }} />
            {t('boards.followLatest')}
          </label>
          <Button size="sm" variant="outline" onClick={() => { setNonce(n => n + 1) }}>{t('boards.refreshAll')}</Button>
        </div>
      </header>
      {caution ? <DataSourceBanner kind={caution.tag === '样例数据' ? 'sample' : 'synthetic'} text={caution.note} /> : null}
      {board.note ? <p className={css.muted}>{board.note}</p> : null}
      {error ? <p className={css.error} role="alert">{error}</p> : null}
      <div className={css.widgets}>
        {board.widgets.map((widget, index) => (
          <WidgetCard
            key={widget.id}
            t={t}
            boardId={board.id}
            widget={widget}
            versionId={versionId}
            nonce={nonce}
            openTrace={openTrace}
            onSource={onSource}
            actions={{
              up: index > 0 ? () => { move(index, -1) } : undefined,
              down: index < order.length - 1 ? () => { move(index, 1) } : undefined,
              resize: () => { void patch({ widgets: { [widget.id]: { size: widget.view.size === 'full' ? 'half' : 'full' } } }) },
              remove: () => { void patch({ order: order.filter(w => w !== widget.id) }) },
              view: mode => { void patch({ widgets: { [widget.id]: { mode } } }) },
            }}
          />
        ))}
      </div>
      {trace ? (
        <aside className={css.drawer} aria-label={t('widget.trace')} onKeyDown={event => { if (event.key === 'Escape') setTrace(null) }}>
          <div className={css.drawerHeader}>
            <strong>{t('widget.trace')}</strong>
            <Button size="sm" variant="ghost" onClick={() => { setTrace(null) }} autoFocus>{t('widget.closeTrace')}</Button>
          </div>
          <RunTrace runId={trace.runId} traceId={trace.traceId} open={traceId => { setTrace({ runId: trace.runId, traceId }) }} />
        </aside>
      ) : null}
    </section>
  )
}

function BackButton({ t, onBack }: { t: DsaT; onBack: () => void }) {
  return <Button size="sm" variant="ghost" className={css.back} onClick={onBack}><IconChevronLeftOutlineRegular size={14} />{t('boards.back')}</Button>
}
