// metric_compute and score_compute on the engine, through the run store. Without DSA_DATASOURCE (and without an
// injected warehouse) the data is the sample city: every number is tagged 假设 and the result says 样例数据.
// With a warehouse, buildCityInput reads the version's city and period, then runStore.compute(versionId, input);
// the same input hash reuses the stored run. Synthetic warehouses stay 假设; a real source is 实测.
// The guards add their own label when the metric rests on unverified field mappings (tools/post-execute).
import type { ColumnLineage, StepMeta, TableColumn, TaggedNumber } from '@dsa/fixtures'
import type { LibraryIndexEntry, RunInput, RunRecord, RunSummary } from '@dsa/library-host/client'
import type { BuildReport } from '@dsa/datasource'
import type { ToolOutcome } from './handlers.ts'
import { notFound, str, type Args } from './handlers.ts'
import { columnRef, derivedNode, eachRow, effectiveWeightNode, inline, libraryLink, textNode } from './column-lineage.ts'
import {
  dateRangeOf, findMetric, findRule, fmtScore, fmtValue, loadRun, median, parseResultId, pickEntry, publishedRun, rangeText, resultIdOf, sampled, SAMPLE_NOTE,
  SAMPLE_SOURCE, stationName, stationOf, type RunServices,
} from './run-util.ts'
import { activeWarehouse, cityInputFor, fetchOf, rangeOfInput, sourceNote, tagFact, type DateRange, type Warehouse } from './warehouse.ts'
import { saveToolTable } from './tool-tables.ts'

interface Row { station: string; name: string; value: number; trace: string }

export interface Provenance {
  /** `sample` keeps the historical result shape; `warehouse` names the source. */
  kind: 'sample' | 'warehouse'
  label: 'assumed' | 'measured'
  dataSource: string
  sourceText: string
  note: string
  tagText: string
  summarySuffix: string
  synthetic: boolean
}

interface ReportSlice { stations: number; missing: BuildReport['missing'] }

const SAMPLE: Provenance = {
  kind: 'sample', label: 'assumed', dataSource: 'sample', sourceText: SAMPLE_SOURCE, note: SAMPLE_NOTE,
  tagText: `样例数据 · 假设：${SAMPLE_NOTE}`, summarySuffix: '样例数据', synthetic: false,
}

const rowOf = (run: { stationNames: Record<string, string> }, id: string, value: number, trace: string): Row => ({ station: id, name: run.stationNames[id] ?? id, value, trace })

function provenanceOf(wh: Warehouse): Provenance {
  return {
    kind: 'warehouse', label: wh.synthetic ? 'assumed' : 'measured', dataSource: wh.label, sourceText: wh.label,
    note: sourceNote(wh.label, wh.synthetic), tagText: tagFact(wh.label, wh.synthetic),
    summarySuffix: wh.synthetic ? '合成数仓' : wh.label, synthetic: wh.synthetic,
  }
}

/** Where a stored run's numbers come from: the sample city, or the warehouse named in its input. */
export function provenanceForRun(run: RunRecord, wh: Warehouse | null): Provenance {
  if (run.source === 'sample') return SAMPLE
  const source = typeof run.input?.facts?.source === 'string' ? run.input.facts.source : ''
  const note = typeof run.input?.facts?.note === 'string' ? run.input.facts.note : ''
  const synthetic = (wh !== null && source === wh.label && wh.synthetic) || /合成/.test(source) || /合成/.test(note)
  const label = source || wh?.label || '数仓'
  return provenanceOf({ label, synthetic } as Warehouse)
}

export function tagged(p: Provenance, v: number, text: string, trace?: string, run?: string): TaggedNumber {
  if (p.label === 'assumed') return sampled(v, text, trace, run)
  return { v, tag: 'computed', text, ...(trace ? { trace } : {}), ...(trace && run ? { run } : {}) }
}

const placeOf = (p: Provenance): string => (p.kind === 'sample' ? '样例城市' : `数据源「${p.dataSource}」`)

function reportSlice(report: BuildReport | null): { report?: ReportSlice } {
  return report ? { report: { stations: report.stations, missing: report.missing } } : {}
}

export interface Ready { summary: RunSummary; provenance: Provenance; report: BuildReport | null }

/** What a date-range trial says about itself: the days read, and the measures that could only be read for the month. */
function rangeFacts(range: DateRange, wholeMonth: string[], doc: any, metric: any): Array<{ label: string; value: string }> {
  const deps = new Set<string>(metric?.dependencies ?? [])
  const names = wholeMonth.filter(id => !metric || deps.has(id)).map(id => (doc.measures ?? []).find((m: any) => m.id === id)?.name ?? id)
  return [
    { label: '统计区间', value: `${rangeText(range)} · 日期区间试算，不是月度考核结果` },
    ...(names.length ? [{ label: '整月口径', value: `${names.join('、')} 只有月度数据，仍按整月计` }] : []),
  ]
}

