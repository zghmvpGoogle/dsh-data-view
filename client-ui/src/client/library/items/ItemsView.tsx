/** 考核项: list, detail, and the scheme text kept on screen. */
import { EmptyState } from '../common/ui.tsx'
import { Panel } from '../common/primitives.tsx'
import { SourceBlocks } from '../common/SourceBlocks.tsx'
import type { ViewProps } from '../common/types.ts'
import { useModel } from '../data/index.ts'
import { ItemDetail } from './ItemDetail.tsx'
import { filterItems, ItemList } from './ItemList.tsx'
import css from './items.module.css'

/**
 * Render the items view. Three columns when the pane is wide enough for a
 * 480px detail and a 300px source; otherwise the source drops under the detail.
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
  const sourceCount = selected?.sources.length ?? 0
  return (
    <section className={css.view} aria-label="考核项">
      <div className={css.columns}>
        <Panel className={css.listPanel}>
          <ItemList {...props} model={model} rows={rows} selectedId={selected?.id ?? ''} />
        </Panel>
        <div className={css.mainCol}>
          {selected ? <ItemDetail {...props} item={selected} /> : <EmptyState>库里没有考核项。</EmptyState>}
          <aside className={css.sourcePane} aria-label="原文证据">
            <Panel title="原文证据">
              <p className={css.hint}>共 {sourceCount} 块，随所选考核项显示。</p>
              <SourceBlocks ids={selected?.sources ?? []} />
            </Panel>
          </aside>
        </div>
      </div>
    </section>
  )
}
