// Station loss analysis and what-if scoring for a stored run.
// Engine functions come only from ProposalService.pipeline() — do not load the engine here.
import type { Pipeline } from './proposals.ts'
import { runSynthetic } from './results.ts'
import type { RunStore } from './runs.ts'
import type {
  DiagnosisItem, DiagnosisOverride, GradePair, LibraryDoc, MeasureEdit, MoneyPair, NextGradeView, NumberPair,
  RunRecord, SimulateRequest, SimulateView, StationDiagnosis, StationShift,
} from './types.ts'

/** Enough of the proposal service: the shared engine pipeline, loaded once. */
export interface PipelineHost {
  pipeline(): Promise<Pipeline>
}

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null)

function dataLabelOf(run: RunRecord): string {
  if (run.source === 'sample' || /样例/.test(run.label)) return '样例数据'
  if (runSynthetic(run) || /合成/.test(run.label)) return '合成数据'
  if (run.source === 'warehouse') return run.label.split(' · ')[0]?.trim() || '数仓数据'
  return '自定义数据'
}

function sourceOf(run: RunRecord): Pick<StationDiagnosis, 'source' | 'label' | 'synthetic' | 'dataLabel'> {
  return { source: run.source, label: run.label, synthetic: runSynthetic(run), dataLabel: dataLabelOf(run) }
}

function measureName(doc: LibraryDoc | null, id: string): string {
  const found = (doc?.measures ?? []).find(measure => measure?.id === id)
  const name = found?.name
  return typeof name === 'string' && name.length > 0 ? name : id
}

function overrideName(doc: LibraryDoc | null, id: string): string {
  const found = (doc?.overrides ?? []).find(override => override?.id === id)
  const name = found?.name
  return typeof name === 'string' && name.length > 0 ? name : id
}

function mapOverrides(raw: unknown, doc: LibraryDoc | null): DiagnosisOverride[] {
  if (!Array.isArray(raw)) return []
  const out: DiagnosisOverride[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const id = text((item as { id?: unknown }).id)
    if (!id) continue
    const note = text((item as { note?: unknown }).note) ?? id
    out.push({ id, note, name: overrideName(doc, id) })
  }
  return out
}

function mapItem(raw: any, doc: LibraryDoc | null): DiagnosisItem {
  const reason = text(raw?.reason)
  const item: DiagnosisItem = {
    rule: text(raw?.rule) ?? '',
    item: text(raw?.item) ?? text(raw?.rule) ?? '',
    weight: num(raw?.weight),
    score: num(raw?.score),
    lost: num(raw?.lost) ?? 0,
    regionMedian: num(raw?.regionMedian),
    regionBest: num(raw?.regionBest),
    cityMedian: num(raw?.cityMedian),
    overrides: mapOverrides(raw?.overrides, doc),
    traceId: text(raw?.traceId) ?? '',
    assessed: raw?.assessed === true,
  }
  if (reason) item.reason = reason
  return item
}

interface Snap {
  total: number | null
  totalTrace: string | null
  grade: string | null
  gradeTrace: string | null
  bonus: number
  penalty: number
  payoutTrace: string | null
}

function snap(result: any, station: string): Snap {
  const scores = Array.isArray(result?.scores) ? result.scores : []
  const grades = Array.isArray(result?.grades) ? result.grades : []
  const pays = Array.isArray(result?.payout?.stations) ? result.payout.stations : []
  const score = scores.find((row: any) => row?.station === station)
  const grade = grades.find((row: any) => row?.station === station)
  const pay = pays.find((row: any) => row?.station === station)
  return {
    total: num(score?.total?.value),
    totalTrace: text(score?.total?.trace),
    grade: text(grade?.grade),
    gradeTrace: text(grade?.trace),
    bonus: num(pay?.bonus) ?? 0,
    penalty: num(pay?.penalty) ?? 0,
    payoutTrace: text(pay?.trace),
  }
}

function moneyDelta(before: number, after: number): number {
  return (Math.round(after * 100) - Math.round(before * 100)) / 100
}

function numberPair(before: number | null, after: number | null, trace: string | null, beforeTrace: string | null): NumberPair {
  const pair: NumberPair = { before, after, delta: before === null || after === null ? null : after - before, trace }
  if (beforeTrace) pair.beforeTrace = beforeTrace
  return pair
}