/**
 * Sample city, or one warehouse fetch for the version's city and period (only the given days for a date-range trial).
 * The sample city has one month in total, so a range there is not applied and `ignoredRange` says so.
 */
export async function engineRun(svc: RunServices, entry: LibraryIndexEntry, range: DateRange | null = null, options: { live?: boolean } = {}): Promise<(Ready & { ignoredRange?: true }) | { error: string }> {
  const looked = await activeWarehouse(svc)
  if (looked.error) return { error: looked.error }
  const wh = looked.warehouse
  // the month's published settlement is the baseline; a date-range trial still reads the warehouse
  const settled = range || options.live ? null : publishedRun(svc, entry)
  if (settled) {
    const { stationNames: _n, result: _r, input: _i, ...summary } = settled.run
    return { summary, provenance: provenanceForRun(settled.run, wh), report: null }
  }
  if (!wh) {
    try {
      return { summary: await svc.runStore.compute(entry.versionId), provenance: SAMPLE, report: null, ...(range ? { ignoredRange: true as const } : {}) }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  const doc = svc.store.doc(entry.versionId)
  if (!doc) return { error: `没有指标库版本 ${entry.versionId}` }
  try {
    const built = await cityInputFor(wh, doc, entry, range)
    if (!built.input.stations.length) return { error: `数据源「${wh.label}」里没有 ${entry.scope.values[0] ?? ''} ${range ? `${range.from} 至 ${range.to}` : entry.period} 的站点` }
    const summary = await svc.runStore.compute(entry.versionId, built.input as RunInput, fetchOf(built))
    return { summary, provenance: provenanceOf(wh), report: built.report }
  } catch (error) {
    return { error: `从数据源「${wh.label}」取数失败：${error instanceof Error ? error.message : String(error)}` }
  }
}

/** A station's group field (排名区域, 站点难度) as the run's input gives it. */
export function groupOf(run: RunRecord, station: string, field: string): string {
  const found = (run.input?.stations as { id?: string; group?: Record<string, unknown> }[] | undefined)?.find(s => s.id === station)
  const value = found?.group?.[field]
  return typeof value === 'string' && value ? value : '—'
}

/** Every station's metric value, lowest first, with its ranking region and difficulty: the table `answer` cites. */
function saveMetricTable(run: RunRecord, versionId: string, metric: any, sorted: readonly Row[], num: (r: Row) => TaggedNumber): string {
  const columns: TableColumn[] = [
    { key: 'name', label: '站点', lineage: libraryLink(versionId, 'station') },
    { key: 'region', label: '排名区域', lineage: inline(textNode('排名区域', '站点资料里的排名区域，取自本次运行的输入。')) },
    { key: 'difficulty', label: '站点难度', lineage: inline(textNode('站点难度', '站点资料里的站点难度等级（A–D），取自本次运行的输入。')) },
    { key: 'value', label: String(metric.name), align: 'end', lineage: libraryLink(versionId, metric.id) },
  ]
  const rows = sorted.map(r => ({ name: r.name, region: groupOf(run, r.station, '排名区域'), difficulty: groupOf(run, r.station, '站点难度'), value: num(r) }))
  return saveToolTable('metric_compute', run.id, columns, rows)
}

/** metric_compute: the metric of every station, from the engine's traces. */
export async function metricCompute(svc: RunServices, args: Args): Promise<ToolOutcome> {
  const name = str(args.metric)
  const entry = pickEntry(svc.store, args)
  const doc = entry ? svc.store.doc(entry.versionId) : null
  if (!entry || !doc) return notFound('metric_compute', '没有可用的指标库版本', { metric: name })
  const metric = name ? findMetric(doc, name) : null
  if (!metric) return notFound('metric_compute', name ? `库中没有指标“${name}”` : '缺少 metric', { metric: name })

  const dates = dateRangeOf(args, entry.period)
  if ('error' in dates) return notFound('metric_compute', dates.error, { metric: metric.id, period: entry.period })
  const ready = await engineRun(svc, entry, dates.range)
  if ('error' in ready) return notFound('metric_compute', ready.error, { metric: metric.id })
  const { provenance, report } = ready
  const found = loadRun(svc, ready.summary.id)!
  const { run } = found
  const range = rangeOfInput(run.input)
  const ignored = ready.ignoredRange && dates.range ? `样例城市只有 ${entry.period} 整月的汇总，没有按 ${dates.range.from} 至 ${dates.range.to} 截取；下面是整月的数` : null
  const traces = run.result.traces as Record<string, any>
  const mine = Object.values(traces).filter(t => t.kind === 'metric' && t.object === metric.id)
  const rows: Row[] = mine.filter(t => typeof t.value === 'number').map(t => rowOf(run, stationOf(t.id), t.value, t.id))
  const missing = mine.filter(t => typeof t.value !== 'number').map(t => ({ station: stationOf(t.id), reason: t.missing?.detail ?? '缺值' }))
  if (!rows.length) return notFound('metric_compute', `指标“${metric.name}”在${placeOf(provenance)}里没有可算的站点`, { metric: metric.id, runId: run.id, missing, ...reportSlice(report) })

  const sorted = [...rows].sort((a, b) => a.value - b.value)
  const low = sorted[0]!, high = sorted.at(-1)!
  const mid = median(rows.map(r => r.value))!
  const unit: string | undefined = metric.unit
  const decisionKeys = [...new Set(mine.flatMap(t => t.decisionKeys as string[]))].sort()
  const pendingKeys = svc.store.pendingKeys(entry.period, decisionKeys)
  const resultId = resultIdOf('res', metric.id, run.id)
  const num = (r: Row): TaggedNumber => tagged(provenance, r.value, fmtValue(r.value, unit), r.trace, run.id)
  const fetchMissing = report?.missing ?? []
  const tableId = saveMetricTable(run, entry.versionId, metric, sorted, num)

  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'metric_compute', status: provenance.label === 'assumed' ? 'assumption' : 'ok', runId: run.id, dataSource: provenance.kind === 'sample' ? SAMPLE_SOURCE : provenance.sourceText,
    summary: `${metric.name} · ${range ? `${rangeText(range)} · ` : ''}${rows.length} 个站点 · ${provenance.summarySuffix}`,
    facts: [
      { label: '标签', value: provenance.tagText },
      { label: '方案版本', value: entry.label },
      { label: '数据来源', value: provenance.sourceText },
      ...(range ? rangeFacts(range, report?.wholeMonth ?? [], doc, metric) : []),
      ...(ignored ? [{ label: '统计区间', value: ignored }] : []),
      { label: '最低', value: { ...num(low), text: `${fmtValue(low.value, unit)}（${low.name}）` } },
      { label: '中位数', value: tagged(provenance, mid, fmtValue(mid, unit)) },
      { label: '最高', value: { ...num(high), text: `${fmtValue(high.value, unit)}（${high.name}）` } },
      { label: '运行', value: run.id },
      ...(missing.length ? [{ label: '缺值', value: `${missing.length} 个站点：${missing.slice(0, 3).map(m => `${stationName(run, m.station)}（${m.reason}）`).join('、')}` }] : []),
      ...(fetchMissing.length ? [{ label: '取数缺值', value: `${fetchMissing.length} 处：${fetchMissing.slice(0, 3).map(m => `${m.station} ${m.measure}`).join('、')}` }] : []),
      ...(pendingKeys.length ? [{ label: '代确认决策', value: pendingKeys.join('、') }] : []),
    ],
    preview: {
      columns: [
        { key: 'name', label: '站点', lineage: libraryLink(entry.versionId, 'station') },
        { key: 'value', label: metric.name, align: 'end', lineage: libraryLink(entry.versionId, metric.id) },
      ],
      rows: sorted.slice(0, 5).map(r => ({ name: r.name, value: num(r) })),
      totalRows: rows.length,
    },
    ...(metric.formula?.display ? { code: { language: 'text', text: String(metric.formula.display) } } : {}),
    traces: {},
  }
  return {
    value: {
      resultId, tableId, runId: run.id, versionId: entry.versionId, city: ready.summary.city, metric: { id: metric.id, name: metric.name, unit: unit ?? null, direction: metric.direction ?? null },
      groupBy: str(args.groupBy) || '站点', stations: rows.length, missing,
      stats: { min: { value: low.value, station: low.name, trace: low.trace }, median: mid, max: { value: high.value, station: high.name, trace: high.trace } },
      lowest: sorted.slice(0, 5).map(r => ({ station: r.station, name: r.name, value: r.value, display: fmtValue(r.value, unit), trace: r.trace })),
      label: provenance.label, dataSource: provenance.dataSource, note: provenance.note,
      ...(provenance.kind === 'warehouse' ? { synthetic: provenance.synthetic } : {}),
      ...(range ? { range: { ...range, trial: '日期区间试算，不是月度考核结果', wholeMonth: report?.wholeMonth ?? [] } } : {}),
      ...(ignored ? { rangeNotApplied: ignored } : {}),
      ...reportSlice(report),
      provisional: pendingKeys.length > 0, decisionKeys,
    },
    meta,
  }
}

const WHOLE_RUN = new Set(['总分', '评级', '考核结果', '总评', 'total', 'grade', 'grades'])

/** rule names the whole result (总分 / 评级 / the aggregation or grade rule id) rather than one scoring item. */
function isWholeRun(doc: any, name: string): boolean {
  const q = name.trim().toLowerCase()
  if (!q) return false
  return WHOLE_RUN.has(q) || doc.aggregation?.id === q || (doc.gradeRules ?? []).some((g: any) => g.id === q)
}

/**
 * score_compute for 总分 / 评级: every station's total and grade from one engine run, the grade counts, and the two items
 * each station loses most on (失分 = 有效权重 × (100 − 得分) ÷ 100, as station_diagnose).
 */
async function wholeRun(svc: RunServices, entry: LibraryIndexEntry, doc: any): Promise<ToolOutcome> {
  const ready = await engineRun(svc, entry)
  if ('error' in ready) return notFound('score_compute', ready.error)
  const loaded = loadRun(svc, ready.summary.id)
  if (!loaded) return notFound('score_compute', `运行 ${ready.summary.id} 不存在或已被清理`)
  const { run } = loaded
  const { provenance, report } = ready
  const totalId: string = doc.aggregation?.id ?? 'total'
  const gradeId: string = doc.gradeRules?.[0]?.id ?? 'grade'
  const ladder: string[] = (doc.gradeRules?.[0]?.grades ?? []).map((g: any) => String(g.name ?? g.grade ?? g)).filter(Boolean)
  const grades = new Map((run.result.grades as any[]).map(g => [g.station as string, g]))
  const itemName = (id: string): string => (doc.scoringRules ?? []).find((r: any) => r.id === id)?.item ?? id
  const stations = (run.result.scores as any[]).map(s => {
    const losses = (s.items as any[])
      .filter(i => i.assessed && typeof i.score?.value === 'number' && typeof i.effectiveWeight === 'number')
      .map(i => ({ rule: i.rule as string, item: itemName(i.rule), lost: i.effectiveWeight * (100 - i.score.value) / 100, trace: i.score.trace as string }))
      .sort((a, b) => b.lost - a.lost)
    return {
      station: s.station as string, name: stationName(run, s.station),
      total: typeof s.total?.value === 'number' ? s.total.value as number : null, totalTrace: s.total?.trace as string | undefined,
      grade: (grades.get(s.station)?.grade ?? null) as string | null,
      topLosses: losses.slice(0, 2).map(l => ({ ...l, lost: Math.round(l.lost * 100) / 100 })),
    }
  }).sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity))
  const counts: Record<string, number> = {}
  for (const s of stations) { const g = s.grade ?? '无评级'; counts[g] = (counts[g] ?? 0) + 1 }
  const order = [...ladder, ...Object.keys(counts).filter(g => !ladder.includes(g))]
  const lowestGrade = [...ladder].reverse().find(g => counts[g]) ?? null
  const lowest = lowestGrade ? stations.filter(s => s.grade === lowestGrade) : []
  // the rules the loss columns can stand for: each row's top item differs, so the formula ends with every one of them
  const each = Object.fromEntries([...new Map(stations.flatMap(s => s.topLosses).map(l => [l.item, libraryLink(entry.versionId, l.rule)]))])
  const lossNode = (rank: string, itemKey: string) => inline(derivedNode(
    `${rank}失分`,
    `${rank}失分 = 有效权重 × (100 − 得分) ÷ 100，取本站{${rank}失分项}${eachRow(each)}`,
    { [`${rank}失分项`]: columnRef(itemKey), ...each },
    { unit: '分', description: `本站各考核项按失分从大到小排的${rank === '第一' ? '第 1' : '第 2'} 项的失分，算法同站点诊断（station_diagnose）。` },
  ))
  const itemNode = (rank: string) => inline(textNode(`${rank}失分项`, `本站按失分从大到小排的${rank === '第一' ? '第 1' : '第 2'} 个考核项，取自本次运行的计分结果。`))
  const columns: TableColumn[] = [
    { key: 'name', label: '站点', lineage: libraryLink(entry.versionId, 'station') },
    { key: 'total', label: '总分', align: 'end', lineage: libraryLink(entry.versionId, totalId) },
    { key: 'grade', label: '评级', lineage: libraryLink(entry.versionId, gradeId) },
    { key: 'top1', label: '第一失分项', lineage: itemNode('第一') },
    { key: 'lost1', label: '第一失分', align: 'end', lineage: lossNode('第一', 'top1') },
    { key: 'top2', label: '第二失分项', lineage: itemNode('第二') },
    { key: 'lost2', label: '第二失分', align: 'end', lineage: lossNode('第二', 'top2') },
  ]
  const lossCell = (l: { lost: number; trace: string } | undefined) => (l ? tagged(provenance, l.lost, fmtScore(l.lost)) : '—')
  const tableRows = stations.map(s => ({
    name: s.name,
    total: s.total === null ? '—' : tagged(provenance, s.total, fmtScore(s.total), s.totalTrace, run.id),
    grade: s.grade ?? '—',
    top1: s.topLosses[0]?.item ?? '—', lost1: lossCell(s.topLosses[0]),
    top2: s.topLosses[1]?.item ?? '—', lost2: lossCell(s.topLosses[1]),
  }))
  const tableId = saveToolTable('score_compute', run.id, columns, tableRows)
  const gradeColumns: TableColumn[] = [
    { key: 'grade', label: '评级', lineage: libraryLink(entry.versionId, gradeId) },
    {
      key: 'count', label: '站数', align: 'end',
      lineage: inline(derivedNode('站数', '站数 = 本次运行里{评级}为这一级的站点个数', { 评级: columnRef('grade') }, { description: '“无评级”是没有总分或不参评的站点。' })),
    },
  ]
  const gradeRows = order.filter(g => counts[g]).map(g => ({ grade: g, count: tagged(provenance, counts[g] as number, String(counts[g])) }))
  const gradeTableId = saveToolTable('score_compute', run.id, gradeColumns, gradeRows)
  const countText = order.filter(g => counts[g]).map(g => `${g} ${counts[g]} 个`).join(' · ')
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'score_compute', status: provenance.label === 'assumed' ? 'assumption' : 'ok', runId: run.id,
    dataSource: provenance.kind === 'sample' ? SAMPLE_SOURCE : provenance.sourceText,
    summary: `考核结果 · ${stations.length} 个站点 · ${countText} · ${provenance.summarySuffix}`,
    facts: [
      { label: '标签', value: provenance.tagText },
      { label: '方案版本', value: entry.label },
      ...(provenance.kind === 'warehouse' ? [{ label: '数据来源', value: provenance.sourceText }] : []),
      { label: '评级分布', value: countText },
      ...(lowestGrade ? [{ label: lowestGrade, value: `${lowest.length} 个：${lowest.slice(0, 6).map(s => s.name).join('、')}${lowest.length > 6 ? ' 等' : ''}` }] : []),
      { label: '运行', value: run.id },
    ],
    preview: { columns: columns.slice(0, 5), rows: tableRows.slice(0, 8), totalRows: stations.length },
    traces: {},
  }
  return {
    value: {
      runId: run.id, tableId, gradeTableId, versionId: entry.versionId, city: run.city, rule: { id: totalId, item: '总分', gradeRule: gradeId },
      cite: `render 表格整列取自这里时写 from：全站结果 "${tableId}:列名"（列：${columns.map(c => c.label).join('、')}），评级分布 "${gradeTableId}:列名"（列：评级、站数）。按考核项再汇总的计数（如“几个站失分最多的是某项”）没有出处，不要放进表格。结论里取自这里的数写 from 加 row（那一行的站点名或评级），计数写 formula，如 "count({${tableId}:列名} < 80)"`,
      stations: stations.length, grades: Object.fromEntries(order.filter(g => counts[g]).map(g => [g, counts[g]])),
      lowestGrade, lowestGradeStations: lowest.slice(0, 30),
      lowestTotals: stations.slice(0, 10),
      label: provenance.label, dataSource: provenance.dataSource, note: provenance.note,
      ...(provenance.kind === 'warehouse' ? { synthetic: provenance.synthetic } : {}),
      ...reportSlice(report),
    },
    meta,
  }
}

