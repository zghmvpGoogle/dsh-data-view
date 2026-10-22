/** 改善模拟: next-grade search, or a custom measure target, against the stored run. */
import { useId, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchInjected } from '../../contract.ts'
import { useModel } from '../data/index.ts'
import { libraryRemote, type ResultRule, type SimulateView, type StationShift } from '../../remote.ts'
import { formatMoney, formatScore } from './derive.ts'
import {
  deltaTone, formatSignedMoney, nextGradeParts, restLabel, splitAffected, type DeltaTone,
} from './whatif-view.ts'
import { GradeTag, SourceCaution, TraceNum } from './widgets.tsx'
import css from './ResultsView.module.css'

function errorText(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  const text = String(error ?? '').trim()
  return text || '未知错误'
}

function toneClass(tone: DeltaTone): string | undefined {
  if (tone === 'up') return css.deltaUp
  if (tone === 'down') return css.deltaDown
  return undefined
}

function citedRun(view: SimulateView): string {
  return view.scenarioRunId ?? view.baselineRunId
}

/** Enter in a select submits. A number input uses the form's submit event. */
function submitOnEnter(event: ReactKeyboardEvent<HTMLElement>, submit: () => void): void {
  if (event.key !== 'Enter' || !(event.target instanceof HTMLSelectElement)) return
  event.preventDefault()
  submit()
}

/** Esc clears a result or a typed value and does not close the station panel. */
function cancelOnEscape(event: ReactKeyboardEvent<HTMLElement>, dirty: boolean, cancel: () => void): void {
  if (event.key !== 'Escape' || !dirty) return
  event.preventDefault()
  event.stopPropagation()
  cancel()
}

function AffectedList({ rows, baselineRunId, cited, openTrace }: {
  rows: readonly StationShift[]
  baselineRunId: string
  cited: string
  openTrace: WorkbenchInjected['openTrace']
}) {
  const { shown, rest } = splitAffected(rows)
  const more = restLabel(rest)
  if (shown.length === 0) return <p className={css.muted}>没有站点发生变化。</p>
  return (
    <>
      <h4 className={css.subTitle}>受影响站点（{rows.length}）</h4>
      <ul className={css.affected} aria-label="受影响站点">
        {shown.map(row => {
          const bonusTone = deltaTone(row.bonus.delta)
          const beforeGradeTrace = row.grade.beforeTrace
          const afterGradeTrace = row.grade.trace
          const beforeGrade = beforeGradeTrace
            ? { onOpen: () => { openTrace({ runId: baselineRunId, traceId: beforeGradeTrace }) } }
            : {}
          const afterGrade = afterGradeTrace
            ? { onOpen: () => { openTrace({ runId: cited, traceId: afterGradeTrace }) } }
            : {}
          return (
            <li key={row.station} className={css.affectedRow}>
              <span className={css.itemName}>{row.name}<span className={css.stationId}>{row.station}</span></span>
              <span>
                总分 <TraceNum text={formatScore(row.total.before)} trace={row.total.beforeTrace ?? null} runId={baselineRunId} label={`${row.name}总分（前）`} openTrace={openTrace} />
                {' → '}
                <TraceNum text={formatScore(row.total.after)} trace={row.total.trace} runId={cited} label={`${row.name}总分（后）`} openTrace={openTrace} />
              </span>
              <span className={css.gradeLine}>
                评级 <GradeTag grade={row.grade.before} {...beforeGrade} />
                <span aria-hidden> → </span>
                <GradeTag grade={row.grade.after} {...afterGrade} />
              </span>
              <span className={toneClass(bonusTone)}>
                奖金变化 <TraceNum text={formatSignedMoney(row.bonus.delta)} trace={row.bonus.trace} runId={cited} label={`${row.name}奖金`} openTrace={openTrace} />
              </span>
            </li>
          )
        })}
      </ul>
      {more ? <p className={css.muted}>{more}</p> : null}
    </>
  )
}

