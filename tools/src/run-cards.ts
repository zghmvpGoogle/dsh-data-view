// `render` and `export_excel` over real compute results. When the turn cites metric_compute / score_compute results,
// both build from the stored run and pass the run id and trace ids through. `render` writes nothing; `export_excel`
// writes an xlsx (no third-party dependency) under DSA_EXPORT_DIR or data/exports/. Neither falls back to a fixture:
// a call that cites nothing is an error at the tool wrapper (`renderReply` / `exportExcel`).
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { CellValue, DsaComponent, ExportMeta, RenderMeta, TaggedNumber, TreeNode } from '@dsa/fixtures'
import type { LibraryIndexEntry, RunRecord } from '@dsa/library-host/client'
import { provenanceForRun } from './compute.ts'
import { notFound, str, type Args, type ToolOutcome } from './handlers.ts'
import { checkRenderAssumptions } from './render-check.ts'
import {
  findRule, fmtScore, fmtValue, loadRun, median, parseResultId, sampled, stationName, type RunServices,
} from './run-util.ts'
import { writeXlsx, type XlsxSheet } from './xlsx.ts'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : [])

type ResultRef = { kind: 'res' | 'sc'; object: string; runId: string }

/** What the reply text after a card may be; returned with every rendered card, where the model reads it last. */
export const REPLY_RULE = '卡片已经展示给用户，它就是答复。接下来的正文只写 1–3 句（约 120 字以内）：结论和用户下一步要做什么；不加标题、不列清单，不重复卡片里的数字、表格、站点、假设和风险，不写 id、trace 和文件路径；不要再调 render 把这张卡片重写一遍。'

/** Result ids the render components refer to, the score result first. Ids that are not ours are dropped. */
function resultRefs(components: unknown): ResultRef[] {
  const list = (Array.isArray(components) ? components : []).filter(isRecord)
  const refs = list.flatMap(c => [...strings(c.ref), ...strings(c.refs), ...strings(c.resultId), ...strings(c.resultIds)])
  return refs.map(parseResultId).filter((r): r is ResultRef => r !== null).sort((a, b) => Number(b.kind === 'sc') - Number(a.kind === 'sc'))
}

/** Result ids cited by a `render` call. Empty when the components do not cite a metric_compute / score_compute result. */
export function citedResultIds(components: unknown): ResultRef[] {
  return resultRefs(components)
}

const GRADE_STATUS: Record<string, 'ok' | 'warning' | 'danger' | 'neutral'> = { 优秀: 'ok', 良好: 'ok', 合格: 'neutral', 极差: 'danger' }
const BUCKETS: [string, number, number][] = [['0–60', -Infinity, 60], ['60–70', 60, 70], ['70–80', 70, 80], ['80–90', 80, 90], ['90–100', 90, 100], ['100', 100, Infinity]]

/** The explain tree of a trace as a decomposition tree: library names as labels, values linked to their traces. */
export function treeOf(node: any, names: Map<string, string>, run: string, depth: number): TreeNode {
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
 * @returns the four-part reply built from the stored run, or null when the components cite no usable compute result
 *   (no result id of ours, the run is gone, or that run has nothing to render). The tool wrapper does not fall back
 *   to a fixture: it tries trace-grounded components, then returns an error.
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
  const versionId = entry.versionId
  const link = (id: unknown): { versionId: string; id: string } | undefined => (typeof id === 'string' && id ? { versionId, id } : undefined)
  const metricLink = link(rule.metric)
  const scoreLink = link(rule.id)
  const totalLink = link(doc.aggregation?.id)
  const gradeLink = link(doc.gradeRules?.[0]?.id)
  const table: DsaComponent = {
    type: 'table', title: `${name} · 得分最低的站点`, resultId: `${primary.kind}_${primary.object}@${run.id}`, totalRows: items.length,
    columns: [
      { key: 'name', label: '站点', lineage: { versionId, id: 'station' } },
      { key: 'metric', label: '指标值', align: 'end', ...(metricLink ? { lineage: metricLink } : {}) },
      { key: 'score', label: '得分', align: 'end', ...(scoreLink ? { lineage: scoreLink } : {}) },
      { key: 'total', label: '总分', align: 'end', ...(totalLink ? { lineage: totalLink } : {}) },
      { key: 'grade', label: '评级', ...(gradeLink ? { lineage: gradeLink } : {}) },
    ],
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
      ...svc.store.pendingKeys(entry.period, decisionKeys).map(premise),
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
    value: { rendered: ['conclusion', 'table', 'distribution', ...(root ? ['tree'] : [])], resultRefs: refs.map(r => `${r!.kind}_${r!.object}@${r!.runId}`), runId: run.id, traceIds: [...cited], reply: REPLY_RULE },
    meta: withMissing,
  }
}

