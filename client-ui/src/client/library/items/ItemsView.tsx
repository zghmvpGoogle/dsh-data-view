/** 考核项: list, detail, the scheme text kept on screen, and 度量与映射 as a subpage. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { EmptyState } from '../common/ui.tsx'
import { Panel } from '../common/primitives.tsx'
import { SourceBlocks } from '../common/SourceBlocks.tsx'
import type { ViewProps } from '../common/types.ts'
import { useModel } from '../data/index.ts'
import { MeasuresView } from '../measures/MeasuresView.tsx'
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
  const { useStore, actions } = props
  const model = useModel()
  const view = useStore(state => state.view)
  const itemsSub = useStore(state => state.itemsSub)
  const showMeasures = view === 'measures' || itemsSub === 'measures'
  const unmapped = model.kpi.mappingKnown ? model.kpi.measures - model.kpi.mapped : 0
  const itemId = useStore(state => state.itemId)
  const category = useStore(state => state.itemCategory)
  const query = useStore(state => state.itemQuery)
  const rows = filterItems(model.items, category, query)
  const selected = model.items.find(item => item.id === itemId || item.metricId === itemId) ?? rows[0] ?? model.items[0]
  const sourceCount = selected?.sources.length ?? 0
  if (showMeasures) {
    return (
      <section className={css.view} aria-label="考核项">
        <div className={css.toolbar}>
          <Button size="sm" variant="outline" onClick={() => { actions.setView('items') }}>返回考核项</Button>
        </div>
        <MeasuresView {...props} />
      </section>
    )
  }
  return (
    <section className={css.view} aria-label="考核项">
      <div className={css.toolbar}>
        <Button size="sm" variant="outline" onClick={() => { actions.setView('measures') }}>
          度量与映射
          {unmapped > 0 ? (
            <span className={css.count} title={`${unmapped} 个度量没有字段映射`} aria-label={`${unmapped} 个度量没有字段映射`}>{unmapped}</span>
          ) : null}
        </Button>
      </div>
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
