/** The left column of 考核项: search, category chips, and the grouped list. */
import clsx from 'clsx'
import { Input, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { arrowKeys } from '../common/keys.ts'
import { Chips } from '../common/primitives.tsx'
import type { ViewProps } from '../common/types.ts'
import { stepInfo, useReviews, type ItemModel, type LibraryModel } from '../data/index.ts'
import type { ItemCategoryFilter } from '../../store.ts'
import css from './items.module.css'

/** Whether an item deserves a second look. */
export const needsAttention = (item: ItemModel): boolean => item.conf < 0.7 || item.issues.length > 0 || item.formulaMissing.length > 0 || !item.evaluator

/**
 * Apply the category chip and the search text.
 * @param items - all items.
 * @param category - chip value.
 * @param query - search text.
 * @returns the visible items.
 */
export function filterItems(items: ItemModel[], category: ItemCategoryFilter, query: string): ItemModel[] {
  const needle = query.trim()
  return items.filter(item => (
    (category === 'all' || (category === 'attention' ? needsAttention(item) : item.category === category))
    && (needle === '' || item.name.includes(needle) || (item.metricId ?? '').includes(needle) || item.id.includes(needle))
  ))
}

const GROUPS = ['weight', 'adjust', 'grade'] as const

/** The mark in front of an item: the review ladder once an analyst moved it, else the decision state. */
function reviewMark(item: ItemModel, step: Parameters<typeof stepInfo>[0]): { glyph: string; title: string } {
  const info = stepInfo(step)
  if (info.step !== 'extracted') return { glyph: info.glyph, title: info.label }
  return { glyph: item.confirmed || item.provisional ? '●' : '○', title: item.provisional ? '代确认（暂定口径）' : item.confirmed ? '已确认' : '已抽取' }
}

/**
 * Render the item list.
 * @param props.model - the library.
 * @param props.rows - the filtered items.
 * @param props.selectedId - the selected item id.
 * @returns the column.
 */
export function ItemList({ model, rows, selectedId, useStore, actions }: ViewProps & { model: LibraryModel; rows: ItemModel[]; selectedId: string }) {
  const category = useStore(state => state.itemCategory)
  const query = useStore(state => state.itemQuery)
  const { counts, weightSum } = model.kpi
  const reviewed = useReviews().data?.objects ?? {}
  // One tab stop in the list (the selected row, else the first); ↑ ↓ move between rows.
  const stop = rows.some(item => item.id === selectedId) ? selectedId : rows[0]?.id
  const chips: { value: ItemCategoryFilter; label: string }[] = [
    { value: 'all', label: `全部 ${model.items.length}` },
    { value: 'weight', label: `权重项 ${counts.weight}` },
    { value: 'adjust', label: `调分项 ${counts.adjust}` },
    { value: 'grade', label: `调级项 ${counts.grade}` },
    { value: 'attention', label: `需关注 ${model.items.filter(needsAttention).length}` },
  ]
  return (
    <div className={css.list} onKeyDown={event => { arrowKeys(event, 'ul button') }}>
      <Input icon={<IconSearchOutlineRegular size={16} />} value={query} onChange={event => { actions.patch({ itemQuery: event.target.value }) }} placeholder="名称或指标 id" aria-label="搜索考核项" className={clsx(css.search)} />
      <Chips options={chips} value={category} onPick={value => { actions.patch({ itemCategory: value }) }} label="筛选" />
      {GROUPS.map(group => {
        const groupRows = rows.filter(item => item.category === group)
        if (groupRows.length === 0) return null
        return (
          <div key={group}>
            <div className={css.groupTitle}>{group === 'weight' ? `权重项 · 合计 ${weightSum}` : group === 'adjust' ? '调分项' : '调级项'} · {groupRows.length} 项</div>
            <ul className={css.rows}>
              {groupRows.map(item => (
                <li key={item.id}>
                  <button type="button" tabIndex={item.id === stop ? 0 : -1} aria-current={item.id === selectedId ? 'true' : undefined} className={clsx(css.row, item.id === selectedId && css.rowActive)} onClick={() => { actions.selectItem(item.id) }}>
                    <span className={css.mark} data-provisional={item.provisional || undefined} title={reviewMark(item, reviewed[item.id]?.step).title}>{reviewMark(item, reviewed[item.id]?.step).glyph}</span>
                    <span className={css.rowName}>{item.name}</span>
                    <span className={css.rowSide}>
                      <span className={css.rowMeta}>{item.weight !== null ? `权重 ${item.weight}` : item.range ? `${item.range[0]} ~ ${item.range[1]}` : '调级'}</span>
                      {item.conf < 0.7 ? <span className={css.lowConf} title={`抽取置信度 ${item.conf}，低于 0.7，见疑点说明`}>低置信</span> : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
      {rows.length === 0 ? <p className={css.noMatch}>没有匹配的考核项。</p> : null}
    </div>
  )
}
