// decisionKey lookup: provisional decisions a number relies on, from resolved validationIssues refs.
import { astRefs } from './expr.ts'
import type { LibraryDoc, Trace } from './types.ts'

const cache = new WeakMap<object, Map<string, Set<string>>>()

function index(lib: LibraryDoc): Map<string, Set<string>> {
  let map = cache.get(lib)
  if (map) return map
  map = new Map()
  for (const issue of lib.validationIssues ?? []) {
    const key = issue?.resolution?.decisionKey
    if (!key || !Array.isArray(issue.refs)) continue
    for (const ref of issue.refs) {
      if (!map.has(ref)) map.set(ref, new Set())
      map.get(ref)!.add(key)
    }
  }
  cache.set(lib, map)
  return map
}

/** decisionKey of every resolved issue whose refs include any of the ids (sorted, unique). */
export function decisionKeysOf(lib: LibraryDoc, ids: Iterable<string>): string[] {
  const map = index(lib)
  const keys = new Set<string>()
  for (const id of ids) for (const key of map.get(id) ?? []) keys.add(key)
  return [...keys].sort()
}

/** A metric plus every metric and measure its formula (transitively) depends on. */
export function dependencyIds(lib: LibraryDoc, metricId: string): string[] {
  const byId = new Map<string, any>(lib.metrics.map(m => [m.id, m]))
  const seen = new Set<string>()
  const walk = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    const m = byId.get(id)
    if (!m) return
    for (const dep of [...astRefs(m.formula?.ast), ...(m.dependencies ?? [])]) walk(dep)
  }
  walk(metricId)
  return [...seen]
}

/** Trace id `<station>/<kind>/<object>`, the shape the trace store expects. */
export function tid(station: string, kind: Trace['kind'], object: string): string {
  return `${station}/${kind}/${object}`
}
