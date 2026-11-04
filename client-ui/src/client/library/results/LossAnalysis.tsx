/** 失分分析: one station's item losses, largest first, each number opening its trace. */
import { useContext, useId, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchInjected } from '../../contract.ts'
import { useLogError, useModel, VersionContext } from '../data/index.ts'
import { LineageHeader } from '../../lineage/LineagePopover.tsx'
import { useCached } from '../data/cache.ts'
import { libraryRemote, type DiagnosisItem, type ResultRule, type ResultStation, type StationDiagnosis } from '../../remote.ts'
import { formatScore } from './derive.ts'
import {
  adjustHeading, byLoss, deltaTone, formatAdjustValue, lossBarPercent, lossRow, maxLoss, medianLine, overrideLabel,
  restZeroLabel, splitAdjusts, type DeltaTone, type LossRowView,
} from './whatif-view.ts'
import { TraceNum } from './widgets.tsx'
import css from './ResultsView.module.css'

function errorText(error: Error): string {
  return error.message.trim() || '未知错误'
}

/** Card line: whole weights stay whole (权重 10), fractional weights keep one decimal. */
function weightText(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  if (Number.isInteger(value)) return String(value)
  return formatScore(value)
}

function toneClass(tone: DeltaTone): string | undefined {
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
  const gap = medianLine(item.score, item.regionMedian, region)
  const trace = item.traceId || null
  return (
    <span className={toneClass(gap.tone)}>
      <TraceNum text={gap.signed ?? gap.text} trace={trace} runId={runId} label={`${item.item}与区域中位数的差`} openTrace={openTrace} />
    </span>
  )
}

function LossExtra({ item, row, nameOf }: { item: DiagnosisItem; row: LossRowView; nameOf: (id: string) => string }) {
  const overrides = item.overrides.map(override => overrideLabel(override.id, override.name || nameOf(override.id))).join('、')
  const reason = row.reason ?? item.reason ?? null
  if (!overrides && !reason) return null
  return (
    <p className={css.lossCardExtra}>
      {overrides ? <span>覆盖：{overrides}</span> : null}
      {overrides && reason ? ' ' : null}
      {reason ? <span>{reason}</span> : null}
    </p>
  )
}

function LossRows({ item, row, region, max, runId, nameOf, openTrace }: {
  item: DiagnosisItem
  row: LossRowView
  region: string | null
  max: number
  runId: string
  nameOf: (id: string) => string
  openTrace: WorkbenchInjected['openTrace']
}) {
  const versionId = useContext(VersionContext)
  const trace = item.traceId || null
  const overrides = item.overrides.map(override => overrideLabel(override.id, override.name || nameOf(override.id))).join('、')
  const reason = row.reason ?? item.reason ?? null
  const columns = region ? 6 : 5
  return (
    <>
      <tr>
        <th scope="row">{versionId ? <LineageHeader target={{ versionId, id: item.rule }} title={`${item.item}：点击查看怎么计分`}>{item.item}</LineageHeader> : item.item}</th>
        <td><TraceNum text={row.metric} trace={trace} runId={runId} label={`${item.item}指标值`} openTrace={openTrace} /></td>
        <td>
          {item.weight === null ? '—' : (
            <TraceNum text={weightText(item.weight)} trace={trace} runId={runId} label={`${item.item}权重`} openTrace={openTrace} />
          )}
        </td>
        <td>
          <TraceNum text={row.score} trace={trace} runId={runId} label={`${item.item}得分`} openTrace={openTrace} />
        </td>
        <td>
          <span className={css.lossBarCell}>
            <span className={css.lossBar} aria-hidden><span style={{ width: `${row.scored ? lossBarPercent(item.lost, max) : 0}%` }} /></span>
            <TraceNum text={row.lost} trace={trace} runId={runId} label={`${item.item}失分`} openTrace={openTrace} />
          </span>
        </td>
        {region ? <td><DeltaCell item={item} region={region} runId={runId} openTrace={openTrace} /></td> : null}
      </tr>
      {overrides || reason ? (
        <tr className={css.lossExtra}>
          <td colSpan={columns}>
            {overrides ? <span>覆盖：{overrides}</span> : null}
            {overrides && reason ? ' ' : null}
            {reason ? <span>{reason}</span> : null}
          </td>
        </tr>
      ) : null}
    </>
  )
}

/** Two lines per item. Shown only when the loss container is under 460px. */
function LossCard({ item, row, region, max, runId, nameOf, openTrace }: {
  item: DiagnosisItem
  row: LossRowView
  region: string | null
  max: number
  runId: string
  nameOf: (id: string) => string
  openTrace: WorkbenchInjected['openTrace']
}) {
  const trace = item.traceId || null
  const gap = medianLine(item.score, item.regionMedian, region)
  const percent = row.scored ? lossBarPercent(item.lost, max) : 0
  return (
    <li className={css.lossCard}>
      <div className={css.lossCardHead}>
        <span className={css.lossCardName}>{item.item}</span>
        <span className={css.lossCardLost}>
          <span className={css.lossCardLostLabel}>失分</span>
          <TraceNum text={row.lost} trace={trace} runId={runId} label={`${item.item}失分`} openTrace={openTrace} />
        </span>
      </div>
      {percent > 0 ? (
        <span className={css.lossCardTrack} aria-hidden>
          <span className={css.lossCardBar} style={{ width: `${percent}%` }} />
        </span>
      ) : null}
      <p className={css.lossCardMeta}>
        <span>指标值 </span>
        <TraceNum text={row.metric} trace={trace} runId={runId} label={`${item.item}指标值`} openTrace={openTrace} />
        <span aria-hidden> · </span>
        <span>权重 </span>
        <TraceNum text={weightText(item.weight)} trace={trace} runId={runId} label={`${item.item}权重`} openTrace={openTrace} />
        <span aria-hidden> · </span>
        <span>得分 </span>
        <TraceNum text={row.score} trace={trace} runId={runId} label={`${item.item}得分`} openTrace={openTrace} />
        {!region ? null : <span aria-hidden> · </span>}
        {!region ? null : gap.signed ? (
          <>
            <span>区域中位数 </span>
            <span className={toneClass(gap.tone)}>
              <TraceNum text={gap.signed} trace={trace} runId={runId} label={`${item.item}与区域中位数的差`} openTrace={openTrace} />
            </span>
          </>
        ) : (
          <TraceNum text={gap.text} trace={trace} runId={runId} label={`${item.item}与区域中位数的差`} openTrace={openTrace} />
        )}
      </p>
      <LossExtra item={item} row={row} nameOf={nameOf} />
    </li>
  )
}

