/** The three lists of 变更: weight deviations, proposals, and the change log. */
import { useState } from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import common from '../common/common.module.css'
import { Chips } from '../common/primitives.tsx'
import type { DeviationModel, LibraryModel, ProposalModel } from '../data/index.ts'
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

/** Proposals recorded in the change log. */
export function ProposalList({ rows }: { rows: ProposalModel[] }) {
  if (rows.length === 0) {
    return <p className={common.empty}>变更日志里没有关联提案的条目。提案文件（data/library/proposals/）尚未经 dsaLibrary 提供。</p>
  }
  return (
    <div className={common.stack}>
      {rows.map(p => (
        <div key={p.id} className={css.card}>
          <div className={common.row}>
            <span className={common.mono}>{p.id}</span>
            <span className={css.k}>{p.changes} 处修改 · {p.at}</span>
          </div>
          <div className={css.name}>{p.reason}</div>
        </div>
      ))}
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