/** Original-text test cases of a rule that the engine can run: how many pass, which fail. */
async function ruleTests(svc: RunServices, doc: any, rule: any): Promise<{ total: number; executable: number; pass: number; failed: string[] }> {
  const { score, sameScore, EVALUATED } = await svc.proposalService.pipeline()
  const cases = (doc.testCases ?? []).filter((c: any) => c.rule === rule.id)
  const runnable = EVALUATED.has(rule.template) ? cases.filter((c: any) => !/^不可执行/.test(String(c.note ?? ''))) : []
  const failed: string[] = []
  for (const c of runnable) {
    let ok = false
    try { ok = sameScore(score(rule, c.input), c.expected) } catch { ok = false }
    if (!ok) failed.push(c.id)
  }
  return { total: cases.length, executable: runnable.length, pass: runnable.length - failed.length, failed }
}

/** Weight column: the effective weight (planWeights); lineage params are scoring anchors, not the weight. */
function weightLineage(versionId: string, ruleId: string): ColumnLineage {
  return inline(effectiveWeightNode('计分规则', libraryLink(versionId, ruleId)))
}

/** Metric-value column. A rule with no metric id cannot open a library object. */
function metricValueLineage(versionId: string, metricId: unknown): ColumnLineage {
  return typeof metricId === 'string' && metricId
    ? libraryLink(versionId, metricId)
    : inline(textNode('指标值', '该考核项对应指标的取值；方案里没有挂上指标。'))
}

