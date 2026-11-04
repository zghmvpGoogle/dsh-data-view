/** 考核结果: data-source banner, summary cards, filters, and the station table. */
import { useContext, useEffect, useState } from 'react'
import clsx from 'clsx'
import { Button, IconSearchOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchInjected } from '../../contract.ts'
import { Chips } from '../common/primitives.tsx'
import type { ViewProps } from '../common/types.ts'
import { DataSourceBanner, EmptyState, IdText, Notice, StatCard, StatGrid } from '../common/ui.tsx'
import { ErrorState } from '../common/ErrorState.tsx'
import { mergeProvenance, provenanceOfRun, provenanceOfStatus, provenanceView } from '../../parts/provenance.ts'
import type { DataProvenance } from '@dsa/fixtures'
import { useLogError, useModel, VersionContext } from '../data/index.ts'
import {
  formatMoney, formatMoneyShort, gradeDistribution, gradeKey, groupKeys, groupValues, poolNote, sourceBarText,
  toggleGrade, visibleStations, type ResultsFilter, type SortDir, type SortKey,
} from './derive.ts'
import { useAssessment, useDataSource } from './hooks.ts'
import { ResultsTable } from './ResultsTable.tsx'
import { StationDetail } from './StationDetail.tsx'
import { Skeleton } from './widgets.tsx'
import css from './ResultsView.module.css'
import { errorDetail } from '../../parts/error-text.ts'
import { computePhase, elapsedText } from '../../parts/elapsed.ts'
import { useElapsed } from '../../parts/use-elapsed.ts'

/** Below this viewport the station panel is a drawer over the table, not a side column. */
// F2.8: beside a 520px panel the table is too narrow below 1760px (measured: nav 280 + tabs 200 + table 700 + panel 520 + gaps), so the panel floats
const OVERLAY = '(max-width: 1759px)'

function useOverlay(): boolean {
  const [overlay, setOverlay] = useState(() => typeof window !== 'undefined' && window.matchMedia(OVERLAY).matches)
  useEffect(() => {
    const media = window.matchMedia(OVERLAY)
    const apply = () => { setOverlay(media.matches) }
    apply()
    media.addEventListener('change', apply)
    return () => { media.removeEventListener('change', apply) }
  }, [])
  return overlay
}

function focusStation(id: string): void {
  const row = document.getElementById(`results-row-${id}`)
  const card = document.getElementById(`results-card-${id}`)
  const target = [row, card].find(el => el instanceof HTMLElement && el.getClientRects().length > 0)
  if (target instanceof HTMLElement) target.focus()
  else document.getElementById('results-search')?.focus()
}

/**
 * Render the assessment results of the selected library version.
 * Entering the view, or switching version, computes on the current data source.
 */
