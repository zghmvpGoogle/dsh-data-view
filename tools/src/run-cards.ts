// `render` and `export_excel` over real compute results. Both tools stay demo tools (they write nothing), but when the
// turn's results are metric_compute / score_compute results they build the reply and the workbook description from the
// stored run instead of the fixture, and pass the run id and trace ids through so every number opens its trace.
import type { CellValue, DsaComponent, ExportMeta, RenderMeta, TaggedNumber, TreeNode } from '@dsa/fixtures'
import type { ToolOutcome } from './handlers.ts'
import { provenanceForRun } from './compute.ts'
import { type Args } from './handlers.ts'
import { checkRenderAssumptions } from './render-check.ts'
import {
  findRule, fmtScore, fmtValue, loadRun, median, parseResultId, sampled, stationName, type RunServices,
} from './run-util.ts'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : [])

/** Result ids the render components refer to, the score result first. */
function resultRefs(components: unknown): ReturnType<typeof parseResultId>[] {
  const list = (Array.isArray(components) ? components : []).filter(isRecord)
  const refs = list.flatMap(c => [...strings(c.ref), ...strings(c.refs), ...strings(c.resultId), ...strings(c.resultIds)])
  return refs.map(parseResultId).filter(r => r !== null).sort((a, b) => Number(b!.kind === 'sc') - Number(a!.kind === 'sc'))
}

const GRADE_STATUS: Record<string, 'ok' | 'warning' | 'danger' | 'neutral'> = { 优秀: 'ok', 良好: 'ok', 合格: 'neutral', 极差: 'danger' }
const BUCKETS: [string, number, number][] = [['0–60', -Infinity, 60], ['60–70', 60, 70], ['70–80', 70, 80], ['80–90', 80, 90], ['90–100', 90, 100], ['100', 100, Infinity]]

/** The explain tree of a trace as a decomposition tree: library names as labels, values linked to their traces. */
function treeOf(node: any, names: Map<string, string>, run: string, depth: number): TreeNode {
  const value = node.value
  const label = `${names.get(node.object) ?? node.object}${node.kind === 'measure' ? '' : ` · ${KIND[node.kind] ?? node.kind}`}`
  const v = typeof value === 'number' ? value : Number.NaN
  const tagged: TaggedNumber = Number.isFinite(v)
    ? sampled(v, node.kind === 'score' || node.kind === 'total' ? fmtScore(v) : String(Math.round(v * 10000) / 10000), node.id, run)
    : { v: 0, tag: 'assumed', text: value === null || value === undefined ? '—' : String(value), trace: node.id, run }
  return {
    label, value: tagged, note: node.rule,
    ...(depth > 0 && node.children.length ? { children: node.children.slice(0, 8).map((c: any) => treeOf(c, names, run, depth - 1)) } : {}),
  }
}
const KIND: Record<string, string> = { measure: '度量', metric: '指标', score: '得分', override: '覆盖', total: '总分', grade: '评级', payout: '奖惩' }

/**
 * render over a real compute result.
 * @returns the four-part reply built from the stored run, or null when the components cite no compute result of ours
 *   (the caller then falls back to the fixture reply).
 */
