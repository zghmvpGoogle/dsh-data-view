// station_diagnose: one station's losses from an engine run (engine diagnose()).
// Data source matches score_compute: the given runId, else a warehouse fetch, else the sample city.
// The engine's diagnose() comes through the library host's pipeline, like reconcile.
import type { StepMeta, TableColumn, TaggedNumber } from '@dsa/fixtures'
import type { LibraryIndexEntry, RunInput, RunRecord } from '@dsa/library-host/client'
import type { BuildReport } from '@dsa/datasource'
import type { ToolOutcome } from './handlers.ts'
import { notFound, str, type Args } from './handlers.ts'
import { columnRef, derivedNode, eachRow, effectiveWeightNode, inline, libraryLink, textNode } from './column-lineage.ts'
import { provenanceForRun, type Provenance } from './compute.ts'
import { saveToolTable } from './tool-tables.ts'
import { gradeSteps, saveGradeSteps } from './grade-steps.ts'
import {
  fmtScore, loadRun, parseResultId, pickEntry, publishedRun, SAMPLE_NOTE, SAMPLE_SOURCE, stationName, type RunServices,
} from './run-util.ts'
import { activeWarehouse, cityInputFor, fetchOf } from './warehouse.ts'

interface DiagnosisOverride { id: string; note: string }

interface DiagnosisItem {
  rule: string
  item: string
  weight: number | null
  score: number | null
  lost: number
  regionMedian: number | null
  regionBest: number | null
  cityMedian: number | null
  overrides: DiagnosisOverride[]
  traceId: string
  assessed: boolean
  reason?: string
}

interface Diagnosis {
  station: string
  total: number | null
  grade: string | null
  fullMark: number
  items: DiagnosisItem[]
  adjustment: number | null
  gap: number | null
  gapReason?: string
  region: string | null
  traceId?: string
}


const SAMPLE: Provenance = {
  kind: 'sample', label: 'assumed', dataSource: 'sample', sourceText: SAMPLE_SOURCE, note: SAMPLE_NOTE,
  tagText: `样例数据 · 假设：${SAMPLE_NOTE}`, summarySuffix: '样例数据', synthetic: false,
}

function provenanceOf(label: string, synthetic: boolean): Provenance {
  const note = synthetic ? '合成数仓数据（不是真实经营数据），只用于测试和演示' : `数据来自数据源「${label}」，按字段映射取数后由引擎计算。`
  return {
    kind: 'warehouse', label: synthetic ? 'assumed' : 'measured', dataSource: label, sourceText: label,
    note, tagText: synthetic ? `合成数据 · 假设：${note}` : `实测：${note}`,
    summarySuffix: synthetic ? '合成数据' : label, synthetic,
  }
}

/** Label the task asks for: 样例数据 or 合成数据. A real source keeps its own name. */
function dataLabel(p: Provenance): string {
  if (p.kind === 'sample') return '样例数据'
  if (p.synthetic) return '合成数据'
  return p.sourceText
}

function tagged(p: Provenance, v: number, text: string, trace?: string, run?: string): TaggedNumber {
  return {
    v, text, tag: p.label === 'assumed' ? 'assumed' : 'computed',
    ...(trace ? { trace } : {}),
    ...(trace && run ? { run } : {}),
  }
}

const clip = (text: string, n = 80): string => (text.length > n ? `${text.slice(0, n)}…` : text)
const round = (n: number): string => String(Math.round(n * 1000) / 1000)

interface Ready {
  entry: LibraryIndexEntry
  run: RunRecord
  provenance: Provenance
  report: BuildReport | null
}

