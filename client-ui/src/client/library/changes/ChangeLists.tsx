/** The three lists of 变更: weight deviations, proposals, and the change log. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { Tag } from '../../parts/Tag.tsx'
import common from '../common/common.module.css'
import { Chips } from '../common/primitives.tsx'
import type { ProposalView } from '@dsa/fixtures'
import { ProposalCard } from '../../proposals/ProposalCard.tsx'
import { useProposals, type DeviationModel, type LibraryModel, type ProposalModel } from '../data/index.ts'
import css from './changes.module.css'

/** Deviations from the scheme's own weighting. */
export function DeviationList({ rows }: { rows: DeviationModel[] }) {
  if (rows.length === 0) return <p className={common.empty}>这个方案没有登记的偏离。</p>
  return (
    <div className={common.stack}>
      {rows.map(d => (
        <div key={d.id} className={`${css.card} ${css.deviation}`}>
          <div className={common.row}>
            <h3 className={css.cardTitle}>{d.before} → {d.after}</h3>
            <Tag tone="danger">偏离原文</Tag>
          </div>
          <div className={css.pair}>
            <div className={css.box}><div className={css.k}>原文</div><p className={css.text}>{d.original}</p></div>
            <div className={css.box}><div className={css.k}>实际执行</div><p className={css.text}>强排与奖金按“{d.after}”计权（原为“{d.before}”）</p></div>
          </div>
          <p className={css.text}><span className={css.k}>影响　</span>{d.targets.join('、')}</p>
          <p className={css.text}><span className={css.k}>理由　</span>{d.reason}{d.proposal ? `（提案 ${d.proposal} · ${d.at.slice(0, 16).replace('T', ' ')}）` : ''}</p>
        </div>
      ))}
    </div>
  )
}

/** Decision-change proposals (data/library/proposals/dp-*.json), then the library proposals recorded in the change log. */
export function ProposalList({ rows }: { rows: ProposalModel[] }) {
  const proposals = useProposals()
  const list = proposals.data ?? []
  const open = list.filter(p => p.status === 'pending' || p.status === 'needs-patch').length
  return (
    <div className={common.stack}>
      <p className={css.banner}>
        决策修改提案来自对话里的“决策修改提案”卡片，或审核队列里的“提出异议”。确认后由 dsh 审批，应用到决策表和各城市库并跑测试，失败整体回退。
        {open > 0 ? ` 现有 ${open} 条待处理。` : ''}
      </p>
      {proposals.error ? <p className={common.empty}>读取提案失败：{proposals.error.message}</p> : null}
      {!proposals.error && !proposals.loading && list.length === 0 ? <p className={common.empty}>还没有决策修改提案。</p> : null}
      {list.map(p => <ProposalCard key={p.id} proposal={p as unknown as ProposalView} compact={p.status !== 'pending' && p.status !== 'needs-patch'} />)}
      {rows.length > 0 ? (
        <>
          <h3 className={css.cardTitle}>库提案记录（来自变更日志）</h3>
          {rows.map(p => (
            <div key={p.id} className={css.card}>
              <div className={common.row}>
                <span className={common.mono}>{p.id}</span>
                <span className={css.k}>{p.changes} 处修改 · {p.at}</span>
              </div>
              <div className={css.name}>{p.reason}</div>
            </div>
          ))}
        </>
      ) : null}
    </div>
  )
}

type LogFilter = 'all' | 'decisions'

/** The change log, newest first; `代确认` narrows it to entries made by decisions. */
export function ChangeLog({ model }: { model: LibraryModel }) {
  const [filter, setFilter] = useState<LogFilter>('all')
  const [all, setAll] = useState(false)
  const rows = model.log.filter(row => filter === 'all' || row.origin === 'assistant')
  const shown = all ? rows : rows.slice(0, 60)
  const chips: { value: LogFilter; label: string }[] = [
    { value: 'all', label: `全部 ${model.log.length}` },
    { value: 'decisions', label: `代确认 ${model.log.filter(r => r.origin === 'assistant').length}` },
  ]
  return (
    <div className={css.card}>
      <p className={css.banner}>另有 {model.kpi.statusChanges} 条状态确认未列出。</p>
      <Chips options={chips} value={filter} onPick={value => { setFilter(value) }} label="筛选" />
      <div className={common.stack}>
        {shown.map(row => (
          <div key={row.seq} className={css.logRow}>
            <span className={css.k}>#{row.seq}</span>
            <span className={css.k}>{row.time}</span>
            <span>
              <strong className={css.name}>{row.target}</strong>
              <span className={`${css.k} ${common.mono} ${css.block}`}>{row.field}</span>
            </span>
            <span className={css.text}>
              <span className={css.strike}>{row.before}</span> → {row.after}
              <span className={`${css.k} ${css.block}`}>
                {row.reason} · {row.origin === 'assistant' ? '代确认' : row.origin}
                {row.decisionKey ? <> · <code className={common.key}>{row.decisionKey}</code></> : null}
              </span>
            </span>
          </div>
        ))}
      </div>
      {!all && rows.length > shown.length ? <Button size="sm" onClick={() => { setAll(true) }}>显示全部 {rows.length} 条</Button> : null}
    </div>
  )
}
