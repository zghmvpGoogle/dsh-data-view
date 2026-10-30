/**
 * Derive the page's view models from one library document. The computations
 * follow docs/prototype/build-data.mjs (which built the prototype's data from
 * the same files); provisional state comes from each issue's resolution.
 */
import type { LibraryDoc, LibrarySummary, MappingEntry } from '../../remote.ts'
import { deriveGates } from './gates.ts'
import { deriveItems } from './derive-items.ts'
import { deriveCases, deriveTemplates, testTotalsByRule } from './derive-tests.ts'
import { deriveChanges, deriveRules } from './derive-rules.ts'
import { clip, PAYOUT_NAMES, UNIT_NAMES } from './names.ts'
import type { DecisionImpactModel, DecisionReviewModel, IssueModel, LibraryModel, MappingRow, MeasureModel, Provenance } from './model.ts'

/** Lookup shared by the sub-derivations. */
export interface DeriveContext {
  doc: LibraryDoc
  names: Map<string, string>
  nameOf: (id: string) => string
  /** Provenance of the issues that reference an object id. */
  provenanceOf: (...ids: (string | null | undefined)[]) => Provenance
  issueIdsOf: (...ids: (string | null | undefined)[]) => number[]
  mapping: (measureId: string) => MappingRow | null
}

const NO_BLOCKING_HINT = /不要用|确认前|待.*确认|暂不|不得执行|不得算分|不能给出结果/

/** A mapping row's verification record in words: `'verified'`, or `{ state, dataset, at, rows, nulls, matchesTruth }`. */
export function verificationOf(raw: unknown): MappingRow['verification'] {
  if (raw === 'verified') return { passed: true, synthetic: false, text: '已验证' }
  if (typeof raw !== 'object' || raw === null) return null
  const v = raw as { state?: unknown; verified?: unknown; dataset?: unknown; at?: unknown; rows?: unknown; nulls?: unknown; matchesTruth?: unknown }
  const passed = v.state === 'verified' || v.verified === true
  const synthetic = /synthetic|合成/.test(String(v.dataset ?? ''))
  const where = synthetic ? '合成数仓' : typeof v.dataset === 'string' && v.dataset ? v.dataset : '数仓'
  const facts = [
    typeof v.at === 'string' ? v.at : '',
    typeof v.rows === 'number' ? `${v.rows} 行` : '',
    typeof v.nulls === 'number' ? `空值 ${v.nulls}` : '',
    v.matchesTruth === true ? '与真值一致' : '',
  ].filter(Boolean).join('，')
  return { passed, synthetic, text: `${passed ? '' : '未通过：'}在${where}上验证${facts ? `（${facts}）` : ''}` }
}

function toMapping(entry: MappingEntry): MappingRow {
  return {
    table: entry.table ?? '', value: entry.value ?? entry.sql ?? '', note: entry.note ?? '',
    origin: entry.origin === 'model' ? '模型提出' : entry.origin ? '分析师' : '', columns: (entry.columns ?? []).length, updatedAt: entry.updatedAt ?? '',
    verification: verificationOf(entry.verification),
  }
}

const LEVELS = ['high', 'medium', 'low', 'untested', 'none'] as const
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

function impactOf(raw: any): DecisionImpactModel | undefined {
  if (!raw || !LEVELS.includes(raw.level)) return undefined
  return {
    level: raw.level, gradeStations: num(raw.gradeStations), payout: num(raw.payout),
    alternatives: (Array.isArray(raw.alternatives) ? raw.alternatives : []).map((a: any) => ({
      label: String(a?.label ?? ''), gradeStations: num(a?.gradeStations), payout: num(a?.payout), maxStation: num(a?.maxStation),
      ...(typeof a?.error === 'string' ? { error: a.error } : {}),
    })),
  }
}

/**
 * The decision review the Host overlays on `resolution.review`. A library read without it (an older Host) treats an
 * assistant decision as pending, as before.
 */
