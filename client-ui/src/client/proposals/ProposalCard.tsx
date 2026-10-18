/**
 * 决策修改提案: the card that shows a proposal to change one decision (before and after, why, the patch ops that
 * differ, what it changes per city and in the sample city) and carries 确认 / 驳回. The same card is the chat card
 * of `decision_propose` / `decision_apply` and the entry of the 变更 view's 提案 tab; it reads the live proposal so a
 * card in an old turn shows what happened to it since.
 */
import { useEffect, useId, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { Tag } from '../parts/Tag.tsx'
import type { ProposalView } from '@dsa/fixtures'
import { reloadCached, useProposals } from '../library/data/index.ts'
import { libraryRemote, type Proposal } from '../remote.ts'
import { confirmProposal, rejectProposal, rememberSession } from './actions.ts'
import { patchDiff, showValue } from './patch-diff.ts'
import css from './ProposalCard.module.css'

/** Status labels and tag tones. */
const STATUS: Record<string, { label: string; tone: 'warning' | 'info' | 'success' | 'danger' | 'outline' }> = {
  pending: { label: '待确认', tone: 'warning' },
  'needs-patch': { label: '缺修改操作', tone: 'info' },
  applied: { label: '已应用', tone: 'success' },
  rejected: { label: '已驳回', tone: 'outline' },
  failed: { label: '应用失败，已回退', tone: 'danger' },
}

export function statusLabel(status: string): string {
  return STATUS[status]?.label ?? status
}

type Shown = ProposalView & Partial<Pick<Proposal, 'createdAt' | 'createdBy' | 'result' | 'error' | 'rollback' | 'testTail' | 'rejection' | 'approval' | 'reverts' | 'revertedBy'>>

/** `2026-10-17T13:44:36.742Z` as `10-17 13:44`. */
const when = (iso: string | undefined): string => (iso ? `${iso.slice(5, 10)} ${iso.slice(11, 16)}` : '')
const num = (v: number | null): string => (v === null ? '—' : String(Math.round(v * 100) / 100))
const arrow = (a: string, b: string): string => (a === b ? a : `${a} → ${b}`)

/**
 * Render a proposal.
 * @param props.proposal - the snapshot from the tool result, or the stored proposal.
 * @param props.sessionId - conversation the card is in; confirm asks for approval there.
 * @param props.compact - fold the details until opened (the 提案 tab list).
 * @returns the card.
 */
export function ProposalCard({ proposal: snapshot, sessionId, compact }: { proposal: ProposalView; sessionId?: string; compact?: boolean }) {
  const live = useProposals()
  const stored = live.data?.find(p => p.id === snapshot.id)
  const p: Shown = (stored as Shown | undefined) ?? snapshot
  const [busy, setBusy] = useState<'confirm' | 'reject' | 'revert' | null>(null)
  const [ask, setAsk] = useState<'reject' | 'revert' | null>(null)
  const [reason, setReason] = useState('')
  const reasonId = useId()
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [open, setOpen] = useState(!compact)
  useEffect(() => { if (sessionId) rememberSession(sessionId) }, [sessionId])
  // A card in the transcript may have been cached before the proposal moved on: read the stored one when it appears.
  useEffect(() => { reloadCached('proposals') }, [snapshot.id, snapshot.status])

  const status = STATUS[p.status] ?? { label: p.status, tone: 'outline' as const }
  const diff = patchDiff(p.before.patches, p.after.patches)
  const textChanged = p.before.decision !== p.after.decision
  const rationaleChanged = p.before.rationale !== p.after.rationale
  const impact = p.impact
  const changedObjects = impact?.cities.reduce((n, c) => n + c.objects.length, 0) ?? 0
  const actionable = p.status === 'pending' && p.validation.ok

  const confirm = async () => {
    setBusy('confirm'); setNote(null)
    try {
      const outcome = await confirmProposal(p.id, sessionId)
      setNote(outcome.kind === 'applied'
        ? { tone: 'ok', text: outcome.proposal.status === 'applied' ? '已应用。' : '应用失败，库已回退，原因见下方。' }
        : { tone: 'ok', text: '已在对话里发出确认。请在对话中允许 dsh 的审批，应用才会开始。' })
    } catch (error) {
      setNote({ tone: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally { setBusy(null) }
  }
  const reject = async () => {
    setBusy('reject'); setNote(null)
    try {
      await rejectProposal(p.id, reason)
      setNote({ tone: 'ok', text: '已驳回，库和决策表没有变化。' })
      setAsk(null); setReason('')
    } catch (error) {
      setNote({ tone: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally { setBusy(null) }
  }
  // Taking back an applied proposal creates a reverse proposal; it is confirmed, approved and tested like any other.
  const revert = async () => {
    setBusy('revert'); setNote(null)
    try {
      const reverse = await libraryRemote().revertProposal(p.id, reason.trim() || '用户在界面上要求回滚')
      reloadCached('proposals')
      setNote({ tone: 'ok', text: `已生成回滚提案 ${reverse.id}（待确认）。到“待确认”的那张卡片上确认，经 dsh 审批后才会改回去。` })
      setAsk(null); setReason('')
    } catch (error) {
      setNote({ tone: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally { setBusy(null) }
  }
  const canRevert = p.status === 'applied' && !p.revertedBy

  return (
    <section className={css.card} data-proposal={p.id} data-status={p.status} aria-label="决策修改提案">
      <header className={css.header}>
        <h3 className={css.title}>决策修改提案</h3>
        <code className={css.key}>{p.key}</code>
        <Tag tone={status.tone}>{status.label}</Tag>
        {p.kind === 'interpretation' ? <Tag tone="outline">引擎口径</Tag> : null}
        {p.reverts ? <Tag tone="info">回滚 {p.reverts}</Tag> : null}
        {p.revertedBy ? <Tag tone="outline">已被 {p.revertedBy} 回滚</Tag> : null}
        <span className={css.grow} />
        <span className={css.meta}>{p.id}{p.createdAt ? ` · ${when(p.createdAt)}` : ''}</span>
      </header>

      <blockquote className={css.feedback}><span className={css.label}>用户反馈</span>{p.feedback}</blockquote>

      {compact ? <Button size="sm" variant="outline" className={css.toggle} onClick={() => { setOpen(v => !v) }} aria-expanded={open}>{open ? '收起详情' : '展开详情'}</Button> : null}

      {open ? (
        <>
          <div className={css.pair}>
            <div className={css.box}>
              <div className={css.label}>现行口径</div>
              <p className={css.text}>{p.before.decision}</p>
            </div>
            <div className={css.box} data-after>
              <div className={css.label}>提议口径</div>
              <p className={css.text}>{textChanged ? p.after.decision : '（决策文字不变）'}</p>
            </div>
          </div>
          {rationaleChanged ? (
            <div className={css.pair}>
              <div className={css.box}><div className={css.label}>现行理由</div><p className={css.text}>{p.before.rationale}</p></div>
              <div className={css.box} data-after><div className={css.label}>提议理由</div><p className={css.text}>{p.after.rationale}</p></div>
            </div>
          ) : (
            <p className={css.muted}><span className={css.label}>理由　</span>{p.after.rationale}</p>
          )}

          <h4 className={css.sub}>修改操作的差异</h4>
          {diff.length === 0
            ? <p className={css.muted}>{p.status === 'needs-patch' ? '还没有修改操作：影响未知，需要补上具体怎么改库。' : '没有改动修改操作，只改了决策文字。'}</p>
            : (
              <ul className={css.diff}>
                {diff.map(row => (
                  <li key={`${row.slot}${row.change}`} className={css.diffRow}>
                    <span className={css.slot}>{row.op} {row.slot}</span>
                    <Tag tone={row.change === 'added' ? 'success' : row.change === 'removed' ? 'danger' : 'info'}>{row.change === 'added' ? '新增' : row.change === 'removed' ? '删除' : '修改'}</Tag>
                    {row.before !== undefined ? <code className={css.before}>{showValue(row.before)}</code> : null}
                    {row.after !== undefined ? <code className={css.after}>{showValue(row.after)}</code> : null}
                  </li>
                ))}
              </ul>
            )}

          <h4 className={css.sub}>影响</h4>
          {impact === null
            ? <p className={css.muted}>没有算出影响。</p>
            : (
              <>
                {impact.cities.length === 0 ? <p className={css.muted}>没有对应的指标库。</p> : (
                  <div className={css.scroll}>
                    <table className={css.table}>
                      <thead><tr><th>城市</th><th>对象</th><th>字段</th><th>变化</th></tr></thead>
                      <tbody>
                        {impact.cities.flatMap(city => city.objects.length === 0
                          ? [<tr key={city.versionId}><td>{city.city}</td><td colSpan={3} className={css.muted}>库对象没有变化{city.issues.length ? `（疑点 ${city.issues.map(i => `#${i.id}`).join('、')} 的决策文字更新）` : ''}</td></tr>]
                          : city.objects.flatMap(o => o.fields.map(f => (
                            <tr key={`${city.versionId}${o.id}${f.field}`}>
                              <td>{city.city}</td><td>{o.name}</td><td><code className={css.code}>{f.field}</code></td>
                              <td><code className={css.before}>{showValue(f.before, 120)}</code> <span aria-hidden>→</span> <code className={css.after}>{showValue(f.after, 120)}</code></td>
                            </tr>
                          ))))}
                      </tbody>
                    </table>
                  </div>
                )}
                {impact.engine.length > 0 ? (
                  <>
                    <p className={css.muted}>
                      样例城市（{impact.sample ?? '内置样例'}）重算：
                      {impact.engine.map(e => `${e.city} ${e.stations} 个站点中 ${e.changed} 个变化`).join('；')}。
                    </p>
                    {impact.engine.some(e => e.rows.length > 0) ? (
                      <div className={css.scroll}>
                        <table className={css.table}>
                          <thead><tr><th>城市</th><th>站点</th><th>总分</th><th>评级</th><th>奖金</th></tr></thead>
                          <tbody>
                            {impact.engine.flatMap(e => e.rows.slice(0, 12).map(r => (
                              <tr key={`${e.versionId}${r.station}`}>
                                <td>{e.city}</td><td>{r.name}</td>
                                <td>{arrow(num(r.total[0]), num(r.total[1]))}</td>
                                <td>{arrow(r.grade[0] ?? '—', r.grade[1] ?? '—')}</td>
                                <td>{arrow(num(r.net[0]), num(r.net[1]))}</td>
                              </tr>
                            )))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                  </>
                ) : null}
                {impact.testFiles.length > 0 ? (
                  <p className={css.muted}><span className={css.label}>可能写死了旧口径的测试　</span>{impact.testFiles.join('、')}</p>
                ) : null}
              </>
            )}
          {changedObjects === 0 && impact !== null && p.kind === 'decision' && p.status !== 'needs-patch' ? <p className={css.muted}>这条提案不会改变任何库对象。</p> : null}
          {p.validation.errors.length > 0 ? <ul className={css.errors}>{p.validation.errors.map(e => <li key={e}>{e}</li>)}</ul> : null}
          {p.validation.warnings.length > 0 ? <ul className={css.warnings}>{p.validation.warnings.map(w => <li key={w}>{w}</li>)}</ul> : null}
        </>
      ) : null}

      {p.status === 'applied' && p.result ? (
        <p className={css.result} data-tone="ok">
          已应用 · {p.result.cities.map(c => `${c.city} ${c.newChanges} 条变更记录`).join('、')} · 样例城市重算无误 · npm test {p.result.tests.pass} 项通过、{p.result.tests.fail} 项失败
        </p>
      ) : null}
      {p.status === 'failed' ? (
        <div className={css.result} data-tone="error">
          <strong>应用失败。</strong>{p.error}
          {p.rollback ? <div>已回退 {p.rollback.files} 个文件（决策表和各城市库），逐字节核对{p.rollback.verified ? '一致' : '未能确认一致，请检查 git status'}。</div> : <div>失败发生在写入之前，没有改动任何文件。</div>}
          {p.testTail ? <pre className={css.tail}>{p.testTail}</pre> : null}
        </div>
      ) : null}
      {p.status === 'rejected' && p.rejection ? <p className={css.result} data-tone="muted">已驳回：{p.rejection.reason}</p> : null}

      <footer className={css.footer}>
        <span className={css.meta}>{p.period} 决策表 · 应用需要经 dsh 审批，失败会整体回退</span>
        <span className={css.grow} />
        {ask === null && (p.status === 'pending' || p.status === 'needs-patch') ? (
          <>
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => { setAsk('reject') }}>驳回</Button>
            <Button size="sm" variant="primary" disabled={!actionable || busy !== null} onClick={() => { void confirm() }}>{busy === 'confirm' ? '确认中…' : '确认'}</Button>
          </>
        ) : null}
        {ask === null && canRevert ? <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => { setAsk('revert') }}>回滚</Button> : null}
      </footer>
      {ask !== null ? (
        <form
          className={css.reasonForm}
          aria-label={ask === 'reject' ? '驳回提案' : '回滚提案'}
          onSubmit={event => { event.preventDefault(); if (busy === null) void (ask === 'reject' ? reject() : revert()) }}
          onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setAsk(null); setReason('') } }}
        >
          <label htmlFor={reasonId} className={css.label}>{ask === 'reject' ? '驳回理由（会记录在提案里）' : '回滚理由：生成一条反向提案，把决策表改回应用之前的样子，仍需确认、审批并跑测试'}</label>
          <input id={reasonId} className={css.reasonInput} value={reason} autoFocus onChange={event => { setReason(event.target.value) }} placeholder={ask === 'reject' ? '例如：口径与原文一致，不需要改' : '例如：两倍计入不符合原文'} />
          <div className={css.reasonActions}>
            <Button size="sm" variant="outline" type="button" onClick={() => { setAsk(null); setReason('') }}>取消</Button>
            <Button size="sm" variant="primary" type="submit" disabled={busy !== null}>{busy === null ? (ask === 'reject' ? '确认驳回' : '生成回滚提案') : '处理中…'}</Button>
          </div>
        </form>
      ) : null}
      <div role="status" aria-live="polite" className={css.note} data-tone={note?.tone}>{note?.text ?? ''}</div>
    </section>
  )
}
