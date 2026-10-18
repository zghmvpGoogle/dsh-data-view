/** 总览: key numbers, release gates, what blocks release, issue kinds, and the status ladder. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { Tag } from '../../parts/Tag.tsx'
import { Gates } from '../common/Gates.tsx'
import { Panel } from '../common/primitives.tsx'
import type { ViewProps } from '../common/types.ts'
import { rankOf, useModel, useReconciliations, useReviews } from '../data/index.ts'
import { useDataSource } from '../results/hooks.ts'
import { deriveBlockers, type Blocker } from './blockers.ts'
import { coverageOf, mappingTile, reconcileGate, reconcileTile } from './source.ts'
import css from './OverviewView.module.css'

const TONE = { danger: 'danger', warning: 'warning', neutral: 'neutral' } as const

/**
 * Render the overview of the selected library.
 * @param props - the shared view-state store.
 * @returns the view.
 */
export function OverviewView({ actions }: ViewProps) {
  const model = useModel()
  const { kpi } = model
  const source = useDataSource(0).data
  const coverage = coverageOf(model, source)
  const blockers = deriveBlockers(model, coverage)
  const reviewed = Object.entries(useReviews().data?.objects ?? {}).filter(([id]) => model.items.some(item => item.id === id))
  const atLeast = (rank: number): number => reviewed.filter(([, r]) => rankOf(r.step) >= rank).length
  const latest = useReconciliations().data?.[0]
  // The 历史对账 gate follows the latest reconciliation: done when it met the 99.5% line on real data, active otherwise.
  const gates = model.gates.map(g => (g.label === '历史对账' && latest ? { ...g, ...reconcileGate(latest) } : g))
  const gatesDone = gates.filter(g => g.state === 'done').length
  const unmapped = coverage ? coverage.total - coverage.covered : kpi.measures - kpi.mapped
  const open = kpi.issues - kpi.issuesDecided
  const errors = model.issues.filter(i => i.severity === 'error').length
  const tiles = [
    kpi.provisional
      ? { label: '考核项已确认', value: `${model.items.length} / ${model.items.length}`, sub: `全库 ${kpi.objects} 个对象由助手代确认（暂定）`, tone: 'warn' }
      : { label: '考核项已确认', value: `0 / ${model.items.length}`, sub: `全库 ${kpi.objects} 个对象待核对`, tone: 'plain' },
    { label: '人工核对', value: `${atLeast(1)} / ${model.items.length}`, sub: `已核对原文 ${atLeast(1)} · 已验证 ${atLeast(2)} · 已发布 ${atLeast(3)}`, tone: atLeast(1) ? 'ok' : 'plain' },
    { label: '待决疑点', value: String(open), sub: `共 ${kpi.issues} 个，错误级 ${errors} 个`, tone: open ? 'warn' : 'ok' },
    mappingTile(kpi, coverage),
    { label: '用例可执行', value: `${kpi.tests.executable} / ${kpi.tests.total}`, sub: kpi.tests.passed === kpi.tests.executable ? '可执行的全部通过' : `通过 ${kpi.tests.passed}`, tone: kpi.tests.executable < kpi.tests.total ? 'warn' : 'ok' },
    { label: '偏离原文', value: String(model.deviations.length), sub: model.deviations.length ? '口径与原文不一致' : '没有登记的偏离', tone: model.deviations.length ? 'bad' : 'ok' },
    reconcileTile(latest),
  ]
  const kinds = new Map<string, number>()
  for (const issue of model.issues) kinds.set(issue.kind, (kinds.get(issue.kind) ?? 0) + 1)
  const kindRows = [...kinds].sort((a, b) => b[1] - a[1])
  const maxKind = kindRows[0]?.[1] ?? 1
  const go = (blocker: Blocker) => {
    if (blocker.go.measureFilter) actions.patch({ measureFilter: blocker.go.measureFilter })
    if (blocker.go.itemCategory) actions.patch({ itemCategory: blocker.go.itemCategory })
    actions.focus(blocker.go.view, blocker.go.target)
  }
  return (
    <section className={css.view} aria-label="总览">
      <div className={css.tiles}>
        {tiles.map(tile => (
          <div key={tile.label} className={css.tile}>
            <div className={css.tileLabel}>{tile.label}</div>
            <div className={css.tileValue} data-tone={tile.tone}>{tile.value}</div>
            <div className={css.tileSub}>{tile.sub}</div>
          </div>
        ))}
      </div>

      {source ? (
        <Panel title="数据来源">
          <div className={css.sourceRow}>
            <div className={css.sourceText}>
              <div className={css.blockerTitle}>
                {source.kind === 'sample' ? '样例城市' : source.label}
                {' '}
                <Tag tone={source.kind === 'sample' || source.synthetic ? 'warning' : 'neutral'}>{source.kind === 'sample' ? '样例数据' : source.synthetic ? '合成数据' : '数仓'}</Tag>
              </div>
              <div className={css.lead}>
                {source.error
                  ? `数据源不可用：${source.error}`
                  : source.kind === 'sample'
                    ? '没有接数据源，计算用内置样例城市（构造值，只用于演示）。'
                    : `${source.note}${coverage ? `；映射覆盖 ${coverage.covered} / ${coverage.total} 个度量${coverage.missing.length ? `，缺 ${coverage.missing.slice(0, 3).join('、')}${coverage.missing.length > 3 ? '等' : ''}` : ''}` : ''}`}
              </div>
            </div>
            <Button size="sm" onClick={() => { actions.setView('results') }}>查看考核结果</Button>
          </div>
        </Panel>
      ) : null}

      <Panel title="发布门禁">
        <p className={css.lead}>门禁通过 {gatesDone} / {gates.length}。</p>
        <Gates gates={gates} />
      </Panel>

      <Panel title="发布前需要解决">
        <ul className={css.blockers}>
          {blockers.map(blocker => (
            <li key={blocker.title} className={css.blocker}>
              <Tag tone={TONE[blocker.tone]}>{blocker.tag}</Tag>
              <div className={css.blockerText}>
                <div className={css.blockerTitle}>{blocker.title}</div>
                <div className={css.lead}>{blocker.detail}</div>
              </div>
              <Button size="sm" onClick={() => { go(blocker) }}>{blocker.action}</Button>
            </li>
          ))}
          {blockers.length === 0 ? <li className={css.lead}>没有待解决的事项。</li> : null}
        </ul>
      </Panel>

      <div className={css.pair}>
        <Panel title="疑点类型">
          {kindRows.map(([kind, count]) => (
            <div key={kind} className={css.kindRow}>
              <span className={css.kindName}>{kind}</span>
              <span className={css.kindTrack}><span className={css.kindFill} style={{ width: `${Math.round(count / maxKind * 100)}%` }} /></span>
              <span className={css.kindCount}>{count} 个</span>
            </div>
          ))}
        </Panel>
        <Panel title="确认状态">
          {kpi.provisional ? (
            <>
              <p className={css.para}>本库已由助手按你的授权代为确认：{kpi.objects} 个对象、{kpi.resolved} 条疑点全部确认，每条决策都写明理由，属于<strong>暂定口径</strong>。</p>
              <p className={css.para}>决策表在 {model.decisionsFile || 'data/library/decisions/'}；对话中发现问题时改决策表，再用 apply-decisions.mjs 重新应用。</p>
              {model.confirmationNote ? <p className={css.lead}>{model.confirmationNote}</p> : null}
            </>
          ) : (
            <p className={css.para}>本库尚未代确认：{kpi.objects} 个对象待核对，{open} 条疑点待决策。</p>
          )}
          <div className={css.ladder}>
            <span>○ 已抽取</span><span aria-hidden>→</span><span>◐ 已核对原文</span><span aria-hidden>→</span>
            <span>● 已验证</span><span aria-hidden>→</span><span>★ 已发布</span>
          </div>
          {unmapped > 0 && (coverage || kpi.mappingKnown) ? <p className={css.lead}>{unmapped} 个度量缺字段映射{coverage ? `（${coverage.label}）` : ''}。</p> : null}
        </Panel>
      </div>
    </section>
  )
}
