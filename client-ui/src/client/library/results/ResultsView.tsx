/** 考核结果: data-source bar, summary tiles, filters, and the station table. */
import { useContext, useEffect, useState } from 'react'
import clsx from 'clsx'
import { Button, IconSearchOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchInjected } from '../../contract.ts'
import { Chips } from '../common/primitives.tsx'
import type { ViewProps } from '../common/types.ts'
import { useLogError, useModel, VersionContext } from '../data/index.ts'
import {
  barTone, formatMoney, formatMoneyShort, gradeDistribution, gradeKey, groupKeys, groupValues, phraseFromRun, poolNote, sourceBarText, sourcePhrase,
  toggleGrade, visibleStations, type ResultsFilter, type SortDir, type SortKey,
} from './derive.ts'
import { useAssessment, useDataSource } from './hooks.ts'
import { ResultsTable } from './ResultsTable.tsx'
import { StationDetail } from './StationDetail.tsx'
import { Skeleton } from './widgets.tsx'
import css from './ResultsView.module.css'

const NARROW = '(max-width: 640px)'

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(NARROW).matches)
  useEffect(() => {
    const media = window.matchMedia(NARROW)
    const apply = () => { setNarrow(media.matches) }
    apply()
    media.addEventListener('change', apply)
    return () => { media.removeEventListener('change', apply) }
  }, [])
  return narrow
}

function focusStation(id: string): void {
  const row = document.getElementById(`results-row-${id}`)
  const card = document.getElementById(`results-card-${id}`)
  const target = [row, card].find(el => el instanceof HTMLElement && el.getClientRects().length > 0)
  if (target instanceof HTMLElement) target.focus()
  else document.getElementById('results-search')?.focus()
}

function errorText(error: Error): string {
  return error.message.trim() || '未知错误'
}

/**
 * Render the assessment results of the selected library version.
 * Entering the view, or switching version, computes on the current data source.
 */
export function ResultsView({ useStore, actions, openTrace }: ViewProps & Pick<WorkbenchInjected, 'openTrace'>) {
  const versionId = useContext(VersionContext)
  const model = useModel()
  const narrow = useNarrow()
  const [nonce, setNonce] = useState(0)
  const source = useDataSource(nonce)
  const run = useAssessment(versionId, nonce)
  useLogError(source.error)
  useLogError(run.error)
  const retry = () => { setNonce(n => n + 1) }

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
  const phrase = status ? sourcePhrase(status) : data ? phraseFromRun(data) : '正在读取'
  const city = data?.city || model.entry?.scope.values.join('、') || ''
  const period = model.entry?.period ?? ''
  const tone = barTone({
    sourceError: source.error ? errorText(source.error) : status?.error,
    status,
    run: data,
  })
  const bar = status?.error
    ? `数据来源不可用：${status.error}`
    : source.error
      ? `数据来源不可用：${errorText(source.error)}`
      : sourceBarText({
        phrase,
        city,
        period,
        stations: data?.summary.stations,
        runId: data?.runId,
        computing: run.loading,
      })

  const closeDetail = () => {
    const id = stationId
    actions.patch({ resultsStationId: '' })
    queueMicrotask(() => { focusStation(id) })
  }

  return (
    <section className={css.view} aria-label="考核结果">
      <div className={css.source} data-tone={tone} role="status">
        {source.loading && !status && !source.error ? <span className={clsx(css.skel, css.skelWide)} /> : (
          <span className={css.sourceText} title={status?.note || undefined}>{bar}</span>
        )}
        {status?.error || source.error ? <Button size="sm" onClick={retry}>重试</Button> : null}
        <span className={css.sourceActions}>
          <Button size="sm" onClick={retry} disabled={run.loading}>{run.loading ? '计算中…' : '重新计算'}</Button>
        </span>
      </div>

      {run.loading && !data ? <Skeleton label="正在计算考核结果" /> : null}
      {run.error ? (
        <div className={css.errorBox} role="alert">
          <p>考核结果计算失败：{errorText(run.error)}</p>
          <Button size="sm" onClick={retry}>重试</Button>
        </div>
      ) : null}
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
          narrow={narrow}
          openTrace={openTrace}
          onPatch={change => { actions.patch(change) }}
          onClose={closeDetail}
        />
      ) : null}
    </section>
  )
}

