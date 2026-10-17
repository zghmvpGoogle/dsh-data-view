/** 考核项: list, detail, and the scheme text kept on screen. */
import { Panel } from '../common/primitives.tsx'
import { SourceBlocks } from '../common/SourceBlocks.tsx'
import type { ViewProps } from '../common/types.ts'
import { useModel } from '../data/index.ts'
import { ItemDetail } from './ItemDetail.tsx'
import { filterItems, ItemList } from './ItemList.tsx'
import css from './items.module.css'

/**
 * Render the three-column items view.
 * @param props - the shared view-state store.
 * @returns the view.
 */
export function ItemsView(props: ViewProps) {
  const { useStore } = props
  const model = useModel()
  const itemId = useStore(state => state.itemId)
  const category = useStore(state => state.itemCategory)
  const query = useStore(state => state.itemQuery)
  const rows = filterItems(model.items, category, query)
  const selected = model.items.find(item => item.id === itemId || item.metricId === itemId) ?? rows[0] ?? model.items[0]
  return (
    <section className={css.view} aria-label="考核项">
      <Panel className={css.listPanel}>
        <ItemList {...props} model={model} rows={rows} selectedId={selected?.id ?? ''} />
      </Panel>
      {selected ? <ItemDetail {...props} item={selected} /> : <p className={css.noMatch}>库里没有考核项。</p>}
      <aside className={css.sourcePane} aria-label="原文证据">
        <Panel title="原文证据">
          <p className={css.hint}>{model.file} · {selected?.sources.length ?? 0} 块。随所选考核项常驻。</p>
          <SourceBlocks ids={selected?.sources ?? []} />
        </Panel>
      </aside>
    </section>
  )
}