export async function renderFromRuns(svc: RunServices, args: Args): Promise<ToolOutcome | null> {
  const refs = resultRefs(args.components)
  const primary = refs[0]
  const found = primary ? loadRun(svc, primary.runId) : null
  if (!primary || !found) return null
  const { run, entry, doc } = found
  const p = provenanceForRun(run, null)
  const traces = run.result.traces as Record<string, any>
  const metric = primary.kind === 'res' ? (doc.metrics ?? []).find((m: any) => m.id === primary.object) : null
  const rule = primary.kind === 'sc' ? (doc.scoringRules ?? []).find((r: any) => r.id === primary.object) : findRule(doc, '', metric?.id)
  if (!rule) return null
  const unit: string | undefined = (doc.metrics ?? []).find((m: any) => m.id === rule.metric)?.unit
  const all = (run.result.scores as any[]).map(s => ({ station: s.station as string, item: s.items.find((i: any) => i.rule === rule.id), total: s.total })).filter(x => x.item)
  const items = all.filter(x => x.item.assessed && typeof x.item.score.value === 'number')
  if (!items.length) return null
  const sorted = [...items].sort((a, b) => a.item.score.value - b.item.score.value)
  const scores = sorted.map(x => x.item.score.value as number)
  const mid = median(scores)!
  const below = scores.filter(v => v < 80).length
  const gradeOf = new Map((run.result.grades as any[]).map(g => [g.station, g.grade as string | null]))
  const cited = new Set<string>()
  const t = (v: number, text: string, trace?: string): TaggedNumber => { if (trace) cited.add(trace); return sampled(v, text, trace, run.id) }

  const low = sorted[0]!
  const name = String(rule.item)
  const named = /\d/.test(name) ? '该考核项' : `考核项“${name}”`
  const table: DsaComponent = {
    type: 'table', title: `${name} · 得分最低的站点`, resultId: `${primary.kind}_${primary.object}@${run.id}`, totalRows: items.length,
    columns: [{ key: 'name', label: '站点' }, { key: 'metric', label: '指标值', align: 'end' }, { key: 'score', label: '得分', align: 'end' }, { key: 'total', label: '总分', align: 'end' }, { key: 'grade', label: '评级' }],
    rows: sorted.slice(0, 8).map((x): Record<string, CellValue> => {
      const grade = gradeOf.get(x.station)
      return {
        name: stationName(run, x.station),
        metric: x.item.metric.value === null ? '—' : t(x.item.metric.value, fmtValue(x.item.metric.value, unit), x.item.metric.trace),
        score: t(x.item.score.value, fmtScore(x.item.score.value), x.item.score.trace),
        total: typeof x.total?.value === 'number' ? t(x.total.value, fmtScore(x.total.value), x.total.trace) : '—',
        grade: grade ? { status: GRADE_STATUS[grade] ?? 'neutral', text: grade } : '—',
      }
    }),
    note: p.kind === 'sample' ? '样例数据，不是真实经营数据；总分与评级是整份样例城市的结果' : `${p.note}；总分与评级是整城的结果`,
  }
  const distribution: DsaComponent = {
    type: 'distribution', title: `${name} · 得分分布`, unit: '个站点', tag: 'assumed', note: '80 分以下为低分组',
    buckets: BUCKETS.map(([label, lo, hi]) => ({ label, count: scores.filter(v => v >= lo && v < hi).length, highlight: hi <= 80 })),
  }
  const { explain } = await svc.proposalService.pipeline()
  const names = new Map<string, string>()
  for (const list of [doc.measures, doc.metrics, doc.scoringRules, doc.overrides]) for (const o of list ?? []) names.set(o.id, o.name ?? o.item ?? o.id)
  const root = explain(traces, low.item.score.trace)
  const evidence: DsaComponent[] = [table, distribution]
  if (root) {
    cited.add(root.id)
    evidence.push({ type: 'tree', title: `计算过程 · ${stationName(run, low.station)}`, root: treeOf(root, names, run.id, 2) })
  }

  const decisionKeys = [...new Set([...(root ? collectKeys(root) : []), ...all.flatMap(x => [...(traces[x.item.score.trace]?.decisionKeys ?? []), ...(traces[x.item.metric.trace]?.decisionKeys ?? [])])])].sort() as string[]
  const table10 = svc.store.decisions(entry.period)
  const decisionText = (key: string): string => {
    const text = ((table10?.decisions ?? []) as any[]).find(d => d.key === key)?.decision
    return typeof text === 'string' ? (text.length > 80 ? `${text.slice(0, 80)}…` : text) : ''
  }
  const premise = (key: string) => ({ kind: 'premise' as const, text: `代确认口径 ${key}：${decisionText(key)}`, confirmed: false })
  const meta: RenderMeta = {
    kind: 'dsa/render', scheme: entry.label, batch: `${p.summarySuffix} · ${run.id}`, runId: run.id,
    conclusion: {
      text: `${p.kind === 'sample' ? '样例城市' : p.synthetic ? '合成数仓' : run.city}的 {count} 个站点按${named}计分，{below} 个低于 {threshold} 分；最低 {min}，中位数 {median}。`,
      numbers: {
        count: t(items.length, String(items.length)), below: t(below, String(below)), threshold: { v: 80, tag: 'quoted', text: '80' },
        min: t(low.item.score.value, fmtScore(low.item.score.value), low.item.score.trace), median: t(mid, fmtScore(mid)),
      },
    },
    evidence,
    assumptions: [
      { kind: 'scope', text: p.note, confirmed: false },
      ...(p.label === 'assumed' ? [{ kind: 'premise' as const, text: p.kind === 'sample' ? '度量的字段映射还没有验证，取数用样例数据代替；接入真实数据（阶段 E）前，结果不能当作考核结果' : '数据来自合成数仓，映射只在合成数据上验证过；结果不能当作考核结果', confirmed: false }] : []),
      ...decisionKeys.map(premise),
    ],
    risks: [
      ...(p.label === 'assumed' ? [{ level: 'warning' as const, title: p.kind === 'sample' ? '样例数据，不是真实结果' : '合成数据，不是真实结果', detail: p.sourceText }] : []),
      ...(run.result.skipped.length ? [{ level: 'info' as const, title: `${run.result.skipped.length} 条规则或覆盖规则没有执行`, detail: run.result.skipped.slice(0, 3).map((s: any) => `${s.object}：${s.reason}`).join('；') }] : []),
      ...(items.length < all.length ? [{ level: 'info' as const, title: `${all.length - items.length} 个站点这一项没有得分`, detail: '缺值或不适用，详见 score_compute 的“未计分”' }] : []),
    ],
    traces: {},
    traceIds: [...cited],
  }
  // Provisional decisions the reply mentions by name have to be listed, or the post-execute check would send it back.
  const check = checkRenderAssumptions(svc.store, args, { meta })
  const withMissing: RenderMeta = check.missing.length ? { ...meta, assumptions: [...meta.assumptions, ...check.missing.map(premise)] } : meta
  return {
    value: { rendered: ['conclusion', 'table', 'distribution', ...(root ? ['tree'] : [])], resultRefs: refs.map(r => `${r!.kind}_${r!.object}@${r!.runId}`), runId: run.id, traceIds: [...cited] },
    meta: withMissing,
  }
}