async function ensureRun(svc: RunServices, args: Args): Promise<Ready | { error: string }> {
  const runArg = str(args.runId)
  const parsed = parseResultId(runArg)
  const runId = parsed?.runId ?? (runArg || '')
  if (runId && !/^run-[0-9a-f]{12}$/.test(runId)) return { error: `运行 ${runArg} 不是 run-… 或 metric_compute / score_compute 返回的结果 id` }
  const looked = await activeWarehouse(svc)
  if (looked.error && !runId) return { error: looked.error }
  if (runId) {
    const found = loadRun(svc, runId)
    if (!found) return { error: `运行 ${runId} 不存在或已被清理，请重新计算` }
    return { entry: found.entry, run: found.run, provenance: provenanceForRun(found.run, looked.warehouse), report: null }
  }
  const entry = pickEntry(svc.store, args)
  const doc = entry ? svc.store.doc(entry.versionId) : null
  if (!entry || !doc) return { error: '没有可用的指标库版本' }
  const wh = looked.warehouse
  const settled = publishedRun(svc, entry)
  if (settled) return { entry, run: settled.run, provenance: provenanceForRun(settled.run, wh), report: null }
  if (!wh) {
    try {
      const summary = await svc.runStore.compute(entry.versionId)
      const found = loadRun(svc, summary.id)
      if (!found) return { error: `运行 ${summary.id} 没有写入` }
      return { entry, run: found.run, provenance: SAMPLE, report: null }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  try {
    const built = await cityInputFor(wh, doc, entry)
    if (!built.input.stations.length) return { error: `数据源「${wh.label}」里没有 ${entry.scope.values[0] ?? ''} ${entry.period} 的站点` }
    const summary = await svc.runStore.compute(entry.versionId, built.input as RunInput, fetchOf(built))
    const found = loadRun(svc, summary.id)
    if (!found) return { error: `运行 ${summary.id} 没有写入` }
    return { entry, run: found.run, provenance: provenanceOf(wh.label, wh.synthetic), report: built.report }
  } catch (error) {
    return { error: `从数据源「${wh.label}」取数失败：${error instanceof Error ? error.message : String(error)}` }
  }
}

/** A station id, or a unique (exact, else partial) station name of the run. */
export function resolveStation(run: RunRecord, query: string): { id: string } | { error: string } {
  const q = query.trim()
  if (!q) return { error: '缺少 station（站点 ID 或名称）' }
  const names = run.stationNames ?? {}
  const scores = (run.result?.scores ?? []) as Array<{ station?: string }>
  const excluded = (run.result?.excluded ?? []) as Array<{ station?: string }>
  const known = new Set<string>()
  for (const id of Object.keys(names)) known.add(id)
  for (const row of scores) if (row.station) known.add(row.station)
  for (const row of excluded) if (row.station) known.add(row.station)
  if (known.has(q)) return { id: q }
  const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase()
  const nq = norm(q)
  const exact = Object.entries(names).filter(([, name]) => norm(name) === nq)
  if (exact.length === 1) {
    const hit = exact[0]
    return hit ? { id: hit[0] } : { error: `运行里没有站点“${q}”` }
  }
  if (exact.length > 1) return { error: `站点名“${q}”对应多个站点：${exact.map(([id, name]) => `${name}（${id}）`).join('、')}，请用站点 ID` }
  const partial = Object.entries(names).filter(([, name]) => norm(name).includes(nq))
  if (partial.length === 1) {
    const hit = partial[0]
    return hit ? { id: hit[0] } : { error: `运行里没有站点“${q}”` }
  }
  if (partial.length > 1) return { error: `站点“${q}”不唯一：${partial.slice(0, 5).map(([id, name]) => `${name}（${id}）`).join('、')}，请用站点 ID` }
  return { error: `运行里没有站点“${q}”` }
}

function vsText(item: DiagnosisItem, region: string | null): string {
  if (item.score === null) return item.reason ? `未计分（${item.reason}）` : '未计分'
  if (item.regionMedian === null) {
    const city = item.cityMedian === null ? '全城也没有可比得分' : `全城中位数 ${fmtScore(item.cityMedian)}`
    return region ? `同区域没有可比得分，${city}` : `没有排名区域，${city}`
  }
  const delta = item.score - item.regionMedian
  const cmp = Math.abs(delta) < 0.05 ? '与区域中位数持平' : delta < 0 ? `比区域中位数低 ${fmtScore(-delta)}` : `比区域中位数高 ${fmtScore(delta)}`
  const best = item.regionBest === null ? '' : `，区域最好 ${fmtScore(item.regionBest)}`
  return `${cmp}${best}${region ? `（${region}）` : ''}`
}

function lineOf(item: DiagnosisItem, region: string | null): string {
  const weight = item.weight === null ? '无权重' : `权重 ${round(item.weight)}`
  const score = item.score === null ? '无得分' : fmtScore(item.score)
  const ov = item.overrides.length ? item.overrides.map(o => `${o.id}（${clip(o.note, 60)}）`).join('；') : '未命中覆盖'
  return `${item.item}：${weight}，得分 ${score}，失分 ${fmtScore(item.lost)}，${vsText(item, region)}。覆盖：${ov}`
}

function itemOut(item: DiagnosisItem, runId: string): Record<string, unknown> {
  const vs = item.score !== null && item.regionMedian !== null ? item.score - item.regionMedian : null
  return {
    rule: item.rule, item: item.item, weight: item.weight, score: item.score, lost: item.lost,
    regionMedian: item.regionMedian, regionBest: item.regionBest, cityMedian: item.cityMedian,
    vsRegionMedian: vs, overrides: item.overrides, traceId: item.traceId, runId, assessed: item.assessed,
    ...(item.reason ? { reason: item.reason } : {}),
  }
}

/**
 * Preview columns. Each row is a different scoring rule, so score and weight cannot open one library id.
 * Lost and the region median follow engine diagnose(); weight follows planWeights' effective weight.
 */
function diagnoseColumns(versionId: string, items: readonly DiagnosisItem[]): TableColumn[] {
  const item = columnRef('item')
  const score = columnRef('score')
  const weight = columnRef('weight')
  const median = columnRef('median')
  // every row is a different rule: the formulas end with each row's rule, which opens down to its data source
  const each = Object.fromEntries(items.filter(row => row.item !== '考核项').map(row => [row.item, libraryLink(versionId, row.rule)]))
  return [
    { key: 'item', label: '考核项', lineage: inline(textNode('考核项', '这一行的考核项名称，取自本次运行的计分结果，对应方案里的一项计分规则。')) },
    { key: 'weight', label: '权重', align: 'end', lineage: inline(effectiveWeightNode('考核项', item, each)) },
    {
      key: 'score', label: '得分', align: 'end',
      lineage: inline(derivedNode(
        '得分',
        `得分 = {考核项}按计分规则算出的分数${eachRow(each)}`,
        { 考核项: item, ...each },
        { unit: '分', description: '每一行对应方案里不同的计分规则，点开各行的规则看它怎么计分、取哪些数。没有得分时为空。' },
      )),
    },
    {
      key: 'lost', label: '失分', align: 'end',
      lineage: inline(derivedNode(
        '失分',
        '失分 = {权重} × (100 − {得分}) ÷ 100',
        { 权重: weight, 得分: score },
        { unit: '分', description: '未计分、没有权重或没有得分时记 0。得分超过 100 时失分为负。' },
      )),
    },
    {
      key: 'median', label: '区域中位数', align: 'end',
      lineage: inline(derivedNode(
        '区域中位数',
        '区域中位数 = 同一排名区域内各站「{得分}」的中位数',
        { 得分: score },
        { description: '只统计该项有得分的站点，含本站。奇数个取正中间，偶数个取中间两个的平均。没有排名区域，或同区域没有得分时为空。' },
      )),
    },
    {
      key: 'gap', label: '与区域中位数差', align: 'end',
      lineage: inline(derivedNode(
        '与区域中位数差',
        '与区域中位数差 = {得分} − {区域中位数}',
        { 得分: score, 区域中位数: median },
        { unit: '分', description: '负数是比同区域中位数低。没有得分或没有区域中位数时为空。' },
      )),
    },
    {
      key: 'cityMedian', label: '全城中位数', align: 'end',
      lineage: inline(derivedNode(
        '全城中位数',
        '全城中位数 = 全城各站「{得分}」的中位数',
        { 得分: score },
        { description: '只统计该项有得分的站点，含本站，不分排名区域。奇数个取正中间，偶数个取中间两个的平均。全城都没有得分时为空。' },
      )),
    },
    { key: 'overrides', label: '覆盖', lineage: inline(textNode('覆盖', '这一项得分计算里命中的覆盖规则标识，取自该项得分的计算记录；没有命中则为空。')) },
  ]
}

/** station_diagnose: losses of one station, largest first, with region median and the overrides that hit each item. */
export async function stationDiagnose(svc: RunServices, args: Args): Promise<ToolOutcome> {
  const query = str(args.station)
  if (!query) return notFound('station_diagnose', '缺少 station（站点 ID 或名称）')
  const ready = await ensureRun(svc, args)
  if ('error' in ready) return notFound('station_diagnose', ready.error, { station: query })
  const { entry, run, provenance, report } = ready
  const resolved = resolveStation(run, query)
  if ('error' in resolved) return notFound('station_diagnose', resolved.error, { station: query, runId: run.id })
  let diagnosis: Diagnosis
  try {
    diagnosis = (await svc.proposalService.pipeline()).diagnose(run.result, resolved.id) as Diagnosis
  } catch (error) {
    return notFound('station_diagnose', error instanceof Error ? error.message : String(error), { station: query, runId: run.id })
  }
  const name = stationName(run, diagnosis.station)
  const label = dataLabel(provenance)
  const top = diagnosis.items.slice(0, 5)
  const doc = svc.store.doc(entry.versionId) ?? {}
  const steps = gradeSteps(run, doc, diagnosis.station)
  const gradeTableId = saveGradeSteps('station_diagnose', run, entry.versionId, (doc as any).gradeRules?.[0]?.id ?? 'grade', steps)
  const process = steps.map(s => `${s.step}：${s.detail} → ${s.grade ?? '无评级'}`).join('；')
  const head = diagnosis.total === null
    ? `${name}（${diagnosis.station}）没有总分。${diagnosis.gapReason ?? ''}`
    : `${name}（${diagnosis.station}）总分 ${fmtScore(diagnosis.total)}，评级 ${diagnosis.grade ?? '无'}，满分 ${diagnosis.fullMark}。调分 ${fmtScore(diagnosis.adjustment ?? 0)}。\n评级过程：${process}。`
  const text = top.length
    ? `${head}\n失分最多的 ${top.length} 项（${label}）：\n${top.map((item, i) => `${i + 1}. ${lineOf(item, diagnosis.region)}`).join('\n')}`
    : `${head}\n（${label}）没有可列的考核项。`
  const traces = run.result.traces as Record<string, { decisionKeys?: string[] }>
  const decisionKeys = [...new Set(diagnosis.items.flatMap(item => traces[item.traceId]?.decisionKeys ?? []))].sort()
  const pendingKeys = svc.store.pendingKeys(entry.period, decisionKeys)
  const num = (v: number, textValue: string, trace?: string): TaggedNumber => tagged(provenance, v, textValue, trace, run.id)
  const rows = diagnosis.items.map(item => ({
    item: item.item,
    weight: item.weight === null ? '—' : round(item.weight),
    score: item.score === null ? '—' : num(item.score, fmtScore(item.score), item.traceId),
    lost: num(item.lost, fmtScore(item.lost), item.traceId),
    median: item.regionMedian === null ? '—' : fmtScore(item.regionMedian),
    gap: item.score === null || item.regionMedian === null ? '—' : fmtScore(item.score - item.regionMedian),
    cityMedian: item.cityMedian === null ? '—' : fmtScore(item.cityMedian),
    overrides: item.overrides.length ? item.overrides.map(o => o.id).join('、') : '—',
  }))
  const columns = diagnoseColumns(entry.versionId, diagnosis.items)
  const tableId = saveToolTable('station_diagnose', run.id, columns, rows)
  const status: StepMeta['status'] = diagnosis.gapReason ? 'warning' : provenance.label === 'assumed' ? 'assumption' : 'ok'
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'station_diagnose', status, runId: run.id,
    dataSource: provenance.kind === 'sample' ? SAMPLE_SOURCE : provenance.sourceText,
    summary: `${name} · 失分分析 · ${label}`,
    facts: [
      { label: '标签', value: provenance.kind === 'sample' ? provenance.tagText : `${label} · ${provenance.tagText}` },
      { label: '方案版本', value: entry.label },
      { label: '数据来源', value: provenance.sourceText },
      { label: '站点', value: `${name}（${diagnosis.station}）` },
      { label: '总分', value: diagnosis.total === null || !diagnosis.traceId ? '—' : num(diagnosis.total, fmtScore(diagnosis.total), diagnosis.traceId) },
      { label: '评级', value: diagnosis.grade ?? '—' },
      { label: '评级过程', value: steps.map(s => `${s.step} ${s.grade ?? '无评级'}`).join(' → ') },
      { label: '满分', value: String(diagnosis.fullMark) },
      { label: '调分', value: diagnosis.adjustment === null ? '—' : fmtScore(diagnosis.adjustment) },
      { label: '区域', value: diagnosis.region ?? '无（只给全城）' },
      { label: '不变量', value: diagnosis.gap === 0 ? '成立：Σ失分 = 满分 − 总分 + 调分' : (diagnosis.gapReason ?? '不闭合') },
      { label: '运行', value: run.id },
      ...(pendingKeys.length ? [{ label: '代确认决策', value: pendingKeys.join('、') }] : []),
      ...(report?.missing.length ? [{ label: '取数缺值', value: `${report.missing.length} 处` }] : []),
    ],
    preview: {
      columns,
      rows,
      totalRows: rows.length,
    },
    traces: {},
  }
  return {
    value: {
      text, runId: run.id, tableId, gradeTableId, versionId: entry.versionId, city: run.city, station: diagnosis.station, name,
      total: diagnosis.total, grade: diagnosis.grade, fullMark: diagnosis.fullMark,
      // why the station has this grade: quote it rather than comparing the total with a line yourself
      gradeSteps: steps,
      adjustment: diagnosis.adjustment, gap: diagnosis.gap,
      ...(diagnosis.gapReason ? { gapReason: diagnosis.gapReason } : {}),
      ...(diagnosis.traceId ? { traceId: diagnosis.traceId } : {}),
      region: diagnosis.region,
      label: provenance.label, dataSource: provenance.dataSource, dataLabel: label, note: provenance.note,
      ...(provenance.kind === 'warehouse' ? { synthetic: provenance.synthetic } : {}),
      top: top.map(item => itemOut(item, run.id)),
      items: diagnosis.items.map(item => itemOut(item, run.id)),
      provisional: pendingKeys.length > 0, decisionKeys,
    },
    meta,
  }
}