function StationCompare({ row, baselineRunId, cited, openTrace }: {
  row: StationShift
  baselineRunId: string
  cited: string
  openTrace: WorkbenchInjected['openTrace']
}) {
  const beforeGradeTrace = row.grade.beforeTrace
  const afterGradeTrace = row.grade.trace
  const beforeGrade = beforeGradeTrace
    ? { onOpen: () => { openTrace({ runId: baselineRunId, traceId: beforeGradeTrace }) } }
    : {}
  const afterGrade = afterGradeTrace
    ? { onOpen: () => { openTrace({ runId: cited, traceId: afterGradeTrace }) } }
    : {}
  return (
    <div className={css.compare}>
      <p className={css.compareLine}>
        总分 <TraceNum text={formatScore(row.total.before)} trace={row.total.beforeTrace ?? null} runId={baselineRunId} label="总分（前）" openTrace={openTrace} />
        {' → '}
        <TraceNum text={formatScore(row.total.after)} trace={row.total.trace} runId={cited} label="总分（后）" openTrace={openTrace} />
      </p>
      <p className={css.compareLine}>
        评级 <GradeTag grade={row.grade.before} {...beforeGrade} />
        <span aria-hidden> → </span>
        <GradeTag grade={row.grade.after} {...afterGrade} />
      </p>
      <p className={css.compareLine}>
        奖金 <TraceNum text={formatMoney(row.bonus.before)} trace={row.bonus.beforeTrace ?? null} runId={baselineRunId} label="奖金（前）" openTrace={openTrace} />
        {' → '}
        <TraceNum text={formatMoney(row.bonus.after)} trace={row.bonus.trace} runId={cited} label="奖金（后）" openTrace={openTrace} />
      </p>
    </div>
  )
}

function NextGradeResult({ view, openTrace }: { view: SimulateView; openTrace: WorkbenchInjected['openTrace'] }) {
  const search = view.nextGrade
  if (!search) return null
  if (!search.reachable) return <p className={css.missing} role="status">{search.note || '达不到下一级。'}</p>
  const cited = citedRun(view)
  const parts = nextGradeParts({
    reachable: true,
    measureName: search.measureName,
    from: search.from,
    to: search.to,
    gradeAfter: search.gradeAfter,
    note: search.note,
    totalBefore: view.station.total.before,
    totalAfter: view.station.total.after,
    bonusBefore: view.station.bonus.before,
    bonusAfter: view.station.bonus.after,
  })
  const gradeTrace = view.station.grade.trace
  const afterGrade = gradeTrace
    ? { onOpen: () => { openTrace({ runId: cited, traceId: gradeTrace }) }, openLabel: `升到${parts.grade}` }
    : {}
  return (
    <div className={css.result} role="status" aria-live="polite">
      <p className={css.compareLine}>
        把{parts.measureName}从 {parts.from} 改到 {parts.to} 可升到<GradeTag grade={search.gradeAfter} {...afterGrade} />
        ，总分 <TraceNum text={parts.totalBefore} trace={view.station.total.beforeTrace ?? null} runId={view.baselineRunId} label="总分（前）" openTrace={openTrace} />
        {' → '}
        <TraceNum text={parts.totalAfter} trace={view.station.total.trace} runId={cited} label="总分（后）" openTrace={openTrace} />
        ，奖金 <TraceNum text={parts.bonusBefore} trace={view.station.bonus.beforeTrace ?? null} runId={view.baselineRunId} label="奖金（前）" openTrace={openTrace} />
        {' → '}
        <TraceNum text={parts.bonusAfter} trace={view.station.bonus.trace} runId={cited} label="奖金（后）" openTrace={openTrace} />
      </p>
      <AffectedList rows={view.changed} baselineRunId={view.baselineRunId} cited={cited} openTrace={openTrace} />
    </div>
  )
}

function CustomResult({ view, openTrace }: { view: SimulateView; openTrace: WorkbenchInjected['openTrace'] }) {
  const cited = citedRun(view)
  return (
    <div className={css.result} role="status" aria-live="polite">
      <h4 className={css.subTitle}>本站前后</h4>
      <StationCompare row={view.station} baselineRunId={view.baselineRunId} cited={cited} openTrace={openTrace} />
      <AffectedList rows={view.changed} baselineRunId={view.baselineRunId} cited={cited} openTrace={openTrace} />
    </div>
  )
}

/**
 * Two forms: lift one assessment item to the next grade, or set a measure to a target value.
 * Enter submits the focused form. Esc clears a result or an error and does not close the panel.
 */
