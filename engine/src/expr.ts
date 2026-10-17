// Expression evaluators: target/anchor expressions (params) and metric formula ASTs (refs).
import type { Missing } from './types.ts'

/** Measure and metric ids referenced by a formula AST. */
export function astRefs(node: any): string[] {
  if (node == null || typeof node !== 'object') return []
  if (node.ref !== undefined) return [node.ref]
  return (node.args ?? []).flatMap(astRefs)
}

/** Evaluate an anchor or target expression: a number, `{const}`, `{param}`, or `{op: 'mul'|'add'}`. Unresolved -> NaN. */
export function evalExpr(node: any, params: Record<string, number> = {}): number {
  if (typeof node === 'number') return node
  if (node == null) return Number.NaN
  if (node.const !== undefined) return node.const
  if (node.param !== undefined) return params[node.param] ?? Number.NaN
  if (node.op === 'mul') return node.args.reduce((acc: number, arg: any) => acc * evalExpr(arg, params), 1)
  if (node.op === 'add') return node.args.reduce((acc: number, arg: any) => acc + evalExpr(arg, params), 0)
  return Number.NaN
}

/** Param names an expression needs. */
export function exprParams(node: any): string[] {
  if (node == null || typeof node !== 'object') return []
  if (node.param !== undefined) return [node.param]
  return (node.args ?? []).flatMap(exprParams)
}

/** Write an expression the way the scheme tables do: `X*0.96`. */
export function exprText(node: any): string {
  if (typeof node === 'number') return String(node)
  if (node.const !== undefined) return String(node.const)
  if (node.param !== undefined) return node.param
  if (node.op === 'mul') return node.args.map(exprText).join('*')
  return '?'
}

export interface Evaluated { value: number | null; missing?: Missing }

/** Result of an operation that must be finite; NaN/Infinity never escape. */
function finite(value: number, what: string): Evaluated {
  return Number.isFinite(value) ? { value } : { value: null, missing: { kind: 'divide-by-zero', detail: `${what}：结果不是有限数` } }
}

/**
 * Evaluate a metric formula AST. `lookup` resolves a ref (measure or metric id) to a value or its missing reason.
 * The first missing operand propagates; division by zero gives `divide-by-zero`.
 */
export function evalAst(node: any, lookup: (ref: string) => Evaluated): Evaluated {
  if (node == null) return { value: null, missing: { kind: 'no-evaluator', detail: '指标没有可执行的公式' } }
  if (node.ref !== undefined) return lookup(node.ref)
  if (node.const !== undefined) return { value: node.const }
  const args: number[] = []
  for (const arg of node.args ?? []) {
    const r = evalAst(arg, lookup)
    if (r.value === null) return r
    args.push(r.value)
  }
  switch (node.op) {
    case 'add': return finite(args.reduce((a, b) => a + b, 0), '加法')
    case 'sub': return finite(args.slice(1).reduce((a, b) => a - b, args[0]), '减法')
    case 'mul': return finite(args.reduce((a, b) => a * b, 1), '乘法')
    case 'min': return finite(Math.min(...args), '取小')
    case 'div': {
      let acc = args[0]
      for (const d of args.slice(1)) {
        if (d === 0) return { value: null, missing: { kind: 'divide-by-zero', detail: '分母为 0' } }
        acc /= d
      }
      return finite(acc, '除法')
    }
    default: return { value: null, missing: { kind: 'no-evaluator', detail: `未知运算 ${node.op}` } }
  }
}
