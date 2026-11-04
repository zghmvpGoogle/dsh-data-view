/**
 * 存为看板 (docs/board-redesign-plan.md §4.5): a small form under the 结果 tab's actions. The host copies the result's
 * recipe into a new or existing board; the numbers stay behind. Esc closes it and gives focus back to the button.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DsaT } from '../contract.ts'
import { libraryRemote, type BoardRecord } from '../remote.ts'
import css from './ResultPanel.module.css'
import { errorText } from '../parts/error-text.ts'

/**
 * Render the save button and, when open, its form.
 * @param props.sessionId - the conversation of the result.
 * @param props.resultRef - the result.
 * @param props.title - default widget title.
 * @param props.disabled - the result cannot be computed again.
 * @param props.disabledReason - why, as the button's title; the visible line is written once by the panel beside it
 *   (ResultPanel, docs/foundation-plan.md F4.2), so it is not repeated here.
 * @param props.onOpenBoard - open the saved board on the 数据分析 page.
 */
export function SaveToBoard({ t, sessionId, resultRef, title, disabled, disabledReason, onOpenBoard }: {
  t: DsaT
  sessionId: string
  resultRef: string
  title: string
  disabled: boolean
  disabledReason?: string | undefined
  onOpenBoard: (boardId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(title)
  const [target, setTarget] = useState('')
  const [follow, setFollow] = useState(false)
  const [boards, setBoards] = useState<BoardRecord[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<BoardRecord | null>(null)
  const button = useRef<HTMLButtonElement | null>(null)
  const form = useId()

  useEffect(() => { setName(title); setSaved(null) }, [title, resultRef])
  useEffect(() => {
    if (!open) return
    void libraryRemote().boards().then(setBoards).catch(() => { setBoards([]) })
  }, [open])

  const close = () => {
    setOpen(false)
    button.current?.focus()
  }
  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      const board = await libraryRemote().saveResultToBoard({ sessionId, ref: resultRef, title: name, ...(target ? { boardId: target } : { follow: follow ? 'latest' : 'fixed' }) })
      setSaved(board)
      setOpen(false)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button ref={button} size="sm" disabled={disabled} title={disabled ? disabledReason : undefined} aria-expanded={open} aria-controls={open ? form : undefined} onClick={() => { setOpen(value => !value); setSaved(null) }}>
        {t('result.save')}
      </Button>
      {saved ? (
        <span className={css.saved} role="status">
          {t('board.save.done', { title: saved.title })}
          <button type="button" className={css.link} onClick={() => { onOpenBoard(saved.id) }}>{t('board.save.open')}</button>
        </span>
      ) : null}
      {open ? (
        <form id={form} className={css.saveForm} onSubmit={event => { event.preventDefault(); void submit() }} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close() } }}>
          <label className={css.field}>
            <span>{t('board.save.title')}</span>
            <input className={css.input} value={name} onChange={event => { setName(event.target.value) }} autoFocus />
          </label>
          <label className={css.field}>
            <span>{t('board.save.target')}</span>
            <select className={css.input} value={target} onChange={event => { setTarget(event.target.value) }}>
              <option value="">{t('board.save.new')}</option>
              {boards.map(board => <option key={board.id} value={board.id}>{board.title}</option>)}
            </select>
          </label>
          {target === '' ? (
            <label className={css.check}>
              <input type="checkbox" checked={follow} onChange={event => { setFollow(event.target.checked) }} />
              {t('board.save.follow')}
            </label>
          ) : null}
          {error ? <p className={css.error} role="alert">{error}</p> : null}
          <div className={css.formActions}>
            <Button size="sm" type="submit" disabled={busy || name.trim() === ''}>{busy ? t('board.save.saving') : t('board.save.submit')}</Button>
            <Button size="sm" variant="ghost" type="button" onClick={close}>{t('board.save.cancel')}</Button>
          </div>
        </form>
      ) : null}
    </>
  )
}
