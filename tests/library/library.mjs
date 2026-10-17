// Load the metric libraries next to the scheme trees they were extracted from, and
// evaluate the scoring templates that have an executable form.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadTree, PERIOD, ROOT, schemeFacts } from './scheme.mjs'

/** Every library of the period with its scheme tree and the facts read from that tree. */
export function libraries(period = PERIOD) {
  const index = JSON.parse(readFileSync(join(ROOT, 'data/library/index.json'), 'utf8'))
  return index.filter(entry => entry.period === period).map(entry => {
    const city = entry.dir.split('/').at(-1)
    const library = JSON.parse(readFileSync(join(ROOT, 'data/library', entry.dir, 'library.json'), 'utf8'))
    const tree = loadTree(city, period)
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
export const EVALUATED = new Set(['piecewise_linear', 'range_to_adjust', 'ratio_to_target'])

/** Score one test case input under its rule. */
export function score(rule, input) {
  const params = input.params ?? {}
  const x = input.X ?? input.x ?? input.value
  if (rule.template === 'ratio_to_target') return Math.min(rule.params.cap, x / evalExpr(rule.params.target, params) * rule.params.scale)
  const anchors = rule.params.anchors.map(a => ({ value: evalExpr(a.value, params), score: a.score }))
  const [lo, hi] = rule.params.range ?? [rule.params.min, rule.params.max]
  return piecewise(x, anchors, lo, hi)
}
