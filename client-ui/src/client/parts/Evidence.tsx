/**
 * Evidence components of the fixed library (design doc §10.2): detail table,
 * distribution, trend, decomposition tree, and comparison bars. Each renders
 * from resolved result data carried by the `render` call's metadata.
 */
import { formatCount, formatNumber } from '@dsa/fixtures'
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconSearchOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import clsx from 'clsx'
import type { DsaComponent, TreeNode } from '@dsa/fixtures'
import type { CardContext } from '../contract.ts'
import { InfoTip } from '../library/common/ui.tsx'
import { LineageHeader } from '../lineage/LineagePopover.tsx'
import { columnContextOf } from '../lineage/present.ts'
import { Cell, sortKey } from './Cell.tsx'
import { TaggedValue } from './TaggedValue.tsx'
import css from './Evidence.module.css'

type ComponentOf<K extends DsaComponent['type']> = Extract<DsaComponent, { type: K }>

/** Rows the table shows before the analyst expands it (docs/ui-guidelines.md 4.10). */
const TABLE_FOLD = 5

/**
 * Render one evidence component.
 * @param props.component - component descriptor with resolved data.
 * @param props.context - copy, trace data, and navigation.
 * @param props.bare - leave the title out (a tab already names the component).
 * @param props.fold - rows a table shows before 展开 (default 5; the 结果 tab shows 20).
 * @returns the component frame.
 */
/** The column a renamed header reads, without the result id (`sql_… · station` → `取自 station`); the id stays in the tooltip. */
function sourceColumnName(source: string): string {
  const at = source.lastIndexOf(' · ')
  return `取自 ${at < 0 ? source : source.slice(at + 3)}`
}

export function Evidence({ component, context, bare, fold }: { component: DsaComponent; context: CardContext; bare?: boolean | undefined; fold?: number | undefined }) {
  switch (component.type) {
    case 'table': return <DetailTable component={component} context={context} bare={bare} fold={fold ?? TABLE_FOLD} />
    case 'distribution': return <Distribution component={component} context={context} bare={bare} />
    case 'trend': return <Trend component={component} bare={bare} />
    case 'tree': return <DecompositionTree component={component} context={context} bare={bare} />
    case 'bars': return <ComparisonBars component={component} context={context} bare={bare} />
    case 'graph': return null
    case 'process': return null
    default: return null
  }
}

/** Frame shared by every component: title, optional meta, body. A bare frame has no title; its header keeps the meta. */
function Frame({ title, meta, bare, children }: { title: string; meta?: ReactNode | undefined; bare?: boolean | undefined; children: ReactNode }) {
  const header = bare && meta === undefined ? null : (
    <header className={css.frameHeader} data-bare={bare || undefined}>
      {bare ? null : <h4 className={css.frameTitle}>{title}</h4>}
      {meta !== undefined ? <span className={css.frameMeta}>{meta}</span> : null}
    </header>
  )
  return (
    <section className={css.frame} aria-label={bare ? title : undefined}>
      {header}
      {children}
    </section>
  )
}

