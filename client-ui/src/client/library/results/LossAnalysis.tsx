/** 失分分析: one station's item losses, largest first, each number opening its trace. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchInjected } from '../../contract.ts'
import { useLogError, useModel } from '../data/index.ts'
import { useCached } from '../data/cache.ts'
import { libraryRemote, type DiagnosisItem, type StationDiagnosis } from '../../remote.ts'
import { formatScore } from './derive.ts'
import { byLoss, deltaTone, formatSignedScore, lossBarPercent, maxLoss, medianDelta, overrideLabel } from './whatif-view.ts'
import { SourceCaution, TraceNum } from './widgets.tsx'
import css from './ResultsView.module.css'

function errorText(error: Error): string {
  return error.message.trim() || '未知错误'
}

function toneClass(tone: ReturnType<typeof deltaTone>): string | undefined {
  if (tone === 'up') return css.deltaUp
  if (tone === 'down') return css.deltaDown
  return undefined
}

function LossRow({ item, region, max, runId, nameOf, openTrace }: {
  item: DiagnosisItem
  region: string | null
  max: number
  runId: string
  nameOf: (id: string) => string
  openTrace: WorkbenchInjected['openTrace']
}) {
  const trace = item.traceId || null
  const delta = region ? medianDelta(item.score, item.regionMedian) : null
  const tone = deltaTone(delta)
  const gapText = !region ? '无排名区域' : item.score === null || item.regionMedian === null ? '无同区域中位数' : formatSignedScore(delta)
  const overrides = item.overrides.map(override => overrideLabel(override.id, override.name || nameOf(override.id))).join('、')
  return (
    <li>
      <div className={css.itemHead}>
        <span className={css.itemName}>{item.item}</span>
        <span className={css.itemMeta}>
          {item.weight === null ? '无权重' : (
            <>权重 <TraceNum text={formatScore(item.weight)} trace={trace} runId={runId} label={`${item.item}权重`} openTrace={openTrace} /></>
          )}
        </span>
      </div>
      <div className={css.itemNums}>
        <span>得分 <TraceNum text={formatScore(item.score)} trace={trace} runId={runId} label={`${item.item}得分`} openTrace={openTrace} /></span>
        <span className={css.lossLine}>
          失分 <TraceNum text={formatScore(item.lost)} trace={trace} runId={runId} label={`${item.item}失分`} openTrace={openTrace} />
          <span className={css.lossBar} aria-hidden><span style={{ width: `${lossBarPercent(item.lost, max)}%` }} /></span>
        </span>
      </div>
      <p className={css.itemNums}>
        {!region ? (
          <TraceNum text="无排名区域" trace={trace} runId={runId} label={`${item.item}与区域中位数的差`} openTrace={openTrace} />
        ) : item.score === null || item.regionMedian === null ? (
          <TraceNum text="无同区域中位数" trace={trace} runId={runId} label={`${item.item}与区域中位数的差`} openTrace={openTrace} />
        ) : (
          <>
            与区域中位数{' '}
            <span className={toneClass(tone)}>
              <TraceNum text={gapText} trace={trace} runId={runId} label={`${item.item}与区域中位数的差`} openTrace={openTrace} />
            </span>
          </>
        )}
      </p>
      {overrides ? <p className={css.itemMeta}>覆盖：{overrides}</p> : null}
      {item.reason ? <p className={css.exemptNote}>{item.reason}</p> : null}
    </li>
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
        <ul className={css.items}>
          {items.map(item => (
            <LossRow
              key={item.rule || item.item}
              item={item}
              region={diagnosis.region}
              max={scale}
              runId={diagnosis.runId}
              nameOf={nameOf}
              openTrace={openTrace}
            />
          ))}
        </ul>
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
 * Load and render one station's losses. Sample and synthetic runs carry the unreal-result note.
 * Esc is left to the station panel; this section has no form of its own.
 */
export function LossAnalysis({ runId, stationId, source, synthetic, label, openTrace }: {
  runId: string
  stationId: string
  source: string
  synthetic: boolean
  label: string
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
      <SourceCaution source={source} synthetic={synthetic} label={label} />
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
