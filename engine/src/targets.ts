// Target and rule-parameter resolution: constant targets (by group), issued params per station.
import { exprParams } from './expr.ts'
import type { LibraryDoc, StationInput } from './types.ts'

/** Targets of a metric that apply to the station's group; a group-specific target beats an ungrouped one for the same tier. */
export function stationTargets(lib: LibraryDoc, station: StationInput, metricId: string): any[] {
  const best = new Map<string, any>()
  for (const t of lib.targets) {
    if (t.metric !== metricId) continue
    const entries = Object.entries(t.group ?? {})
    if (!entries.every(([k, v]) => station.group?.[k] === v)) continue
    // improvement tiers repeat (10%, 5%): key on value too
    const key = `${t.tier}${t.tier === 'improvement' ? `:${t.value}` : ''}`
    const old = best.get(key)
    if (!old || entries.length > Object.keys(old.group ?? {}).length) best.set(key, t)
  }
  return [...best.values()]
}

/** Constant target value of a metric tier for the station, or null with why not. */
export function tierValue(lib: LibraryDoc, station: StationInput, metricId: string, tier: number | string): { value: number | null; target?: any; reason?: string } {
  const t = stationTargets(lib, station, metricId).find(x => x.tier === tier && x.valueKind === 'constant')
  if (t) return { value: t.value, target: t }
  const grouped = lib.targets.some(x => x.metric === metricId && x.tier === tier && x.group)
  return { value: null, reason: grouped ? `站点缺少分组「${Object.keys(lib.targets.find(x => x.metric === metricId && x.tier === tier && x.group)!.group).join('、')}」或无匹配目标` : `没有 ${tier} 档的常量目标` }
}

export interface ResolvedParams {
  params: Record<string, number>
  /** Where each param came from: 'issued' or the target id. */
  sources: Record<string, string>
  /** Params the rule needs but neither issued nor a constant target could supply. */
  lacking: string[]
  targetIds: string[]
}

/**
 * Params for a rule: issued ones (`params['*']` then `params[ruleId]`) win; the rest are bound from constant targets of
 * the rule's metric by tier (the anchor's score is its tier; a ratio target is the 100 tier).
 */
export function resolveRuleParams(lib: LibraryDoc, station: StationInput, rule: any): ResolvedParams {
  const issued = { ...(station.params?.['*'] ?? {}), ...(station.params?.[rule.id] ?? {}) }
  const params: Record<string, number> = {}
  const sources: Record<string, string> = {}
  const targetIds: string[] = []
  for (const [k, v] of Object.entries(issued)) if (Number.isFinite(v)) { params[k] = v as number; sources[k] = 'issued' }
  const p = rule.params ?? {}
  const wanted: Array<{ name: string; tier: number }> = []
  for (const a of p.anchors ?? []) if (a.value?.param !== undefined) wanted.push({ name: a.value.param, tier: a.score })
  if (p.target?.param !== undefined) wanted.push({ name: p.target.param, tier: 100 })
  for (const { name, tier } of wanted) {
    if (name in params) continue
    const found = tierValue(lib, station, rule.metric, tier)
    if (found.value !== null) { params[name] = found.value; sources[name] = found.target.id; targetIds.push(found.target.id) }
  }
  const need = new Set<string>()
  for (const a of p.anchors ?? []) for (const n of exprParams(a.value)) need.add(n)
  for (const n of exprParams(p.target)) need.add(n)
  return { params, sources, lacking: [...need].filter(n => !(n in params)), targetIds: [...new Set(targetIds)] }
}
