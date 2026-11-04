/**
 * The 结果 tab of one conversation (docs/board-redesign-plan.md §4.1): a resource tab at
 * `dsh-resource://dsa-results/<session>`, so dsh restores it from the address after a reload. It lists the
 * conversation's results from the host, shows one (the newest unless the user picked or pinned another), and draws
 * it from the same card meta the conversation showed. 按原条件重算 computes the recipe again on the current data.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconGaugeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { DsaMeta } from '@dsa/fixtures'
import type { CardContext, WorkbenchInjected } from '../contract.ts'
import type { NS } from '../locales.ts'
import { DataSourceBanner, Notice } from '../library/common/ui.tsx'
import { ChangedNumbers } from '../parts/TaggedValue.tsx'
import { provenanceView } from '../parts/provenance.ts'
import { disabledReason } from './disabled.ts'
import { openMappingsPage } from '../library/measures/ask.ts'
import { formatTime } from '../parts/terms.ts'
import { libraryRemote, type ResultEntry, type ResultSnapshot } from '../remote.ts'
import { viewOf, type SnapshotTable } from './adapters.ts'
import { changedValues, diffNumbers } from './diff.ts'
import { onResult, parseResultsAddress } from './live.ts'
import { ResultBody } from './ResultBody.tsx'
import { SaveToBoard } from './SaveToBoard.tsx'
import { autoOff, setAutoOff, setTabState, tabState } from './session-state.ts'
import css from './ResultPanel.module.css'

/** Tab kind and registration id of the 结果 tab. */
export const RESULTS_KIND = 'dsa-results'
export const RESULTS_TYPE_ID = '@dsa/client-ui/results'

type ResultPanelProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS> & InjectFace<WorkbenchInjected>

/** A rerun shown in place of the snapshot: its card, and the tool tables that call registered. */
interface Rerun {
  meta: DsaMeta
  tables: SnapshotTable[]
  at: string
  changes: Map<object, number | undefined>
  count: number
  trial: boolean
  truncated?: boolean
}

/**
 * Render the 结果 tab.
 * @param props - tab info (address), copy, navigation.
 */