function gradePair(before: string | null, after: string | null, trace: string | null, beforeTrace: string | null): GradePair {
  const pair: GradePair = { before, after, trace }
  if (beforeTrace) pair.beforeTrace = beforeTrace
  return pair
}

function moneyPair(before: number, after: number, trace: string | null, beforeTrace: string | null): MoneyPair {
  const pair: MoneyPair = { before, after, delta: moneyDelta(before, after), trace }
  if (beforeTrace) pair.beforeTrace = beforeTrace
  return pair
}

function shiftOf(beforeResult: any, afterResult: any, station: string, names: Record<string, string>): StationShift {
  const before = snap(beforeResult, station)
  const after = snap(afterResult, station)
  return {
    station,
    name: names[station] ?? station,
    total: numberPair(before.total, after.total, after.totalTrace, before.totalTrace),
    grade: gradePair(before.grade, after.grade, after.gradeTrace, before.gradeTrace),
    bonus: moneyPair(before.bonus, after.bonus, after.payoutTrace, before.payoutTrace),
    penalty: moneyPair(before.penalty, after.penalty, after.payoutTrace, before.payoutTrace),
  }
}

function poolOf(result: any): number | null {
  return num(result?.payout?.pool?.value)
}

/** Reject a request that names neither a measure edit nor an assessment item. */
export function parseSimulateRequest(request: SimulateRequest | null | undefined): { changes: MeasureEdit[]; nextGrade: string } {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new Error('需要 changes（度量改动）或 nextGrade（考核项名或规则 id），至少一个')
  }
  const nextGrade = typeof request.nextGrade === 'string' ? request.nextGrade.trim() : ''
  if (request.changes !== undefined && !Array.isArray(request.changes)) throw new Error('changes 需要是数组')
  const changes: MeasureEdit[] = []
  for (const [i, item] of (request.changes ?? []).entries()) {
    if (!item || typeof item !== 'object') throw new Error(`changes[${i}] 不是对象`)
    const measure = typeof item.measure === 'string' ? item.measure.trim() : ''
    if (!measure) throw new Error(`changes[${i}] 缺少 measure`)
    const edit: MeasureEdit = { measure }
    if ('value' in item && item.value !== undefined) {
      if (typeof item.value !== 'number' || !Number.isFinite(item.value)) throw new Error(`度量 ${measure} 的 value 不是有限数`)
      edit.value = item.value
    }
    if ('delta' in item && item.delta !== undefined) {
      if (typeof item.delta !== 'number' || !Number.isFinite(item.delta)) throw new Error(`度量 ${measure} 的 delta 不是有限数`)
      edit.delta = item.delta
    }
    if (edit.value === undefined && edit.delta === undefined) throw new Error(`changes[${i}] 需要 value 或 delta`)
    changes.push(edit)
  }
  if (changes.length === 0 && !nextGrade) throw new Error('需要 changes（度量改动）或 nextGrade（考核项名或规则 id），至少一个')
  return { changes, nextGrade }
}

function mapNextGrade(raw: any, doc: LibraryDoc | null): NextGradeView {
  const measure = text(raw?.measure)
  return {
    reachable: raw?.reachable === true,
    measure,
    measureName: measure ? measureName(doc, measure) : null,
    from: num(raw?.from),
    to: num(raw?.to),
    gradeBefore: text(raw?.gradeBefore),
    gradeAfter: text(raw?.gradeAfter),
    totalAfter: num(raw?.totalAfter),
    step: num(raw?.step),
    note: typeof raw?.note === 'string' ? raw.note : '',
  }
}

/**
 * Loss analysis and what-if over stored runs. Remote `diagnose` / `simulate` delegate here.
 * The baseline is the stored result: `simulate` and `nextGrade` are called with `{ baseline }`, so the engine is not run again for it.
 */
export class WhatIfService {
  private readonly runs: RunStore
  private readonly proposals: PipelineHost

  constructor(runs: RunStore, proposals: PipelineHost) {
    this.runs = runs
    this.proposals = proposals
  }

