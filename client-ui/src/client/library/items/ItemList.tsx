/** The left column of 考核项: search, category chips, and the grouped list. */
import clsx from 'clsx'
import { Input, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { arrowKeys } from '../common/keys.ts'
import { Chips } from '../common/primitives.tsx'
import { Badge, EmptyState } from '../common/ui.tsx'
import type { ViewProps } from '../common/types.ts'
import { stepInfo, useReviews, type ItemModel, type LibraryModel } from '../data/index.ts'
import type { ItemCategoryFilter } from '../../store.ts'
import { isLowConfidence, sideText } from './labels.ts'
import { formatConf } from '../common/primitives.tsx'
import css from './items.module.css'

/** Whether an item deserves a second look. */
export const needsAttention = (item: ItemModel): boolean => isLowConfidence(item.conf) || item.issues.length > 0 || item.formulaMissing.length > 0 || !item.evaluator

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
      <Input icon={<IconSearchOutlineRegular size={16} />} value={query} onChange={event => { actions.patch({ itemQuery: event.target.value }) }} placeholder="搜索名称" aria-label="搜索考核项" className={clsx(css.search)} />
      <Chips options={chips} value={category} onPick={value => { actions.patch({ itemCategory: value }) }} label="筛选" />
      {GROUPS.map(group => {
        const groupRows = rows.filter(item => item.category === group)
        if (groupRows.length === 0) return null
        return (
          <div key={group}>
            <div className={css.groupTitle}>{group === 'weight' ? `权重项 · 合计 ${weightSum}` : group === 'adjust' ? '调分项' : '调级项'} · {groupRows.length} 项</div>
            <ul className={css.rows}>
              {groupRows.map(item => {
                const info = stepInfo(reviewed[item.id]?.step)
                const side = sideText(item)
                const low = isLowConfidence(item.conf)
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      tabIndex={item.id === stop ? 0 : -1}
                      aria-current={item.id === selectedId ? 'true' : undefined}
                      aria-label={`${item.name}，${info.label}，${side.title}${low ? '，低置信' : ''}`}
                      className={clsx(css.row, item.id === selectedId && css.rowActive)}
                      onClick={() => { actions.selectItem(item.id) }}
                    >
                      <span className={css.mark} title={`核对进度：${info.label}`} aria-hidden="true">{info.glyph}</span>
                      <span className={css.rowName} title={item.name}>{item.name}</span>
                      <span className={css.rowSide}>
                        <span className={css.rowMeta} title={side.title}>{side.text}</span>
                        {low ? <span title={`抽取置信度 ${formatConf(item.conf)}，低于 0.70`}><Badge tone="warn">低置信</Badge></span> : null}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}
      {rows.length === 0 ? <EmptyState>没有匹配的考核项。换个筛选，或清空搜索。</EmptyState> : null}
    </div>
  )
}
