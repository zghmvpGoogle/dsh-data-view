/** 版本影响: score, grade, and payout changes of two versions on the same stations. */
import { describeDataSource } from '../parts/data-source.ts'
import type { VersionComparison } from '../remote.ts'
import { DataSourceBanner, EmptyState, type DataSourceKind } from '../library/common/ui.tsx'
import { Impact, useVersionComparison, VersionPickers } from '../library/compare/CompareView.tsx'
import css from '../library/compare/compare.module.css'

function sourceKind(result: VersionComparison): DataSourceKind {
  if (result.input === 'sample') return 'sample'
  if (result.input === 'warehouse') return /合成/.test(result.runs.from.label) ? 'synthetic' : 'warehouse'
  return 'custom'
}

/**
 * Render the engine impact of two scheme versions. Scheme differences stay on 指标库.
 * @returns the version pickers and the station score changes.
 */
export function ImpactView() {
  const { list, versions, fromId, toId, setFrom, setTo, ready, result } = useVersionComparison()
  const described = result.data ? describeDataSource(result.data.input === 'warehouse' ? 'warehouse' : result.data.input, result.data.runs.from.label) : null
  if (list.loading) return <p className={css.note}>正在读取版本…</p>
  if (versions.length < 2) return <EmptyState>没有第二个版本。再导入另一个月份或城市后，就可以比较分数变化。</EmptyState>
  return (
    <section className={css.view} aria-label="版本影响">
      {result.data && described ? <DataSourceBanner kind={sourceKind(result.data)} text={described.note} /> : null}
      <VersionPickers versions={versions} fromId={fromId} toId={toId} onFrom={setFrom} onTo={setTo} />
      {result.data ? <p className={css.note}>{result.data.sameCity ? '同一城市的两个月份。' : '两个城市。'}</p> : null}
      {!ready ? <EmptyState>请选两个不同的版本。左边是改之前，右边是改之后。</EmptyState> : null}
      {ready && result.loading ? <p className={css.note}>正在用两个版本各算一遍…</p> : null}
      {ready && result.error ? <p className={css.error}>对比失败。重新选择版本再试。</p> : null}
      {ready && result.data ? <Impact result={result.data} /> : null}
    </section>
  )
}
