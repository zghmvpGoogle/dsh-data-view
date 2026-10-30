// Decision tools: find decisions and their dependents (decision_get), propose a change to one (decision_propose)
// and apply a confirmed proposal (decision_apply). Handlers are plain functions of the proposal service so tests
// call them directly; approval is the caller's business (see index.ts: a `tools/pre-execute` ask guards decision_apply).
import type { ProposalMeta, ProposalView, StepMeta } from '@dsa/fixtures'
import type { ProposalService } from '@dsa/library-host/proposals'
import type { DecisionEntry, JsonValue, LibraryDoc, LibraryIndexEntry, Proposal, ProposalApproval } from '@dsa/library-host/client'
import { city, clip, nameOf, norm, notFound, step, str, type Args, type ToolOutcome } from './handlers.ts'

const OBJECT_ARRAYS: [string, string][] = [
  ['entities', 'entity'], ['measures', 'measure'], ['metrics', 'metric'], ['targets', 'target'], ['scoringRules', 'scoringRule'],
  ['overrides', 'override'], ['gradeRules', 'gradeRule'], ['payoutRules', 'payoutRule'],
]

interface LibObject { id: string; kind: string; name: string; aliases: string[] }

/** Every addressable object of a library (arrays plus the aggregation). */
function objectsOf(doc: LibraryDoc): LibObject[] {
  const out: LibObject[] = []
  for (const [key, kind] of OBJECT_ARRAYS) for (const o of (doc as any)[key] ?? []) out.push({ id: o.id, kind, name: nameOf(o), aliases: o.aliases ?? [] })
  if (doc.aggregation?.id) out.push({ id: doc.aggregation.id, kind: 'aggregation', name: nameOf(doc.aggregation), aliases: [] })
  return out
}

/** Ids a decision touches in one library: its issue's refs, extraRefs, and the targets and new objects of its patches. */
function affectedIds(doc: LibraryDoc, entry: any): { issue: any | null; ids: string[] } {
  const hits = (doc.validationIssues ?? []).filter(i => norm(i.location) === norm(entry.match?.location) && norm(i.original).includes(norm(entry.match?.originalIncludes)))
  const issue = hits.length === 1 ? hits[0] : null
  const ids = new Set<string>([...(issue?.refs ?? []), ...(entry.extraRefs ?? [])])
  for (const p of entry.patches ?? []) {
    if (p.target) ids.add(p.target)
    if (p.from?.target) ids.add(p.from.target)
    if (p.value?.id && p.op === 'addObject') ids.add(p.value.id)
  }
  return { issue, ids: [...ids] }
}

interface Hit { score: number; why: string; kind: 'decision' | 'interpretation'; entry: any }

/** Chinese title of a decision table entry, when the table has one. */
function decisionTitle(entry: DecisionEntry): string | undefined {
  return typeof entry.title === 'string' && entry.title.length > 0 ? entry.title : undefined
}

/** The words a reply uses for a review state; only 待审 is 代确认. */
export function reviewLabel(review: { state: string; confidence: number | null; basis?: string; impact?: { level: string; gradeStations: number; payout: number } }): string {
  const moved = review.impact ? `另一种理解在合成数据上让 ${review.impact.gradeStations} 站评级变化、奖惩变化 ${review.impact.payout} 元` : ''
  switch (review.state) {
    case 'confirmed': return '用户已确认，不需要再审核'
    case 'auto': return review.basis === 'impact'
      ? `自动通过（${review.impact?.level === 'medium' ? `中影响：${moved}，每周抽审` : '各备选理解在合成数据上结果相同'}），不需要审核，不要说成用户已确认`
      : `自动通过（决策置信度 ${review.confidence} ≥ 0.8），不需要审核，不要说成用户已确认`
    case 'engine': return '引擎解释，不是疑点决策，不在审核队列，不算代确认'
    default: return review.basis === 'impact'
      ? `待审（代确认，高影响：${moved}），请用户在指标库审核队列确认或提出异议`
      : `待审（代确认，决策置信度 ${review.confidence ?? '未知'} < 0.8），请用户在指标库审核队列确认或提出异议`
  }
}

/** decision_get: decisions and engine interpretations by key, issue number, object id/name/alias, or keyword. */
/** decision_get: one query, or several (`queries`, at most 6) in one call. */
export async function decisionGet(svc: ProposalService, args: Args): Promise<ToolOutcome> {
  const queries = Array.isArray(args.queries) ? [...new Set(args.queries.map(x => String(x ?? '').trim()).filter(Boolean))].slice(0, 6) : []
  if (!queries.length) return decisionOne(svc, args)
  const each = await Promise.all(queries.map(query => decisionOne(svc, { ...args, query, limit: args.limit ?? 3 })))
  return {
    value: {
      queries: each.map((out, i) => ({ query: queries[i], ...out.value, ...(Array.isArray(out.value.results) ? { results: (out.value.results as any[]).map(brief) } : {}) })),
      note: '批量查询只给决策本身和疑点；要看依赖、改动和待审提案（提异议前），用 query 单查一条。',
    },
    meta: { ...each[0]!.meta, summary: queries.join(' · ') } as ToolOutcome['meta'],
  }
}

