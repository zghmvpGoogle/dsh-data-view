/**
 * Scoring-template evaluators for the template and test-case view: a port of
 * `evalExpr` / `score` / `sameScore` / `astRefs` from `tests/library/library.mjs`
 * (the test suite stays the reference; keep the two in step).
 */

type Json = any

/** Evaluate an anchor or target expression: a number, `{const}`, `{param}`, or `{op: 'mul'}`. */
export function evalExpr(node: Json, params: Record<string, number>): number {
  if (typeof node === 'number') return node
  if (node.const !== undefined) return node.const
  if (node.param !== undefined) return params[node.param] as number
  if (node.op === 'mul') return node.args.reduce((acc: number, arg: Json) => acc * evalExpr(arg, params), 1)
  return Number.NaN
}

/** Measure and metric ids referenced by a formula AST. */
export function astRefs(node: Json): string[] {
  if (node == null || typeof node !== 'object') return []
  if (node.ref !== undefined) return [node.ref]
  return (node.args ?? []).flatMap(astRefs)
}

function piecewise(x: number, anchors: { value: number; score: number }[], lo: number, hi: number): number {
  const points = [...anchors].sort((a, b) => a.value - b.value)
  const clamp = (y: number) => Math.min(hi, Math.max(lo, y))
  if (x <= points[0]!.value) return clamp(points[0]!.score)
  if (x >= points.at(-1)!.value) return clamp(points.at(-1)!.score)
  for (let i = 1; i < points.length; i++) {
    if (x <= points[i]!.value) {
      const a = points[i - 1]!, b = points[i]!
      return clamp(a.score + (b.score - a.score) * (x - a.value) / (b.value - a.value))
    }
  }
  return Number.NaN
}

/** Templates with an evaluator; test cases of other templates cannot run yet. */
export const EVALUATED: ReadonlySet<string> = new Set([
  'piecewise_linear', 'range_to_adjust', 'ratio_to_target',
  'daily_breach_penalty', 'per_event_penalty', 'volume_incentive', 'rule_table', 'grade_adjust',
])

/** Score one test case input under its rule. Grade adjustments return a downgrade (1, "to_worst") or null. */
export function score(rule: Json, input: Json): Json {
  const params = input.params ?? {}
  const x = input.X ?? input.x ?? input.value
  const p = rule.params
  switch (rule.template) {
    case 'ratio_to_target':
      return Math.min(p.cap, x / evalExpr(p.target, params) * p.scale)
    case 'daily_breach_penalty':
      return Math.max(p.monthlyCap, x.filter((day: number) => day > p.threshold).length * p.perDay)
    case 'per_event_penalty':
      return Math.max(p.cap, x * p.perEvent)
    case 'volume_incentive':
      return x < p.gate ? 0 : Math.min(p.cap, Math.floor(x / p.step) * p.perStep)
    case 'rule_table': {
      const flat: number[] = p.items.flatMap((item: Json) => item.rules.map((r: Json) => r.score))
      const owner: number[] = p.items.flatMap((item: Json, i: number) => item.rules.map(() => i))
      const scores = x.matched.map((i: number) => flat[i])
      const total = p.itemClamp
        ? p.items.reduce((sum: number, item: Json, i: number) => {
          const own: number[] = item.rules.map((r: Json) => r.score)
          const raw = x.matched.filter((m: number) => owner[m] === i).reduce((acc: number, m: number) => acc + flat[m]!, 0)
          return sum + Math.min(Math.max(...own), Math.max(Math.min(...own), raw))
        }, 0)
        : p.stack ? scores.reduce((sum: number, s: number) => sum + s, 0) : Math.max(0, ...scores)
      return Math.min(p.range[1], Math.max(p.range[0], total))
    }
    case 'grade_adjust':
      return p.bands.find((band: Json) => x >= band.min && (band.max === null || x < band.max))?.downgrade ?? null
    default: {
      const anchors = p.anchors.map((a: Json) => ({ value: evalExpr(a.value, params), score: a.score }))
      const [lo, hi] = p.range ?? [p.min, p.max]
      return piecewise(x, anchors, lo, hi)
    }
  }
}

/** Whether a computed score matches the expected one: numbers within rounding, other values exactly. */
export function sameScore(got: unknown, expected: unknown): boolean {
  return typeof expected === 'number' ? typeof got === 'number' && Math.abs(got - expected) < 1e-6 : got === expected
}
