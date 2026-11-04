/** 度量与映射: a compact table; the row expands to the scheme text, SQL, verification, and the mapping editor. */
import { formatNumber } from '@dsa/fixtures'
import { useCallback, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { libraryRemote, type MappingEntry } from '../../remote.ts'
import { Chips, Panel } from '../common/primitives.tsx'
import { SourceDetails } from '../common/SourceBlocks.tsx'
import type { ViewProps } from '../common/types.ts'
import { Badge, Collapsible, DecisionLabel, EmptyState, IdText, KeyValue } from '../common/ui.tsx'
import { useCached } from '../data/cache.ts'
import { decisionsByKey, useDecisions, useModel, type MeasureModel } from '../data/index.ts'
import { useDataSource } from '../results/hooks.ts'
import common from '../common/common.module.css'
import { MappingChrome, MappingPageProvider, MeasureMappingEditor, type MappingPageInfo } from './MappingEditor.tsx'
import { placeOf, sortUnmappedFirst, stationRow } from './editor.ts'
import css from './measures.module.css'
import {
  MEASURE_HINT, citedLabel, coverageByMeasure, creditLine, filterText, mappingSource, matchesChip, measureCounts,
  measureStatus, resultText, schemeText, sqlText, stateBadge, verificationFacts,
  type MeasureChip, type SampleRow, type VerificationFacts,
} from './present.ts'
import { errorDetail } from '../../parts/error-text.ts'

/** Compact source line. The mapping row's SQL counts when the view model has no expression. */
function rowSource(measure: MeasureModel, entry: MappingEntry | undefined): { text: string; title: string; table: string } {
  if (!measure.mapping && !entry) return { text: '未映射', title: '还没有字段映射', table: '' }
  const table = measure.mapping?.table || entry?.table || ''
  const expression = entry?.value || measure.mapping?.value || entry?.sql || ''
  return mappingSource(table, expression)
}

/** Mapping rows already loaded for the page. Same cache key as `useLibrary`. */
function useMappingRows(): { rows: MappingEntry[]; loading: boolean } {
  const load = useCallback(() => libraryRemote().mappings?.() ?? Promise.resolve([]), [])
  const cached = useCached<MappingEntry[]>('mappings', load)
  const rows = useMemo(() => cached.data ?? [], [cached.data])
  return { rows, loading: cached.loading && cached.data === undefined }
}

function SampleBlock({ rows }: { rows: readonly SampleRow[] }) {
  return (
    <div className={css.sample}>
      <div className={css.blockLabel}>抽样</div>
      <div className={css.sampleHead}><span>站点</span><span>取值</span></div>
      <Collapsible
        items={rows}
        initial={3}
        moreLabel={rest => `展开其余 ${rest} 行`}
        render={row => (
          <div className={css.sampleRow}>
            <span className={css.sampleKey} title={row.key}>{row.key}</span>
            <span className={css.sampleVal}>{row.value}</span>
          </div>
        )}
      />
    </div>
  )
}

function VerificationBlock({ facts }: { facts: VerificationFacts }) {
  return (
    <div className={css.block}>
      <div className={css.blockLabel}>验证记录</div>
      <KeyValue rows={[
        { label: '数据集', value: facts.dataset },
        { label: '行数', value: <span className={css.num}>{facts.rows === null ? '—' : String(facts.rows)}</span> },
        { label: '空值', value: <span className={css.num}>{facts.nulls === null ? '—' : String(facts.nulls)}</span> },
        { label: '结果', value: resultText(facts) },
      ]} />
      {facts.synthetic ? <p className={css.warn}>合成数据上的核对不能当作已验证，接上真实库后要重新核对。</p> : null}
      {facts.sample.length > 0 ? <SampleBlock rows={facts.sample} /> : null}
    </div>
  )
}

function MeasureDetail({ measure, known, entry }: { measure: MeasureModel; known: boolean; entry: MappingEntry | undefined }) {
  const period = useModel().entry?.period ?? ''
  const table = useDecisions(period || null)
  const byKey = decisionsByKey(table.data)
  const map = measure.mapping
  const expression = entry?.value ?? map?.value ?? ''
  const source = map || entry ? mappingSource(entry?.table ?? map?.table ?? '', expression || (entry?.sql ?? '')) : null
  const sql = sqlText(entry, map?.value ?? '')
  const facts = verificationFacts(entry?.verification, map?.verification?.text ?? null)
  const credit = creditLine(map?.origin || (typeof entry?.origin === 'string' ? entry.origin : ''), map?.updatedAt || (typeof entry?.updatedAt === 'string' ? entry.updatedAt : ''))
  const note = (map?.note || (typeof entry?.note === 'string' ? entry.note : '')).trim()
  const names = measure.usedBy
  return (
    <div className={css.detail}>
      <div className={css.detailId}><IdText value={measure.id} label={measure.name} /></div>
      <MeasureMappingEditor measure={measure} entry={entry} />
      <KeyValue rows={[
        { label: '方案口径', value: <span className={css.prose}>{schemeText(measure.aggregation, measure.unit)}</span> },
        { label: '过滤条件', value: <span className={css.prose}>{filterText(measure.filter)}</span> },
        ...(source ? [{ label: '映射来源', value: <span className={css.prose} title={source.title}>{source.text}{source.table ? <> <IdText value={source.table} label="数据表" /></> : null}</span> }] : []),
      ]} />
      {credit ? <p className={css.credit}>{credit}</p> : null}
      <div className={css.block}>
        <div className={css.blockLabel}>取值 SQL</div>
        {sql ? (
          <div className={css.sqlWrap}>
            <pre className={css.sql}>{sql}</pre>
          </div>
        ) : <p className={css.prose}>{known ? '没有取值语句。' : '映射数据还没有接入，不能判断是否已映射。'}</p>}
      </div>
      {note ? (
        <div className={css.block}>
          <div className={css.blockLabel}>说明</div>
          <p className={css.prose}>{note}</p>
        </div>
      ) : null}
      {facts ? <VerificationBlock facts={facts} /> : (
        <div className={css.block}>
          <div className={css.blockLabel}>验证记录</div>
          <p className={css.prose}>{map ? '还没有验证记录。取数结果没有和样本或真值核对过。' : '没有映射，无从验证。'}</p>
        </div>
      )}
      <div className={css.block}>
        <div className={css.blockLabel}>引用它的指标</div>
        {names.length === 0 ? <p className={css.prose}>没有指标引用。</p> : names.length > 5 ? (
          <Collapsible items={names} initial={3} render={name => <p className={css.used}>{name}</p>} />
        ) : (
          names.map(name => <p key={name} className={css.used}>{name}</p>)
        )}
      </div>
      {!map ? <p className={css.prose}>{known ? '没有映射。依赖它的指标只能按假设计算。' : '映射数据还没有接入，不能判断是否已映射。'}</p> : null}
      {measure.provisional ? (
        <div className={css.decisions}>
          {measure.decisionKeys.length === 0 ? <p className={css.prose}>代确认（暂定）</p> : measure.decisionKeys.map(key => {
            const decided = byKey.get(key)
            return <DecisionLabel key={key} decisionKey={key} title={decided?.title} text={decided?.decision} />
          })}
        </div>
      ) : null}
      <SourceDetails ids={measure.sources} />
    </div>
  )
}

function onRowKey(event: KeyboardEvent<HTMLTableRowElement>, ids: readonly string[], index: number, onToggle: (id: string) => void): void {
  if (event.target !== event.currentTarget) return
  const id = ids[index]
  if (!id) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    onToggle(id)
    return
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
  event.preventDefault()
  const last = ids.length - 1
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : event.key === 'ArrowDown' ? Math.min(last, index + 1) : Math.max(0, index - 1)
  const target = ids[next]
  if (target) document.getElementById(`measure-row-${target}`)?.focus()
}

/**
 * Render the measures view.
 * @param props - the shared view-state store.
 * @returns the view.
 */
export function MeasuresView({ useStore, actions }: ViewProps) {
  const model = useModel()
  const loaded = useMappingRows()
  const mappings = useMemo(() => new Map(loaded.rows.filter(row => row.kind === 'measure').map(row => [row.target, row])), [loaded.rows])
  const dataSource = useDataSource(0)
  const coverage = useMemo(() => coverageByMeasure(dataSource.data), [dataSource.data])
  const storeFilter = useStore(state => state.measureFilter)
  const [unverified, setUnverified] = useState(false)
  const [tracked, setTracked] = useState(storeFilter)
  const [open, setOpen] = useState('')
  const [cursor, setCursor] = useState('')
  if (storeFilter !== tracked) {
    setTracked(storeFilter)
    setUnverified(false)
  }
  const chip: MeasureChip = unverified ? 'unverified' : storeFilter
  const { measures, kpi } = model
  const known = kpi.mappingKnown || coverage.size > 0
  const annotated = measures.map(measure => {
    const entry = mappings.get(measure.id)
    const state = measureStatus({
      mapping: measure.mapping,
      known,
      rawVerification: entry?.verification,
      rawMapped: mappings.has(measure.id),
      source: coverage.get(measure.id) ?? null,
    })
    return { measure, entry, state }
  })
  const counts = measureCounts(annotated.map(row => row.state))
  const rows = sortUnmappedFirst(annotated.filter(row => matchesChip(row.state, chip)), row => row.state)
  const ids = rows.map(row => row.measure.id)
  const stop = rows.some(row => row.measure.id === cursor) ? cursor : (ids[0] ?? '')

  function pick(value: MeasureChip) {
    setOpen('')
    if (value === 'unverified') {
      setUnverified(true)
      return
    }
    setUnverified(false)
    actions.patch({ measureFilter: value })
  }
  function toggle(id: string) {
    setCursor(id)
    setOpen(current => current === id ? '' : id)
  }
  function onRowClick(event: MouseEvent<HTMLTableRowElement>, id: string) {
    const target = event.target as HTMLElement
    if (target.closest('button, a')) return
    toggle(id)
  }

  const chips: { value: MeasureChip; label: string }[] = [
    { value: 'all', label: `全部 ${counts.all}` },
    { value: 'unmapped', label: `未映射 ${counts.unmapped}` },
    { value: 'mapped', label: `已映射 ${counts.mapped}` },
    { value: 'unverified', label: `未验证 ${counts.unverified}` },
  ]
  const status = dataSource.data
  const place = placeOf(model.entry)
  const station = stationRow(loaded.rows)
  const connected = status?.kind === 'warehouse' && !status.error
  const pageInfo: MappingPageInfo = {
    sourceLoading: dataSource.loading && status === undefined,
    mappingsLoading: loaded.loading,
    connected,
    database: status?.label ?? '',
    file: status?.mappings.file ?? '',
    synthetic: status?.synthetic === true,
    sourceId: status?.sourceId ?? '',
    versionId: model.versionId,
    city: place.city,
    period: place.period,
    sourceError: status?.error ?? errorDetail(dataSource.error),
    stationSql: station?.sql ?? '',
    stationNote: typeof station?.note === 'string' ? station.note : '',
    stationPresent: station !== undefined,
  }
  return (
    <MappingPageProvider value={pageInfo}>
    <Panel>
      <section className={css.view} aria-label="度量与映射">
        <div className={css.head}>
          <h2 className={common.panelTitle}>度量与字段映射</h2>
          <Chips options={chips} value={chip} onPick={pick} label="筛选" />
          <p className={css.hint}>{MEASURE_HINT}</p>
        </div>
        <MappingChrome />
        {known || !connected ? null : <p className={css.notice}>映射数据还没有接入，不能判断哪些度量已映射。</p>}
        {rows.length === 0 ? (
          chip === 'all'
            ? <EmptyState>没有符合条件的度量。</EmptyState>
            : <EmptyState action={<button type="button" className={css.textButton} onClick={() => { pick('all') }}>查看全部</button>}>没有符合条件的度量。</EmptyState>
        ) : (
          <>
            <div className={css.tableWrap}>
              <table className={css.table}>
                <caption className={css.srOnly}>度量与字段映射，{rows.length} 条</caption>
                <colgroup>
                  <col className={css.nameCol} />
                  <col className={css.sourceCol} />
                  <col className={css.citeCol} />
                  <col className={css.statusCol} />
                  <col className={css.confCol} />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col" className={css.nameCol}>度量</th>
                    <th scope="col" className={css.sourceCol}>映射来源</th>
                    <th scope="col" className={css.citeCol}>被引用</th>
                    <th scope="col" className={css.statusCol}>状态</th>
                    <th scope="col" className={css.confCol} title="从方案原文抽取这个度量的把握，低于 0.7 需要核对；和映射无关">抽取置信度</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => {
                    const { measure, entry, state } = row
                    const badge = stateBadge(state)
                    const sourceText = rowSource(measure, entry)
                    const cited = citedLabel(measure.usedBy)
                    const expanded = open === measure.id
                    const low = measure.conf < 0.7
                    const detailId = `measure-detail-${measure.id}`
                    return (
                      <MeasureRows
                        key={measure.id}
                        measure={measure}
                        badge={badge}
                        source={sourceText}
                        cited={cited}
                        low={low}
                        expanded={expanded}
                        known={known}
                        entry={entry}
                        detailId={detailId}
                        tabIndex={measure.id === stop ? 0 : -1}
                        onClick={event => { onRowClick(event, measure.id) }}
                        onKeyDown={event => { onRowKey(event, ids, index, toggle) }}
                        onFocus={() => { setCursor(measure.id) }}
                      />
                    )
                  })}
                </tbody>
              </table>
            </div>
            <ul className={css.cards} aria-label="度量与字段映射">
              {rows.map(row => {
                const { measure, entry, state } = row
                const badge = stateBadge(state)
                const sourceText = rowSource(measure, entry)
                const expanded = open === measure.id
                const detailId = `measure-card-detail-${measure.id}`
                return (
                  <li key={measure.id} className={css.card} {...(expanded ? { 'data-open': '' } : {})}>
                    <button
                      type="button"
                      className={css.cardButton}
                      aria-expanded={expanded}
                      {...(expanded ? { 'aria-controls': detailId } : {})}
                      onClick={() => { toggle(measure.id) }}
                    >
                      <span className={css.cardName}>{measure.name}</span>
                      <span className={css.cardStatus}><Badge tone={badge.tone}>{badge.text}</Badge></span>
                      <span className={css.cardSource} title={sourceText.title}>{sourceText.text}</span>
                    </button>
                    {expanded ? (
                      <div id={detailId}>
                        <MeasureDetail measure={measure} known={known} entry={entry} />
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </section>
    </Panel>
    </MappingPageProvider>
  )
}

function MeasureRows({ measure, badge, source, cited, low, expanded, known, entry, detailId, tabIndex, onClick, onKeyDown, onFocus }: {
  measure: MeasureModel
  badge: { tone: 'ok' | 'warn' | 'error' | 'neutral'; text: string }
  source: { text: string; title: string }
  cited: { text: string; title: string }
  low: boolean
  expanded: boolean
  known: boolean
  entry: MappingEntry | undefined
  detailId: string
  tabIndex: 0 | -1
  onClick: (event: MouseEvent<HTMLTableRowElement>) => void
  onKeyDown: (event: KeyboardEvent<HTMLTableRowElement>) => void
  onFocus: () => void
}) {
  return (
    <>
      <tr
        id={`measure-row-${measure.id}`}
        className={css.row}
        tabIndex={tabIndex}
        aria-expanded={expanded}
        {...(expanded ? { 'aria-controls': detailId } : {})}
        aria-label={`${measure.name}，${badge.text}`}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
      >
        <th scope="row">
          <div className={css.nameCell}>
            <span className={css.chevron} aria-hidden />
            <span className={css.name} title={measure.name}>{measure.name}</span>
          </div>
        </th>
        <td>
          <span className={css.source} title={source.title} {...(measure.mapping || entry ? {} : { 'data-missing': '' })}>{source.text}</span>
        </td>
        <td className={css.cite} title={cited.title}>{cited.text}</td>
        <td className={css.status}><Badge tone={badge.tone}>{badge.text}</Badge></td>
        <td className={css.conf} {...(low ? { 'data-low': '' } : {})} {...(low ? { title: '低于 0.7，需要核对' } : {})}>
          {formatNumber(measure.conf, 2)}
          {low ? <span className={css.srOnly}>，需注意</span> : null}
        </td>
      </tr>
      {expanded ? (
        <tr>
          <td id={detailId} className={css.detailCell} colSpan={5}>
            <MeasureDetail measure={measure} known={known} entry={entry} />
          </td>
        </tr>
      ) : null}
    </>
  )
}