/** A decision as an answer cites it: what was decided, why, its review state and the issue it settles. */
function brief(row: any): Record<string, unknown> {
  const { patches, affected, dependents, pendingProposals, revisions, issues, ...rest } = row
  return { ...rest, ...(issues?.length ? { issues: issues.map((i: any) => ({ city: i.city, id: i.id, location: i.location, problem: i.problem })) } : {}) }
}

async function decisionOne(svc: ProposalService, args: Args): Promise<ToolOutcome> {
  const query = str(args.query)
  if (!query) return notFound('decision_get', '缺少查询词 query：可以是决策 key、疑点编号（如 #11）、指标/规则/度量的名称或 id，或关键词')
  const store = svc.store
  const period = str(args.period) || svc.defaultPeriod()
  const table = store.decisions(period)
  if (!table) return notFound('decision_get', `没有 ${period} 的决策表`)
  const versions: LibraryIndexEntry[] = store.index().filter(e => e.period === period && (!str(args.city) || e.scope.values.includes(str(args.city))) && (!str(args.versionId) || e.versionId === str(args.versionId)))
  const docs = versions.flatMap(entry => { const doc = store.doc(entry.versionId); return doc ? [{ entry, doc, objects: objectsOf(doc) }] : [] })
  const q = norm(query)
  const issueNo = /^#?(\d+)$/.exec(query.trim())?.[1]
  const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 20)

  const entries: Hit[] = [
    ...(table.decisions ?? []).map((entry: any) => ({ score: 0, why: '', kind: 'decision' as const, entry })),
    ...(table.interpretations ?? []).map((entry: any) => ({ score: 0, why: '', kind: 'interpretation' as const, entry })),
  ]
  const bump = (hit: Hit, score: number, why: string) => { if (score > hit.score) { hit.score = score; hit.why = why } }
  for (const hit of entries) {
    const { entry } = hit
    if (norm(entry.key) === q) bump(hit, 100, '决策 key')
    if (norm(entry.key).includes(q)) bump(hit, 50, '决策 key 包含')
    for (const { doc, objects } of docs) {
      if (hit.kind !== 'decision') {
        const related = new Set<string>(entry.relatesTo ?? [])
        if (issueNo && [...related].some(k => (doc.validationIssues ?? []).some(i => String(i.id) === issueNo && i.resolution?.decisionKey === k))) bump(hit, 70, `关联疑点 #${issueNo} 的决策`)
        continue
      }
      const { issue, ids } = affectedIds(doc, entry)
      if (issueNo && issue && String(issue.id) === issueNo) bump(hit, 95, `疑点 #${issueNo}`)
      for (const o of objects) {
        if (!ids.includes(o.id)) continue
        const names = [o.id, o.name, ...o.aliases]
        if (names.some(n => norm(n) === q)) bump(hit, 85, `影响对象 ${o.name}`)
        else if (q.length >= 2 && names.some(n => norm(n).includes(q))) bump(hit, 65, `影响对象 ${o.name}`)
      }
      if (issue && q.length >= 2 && [issue.problem, issue.original, issue.location].some(t => norm(t).includes(q))) bump(hit, 45, `疑点 #${issue.id} 的原文`)
    }
    if (q.length >= 2) {
      if (norm(entry.title).includes(q)) bump(hit, 45, '标题')
      if ([entry.decision, entry.rationale].some(t => norm(t).includes(q))) bump(hit, 40, '决策文字')
      if ([entry.match?.location, entry.match?.originalIncludes].some(t => norm(t).includes(q))) bump(hit, 35, '匹配的原文')
    }
  }
  const found = entries.filter(h => h.score > 0).sort((a, b) => b.score - a.score || a.entry.key.localeCompare(b.entry.key))
  if (!found.length) return notFound('decision_get', `没有找到与“${query}”相关的决策。可以换成指标名称、疑点编号（#11）、决策 key 或关键词再试`, { query, period })

  const shown = found.slice(0, limit)
  const results: Record<string, unknown>[] = []
  for (const hit of shown) {
    const { entry } = hit
    const cities = docs.map(({ entry: e, doc, objects }) => {
      if (hit.kind !== 'decision') return { versionId: e.versionId, city: city(e), issue: null, objects: [] as { id: string; kind: string; name: string }[], tests: [] as string[] }
      const { issue, ids } = affectedIds(doc, entry)
      const byId = new Map(objects.map(o => [o.id, o]))
      const rules = new Set([...ids, ...(doc.scoringRules ?? []).filter((r: any) => ids.includes(r.metric)).map((r: any) => r.id)])
      return {
        versionId: e.versionId, city: city(e),
        issue: issue ? { id: issue.id, location: issue.location, status: issue.status, problem: clip(issue.problem, 160) } : null,
        objects: ids.flatMap(id => { const o = byId.get(id); return o ? [{ id, kind: o.kind, name: o.name }] : [] }),
        tests: (doc.testCases ?? []).filter((t: any) => rules.has(t.rule)).map((t: any) => t.id as string),
      }
    })
    const traces = await svc.dependentTraces(period, entry.key)
    const title = decisionTitle(entry)
    const review = store.decisionReview(period, entry.key)
    const row: Record<string, unknown> = {
      key: entry.key, ...(title !== undefined ? { title } : {}), kind: hit.kind, matched: hit.why,
      review: { state: review.state, label: reviewLabel(review) },
      decision: entry.decision, rationale: entry.rationale,
      provisional: review.state === 'pending',
      ...(entry.confidence !== undefined ? { confidence: entry.confidence } : {}),
      ...(hit.kind === 'decision' ? { patches: (entry.patches ?? []).map((p: any) => ({ op: p.op, target: p.target ?? p.value?.id, path: p.path ?? p.kind })) } : { where: entry.where, relatesTo: entry.relatesTo }),
      issues: cities.filter(c => c.issue).map(c => ({ versionId: c.versionId, city: c.city, ...c.issue })),
      affected: cities.map(c => ({ versionId: c.versionId, city: c.city, objects: c.objects })),
      dependents: {
        traces: traces.map(t => ({ versionId: t.versionId, city: t.city, count: t.count, byKind: t.byKind, examples: t.examples })),
        libraryTestCases: cities.filter(c => c.tests.length).map(c => ({ versionId: c.versionId, city: c.city, ids: c.tests })),
        testFiles: svc.testFilesMentioning(entry.key),
      },
      ...(entry.revisions?.length ? { revisions: entry.revisions.map((r: any) => ({ proposal: r.proposal, at: r.at })) } : {}),
      // what an open proposal would change, so a new objection can update it (proposalId) or say how it differs
      pendingProposals: svc.list().filter(p => p.key === entry.key && (p.status === 'pending' || p.status === 'needs-patch')).map(p => ({
        id: p.id, status: p.status, createdAt: p.createdAt, feedback: clip(p.feedback, 200), decision: clip(p.after.decision, 300),
        patches: (p.after.patches ?? []).slice(0, 12), objects: [...new Set((p.impact?.cities ?? []).flatMap(c => c.objects.map(o => o.name)))].slice(0, 10),
        ...(p.validation.errors.length ? { errors: p.validation.errors.slice(0, 5) } : {}),
      })),
    }
    results.push(row)
  }
  const decisionKeys = results.map(r => r.key as string)
  const stateOf = (r: Record<string, unknown>) => (r.review as { state: string }).state
  const byState = (state: string) => results.filter(r => stateOf(r) === state).map(r => r.key as string)
  // ahead of the long results, so a clipped output still says which ones are 待审
  const reviewSummary = { pending: byState('pending'), auto: byState('auto'), confirmed: byState('confirmed'), engine: byState('engine') }
  const top = results[0]!
  const topCities = (top.affected as { city: string; objects: { name: string }[] }[])
  const traceCount = (top.dependents as any).traces.reduce((n: number, t: any) => n + t.count, 0)
  const facts: StepMeta['facts'] = [
    { label: '决策', value: String(top.key) },
    ...(typeof top.title === 'string' ? [{ label: '标题', value: top.title }] : []),
    ...((top.issues as any[]).length ? [{ label: '疑点', value: [...new Set((top.issues as any[]).map(i => `#${i.id}（${i.location}）`))].join('、') }] : []),
    { label: '审核', value: (top.review as { label: string }).label },
    { label: '口径', value: clip(top.decision, 240) },
    { label: '理由', value: clip(top.rationale, 240) },
    ...(topCities.some(c => c.objects.length) ? [{ label: '影响对象', value: [...new Set(topCities.flatMap(c => c.objects.map(o => o.name)))].join('、') }] : []),
    { label: '依赖', value: `样例城市 ${traceCount} 条计算过程引用它；${(top.dependents as any).testFiles.length} 个测试文件提到它` },
    ...(found.length > 1 ? [{ label: '其他命中', value: found.slice(1, 6).map(h => h.entry.key).join('、') }] : []),
    { label: '待审决策', value: reviewSummary.pending.length ? reviewSummary.pending.join('、') : '无（这些结果都不用审核）' },
  ]
  return {
    value: { found: true, query, period, total: found.length, returned: results.length, review: reviewSummary, provisional: results.some(r => r.provisional), results, decisionKeys },
    meta: step('decision_get', `${query} · ${found.length} 条决策`, 'assumption', facts),
  }
}