function AdjustBlock({ diagnosis, adjusts, openTrace }: {
  diagnosis: StationDiagnosis
  adjusts: readonly DiagnosisItem[]
  openTrace: WorkbenchInjected['openTrace']
}) {
  const headingId = useId()
  const { shown, zeroCount } = splitAdjusts(adjusts)
  const rest = restZeroLabel(zeroCount)
  const heading = adjustHeading(diagnosis.adjustment)
  const tone = toneClass(deltaTone(diagnosis.adjustment))
  return (
    <div className={css.adjust}>
      <h4 id={headingId} className={css.subTitle}>
        调分{' '}
        <span className={tone}>
          <TraceNum text={heading} trace={`${diagnosis.station}/total/adjust`} runId={diagnosis.runId} label="调分" openTrace={openTrace} />
        </span>
      </h4>
      {shown.length > 0 ? (
        <ul className={css.adjustList} aria-labelledby={headingId}>
          {shown.map(item => (
            <li key={item.rule || item.item} className={css.adjustRow}>
              <span className={css.adjustName}>{item.item}</span>
              <span className={toneClass(deltaTone(item.score))}>
                <TraceNum
                  text={formatAdjustValue(item.score)}
                  trace={item.traceId || null}
                  runId={diagnosis.runId}
                  label={`${item.item}调分`}
                  openTrace={openTrace}
                />
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {rest ? <p className={css.itemMeta}>{rest}</p> : null}
    </div>
  )
}

function LossList({ diagnosis, station, rules, openTrace, nameOf }: {
  diagnosis: StationDiagnosis
  station: ResultStation | null
  rules: readonly ResultRule[]
  openTrace: WorkbenchInjected['openTrace']
  nameOf: (id: string) => string
}) {
  const unitOf = new Map(rules.map(rule => [rule.id, rule.unit ?? null]))
  const rowOf = (item: DiagnosisItem) => lossRow(item, station?.items[item.rule], unitOf.get(item.rule) ?? null)
  // Weight items carry the losses; 调分 / 调级 items have no weight and act through the adjustment line.
  const items = byLoss(diagnosis.items.filter(item => item.weight !== null))
  const adjusts = diagnosis.items.filter(item => item.weight === null && item.assessed)
  const scale = maxLoss(items)
  const showAdjust = diagnosis.adjustment !== null || adjusts.length > 0
  return (
    <>
      {/* No total: the header says why once; a gap with a total (the invariant does not close) is said here. */}
      {diagnosis.gapReason && station?.total !== null ? <p className={css.missing} role="status">{diagnosis.gapReason}</p> : null}
      {items.length === 0 ? <p className={css.muted}>没有可列的考核项。</p> : (
        <div className={css.lossBlock}>
          <div className={css.lossTableWrap}>
            <div className={css.lossScroll}>
              <table className={css.lossTable}>
                <caption className={css.srOnly}>失分分析</caption>
                <colgroup>
                  <col className={css.colItem} />
                  <col className={css.colWeight} />
                  <col className={css.colWeight} />
                  <col className={css.colScore} />
                  <col className={css.colLost} />
                  {diagnosis.region ? <col className={css.colDelta} /> : null}
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">考核项</th>
                    <th scope="col">指标值</th>
                    <th scope="col">权重</th>
                    <th scope="col">得分</th>
                    <th scope="col">失分条</th>
                    {diagnosis.region ? <th scope="col">与区域中位数差</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {items.map(item => (
                    <LossRows
                      key={item.rule || item.item}
                      item={item}
                      row={rowOf(item)}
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
          </div>
          <ul className={css.lossCards}>
            {items.map(item => (
              <LossCard
                key={item.rule || item.item}
                item={item}
                row={rowOf(item)}
                region={diagnosis.region}
                max={scale}
                runId={diagnosis.runId}
                nameOf={nameOf}
                openTrace={openTrace}
              />
            ))}
          </ul>
        </div>
      )}
      {showAdjust ? <AdjustBlock diagnosis={diagnosis} adjusts={adjusts} openTrace={openTrace} /> : null}
    </>
  )
}

/**
 * Load and render one station's losses. The sample/synthetic note lives once on the station panel.
 * Esc is left to the station panel; this section has no form of its own.
 */
export function LossAnalysis({ runId, stationId, station = null, rules = [], openTrace }: {
  runId: string
  stationId: string
  /** The results row: metric values and missing reasons for the item rows. */
  station?: ResultStation | null
  rules?: readonly ResultRule[]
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
        <LossList diagnosis={state.data} station={station} rules={rules} openTrace={openTrace} nameOf={model.nameOf} />
      ) : null}
    </section>
  )
}
