// metric_compute and score_compute on the engine, through the run store. Until real data access exists (Stage E) the
// data is the sample city: every number is tagged 假设 and the result says 样例数据. The guards add their own label
// when the metric rests on unverified field mappings (tools/post-execute), on top of this.
import type { StepMeta, TaggedNumber } from '@dsa/fixtures'
import type { ToolOutcome } from './handlers.ts'
import { notFound, str, type Args } from './handlers.ts'
import {
  findMetric, findRule, fmtScore, fmtValue, loadRun, median, parseResultId, pickEntry, resultIdOf, sampled, SAMPLE_NOTE, SAMPLE_SOURCE,
  stationName, stationOf, type RunServices,
} from './run-util.ts'

interface Row { station: string; name: string; value: number; trace: string }

const rowOf = (run: { stationNames: Record<string, string> }, id: string, value: number, trace: string): Row => ({ station: id, name: run.stationNames[id] ?? id, value, trace })

/** metric_compute: the metric of every station of the sample city, from the engine's traces. */
export async function metricCompute(svc: RunServices, args: Args): Promise<ToolOutcome> {
  const name = str(args.metric)
  const entry = pickEntry(svc.store, args)
  const doc = entry ? svc.store.doc(entry.versionId) : null
  if (!entry || !doc) return notFound('metric_compute', '没有可用的指标库版本', { metric: name })
  const metric = name ? findMetric(doc, name) : null
  if (!metric) return notFound('metric_compute', name ? `库中没有指标“${name}”` : '缺少 metric', { metric: name })

  const summary = await svc.runStore.compute(entry.versionId)
  const found = loadRun(svc, summary.id)!
  const { run } = found
  const traces = run.result.traces as Record<string, any>
  const mine = Object.values(traces).filter(t => t.kind === 'metric' && t.object === metric.id)
  const rows: Row[] = mine.filter(t => typeof t.value === 'number').map(t => rowOf(run, stationOf(t.id), t.value, t.id))
  const missing = mine.filter(t => typeof t.value !== 'number').map(t => ({ station: stationOf(t.id), reason: t.missing?.detail ?? '缺值' }))
  if (!rows.length) return notFound('metric_compute', `指标“${metric.name}”在样例城市里没有可算的站点`, { metric: metric.id, runId: run.id, missing })

  const sorted = [...rows].sort((a, b) => a.value - b.value)
  const low = sorted[0]!, high = sorted.at(-1)!
  const mid = median(rows.map(r => r.value))!
  const unit: string | undefined = metric.unit
  const decisionKeys = [...new Set(mine.flatMap(t => t.decisionKeys as string[]))].sort()
  const resultId = resultIdOf('res', metric.id, run.id)
  const num = (r: Row): TaggedNumber => sampled(r.value, fmtValue(r.value, unit), r.trace, run.id)

  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'metric_compute', status: 'assumption', runId: run.id, dataSource: SAMPLE_SOURCE,
    summary: `${metric.name} · ${rows.length} 个站点 · 样例数据`,
    facts: [
      { label: '标签', value: `样例数据 · 假设：${SAMPLE_NOTE}` },
      { label: '方案版本', value: entry.label },
      { label: '数据来源', value: SAMPLE_SOURCE },
      { label: '最低', value: { ...num(low), text: `${fmtValue(low.value, unit)}（${low.name}）` } },
      { label: '中位数', value: sampled(mid, fmtValue(mid, unit)) },
      { label: '最高', value: { ...num(high), text: `${fmtValue(high.value, unit)}（${high.name}）` } },
      { label: '运行', value: run.id },
      ...(missing.length ? [{ label: '缺值', value: `${missing.length} 个站点：${missing.slice(0, 3).map(m => `${stationName(run, m.station)}（${m.reason}）`).join('、')}` }] : []),
      ...(decisionKeys.length ? [{ label: '代确认决策', value: decisionKeys.join('、') }] : []),
    ],
    preview: {
      columns: [{ key: 'name', label: '站点' }, { key: 'value', label: metric.name, align: 'end' }],
      rows: sorted.slice(0, 5).map(r => ({ name: r.name, value: num(r) })),
      totalRows: rows.length,
    },
    ...(metric.formula?.display ? { code: { language: 'text', text: String(metric.formula.display) } } : {}),
    traces: {},
  }
  return {
    value: {
      resultId, runId: run.id, versionId: entry.versionId, city: summary.city, metric: { id: metric.id, name: metric.name, unit: unit ?? null, direction: metric.direction ?? null },
      groupBy: str(args.groupBy) || '站点', stations: rows.length, missing,
      stats: { min: { value: low.value, station: low.name, trace: low.trace }, median: mid, max: { value: high.value, station: high.name, trace: high.trace } },
      lowest: sorted.slice(0, 5).map(r => ({ station: r.station, name: r.name, value: r.value, display: fmtValue(r.value, unit), trace: r.trace })),
      label: 'assumed', dataSource: 'sample', note: SAMPLE_NOTE,
      provisional: decisionKeys.length > 0, decisionKeys,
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

const anchorsText = (rule: any, unit: string | undefined): string => {
  const anchors = rule.params?.anchors
  if (!Array.isArray(anchors)) return rule.template
  return `${rule.template} · ${anchors.map((a: any) => `${typeof a.value === 'number' ? fmtValue(a.value, unit) : '目标参数'}→${a.score}`).join(' · ')}`
}

/** score_compute: the rule's score of every station of the sample city, with the original-text test cases run first. */
export async function scoreCompute(svc: RunServices, args: Args): Promise<ToolOutcome> {
  const parsed = parseResultId(args.resultId)
  if (args.resultId !== undefined && !parsed) return notFound('score_compute', `结果 ${String(args.resultId)} 不是 metric_compute 返回的结果 id（res_…@run-…）`, { resultId: args.resultId })
  let runId = parsed?.runId
  let entry = null as ReturnType<typeof pickEntry>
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
  if (!rule) return notFound('score_compute', '找不到要计分的规则：给出 resultId（metric_compute 的结果）或 rule（规则 id / 考核项名）', { resultId: args.resultId ?? null })
  const scoredMetric = (doc.metrics ?? []).find((m: any) => m.id === rule.metric)
  const unit: string | undefined = scoredMetric?.unit

  if (!runId) runId = (await svc.runStore.compute(entry.versionId)).id
  const { run } = loadRun(svc, runId)!
  const traces = run.result.traces as Record<string, any>
  const items = (run.result.scores as any[]).map(s => ({ station: s.station as string, item: s.items.find((i: any) => i.rule === rule.id) })).filter(x => x.item)
  const assessed = items.filter(x => x.item.assessed && typeof x.item.score.value === 'number')
  const skipped = items.filter(x => !assessed.includes(x)).map(x => ({ station: x.station, reason: x.item.score.missing?.detail ?? x.item.metric.missing?.detail ?? '未计分' }))
  if (!assessed.length) return notFound('score_compute', `规则“${rule.item}”在样例城市里没有站点得分`, { rule: rule.id, runId, skipped })

  const scoreRow = (x: typeof assessed[number]): Row => rowOf(run, x.station, x.item.score.value as number, x.item.score.trace)
  const sorted = assessed.map(scoreRow).sort((a, b) => a.value - b.value)
  const low = sorted[0]!, high = sorted.at(-1)!
  const mid = median(sorted.map(r => r.value))!
  const below80 = sorted.filter(r => r.value < 80).length
  const tests = await ruleTests(svc, doc, rule)
  const own = items.map(x => traces[x.item.score.trace]).filter(Boolean)
  const overrideIds = [...new Set(own.flatMap(t => t.overrides as string[]))]
  const overrideStations = (id: string): number => own.filter(t => (t.overrides as string[]).includes(id)).length
  const overrideName = (id: string): string => (doc.overrides ?? []).find((o: any) => o.id === id)?.name ?? id
  const decisionKeys = [...new Set([...own.flatMap(t => t.decisionKeys as string[]), ...items.flatMap(x => traces[x.item.metric.trace]?.decisionKeys ?? [])])].sort()
  const resultId = resultIdOf('sc', rule.id, run.id)
  const score = (r: Row): TaggedNumber => sampled(r.value, fmtScore(r.value), r.trace, run.id)
  const metricOf = new Map(assessed.map(x => [x.station, x.item.metric]))
  const weightOf = (st: string): number | null => items.find(x => x.station === st)?.item.effectiveWeight ?? null

  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'score_compute', status: tests.failed.length ? 'warning' : 'assumption', runId: run.id, dataSource: SAMPLE_SOURCE,
    summary: `${rule.item} · ${assessed.length} 个站点计分 · 样例数据`,
    facts: [
      { label: '标签', value: `样例数据 · 假设：${SAMPLE_NOTE}` },
      { label: '方案版本', value: entry.label },
      { label: '模板', value: anchorsText(rule, unit) },
      { label: '参与计分', value: sampled(assessed.length, `${assessed.length} / ${items.length} 个站点`) },
      { label: '得分最低', value: { ...score(low), text: `${fmtScore(low.value)}（${low.name}）` } },
      { label: '中位数', value: sampled(mid, fmtScore(mid)) },
      { label: '得分最高', value: { ...score(high), text: `${fmtScore(high.value)}（${high.name}）` } },
      { label: '低于 80 分', value: sampled(below80, `${below80} 个`) },
      { label: '原文测试用例', value: tests.executable ? `${tests.pass} / ${tests.executable} 通过${tests.total > tests.executable ? `（另有 ${tests.total - tests.executable} 条无法执行）` : ''}${tests.failed.length ? `，未通过：${tests.failed.join('、')}` : ''}` : `${tests.total} 条，无法执行` },
      { label: '覆盖规则', value: overrideIds.length ? overrideIds.map(id => `${overrideName(id)}（${overrideStations(id)} 个站点）`).join('、') : '未命中' },
      ...(skipped.length ? [{ label: '未计分', value: `${skipped.length} 个站点：${skipped.slice(0, 3).map(s => `${stationName(run, s.station)}（${s.reason}）`).join('、')}` }] : []),
      ...(decisionKeys.length ? [{ label: '代确认决策', value: decisionKeys.join('、') }] : []),
    ],
    preview: {
      columns: [{ key: 'name', label: '站点' }, { key: 'metric', label: rule.item, align: 'end' }, { key: 'score', label: '得分', align: 'end' }, { key: 'weight', label: '权重', align: 'end' }],
      rows: sorted.slice(0, 5).map(r => {
        const m = metricOf.get(r.station)
        return { name: r.name, metric: m?.value === null || m?.value === undefined ? '—' : sampled(m.value, fmtValue(m.value, unit), m.trace, run.id), score: score(r), weight: weightOf(r.station) === null ? '—' : String(weightOf(r.station)) }
      }),
      totalRows: assessed.length,
    },
    traces: {},
  }
  return {
    value: {
      resultId, runId: run.id, versionId: entry.versionId, city: run.city, rule: { id: rule.id, item: rule.item, template: rule.template, metric: rule.metric },
      ...(parsed?.kind === 'res' ? { fromResult: String(args.resultId) } : {}),
      assessed: assessed.length, stations: items.length, skipped,
      stats: { min: { value: low.value, station: low.name, trace: low.trace }, median: mid, max: { value: high.value, station: high.name, trace: high.trace }, below80 },
      lowest: sorted.slice(0, 5).map(r => ({ station: r.station, name: r.name, score: r.value, trace: r.trace })),
      tests, overrides: overrideIds.map(id => ({ id, name: overrideName(id), stations: overrideStations(id) })),
      label: 'assumed', dataSource: 'sample', note: SAMPLE_NOTE,
      provisional: decisionKeys.length > 0, decisionKeys,
    },
    meta,
  }
}
