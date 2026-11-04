/** 提出异议: a small form on a decided issue that turns the analyst's objection into a decision-change proposal. */
import { useId, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { IdText } from '../common/ui.tsx'
import { reloadCached } from '../data/index.ts'
import { libraryRemote, type Proposal } from '../../remote.ts'
import { statusLabel } from '../../proposals/ProposalCard.tsx'
import css from './review.module.css'
import { errorText } from '../../parts/error-text.ts'

/**
 * Render the button and, once opened, the form.
 * @param props.issueId - the issue the objection is about.
 * @param props.decisionKey - key of the decision it was resolved by.
 * @param props.period - decision table period.
 * @param props.versionId - library version of the issue.
 * @param props.onOpenProposals - open the 变更 view's 提案 tab.
 * @returns the control.
 */
export function ObjectionForm({ issueId, decisionKey, period, versionId, onOpenProposals }: {
  issueId: number
  decisionKey: string
  period: string
  versionId: string
  onOpenProposals: () => void
}) {
  const [open, setOpen] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [decision, setDecision] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [made, setMade] = useState<Proposal | null>(null)
  const feedbackId = useId(), decisionId = useId()

  const submit = async () => {
    setBusy(true); setError('')
    try {
      const proposal = await libraryRemote().createProposal({
        key: decisionKey, feedback: feedback.trim(), issueId, versionId, period,
        ...(decision.trim() ? { decision: decision.trim() } : {}),
      })
      reloadCached('proposals')
      setMade(proposal)
      setFeedback(''); setDecision('')
    } catch (e) {
      setError(errorText(e))
    } finally { setBusy(false) }
  }

  if (made) {
    return (
      <div className={css.objection} role="status">
        <span>已生成提案 <IdText value={made.id} label="提案" />（{statusLabel(made.status)}）。{made.status === 'needs-patch' ? '还缺具体改法，可以在对话里让助手补全。' : ''}</span>
        <Button size="sm" variant="outline" onClick={onOpenProposals}>去 变更 → 提案 查看</Button>
        <Button size="sm" variant="outline" onClick={() => { setMade(null); setOpen(false) }}>关闭</Button>
      </div>
    )
  }
  if (!open) {
    return (
      <div className={css.objection}>
        <Button size="sm" variant="outline" onClick={() => { setOpen(true) }}>提出异议</Button>
      </div>
    )
  }
  return (
    <form className={css.objectionForm} aria-label={`对疑点 #${issueId} 提出异议`} onSubmit={e => { e.preventDefault(); if (feedback.trim() && !busy) void submit() }} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }}>
      <label htmlFor={feedbackId} className={css.label}>异议（为什么这条决策不对）</label>
      <textarea id={feedbackId} className={css.textarea} rows={3} value={feedback} required autoFocus onChange={e => { setFeedback(e.target.value) }} placeholder="例如：虚假单本来就不算超时，分子里不该再减一次" />
      <label htmlFor={decisionId} className={css.label}>建议的决策（可选，不填则只记录异议，等待补充）</label>
      <textarea id={decisionId} className={css.textarea} rows={2} value={decision} onChange={e => { setDecision(e.target.value) }} placeholder="新的口径，例如：分子 = 推配送订单 − 配送超时单量" />
      {error ? <p className={css.formError} role="alert">{error}</p> : null}
      <div className={css.formActions}>
        <Button size="sm" variant="outline" type="button" onClick={() => { setOpen(false) }}>取消</Button>
        <Button size="sm" variant="primary" type="submit" disabled={!feedback.trim() || busy}>{busy ? '提交中…' : '生成提案'}</Button>
      </div>
    </form>
  )
}
