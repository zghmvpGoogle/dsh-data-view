/**
 * 核对清单 and the status ladder of one object: 已抽取 → 已核对原文 → 已验证 → 已发布.
 * The form stays collapsed until the analyst opens it. Ticks and steps are written through
 * `dsaLibrary.review`; the library itself is not touched.
 */
import { useContext, useId, useState } from 'react'
import clsx from 'clsx'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { IdText } from '../common/ui.tsx'
import { CHECKLIST, LADDER, rankOf, ReadOnlyContext, reloadCached, stepInfo, useReviews, VersionContext } from '../data/index.ts'
import { libraryRemote, type ReviewEntry } from '../../remote.ts'
import { clockMinute } from '../items/labels.ts'
import { reviewProgressLine } from './humanize.ts'
import css from './object-review.module.css'
import { errorText } from '../../parts/error-text.ts'

const WHO: Record<string, string> = { owner: '本机用户', user: '用户', assistant: '助手' }

function whoOf(by: string): string {
  return WHO[by] ?? '用户'
}

function History({ entries }: { entries: ReviewEntry[] }) {
  if (entries.length === 0) return <p className={css.hint}>还没有核对记录。</p>
  return (
    <ol className={css.history} aria-label="核对记录">
      {[...entries].reverse().slice(0, 5).map(entry => (
        <li key={entry.at} className={css.historyRow}>
          <span className={css.when}>{clockMinute(entry.at)}</span>
          <span>
            <strong>{stepInfo(entry.step).glyph} {stepInfo(entry.step).label}</strong>
            {' · '}{whoOf(entry.by)}
            {entry.sessionId ? <> · 对话 <IdText value={entry.sessionId} label="对话" /></> : null}
          </span>
          {entry.evidence.length ? <span className={css.evidence}>证据：{entry.evidence.join('；')}</span> : null}
          {entry.note ? <span className={css.evidence}>说明：{entry.note}</span> : null}
        </li>
      ))}
    </ol>
  )
}

/**
 * Render the ladder, checklist and actions of one object. Collapsed to one progress line.
 * @param props.objectId - the object under review (a scoring rule id on the 考核项 view).
 * @param props.sessionId - the conversation the analyst works in, recorded with the action when known.
 * @returns the panel.
 */