export function ImproveSim({ runId, stationId, rules, source, synthetic, label, openTrace }: {
  runId: string
  stationId: string
  rules: readonly ResultRule[]
  source: string
  synthetic: boolean
  label: string
  openTrace: WorkbenchInjected['openTrace']
}) {
  const model = useModel()
  const ruleField = useId()
  const measureField = useId()
  const valueField = useId()
  const [rule, setRule] = useState('')
  const [measure, setMeasure] = useState('')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState<'next' | 'custom' | null>(null)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<'next' | 'custom' | null>(null)
  const [view, setView] = useState<SimulateView | null>(null)
  const dirty = Boolean(view || error || value.trim())
  const clear = () => { setView(null); setError(''); setMode(null); setValue('') }

  const run = async (kind: 'next' | 'custom') => {
    if (busy) return
    setError('')
    if (kind === 'next' && !rule) { setError('请选择考核项'); return }
    const parsed = Number(value)
    if (kind === 'custom' && (!measure || !value.trim() || !Number.isFinite(parsed))) {
      setError('请选择度量并填写目标值')
      return
    }
    setBusy(kind)
    try {
      const result = kind === 'next'
        ? await libraryRemote().simulate(runId, stationId, { nextGrade: rule })
        : await libraryRemote().simulate(runId, stationId, { changes: [{ measure, value: parsed }] })
      setView(result)
      setMode(kind)
    } catch (caught) {
      setView(null)
      setMode(kind)
      setError(`改善模拟失败：${errorText(caught)}`)
    } finally { setBusy(null) }
  }

  const weights = rules.filter(item => item.kind === 'weight')
  const options = weights.length > 0 ? weights : rules
  return (
    <section
      className={css.insight}
      aria-label="改善模拟"
      onKeyDown={event => { cancelOnEscape(event, dirty, clear) }}
    >
      <h3 className={css.blockTitle}>改善模拟</h3>
      <SourceCaution source={source} synthetic={synthetic} label={label} />
      <form
        className={css.simForm}
        aria-label="距下一级"
        onSubmit={event => { event.preventDefault(); void run('next') }}
        onKeyDown={event => { submitOnEnter(event, () => { void run('next') }); cancelOnEscape(event, dirty, clear) }}
      >
        <label className={css.srOnly} htmlFor={ruleField}>考核项</label>
        <select id={ruleField} className={css.select} aria-label="考核项" value={rule} onChange={event => { setRule(event.target.value) }}>
          <option value="">{options.length === 0 ? '没有可选的考核项' : '选择考核项'}</option>
          {options.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <Button size="sm" type="submit" disabled={busy !== null || !rule}>{busy === 'next' ? '模拟中…' : '距下一级'}</Button>
      </form>
      <form
        className={css.simForm}
        aria-label="自定义改动"
        onSubmit={event => { event.preventDefault(); void run('custom') }}
        onKeyDown={event => { submitOnEnter(event, () => { void run('custom') }); cancelOnEscape(event, dirty, clear) }}
      >
        <span className={css.itemMeta}>自定义改动</span>
        <label className={css.srOnly} htmlFor={measureField}>度量</label>
        <select id={measureField} className={css.select} aria-label="度量" value={measure} onChange={event => { setMeasure(event.target.value) }}>
          <option value="">{model.measures.length === 0 ? '没有可选的度量' : '选择度量'}</option>
          {model.measures.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <label className={css.srOnly} htmlFor={valueField}>目标值</label>
        <input
          id={valueField}
          className={css.number}
          type="number"
          step="any"
          inputMode="decimal"
          aria-label="目标值"
          placeholder="目标值"
          value={value}
          onChange={event => { setValue(event.target.value) }}
        />
        <Button size="sm" type="submit" disabled={busy !== null}>{busy === 'custom' ? '模拟中…' : '模拟'}</Button>
      </form>
      <p className={css.itemMeta}>改月度度量后整城重算，别的站可能跟着变。</p>
      {busy ? <p className={css.muted} aria-busy="true">正在模拟…</p> : null}
      {error ? <p className={css.inlineError} role="alert">{error}</p> : null}
      {!busy && !view && !error ? <p className={css.muted}>选择考核项看升到下一级要改什么，或填一个度量目标值。</p> : null}
      {view && mode === 'next' ? <NextGradeResult view={view} openTrace={openTrace} /> : null}
      {view && mode === 'custom' ? <CustomResult view={view} openTrace={openTrace} /> : null}
    </section>
  )
}