/** The card view of a proposal (the fields the client shows; big patch arrays stay in the file). */
export function proposalView(p: Proposal): ProposalView {
  return {
    id: p.id, status: p.status, kind: p.kind, key: p.key, period: p.period, feedback: p.feedback,
    before: p.before, after: p.after, validation: p.validation, impact: p.impact,
  } as ProposalView
}

const proposalMeta = (p: Proposal): ProposalMeta => ({ kind: 'dsa/proposal', proposal: proposalView(p) })

/** One-line impact summary for the model. */
function impactSummary(p: Proposal): Record<string, unknown> {
  return {
    objectsByCity: (p.impact?.cities ?? []).map(c => ({ city: c.city, objects: c.objects.map(o => `${o.name}（${o.fields.map(f => f.field).join('、')}）`), issues: c.issues.map(i => `#${i.id}`) })),
    sampleCity: (p.impact?.engine ?? []).map(e => ({ city: e.city, stations: e.stations, changed: e.changed, pool: e.pool, ...(e.error ? { error: e.error } : {}) })),
    testFilesThatMayPinTheOldBehaviour: p.impact?.testFiles ?? [],
    warnings: p.validation.warnings,
  }
}

/** decision_propose: validate a requested change by a dry run and save it as a proposal awaiting the user's confirmation. */
export async function decisionPropose(svc: ProposalService, args: Args): Promise<ToolOutcome> {
  const key = str(args.key)
  try {
    const proposal = await svc.propose({
      key, decision: str(args.decision), rationale: str(args.rationale), feedback: str(args.feedback),
      patches: Array.isArray(args.patches) ? (args.patches as JsonValue[]) : [], createdBy: 'assistant',
      ...(str(args.proposalId) ? { proposalId: str(args.proposalId) } : {}), ...(str(args.period) ? { period: str(args.period) } : {}),
      ...(typeof args.issueId === 'number' ? { issueId: args.issueId } : {}),
    })
    const next = proposal.status === 'needs-patch'
      ? '提案缺修改操作（patches），影响未知。补全后再次调用 decision_propose 并带上 proposalId。'
      : '提案已生成，等待用户在卡片上确认。用户确认后会发来确认消息，再调用 decision_apply；不要在用户确认前调用。'
    return {
      value: { ok: true, id: proposal.id, status: proposal.status, key: proposal.key, kind: proposal.kind, ...impactSummary(proposal), next, provisional: true, decisionKeys: [proposal.key] },
      meta: proposalMeta(proposal),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      value: { ok: false, rejected: true, error: message, provisional: false, decisionKeys: key ? [key] : [] },
      meta: step('decision_propose', `提案被拒绝：${clip(message, 80)}`, 'warning', [{ label: '决策', value: key || '（未给出）' }, { label: '原因', value: message }]),
    }
  }
}

