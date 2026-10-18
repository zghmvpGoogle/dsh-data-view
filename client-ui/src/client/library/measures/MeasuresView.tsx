/** 度量与映射: each measure's scheme definition next to its field mapping. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { Tag } from '../../parts/Tag.tsx'
import { Chips, ConfBar, formatConf, Panel, ProvisionalMark } from '../common/primitives.tsx'
import { SourceBlocks } from '../common/SourceBlocks.tsx'
import type { ViewProps } from '../common/types.ts'
import { clip, useModel, type MeasureModel } from '../data/index.ts'
import type { MeasureFilter } from '../../store.ts'
import common from '../common/common.module.css'
import css from './measures.module.css'

/** Who proposed the mapping and when, when the row says. */
function mappingCredit(map: NonNullable<MeasureModel['mapping']>): string {
  const parts = [map.origin, map.updatedAt.slice(0, 16).replace('T', ' ')].filter(Boolean)
  return parts.length ? `（${parts.join('，')}）` : ''
}

/** State tag of a measure's mapping. */
function mappingState(m: MeasureModel, known: boolean): { tone: 'success' | 'info' | 'warning' | 'danger'; text: string } {
  const v = m.mapping?.verification
  if (!m.mapping) return { tone: 'warning', text: known ? '缺映射' : '未知' }
  if (!v) return { tone: 'info', text: '已映射 · 未验证' }
  if (!v.passed) return { tone: 'danger', text: '验证未通过' }
  return v.synthetic ? { tone: 'info', text: '合成数据验证' } : { tone: 'success', text: '已验证' }
}

function Detail({ measure, known }: { measure: MeasureModel; known: boolean }) {
  const map = measure.mapping
  return (
    <div className={css.detail}>
      <div>
        <div className={css.label}>映射</div>
        <p className={css.text}>
          {map
            ? `${map.table} · ${map.value}。${map.note}${mappingCredit(map)}`
            : known
              ? `还没有映射。依赖它的${measure.usedBy.join('、') || '指标'}计算时只能按假设处理，不能用“已映射的其他字段”替代。`
              : '映射数据没有经 dsaLibrary 提供，这里无法判断是否已映射。'}
        </p>
        <div className={css.label}>方案口径</div>
        <p className={css.text}>{measure.aggregation} · {measure.filter || '—'}</p>
        <div className={css.label}>方案口径出处</div>
        <SourceBlocks ids={measure.sources} />
      </div>
      <div>
        <div className={css.label}>验证</div>
        <p className={css.text}>{map?.verification ? map.verification.text : map ? '还没有验证：取数结果没有和样本或真值核对过。' : '没有映射，无从验证。'}</p>
        {map?.verification?.synthetic ? <p className={css.hint}>合成数据上的验证只说明取数逻辑对得上生成器的真值，不代表真实库的字段口径正确；接真实库后要重新验证并对账。</p> : null}
      </div>
    </div>
  )
}

/**
 * Render the measures view.
 * @param props - the shared view-state store.
 * @returns the view.
 */
export function MeasuresView({ useStore, actions }: ViewProps) {
  const model = useModel()
  const filter = useStore(state => state.measureFilter)
  const [open, setOpen] = useState('')
  const { measures, kpi } = model
  const known = kpi.mappingKnown
  const rows = measures.filter(m => filter === 'all' || (filter === 'unmapped' ? !m.mapping : !!m.mapping))
  const chips: { value: MeasureFilter; label: string }[] = [
    { value: 'all', label: `全部 ${measures.length}` },
    { value: 'unmapped', label: `无映射 ${measures.length - kpi.mapped}` },
    { value: 'mapped', label: `已映射 ${kpi.mapped}` },
  ]
  return (
    <Panel>
      <section aria-label="度量与映射">
        <div className={css.head}>
          <h2 className={common.panelTitle}>度量与字段映射</h2>
          <Chips options={chips} value={filter} onPick={value => { actions.patch({ measureFilter: value }) }} label="筛选" />
          <span className={css.hint}>没有映射的度量排在前面；映射只有通过样本、画像和对账才算验证。</span>
        </div>
        {known ? null : <p className={css.notice}>映射表尚未经 dsaLibrary 提供：下面的“无映射”只表示库内没有内嵌映射，并不代表 data/library/mappings.json 里没有。</p>}
        <div className={css.scroll}>
          <div className={css.table}>
            <div className={`${css.grid} ${css.thead}`}>
              <span>度量</span><span>方案口径（过滤条件）</span><span>字段映射</span><span>被谁引用</span><span title="抽取时对这条口径的把握，0–1；低于 0.7 的都有疑点说明">抽取置信度</span><span>状态</span>
            </div>
            {rows.map(m => (
              <div key={m.id} className={css.rowWrap}>
                <div className={css.grid}>
                  <span>
                    <span className={css.name}>{m.name}</span>
                    <span className={css.id}>{m.id}</span>
                  </span>
                  <span className={css.cell} title={m.filter}>{m.aggregation} · {clip(m.filter, 56)}</span>
                  <span className={`${css.cell} ${css.mono}`} data-missing={!m.mapping || undefined}>
                    {m.mapping ? `${m.mapping.table} · ${clip(m.mapping.value, 90)}` : '无映射'}
                  </span>
                  <span className={css.cell} title={m.usedBy.join('、')}>{clip(m.usedBy.join('、'), 40) || '—'}</span>
                  <span className={css.cell}><ConfBar value={m.conf} /> {formatConf(m.conf)}</span>
                  <span className={css.state}>
                    <span title={m.mapping?.verification?.text ?? undefined}><Tag tone={mappingState(m, known).tone}>{mappingState(m, known).text}</Tag></span>
                    <ProvisionalMark provenance={m} compact />
                    <Button size="sm" aria-expanded={open === m.id} onClick={() => { setOpen(open === m.id ? '' : m.id) }}>{open === m.id ? '收起' : '详情'}</Button>
                  </span>
                </div>
                {open === m.id ? <Detail measure={m} known={known} /> : null}
              </div>
            ))}
            {rows.length === 0 ? <p className={common.empty}>没有符合条件的度量。</p> : null}
          </div>
        </div>
      </section>
    </Panel>
  )
}
