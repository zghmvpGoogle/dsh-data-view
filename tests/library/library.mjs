// Load the metric libraries next to the scheme trees they were extracted from, and
// evaluate the scoring templates that have an executable form.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadTree, PERIOD, ROOT, schemeFacts } from './scheme.mjs'

export function libraryIndex() {
  return JSON.parse(readFileSync(join(ROOT, 'data/library/index.json'), 'utf8'))
}

/**
 * Every library on disk for the period (data/library/<period>/<city>/library.json),
 * with its index entry when registered, its scheme tree, and the facts read from that tree.
 */
export function libraries(period = PERIOD) {
  const index = libraryIndex()
  const dir = join(ROOT, 'data/library', period)
  return readdirSync(dir).filter(city => existsSync(join(dir, city, 'library.json'))).sort().map(city => {
    const library = JSON.parse(readFileSync(join(dir, city, 'library.json'), 'utf8'))
    const tree = loadTree(city, period)
    const entry = index.find(e => e.dir === `${period}/${city}`) ?? null
    return { city, entry, library, tree, facts: schemeFacts(tree) }
  })
}

/** All objects that carry `meta` (source, confidence, status). */
export function metaObjects(library) {
  return ['entities', 'measures', 'metrics', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules']
    .flatMap(kind => library[kind].map(object => ({ kind, object })))
    .concat(library.aggregation ? [{ kind: 'aggregation', object: library.aggregation }] : [])
}

/** Measure and metric ids referenced by a formula AST. */
export function astRefs(node) {
  if (node == null || typeof node !== 'object') return []
  if (node.ref !== undefined) return [node.ref]
  return (node.args ?? []).flatMap(astRefs)
}

/** Evaluate an anchor or target expression: a number, `{const}`, `{param}`, or `{op: 'mul'}`. */
export function evalExpr(node, params) {
  if (typeof node === 'number') return node
  if (node.const !== undefined) return node.const
  if (node.param !== undefined) return params[node.param]
  if (node.op === 'mul') return node.args.reduce((acc, arg) => acc * evalExpr(arg, params), 1)
  return Number.NaN
}

/** Write an expression the way the scheme tables do: `X*0.96`. */
export function exprText(node) {
  if (typeof node === 'number') return String(node)
  if (node.const !== undefined) return String(node.const)
  if (node.param !== undefined) return node.param
  if (node.op === 'mul') return node.args.map(exprText).join('*')
  return '?'
}

function piecewise(x, anchors, lo, hi) {
  const points = [...anchors].sort((a, b) => a.value - b.value)
  const clamp = y => Math.min(hi, Math.max(lo, y))
  if (x <= points[0].value) return clamp(points[0].score)
  if (x >= points.at(-1).value) return clamp(points.at(-1).score)
  for (let i = 1; i < points.length; i++) {
    if (x <= points[i].value) {
      const a = points[i - 1], b = points[i]
      return clamp(a.score + (b.score - a.score) * (x - a.value) / (b.value - a.value))
    }
  }
  return Number.NaN
}

/** Templates with an evaluator; test cases of other templates cannot run yet. */
export const EVALUATED = new Set([
  'piecewise_linear', 'range_to_adjust', 'ratio_to_target',
  'daily_breach_penalty', 'per_event_penalty', 'volume_incentive', 'rule_table', 'grade_adjust',
])

/** Score one test case input under its rule. Grade adjustments return a downgrade (1, "to_worst") or null. */
export function score(rule, input) {
  const params = input.params ?? {}
  const x = input.X ?? input.x ?? input.value
  const p = rule.params
  switch (rule.template) {
    case 'ratio_to_target':
      return Math.min(p.cap, x / evalExpr(p.target, params) * p.scale)
    case 'daily_breach_penalty':
      // X is the daily values; a day counts when it is above the threshold.
      return Math.max(p.monthlyCap, x.filter(day => day > p.threshold).length * p.perDay)
    case 'per_event_penalty':
      return Math.max(p.cap, x * p.perEvent)
    case 'volume_incentive':
      return x < p.gate ? 0 : Math.min(p.cap, Math.floor(x / p.step) * p.perStep)
    case 'rule_table': {
      // X.matched indexes the rules of all items in order; matched scores add up when stacking.
      // With itemClamp, each item contributes at most its largest bonus or largest deduction once.
      const flat = p.items.flatMap(item => item.rules.map(r => r.score))
      const owner = p.items.flatMap((item, i) => item.rules.map(() => i))
      const scores = x.matched.map(i => flat[i])
      const total = p.itemClamp
        ? p.items.reduce((sum, item, i) => {
          const own = item.rules.map(r => r.score)
          const raw = x.matched.filter(m => owner[m] === i).reduce((acc, m) => acc + flat[m], 0)
          return sum + Math.min(Math.max(...own), Math.max(Math.min(...own), raw))
        }, 0)
        : p.stack ? scores.reduce((sum, s) => sum + s, 0) : Math.max(0, ...scores)
      return Math.min(p.range[1], Math.max(p.range[0], total))
    }
    case 'grade_adjust':
      return p.bands.find(band => x >= band.min && (band.max === null || x < band.max))?.downgrade ?? null
    default: {
      const anchors = p.anchors.map(a => ({ value: evalExpr(a.value, params), score: a.score }))
      const [lo, hi] = p.range ?? [p.min, p.max]
      return piecewise(x, anchors, lo, hi)
    }
  }
}

/** Whether a computed score matches the expected one: numbers within rounding, other values exactly. */
export function sameScore(got, expected) {
  return typeof expected === 'number' ? typeof got === 'number' && Math.abs(got - expected) < 1e-6 : got === expected
}