function collectKeys(node: any): string[] {
  return [...node.decisionKeys, ...node.children.flatMap(collectKeys)]
}

type Cell = string | number | null

/** `DSA_EXPORT_DIR`, or `data/exports/` under the data repository (`proposalService.repoRoot`, same root reconcile uses). */
function exportDirectory(svc: RunServices): string {
  const given = process.env.DSA_EXPORT_DIR?.trim()
  if (given) return isAbsolute(given) ? given : resolve(given)
  return join(svc.proposalService.repoRoot, 'data/exports')
}

/** Four labels the workbook prints. `provenanceForRun` decides which: sample, synthetic warehouse, custom input, or a real source. */
function dataSourceLabel(run: RunRecord, p: ReturnType<typeof provenanceForRun>): string {
  if (p.kind === 'sample' || run.source === 'sample') return '样例数据'
  if (p.synthetic) return '合成数据'
  if (run.source === 'custom') return '自定义'
  return '数仓'
}

function assumptionLines(p: ReturnType<typeof provenanceForRun>): string[] {
  const lines = [p.note]
  if (p.label === 'assumed') {
    lines.push(p.kind === 'sample'
      ? '度量的字段映射还没有验证，取数用样例数据代替；接入真实数据前，结果不能当作考核结果'
      : '数据来自合成数仓，映射只在合成数据上验证过；结果不能当作考核结果')
  }
  return lines
}