function collectKeys(node: any): string[] {
  return [...node.decisionKeys, ...node.children.flatMap(collectKeys)]
}

/**
 * export_excel over real compute results: describes the workbook the way the fixture does, from the stored run, and
 * lists the trace ids it carries on its definitions sheet. Nothing is written to disk.
 */
export function exportFromRuns(svc: RunServices, args: Args): ToolOutcome | null {
  const refs = strings(args.resultIds).map(parseResultId).filter(r => r !== null).sort((a, b) => Number(b!.kind === 'sc') - Number(a!.kind === 'sc'))
  const primary = refs[0]
  const found = primary ? loadRun(svc, primary.runId) : null
  if (!primary || !found) return null
  const { run, doc } = found
  const p = provenanceForRun(run, null)
  const label = (primary.kind === 'sc' ? (doc.scoringRules ?? []).find((r: any) => r.id === primary.object)?.item : (doc.metrics ?? []).find((m: any) => m.id === primary.object)?.name) ?? primary.object
  const prefix = new RegExp(`^[^/]+/(?:metric|score)/${primary.object}$`)
  const traceIds = Object.keys(run.result.traces).filter(id => prefix.test(id))
  const decisionKeys = [...new Set(traceIds.flatMap(id => run.result.traces[id].decisionKeys as string[]))]
  const fileName = `${run.city}-${String(label).replace(/[\\/:*?"<>|\s]/g, '')}-${p.summarySuffix}.xlsx`
  const sheets = [
    { name: '站点明细', rows: run.stations },
    { name: '口径说明', rows: 6 + decisionKeys.length },
    { name: 'Trace 清单', rows: traceIds.length },
  ]
  const meta: ExportMeta = {
    kind: 'dsa/export', path: `~/dsa-exports/${fileName}`, fileName, sizeKb: Math.max(12, Math.round(traceIds.length * 0.7)), sheets,
    source: { runId: run.id, label: run.label, traceIds: traceIds.length },
  }
  return {
    value: { path: meta.path, sheets: sheets.map(s => s.name), runId: run.id, traceCount: traceIds.length, traceIds: traceIds.slice(0, 20), mock: true, note: '演示工具：没有真实写出文件；工作簿内容取自这次运行，口径说明表列出 trace_id 和假设' },
    meta,
  }
}
