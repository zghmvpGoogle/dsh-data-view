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

function Detail({ measure, known }: { measure: MeasureModel; known: boolean }) {
  const map = measure.mapping
  return (
    <div className={css.detail}>
      <div>
        <div className={css.label}>映射</div>
        <p className={css.text}>
          {map
            ? `${map.table} · ${map.value}。${map.note}（${map.origin}，${map.updatedAt.slice(0, 16).replace('T', ' ')}）`
            : known
              ? `还没有映射。依赖它的${measure.usedBy.join('、') || '指标'}计算时只能按假设处理，不能用“已映射的其他字段”替代。`
              : '映射数据没有经 dsaLibrary 提供，这里无法判断是否已映射。'}
        </p>
        <div className={css.label}>方案口径出处</div>
        <SourceBlocks ids={measure.sources} />
      </div>
      <div>
        <div className={css.label}>验证步骤</div>
        <ul className={css.steps}>
          <li>口径中每个过滤条件对应到 SQL：未做</li>
          <li>抽样 20 行人工核对：未做</li>
          <li>行数、空值率、重复画像：未做</li>
          <li>与官方结算表对账：未做</li>
        </ul>
        <p className={css.hint}>验证由 mapping_verify 工具执行（开发计划 E3）。</p>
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
              <span>度量</span><span>方案口径（过滤条件）</span><span>字段映射</span><span>被谁引用</span><span>置信度</span><span>状态</span>
            </div>
            {rows.map(m => (
              <div key={m.id} className={css.rowWrap}>
                <div className={css.grid}>
                  <span>
                    <span className={css.name}>{m.name}</span>
                    <span className={css.id}>{m.id}</span>
                  </span>
                  <span className={css.cell}>{m.aggregation} · {clip(m.filter, 160)}</span>
                  <span className={`${css.cell} ${css.mono}`} data-missing={!m.mapping || undefined}>
                    {m.mapping ? `${m.mapping.table} · ${clip(m.mapping.value, 90)}` : '无映射'}
                  </span>
                  <span className={css.cell}>{m.usedBy.join('、') || '—'}</span>
                  <span className={css.cell}><ConfBar value={m.conf} /> {formatConf(m.conf)}</span>
                  <span className={css.state}>
                    <Tag tone={m.mapping ? 'info' : 'warning'}>{m.mapping ? '已映射 · 未验证' : known ? '缺映射' : '未知'}</Tag>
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