export function reviewOf(resolution: any): DecisionReviewModel {
  const r = resolution?.review
  const confidence = typeof r?.confidence === 'number' ? r.confidence : null
  if (r && (r.state === 'confirmed' || r.state === 'auto' || r.state === 'pending')) {
    const impact = impactOf(r.impact)
    return {
      state: r.state, confidence, ...(typeof r.by === 'string' ? { by: r.by } : {}), ...(typeof r.at === 'string' ? { at: r.at } : {}),
      ...(r.basis === 'person' || r.basis === 'impact' || r.basis === 'confidence' ? { basis: r.basis } : {}),
      ...(impact ? { impact } : {}),
    }
  }
  const pending = resolution !== undefined && (resolution?.provisional === true || resolution?.by === 'assistant')
  return { state: pending ? 'pending' : 'confirmed', confidence }
}

function deriveIssues(doc: LibraryDoc, nameOf: (id: string) => string): IssueModel[] {
  const severity = (s: string) => s === 'error' ? 0 : 1
  return doc.validationIssues.map((i: any): IssueModel => {
    const parts = String(i.suggestion ?? '').split(/[，；]\s*或(?:者)?/).map(s => s.trim()).filter(Boolean)
    const resolution = i.resolution
    const review = reviewOf(resolution)
    const provisional = review.state === 'pending'
    return {
      id: i.id, kind: i.kind, severity: i.severity, location: i.location, problem: i.problem,
      original: i.original ?? '', draft: i.draft ?? '', suggestion: i.suggestion ?? '',
      options: parts.length > 1 ? parts : [],
      refs: (i.refs ?? []).map((id: string) => ({ id, name: nameOf(id) })),
      sources: i.source ?? [],
      blockingHint: NO_BLOCKING_HINT.test(i.suggestion ?? ''),
      decided: resolution && resolution.by === 'assistant'
        ? { decision: resolution.decision, rationale: resolution.rationale, decisionKey: resolution.decisionKey ?? null, provisional, at: resolution.at, by: resolution.by, review }
        : null,
      legacy: resolution && resolution.by !== 'assistant' ? { at: resolution.at, same: resolution.decision === i.suggestion } : null,
    }
  }).sort((a: IssueModel, b: IssueModel) => severity(a.severity) - severity(b.severity) || a.id - b.id)
}

/**
 * Build the model of one library.
 * @param doc - the library document (`dsaLibrary.get`).
 * @param entry - its list summary, when known.
 * @param mappings - field mappings by measure id; `null` when the Host does not provide them.
 * @returns the model.
 */