const anchorsText = (rule: any, unit: string | undefined): string => {
  const anchors = rule.params?.anchors
  if (!Array.isArray(anchors)) return rule.template
  return `${rule.template} · ${anchors.map((a: any) => `${typeof a.value === 'number' ? fmtValue(a.value, unit) : '目标参数'}→${a.score}`).join(' · ')}`
}

/** How many stations score below 60, 60–80, 80 to full marks, and full marks (the rule's highest anchor, else 100). */
function scoreBands(rows: readonly Row[], rule: any): Array<{ label: string; from: number | null; to: number | null; stations: number }> {
  const anchors = Array.isArray(rule.params?.anchors) ? rule.params.anchors.map((a: any) => a.score).filter((v: unknown) => typeof v === 'number') : []
  const full = anchors.length ? Math.max(...anchors) : 100
  const count = (test: (v: number) => boolean): number => rows.filter(r => test(r.value)).length
  return [
    { label: '低于 60 分', from: null, to: 60, stations: count(v => v < 60) },
    { label: '60–80 分', from: 60, to: 80, stations: count(v => v >= 60 && v < 80) },
    { label: `80–${full} 分`, from: 80, to: full, stations: count(v => v >= 80 && v < full) },
    { label: '满分', from: full, to: null, stations: count(v => v >= full) },
  ]
}

