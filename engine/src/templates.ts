// Scoring templates (8) and the structured result used by the engine.
import { evalExpr, exprParams } from './expr.ts'
import type { Missing } from './types.ts'

export interface Scored { value: number | null; missing?: Missing }

/** Templates with an evaluator; test cases of other templates cannot run yet. */
export const EVALUATED = new Set([
  'piecewise_linear', 'range_to_adjust', 'ratio_to_target',
  'daily_breach_penalty', 'per_event_penalty', 'volume_incentive', 'rule_table', 'grade_adjust',
])

export function piecewise(x: number, anchors: Array<{ value: number; score: number }>, lo: number, hi: number): number {
  const points = [...anchors].sort((a, b) => a.value - b.value)
  const clamp = (y: number) => Math.min(hi, Math.max(lo, y))
  if (x <= points[0].value) return clamp(points[0].score)
  if (x >= points[points.length - 1].value) return clamp(points[points.length - 1].score)
  for (let i = 1; i < points.length; i++) {
    if (x <= points[i].value) {
      const a = points[i - 1], b = points[i]
      return clamp(a.score + (b.score - a.score) * (x - a.value) / (b.value - a.value))
    }
  }
  return Number.NaN
}

/** Params a rule needs that `params` does not supply. */
export function missingParams(rule: any, params: Record<string, number>): string[] {
  const p = rule.params ?? {}
  const names = new Set<string>()
  for (const a of p.anchors ?? []) for (const n of exprParams(a.value)) names.add(n)
  if (p.target !== undefined) for (const n of exprParams(p.target)) names.add(n)
  return [...names].filter(n => !Number.isFinite(params[n]))
}

/** Score for a rule_table: matched indexes into the flat rule list of all items. */
function ruleTable(p: any, matched: number[]): number {
  const flat: number[] = p.items.flatMap((item: any) => item.rules.map((r: any) => r.score))
  const owner: number[] = p.items.flatMap((item: any, i: number) => item.rules.map(() => i))
  const scores = matched.map(i => flat[i])
  const total = p.itemClamp
    ? p.items.reduce((sum: number, item: any, i: number) => {
      const own: number[] = item.rules.map((r: any) => r.score)
      const raw = matched.filter(m => owner[m] === i).reduce((acc, m) => acc + flat[m], 0)
      return sum + Math.min(Math.max(...own), Math.max(Math.min(...own), raw))
    }, 0)
    : p.stack ? scores.reduce((sum, s) => sum + s, 0) : Math.max(0, ...scores)
  return Math.min(p.range[1], Math.max(p.range[0], total))
}

/** Downgrade of a grade_adjust rule: 1, 'to_worst', or null when no band matches. */
export function gradeAdjustOf(rule: any, x: number): 1 | 'to_worst' | null {
  return rule.params.bands.find((band: any) => x >= band.min && (band.max === null || x < band.max))?.downgrade ?? null
}

/**
 * Score one input under a rule's template. Returns null with a reason when params are unresolved or x is not usable.
 * Grade adjustments return a downgrade (1, 'to_worst') or null.
 */
export function scoreTemplate(rule: any, x: any, params: Record<string, number> = {}): { value: number | 'to_worst' | null; missing?: Missing } {
  const p = rule.params
  const lacking = missingParams(rule, params)
  if (lacking.length) return { value: null, missing: { kind: 'missing-param', detail: `缺少目标参数 ${lacking.join('、')}` } }
  if (rule.template !== 'rule_table' && rule.template !== 'daily_breach_penalty' && !(typeof x === 'number' && Number.isFinite(x))) {
    return { value: null, missing: { kind: 'missing-measure', detail: '指标值不可用' } }
  }
  let value: number | 'to_worst' | null
  switch (rule.template) {
    case 'ratio_to_target': {
      const target = evalExpr(p.target, params)
      if (target === 0) return { value: null, missing: { kind: 'divide-by-zero', detail: '目标值为 0' } }
      value = Math.min(p.cap, x / target * p.scale)
      break
    }
    case 'daily_breach_penalty':
      // x is the daily values; a day counts when it is above the threshold (at it too with atThreshold, decision cancel-threshold).
      value = Math.max(p.monthlyCap, x.filter((day: number) => day > p.threshold || (p.atThreshold === true && day === p.threshold)).length * p.perDay)
      break
    case 'per_event_penalty':
      value = Math.max(p.cap, x * p.perEvent)
      break
    case 'volume_incentive':
      value = x < p.gate ? 0 : Math.min(p.cap, Math.floor(x / p.step) * p.perStep)
      break
    case 'rule_table':
      value = ruleTable(p, x.matched)
      break
    case 'grade_adjust':
      value = gradeAdjustOf(rule, x)
      return { value }
    default: {
      const anchors = p.anchors.map((a: any) => ({ value: evalExpr(a.value, params), score: a.score }))
      const [lo, hi] = p.range ?? [p.min, p.max]
      value = piecewise(x, anchors, lo, hi)
    }
  }
  return typeof value === 'number' && !Number.isFinite(value)
    ? { value: null, missing: { kind: 'divide-by-zero', detail: '结果不是有限数' } }
    : { value: value === 0 ? 0 : value }
}

/** Score one test case input under its rule (library test-case form). Unresolved gives NaN. */
export function score(rule: any, input: any): number | 'to_worst' | null {
  const r = scoreTemplate(rule, input.X ?? input.x ?? input.value, input.params ?? {})
  return r.missing ? Number.NaN : r.value
}

/** Whether a computed score matches the expected one: numbers within rounding, other values exactly. */
export function sameScore(got: unknown, expected: unknown): boolean {
  return typeof expected === 'number' ? typeof got === 'number' && Math.abs(got - expected) < 1e-6 : got === expected
}
