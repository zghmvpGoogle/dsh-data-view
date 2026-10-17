// Trace sink, stable trace ids, decision-key lookup and the explain tree used by the UI trace panel.

import type { LibraryDoc, Trace, TraceSink } from './types.ts'

/** Stable trace id: `<stationId>/<kind>/<objectId>`; city-level traces use `city` as station. */
export function traceId(stationId: string | null | undefined, kind: Trace['kind'], objectId: string): string {
  return `${stationId ?? 'city'}/${kind}/${objectId}`
}

/** In-memory sink; adding an existing id replaces it (a later step recomputes the same number). */
export function createTraceSink(): TraceSink {
  const map: Record<string, Trace> = {}
  return {
    add(trace) {
      map[trace.id] = trace
      return trace.id
    },
    get(id) {
      return map[id]
    },
    all() {
      return map
    },
  }
}

/** decisionKey of every resolved validation issue whose refs include any of the object ids (sorted, unique). */
export function decisionKeysFor(lib: LibraryDoc, objectIds: string[]): string[] {
  const wanted = new Set(objectIds)
  const keys = new Set<string>()
  for (const issue of lib.validationIssues ?? []) {
    const key = issue?.resolution?.decisionKey
    if (!key || !Array.isArray(issue.refs)) continue
    if (issue.refs.some((ref: string) => wanted.has(ref))) keys.add(key)
  }
  return [...keys].sort()
}

/** One node of the explain tree: the trace itself plus the traces its inputs came from. */
export interface ExplainNode {
  id: string
  kind: Trace['kind'] | 'unknown'
  object: string
  /** Rule applied (Chinese). */
  rule: string
  inputs: Trace['inputs']
  overrides: string[]
  decisionKeys: string[]
  value: unknown
  missing?: Trace['missing']
  /** Input traces, in input order; a cycle or a repeated id shows up as a leaf with `repeated: true`. */
  children: ExplainNode[]
  repeated?: boolean
}

/**
 * Chain for one trace id: inputs (children, recursively) -> rule -> overrides -> result.
 * Unknown ids give a leaf with kind 'unknown'. Returns null when the root id does not exist.
 */
export function explain(traces: Record<string, Trace> | TraceSink, id: string): ExplainNode | null {
  const lookup = (key: string): Trace | undefined => (typeof (traces as TraceSink).get === 'function' && typeof (traces as TraceSink).all === 'function'
    ? (traces as TraceSink).get(key)
    : (traces as Record<string, Trace>)[key])
  if (!lookup(id)) return null
  const onPath = new Set<string>()
  const build = (key: string): ExplainNode => {
    const t = lookup(key)
    if (!t) return { id: key, kind: 'unknown', object: '', rule: '', inputs: [], overrides: [], decisionKeys: [], value: undefined, children: [] }
    if (onPath.has(key)) return { id: key, kind: t.kind, object: t.object, rule: t.rule, inputs: [], overrides: [], decisionKeys: [], value: t.value, children: [], repeated: true }
    onPath.add(key)
    const children = t.inputs.filter(input => input.from).map(input => build(input.from as string))
    onPath.delete(key)
    return {
      id: t.id, kind: t.kind, object: t.object, rule: t.rule, inputs: t.inputs,
      overrides: t.overrides, decisionKeys: t.decisionKeys, value: t.value, missing: t.missing, children,
    }
  }
  return build(id)
}

/** All decision keys a node and its descendants rely on. */
export function collectDecisionKeys(node: ExplainNode): string[] {
  const keys = new Set<string>(node.decisionKeys)
  for (const child of node.children) for (const k of collectDecisionKeys(child)) keys.add(k)
  return [...keys].sort()
}
