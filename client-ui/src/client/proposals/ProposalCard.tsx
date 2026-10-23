/**
 * 决策修改提案: before and after, why, the patch as 对象 · 字段 · 原值 → 新值, and 确认 / 驳回.
 * The same card is the chat card of `decision_propose` / `decision_apply` and a row of the 变更 view.
 */
import { useContext, useEffect, useId, useState } from 'react'
import { Button, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ProposalView } from '@dsa/fixtures'
import { formatTime } from '../parts/terms.ts'
import { Badge, DecisionLabel, DisclosureRow, IdText, InfoTip, KeyValue, StatLine } from '../library/common/ui.tsx'
import { FoldText } from '../library/changes/FoldText.tsx'
import { deltaTone, signedNumber } from '../library/changes/fields.ts'
import { decisionsByKey, ModelContext, reloadCached, useDecisions, useProposals } from '../library/data/index.ts'
import { libraryRemote, type Proposal } from '../remote.ts'
import { confirmProposal, rejectProposal, rememberSession } from './actions.ts'
import { patchDiff } from './patch-diff.ts'
import { changeLines, linesFromCities, type ChangeLine } from './patch-lines.ts'
import { failedExplanation, statusBadge, statusDetail } from './status.ts'
import { cityNames, citiesText, groupCityMessages, groupLines, splitTechnical, technicalField } from '../views/compact.ts'
import { FixedHead } from '../lineage/LineagePopover.tsx'
import { PATCH_COLUMNS, proposalStationColumns } from '../lineage/fixed-columns.ts'
import css from './ProposalCard.module.css'

export { statusLabel } from './status.ts'

type Shown = ProposalView & Partial<Pick<Proposal, 'createdAt' | 'createdBy' | 'result' | 'error' | 'rollback' | 'testTail' | 'rejection' | 'approval' | 'reverts' | 'revertedBy'>>

const num = (value: number | null): string => (value === null ? '—' : String(Math.round(value * 100) / 100))
const toneClass = (value: number | null): string => {
  const tone = deltaTone(value)
  return tone === 'up' ? css.up ?? '' : tone === 'down' ? css.down ?? '' : css.flat ?? ''
}

function scoreDelta(impact: ProposalView['impact']): { changed: number; stations: number; delta: number | null } {
  if (!impact) return { changed: 0, stations: 0, delta: null }
  let changed = 0
  let stations = 0
  let delta = 0
  let any = false
  for (const city of impact.engine) {
    changed += city.changed
    stations += city.stations
    for (const row of city.rows) {
      const before = row.total[0]
      const after = row.total[1]
      if (before != null && after != null) {
        delta += after - before
        any = true
      }
    }
  }
  return { changed, stations, delta: any ? delta : null }
}

/** The cities a merged line applies to: “19 个城市”, every name in a tooltip. */
function Cities({ cities }: { cities: readonly string[] }) {
  const names = cityNames(cities)
  if (names.length === 0) return null
  if (names.length <= 2) return <span className={css.cities}>{names.join('、')}</span>
  return (
    <Tooltip label={names.join('、')} side="top" portal openOnClick maxWidth={320}>
      <button type="button" className={css.citiesButton}>{citiesText(cities)}</button>
    </Tooltip>
  )
}

