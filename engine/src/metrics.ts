// B2: measures -> metrics by formula AST. Metrics may reference metrics (topological order, cycle detection).
import { decisionKeysOf, dependencyIds, tid } from './decisions.ts'
import { astRefs, evalAst } from './expr.ts'
import type { Evaluated } from './expr.ts'
import type { Computed, LibraryDoc, Missing, StationInput, Trace, TraceSink } from './types.ts'

export interface MetricOptions {
  /** Per-metric replacement of measure values (must-day factor, low achievement, new-station 7 days). */
  overlay?: Record<string, Record<string, number>>
  /** Override ids behind each overlay, recorded on the metric trace. */
  overlayBy?: Record<string, string[]>
}

const noMissing = (kind: Missing['kind'], detail: string): Evaluated => ({ value: null, missing: { kind, detail } })

/** Metric ids with dependencies first; metrics in a cycle are returned in `cyclic` and not in `order`. */
export function topoOrder(lib: LibraryDoc): { order: string[]; cyclic: string[] } {
  const byId = new Map<string, any>(lib.metrics.map(m => [m.id, m]))
  const order: string[] = []
  const cyclic = new Set<string>()
  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (id: string, stack: string[]): boolean => {
    if (!byId.has(id)) return true
    if (state.get(id) === 'done') return !cyclic.has(id)
    if (state.get(id) === 'visiting') {
      for (const s of stack.slice(stack.indexOf(id))) cyclic.add(s)
      return false
    }
    state.set(id, 'visiting')
    const m = byId.get(id)
    let ok = true
    for (const dep of new Set([...astRefs(m.formula?.ast), ...(m.dependencies ?? [])])) {
      if (!visit(dep as string, [...stack, id])) ok = false
    }
    state.set(id, 'done')
    if (!ok) cyclic.add(id)
    if (!cyclic.has(id)) order.push(id)
    return ok
  }
  for (const m of lib.metrics) visit(m.id, [])
  return { order, cyclic: [...cyclic] }
}

const isImprovement = (m: any) => !m.formula?.ast && m.timeScope === '本月对比上月' && (m.dependencies ?? []).length === 1

interface MetricPlan { byId: Map<string, any>; names: Map<string, string>; order: string[]; cyclic: string[] }
const plans = new WeakMap<LibraryDoc, MetricPlan>()

/** Lookups and evaluation order of a library's metrics, cached per library object (evalMetrics runs once per station-day). */
function metricPlan(lib: LibraryDoc): MetricPlan {
  let plan = plans.get(lib)
  if (!plan) {
    plan = { byId: new Map(lib.metrics.map(m => [m.id, m])), names: new Map([...lib.measures, ...lib.metrics].map(o => [o.id, o.name])), ...topoOrder(lib) }
    plans.set(lib, plan)
  }
  return plan
}

/** Drop the cached plan so in-place edits to the library's metrics are seen; called once per station. */
export function refreshMetricPlan(lib: LibraryDoc): void { plans.delete(lib) }

/** Evaluate every metric from a bag of measure values. Pure: no trace. Improvement metrics read `previous`. */
export function evalMetrics(lib: LibraryDoc, measures: Record<string, number | null | undefined>, opts: MetricOptions = {}, previous?: Record<string, number | null | undefined>): Record<string, Evaluated> {
  const { byId, names, order, cyclic } = metricPlan(lib)
  const out: Record<string, Evaluated> = {}
  for (const id of cyclic) out[id] = noMissing('no-evaluator', '指标公式循环依赖')
  let prev: Record<string, Evaluated> | null = null
  for (const id of order) {
    const m = byId.get(id)
    if (isImprovement(m)) {
      const dep = m.dependencies[0]
      if (!previous) { out[id] = noMissing('missing-measure', '缺少上月数据'); continue }
      prev ??= evalMetrics(lib, previous, {})
      const cur = out[dep], old = prev[dep]
      if (cur?.value == null) { out[id] = cur ?? noMissing('missing-measure', `缺少 ${dep}`); continue }
      if (old?.value == null) { out[id] = noMissing('missing-measure', `上月 ${names.get(dep) ?? dep} 不可用`); continue }
      if (old.value === 0) { out[id] = noMissing('divide-by-zero', `上月 ${names.get(dep) ?? dep} 为 0`); continue }
      out[id] = { value: (cur.value - old.value) / old.value }
      continue
    }
    if (!m.formula?.ast) { out[id] = noMissing('no-evaluator', `${m.name}没有单一公式，由计分规则按规则表计算`); continue }
    out[id] = evalAst(m.formula.ast, ref => {
      if (byId.has(ref)) return out[ref] ?? noMissing('no-evaluator', `${ref} 不可计算`)
      const v = opts.overlay?.[id]?.[ref] ?? measures[ref]
      return v == null || !Number.isFinite(v) ? noMissing('missing-measure', `缺少度量「${names.get(ref) ?? ref}」`) : { value: v }
    })
  }
  return out
}

/** Compute all metrics of a station and add a trace per metric (and per referenced measure). */
export function computeMetrics(lib: LibraryDoc, station: StationInput, sink: TraceSink, opts: MetricOptions = {}): Record<string, Computed> {
  const values = evalMetrics(lib, station.measures, opts, station.previous?.measures)
  const names = new Map<string, string>([...lib.measures, ...lib.metrics].map(o => [o.id, o.name]))
  const measureIds = new Set(lib.measures.map(m => m.id))
  const result: Record<string, Computed> = {}
  const measureTrace = (id: string): string => {
    const tracePath = tid(station.id, 'measure', id)
    if (!sink.get(tracePath)) {
      const v = station.measures[id]
      const trace: Trace = {
        id: tracePath, kind: 'measure', object: id, inputs: [], rule: `输入度量「${names.get(id) ?? id}」`,
        overrides: [], decisionKeys: decisionKeysOf(lib, [id]), value: v ?? null,
        ...(v == null ? { missing: { kind: 'missing-measure', detail: `缺少度量「${names.get(id) ?? id}」` } as Missing } : {}),
      }
      sink.add(trace)
    }
    return tracePath
  }
  for (const m of lib.metrics) {
    const r = values[m.id] ?? noMissing('no-evaluator', '未计算')
    const path = tid(station.id, 'metric', m.id)
    const overlay = opts.overlay?.[m.id] ?? {}
    const refs = [...new Set<string>(m.formula?.ast ? astRefs(m.formula.ast) : m.dependencies ?? [])]
    const inputs: Trace['inputs'] = refs.map(ref => measureIds.has(ref)
      ? { name: names.get(ref) ?? ref, value: overlay[ref] ?? station.measures[ref] ?? null, from: measureTrace(ref) }
      : { name: names.get(ref) ?? ref, value: values[ref]?.value ?? null, from: tid(station.id, 'metric', ref) })
    if (isImprovement(m) && station.previous?.measures) inputs.push({ name: `上月${names.get(m.dependencies[0]) ?? m.dependencies[0]}`, value: evalMetrics(lib, station.previous.measures)[m.dependencies[0]]?.value ?? null })
    const overrides = opts.overlayBy?.[m.id] ?? []
    const trace: Trace = {
      id: path, kind: 'metric', object: m.id, inputs,
      rule: `${m.name} = ${m.formula?.display ?? m.definition}`,
      overrides: [...overrides], decisionKeys: decisionKeysOf(lib, [...dependencyIds(lib, m.id), ...overrides]),
      value: r.value, ...(r.missing ? { missing: r.missing } : {}),
    }
    sink.add(trace)
    result[m.id] = { value: r.value, ...(r.missing ? { missing: r.missing } : {}), trace: path }
  }
  return result
}
