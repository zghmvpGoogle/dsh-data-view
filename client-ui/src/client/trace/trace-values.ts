/** How the 计算过程 panel writes a value (ui-guidelines 4.11, §7: decisions live in view-model functions with tests). */
import { formatPlain, formatScore } from '@dsa/fixtures'
import type { TraceNode } from '../remote.ts'

/** A trace value for people: scores and totals with a unit, small numbers rounded, ratios as they are stored. */
export function show(node: Pick<TraceNode, 'kind' | 'value'>): string {
  const v = node.value
  if (v === null || v === undefined) return '—'
  if (typeof v === 'number') {
    // ui-guidelines 4.11: scores one decimal (106.0 分, not 106 分); other values at most 4 decimals, grouped
    return node.kind === 'score' || node.kind === 'total' ? `${formatScore(v)} 分` : formatPlain(v, 4)
  }
  return typeof v === 'string' ? v : JSON.stringify(v)
}

export const showInput = (value: unknown): string => (value === null || value === undefined ? '—' : typeof value === 'number' ? formatPlain(value, 4) : typeof value === 'string' ? value : JSON.stringify(value))

/** Kind words of trace nodes. */
export const TRACE_KIND: Readonly<Record<string, string>> = { measure: '度量', metric: '指标', score: '得分', override: '覆盖规则', total: '总分', grade: '评级', payout: '奖惩', unknown: '未知' }

/** A node's name: the library object's name, else its kind word. */
export function objectLabel(names: Readonly<Record<string, string>>, object: string, kind: string): string {
  const named = names[object]
  if (named && named !== object) return named
  return TRACE_KIND[kind] ?? '步骤'
}

/**
 * Names of a node's sub-steps. A step whose object name says nothing new (the same as its parent's or a sibling's: the
 * weighted sum and the adjustment of a total are both the 总分 object) takes the name its parent gave that input
 * (权重项得分, 调分).
 */
export function stepLabels(parent: Pick<TraceNode, 'object' | 'kind' | 'inputs' | 'children'>, names: Readonly<Record<string, string>>): Map<string, string> {
  const own = objectLabel(names, parent.object, parent.kind)
  const base = parent.children.map(child => objectLabel(names, child.object, child.kind))
  const labels = new Map<string, string>()
  parent.children.forEach((child, at) => {
    const label = base[at]!
    const vague = label === own || base.filter(other => other === label).length > 1
    const given = vague ? parent.inputs.find(input => input.from === child.id)?.name : undefined
    labels.set(child.id, given || label)
  })
  return labels
}

/** The deepest reason down the chain of missing sub-steps (first missing child at each level). */
function missingChain(node: Pick<TraceNode, 'missing' | 'children'>): string[] {
  const chain: string[] = []
  let at: Pick<TraceNode, 'missing' | 'children'> | undefined = node
  while (at?.missing) {
    chain.push(at.missing.detail)
    at = at.children.find(child => child.missing)
  }
  return chain
}

/**
 * The 无法计算 line of a node, with the cause when the node's own words do not give it (a grade says only 无法评级;
 * its total says which item and measure is missing). The cause is the highest sub-step whose words contain the
 * deepest reason, so the item's name is kept when a step gives it.
 * @returns the line, or null when the node was computed.
 */
export function missingLine(node: Pick<TraceNode, 'missing' | 'children'>): string | null {
  if (!node.missing) return null
  const chain = missingChain(node)
  const own = chain[0]!
  const root = chain.at(-1)!
  if (chain.length === 1 || own.includes(root)) return `无法计算：${own}`
  const cause = chain.slice(1).find(detail => detail.includes(root)) ?? root
  return `无法计算：${own}。原因：${cause}`
}
