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