/** decision_apply: apply a confirmed proposal. The caller (index.ts) has already obtained dsh approval; `approval` is that evidence. */
export async function decisionApply(svc: ProposalService, args: Args, approval: ProposalApproval | undefined): Promise<ToolOutcome> {
  const id = str(args.id)
  const before = id ? svc.get(id) : null
  if (!before) return notFound('decision_apply', id ? `没有提案 ${id}` : '缺少提案 id')
  try {
    const proposal = await svc.apply(id, approval)
    const tests = proposal.result?.tests
    return {
      value: {
        ok: proposal.status === 'applied', id: proposal.id, status: proposal.status, key: proposal.key,
        ...(proposal.result ? { cities: proposal.result.cities, tests: proposal.result.tests } : {}),
        ...(proposal.error ? { error: proposal.error } : {}), ...(proposal.rollback ? { rollback: proposal.rollback } : {}),
        ...(proposal.testTail ? { testTail: clip(proposal.testTail, 1200) } : {}),
        provisional: true, decisionKeys: [proposal.key],
        next: proposal.status === 'applied' ? `已应用：决策表和 ${proposal.result?.cities.length ?? 0} 个库已更新，样例城市重算无误，库校验 ${tests?.pass ?? 0} 项通过、${tests?.fail ?? 0} 项失败。` : '应用失败，决策表和所有库已按字节回退，库没有变化。',
      },
      meta: proposalMeta(proposal),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { value: { ok: false, error: message, provisional: false, decisionKeys: [before.key] }, meta: step('decision_apply', `未应用：${clip(message, 80)}`, 'warning', [{ label: '提案', value: id }, { label: '原因', value: message }]) }
  }
}

