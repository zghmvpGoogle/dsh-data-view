/** The three lists of 规则: overrides, grade rules, and payout rules. */
import { useState, type ReactNode } from 'react'
import { termOf } from '../../parts/terms.ts'
import { SourceDetails } from '../common/SourceBlocks.tsx'
import { DecisionLabel, EmptyState, IdText, KeyValue } from '../common/ui.tsx'
import { decisionsByKey, useDecisions, useModel, type DecisionEntry, type GradeModel, type OverrideModel, type PayoutModel, type Provenance } from '../data/index.ts'
import css from './rules.module.css'
import { actOn, confNeedsReview, confText, impactClip, looksLikeId } from './present.ts'

function useDecisionMap(): Map<string, DecisionEntry> {
  const period = useModel().entry?.period ?? ''
  const table = useDecisions(period || null)
  return decisionsByKey(table.data)
}

function Conf({ value }: { value: number }) {
  const low = confNeedsReview(value)
  return (
    <span className={low ? css.confLow : css.conf} {...(low ? { title: '低于 0.7，需要核对' } : {})}>
      {confText(value)}
      {low ? <span className={css.srOnly}>，需注意</span> : null}
    </span>
  )
}

/** One KeyValue row. Several decisions stack, one per line, under the same label. */
function decisionRow(row: Provenance, byKey: Map<string, DecisionEntry>): { label: string; value: ReactNode } | null {
  if (!row.provisional) return null
  if (row.decisionKeys.length === 0) return { label: '代确认决策', value: <span className={css.prose}>代确认（暂定）</span> }
  return {
    label: '代确认决策',
    value: (
      <div className={css.decisionLines}>
        {row.decisionKeys.map(key => {
          const entry = byKey.get(key)
          return <DecisionLabel key={key} decisionKey={key} title={entry?.title} text={entry?.decision} />
        })}
      </div>
    ),
  }
}

function withDecision(
  rows: { label: string; value: ReactNode }[],
  row: Provenance,
  byKey: Map<string, DecisionEntry>,
): { label: string; value: ReactNode }[] {
  const extra = decisionRow(row, byKey)
  return extra ? [...rows, extra] : rows
}

function CardSources({ ids }: { ids: readonly string[] }) {
  if (ids.length === 0) return null
  return (
    <div className={css.sources}>
      <SourceDetails ids={ids} />
    </div>
  )
}

function Impacts({ items }: { items: readonly string[] }) {
  const [open, setOpen] = useState(false)
  const clip = impactClip(items)
  if (items.length === 0) return null
  const shown = open ? items : clip.shown
  const hidden = items.slice(clip.shown.length).join('、')
  return (
    <div className={css.impacts}>
      <span className={css.impactLabel}>影响</span>
      <ul className={css.tags}>
        {shown.map((item, index) => (
          <li key={`${item}\0${index}`} className={css.tagItem}>
            {looksLikeId(item)
              ? <IdText value={item} label="未命名对象" />
              : <span className={css.tag} title={item}>{item}</span>}
          </li>
        ))}
      </ul>
      {clip.rest > 0 ? (
        <button
          type="button"
          className={css.more}
          aria-expanded={open}
          {...(hidden ? { title: hidden } : {})}
          onClick={() => { setOpen(value => !value) }}
        >
          {open ? '收起' : `等 ${clip.rest} 项`}
        </button>
      ) : null}
    </div>
  )
}

function RuleCard({ name, meta, deviated = false, children }: {
  name: string
  meta: ReactNode
  deviated?: boolean
  children: ReactNode
}) {
  return (
    <article className={css.card} aria-label={name} {...(deviated ? { 'data-deviated': '' } : {})}>
      <header className={css.head}>
        <h3 className={css.cardTitle}>{name}</h3>
        <p className={css.meta}>{meta}</p>
      </header>
      {children}
    </article>
  )
}

