// score_simulate: change station measures and re-score the city, or search the smallest measure change
// that lifts one station to the next grade. Data selection matches score_compute (versionId / city / runId,
// warehouse when one is connected, otherwise the sample city). Numbers stay labelled 样例数据 or 合成数据.
import { formatMoney } from '@dsa/fixtures'
import type { StepMeta, TableColumn, TaggedNumber } from '@dsa/fixtures'
import type { LibraryIndexEntry, RunInput, RunRecord } from '@dsa/library-host/client'
import type { BuildReport } from '@dsa/datasource'
import type { ToolOutcome } from './handlers.ts'
import { notFound, str, type Args } from './handlers.ts'
import { columnRef, derivedNode, eachRow, effectiveWeightNode, inline, libraryLink, textNode } from './column-lineage.ts'
import { provenanceForRun } from './compute.ts'
import {
  fmtScore, fmtValue, loadRun, parseResultId, pickEntry, publishedRun, sampled, stationName, type RunServices,
} from './run-util.ts'
import { activeWarehouse, cityInputFor, fetchOf, type Warehouse } from './warehouse.ts'
import { resolveStation } from './diagnose.ts'
import { saveToolTable } from './tool-tables.ts'

interface EngineChange {
  station: string
  measure?: string
  metric?: string
  value?: number
  delta?: number
}

interface EngineApi {
  simulate(lib: unknown, input: unknown, changes: EngineChange[], options?: { baseline?: unknown }): SimResult
  nextGrade(lib: unknown, input: unknown, station: string, rule: string, options?: { baseline?: unknown }): GradeSearch
  applyMeasureChanges(input: unknown, changes: EngineChange[]): unknown
}

interface SimResult {
  baseline: CityLike
  scenario: CityLike
  changed: StationChange[]
  pool: { before: number | null; after: number | null }
}

interface StationChange {
  station: string
  total: { before: number | null; after: number | null; delta: number | null }
  grade: { before: string | null; after: string | null }
  bonus: { before: number; after: number; delta: number }
  penalty: { before: number; after: number; delta: number }
}

interface GradeSearch {
  reachable: boolean
  measure: string | null
  from: number | null
  to: number | null
  gradeBefore: string | null
  gradeAfter: string | null
  totalAfter: number | null
  note: string
}

interface CityLike {
  scores: Array<{ station: string; total: { value: number | null; trace?: string }; items: SimItem[] }>
  grades: Array<{ station: string; grade: string | null; trace: string }>
  payout: { pool: { value: number | null }; stations: Array<{ station: string; bonus: number; penalty: number; trace: string }> }
  traces: Record<string, { decisionKeys?: string[] }>
}

interface SimItem {
  rule: string
  item: string
  category: string
  effectiveWeight: number | null
  assessed: boolean
  score: { value: number | null; trace: string }
}

interface Ready {
  entry: LibraryIndexEntry
  doc: unknown
  run: RunRecord
  input: unknown
  provenance: ReturnType<typeof provenanceForRun>
  report: BuildReport | null
}

function parseChanges(raw: unknown, fallbackStation: string): EngineChange[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new Error('changes 需要是数组')
  return raw.map((item, i) => {
    if (!item || typeof item !== 'object') throw new Error(`changes[${i}] 不是对象`)
    const o = item as Record<string, unknown>
    const station = typeof o.station === 'string' && o.station.trim() ? o.station.trim() : fallbackStation
    const measure = typeof o.measure === 'string' ? o.measure.trim() : ''
    const metric = typeof o.metric === 'string' ? o.metric.trim() : ''
    const value = typeof o.value === 'number' ? o.value : undefined
    const delta = typeof o.delta === 'number' ? o.delta : undefined
    const change: EngineChange = { station }
    if (measure) change.measure = measure
    if (metric) change.metric = metric
    if (value !== undefined) change.value = value
    if (delta !== undefined) change.delta = delta
    return change
  })
}

const yuan = (n: number): string => `${formatMoney(n)} 元`
const totalText = (n: number | null): string => (n == null || !Number.isFinite(n) ? '—' : fmtScore(n))
const dataLabelOf = (p: Ready['provenance']): string => (p.kind === 'sample' ? '样例数据' : p.synthetic ? '合成数据' : '实测')

