/**
 * How many numbers a rerun changed (docs/board-redesign-plan.md §3.4): every tagged number of the meta, by where it
 * sits (table row and column, slot, fact), compared with the same place in the snapshot. Run and trace ids differ
 * between runs and are not compared; a place only one side has counts as a change.
 */

const isTagged = (value: unknown): value is { v: number } => typeof value === 'object' && value !== null && typeof (value as { v?: unknown }).v === 'number' && 'text' in (value as object)

/** Path → tagged number object for every tagged number below `value`. */
function taggedOf(value: unknown, path = '', out = new Map<string, { v: number }>()): Map<string, { v: number }> {
  if (isTagged(value)) {
    out.set(path, value)
    return out
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => { taggedOf(item, `${path}[${index}]`, out) })
    return out
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'traces' || key === 'resultRef') continue
      taggedOf(item, path ? `${path}.${key}` : key, out)
    }
  }
  return out
}

/** Path → number for every tagged number below `value`. */
export function numbersOf(value: unknown): Map<string, number> {
  return new Map([...taggedOf(value)].map(([path, tagged]) => [path, tagged.v]))
}

/**
 * The tagged numbers of a rerun that differ from the snapshot, as the objects the rerun's meta holds (the views draw
 * those same objects, so a cell can look itself up), each with its number in the snapshot (undefined when new).
 */
export function changedValues(before: unknown, after: unknown): Map<object, number | undefined> {
  const a = numbersOf(before)
  const out = new Map<object, number | undefined>()
  for (const [path, tagged] of taggedOf(after)) {
    const old = a.get(path)
    if (old === undefined || Math.abs(old - tagged.v) > 1e-9) out.set(tagged, old)
  }
  return out
}

/** Paths whose number differs (beyond 1e-9) or exists on one side only. */
export function changedPaths(before: unknown, after: unknown): string[] {
  const a = numbersOf(before), b = numbersOf(after)
  const out: string[] = []
  for (const [path, v] of b) {
    const old = a.get(path)
    if (old === undefined || Math.abs(old - v) > 1e-9) out.push(path)
  }
  for (const path of a.keys()) if (!b.has(path)) out.push(path)
  return out
}

/** How many numbers changed between a snapshot and its rerun. */
export function diffNumbers(before: unknown, after: unknown): number {
  return changedPaths(before, after).length
}