/** Overrides, by priority. */
export function OverrideList({ rows }: { rows: OverrideModel[] }) {
  const byKey = useDecisionMap()
  if (rows.length === 0) return <EmptyState>没有覆盖规则。</EmptyState>
  return (
    <div className={css.grid} aria-label="覆盖规则">
      {rows.map(row => (
        <RuleCard
          key={row.id}
          name={row.name}
          deviated={false}
          meta={<>优先级 <span className={css.num}>{row.priority}</span> · 作用于{actOn(row.layer)} · 置信度 <Conf value={row.conf} /></>}
        >
          <KeyValue rows={withDecision([
            { label: '条件', value: <span className={css.prose}>{row.condition || '—'}</span> },
            { label: '变化', value: <span className={css.prose}>{row.change || '—'}</span> },
          ], row, byKey)} />
          <Impacts items={row.targets} />
          <CardSources ids={row.sources} />
        </RuleCard>
      ))}
    </div>
  )
}

function Lines({ rows }: { rows: GradeModel['lines'] }) {
  if (rows.length === 0) return null
  return (
    <div className={css.block}>
      <div className={css.blockLabel}>分数线</div>
      <table className={css.lines}>
        <caption className={css.srOnly}>按站点难度的目标线与安全线</caption>
        <thead>
          <tr>
            <th scope="col">站点难度</th>
            <th scope="col" className={css.numCol}>目标线</th>
            <th scope="col" className={css.numCol}>安全线</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((line, index) => (
            <tr key={`${line.group}\0${index}`}>
              <th scope="row">{line.group || '—'}</th>
              <td className={css.numCol}>{Number.isFinite(line.target) ? String(line.target) : '—'}</td>
              <td className={css.numCol}>{Number.isFinite(line.safety) ? String(line.safety) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Grade rules with their lines and grades. */
export function GradeList({ rows }: { rows: GradeModel[] }) {
  const byKey = useDecisionMap()
  if (rows.length === 0) return <EmptyState>没有评级规则。</EmptyState>
  return (
    <div className={css.grid} aria-label="评级规则">
      {rows.map(row => {
        const decision = decisionRow(row, byKey)
        return (
          <RuleCard
            key={row.id}
            name={row.name}
            deviated={row.deviated}
            meta={<>按{termOf(row.groupBy)}分组 · {termOf(row.template)} · 置信度 <Conf value={row.conf} /></>}
          >
            {row.deviated ? <p className={css.warn}>偏离原文：强排按「{row.weight}」计权，原文为配送完成单量。</p> : null}
            {row.weight && !row.deviated ? (
              <KeyValue rows={decision
                ? [{ label: '计权', value: <span className={css.prose}>{row.weight}</span> }, decision]
                : [{ label: '计权', value: <span className={css.prose}>{row.weight}</span> }]}
              />
            ) : null}
            <Lines rows={row.lines} />
            {row.grades.length > 0 ? (
              <div className={css.block}>
                <div className={css.blockLabel}>评级</div>
                <KeyValue rows={row.grades.map(grade => ({ label: grade.name, value: <span className={css.prose}>{grade.rule}</span> }))} />
              </div>
            ) : null}
            {!(row.weight && !row.deviated) && decision ? <KeyValue rows={[decision]} /> : null}
            <CardSources ids={row.sources} />
          </RuleCard>
        )
      })}
    </div>
  )
}

/** Payout rules. */
export function PayoutList({ rows }: { rows: PayoutModel[] }) {
  const byKey = useDecisionMap()
  if (rows.length === 0) return <EmptyState>没有奖惩规则。</EmptyState>
  return (
    <div className={css.grid} aria-label="奖惩规则">
      {rows.map(row => (
        <RuleCard
          key={row.id}
          name={row.name}
          deviated={row.deviated}
          meta={<>{termOf(row.kind)} · {termOf(row.template)} · 置信度 <Conf value={row.conf} /></>}
        >
          {row.deviated ? <p className={css.warn}>偏离原文：按「{row.weight}」计权。</p> : null}
          <KeyValue rows={withDecision([
            { label: '公式', value: <span className={css.prose}>{row.formula || '—'}</span> },
            ...(row.weight && !row.deviated ? [{ label: '计权', value: <span className={css.prose}>{row.weight}</span> }] : []),
          ], row, byKey)} />
          <CardSources ids={row.sources} />
        </RuleCard>
      ))}
    </div>
  )
}