export function ResultsView({ useStore, actions, openTrace, openLibrary }: ViewProps & Pick<WorkbenchInjected, 'openTrace'> & Partial<Pick<WorkbenchInjected, 'openLibrary'>>) {
  const versionId = useContext(VersionContext)
  const model = useModel()
  const overlay = useOverlay()
  const [nonce, setNonce] = useState(0)
  const source = useDataSource(nonce)
  const run = useAssessment(versionId, nonce, nonce > 0)
  useLogError(source.error)
  useLogError(run.error)
  // 重新计算 / 重试 read the source again (F1.2): every nonce after the first asks compute() to refresh
  const retry = () => { setNonce(n => n + 1) }
  const openMappings = openLibrary ? () => { openLibrary('measures') } : undefined

  const query = useStore(state => state.resultsQuery)
  const grade = useStore(state => state.resultsGrade)
  const groupKey = useStore(state => state.resultsGroupKey)
  const groupValue = useStore(state => state.resultsGroupValue)
  const missingOnly = useStore(state => state.resultsMissingOnly)
  const sortKey = useStore(state => state.resultsSortKey)
  const sortDir = useStore(state => state.resultsSortDir)
  const stationId = useStore(state => state.resultsStationId)

  const status = source.data
  const data = run.data
  // F2.4: one reading of where the numbers came from; the status names the source, a sample or synthetic run wins
  const statusOrigin = status ? provenanceOfStatus(status) : null
  const origin = data ? provenanceView(provenanceOfRun(data)) : null
  const merged = mergeProvenance([statusOrigin, data ? provenanceOfRun(data) : null].filter((p): p is DataProvenance => p !== null))
  const phrase = statusOrigin ? provenanceView(statusOrigin).phrase : origin ? origin.phrase : '正在读取'
  const city = data?.city || model.entry?.scope.values.join('、') || ''
  const period = model.entry?.period ?? ''
  const kind = merged?.kind ?? 'warehouse'
  const sourceProblem = status?.error || (source.error ? errorDetail(source.error) || '未知错误' : '')
  // Run id is an IdText beside the banner, not part of the caution sentence.
  const bannerText = sourceBarText({
    phrase,
    city,
    period,
    stations: data?.summary.stations,
    computing: run.loading && !data,
  })
  const sourceReady = !(source.loading && !status && !source.error)
  const waited = useElapsed(run.loading)
  const waitLine = elapsedText(waited, computePhase(status?.kind ?? data?.source as 'sample' | 'warehouse' | undefined))

  const closeDetail = () => {
    const id = stationId
    actions.patch({ resultsStationId: '' })
    queueMicrotask(() => { focusStation(id) })
  }

  return (
    <section className={css.view} aria-label="考核结果">
      <div className={css.sourceBar} {...(status?.note ? { title: status.note } : {})}>
        {!sourceReady ? <span className={clsx(css.skel, css.skelWide)} /> : sourceProblem ? (
          <ErrorState error={sourceProblem} title="数据来源不可用" actions={{ retry, openMappings }} />
        ) : (
          <>
            <DataSourceBanner kind={kind} text={bannerText} />
            {kind === 'warehouse' ? <p className={css.sourceMeta}>{bannerText}</p> : null}
            {origin?.fetched ? <p className={css.sourceMeta} data-fetched>{origin.fetched}</p> : null}
          </>
        )}
        <span className={css.sourceAside}>
          {data ? (
            data.settlement?.state === 'published' ? (
              <span className={css.runLabel} title="本月已发布的结算批次：输入已冻结，数仓变化不影响这些数字">
                结算批次（已发布）
                <IdText value={data.settlement.id} label="结算批次" />
              </span>
            ) : (
              <span className={clsx(css.runLabel, css.trial)} title={data.publishedSettlement ? `不是本月已发布的结算批次 ${data.publishedSettlement}` : '本月还没有发布结算批次，数字按当前数据实时计算'}>
                试算
              </span>
            )
          ) : null}
          {data?.runId ? (
            <span className={css.runLabel}>
              运行
              <IdText value={data.runId} label="运行" />
            </span>
          ) : null}
          <Button size="sm" onClick={retry} disabled={run.loading}>{run.loading ? '计算中…' : '重新计算'}</Button>
        </span>
      </div>

      {run.loading && waitLine ? <p className={css.sourceMeta} role="status" data-elapsed>{waitLine}</p> : null}
      {run.loading && !data ? <Skeleton label="正在计算考核结果" /> : null}
      {run.error && !sourceProblem ? <ErrorState error={run.error} title="考核结果没有算出来" actions={{ retry, openMappings }} /> : null}
      {origin?.partial ? <Notice text={origin.partial} action={openMappings ? { label: '去补映射', onClick: openMappings } : undefined} /> : null}
      {data ? (
        <ResultsBody
          data={data}
          query={query}
          grade={grade}
          groupKey={groupKey}
          groupValue={groupValue}
          missingOnly={missingOnly}
          sortKey={sortKey}
          sortDir={sortDir}
          stationId={stationId}
          overlay={overlay}
          openTrace={openTrace}
          onPatch={change => { actions.patch(change) }}
          onClose={closeDetail}
        />
      ) : null}
    </section>
  )
}

