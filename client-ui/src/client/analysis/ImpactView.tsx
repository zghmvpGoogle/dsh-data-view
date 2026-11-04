/** 版本影响: score, grade, and payout changes of two versions on the same stations. */
import { provenanceOfRun, unrealText } from '../parts/provenance.ts'
import type { VersionComparison } from '../remote.ts'
import { DataSourceBanner, EmptyState } from '../library/common/ui.tsx'
import { Impact, useVersionComparison, VersionPickers } from '../library/compare/CompareView.tsx'
import { compareErrorText } from '../library/compare/defaults.ts'
import css from '../library/compare/compare.module.css'

/** Where both runs' numbers came from (F2.4: the one provenance reading). */
const provenanceOf = (result: VersionComparison) => provenanceOfRun({ source: result.input, label: result.runs.from.label })

/**
 * Render the engine impact of two scheme versions. Scheme differences stay on 指标库.
 * @returns the version pickers and the station score changes.
 */
export function ImpactView() {
  const { list, versions, fromId, toId, setFrom, setTo, ready, result, hint } = useVersionComparison()
  const provenance = result.data ? provenanceOf(result.data) : null
  const caution = unrealText(provenance)
  if (list.loading) return <p className={css.note}>正在读取版本…</p>
  if (versions.length < 2) return <EmptyState>没有第二个版本。再导入另一个月份或城市后，就可以比较分数变化。</EmptyState>
  return (
    <section className={css.view} aria-label="版本影响">
      {provenance && caution ? <DataSourceBanner kind={provenance.kind} text={caution} /> : null}
      <VersionPickers versions={versions} fromId={fromId} toId={toId} onFrom={setFrom} onTo={setTo} />
      {result.data ? <p className={css.note}>{result.data.sameCity ? '同一城市的两个月份。' : '两个城市。'}</p> : null}
      {!ready && hint ? <EmptyState>{hint}</EmptyState> : null}
      {ready && result.loading ? <p className={css.note}>正在用两个版本各算一遍…</p> : null}
      {ready && result.error ? <p className={css.error} role="alert">{compareErrorText(result.error)}</p> : null}
      {ready && result.data ? <Impact result={result.data} /> : null}
    </section>
  )
}
