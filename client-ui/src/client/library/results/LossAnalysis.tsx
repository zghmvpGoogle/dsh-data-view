/** 失分分析: one station's item losses, largest first, each number opening its trace. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchInjected } from '../../contract.ts'
import { useLogError, useModel } from '../data/index.ts'
import { useCached } from '../data/cache.ts'
import { libraryRemote, type DiagnosisItem, type StationDiagnosis } from '../../remote.ts'
import { formatScore } from './derive.ts'
import { byLoss, deltaTone, formatSignedScore, lossBarPercent, maxLoss, medianDelta, overrideLabel } from './whatif-view.ts'
import { TraceNum } from './widgets.tsx'
import css from './ResultsView.module.css'

function errorText(error: Error): string {
  return error.message.trim() || '未知错误'
}

function toneClass(tone: ReturnType<typeof deltaTone>): string | undefined {
  if (tone === 'up') return css.deltaUp
  if (tone === 'down') return css.deltaDown
  return undefined
}

function DeltaCell({ item, region, runId, openTrace }: {
  item: DiagnosisItem
  region: string | null
  runId: string
  openTrace: WorkbenchInjected['openTrace']
}) {
  const trace = item.traceId || null
  const label = `${item.item}与区域中位数的差`
  if (!region) return <TraceNum text="无排名区域" trace={trace} runId={runId} label={label} openTrace={openTrace} />
  if (item.score === null || item.regionMedian === null) {
    return <TraceNum text="无同区域中位数" trace={trace} runId={runId} label={label} openTrace={openTrace} />
  }
  const delta = medianDelta(item.score, item.regionMedian)
  return (
    <span className={toneClass(deltaTone(delta))}>
      <TraceNum text={formatSignedScore(delta)} trace={trace} runId={runId} label={label} openTrace={openTrace} />
    </span>
  )
}

function LossRows({ item, region, max, runId, nameOf, openTrace }: {
  item: DiagnosisItem
  region: string | null
  max: number
  runId: string
  nameOf: (id: string) => string
  openTrace: WorkbenchInjected['openTrace']
}) {
  const trace = item.traceId || null
  const overrides = item.overrides.map(override => overrideLabel(override.id, override.name || nameOf(override.id))).join('、')
  return (
    <>
      <tr>
        <th scope="row">{item.item}</th>
        <td>
          {item.weight === null ? '—' : (
            <TraceNum text={formatScore(item.weight)} trace={trace} runId={runId} label={`${item.item}权重`} openTrace={openTrace} />
          )}
        </td>
        <td>
          <TraceNum text={formatScore(item.score)} trace={trace} runId={runId} label={`${item.item}得分`} openTrace={openTrace} />
        </td>
        <td>
          <span className={css.lossBarCell}>
            <span className={css.lossBar} aria-hidden><span style={{ width: `${lossBarPercent(item.lost, max)}%` }} /></span>
            <TraceNum text={formatScore(item.lost)} trace={trace} runId={runId} label={`${item.item}失分`} openTrace={openTrace} />
          </span>
        </td>
        <td><DeltaCell item={item} region={region} runId={runId} openTrace={openTrace} /></td>
      </tr>
      {overrides || item.reason ? (
        <tr className={css.lossExtra}>
          <td colSpan={5}>
            {overrides ? <span>覆盖：{overrides}</span> : null}
            {overrides && item.reason ? ' ' : null}
            {item.reason ? <span>{item.reason}</span> : null}
          </td>
        </tr>
      ) : null}
    </>
  )
}

function LossList({ diagnosis, openTrace, nameOf }: {
  diagnosis: StationDiagnosis
  openTrace: WorkbenchInjected['openTrace']
  nameOf: (id: string) => string
}) {
  // Weight items carry the losses; 调分 / 调级 items have no weight and act through the adjustment line.
  const items = byLoss(diagnosis.items.filter(item => item.weight !== null))
  const adjusts = diagnosis.items.filter(item => item.weight === null && item.assessed)
  const scale = maxLoss(items)
  return (
    <>
      {diagnosis.gapReason ? <p className={css.missing} role="status">{diagnosis.gapReason}</p> : null}
      {items.length === 0 ? <p className={css.muted}>没有可列的考核项。</p> : (
        <div className={css.lossScroll}>
          <table className={css.lossTable}>
            <caption className={css.srOnly}>失分分析</caption>
            <thead>
              <tr>
                <th scope="col">考核项</th>
                <th scope="col">权重</th>
                <th scope="col">得分</th>
                <th scope="col">失分条</th>
                <th scope="col">与区域中位数差</th>
              </tr>
            </thead>
            <tbody>
              {items.map(item => (
                <LossRows
                  key={item.rule || item.item}
                  item={item}
                  region={diagnosis.region}
                  max={scale}
                  runId={diagnosis.runId}
                  nameOf={nameOf}
                  openTrace={openTrace}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {diagnosis.adjustment !== null || adjusts.length ? (
        <p className={css.itemMeta}>
          调分 <TraceNum text={formatScore(diagnosis.adjustment)} trace={`${diagnosis.station}/total/adjust`} runId={diagnosis.runId} label="调分" openTrace={openTrace} />
          {adjusts.length ? (
            <>（{adjusts.map((item, i) => (
              <span key={item.rule || item.item}>
                {i ? '、' : ''}{item.item} <TraceNum text={formatScore(item.score)} trace={item.traceId || null} runId={diagnosis.runId} label={`${item.item}调分`} openTrace={openTrace} />
              </span>
            ))}）</>
          ) : null}
        </p>
      ) : null}
    </>
  )
}

/**
 * Load and render one station's losses. The sample/synthetic note lives once on the station panel.
 * Esc is left to the station panel; this section has no form of its own.
 */
export function LossAnalysis({ runId, stationId, openTrace }: {
  runId: string
  stationId: string
  openTrace: WorkbenchInjected['openTrace']
}) {
  const [nonce, setNonce] = useState(0)
  const model = useModel()
  const state = useCached(
    runId && stationId ? `diagnose:${runId}:${stationId}:${nonce}` : null,
    () => libraryRemote().diagnose(runId, stationId),
  )
  useLogError(state.error)
  return (
    <section className={css.insight} aria-label="失分分析">
      <h3 className={css.blockTitle}>失分分析</h3>
      {state.loading ? <p className={css.muted} aria-busy="true">正在分析失分…</p> : null}
      {state.error ? (
        <div className={css.inlineError} role="alert">
          <p>失分分析失败：{errorText(state.error)}</p>
          <Button size="sm" type="button" onClick={() => { setNonce(n => n + 1) }}>重试</Button>
        </div>
      ) : null}
      {!state.loading && !state.error && state.data === null ? <p className={css.muted}>没有这次运行，无法分析失分。</p> : null}
      {!state.loading && !state.error && state.data ? (
        <LossList diagnosis={state.data} openTrace={openTrace} nameOf={model.nameOf} />
      ) : null}
    </section>
  )
}