export function ObjectReviewPanel({ objectId, sessionId }: { objectId: string; sessionId?: string }) {
  const versionId = useContext(VersionContext)
  const readOnly = useContext(ReadOnlyContext)
  const reviews = useReviews()
  const state = reviews.data?.objects[objectId]
  const step = state?.step ?? 'extracted'
  const rank = rankOf(step)
  const info = stepInfo(step)
  const checklist = state?.checklist ?? {}
  const ticked = CHECKLIST.filter(item => checklist[item.key] === true).length
  const [open, setOpen] = useState(false)
  const [evidence, setEvidence] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const evidenceId = useId()
  const noteId = useId()
  const formId = useId()

  const lines = evidence.split('\n').map(line => line.trim()).filter(Boolean)
  const next = LADDER[rank + 1]
  const unticked = CHECKLIST.filter(item => checklist[item.key] !== true)
  const blocker = !next ? '已经是最后一步。'
    : lines.length === 0 ? '先写下看过的证据：原文引用、跑过的用例或链接。'
      : next.step === 'source-checked' && unticked.length ? `核对清单还有 ${unticked.length} 项没有勾选。`
        : ''

  const send = async (input: Parameters<ReturnType<typeof libraryRemote>['review']>[2], done: string) => {
    setBusy(true); setMessage(null)
    try {
      await libraryRemote().review(versionId, objectId, { ...input, ...(sessionId ? { sessionId } : {}) })
      reloadCached('reviews:')
      setMessage({ tone: 'ok', text: done })
      return true
    } catch (error) {
      setMessage({ tone: 'error', text: errorText(error) })
      return false
    } finally { setBusy(false) }
  }
  const advance = async () => {
    if (!next || blocker) return
    if (await send({ step: next.step, evidence: lines, ...(note.trim() ? { note: note.trim() } : {}) }, `已标记为“${next.label}”。`)) { setEvidence(''); setNote('') }
  }
  const back = async () => {
    const previous = LADDER[rank - 1]
    if (!previous) return
    if (!note.trim()) { setMessage({ tone: 'error', text: '退回需要写明原因：填在“说明”里。' }); return }
    if (await send({ step: previous.step, note: note.trim() }, `已退回到“${previous.label}”。`)) setNote('')
  }
  const previous = LADDER[rank - 1]

  return (
    <section className={css.panel} data-open={open ? 'true' : 'false'} aria-label="核对清单" onKeyDown={event => { if (event.key === 'Escape') { setEvidence(''); setNote(''); setMessage(null) } }}>
      <div className={css.summary}>
        <p className={css.summaryText}>{reviewProgressLine(info.glyph, info.label, ticked, CHECKLIST.length)}</p>
        <button type="button" className={css.toggle} aria-expanded={open} {...(open ? { 'aria-controls': formId } : {})} onClick={() => { setOpen(value => !value) }}>
          {open ? '收起核对' : '展开核对'}
        </button>
      </div>
      {open ? (
        <div id={formId} className={css.body}>
          <ol className={css.ladder} aria-label="状态阶梯">
            {LADDER.map((rung, index) => (
              <li key={rung.step} className={clsx(css.rung, index === rank && css.rungNow, index < rank && css.rungDone)} aria-current={index === rank ? 'step' : undefined}>
                <span aria-hidden="true">{rung.glyph}</span> {rung.label}
              </li>
            ))}
          </ol>
          <fieldset className={css.checks} disabled={busy}>
            <legend className={css.legend}>对照原文逐项勾选（勾选立即保存）</legend>
            {CHECKLIST.map(item => (
              <label key={item.key} className={css.check}>
                <input type="checkbox" checked={checklist[item.key] === true} onChange={event => { void send({ checklist: { [item.key]: event.target.checked } }, event.target.checked ? `已勾选“${item.label}”。` : `已取消“${item.label}”。`) }} />
                <span>{item.label}</span>
              </label>
            ))}
          </fieldset>
          {readOnly ? <p className={css.hint}>归档版本只读，不能记录核对。</p> : next ? (
            <form className={css.form} onSubmit={event => { event.preventDefault(); void advance() }}>
              <label htmlFor={evidenceId} className={css.label}>证据（每行一条：看过的原文、跑过的用例、链接）</label>
              <textarea id={evidenceId} className={css.textarea} rows={3} value={evidence} onChange={event => { setEvidence(event.target.value) }} placeholder="例如：4.1 配送准时率已逐字核对；原文用例 3/3 通过" />
              <label htmlFor={noteId} className={css.label}>说明（退回时必填）</label>
              <input id={noteId} className={css.input} value={note} onChange={event => { setNote(event.target.value) }} />
              <div className={css.actions}>
                <Button size="sm" variant="primary" type="submit" disabled={busy || blocker !== ''}>标记为“{next.label}”</Button>
                {rank > 0 && previous ? <Button size="sm" variant="outline" type="button" disabled={busy} onClick={() => { void back() }}>退回“{previous.label}”</Button> : null}
                <span className={css.hint}>{blocker || '可以标记。'}</span>
              </div>
            </form>
          ) : rank > 0 && previous ? (
            <div className={css.actions}>
              <Button size="sm" variant="outline" type="button" disabled={busy} onClick={() => { void back() }}>退回“{previous.label}”</Button>
              <input className={css.input} aria-label="退回原因" value={note} onChange={event => { setNote(event.target.value) }} placeholder="退回原因" />
            </div>
          ) : null}
          {message ? <div role="status" aria-live="polite" className={css.message} data-tone={message.tone}>{message.text}</div> : <div role="status" aria-live="polite" className={css.message} />}
          {reviews.error ? <p className={css.hint}>核对记录读取失败：{errorText(reviews.error)}</p> : null}
          <History entries={state?.history ?? []} />
        </div>
      ) : null}
    </section>
  )
}