function PatchTable({ lines, technical }: { lines: readonly { line: ChangeLine; cities: string[] }[]; technical?: boolean }) {
  if (lines.length === 0) return null
  return (
    <div className={css.tableWrap}>
      <table className={css.table}>
        <thead>
          <tr><th><FixedHead lineage={PATCH_COLUMNS} column="object">对象</FixedHead></th><th><FixedHead lineage={PATCH_COLUMNS} column="field">字段</FixedHead></th><th><FixedHead lineage={PATCH_COLUMNS} column="change">原值 → 新值</FixedHead></th></tr>
        </thead>
        <tbody>
          {lines.map(({ line: row, cities }) => (
            <tr key={row.key}>
              <td data-label="对象">
                <span className={css.objectName}>{row.objectName}</span>
                {row.showId ? <IdText value={row.objectId} label={row.objectName} /> : null}
                <Cities cities={cities} />
              </td>
              <td data-label="字段" className={css.field}>{technical ? technicalField(row) : row.field}</td>
              <td data-label="原值 → 新值">
                <span className={css.before}><FoldText text={row.before} /></span>
                <span aria-hidden> → </span>
                <FoldText text={row.after} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * Render a proposal.
 * @param props.proposal - the snapshot from the tool result, or the stored proposal.
 * @param props.sessionId - conversation the card is in; confirm asks for approval there.
 * @param props.compact - fold the details until opened (the 提案 tab list).
 * @returns the card.
 */
export function ProposalCard({ proposal: snapshot, sessionId, compact }: { proposal: ProposalView; sessionId?: string; compact?: boolean }) {
  const live = useProposals()
  const stored = live.data?.find(item => item.id === snapshot.id)
  const p: Shown = (stored as Shown | undefined) ?? snapshot
  const model = useContext(ModelContext)
  const decisions = useDecisions(p.period || null)
  const entry = decisionsByKey(decisions.data).get(p.key)
  const [busy, setBusy] = useState<'confirm' | 'reject' | 'revert' | null>(null)
  const [ask, setAsk] = useState<'reject' | 'revert' | null>(null)
  const [reason, setReason] = useState('')
  const reasonId = useId()
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [open, setOpen] = useState(!compact)
  const [stationsOpen, setStationsOpen] = useState(false)
  useEffect(() => { if (sessionId) rememberSession(sessionId) }, [sessionId])
  useEffect(() => { reloadCached('proposals') }, [snapshot.id, snapshot.status])

  const badge = statusBadge(p.status, Boolean(p.revertedBy))
  const extra = p.kind === 'interpretation'
    ? { label: '引擎口径', tone: 'neutral' as const }
    : p.reverts && !p.revertedBy
      ? { label: '回滚', tone: 'warn' as const }
      : null
  const nameOf = (id: string): string => {
    const fromModel = model?.nameOf(id)
    if (fromModel && fromModel !== id) return fromModel
    return id
  }
  const diff = patchDiff(p.before.patches, p.after.patches)
  const patchLines = changeLines(diff, nameOf)
  const cityLines = p.impact ? linesFromCities(p.impact.cities, nameOf) : []
  const lines = cityLines.length > 0 ? cityLines : patchLines
  // The same change in every city is one line; the formula's tree and dependency lists fold under it.
  const grouped = splitTechnical(groupLines(lines).map(group => ({ ...group, objectName: group.line.objectName, path: group.line.path, before: group.line.before, after: group.line.after })))
  const notes = groupCityMessages(p.validation.warnings)
  const textChanged = p.before.decision !== p.after.decision
  const rationaleChanged = p.before.rationale !== p.after.rationale
  const impact = p.impact
  const stats = scoreDelta(impact)
  const actionable = p.status === 'pending' && p.validation.ok
  const scoreTone = deltaTone(stats.delta) === 'up' ? 'ok' as const : deltaTone(stats.delta) === 'down' ? 'error' as const : 'neutral' as const

  const confirm = async () => {
    setBusy('confirm'); setNote(null)
    try {
      const outcome = await confirmProposal(p.id, sessionId)
      setNote(outcome.kind === 'applied'
        ? { tone: 'ok', text: outcome.proposal.status === 'applied' ? '已应用。' : '应用失败。原因见下方。' }
        : { tone: 'ok', text: '已在对话里发出确认。请在对话中允许审批，应用才会开始。' })
    } catch (error) {
      setNote({ tone: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally { setBusy(null) }
  }
  const reject = async () => {
    setBusy('reject'); setNote(null)
    try {
      await rejectProposal(p.id, reason)
      setNote({ tone: 'ok', text: '已驳回，决策和库都没有变化。' })
      setAsk(null); setReason('')
    } catch (error) {
      setNote({ tone: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally { setBusy(null) }
  }
  const revert = async () => {
    setBusy('revert'); setNote(null)
    try {
      await libraryRemote().revertProposal(p.id, reason.trim() || '用户在界面上要求回滚')
      reloadCached('proposals')
      setNote({ tone: 'ok', text: '已生成回滚提案（待确认）。到待确认的卡片上确认，审批后才会改回去。' })
      setAsk(null); setReason('')
    } catch (error) {
      setNote({ tone: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally { setBusy(null) }
  }
  const canRevert = p.status === 'applied' && !p.revertedBy
  const stationRows = impact?.engine.flatMap(city => city.rows.map(row => ({ city: city.city, row }))) ?? []
  const shownStations = stationsOpen ? stationRows : stationRows.slice(0, 5)
  const stationLineage = proposalStationColumns(impact?.engine[0]?.versionId)
  const failedText = p.status === 'failed' ? failedExplanation(p.error, p.testTail) : ''
  const failedSentence = /[。！？.!?]$/.test(failedText) ? failedText : `${failedText}。`

  return (
    <section className={css.card} data-proposal={p.id} data-status={p.status} {...(p.revertedBy ? { 'data-reverted': '' } : {})} aria-label="决策修改提案">
      <header className={css.header}>
        <div className={css.titleRow}>
          <h3 className={css.title}>决策修改提案</h3>
          <Badge tone={badge.tone}>{badge.label}</Badge>
          {extra ? <Badge tone={extra.tone}>{extra.label}</Badge> : null}
          <p className={css.meta} data-end>
            <span>{p.createdBy === 'user' ? '用户提出' : '助手提出'}</span>
            {p.createdAt ? <span>{formatTime(p.createdAt)}</span> : null}
            <InfoTip label="提案编号" text={`提案编号 ${p.id}`} />
          </p>
        </div>
        <DecisionLabel decisionKey={p.key} title={entry?.title} text={entry?.decision ?? p.before.decision} />
      </header>

      {p.status === 'needs-patch' ? <p className={css.callout} data-tone="warn">{statusDetail('needs-patch')}。</p> : null}
      {p.status === 'failed' ? (
        <section className={css.callout} data-tone="error" aria-label="应用失败">
          <p>{failedSentence}</p>
          {p.testTail ? (
            <details className={css.details}>
              <summary>展开检查输出</summary>
              <pre className={css.tail}>{p.testTail}</pre>
            </details>
          ) : null}
        </section>
      ) : null}

      <blockquote className={compact && !open ? css.feedbackClamp : css.feedback}>
        <span className={css.label}>用户反馈</span>
        {p.feedback}
      </blockquote>

      {impact && open ? (
        <StatLine items={[
          { label: '受影响站点', value: String(stats.changed), note: stats.stations ? `共 ${stats.stations} 个样例站点` : '样例尚未重算', tone: stats.changed > 0 ? 'warn' : 'neutral' },
          { label: '总分变化', value: signedNumber(stats.delta, 2), note: '样例站点合计', tone: scoreTone },
        ]} />
      ) : null}
      {impact && !open ? (
        <p className={css.muted}>受影响站点 {stats.changed}，总分变化 {signedNumber(stats.delta, 2)}。</p>
      ) : null}

      {compact ? (
        <Button size="sm" variant="outline" className={css.toggle} onClick={() => { setOpen(value => !value) }} aria-expanded={open}>
          {open ? '收起详情' : '展开详情'}
        </Button>
      ) : null}

      {open ? (
        <>
          <div className={css.pair}>
            <div className={css.box}>
              <div className={css.label}>现行口径</div>
              <p className={css.text}>{p.before.decision}</p>
            </div>
            <div className={css.box} data-after>
              <div className={css.label}>提议口径</div>
              <p className={css.text}>{textChanged ? p.after.decision : '决策文字不变'}</p>
            </div>
          </div>
          {impact == null ? <p className={css.muted}>还没有算出影响。</p> : null}
          {lines.length > 0 ? (
            <section className={css.section} aria-label="修改操作">
              <h4 className={css.sub}>修改操作{lines.length > grouped.main.length ? <span className={css.subNote}>共 {lines.length} 项，同样的修改已合并</span> : null}</h4>
              <PatchTable lines={grouped.main} />
            </section>
          ) : p.status === 'needs-patch' ? null : (
            <>
              <h4 className={css.sub}>修改操作</h4>
              <p className={css.muted}>没有改字段，只改了决策文字。</p>
            </>
          )}
          {p.validation.errors.length > 0 ? <ul className={css.errors}>{p.validation.errors.map(item => <li key={item}>{item}</li>)}</ul> : null}

          <DisclosureRow items={[
            {
              id: 'technical',
              label: `另有 ${grouped.technical.length} 项结构修改（${[...new Set(grouped.technical.map(item => technicalField(item.line)))].join('、')}）`,
              openLabel: '收起结构修改',
              content: grouped.technical.length ? <PatchTable lines={grouped.technical} technical /> : null,
            },
            {
              id: 'rationale',
              label: rationaleChanged ? '理由的变化' : '理由',
              openLabel: '收起理由',
              content: rationaleChanged ? (
                <div className={css.pair}>
                  <div className={css.box}><div className={css.label}>现行理由</div><p className={css.text}>{p.before.rationale}</p></div>
                  <div className={css.box} data-after><div className={css.label}>提议理由</div><p className={css.text}>{p.after.rationale}</p></div>
                </div>
              ) : p.after.rationale ? <p className={css.muted}>{p.after.rationale}</p> : null,
            },
            {
              id: 'stations',
              label: `样例站点 ${stationRows.length} 个`,
              openLabel: '收起样例站点',
              content: impact && stationRows.length > 0 ? (
                <>
                  <div className={css.tableWrap}>
                    <table className={css.table}>
                      <thead>
                        <tr>
                          <th><FixedHead lineage={stationLineage} column="station">站点</FixedHead></th>
                          <th className={css.num}><FixedHead lineage={stationLineage} column="total">总分</FixedHead></th>
                          <th><FixedHead lineage={stationLineage} column="grade">评级</FixedHead></th>
                          <th className={css.num}><FixedHead lineage={stationLineage} column="net">奖金</FixedHead></th>
                        </tr>
                      </thead>
                      <tbody>
                        {shownStations.map(({ city, row }) => {
                          const totalDelta = row.total[0] != null && row.total[1] != null ? row.total[1] - row.total[0] : null
                          const netDelta = row.net[0] != null && row.net[1] != null ? row.net[1] - row.net[0] : null
                          return (
                            <tr key={`${city}${row.station}`}>
                              <td data-label="站点">{row.name}</td>
                              <td data-label="总分" className={`${css.num} ${toneClass(totalDelta)}`}>
                                {num(row.total[0])} → {num(row.total[1])}
                                {totalDelta != null && totalDelta !== 0 ? ` ${signedNumber(totalDelta, 2)}` : ''}
                              </td>
                              <td data-label="评级">{row.grade[0] ?? '—'} → {row.grade[1] ?? '—'}</td>
                              <td data-label="奖金" className={`${css.num} ${toneClass(netDelta)}`}>
                                {num(row.net[0])} → {num(row.net[1])}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                  {stationRows.length > 5 ? (
                    <button type="button" className={css.more} aria-expanded={stationsOpen} onClick={() => { setStationsOpen(value => !value) }}>
                      {stationsOpen ? '收起，只看前 5 个' : `展开其余 ${stationRows.length - 5} 个站点`}
                    </button>
                  ) : null}
                </>
              ) : null,
            },
          ]} />

          {notes.length > 0 || (impact && impact.testFiles.length > 0) ? (
            <ul className={css.warnings}>
              {notes.map(item => (
                <li key={item.text}>{item.cities.length ? <><Cities cities={item.cities} />：</> : null}{item.text}</li>
              ))}
              {impact && impact.testFiles.length > 0 ? (
                <li>
                  有 {impact.testFiles.length} 个检查文件可能仍按旧口径编写
                  <InfoTip label="检查文件" text={impact.testFiles.join('、')} />
                </li>
              ) : null}
            </ul>
          ) : null}
        </>
      ) : null}

      {p.status === 'applied' && p.result && !p.revertedBy ? (
        <p className={css.callout} data-tone="ok">
          已应用。{p.result.cities.map(city => `${city.city}写入 ${city.newChanges} 条变更`).join('、')}。样例城市重算通过。检查 {p.result.tests.pass} 项通过{p.result.tests.fail ? `、${p.result.tests.fail} 项未通过` : ''}。
        </p>
      ) : null}
      {p.status === 'rejected' && p.rejection ? (
        <section className={css.callout} data-tone="neutral" aria-label="驳回原因">
          <h4 className={css.sub}>驳回原因</h4>
          <p>{p.rejection.reason}</p>
          <p className={css.meta}>{formatTime(p.rejection.at)}</p>
        </section>
      ) : null}
      {p.revertedBy ? (
        <section className={css.callout} data-tone="neutral" aria-label="回滚说明">
          <h4 className={css.sub}>回滚说明</h4>
          <p>这条修改已被撤回。</p>
          <IdText value={p.revertedBy} label="回滚提案" />
        </section>
      ) : null}
      {p.reverts && open ? (
        <KeyValue rows={[{ label: '回滚自', value: <IdText value={p.reverts} label="原提案" /> }]} />
      ) : null}

      <footer className={css.footer}>
        <span className={css.meta}>{p.period} · 应用需要审批，失败会整单撤回</span>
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
          <label htmlFor={reasonId} className={css.label}>{ask === 'reject' ? '驳回理由（会记在提案里）' : '回滚理由：生成一条反向提案，改回应用之前的样子，仍需确认和审批'}</label>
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
