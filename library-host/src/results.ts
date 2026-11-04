// Turn a stored engine run into the assessment table: one row per station, one column per weight/adjust rule.
// Numbers come only from result.scores / grades / payout / traces / skipped. No second engine run.
import type { LibraryDoc, ResultItem, ResultRule, ResultStation, RunRecord, RunResults } from './types.ts'

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null)

function groupOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) if (typeof item === 'string') out[key] = item
  return out
}

function unique(lines: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/** True when the stored input says the warehouse is synthetic. Sample runs are not synthetic warehouses. */
export function runSynthetic(run: RunRecord): boolean {
  const facts = run.input?.facts
  const note = typeof facts?.note === 'string' ? facts.note : ''
  const source = typeof facts?.source === 'string' ? facts.source : ''
  return /合成/.test(note) || /合成/.test(source)
}

function rulesOf(doc: LibraryDoc | null, scores: any[]): ResultRule[] {
  const fromDoc = (doc?.scoringRules ?? []).filter((rule: any) => rule && (rule.category === 'weight' || rule.category === 'adjust'))
  const ordered = fromDoc.length
    ? [...fromDoc.filter((rule: any) => rule.category === 'weight'), ...fromDoc.filter((rule: any) => rule.category === 'adjust')]
    : [...(scores[0]?.items ?? []).filter((item: any) => item?.category === 'weight' || item?.category === 'adjust')]
      .sort((a: any, b: any) => Number(a.category !== 'weight') - Number(b.category !== 'weight'))
  return ordered.map((rule: any): ResultRule => {
    const kind = rule.category === 'weight' || rule.kind === 'weight' ? 'weight' : 'adjust'
    const weight = kind === 'weight' ? num(rule.weight) : null
    const metric = (doc?.metrics ?? []).find((m: any) => m?.id === rule.metric)
    const unit = typeof metric?.unit === 'string' ? metric.unit : null
    return { id: String(rule.id ?? rule.rule), name: String(rule.item ?? rule.name ?? rule.id ?? rule.rule), kind, weight, unit }
  }).filter(rule => rule.id)
}

function nameOf(doc: LibraryDoc | null, id: string): string {
  if (!doc) return id
  for (const list of [doc.overrides, doc.scoringRules, doc.metrics, doc.gradeRules, doc.payoutRules]) {
    const found = (list ?? []).find((object: any) => object?.id === id)
    if (found) return String(found.name ?? found.item ?? id)
  }
  return id
}

function itemCell(item: any, kind: 'weight' | 'adjust'): ResultItem {
  const score = num(item?.score?.value)
  const metric = num(item?.metric?.value)
  const trace = text(item?.score?.trace) ?? text(item?.metric?.trace)
  const detail = text(item?.score?.missing?.detail) ?? text(item?.metric?.missing?.detail)
  const missing = score !== null ? null : detail ?? (kind === 'weight' ? '未计分' : null)
  // not-assessed (新站免考, 非试点) is an exemption, not a data gap
  const exempt = score === null && (item?.score?.missing?.kind ?? item?.metric?.missing?.kind) === 'not-assessed'
  return { score, metric, trace, missing, exempt }
}

interface StationSeed { id: string; name: string; group: Record<string, string> }

function seedsOf(run: RunRecord, scores: any[]): StationSeed[] {
  const input = run.input?.stations
  const seeds: StationSeed[] = Array.isArray(input)
    ? input.flatMap((station: any): StationSeed[] => {
      const id = typeof station?.id === 'string' ? station.id : ''
      if (!id) return []
      const named = typeof station.name === 'string' && station.name ? station.name : run.stationNames[id] ?? id
      return [{ id, name: named, group: groupOf(station.group) }]
    })
    : []
  if (!seeds.length) {
    for (const id of Object.keys(run.stationNames)) seeds.push({ id, name: run.stationNames[id] ?? id, group: {} })
  }
  const seen = new Set(seeds.map(seed => seed.id))
  for (const score of scores) {
    const id = typeof score?.station === 'string' ? score.station : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    seeds.push({ id, name: run.stationNames[id] ?? id, group: {} })
  }
  return seeds
}

function notesOf(id: string, score: any, grade: any, traces: Record<string, any>, doc: LibraryDoc | null, skipped: { object: string; reason: string }[], excluded: string | null): string[] {
  const lines: string[] = []
  if (excluded) lines.push(excluded)
  const applied: string[] = Array.isArray(score?.appliedOverrides) ? score.appliedOverrides : []
  for (const overrideId of applied) {
    const rule = text(traces[`${id}/override/${overrideId}`]?.rule)
    lines.push(rule ?? `覆盖规则「${nameOf(doc, overrideId)}」已触发`)
  }
  for (const item of score?.items ?? []) {
    const detail = text(item?.score?.missing?.detail) ?? text(item?.metric?.missing?.detail)
    if (!detail) continue
    if (item.category !== 'weight' && item.assessed !== true) continue
    lines.push(`${item.item ?? item.rule}：${detail}`)
  }
  for (const skip of score?.skipped ?? []) if (text(skip?.reason)) lines.push(String(skip.reason))
  for (const skip of skipped) {
    if (skip.object === id || skip.object.startsWith(`${id}/`)) lines.push(skip.reason)
  }
  for (const adjust of score?.gradeAdjust ?? []) {
    const name = nameOf(doc, String(adjust?.rule ?? ''))
    lines.push(adjust?.steps === 'to_worst' ? `${name}：直接调至最低评级` : `${name}：下调一级`)
  }
  const gradeName = text(grade?.grade)
  const base = text(grade?.baseGrade)
  if (gradeName && base && gradeName !== base) lines.push(`评级由「${base}」调整为「${gradeName}」`)
  const totalMissing = text(score?.total?.missing?.detail)
  if (num(score?.total?.value) === null && totalMissing) lines.push(`总分：${totalMissing}`)
  return unique(lines)
}

/**
 * Whether a run is incomplete (docs/foundation-plan.md F2.3): measures the fetch had no mapping for, and items
 * (weight and adjust: a missing adjust item leaves every total empty too) that no station could be scored on (every
 * non-exempt cell empty). Null when neither.
 */
export function partialOf(run: Pick<RunRecord, 'unmapped'>, doc: LibraryDoc | null, rules: ResultRule[], stations: ResultStation[]): RunResults['partial'] {
  const unmapped = run.unmapped?.length ?? 0
  const items = stations.length === 0 ? 0 : rules.filter(rule =>
    stations.every(station => station.items[rule.id]?.exempt || station.items[rule.id]?.score === null)
    && stations.some(station => !station.items[rule.id]?.exempt)).length
  if (unmapped === 0 && items === 0) return null
  const measures = Array.isArray(doc?.measures) ? doc!.measures.length : unmapped
  return { unmapped, measures, items }
}

/** Assemble the table view of one stored run. `doc` supplies column order and override names; null still returns rows. */
export function assembleResults(run: RunRecord, doc: LibraryDoc | null): RunResults {
  const result = run.result ?? {}
  const scores: any[] = Array.isArray(result.scores) ? result.scores : []
  const grades: any[] = Array.isArray(result.grades) ? result.grades : []
  const payouts: any[] = Array.isArray(result.payout?.stations) ? result.payout.stations : []
  const traces: Record<string, any> = result.traces && typeof result.traces === 'object' ? result.traces : {}
  const skipped = (Array.isArray(result.skipped) ? result.skipped : [])
    .flatMap((item: any): { object: string; reason: string }[] => {
      const object = typeof item?.object === 'string' ? item.object : ''
      const reason = typeof item?.reason === 'string' ? item.reason : ''
      return object && reason ? [{ object, reason }] : []
    })
  const excluded = new Map<string, string>()
  for (const item of result.excluded ?? []) {
    if (typeof item?.station === 'string' && typeof item.reason === 'string') excluded.set(item.station, item.reason)
  }
  const rules = rulesOf(doc, scores)
  const scoreOf = new Map<string, any>(scores.map(score => [String(score.station), score]))
  const gradeOf = new Map<string, any>(grades.map(grade => [String(grade.station), grade]))
  const payoutOf = new Map<string, any>(payouts.map(payout => [String(payout.station), payout]))
  const stations: ResultStation[] = seedsOf(run, scores).map(seed => {
    const score = scoreOf.get(seed.id)
    const grade = gradeOf.get(seed.id)
    const payout = payoutOf.get(seed.id)
    const byRule = new Map<string, any>((score?.items ?? []).map((item: any) => [String(item.rule), item]))
    const items: Record<string, ResultItem> = {}
    for (const rule of rules) items[rule.id] = itemCell(byRule.get(rule.id), rule.kind)
    const region = text(grade?.region) ?? text(seed.group['排名区域'])
    return {
      id: seed.id,
      name: seed.name,
      group: seed.group,
      total: num(score?.total?.value),
      totalTrace: text(score?.total?.trace) ?? text(score?.trace),
      grade: text(grade?.grade),
      baseGrade: text(grade?.baseGrade),
      gradeTrace: text(grade?.trace),
      region,
      rank: null,
      bonus: num(payout?.bonus) ?? 0,
      penalty: num(payout?.penalty) ?? 0,
      paid: Boolean(payout),
      excluded: excluded.get(seed.id) ?? null,
      payoutTrace: text(payout?.trace),
      items,
      notes: notesOf(seed.id, score, grade, traces, doc, skipped, excluded.get(seed.id) ?? null),
    }
  })
  // rank: the place by total within the ranking region (the engine's rankPosition is a percentile, not a place)
  const byRegion = new Map<string, ResultStation[]>()
  for (const station of stations) {
    if (station.total === null) continue
    const key = station.region ?? ''
    byRegion.set(key, [...(byRegion.get(key) ?? []), station])
  }
  for (const list of byRegion.values()) {
    list.sort((a, b) => (b.total ?? 0) - (a.total ?? 0))
    list.forEach((station, i) => { station.rank = i > 0 && list[i - 1]!.total === station.total ? list[i - 1]!.rank : i + 1 })
  }
  const gradeCounts: Record<string, number> = {}
  let graded = 0
  let missing = 0
  for (const station of stations) {
    if (station.grade) {
      graded++
      gradeCounts[station.grade] = (gradeCounts[station.grade] ?? 0) + 1
    }
    const weightMissing = rules.some(rule => rule.kind === 'weight' && station.items[rule.id]?.score === null && !station.items[rule.id]?.exempt)
    if (station.total === null || weightMissing) missing++
  }
  const bonus = payouts.reduce((sum, payout) => sum + (num(payout?.bonus) ?? 0), 0)
  const penalty = payouts.reduce((sum, payout) => sum + (num(payout?.penalty) ?? 0), 0)
  return {
    runId: run.id,
    versionId: run.versionId,
    city: run.city,
    source: run.source,
    label: run.label,
    synthetic: runSynthetic(run),
    fetchedAt: run.fetchedAt ?? null,
    partial: partialOf(run, doc, rules, stations),
    summary: {
      stations: stations.length,
      graded,
      grades: gradeCounts,
      pool: num(result.payout?.pool?.value),
      bonus,
      penalty,
      missing,
      skipped,
    },
    rules,
    stations,
  }
}