/** Wide distribution card: the legend stays one line; zeros stay so the scale is complete. */
function GradeDistribution({ slices, grade, onPick }: {
  slices: ReturnType<typeof gradeDistribution>
  grade: string
  onPick: (value: string) => void
}) {
  const active = slices.filter(slice => slice.count > 0)
  return (
    <div className={css.dist}>
      <div className={css.distLabel}>评级分布</div>
      <div className={css.barRow}>
        {active.length === 0 ? <span className={css.segEmpty} /> : active.map(slice => (
          <button
            key={slice.grade}
            type="button"
            className={css.seg}
            data-grade={gradeKey(slice.grade)}
            style={{ flexGrow: slice.count }}
            aria-pressed={grade === slice.grade}
            aria-label={`${slice.grade} ${slice.count} 个站点，按此筛选`}
            onClick={() => { onPick(slice.grade) }}
          />
        ))}
      </div>
      <ul className={css.legend}>
        {slices.map(slice => (
          <li key={slice.grade}>
            <button type="button" className={css.legendBtn} aria-pressed={grade === slice.grade} onClick={() => { onPick(slice.grade) }}>
              <span className={css.swatch} data-grade={gradeKey(slice.grade)} aria-hidden />
              {slice.grade} {slice.count}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function ResultsBody({ data, query, grade, groupKey, groupValue, missingOnly, sortKey, sortDir, stationId, overlay, openTrace, onPatch, onClose }: {
  data: NonNullable<ReturnType<typeof useAssessment>['data']>
  query: string
  grade: string
  groupKey: string
  groupValue: string
  missingOnly: boolean
  sortKey: string
  sortDir: SortDir
  stationId: string
  overlay: boolean
  openTrace: WorkbenchInjected['openTrace']
  onPatch: (change: Partial<{
    resultsQuery: string
    resultsGrade: string
    resultsGroupKey: string
    resultsGroupValue: string
    resultsMissingOnly: boolean
    resultsSortKey: string
    resultsSortDir: SortDir
    resultsStationId: string
  }>) => void
  onClose: () => void
}) {
  const stations = data.stations
  const rules = data.rules
  const keys = groupKeys(stations)
  const activeGroupKey = keys.includes(groupKey) ? groupKey : ''
  const values = activeGroupKey ? groupValues(stations, activeGroupKey) : []
  const activeGroupValue = values.some(item => item.value === groupValue) ? groupValue : ''
  const filter: ResultsFilter = { query, grade, groupKey: activeGroupKey, groupValue: activeGroupValue, missingOnly }
  const rows = visibleStations(stations, rules, filter, sortKey, sortDir)
  const slices = gradeDistribution(stations)
  const selected = stations.find(station => station.id === stationId) ?? null
  const { summary } = data
  const chips: { value: string; label: string }[] = [
    { value: 'all', label: `全部 ${stations.length}` },
    ...slices.map(slice => ({ value: slice.grade, label: `${slice.grade} ${slice.count}` })),
  ]
  const clear = () => {
    onPatch({ resultsQuery: '', resultsGrade: 'all', resultsGroupKey: '', resultsGroupValue: '', resultsMissingOnly: false })
  }
  const pickGrade = (value: string) => { onPatch({ resultsGrade: value === 'all' ? 'all' : toggleGrade(grade, value) }) }
  const onSort = (next: { key: SortKey; dir: SortDir }) => { onPatch({ resultsSortKey: next.key, resultsSortDir: next.dir }) }

  const worst = summary.grades['极差'] ?? 0
  return (
    <>
      <div className={css.summary}>
        <StatGrid>
          <StatCard label="参评站点" value={`${summary.graded} / ${summary.stations}`} note="有评级 / 全部站点" />
          <StatCard
            label="奖金池（元）"
            value={<span title={`${formatMoney(summary.pool)} 元`}>{formatMoneyShort(summary.pool)}</span>}
            note={poolNote(summary)}
          />
          <StatCard
            label="扣罚合计（元）"
            value={<span title={`${formatMoney(summary.penalty)} 元`}>{formatMoneyShort(summary.penalty)}</span>}
            note={summary.graded === 0 ? '没有站点参评' : summary.penalty > 0 ? `${worst} 个极差站点` : '没有扣罚'}
            tone={summary.penalty > 0 ? 'error' : 'ok'}
          />
          <StatCard
            label="缺值站点"
            value={summary.missing}
            note={summary.missing === 0 ? '没有缺值' : missingOnly ? '已只看这些站点' : '点击只看这些站点'}
            tone={summary.missing > 0 ? 'warn' : 'ok'}
            onClick={() => { onPatch({ resultsMissingOnly: !missingOnly }) }}
          />
        </StatGrid>
        <GradeDistribution slices={slices} grade={grade} onPick={pickGrade} />
      </div>

      <div className={css.filters}>
        <Input
          id="results-search"
          icon={<IconSearchOutlineRegular size={16} />}
          value={query}
          onChange={event => { onPatch({ resultsQuery: event.target.value }) }}
          placeholder="站点名或编号"
          aria-label="搜索站点"
          className={clsx(css.search)}
        />
        <Chips options={chips} value={grade} onPick={pickGrade} label="评级" />
        <select
          className={css.select}
          aria-label="分组"
          value={activeGroupKey}
          onChange={event => { onPatch({ resultsGroupKey: event.target.value, resultsGroupValue: '' }) }}
        >
          <option value="">分组：不限</option>
          {keys.map(key => <option key={key} value={key}>{key}</option>)}
        </select>
        {activeGroupKey ? (
          <select
            className={css.select}
            aria-label={`${activeGroupKey}的取值`}
            value={activeGroupValue}
            onChange={event => { onPatch({ resultsGroupValue: event.target.value }) }}
          >
            <option value="">全部</option>
            {values.map(item => <option key={item.value} value={item.value}>{item.value}（{item.count}）</option>)}
          </select>
        ) : null}
        <button
          type="button"
          role="switch"
          aria-checked={missingOnly}
          className={clsx(css.switch, missingOnly && css.switchOn)}
          onClick={() => { onPatch({ resultsMissingOnly: !missingOnly }) }}
        >
          <span className={css.knob} aria-hidden />
          只看有缺值
        </button>
        <span className={css.count} aria-live="polite">显示 {rows.length} / {stations.length} 个站点</span>
      </div>

      <div className={css.layout}>
        <div className={css.mainCol}>
          {rows.length === 0 ? (
            stations.length > 0 ? (
              <EmptyState action={<Button size="sm" onClick={clear}>清除筛选</Button>}>
                没有符合筛选条件的站点。
              </EmptyState>
            ) : (
              <EmptyState>这次运行没有站点。</EmptyState>
            )
          ) : (
            <ResultsTable
              rows={rows}
              rules={rules}
              sortKey={sortKey}
              sortDir={sortDir}
              selectedId={stationId}
              total={stations.length}
              onSort={onSort}
              onOpen={id => { onPatch({ resultsStationId: id }) }}
            />
          )}
        </div>
        {selected ? (
          <StationDetail station={selected} rules={rules} runId={data.runId} source={data.source} synthetic={data.synthetic} label={data.label} overlay={overlay} openTrace={openTrace} onClose={onClose} />
        ) : null}
      </div>
    </>
  )
}