async function resolveRun(svc: RunServices, args: Args): Promise<Ready | { error: string }> {
  const looked = await activeWarehouse(svc)
  const parsed = parseResultId(args.resultId)
  if (args.resultId !== undefined && args.resultId !== null && !parsed && !str(args.runId)) {
    return { error: `结果 ${String(args.resultId)} 不是 metric_compute / score_compute 返回的结果 id` }
  }
  const runId = str(args.runId) || parsed?.runId || ''
  if (runId) {
    const found = loadRun(svc, runId)
    if (!found) return { error: `运行 ${runId} 不存在或已被清理` }
    if (!found.run.input) return { error: `运行 ${runId} 没有保存输入，无法在其上模拟` }
    return { entry: found.entry, doc: found.doc, run: found.run, input: found.run.input, provenance: provenanceForRun(found.run, looked.warehouse), report: null }
  }
  if (looked.error) return { error: looked.error }
  const entry = pickEntry(svc.store, args)
  const doc = entry ? svc.store.doc(entry.versionId) : null
  if (!entry || !doc) return { error: '没有可用的指标库版本' }
  const wh: Warehouse | null = looked.warehouse
  const settled = publishedRun(svc, entry)
  if (settled?.run.input) return { entry, doc, run: settled.run, input: settled.run.input, provenance: provenanceForRun(settled.run, wh), report: null }
  try {
    if (!wh) {
      const summary = await svc.runStore.compute(entry.versionId)
      const found = loadRun(svc, summary.id)
      if (!found?.run.input) return { error: '样例运行没有保存输入，无法模拟' }
      return { entry, doc, run: found.run, input: found.run.input, provenance: provenanceForRun(found.run, null), report: null }
    }
    const built = await cityInputFor(wh, doc, entry)
    if (!built.input.stations.length) return { error: `数据源「${wh.label}」里没有 ${entry.scope.values[0] ?? ''} ${entry.period} 的站点` }
    const summary = await svc.runStore.compute(entry.versionId, built.input, fetchOf(built))
    const found = loadRun(svc, summary.id)
    if (!found?.run.input) return { error: '数仓运行没有保存输入，无法模拟' }
    return { entry, doc, run: found.run, input: found.run.input, provenance: provenanceForRun(found.run, wh), report: built.report }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/** A value recomputed with the change; the formula opens the library object it is computed by. */
function recomputed(key: string, label: string, name: string, id: string, versionId: string): TableColumn {
  return {
    key, label, align: 'end',
    lineage: inline(derivedNode(label, `${label} = 按本次改动重算的{${name}}`, { [name]: libraryLink(versionId, id) }, {
      description: '把本次改动套到同一批输入上，按这个口径重算的结果；评级列写的是“现行 → 改动后”。',
    })),
  }
}

/** Before → after. The current side opens the library object; the other side is the recomputed result. */
function compared(key: string, name: string, id: string, versionId: string): TableColumn {
  return {
    key,
    label: name,
    lineage: inline(derivedNode(
      name,
      `{现行${name}} → {改动后${name}}`,
      {
        [`现行${name}`]: libraryLink(versionId, id),
        [`改动后${name}`]: { node: textNode(`改动后${name}`, '按改动重算的结果。') },
      },
      { description: '左边是现行口径，右边是把本次改动套到同一批输入上重算的结果。' },
    )),
  }
}

function tag(p: Ready['provenance'], v: number, text: string, trace?: string, run?: string): TaggedNumber {
  if (p.label === 'assumed') return sampled(v, text, trace, run)
  return { v, tag: 'computed', text, ...(trace ? { trace } : {}), ...(trace && run ? { run } : {}) }
}

/** score_simulate: what-if on measures, and/or the smallest change that reaches the next grade. */
export async function scoreSimulate(svc: RunServices, args: Args): Promise<ToolOutcome> {
  const query = str(args.station)
  if (!query) return notFound('score_simulate', '缺少 station')
  const ruleName = str(args.nextGrade)
  let raw: EngineChange[]
  try { raw = parseChanges(args.changes, query) } catch (error) {
    return notFound('score_simulate', error instanceof Error ? error.message : String(error))
  }
  if (!raw.length && !ruleName) return notFound('score_simulate', '需要 changes（度量改动）或 nextGrade（考核项名 / 规则 id），至少一个')

  const ready = await resolveRun(svc, args)
  if ('error' in ready) return notFound('score_simulate', ready.error, { station: query })
  // Station ids or names, in the argument and in each change.
  const ids = new Map<string, string>()
  for (const q of new Set([query, ...raw.map(c => c.station)])) {
    const hit = resolveStation(ready.run, q)
    if ('error' in hit) return notFound('score_simulate', hit.error, { station: q, runId: ready.run.id })
    ids.set(q, hit.id)
  }
  const station = ids.get(query) ?? query
  const changes = raw.map(c => ({ ...c, station: ids.get(c.station) ?? c.station }))
  let engine: EngineApi
  try { engine = await svc.proposalService.pipeline() as unknown as EngineApi } catch (error) {
    return notFound('score_simulate', error instanceof Error ? error.message : String(error))
  }

  const { entry, doc, run, input, provenance } = ready
  const names = run.stationNames
  let sim: SimResult
  let search: GradeSearch | null = null
  let scenarioChanges: EngineChange[] = changes
  try {
    // The stored run is the baseline: same library and input, so the engine is not run again.
    const base = engine.simulate(doc, input, [], { baseline: run.result })
    if (ruleName) search = engine.nextGrade(doc, input, station, ruleName, { baseline: base.baseline })
    if (!scenarioChanges.length && search?.reachable && search.measure != null && search.to != null) {
      scenarioChanges = [{ station, measure: search.measure, value: search.to }]
    }
    sim = scenarioChanges.length ? engine.simulate(doc, input, scenarioChanges, { baseline: base.baseline }) : base
  } catch (error) {
    return notFound('score_simulate', error instanceof Error ? error.message : String(error), { station })
  }

  let scenarioRunId: string | null = null
  if (scenarioChanges.length) {
    try {
      const scenarioInput = engine.applyMeasureChanges(input, scenarioChanges)
      scenarioRunId = (await svc.runStore.compute(entry.versionId, scenarioInput as RunInput, { scenarioOf: run.id })).id
    } catch (error) {
      return notFound('score_simulate', error instanceof Error ? error.message : String(error), { station })
    }
  }
  const citedRun = scenarioRunId ?? run.id
  // the measures the scenario changed, before and after (第十轮发现 63: a reply quoted another table's figure as the
  // value being changed); the before side is the baseline input, the after side what the scenario run was given
  const measureChanges = scenarioChanges.map(c => {
    const before = (input as any).stations?.find((s: any) => s.id === c.station)?.measures?.[c.measure ?? ''] as number | undefined
    const after = c.value ?? (typeof before === 'number' && typeof c.delta === 'number' ? before + c.delta : null)
    const measure = ((doc as any).measures ?? []).find((m: any) => m.id === c.measure)
    return { station: c.station, name: stationName(run, c.station), measure: c.measure, measureName: String(measure?.name ?? c.measure), unit: measure?.unit as string | undefined, before: typeof before === 'number' ? before : null, after }
  })
  const view = sim?.scenario ?? sim?.baseline
  const focusScore = view?.scores.find(s => s.station === station)
  const focusGrade = view?.grades.find(g => g.station === station)
  const focusPay = view?.payout.stations.find(p => p.station === station)
  const beforeScore = sim?.baseline.scores.find(s => s.station === station)
  const beforeGrade = sim?.baseline.grades.find(g => g.station === station)
  const beforePay = sim?.baseline.payout.stations.find(p => p.station === station)
  const row = sim?.changed.find(c => c.station === station) ?? null
  const gradeBefore = row?.grade.before ?? beforeGrade?.grade ?? search?.gradeBefore ?? null
  const gradeAfter = row?.grade.after ?? focusGrade?.grade ?? null
  const totalBefore = row?.total.before ?? beforeScore?.total.value ?? null
  const totalAfter = row?.total.after ?? focusScore?.total.value ?? null
  const bonusBefore = row?.bonus.before ?? beforePay?.bonus ?? 0
  const bonusAfter = row?.bonus.after ?? focusPay?.bonus ?? 0
  const penaltyBefore = row?.penalty.before ?? beforePay?.penalty ?? 0
  const penaltyAfter = row?.penalty.after ?? focusPay?.penalty ?? 0
  const totalTrace = focusScore?.total.trace
  const decisionKeys = [...new Set(totalTrace ? (view?.traces[totalTrace]?.decisionKeys ?? []) : [])].sort()
  const labelText = dataLabelOf(provenance)
  const tagText = provenance.kind === 'sample' || !provenance.synthetic ? provenance.tagText : `合成数据 · ${provenance.tagText}`
  const name = stationName(run, station)
  const moved = sim?.changed.length ?? 0
  const headline = search && !changes.length
    ? (search.reachable
      ? `${name} 靠「${ruleName}」可从${search.gradeBefore ?? '无'}升到${search.gradeAfter ?? '下一级'}`
      : `${name} 靠「${ruleName}」升不到下一级`)
    : `${name} ${gradeBefore ?? '无'} → ${gradeAfter ?? '无'}`
  const summary = `${labelText}。${headline}。总分 ${totalText(totalBefore)} → ${totalText(totalAfter)}，奖金 ${yuan(bonusBefore)} → ${yuan(bonusAfter)}，扣罚 ${yuan(penaltyBefore)} → ${yuan(penaltyAfter)}。受影响站点 ${moved} 个。${search ? search.note : ''}`

  const num = (v: number, text: string, trace?: string): TaggedNumber => tag(provenance, v, text, trace, citedRun)
  const changedRows = (sim?.changed ?? []).slice(0, 30).map(c => ({
    station: c.station,
    name: names[c.station] ?? c.station,
    total: c.total,
    grade: c.grade,
    bonus: c.bonus,
    penalty: c.penalty,
  }))
  const tableColumns: TableColumn[] = [
    { key: 'name', label: '站点', lineage: libraryLink(entry.versionId, 'station') },
    compared('grade', '评级', 'grade', entry.versionId),
    { key: 'totalBefore', label: '现行总分', align: 'end', lineage: libraryLink(entry.versionId, 'total') },
    recomputed('total', '改动后总分', '总分', 'total', entry.versionId),
    { key: 'bonusBefore', label: '现行奖金', align: 'end', lineage: libraryLink(entry.versionId, 'bonus') },
    recomputed('bonus', '改动后奖金', '奖金', 'bonus', entry.versionId),
  ]
  const tableRows = changedRows.map(c => ({
    name: c.name,
    grade: `${c.grade.before ?? '无'} → ${c.grade.after ?? '无'}`,
    totalBefore: c.total.before == null ? '—' : tag(provenance, c.total.before, totalText(c.total.before), sim?.baseline.scores.find(s => s.station === c.station)?.total.trace, run.id),
    total: c.total.after == null ? '—' : num(c.total.after, totalText(c.total.after), view?.scores.find(s => s.station === c.station)?.total.trace),
    bonusBefore: tag(provenance, c.bonus.before, yuan(c.bonus.before)),
    bonus: num(c.bonus.after, yuan(c.bonus.after)),
  }))
  const tableId = changedRows.length ? saveToolTable('score_simulate', citedRun, tableColumns, tableRows) : null
  const measureCell = (v: number | null, unit: string | undefined, trace: string, runId: string) => (v === null ? '—' : tag(provenance, v, fmtValue(v, unit), trace, runId))
  const measureTableId = scenarioRunId && measureChanges.length
    ? saveToolTable('score_simulate', citedRun, [
      { key: 'name', label: '站点', lineage: libraryLink(entry.versionId, 'station') },
      { key: 'measure', label: '度量', lineage: inline(textNode('度量', '这次改动的指标库度量，场景运行只改了这些值。')) },
      { key: 'before', label: '现行值', align: 'end', lineage: inline(textNode('现行值', `运行 ${run.id} 输入里这个度量的月合计（取数结果），点开数字看计算记录。`)) },
      { key: 'after', label: '改动后值', align: 'end', lineage: inline(textNode('改动后值', `按本次改动写入场景运行 ${scenarioRunId} 输入的值。`)) },
    ], measureChanges.map(c => ({
      name: c.name, measure: c.measureName,
      before: measureCell(c.before, c.unit, `${c.station}/measure/${c.measure}`, run.id),
      after: measureCell(c.after, c.unit, `${c.station}/measure/${c.measure}`, scenarioRunId),
    })))
    : null
  // This station before and after, one row per side, so a reply can take its columns (from: "tb_…:总分") instead of
  // copying numbers it cannot check: 奖金 and 扣罚 have no trace of their own.
  const side = (label: string, runId: string, total: number | null, trace: string | undefined, grade: string | null, bonus: number, penalty: number) => ({
    side: label,
    total: total == null ? '—' : tag(provenance, total, totalText(total), trace, runId),
    grade: grade ?? '无评级',
    bonus: tag(provenance, bonus, yuan(bonus)),
    penalty: tag(provenance, penalty, yuan(penalty)),
  })
  const compareTableId = scenarioRunId
    ? saveToolTable('score_simulate', citedRun, [
      { key: 'side', label: '场景', lineage: inline(textNode('场景', `现行是运行 ${run.id} 的结果，改动后是按本次改动重算的场景运行 ${scenarioRunId}。`)) },
      { key: 'total', label: '总分', align: 'end', lineage: libraryLink(entry.versionId, 'total') },
      { key: 'grade', label: '评级', lineage: libraryLink(entry.versionId, 'grade') },
      { key: 'bonus', label: '奖金', align: 'end', lineage: libraryLink(entry.versionId, 'bonus') },
      { key: 'penalty', label: '扣罚', align: 'end', lineage: libraryLink(entry.versionId, 'penalty') },
    ], [
      side('现行', run.id, totalBefore, beforeScore?.total.trace, gradeBefore, bonusBefore, penaltyBefore),
      side('改动后', scenarioRunId, totalAfter, totalTrace, gradeAfter, bonusAfter, penaltyAfter),
    ])
    : null
  // This station's scoring items the change moved, before and after. Each score carries its own trace and run, so a
  // reply takes them from here instead of writing the changed score on the baseline run.
  const lostOf = (item: SimItem): number => (!item.assessed || item.category !== 'weight' || item.effectiveWeight == null || item.score.value == null
    ? 0 : item.effectiveWeight * (100 - item.score.value) / 100)
  const afterItems = new Map((focusScore?.items ?? []).map(item => [item.rule, item]))
  const movedItems = scenarioRunId ? (beforeScore?.items ?? []).flatMap(before => {
    const after = afterItems.get(before.rule)
    return before.category === 'weight' && after && (after.score.value !== before.score.value || after.effectiveWeight !== before.effectiveWeight) ? [{ before, after }] : []
  }) : []
  const each = Object.fromEntries(movedItems.map(({ before }) => [before.item, libraryLink(entry.versionId, before.rule)]))
  const itemRef = columnRef('item')
  const scoreText = (v: number | null): string => totalText(v)
  const itemTableId = scenarioRunId && movedItems.length
    ? saveToolTable('score_simulate', citedRun, [
      { key: 'item', label: '考核项', lineage: inline(textNode('考核项', '这一行的考核项名称，只列本次改动后得分或权重变了的项。')) },
      { key: 'weight', label: '权重', align: 'end', lineage: inline(effectiveWeightNode('考核项', itemRef, each)) },
      {
        key: 'before', label: '现行得分', align: 'end',
        lineage: inline(derivedNode('现行得分', `现行得分 = 运行 ${run.id} 里{考核项}按计分规则算出的分数${eachRow(each)}`, { 考核项: itemRef, ...each }, { unit: '分' })),
      },
      {
        key: 'after', label: '改动后得分', align: 'end',
        lineage: inline(derivedNode('改动后得分', `改动后得分 = 按本次改动重算的运行 ${scenarioRunId} 里{考核项}的分数${eachRow(each)}`, { 考核项: itemRef, ...each }, { unit: '分' })),
      },
      {
        key: 'lostBefore', label: '现行失分', align: 'end',
        lineage: inline(derivedNode('现行失分', '现行失分 = {权重} × (100 − {现行得分}) ÷ 100', { 权重: columnRef('weight'), 现行得分: columnRef('before') }, { unit: '分', description: '没有得分或不参评时记 0。' })),
      },
      {
        key: 'lostAfter', label: '改动后失分', align: 'end',
        lineage: inline(derivedNode('改动后失分', '改动后失分 = {权重} × (100 − {改动后得分}) ÷ 100', { 权重: columnRef('weight'), 改动后得分: columnRef('after') }, { unit: '分', description: '没有得分或不参评时记 0；改动让权重迁移时按改动后的权重算。' })),
      },
    ], movedItems.map(({ before, after }) => ({
      item: before.item,
      weight: before.effectiveWeight == null ? '—' : String(Math.round(before.effectiveWeight * 1000) / 1000),
      before: before.score.value == null ? '—' : tag(provenance, before.score.value, scoreText(before.score.value), before.score.trace, run.id),
      after: after.score.value == null ? '—' : tag(provenance, after.score.value, scoreText(after.score.value), after.score.trace, scenarioRunId),
      lostBefore: tag(provenance, lostOf(before), scoreText(lostOf(before))),
      lostAfter: tag(provenance, lostOf(after), scoreText(lostOf(after))),
    })))
    : null
  const meta: StepMeta = {
    kind: 'dsa/step',
    tool: 'score_simulate',
    status: provenance.label === 'assumed' ? 'assumption' : 'ok',
    runId: citedRun,
    dataSource: provenance.sourceText,
    summary: `${headline} · ${provenance.summarySuffix}`,
    facts: [
      { label: '标签', value: tagText },
      { label: '方案版本', value: entry.label },
      { label: '数据来源', value: provenance.sourceText },
      { label: '站点', value: name },
      { label: '评级', value: `${gradeBefore ?? '无'} → ${gradeAfter ?? '无'}` },
      { label: '总分', value: totalAfter == null ? totalText(totalAfter) : num(totalAfter, `${totalText(totalBefore)} → ${totalText(totalAfter)}`, totalTrace) },
      { label: '奖金', value: num(bonusAfter, `${yuan(bonusBefore)} → ${yuan(bonusAfter)}`, focusPay?.trace) },
      { label: '扣罚', value: num(penaltyAfter, `${yuan(penaltyBefore)} → ${yuan(penaltyAfter)}`, focusPay?.trace) },
      { label: '奖金包', value: sim ? `${yuan(sim.pool.before ?? 0)} → ${yuan(sim.pool.after ?? 0)}` : '—' },
      { label: '受影响站点', value: String(moved) },
      ...(search ? [{ label: '距下一级', value: search.note }] : []),
      { label: '运行', value: citedRun },
    ],
    ...(changedRows.length ? {
      preview: {
        columns: tableColumns,
        rows: tableRows.slice(0, 8),
        totalRows: sim?.changed.length ?? changedRows.length,
      },
    } : {}),
    traces: {},
  }
  return {
    value: {
      summary,
      runId: citedRun,
      baselineRunId: run.id,
      ...(scenarioRunId ? { scenarioRunId } : {}),
      versionId: entry.versionId,
      city: run.city,
      station,
      name,
      grade: { before: gradeBefore, after: gradeAfter },
      total: { before: totalBefore, after: totalAfter, delta: row?.total.delta ?? null, trace: totalTrace ?? null },
      bonus: { before: bonusBefore, after: bonusAfter, delta: row?.bonus.delta ?? 0 },
      penalty: { before: penaltyBefore, after: penaltyAfter, delta: row?.penalty.delta ?? 0 },
      pool: sim?.pool ?? null,
      changed: changedRows,
      ...(tableId ? { tableId } : {}),
      ...(itemTableId ? { itemTableId } : {}),
      ...(measureTableId ? { measureTableId, measureChanges } : {}),
      ...(compareTableId ? {
        compareTableId,
        cite: `本站前后对比的表格写 from "${compareTableId}:列名"（列：场景、总分、评级、奖金、扣罚），行里只写「场景」列（现行、改动后），其余列留空由 render 填上${itemTableId ? `；本站考核项前后写 from "${itemTableId}:列名"（列：考核项、权重、现行得分、改动后得分、现行失分、改动后失分），行里只写「考核项」` : ''}${tableId ? `；受影响站点写 from "${tableId}:列名"（列：站点、评级、现行总分、改动后总分、现行奖金、改动后奖金），行里只写「站点」` : ''}。奖金、扣罚、失分没有单独的 trace，不要自己抄进表格；结论里的这些数写 from 加 row，如 from "${compareTableId}:奖金"、row "改动后"`,
      } : {}),
      affected: moved,
      ...(search ? { nextGrade: search } : {}),
      ...(changes.length ? { changes } : {}),
      label: provenance.label,
      dataLabel: labelText,
      dataSource: provenance.dataSource,
      note: provenance.note,
      ...(provenance.kind === 'warehouse' ? { synthetic: provenance.synthetic } : {}),
      provisional: decisionKeys.length > 0,
      decisionKeys,
    },
    meta,
  }
}
