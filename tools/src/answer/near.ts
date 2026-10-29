// Closest names for a reference that does not exist ("你是不是要 tb_…·总分？"), so the model corrects the reference
// instead of probing. Containment first, then edit distance relative to length.

function distance(a: string, b: string): number {
  const x = [...a], y = [...b]
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j)
  for (let i = 1; i <= x.length; i++) {
    const cur = [i]
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[y.length]!
}

/** Up to `limit` candidates close to `wanted`, best first; none when nothing is close. */
export function nearest(wanted: string, candidates: readonly string[], limit = 3): string[] {
  const w = wanted.replace(/\s+/g, '').toLowerCase()
  if (!w) return []
  const scored = [...new Set(candidates)].map(c => {
    const k = c.replace(/\s+/g, '').toLowerCase()
    const contains = k.includes(w) || w.includes(k)
    const d = distance(w, k) / Math.max([...w].length, [...k].length, 1)
    return { c, score: contains ? d - 1 : d }
  })
  return scored.filter(s => s.score <= 0.6).sort((a, b) => a.score - b.score).slice(0, limit).map(s => s.c)
}