function DetailTable({ component, context, bare, fold }: { component: ComponentOf<'table'>; context: CardContext; bare?: boolean | undefined; fold: number }) {
  const { t } = context
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null)
  const columnContext = useMemo(() => columnContextOf(component.columns), [component.columns])
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const rows = useMemo(() => {
    const needle = query.trim()
    const filtered = needle === '' ? component.rows : component.rows.filter(row => Object.values(row).some(cell => String(sortKey(cell)).includes(needle)))
    if (sort === null) return filtered
    return [...filtered].sort((a, b) => {
      const left = sortKey(a[sort.key]), right = sortKey(b[sort.key])
      if (typeof left === 'number' && typeof right === 'number') return (left - right) * sort.dir
      return String(left).localeCompare(String(right), 'zh') * sort.dir
    })
  }, [component.rows, query, sort])
  const visible = expanded ? rows : rows.slice(0, fold)
  // The filter only helps a long table; it opens from the search button so the header stays one line.
  const filterable = component.rows.length > fold
  // Inside a tab the table has no title; its count, note and search sit in the footer beside the expand button.
  const inFooter = Boolean(bare) && filterable
  const searchOpen = filterable && (searching || query !== '')
  const tip = [component.note ?? '', `${t('table.result')}编号 ${component.resultId}`].filter(Boolean).join('。')
  const meta = (
    <span className={css.frameMetaLine}>
      <span>{t('table.rows', { count: component.totalRows })}</span>
      <InfoTip label="数据说明" text={tip} />
      {filterable ? (
        <button type="button" className={css.iconButton} aria-label={t('table.filter')} aria-expanded={searchOpen} onClick={() => { setSearching(value => !value || query !== '') }}>
          <IconSearchOutlineRegular size={14} />
        </button>
      ) : null}
    </span>
  )
  const filter = searchOpen ? (
    <Input autoFocus icon={<IconSearchOutlineRegular size={16} />} value={query} onChange={event => { setQuery(event.target.value) }} onKeyDown={event => { if (event.key === 'Escape') { setQuery(''); setSearching(false) } }} placeholder={t('table.filter')} aria-label={t('table.filter')} className={clsx(css.filterInput)} />
  ) : null
  return (
    <Frame title={component.title} bare={bare} meta={inFooter ? undefined : meta}>
      {filter && !inFooter ? <div className={css.tableTools}>{filter}</div> : null}
      <div className={css.tableScroll}>
        <table className={css.table}>
          <thead>
            <tr>
              {component.columns.map(column => {
                const active = sort?.key === column.key
                const label = <>{column.label}{column.unit !== undefined ? <span className={css.unit}>（{column.unit}）</span> : null}</>
                const arrow = active ? (sort?.dir === 1 ? <IconChevronUpOutlineRegular size={12} /> : <IconChevronDownOutlineRegular size={12} />) : null
                const toggle = () => { setSort(active && sort?.dir === -1 ? { key: column.key, dir: 1 } : { key: column.key, dir: active ? -1 : 1 }) }
                return (
                  <th key={column.key} data-align={column.align} aria-sort={active ? (sort?.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                    {column.lineage !== undefined ? (
                      // The label opens how the column is computed; sorting moves to the arrow beside it.
                      <span className={css.headCell}>
                        <LineageHeader target={column.lineage} columns={columnContext} column={column.key}>{label}</LineageHeader>
                        <button type="button" className={clsx(css.sortButton, css.sortIcon)} aria-label={t('table.sortBy', { column: column.label })} onClick={toggle}>
                          {arrow ?? <span aria-hidden>↕</span>}
                        </button>
                      </span>
                    ) : (
                      <button type="button" className={css.sortButton} onClick={toggle}>{label}{arrow}</button>
                    )}
                    {column.source !== undefined ? <span className={css.headSource} title={`表头改了名，数取自 ${column.source}`}>{sourceColumnName(column.source)}</span> : null}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {visible.map((row, index) => (
              <tr key={index}>
                {component.columns.map(column => (
                  <td key={column.key} data-align={column.align}>
                    <Cell value={row[column.key]} traces={context.traces} openTrace={context.openTrace} t={t} />
                  </td>
                ))}
              </tr>
            ))}
            {visible.length === 0 ? <tr><td colSpan={component.columns.length} className={css.empty}>{t('table.empty')}</td></tr> : null}
          </tbody>
        </table>
      </div>
      {rows.length > fold || inFooter ? (
        <footer className={css.tableFooter}>
          {rows.length > fold ? (
            <button type="button" className={css.linkButton} aria-expanded={expanded} onClick={() => { setExpanded(value => !value) }}>
              {expanded ? <IconChevronUpOutlineRegular size={14} /> : <IconChevronDownOutlineRegular size={14} />}
              {expanded ? `收起，只看前 ${fold} 行` : `展开其余 ${rows.length - fold} 行`}
            </button>
          ) : <span />}
          {inFooter ? <span className={css.footerTools}>{filter}{meta}</span> : null}
        </footer>
      ) : null}
    </Frame>
  )
}

function Distribution({ component, context, bare }: { component: ComponentOf<'distribution'>; context: CardContext; bare?: boolean | undefined }) {
  const max = Math.max(1, ...component.buckets.map(bucket => bucket.count))
  const trace = component.trace === undefined ? undefined : context.traces[component.trace]
  return (
    <Frame title={component.title} bare={bare} meta={component.note}>
      <div className={css.histogram} role="list">
        {component.buckets.map(bucket => (
          <div key={bucket.label} className={css.histItem} role="listitem" aria-label={`${bucket.label}: ${bucket.count}`}>
            <span className={css.histCount}>
              {trace !== undefined && bucket.highlight
                ? <TaggedValue value={{ v: bucket.count, tag: component.tag, text: String(bucket.count), trace: trace.id }} traces={context.traces} openTrace={context.openTrace} t={context.t} />
                : bucket.count}
            </span>
            <span className={css.histTrack}>
              <span className={css.histBar} data-highlight={bucket.highlight || undefined} style={{ '--dsa-h': `${(bucket.count / max) * 100}%` } as CSSProperties} />
            </span>
            <span className={css.histLabel}>{bucket.label}</span>
          </div>
        ))}
      </div>
    </Frame>
  )
}

/** Plot geometry of the trend chart, in SVG user units. */
const PLOT = { width: 720, height: 220, left: 40, right: 16, top: 18, bottom: 28 }

function Trend({ component, bare }: { component: ComponentOf<'trend'>; bare?: boolean | undefined }) {
  const all = component.series.flatMap(series => series.values).concat(component.reference !== undefined ? [component.reference.value] : [])
  const lo = Math.floor(Math.min(...all) - 0.5), hi = Math.ceil(Math.max(...all) + 0.5)
  const innerW = PLOT.width - PLOT.left - PLOT.right, innerH = PLOT.height - PLOT.top - PLOT.bottom
  const x = (index: number): number => PLOT.left + (component.x.length === 1 ? innerW / 2 : index / (component.x.length - 1) * innerW)
  const y = (value: number): number => PLOT.top + (hi - value) / (hi - lo) * innerH
  const ticks = Array.from({ length: 5 }, (_, i) => lo + (hi - lo) * i / 4)
  const bandFrom = component.band === undefined ? -1 : component.x.indexOf(component.band.from)
  const bandTo = component.band === undefined ? -1 : component.x.indexOf(component.band.to)
  return (
    <Frame title={component.title} bare={bare} meta={component.unit}>
      <div className={css.legendRow}>
        {component.series.map((series, index) => (
          <span key={series.name} className={css.seriesLegend} data-series={index} data-dsa-tag={series.tag}>
            <span className={css.seriesSwatch} aria-hidden />{series.name}
          </span>
        ))}
      </div>
      <svg className={css.chart} viewBox={`0 0 ${PLOT.width} ${PLOT.height}`} role="img" aria-label={component.title}>
        {bandFrom >= 0 && bandTo >= bandFrom ? (
          <g>
            <rect className={css.band} x={x(bandFrom) - 8} y={PLOT.top} width={x(bandTo) - x(bandFrom) + 16} height={innerH} rx={4} />
            <text className={css.bandLabel} x={(x(bandFrom) + x(bandTo)) / 2} y={PLOT.top + 12} textAnchor="middle">{component.band?.label}</text>
          </g>
        ) : null}
        {ticks.map(tick => (
          <g key={tick}>
            <line className={css.grid} x1={PLOT.left} x2={PLOT.width - PLOT.right} y1={y(tick)} y2={y(tick)} />
            <text className={css.axis} x={PLOT.left - 8} y={y(tick) + 4} textAnchor="end">{formatCount(tick)}</text>
          </g>
        ))}
        {component.reference !== undefined ? (
          <g>
            <line className={css.reference} x1={PLOT.left} x2={PLOT.width - PLOT.right} y1={y(component.reference.value)} y2={y(component.reference.value)} />
            <text className={css.referenceLabel} x={PLOT.width - PLOT.right} y={y(component.reference.value) - 6} textAnchor="end">{component.reference.label}</text>
          </g>
        ) : null}
        {component.x.map((label, index) => (
          index % 2 === 0 || component.x.length <= 8
            ? <text key={label} className={css.axis} x={x(index)} y={PLOT.height - 8} textAnchor="middle">{label}</text>
            : null
        ))}
        {component.series.map((series, seriesIndex) => (
          <g key={series.name} data-series={seriesIndex} className={css.series}>
            <polyline className={css.line} points={series.values.map((value, index) => `${x(index)},${y(value)}`).join(' ')} />
            {series.values.map((value, index) => (
              <circle key={index} className={css.dot} cx={x(index)} cy={y(value)} r={3}>
                <title>{`${series.name} ${component.x[index] ?? ''}: ${formatNumber(value, 2)}${component.unit}`}</title>
              </circle>
            ))}
          </g>
        ))}
      </svg>
    </Frame>
  )
}

function TreeBranch({ node, context, depth }: { node: TreeNode; context: CardContext; depth: number }) {
  const [open, setOpen] = useState(depth < 2)
  const children = node.children ?? []
  return (
    <li className={css.treeItem}>
      <div className={css.treeRow} data-depth={depth}>
        {children.length > 0 ? (
          <button type="button" className={css.treeToggle} aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
            {open ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronDownOutlineRegular size={12} className={css.chevronClosed} />}
          </button>
        ) : <span className={css.treeSpacer} />}
        <span className={css.treeLabel} title={node.label}>{node.label}</span>
        <span className={css.treeValue}><TaggedValue value={node.value} traces={context.traces} openTrace={context.openTrace} t={context.t} /></span>
        {node.note !== undefined ? <span className={css.treeNote}>{node.note}</span> : null}
      </div>
      {open && children.length > 0 ? (
        <ul className={css.treeChildren}>
          {children.map(child => <TreeBranch key={child.label} node={child} context={context} depth={depth + 1} />)}
        </ul>
      ) : null}
    </li>
  )
}

function DecompositionTree({ component, context, bare }: { component: ComponentOf<'tree'>; context: CardContext; bare?: boolean | undefined }) {
  return (
    <Frame title={component.title} bare={bare}>
      <ul className={css.tree}>
        <TreeBranch node={component.root} context={context} depth={0} />
      </ul>
    </Frame>
  )
}

function ComparisonBars({ component, context, bare }: { component: ComponentOf<'bars'>; context: CardContext; bare?: boolean | undefined }) {
  const values = component.rows.flatMap(row => [row.actual.v, row.target.v])
  const lo = Math.floor(Math.min(...values) - 1), hi = Math.ceil(Math.max(...values) + 0.5)
  const at = (value: number): string => `${((value - lo) / (hi - lo)) * 100}%`
  return (
    <Frame title={component.title} bare={bare} meta={`${context.t('bars.actual')} / ${context.t('bars.target')}`}>
      <div className={css.bars}>
        {component.rows.map(row => (
          <div key={row.label} className={css.barRow}>
            <span className={css.barLabel}>{row.label}</span>
            <span className={css.barTrack}>
              <span className={css.barFill} style={{ '--dsa-w': at(row.actual.v) } as CSSProperties} />
              <span className={css.barTarget} style={{ '--dsa-x': at(row.target.v) } as CSSProperties} aria-hidden />
            </span>
            <span className={css.barValue}><TaggedValue value={row.actual} traces={context.traces} openTrace={context.openTrace} t={context.t} /></span>
          </div>
        ))}
      </div>
    </Frame>
  )
}