function ResultsBody({ data, query, grade, groupKey, groupValue, missingOnly, sortKey, sortDir, stationId, narrow, openTrace, onPatch, onClose }: {
  data: NonNullable<ReturnType<typeof useAssessment>['data']>
  query: string
  grade: string
  groupKey: string
  groupValue: string
  missingOnly: boolean
  sortKey: string
  sortDir: SortDir
  stationId: string
  narrow: boolean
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

  return (
    <>
      <div className={css.tiles}>
        <div className={css.tile}>
          <div className={css.tileLabel}>参评站点</div>
          <div className={css.tileValue}>{summary.graded} / {summary.stations}</div>
          <div className={css.tileSub}>有评级 / 全部站点</div>
        </div>
        <div className={clsx(css.tile, css.tileWide)}>
          <div className={css.tileLabel}>评级分布</div>
          <div className={css.barRow}>
            {slices.filter(slice => slice.count > 0).map(slice => (
              <button
                key={slice.grade}
                type="button"
                className={css.seg}
                data-grade={gradeKey(slice.grade)}
                style={{ flexGrow: slice.count }}
                aria-pressed={grade === slice.grade}
                aria-label={`${slice.grade} ${slice.count} 个站点，按此筛选`}
                onClick={() => { pickGrade(slice.grade) }}
              />
            ))}
          </div>
          <ul className={css.legend}>
            {slices.map(slice => (
              <li key={slice.grade}>
                <button type="button" className={css.legendBtn} aria-pressed={grade === slice.grade} onClick={() => { pickGrade(slice.grade) }}>
                  <span className={css.swatch} data-grade={gradeKey(slice.grade)} aria-hidden />
                  {slice.grade} {slice.count}
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className={css.tile}>
          <div className={css.tileLabel}>奖金池（元）</div>
          <div className={css.tileValue} title={`${formatMoney(summary.pool)} 元`}>{formatMoneyShort(summary.pool)}</div>
          <div className={css.tileSub}>{poolNote(summary)}</div>
        </div>
        <div className={css.tile}>
          <div className={css.tileLabel}>扣罚合计（元）</div>
          <div className={css.tileValue} data-tone={summary.penalty > 0 ? 'bad' : undefined} title={`${formatMoney(summary.penalty)} 元`}>{formatMoneyShort(summary.penalty)}</div>
          <div className={css.tileSub}>{summary.penalty > 0 ? `${summary.grades['极差'] ?? 0} 个极差站点` : '没有扣罚'}</div>
        </div>
        <button
          type="button"
          className={clsx(css.tile, css.tileButton)}
          aria-pressed={missingOnly}
          aria-label={`缺值站点 ${summary.missing}，只看有缺值`}
          onClick={() => { onPatch({ resultsMissingOnly: !missingOnly }) }}
        >
          <div className={css.tileLabel}>缺值站点</div>
          <div className={css.tileValue} data-tone={summary.missing > 0 ? 'warn' : 'ok'}>{summary.missing}</div>
          <div className={css.tileSub}>{summary.missing > 0 ? '点击只看这些站点' : '没有缺值'}</div>
        </button>
      </div>

      <div className={css.filters}>
        <Input
          id="results-search"
          icon={<IconSearchOutlineRegular size={16} />}
          value={query}
          onChange={event => { onPatch({ resultsQuery: event.target.value }) }}
          placeholder="站点名或 ID"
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
            <div className={css.empty}>
              <p>{stations.length === 0 ? '这次运行没有站点。' : '没有符合筛选条件的站点。'}</p>
              {stations.length > 0 ? <Button size="sm" onClick={clear}>清除筛选</Button> : null}
            </div>
          ) : (
            <ResultsTable
              rows={rows}
              rules={rules}
              scale={stations}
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
          <StationDetail station={selected} rules={rules} runId={data.runId} source={data.source} synthetic={data.synthetic} label={data.label} narrow={narrow} openTrace={openTrace} onClose={onClose} />
        ) : null}
      </div>
    </>
  )
}
