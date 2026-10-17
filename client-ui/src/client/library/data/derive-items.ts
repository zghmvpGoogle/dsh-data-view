/** The 考核项 model: one item per scoring rule, joined with its metric, anchors, dependencies, and tests. */
import type { DeriveContext } from './derive.ts'
import { astRefs, EVALUATED } from './expr.ts'
import { CATEGORY_NAMES, clip, DIRECTION_NAMES, fmtValue, TEMPLATE_NAMES, trim, UNIT_NAMES } from './names.ts'
import { testTotalsByRule } from './derive-tests.ts'
import type { Anchor, ItemModel } from './model.ts'

type Json = any

/** Label an anchor value: numbers formatted, expressions written out. */
function exprLabel(node: Json, unit: string): string {
  if (typeof node === 'number') return fmtValue(node, unit)
  if (node.param !== undefined) return node.param
  if (node.op === 'mul') return node.args.map((arg: Json) => exprLabel(arg, unit === 'ratio' && typeof arg === 'number' ? 'plain' : unit)).join('×')
  return '?'
}

/** One-line description of a non-anchor scoring rule's parameters. */
function paramsSummary(rule: Json, unit: string): string {
  const p = rule.params ?? {}
  switch (rule.template) {
    case 'ratio_to_target': return `得分 = 实际值 ÷ 目标值 ${exprLabel(p.target, unit)} × ${p.scale}，上限 ${p.cap}`
    case 'daily_breach_penalty': return `日阈值 ${fmtValue(p.threshold, 'ratio')}；每超标 1 天 ${p.perDay} 分；月上限 ${p.monthlyCap} 分`
    case 'per_event_penalty': return `每次 ${p.perEvent} 分；上限 ${p.cap} 分`
    case 'volume_incentive': return `满 ${p.gate} 单起算；每 ${p.step} 单 +${p.perStep} 分；上限 ${p.cap} 分`
    case 'grade_adjust': return `${(p.bands ?? []).map((b: Json) => `${b.min}${b.max === null ? ' 及以上' : `–${b.max}`}：${b.downgrade === 'to_worst' ? '降至极差' : `降 ${b.downgrade} 级`}`).join('；')}；已为极差时：${p.atWorst ?? '—'}`
    case 'rule_table': return (p.items ?? []).map((item: Json) => `${item.name}（${(item.rules ?? []).length} 条）`).join('、')
    default: return clip(JSON.stringify(p), 200)
  }
}

/** Anchors laid out left to right by metric value, with chart coordinates in percent. */
function layoutAnchors(rule: Json, unit: string): Anchor[] {
  const pts = rule.params.anchors.map((a: Json) => ({ label: exprLabel(a.value, unit), score: a.score as number }))
  const scores = pts.map((p: { score: number }) => p.score)
  const lo = Math.min(0, ...scores), hi = Math.max(...scores)
  const ordered = [...pts].sort((a: any, b: any) => rule.params.direction === 'lower' ? b.score - a.score : a.score - b.score)
  return ordered.map((p: any, i: number) => ({
    ...p,
    x: ordered.length === 1 ? 50 : 6 + i / (ordered.length - 1) * 88,
    y: 10 + (1 - (p.score - lo) / (hi - lo || 1)) * 70,
  }))
}

/** Render a formula AST with measure names. */
export function renderAst(node: Json, nameOf: (id: string) => string, parentPrec = 0): string {
  if (node == null) return ''
  if (node.ref !== undefined) return nameOf(node.ref)
  if (typeof node === 'number') return String(node)
  if (node.const !== undefined) return String(node.const)
  if (node.param !== undefined) return node.param
  const prec = ({ add: 1, sub: 1, mul: 2, div: 2 } as Record<string, number>)[node.op] ?? 3
  if (node.op === 'min') return `min(${node.args.map((a: Json) => renderAst(a, nameOf)).join(', ')})`
  const sym = ({ add: ' + ', sub: ' − ', mul: ' × ', div: ' ÷ ' } as Record<string, string>)[node.op]
  const text = node.args.map((a: Json, i: number) => renderAst(a, nameOf, i === 0 ? prec : prec + 0.5)).join(sym)
  return prec < parentPrec ? `(${text})` : text
}

/**
 * Build the item models.
 * @param ctx - shared lookups.
 * @returns one item per scoring rule, in library order.
 */
export function deriveItems(ctx: DeriveContext): ItemModel[] {
  const { doc, nameOf } = ctx
  const metricById = new Map<string, Json>(doc.metrics.map((m: Json) => [m.id, m]))
  const measureIds = new Set<string>(doc.measures.map((m: Json) => m.id))
  const tests = testTotalsByRule(doc)
  return doc.scoringRules.map((rule: Json): ItemModel => {
    const metric = metricById.get(rule.metric)
    const unit: string = metric?.unit ?? 'point'
    const refs: string[] = metric ? astRefs(metric.formula.ast) : []
    const display: string = metric?.formula.display ?? ''
    const missing = [...new Set(refs.filter(r => measureIds.has(r) || metricById.has(r)).map(nameOf))].filter(n => !display.includes(n))
    const sources = [...(rule.meta.source ?? []), ...(metric?.meta.source ?? [])].filter((v: string, i: number, a: string[]) => a.indexOf(v) === i)
    return {
      id: rule.id, metricId: rule.metric ?? null, name: rule.item, category: rule.category, categoryName: CATEGORY_NAMES[rule.category] ?? rule.category,
      weight: rule.weight ?? null, range: rule.scoreRange ?? rule.params?.range ?? null,
      template: rule.template, templateName: TEMPLATE_NAMES[rule.template] ?? rule.template,
      direction: DIRECTION_NAMES[rule.params?.direction ?? metric?.direction ?? 'none'] ?? '', unit: UNIT_NAMES[unit] ?? unit,
      definition: metric?.definition ?? '', formulaDisplay: display, formulaAst: metric ? renderAst(metric.formula.ast, nameOf) : '', formulaMissing: missing,
      granularity: metric?.granularity ?? '', timeScope: metric?.timeScope ?? rule.period ?? '', scope: metric?.scope ?? '',
      conf: trim(Math.min(rule.meta.confidence, metric?.meta.confidence ?? 1)), ruleConf: rule.meta.confidence, metricConf: metric?.meta.confidence ?? null,
      anchors: rule.params?.anchors ? layoutAnchors(rule, unit) : null,
      paramsText: rule.params?.anchors ? '' : paramsSummary(rule, unit),
      sources,
      deps: (metric?.dependencies ?? []).filter((id: string) => measureIds.has(id)).map((id: string) => ({ id, name: nameOf(id), mapped: ctx.mapping(id) !== null })),
      overrides: doc.overrides.filter((o: Json) => (o.targets ?? []).includes(rule.id)).map((o: Json) => o.name),
      issues: ctx.issueIdsOf(rule.id, rule.metric),
      tests: tests.get(rule.id) ?? { total: 0, executable: 0, passed: 0 },
      evaluator: EVALUATED.has(rule.template),
      confirmed: rule.meta.status === 'confirmed' && (metric?.meta.status ?? 'confirmed') === 'confirmed',
      ...ctx.provenanceOf(rule.id, rule.metric),
    }
  })
}
