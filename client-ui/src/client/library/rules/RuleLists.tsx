/** The three lists of 规则: overrides, grade rules, and payout rules. */
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import common from '../common/common.module.css'
import { formatConf, ProvisionalMark } from '../common/primitives.tsx'
import { SourceDetails } from '../common/SourceBlocks.tsx'
import type { GradeModel, OverrideModel, PayoutModel } from '../data/index.ts'
import css from './rules.module.css'

const confClass = (value: number) => value < 0.7 ? css.confLow : undefined

/** Overrides, by priority. */
export function OverrideList({ rows }: { rows: OverrideModel[] }) {
  return (
    <div className={common.stack}>
      {rows.map(o => (
        <div key={o.id} className={css.card}>
          <div className={css.cols}>
            <div>
              <div className={css.name}>{o.name}</div>
              <div className={css.meta}>优先级 {o.priority} · 作用于{o.layer} · 置信度 <span className={confClass(o.conf)}>{formatConf(o.conf)}</span></div>
              <ProvisionalMark provenance={o} />
            </div>
            <div className={css.text}><span className={css.k}>条件　</span>{o.condition}</div>
            <div className={css.text}><span className={css.k}>变化　</span>{o.change || '—'}</div>
            <div className={css.text}><span className={css.k}>影响　</span>{o.targets.join('、') || '—'}</div>
          </div>
          <SourceDetails ids={o.sources} />
        </div>
      ))}
    </div>
  )
}

/** Grade rules with their lines and grades. */
export function GradeList({ rows }: { rows: GradeModel[] }) {
  return (
    <div className={css.pair}>
      {rows.map(g => (
        <div key={g.id} className={css.card}>
          <div className={common.row}>
            <h3 className={css.cardTitle}>{g.name}</h3>
            <span className={css.meta}>按{g.groupBy}分组 · {g.template} · 置信度 {formatConf(g.conf)}</span>
          </div>
          <ProvisionalMark provenance={g} />
          {g.deviated ? <p className={css.deviated}>偏离原文：强排按“{g.weight}”计权，原文为配送完成单量</p> : null}
          {g.lines.length > 0 ? (
            <div className={css.lines}>
              <span className={css.k}>站点难度</span><span className={css.k}>目标线</span><span className={css.k}>安全线</span>
              {g.lines.map(line => (
                <span key={line.group} className={css.lineRow}><span>{line.group}</span><span>{line.target}</span><span>{line.safety}</span></span>
              ))}
            </div>
          ) : null}
          <ul className={css.grades}>
            {g.grades.map(grade => <li key={grade.name}><strong>{grade.name}</strong>：{grade.rule}</li>)}
          </ul>
          <SourceDetails ids={g.sources} />
        </div>
      ))}
    </div>
  )
}

/** Payout rules. */
export function PayoutList({ rows }: { rows: PayoutModel[] }) {
  return (
    <div className={common.stack}>
      {rows.map(p => (
        <div key={p.id} className={css.card} data-deviated={p.deviated || undefined}>
          <div className={common.row}>
            <strong>{p.name}</strong>
            <Tag tone="neutral">{p.kind}</Tag>
            <span className={css.meta}>{p.template} · 置信度 <span className={confClass(p.conf)}>{formatConf(p.conf)}</span></span>
            {p.deviated ? <Tag tone="danger">偏离：按{p.weight}计权</Tag> : null}
            <ProvisionalMark provenance={p} />
          </div>
          <p className={css.text}>{p.formula}</p>
          <SourceDetails ids={p.sources} />
        </div>
      ))}
    </div>
  )
}