export function deriveLibrary(doc: LibraryDoc, entry: LibrarySummary | undefined, mappings: Map<string, MappingEntry> | null): LibraryModel {
  const names = new Map<string, string>([...doc.measures, ...doc.metrics].map((o: any) => [o.id, o.name]))
  for (const r of doc.scoringRules) names.set(r.id, r.item)
  for (const o of doc.overrides) names.set(o.id, o.name)
  for (const g of doc.gradeRules) names.set(g.id, g.id === 'grade_monthly' ? '月度评级' : '特殊日评级')
  for (const p of doc.payoutRules as any[]) names.set(p.id, PAYOUT_NAMES[p.id] ?? clip(p.formula, 18))
  const nameOf = (id: string): string => names.get(id) ?? id
  const issues = deriveIssues(doc, nameOf)

  const issuesByRef = new Map<string, number[]>()
  for (const issue of doc.validationIssues as any[]) {
    for (const ref of issue.refs ?? []) issuesByRef.set(ref, [...(issuesByRef.get(ref) ?? []), issue.id])
  }
  const issueIdsOf = (...ids: (string | null | undefined)[]): number[] => [...new Set(ids.flatMap(id => id ? issuesByRef.get(id) ?? [] : []))]
  const issueById = new Map(issues.map(i => [i.id, i]))
  const provenanceOf = (...ids: (string | null | undefined)[]): Provenance => {
    const keys: string[] = []
    let provisional = false
    for (const id of issueIdsOf(...ids)) {
      const decided = issueById.get(id)?.decided
      if (decided?.provisional) {
        provisional = true
        if (decided.decisionKey && !keys.includes(decided.decisionKey)) keys.push(decided.decisionKey)
      }
    }
    return { provisional, decisionKeys: keys }
  }
  const mapping = (measureId: string): MappingRow | null => {
    const own = doc.measures.find((m: any) => m.id === measureId)?.mapping
    if (own) return toMapping(own)
    const row = mappings?.get(measureId)
    return row ? toMapping(row) : null
  }

  const ctx: DeriveContext = { doc, names, nameOf, provenanceOf, issueIdsOf, mapping }
  const blocks = new Map((doc.sourceBlocks as any[]).map(b => [b.id, b]))
  const items = deriveItems(ctx)
  const usedBy = (id: string) => doc.metrics.filter((m: any) => (m.dependencies ?? []).includes(id)).map((m: any) => m.name)
  const measures: MeasureModel[] = doc.measures.map((m: any) => ({
    id: m.id, name: m.name, aliases: m.aliases ?? [], aggregation: m.aggregation, filter: m.filter,
    unit: UNIT_NAMES[m.unit] ?? m.unit, conf: m.meta.confidence, sources: m.meta.source ?? [], mapping: mapping(m.id), usedBy: usedBy(m.id),
    ...provenanceOf(m.id),
  })).sort((a: MeasureModel, b: MeasureModel) => (a.mapping ? 1 : 0) - (b.mapping ? 1 : 0))
  const rules = deriveRules(ctx)
  const changes = deriveChanges(ctx)
  const templates = deriveTemplates(ctx)
  const cases = deriveCases(ctx)

  const all = ['metrics', 'measures', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules'].flatMap(k => (doc as any)[k] as any[])
  const confidences: number[] = all.map(o => o.meta.confidence)
  const tests = [...testTotalsByRule(doc).values()].reduce((acc, t) => ({ total: acc.total + t.total, executable: acc.executable + t.executable, passed: acc.passed + t.passed }), { total: 0, executable: 0, passed: 0 })
  const decided = issues.filter(i => i.decided).length
  const scheme = doc.scheme as any
  const kpi = {
    objects: entry?.counts.objects ?? all.length, provisional: !!scheme.confirmation?.provisional,
    resolved: doc.validationIssues.filter((i: any) => i.status === 'resolved').length,
    lowConf: confidences.filter(c => c < 0.7).length, minConf: Math.min(...confidences),
    measures: doc.measures.length, mapped: measures.filter(m => m.mapping).length, mappingKnown: mappings !== null,
    verified: measures.filter(m => m.mapping?.verification?.passed && !m.mapping.verification.synthetic).length,
    verifiedSynthetic: measures.filter(m => m.mapping?.verification?.passed && m.mapping.verification.synthetic).length,
    tests, issues: issues.length, issuesDecided: decided, issuesPending: issues.filter(i => i.decided?.review.state === 'pending').length,
    weightSum: items.filter(i => i.category === 'weight').reduce((s, i) => s + (i.weight ?? 0), 0),
    counts: {
      weight: items.filter(i => i.category === 'weight').length,
      adjust: items.filter(i => i.category === 'adjust').length,
      grade: items.filter(i => i.category === 'grade').length,
    },
    statusChanges: doc.changeLog.filter((c: any) => c.field === 'meta.status').length,
  }
  return {
    entry, versionId: scheme.versionId ?? entry?.versionId ?? '', title: scheme.title ?? '', file: scheme.source?.file ?? '方案解析树（无 PDF）',
    issuer: scheme.issuer ?? '', extractedBy: scheme.extractedBy ?? '', extractedAt: String(scheme.extractedAt ?? '').slice(0, 10),
    confirmationNote: clip(scheme.confirmation?.note, 400), decisionsFile: scheme.confirmation?.decisions ?? '',
    kpi, items, measures, issues, ...rules, ...changes, templates, cases,
    gates: deriveGates({ extractedAt: String(scheme.extractedAt ?? '').slice(0, 10), extractedBy: scheme.extractedBy ?? '', issues: issues.length, decided, kpi }),
    blocks: blocks as LibraryModel['blocks'], nameOf,
  }
}
