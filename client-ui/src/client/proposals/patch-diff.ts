/** Patch-op differences between a decision's current patches and the proposed ones. */

/** One patch op as the decision table stores it. */
export interface PatchOp {
  op?: string
  target?: string
  path?: string
  kind?: string
  value?: unknown
  from?: { target?: string; path?: string }
}

/** One line of the diff. */
export interface PatchDiffRow {
  /** Where the op lands: `target.path`, or the new object's id. */
  slot: string
  change: 'changed' | 'added' | 'removed'
  op: string
  before?: unknown
  after?: unknown
}

const slotOf = (p: PatchOp): string => (p.op === 'addObject' ? `新增 ${(p.value as { id?: string } | undefined)?.id ?? p.kind ?? '对象'}` : `${p.target ?? '?'}.${p.path ?? '?'}`)
const keyOf = (p: PatchOp): string => (p.op === 'addObject' ? `addObject:${(p.value as { id?: string } | undefined)?.id}` : `${p.target}:${p.path}`)
const valueOf = (p: PatchOp): unknown => (p.op === 'copy' ? p.from : p.value)

/**
 * Compare the proposed patch ops with the current ones. Ops equal on both sides are left out.
 * @param before - the decision's current patches.
 * @param after - the patches the proposal would leave.
 * @returns changed, added and removed ops, in the order of the proposed list.
 */
export function patchDiff(before: readonly unknown[] | undefined, after: readonly unknown[] | undefined): PatchDiffRow[] {
  const old = new Map((before ?? []).map(p => [keyOf(p as PatchOp), p as PatchOp]))
  const rows: PatchDiffRow[] = []
  const seen = new Set<string>()
  for (const raw of after ?? []) {
    const p = raw as PatchOp
    const key = keyOf(p)
    seen.add(key)
    const prior = old.get(key)
    if (!prior) rows.push({ slot: slotOf(p), change: 'added', op: p.op ?? '?', after: valueOf(p) })
    else if (JSON.stringify(prior) !== JSON.stringify(p)) rows.push({ slot: slotOf(p), change: 'changed', op: p.op ?? '?', before: valueOf(prior), after: valueOf(p) })
  }
  for (const [key, p] of old) if (!seen.has(key)) rows.push({ slot: slotOf(p), change: 'removed', op: p.op ?? '?', before: valueOf(p) })
  return rows
}

/** Compact one-line text of a patch value: strings as they are, trees and lists as JSON. */
export function showValue(value: unknown, max = 220): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? ''
  return text.length > max ? `${text.slice(0, max)}…` : text
}