/**
 * The score bands counted per 排名区域 (or 站点难度), the whole city last: the table a "how are the scores spread by
 * region" reply cites. The group is the station's own (站点资料), so a station without a total still counts in its
 * region; one without the field counts under 无区域 / 无难度.
 */
function saveRegionBands(run: RunRecord, versionId: string, rule: any, rows: readonly Row[], provenance: Provenance, field: '排名区域' | '站点难度' = '排名区域'): string {
  const none = field === '排名区域' ? '无区域' : '无难度'
  const groups = new Map<string, Row[]>()
  for (const r of rows) {
    const g = groupOf(run, r.station, field)
    const region = g === '—' ? none : g
    groups.set(region, [...(groups.get(region) ?? []), r])
  }
  const regions = [...groups.keys()].sort((a, b) => (a === none ? 1 : b === none ? -1 : a.localeCompare(b, 'zh')))
  const head = field
  const score = libraryLink(versionId, rule.id)
  const bandsOf = (list: readonly Row[]) => scoreBands(list, rule)
  const labels = bandsOf(rows).map(b => b.label)
  const columns: TableColumn[] = [
    {
      key: 'region', label: head,
      lineage: inline(derivedNode(head, `${head} = {站点}的${field}`, { 站点: libraryLink(versionId, 'station') }, { description: `站点资料里的${field}；没有的站点记“${none}”。最后一行“全市”是全部计分站点。` })),
    },
    {
      key: 'stations', label: '站数', align: 'end',
      lineage: inline(derivedNode('站数', `站数 = 本区域有{${rule.item}得分}的站点个数`, { [`${rule.item}得分`]: score }, { description: '未计分的站点不算。' })),
    },
    ...labels.map((label, i): TableColumn => ({
      key: `band${i}`, label, align: 'end',
      lineage: inline(derivedNode(label, `${label} = 本区域{${rule.item}得分}落在“${label}”这一档的站点个数`, { [`${rule.item}得分`]: score }, { description: '分档：低于 60、60 到 80（不含 80）、80 到满分（不含满分）、满分。' })),
    })),
  ]
  const count = (n: number) => tagged(provenance, n, String(n))
  const rowOfGroup = (region: string, list: readonly Row[]) => ({
    region, stations: count(list.length),
    ...Object.fromEntries(bandsOf(list).map((b, i) => [`band${i}`, count(b.stations)])),
  })
  const tableRows = [...regions.map(r => rowOfGroup(r, groups.get(r)!)), rowOfGroup('全市', rows)]
  return saveToolTable('score_compute', run.id, columns, tableRows)
}