export function ResultPanel({ useTabInfo, t, openTrace, openLibrary, openAnalysis, openBoardPage }: ResultPanelProps) {
  const sessionId = parseResultsAddress(useTabInfo().tab.navigation.address)
  const [entries, setEntries] = useState<ResultEntry[] | null>(null)
  const [state, setState] = useState(() => (sessionId ? tabState(sessionId) : { active: '', pinned: false, dismissed: false }))
  const [snapshot, setSnapshot] = useState<ResultSnapshot | null | undefined>(undefined)
  const [error, setError] = useState('')
  const [rerun, setRerun] = useState<Rerun | null>(null)
  const [busy, setBusy] = useState(false)
  const [auto, setAuto] = useState(() => !autoOff())

  const load = useCallback(() => {
    if (!sessionId) return
    setState(tabState(sessionId))
    void libraryRemote().sessionResults(sessionId).then(list => { setEntries(list) }).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : String(reason))
      setEntries([])
    })
  }, [sessionId])
  useEffect(load, [load])
  useEffect(() => (sessionId ? onResult(sessionId, () => { load() }) : undefined), [sessionId, load])

  const list = entries ?? []
  const shownRef = list.some(entry => entry.ref === state.active) ? state.active : (list.at(-1)?.ref ?? '')
  const at = list.findIndex(entry => entry.ref === shownRef)
  const newer = at >= 0 ? list.length - 1 - at : 0

  useEffect(() => {
    if (!sessionId || !shownRef) {
      setSnapshot(entries === null ? undefined : null)
      return
    }
    let cancel = false
    setSnapshot(undefined)
    setRerun(null)
    setError('')
    void libraryRemote().result(sessionId, shownRef).then(found => { if (!cancel) setSnapshot(found) }).catch((reason: unknown) => {
      if (!cancel) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { cancel = true }
  }, [sessionId, shownRef, entries])

  const pick = (ref: string) => {
    if (!sessionId) return
    setState(setTabState(sessionId, { active: ref }))
  }
  const togglePin = () => {
    if (!sessionId) return
    setState(setTabState(sessionId, { pinned: !state.pinned, active: shownRef }))
  }

  const meta = (rerun?.meta ?? snapshot?.meta) as DsaMeta | undefined
  const tables = (rerun ? rerun.tables : (snapshot?.tables ?? [])) as SnapshotTable[]
  const view = useMemo(() => (meta ? viewOf(meta, tables, snapshot?.title ?? '') : null), [meta, tables, snapshot?.title])
  const context: CardContext = { t, openTrace, openLibrary, openAnalysis, ...(sessionId ? { sessionId } : {}), traces: view?.traces ?? {} }

  // trial: 按当前数据试算 of a result whose baseline is the published settlement (its rerun reads the frozen input)
  const recompute = async (trial = false) => {
    if (!sessionId || !snapshot) return
    setBusy(true)
    setError('')
    try {
      const out = trial ? await libraryRemote().trialResult(sessionId, snapshot.ref) : await libraryRemote().rerunResult(sessionId, snapshot.ref)
      if (!out.ok || !out.meta) setError(t('result.cannotRerun', { reason: out.reason ?? '' }))
      else setRerun({
        meta: out.meta as DsaMeta,
        tables: (out.tables ?? []) as SnapshotTable[],
        at: out.at,
        changes: changedValues(snapshot.meta, out.meta),
        count: diffNumbers(snapshot.meta, out.meta),
        trial,
        ...(out.truncated ? { truncated: true } : {}),
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  if (!sessionId) return <div className={css.empty}><span>{t('result.legacy')}</span></div>
  if (entries !== null && list.length === 0 && !error) {
    return <div className={css.empty}><IconGaugeOutlineRegular size={20} /><span>{t('result.empty')}</span></div>
  }

  const settled = snapshot?.recipe?.baseline.kind === 'settlement' && Boolean(list[at]?.rerunnable)
  const origin = view?.provenance ? provenanceView(view.provenance) : null
  const rerunnable = Boolean(list[at]?.rerunnable)
  const note = rerun
    ? `${t(rerun.trial ? 'result.trialAt' : 'result.rerunAt', { at: formatTime(rerun.at) })}。${rerun.count ? t('result.changed', { count: String(rerun.count) }) : t('result.unchanged')}`
    : undefined

  return (
    <article className={css.panel} aria-label={t('result.tab')}>
      <header className={css.header}>
        <div className={css.titleRow}>
          {list.length > 1 ? (
            <span className={css.nav}>
              <Button size="sm" variant="ghost" aria-label={t('result.prev')} disabled={at <= 0} onClick={() => { pick(list[at - 1]?.ref ?? shownRef) }}><IconChevronLeftOutlineRegular size={14} /></Button>
              <select className={css.picker} aria-label={t('result.list')} value={shownRef} onChange={event => { pick(event.target.value) }}>
                {list.map((entry, index) => <option key={entry.ref} value={entry.ref}>{`${index + 1}. ${entry.title}（${formatTime(entry.createdAt).slice(11)}）`}</option>)}
              </select>
              <Button size="sm" variant="ghost" aria-label={t('result.next')} disabled={at < 0 || at >= list.length - 1} onClick={() => { pick(list[at + 1]?.ref ?? shownRef) }}><IconChevronRightOutlineRegular size={14} /></Button>
            </span>
          ) : null}
          <h2 className={css.title}>{snapshot?.title ?? view?.title ?? ''}</h2>
          <Button size="sm" variant={state.pinned ? 'outline' : 'ghost'} aria-pressed={state.pinned} onClick={togglePin}>{state.pinned ? t('result.unpin') : t('result.pin')}</Button>
        </div>
        {list.length > 1 ? <p className={css.meta}>{t('result.position', { at: String(at + 1), total: String(list.length) })}{newer > 0 ? ` · ${t('result.newer', { count: String(newer) })}` : ''}</p> : null}
        {view ? <p className={css.meta}>{[...view.scope, snapshot ? formatTime(snapshot.createdAt) : ''].filter(Boolean).join(' · ')}</p> : null}
        {origin?.fetched ? <p className={css.meta} data-fetched>{origin.fetched}</p> : null}
        {state.pinned ? <p className={css.meta}>{t('result.pinnedNote')}</p> : null}
      </header>

      {origin ? <DataSourceBanner kind={origin.kind} text={origin.note} /> : null}
      {origin?.partial ? <Notice text={origin.partial} action={{ label: t('result.fillMappings'), onClick: () => { try { openMappingsPage() } catch { /* the library page is not loaded */ } } }} /> : null}
      {error ? <p className={css.error} role="alert">{error}</p> : null}
      {snapshot === undefined && !error ? <p className={css.meta} role="status">{t('result.loading')}</p> : null}
      {snapshot === null && entries !== null && list.length > 0 ? <p className={css.meta}>{t('result.gone')}</p> : null}
      {(rerun ? rerun.truncated : snapshot?.truncated) ? <p className={css.meta}>{t('result.truncated')}</p> : null}

      {rerun?.trial ? <DataSourceBanner kind="custom" text={t('result.trialNote')} /> : null}
      {view && meta ? (
        <ChangedNumbers.Provider value={rerun ? rerun.changes : null}>
          <ResultBody key={`${shownRef}-${rerun?.at ?? ''}`} view={view} meta={meta} context={context} note={note} />
        </ChangedNumbers.Provider>
      ) : null}

      {snapshot ? (
        <footer className={css.actions}>
          <Button size="sm" variant="outline" disabled={busy || !rerunnable} title={rerunnable ? undefined : t('result.notRerunnable')} onClick={() => { void recompute() }}>
            {busy ? t('result.refreshing') : t('result.refresh')}
          </Button>
          {settled ? (
            <Button size="sm" variant="ghost" disabled={busy} title={t('result.trialHint')} onClick={() => { void recompute(true) }}>{t('result.trial')}</Button>
          ) : null}
          <SaveToBoard t={t} sessionId={sessionId} resultRef={snapshot.ref} title={snapshot.title} disabled={!list[at]?.rerunnable} disabledReason={t('result.notRerunnable')} onOpenBoard={openBoardPage} />
          <label className={css.auto}>
            <input type="checkbox" checked={auto} onChange={event => { setAuto(event.target.checked); setAutoOff(!event.target.checked) }} />
            {t('result.autoOn')}
          </label>
          {/* the reason beside the greyed buttons, not only in a hover tip (F4.2) */}
          {disabledReason(rerunnable, t('result.notRerunnable')) ? <p className={css.disabledReason} data-disabled-reason>{disabledReason(rerunnable, t('result.notRerunnable'))}</p> : null}
        </footer>
      ) : null}
    </article>
  )
}

/** Tab chip of the 结果 tab. */
export function ResultTitle({ t }: PropsLocale<typeof NS>) {
  return <><IconGaugeOutlineRegular size={14} />{t('result.tab')}</>
}