function decisionText(table: Record<string, any> | null, key: string): string | null {
  if (!table) return null
  for (const list of [table.decisions, table.interpretations]) {
    if (!Array.isArray(list)) continue
    const found = list.find((d: any) => d?.key === key)
    if (typeof found?.decision === 'string' && found.decision.length > 0) return found.decision
  }
  return null
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Scoring-rule columns in library order, then any item the run scored that the document does not list. Names stay unique. */
function itemColumns(doc: any, scores: readonly any[]): { rule: string; name: string }[] {
  const ordered: { rule: string; item: string }[] = []
  const seen = new Set<string>()
  const push = (rule: unknown, item: unknown): void => {
    const id = typeof rule === 'string' ? rule : ''
    if (!id || seen.has(id)) return
    seen.add(id)
    ordered.push({ rule: id, item: typeof item === 'string' && item ? item : id })
  }
  for (const rule of doc?.scoringRules ?? []) push(rule?.id, rule?.item ?? rule?.name)
  for (const score of scores) for (const item of score?.items ?? []) push(item?.rule, item?.item)
  const nameCount = new Map<string, number>()
  for (const col of ordered) nameCount.set(col.item, (nameCount.get(col.item) ?? 0) + 1)
  const used = new Set(['站点 ID', '站点名', '总分', '评级', '奖金', '扣罚', '总分 trace id'])
  return ordered.map(col => {
    let name = (nameCount.get(col.item) ?? 0) > 1 ? `${col.item}（${col.rule}）` : col.item
    if (used.has(name)) name = `${name}（${col.rule}）`
    let n = 2
    const base = name
    while (used.has(name)) {
      const suffix = ` ${n++}`
      name = `${base.slice(0, Math.max(0, 80 - suffix.length))}${suffix}`
    }
    used.add(name)
    return { rule: col.rule, name }
  })
}

function stationSheet(run: RunRecord, doc: any): Cell[][] {
  const scores: any[] = Array.isArray(run.result?.scores) ? run.result.scores : []
  const grades = new Map<string, any>((run.result?.grades ?? []).map((g: any) => [String(g?.station), g]))
  const payouts = new Map<string, any>((run.result?.payout?.stations ?? []).map((p: any) => [String(p?.station), p]))
  const cols = itemColumns(doc, scores)
  const rows: Cell[][] = [['站点 ID', '站点名', ...cols.map(c => c.name), '总分', '评级', '奖金', '扣罚', '总分 trace id']]
  const seen = new Set<string>()
  const add = (id: string, score: any): void => {
    if (!id || seen.has(id)) return
    seen.add(id)
    const byRule = new Map<string, any>((score?.items ?? []).map((item: any) => [String(item?.rule), item]))
    const grade = grades.get(id)
    const payout = payouts.get(id)
    const total = score?.total
    rows.push([
      id,
      run.stationNames[id] ?? id,
      ...cols.map(col => numOrNull(byRule.get(col.rule)?.score?.value)),
      numOrNull(total?.value),
      typeof grade?.grade === 'string' ? grade.grade : null,
      payout ? numOrNull(payout.bonus) ?? 0 : null,
      payout ? numOrNull(payout.penalty) ?? 0 : null,
      typeof total?.trace === 'string' ? total.trace : typeof score?.trace === 'string' ? score.trace : null,
    ])
  }
  for (const score of scores) add(String(score?.station ?? ''), score)
  for (const id of Object.keys(run.stationNames)) add(id, undefined)
  for (const ex of run.result?.excluded ?? []) add(String(ex?.station ?? ''), undefined)
  return rows
}

function definitionSheet(run: RunRecord, entry: LibraryIndexEntry, p: ReturnType<typeof provenanceForRun>, table: Record<string, any> | null, keys: readonly string[]): Cell[][] {
  const rows: Cell[][] = [
    ['项', '内容'],
    ['城市', run.city],
    ['方案版本', entry.label],
    ['期间', entry.period],
    ['数据来源', dataSourceLabel(run, p)],
    ['运行 id', run.id],
    ['生成时间', new Date().toISOString()],
  ]
  for (const key of keys) {
    const text = decisionText(table, key)
    rows.push(text ? [key, text] : [key, null])
  }
  for (const line of assumptionLines(p)) rows.push(['假设', line])
  return rows
}

function traceCell(value: unknown): Cell {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  try { return JSON.stringify(value) ?? null } catch { return String(value) }
}

function traceSheet(run: RunRecord): Cell[][] {
  const traces = run.result?.traces ?? {}
  const rows: Cell[][] = [['trace id', '对象', '种类', '值']]
  for (const id of Object.keys(traces).sort()) {
    const trace = traces[id]
    rows.push([
      id,
      typeof trace?.object === 'string' ? trace.object : '',
      KIND[trace?.kind] ?? (typeof trace?.kind === 'string' ? trace.kind : ''),
      traceCell(trace?.value),
    ])
  }
  return rows
}

/** Traces of the cited metric or scoring rule. `source.traceIds` / `value.traceCount` keep this count. */
function citedTraceIds(run: RunRecord, objectId: string): string[] {
  const escaped = objectId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const prefix = new RegExp(`^[^/]+/(?:metric|score)/${escaped}$`)
  return Object.keys(run.result?.traces ?? {}).filter(id => prefix.test(id))
}

function decisionKeysOf(run: RunRecord): string[] {
  const keys = new Set<string>()
  for (const trace of Object.values(run.result?.traces ?? {}) as any[]) {
    for (const key of trace?.decisionKeys ?? []) if (typeof key === 'string' && key) keys.add(key)
  }
  return [...keys].sort()
}

const dataRows = (rows: readonly unknown[]): number => Math.max(0, rows.length - 1)

/**
 * export_excel over real compute results: writes 站点明细 / 口径说明 / Trace 清单 and returns the real path and size.
 * No cited compute result (or the run is gone) returns null. The tool wrapper (`exportExcel`) then tries `runId`
 * or returns an error; it does not describe a fixture workbook.
 */
export function exportFromRuns(svc: RunServices, args: Args): ToolOutcome | null {
  const refs = strings(args.resultIds).map(parseResultId).filter((r): r is ResultRef => r !== null).sort((a, b) => Number(b.kind === 'sc') - Number(a.kind === 'sc'))
  const primary = refs[0]
  const found = primary ? loadRun(svc, primary.runId) : null
  if (!primary || !found) return null
  const label = (primary.kind === 'sc' ? (found.doc.scoringRules ?? []).find((r: any) => r.id === primary.object)?.item : (found.doc.metrics ?? []).find((m: any) => m.id === primary.object)?.name) ?? primary.object
  return writeExport(svc, found, String(label), citedTraceIds(found.run, primary.object))
}

/** Export every sheet of one stored run. Null when the run is gone. */
function exportByRunId(svc: RunServices, runId: string): ToolOutcome | null {
  const found = loadRun(svc, runId)
  if (!found) return null
  const traceIds = Object.keys(found.run.result?.traces ?? {})
  return writeExport(svc, found, `整次运行-${found.run.id}`, traceIds)
}

function writeExport(svc: RunServices, found: { run: RunRecord; entry: LibraryIndexEntry; doc: any }, label: string, traceIds: string[]): ToolOutcome {
  const { run, entry, doc } = found
  const p = provenanceForRun(run, null)
  const fileName = `${run.city}-${String(label).replace(/[\\/:*?"<>|\s]/g, '')}-${p.summarySuffix}.xlsx`
  const sourceLabel = dataSourceLabel(run, p)
  const built: XlsxSheet[] = [
    { name: '站点明细', rows: stationSheet(run, doc) },
    { name: '口径说明', rows: definitionSheet(run, entry, p, svc.store.decisions(entry.period), decisionKeysOf(run)) },
    { name: 'Trace 清单', rows: traceSheet(run) },
  ]
  const dir = exportDirectory(svc)
  mkdirSync(dir, { recursive: true })
  const full = resolve(dir, fileName)
  writeFileSync(full, writeXlsx(built))
  const sizeKb = Math.max(1, Math.round(statSync(full).size / 1024))
  const sheets = built.map(sheet => ({ name: sheet.name, rows: dataRows(sheet.rows) }))
  const meta: ExportMeta = {
    kind: 'dsa/export', path: full, fileName, sizeKb, sheets,
    source: { runId: run.id, label: run.label, traceIds: traceIds.length },
  }
  return {
    value: {
      path: full, sheets: sheets.map(s => s.name), runId: run.id, traceCount: traceIds.length, traceIds: traceIds.slice(0, 20),
      note: `已写出 ${full}（${sourceLabel}）；口径说明列出数据来源、代确认决策和假设`,
    },
    meta,
  }
}

const RUN_ID = /^run-[0-9a-f]{12}$/

/**
 * export_excel: a metric_compute / score_compute result id exports that run (same workbook as `exportFromRuns`);
 * `runId` exports the whole run; neither is an error. Never a fixture workbook.
 */
export function exportExcel(svc: RunServices, args: Args): ToolOutcome {
  const rawIds = strings(args.resultIds)
  const refs = rawIds.map(parseResultId).filter((r): r is ResultRef => r !== null)
  if (refs.length) {
    const out = exportFromRuns(svc, args)
    if (out) return out
    const ids = refs.map(r => `${r.kind}_${r.object}@${r.runId}`)
    return notFound('export_excel', `引用了结果 id ${ids.join('、')}，但运行不存在或结果对不上。请重新计算后再导出，不要使用样例 id。不会回落到样例工作簿。`)
  }
  if (rawIds.length) {
    return notFound('export_excel', `结果 id ${rawIds.join('、')} 不是 metric_compute / score_compute 返回的 id（形如 res_<指标>@run-… 或 sc_<规则>@run-…）。请引用计算返回的结果 id，或改传 runId 导出整次运行。`)
  }
  const runArg = str(args.runId)
  if (runArg) {
    const parsed = parseResultId(runArg)
    const runId = parsed?.runId ?? runArg
    if (!RUN_ID.test(runId)) return notFound('export_excel', `runId ${runArg} 不是 run-…，也不是 metric_compute / score_compute 的结果 id。`)
    const out = exportByRunId(svc, runId)
    if (out) return out
    return notFound('export_excel', `运行 ${runId} 不存在或已被清理，请重新计算后再导出。`)
  }
  return notFound('export_excel', '没有结果 id 也没有 runId。请先用 metric_compute、score_compute、station_diagnose 或 score_simulate 计算，再把结果 id 或 runId 传给 export_excel。不会回落到样例工作簿。')
}