/** score_compute: the rule's score of every station, with the original-text test cases run first. */
export async function scoreCompute(svc: RunServices, args: Args): Promise<ToolOutcome> {
  const parsed = parseResultId(args.resultId)
  if (args.resultId !== undefined && !parsed) return notFound('score_compute', `结果 ${String(args.resultId)} 不是 metric_compute 返回的结果 id（res_…@run-…）`, { resultId: args.resultId })
  let runId = parsed?.runId
  let entry = null as ReturnType<typeof pickEntry>
  let provenance = SAMPLE
  let report: BuildReport | null = null
  if (parsed) {
    const found = loadRun(svc, parsed.runId)
    if (!found) return notFound('score_compute', `运行 ${parsed.runId} 不存在或已被清理，请重新调用 metric_compute`, { resultId: args.resultId })
    entry = found.entry
  } else entry = pickEntry(svc.store, args)
  const doc = entry ? svc.store.doc(entry.versionId) : null
  if (!entry || !doc) return notFound('score_compute', '没有可用的指标库版本')

  const ruleName = str(args.rule) || str(args.ruleId)
  const metricName = str(args.metric)
  const metric = parsed?.kind === 'res' ? (doc.metrics ?? []).find((m: any) => m.id === parsed.object) : metricName ? findMetric(doc, metricName) : null
  const rule = parsed?.kind === 'sc' ? (doc.scoringRules ?? []).find((r: any) => r.id === parsed.object) : findRule(doc, ruleName, metric?.id)
  if (!rule && !parsed && !metric && isWholeRun(doc, ruleName)) return wholeRun(svc, entry, doc)
  if (!rule) return notFound('score_compute', '找不到要计分的规则：给出 resultId（metric_compute 的结果）或 rule（规则 id / 考核项名；要看全部站点的总分和评级写 rule: "总分"）', { resultId: args.resultId ?? null })
  const scoredMetric = (doc.metrics ?? []).find((m: any) => m.id === rule.metric)
  const unit: string | undefined = scoredMetric?.unit

  const looked = await activeWarehouse(svc)
  if (looked.error && !runId) return notFound('score_compute', looked.error)
  if (runId) {
    const stored = loadRun(svc, runId)
    provenance = stored ? provenanceForRun(stored.run, looked.warehouse) : SAMPLE
    if (stored && stored.run.source !== 'sample' && looked.warehouse) {
      try { report = (await cityInputFor(looked.warehouse, doc, entry, rangeOfInput(stored.run.input))).report } catch { /* the stored run still explains the numbers */ }
    }
  } else {
    const ready = await engineRun(svc, entry)
    if ('error' in ready) return notFound('score_compute', ready.error)
    runId = ready.summary.id
    provenance = ready.provenance
    report = ready.report
  }
  const loaded = loadRun(svc, runId)
  if (!loaded) return notFound('score_compute', `运行 ${runId} 不存在或已被清理，请重新调用 metric_compute`, { runId })
  const { run } = loaded
  const range = rangeOfInput(run.input)
  const traces = run.result.traces as Record<string, any>
  const items = (run.result.scores as any[]).map(s => ({ station: s.station as string, item: s.items.find((i: any) => i.rule === rule.id) })).filter(x => x.item)
  const assessed = items.filter(x => x.item.assessed && typeof x.item.score.value === 'number')
  const skipped = items.filter(x => !assessed.includes(x)).map(x => ({ station: x.station, reason: x.item.score.missing?.detail ?? x.item.metric.missing?.detail ?? '未计分' }))
  if (!assessed.length) return notFound('score_compute', `规则“${rule.item}”在${placeOf(provenance)}里没有站点得分`, { rule: rule.id, runId, skipped, ...reportSlice(report) })

  const scoreRow = (x: typeof assessed[number]): Row => rowOf(run, x.station, x.item.score.value as number, x.item.score.trace)
  const sorted = assessed.map(scoreRow).sort((a, b) => a.value - b.value)
  const low = sorted[0]!, high = sorted.at(-1)!
  const mid = median(sorted.map(r => r.value))!
  const below80 = sorted.filter(r => r.value < 80).length
  const bands = scoreBands(sorted, rule)
  const tests = await ruleTests(svc, doc, rule)
  const own = items.map(x => traces[x.item.score.trace]).filter(Boolean)
  const overrideIds = [...new Set(own.flatMap(t => t.overrides as string[]))]
  const overrideStations = (id: string): number => own.filter(t => (t.overrides as string[]).includes(id)).length
  const overrideName = (id: string): string => (doc.overrides ?? []).find((o: any) => o.id === id)?.name ?? id
  const decisionKeys = [...new Set([...own.flatMap(t => t.decisionKeys as string[]), ...items.flatMap(x => traces[x.item.metric.trace]?.decisionKeys ?? [])])].sort()
  const pendingKeys = svc.store.pendingKeys(entry.period, decisionKeys)
  const resultId = resultIdOf('sc', rule.id, run.id)
  const score = (r: Row): TaggedNumber => tagged(provenance, r.value, fmtScore(r.value), r.trace, run.id)
  const metricOf = new Map(assessed.map(x => [x.station, x.item.metric]))
  const weightOf = (st: string): number | null => items.find(x => x.station === st)?.item.effectiveWeight ?? null
  const fetchMissing = report?.missing ?? []
  const status: StepMeta['status'] = tests.failed.length ? 'warning' : provenance.label === 'assumed' ? 'assumption' : 'ok'

  const tableColumns = [
    { key: 'name', label: '站点', lineage: libraryLink(entry.versionId, 'station') },
    { key: 'metric', label: rule.item, align: 'end' as const, lineage: metricValueLineage(entry.versionId, rule.metric) },
    { key: 'score', label: '得分', align: 'end' as const, lineage: libraryLink(entry.versionId, rule.id) },
    { key: 'weight', label: '权重', align: 'end' as const, lineage: weightLineage(entry.versionId, rule.id) },
  ]
  const tableRows = sorted.map(r => {
    const m = metricOf.get(r.station)
    return { name: r.name, metric: m?.value === null || m?.value === undefined ? '—' : tagged(provenance, m.value, fmtValue(m.value, unit), m.trace, run.id), score: score(r), weight: weightOf(r.station) === null ? '—' : String(weightOf(r.station)) }
  })
  const tableId = saveToolTable('score_compute', run.id, tableColumns, tableRows)
  const bandTableId = saveRegionBands(run, entry.versionId, rule, sorted, provenance)
  const difficultyBandTableId = saveRegionBands(run, entry.versionId, rule, sorted, provenance, '站点难度')
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'score_compute', status, runId: run.id, dataSource: provenance.kind === 'sample' ? SAMPLE_SOURCE : provenance.sourceText,
    summary: `${rule.item} · ${range ? `${rangeText(range)} · ` : ''}${assessed.length} 个站点计分 · ${provenance.summarySuffix}`,
    facts: [
      { label: '标签', value: provenance.tagText },
      { label: '方案版本', value: entry.label },
      ...(provenance.kind === 'warehouse' ? [{ label: '数据来源', value: provenance.sourceText }] : []),
      ...(range ? rangeFacts(range, report?.wholeMonth ?? [], doc, scoredMetric) : []),
      { label: '模板', value: anchorsText(rule, unit) },
      { label: '参与计分', value: tagged(provenance, assessed.length, `${assessed.length} / ${items.length} 个站点`) },
      { label: '得分最低', value: { ...score(low), text: `${fmtScore(low.value)}（${low.name}）` } },
      { label: '中位数', value: tagged(provenance, mid, fmtScore(mid)) },
      { label: '得分最高', value: { ...score(high), text: `${fmtScore(high.value)}（${high.name}）` } },
      { label: '低于 80 分', value: tagged(provenance, below80, `${below80} 个`) },
      { label: '得分分档', value: bands.map(b => `${b.label} ${b.stations} 个`).join(' · ') },
      { label: '原文测试用例', value: tests.executable ? `${tests.pass} / ${tests.executable} 通过${tests.total > tests.executable ? `（另有 ${tests.total - tests.executable} 条无法执行）` : ''}${tests.failed.length ? `，未通过：${tests.failed.join('、')}` : ''}` : `${tests.total} 条，无法执行` },
      { label: '覆盖规则', value: overrideIds.length ? overrideIds.map(id => `${overrideName(id)}（${overrideStations(id)} 个站点）`).join('、') : '未命中' },
      ...(skipped.length ? [{ label: '未计分', value: `${skipped.length} 个站点：${skipped.slice(0, 3).map(s => `${stationName(run, s.station)}（${s.reason}）`).join('、')}` }] : []),
      ...(fetchMissing.length ? [{ label: '取数缺值', value: `${fetchMissing.length} 处：${fetchMissing.slice(0, 3).map(m => `${m.station} ${m.measure}`).join('、')}` }] : []),
      ...(pendingKeys.length ? [{ label: '代确认决策', value: pendingKeys.join('、') }] : []),
    ],
    preview: {
      columns: tableColumns,
      rows: tableRows.slice(0, 5),
      totalRows: assessed.length,
    },
    traces: {},
  }
  return {
    value: {
      resultId, tableId, bandTableId, difficultyBandTableId, runId: run.id, versionId: entry.versionId, city: run.city, rule: { id: rule.id, item: rule.item, template: rule.template, metric: rule.metric },
      cite: `render 表格整列取自这里时写 from：各站得分 "${tableId}:列名"（列：${tableColumns.map(c => c.label).join('、')}），按排名区域的分档站数 "${bandTableId}:列名"（列：区域、站数、${bands.map(b => b.label).join('、')}，最后一行是全市）。结论里取自这里的数写 from 加 row（站点名，或区域名、全市），低于某分的站数也可写 formula "count({${tableId}:得分} < 80)"`,
      ...(parsed?.kind === 'res' ? { fromResult: String(args.resultId) } : {}),
      assessed: assessed.length, stations: items.length, skipped,
      stats: { min: { value: low.value, station: low.name, trace: low.trace }, median: mid, max: { value: high.value, station: high.name, trace: high.trace }, below80 },
      bands,
      lowest: sorted.slice(0, 5).map(r => ({ station: r.station, name: r.name, score: r.value, trace: r.trace })),
      below80Stations: sorted.filter(r => r.value < 80).slice(0, 30).map(r => ({ station: r.station, name: r.name, score: r.value, trace: r.trace })),
      tests, overrides: overrideIds.map(id => ({ id, name: overrideName(id), stations: overrideStations(id) })),
      label: provenance.label, dataSource: provenance.dataSource, note: provenance.note,
      ...(provenance.kind === 'warehouse' ? { synthetic: provenance.synthetic } : {}),
      ...(range ? { range: { ...range, trial: '日期区间试算，不是月度考核结果', wholeMonth: report?.wholeMonth ?? [] } } : {}),
      ...reportSlice(report),
      provisional: pendingKeys.length > 0, decisionKeys,
    },
    meta,
  }
}