  /**
   * Item losses of one station. Null when the run does not exist.
   * @param station - station id (not a name).
   */
  async diagnose(runId: string, station: string): Promise<StationDiagnosis | null> {
    const run = this.runs.get(runId)
    if (!run) return null
    const id = station.trim()
    if (!id) throw new Error('缺少站点')
    const doc = this.runs.store.doc(run.versionId)
    const raw = (await this.proposals.pipeline()).diagnose(run.result, id)
    const gapReason = text(raw?.gapReason)
    const traceId = text(raw?.traceId)
    const view: StationDiagnosis = {
      runId: run.id,
      versionId: run.versionId,
      city: run.city,
      ...sourceOf(run),
      station: text(raw?.station) ?? id,
      name: run.stationNames[id] ?? id,
      total: num(raw?.total),
      grade: text(raw?.grade),
      fullMark: num(raw?.fullMark) ?? 100,
      items: Array.isArray(raw?.items) ? raw.items.map((item: any) => mapItem(item, doc)) : [],
      adjustment: num(raw?.adjustment),
      gap: num(raw?.gap),
      region: text(raw?.region),
    }
    if (gapReason) view.gapReason = gapReason
    if (traceId) view.traceId = traceId
    return view
  }

  /**
   * Apply measure edits and/or search the next grade, using the stored run as the baseline.
   * An empty request, an unknown measure, or an unknown assessment item throws a Chinese message
   * (the Remote method turns that into a bad-request).
   * @param station - station id (not a name).
   */
  async simulate(runId: string, station: string, request: SimulateRequest): Promise<SimulateView> {
    const parsed = parseSimulateRequest(request)
    const run = this.runs.get(runId)
    if (!run) throw new Error(`运行 ${runId} 不存在或已被清理`)
    if (!run.input) throw new Error(`运行 ${run.id} 没有保存输入，无法模拟`)
    const id = station.trim()
    if (!id) throw new Error('缺少站点')
    const doc = this.runs.store.doc(run.versionId)
    if (!doc) throw new Error(`没有指标库版本 ${run.versionId}`)
    const pipeline = await this.proposals.pipeline()
    const named = parsed.changes.map(change => ({
      station: id,
      measure: change.measure,
      ...(change.value !== undefined ? { value: change.value } : {}),
      ...(change.delta !== undefined ? { delta: change.delta } : {}),
    }))
    // Stored result is the baseline. nextGrade / simulate must not run the city again for it.
    let search: NextGradeView | null = null
    if (parsed.nextGrade) search = mapNextGrade(pipeline.nextGrade(doc, run.input, id, parsed.nextGrade, { baseline: run.result }), doc)
    let scenarioChanges = named
    if (scenarioChanges.length === 0 && search?.reachable && search.measure && search.to !== null) {
      scenarioChanges = [{ station: id, measure: search.measure, value: search.to }]
    }
    const source = sourceOf(run)
    const baseView = (): SimulateView => {
      const view: SimulateView = {
        baselineRunId: run.id,
        runId: run.id,
        versionId: run.versionId,
        city: run.city,
        ...source,
        station: shiftOf(run.result, run.result, id, run.stationNames),
        changed: [],
        pool: { before: poolOf(run.result), after: poolOf(run.result) },
      }
      if (search) view.nextGrade = search
      return view
    }
    if (scenarioChanges.length === 0) return baseView()

    const sim = pipeline.simulate(doc, run.input, scenarioChanges, { baseline: run.result })
    const scenarioInput = pipeline.applyMeasureChanges(run.input, scenarioChanges)
    const summary = await this.runs.compute(run.versionId, scenarioInput, { scenarioOf: run.id })
    const stored = this.runs.get(summary.id)
    const afterResult = stored?.result ?? sim?.scenario
    const names = { ...run.stationNames, ...(stored?.stationNames ?? {}) }
    const changedRows = Array.isArray(sim?.changed) ? sim.changed : []
    const view: SimulateView = {
      baselineRunId: run.id,
      scenarioRunId: summary.id,
      runId: summary.id,
      versionId: run.versionId,
      city: run.city,
      ...source,
      station: shiftOf(run.result, afterResult, id, names),
      changed: changedRows.flatMap((row: any): StationShift[] => {
        const stationId = text(row?.station)
        return stationId ? [shiftOf(run.result, afterResult, stationId, names)] : []
      }),
      pool: { before: poolOf(run.result), after: poolOf(afterResult) },
    }
    if (search) view.nextGrade = search
    return view
  }
}
