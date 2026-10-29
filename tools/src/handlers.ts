// Query tools over the metric library. Pure functions of a LibraryStore, no dsh dependencies, so tests call them directly.
import type { DiffMeta, ExportMeta, HealthMeta, ImportMeta, ProposalMeta, ReconcileMeta, RenderMeta, StepMeta, TableColumn } from '@dsa/fixtures'
import type { LibraryStore } from '@dsa/library-host/store'
import type { LibraryDoc, LibraryIndexEntry, LibraryObjectView, ObjectKind } from '@dsa/library-host/client'
import { inline, textNode } from './column-lineage.ts'

/** A tool outcome: `value` goes to the model, `meta` to the workbench card. */
export interface ToolOutcome { value: Record<string, unknown>; meta: StepMeta | HealthMeta | DiffMeta | ProposalMeta | ImportMeta | RenderMeta | ExportMeta | ReconcileMeta }

export type Args = Readonly<Record<string, unknown>>
export type Cell = string | { readonly status: 'ok' | 'warning' | 'danger' | 'info' | 'neutral'; readonly text: string }

export const KIND_LABEL: Record<string, string> = {
  entity: '实体', measure: '度量', metric: '指标', target: '目标', scoringRule: '计分规则', aggregation: '汇总',
  gradeRule: '评级规则', payoutRule: '奖惩规则', override: '覆盖规则', testCase: '用例',
}

export const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
export const city = (e: LibraryIndexEntry): string => e.scope.values.join('、')
export const clip = (text: unknown, n = 160): string => { const s = typeof text === 'string' ? text : JSON.stringify(text) ?? ''; return s.length > n ? `${s.slice(0, n)}…` : s }
export const norm = (s: unknown): string => String(s ?? '').replace(/\s+/g, '').toLowerCase()
export const nameOf = (o: any): string => o?.name ?? o?.item ?? o?.id ?? ''

/** Versions an optional versionId / city filter selects; both absent selects every version. */
export function selectVersions(store: LibraryStore, args: Args): LibraryIndexEntry[] {
  const versionId = str(args.versionId), cityName = str(args.city)
  if (versionId) {
    const entry = store.resolveVersion(versionId)
    return entry ? [entry] : []
  }
  const all = store.index()
  return cityName ? all.filter(e => e.scope.values.includes(cityName)) : all
}

/** Provisional flag and decision keys of an object view, the pair every result carries. */
function provenance(view: LibraryObjectView | null | undefined): { provisional: boolean; decisionKeys: string[] } {
  return { provisional: view?.provisional ?? false, decisionKeys: view?.decisionKeys ?? [] }
}

export const statusOf = (provisional: boolean): StepMeta['status'] => (provisional ? 'assumption' : 'ok')
const cellOf = (provisional: boolean): Cell => (provisional ? { status: 'warning', text: '代确认' } : { status: 'ok', text: '已确认' })

export function step(tool: string, summary: string, status: StepMeta['status'], facts: StepMeta['facts'], preview?: StepMeta['preview']): StepMeta {
  return { kind: 'dsa/step', tool, status, summary, facts, ...(preview ? { preview } : {}), traces: {} }
}

/** A text column: what it holds and how it is decided. */
function textColumn(key: string, label: string, description: string): TableColumn {
  return { key, label, lineage: inline(textNode(label, description)) }
}

export function notFound(tool: string, what: string, extra: Record<string, unknown> = {}): ToolOutcome {
  return {
    value: { found: false, error: `${what}`, provisional: false, decisionKeys: [], ...extra },
    meta: step(tool, what, 'warning', [{ label: '结果', value: what }]),
  }
}

interface AnnotationOverlay {
  aliases: string[]
  annotationAliases: string[]
  notes: string | null
  displayName: string | null
}

const asStrings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []

/** Library aliases plus annotation-file aliases, and the note / display name that do not affect calculation. */
function annotationOverlay(store: LibraryStore, versionId: string, object: any, file: ReturnType<LibraryStore['annotations']> = store.annotations(versionId)): AnnotationOverlay {
  const ann = object?.id ? file?.objects[object.id] : undefined
  const annotationAliases = asStrings(ann?.aliases)
  const notes = typeof ann?.notes === 'string' && ann.notes.trim() ? ann.notes : null
  const displayName = typeof ann?.displayName === 'string' && ann.displayName.trim() ? ann.displayName : null
  const seen = new Set<string>()
  const aliases: string[] = []
  for (const alias of [...asStrings(object?.aliases), ...annotationAliases]) {
    const key = norm(alias)
    if (!key || seen.has(key)) continue
    seen.add(key)
    aliases.push(alias)
  }
  return { aliases, annotationAliases, notes, displayName }
}

interface SearchHit {
  /** Same object, same text: hits with one key are one result across cities. */
  key?: string
  score: number
  entry: LibraryIndexEntry
  kind: ObjectKind
  object: any
  matched: string
  matchedAlias: string
  aliasFrom: '' | 'library' | 'annotation'
  aliases: string[]
  notes: string | null
  displayName: string | null
}

/** metric_search: name / alias / id / definition search over metrics and measures. Annotation aliases count, and an alias hit is marked. */
/** The search terms of a call: `queries`, or `query` with several terms separated by 、 ， , ; at most 8. */
function searchTerms(args: Args): string[] {
  const list = Array.isArray(args.queries) ? args.queries.map(x => String(x ?? '')) : str(args.query).split(/[、，,;；|]/u)
  return [...new Set(list.map(x => x.trim()).filter(Boolean))].slice(0, 8)
}

/** The text a search matches besides names: a definition, filter, condition or change text. */
const searchText = (o: any): string => [o.definition, o.filter, o.condition, o.change?.text, o.rankMethod, ...(Array.isArray(o.grades) ? o.grades.map((g: any) => g?.rule) : [])].filter(x => typeof x === 'string').join(' ')

/**
 * metric_search: one term, or several at once (`queries`, or `query` as 甲、乙): each term's hits, and the terms that
 * found nothing listed under missing, so "is X in the library" takes one call.
 */
export function metricSearch(store: LibraryStore, args: Args): ToolOutcome {
  const terms = searchTerms(args)
  if (terms.length <= 1) return searchOne(store, { ...args, query: terms[0] ?? '' })
  const each = terms.map(term => ({ term, out: searchOne(store, { ...args, query: term, limit: Math.min(Number(args.limit) || 5, 20) }) }))
  const missing = each.filter(e => !(e.out.value.total as number)).map(e => e.term)
  const first = each.find(e => e.out.value.total) ?? each[0]!
  return {
    value: {
      queries: each.map(e => ({ query: e.term, total: e.out.value.total, results: e.out.value.results })),
      // the decisions the results rest on, once for all queries
      ...(each.some(e => e.out.value.decisions) ? { decisions: Object.assign({}, ...each.map(e => e.out.value.decisions ?? {})) } : {}),
      missing,
      ...(missing.length ? { hint: `指标库里没有「${missing.join('」「')}」。要看数仓有没有这类字段，catalog_list 一次列出全部表和列名；两边都没有就直接告诉用户没有，不要换近义词反复搜。` } : {}),
    },
    meta: { ...first.out.meta, summary: each.map(e => `“${e.term}” ${e.out.value.total} 个`).join(' · ') } as ToolOutcome['meta'],
  }
}

/** What each decision key says, briefly, so a search answers without a decision_get; decision_get has the rest. */
function decisionBriefs(store: LibraryStore, periods: readonly string[], keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const period of new Set(periods)) {
    const table = store.decisions(period)
    for (const entry of [...(table?.decisions ?? []), ...(table?.interpretations ?? [])] as any[]) {
      if (!keys.includes(entry.key) || out[entry.key]) continue
      out[entry.key] = { decision: clip(entry.decision, 240), provisional: store.decisionReview(period, entry.key).state === 'pending' }
    }
  }
  return out
}

function searchOne(store: LibraryStore, args: Args): ToolOutcome {
  const query = str(args.query)
  const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 100)
  const q = norm(query)
  const versions = selectVersions(store, args)
  if (!q) return notFound('metric_search', '缺少搜索词 query')
  const hits: SearchHit[] = []
  for (const entry of versions) {
    const doc = store.doc(entry.versionId)
    if (!doc) continue
    const file = store.annotations(entry.versionId)
    const lists = [['metric', doc.metrics], ['measure', doc.measures], ['scoringRule', doc.scoringRules], ['override', doc.overrides], ['gradeRule', doc.gradeRules], ['payoutRule', doc.payoutRules]] as const
    for (const [kind, list] of lists) {
      for (const object of (list ?? []) as any[]) {
        const over = annotationOverlay(store, entry.versionId, object, file)
        const libAliases = asStrings(object.aliases)
        const definition = searchText(object)
        let score = 0, matched = '', matchedAlias = '', aliasFrom: SearchHit['aliasFrom'] = ''
        const set = (s: number, m: string) => { if (s > score) { score = s; matched = m; matchedAlias = ''; aliasFrom = '' } }
        const setAlias = (s: number, alias: string, from: SearchHit['aliasFrom']) => { if (s > score) { score = s; matched = 'alias'; matchedAlias = alias; aliasFrom = from } }
        const name = nameOf(object)
        if (norm(object.id) === q || norm(name) === q) set(100, norm(object.id) === q ? 'id' : 'name')
        if (over.displayName && norm(over.displayName) === q) set(95, 'displayName')
        const exactAlias = (list: string[], from: SearchHit['aliasFrom']) => { const hit = list.find(a => norm(a) === q); if (hit) setAlias(90, hit, from) }
        const partialAlias = (list: string[], from: SearchHit['aliasFrom']) => { const hit = list.find(a => norm(a).includes(q)); if (hit) setAlias(60, hit, from) }
        exactAlias(libAliases, 'library')
        exactAlias(over.annotationAliases, 'annotation')
        if (norm(name).includes(q)) set(70, 'name')
        if (over.displayName && norm(over.displayName).includes(q)) set(65, 'displayName')
        partialAlias(libAliases, 'library')
        partialAlias(over.annotationAliases, 'annotation')
        if (norm(object.id).includes(q)) set(50, 'id')
        if (norm(definition).includes(q)) set(30, 'definition')
        if (score) hits.push({ score, entry, kind, object, matched, matchedAlias, aliasFrom, aliases: over.aliases, notes: over.notes, displayName: over.displayName })
      }
    }
  }
  // a metric or measure first when a rule or override matches as well (配送准时率 is both)
  const rank = (k: string) => (k === 'metric' ? 0 : k === 'measure' ? 1 : 2)
  hits.sort((a, b) => b.score - a.score || rank(a.kind) - rank(b.kind) || a.entry.versionId.localeCompare(b.entry.versionId))
  // the same object in several cities' schemes (same id, same text) is one result that lists the cities
  const cities = new Map<string, string[]>()
  const unique = hits.filter(h => {
    // the decisions it rests on are part of it: the same text under another city's decision is another result
    const p = provenance(store.view(h.entry.versionId, store.doc(h.entry.versionId)!, h.kind, h.object))
    const key = `${h.kind}|${h.object.id}|${JSON.stringify(h.object.formula?.display ?? '')}|${JSON.stringify(h.object.params ?? '')}|${searchText(h.object)}|${p.provisional}|${p.decisionKeys.join(',')}`
    const seen = cities.get(key)
    if (seen) { seen.push(city(h.entry)); return false }
    cities.set(key, [city(h.entry)])
    h.key = key
    return true
  })
  const top = unique.slice(0, limit)
  const results = top.map((h, i) => {
    const doc = store.doc(h.entry.versionId)!
    const p = provenance(store.view(h.entry.versionId, doc, h.kind, h.object))
    return {
      versionId: h.entry.versionId, city: [...new Set(cities.get(h.key!)!.flatMap(c => c.split('、')))].join('、'),
      kind: h.kind, id: h.object.id, name: nameOf(h.object),
      aliases: h.aliases, matched: h.matched,
      ...(h.matched === 'alias' && h.matchedAlias ? { matchedAlias: h.matchedAlias, aliasFrom: h.aliasFrom } : {}),
      ...(h.displayName ? { displayName: h.displayName } : {}),
      ...(h.notes ? { notes: h.notes } : {}),
      definition: clip(searchText(h.object), 120), ...p,
      // the first hits carry their formula and scoring parameters, so a metric_get is only for the rest
      ...(i < 5 && h.object.formula?.display ? { formula: clip(String(h.object.formula.display), 160) } : {}),
      ...(i < 5 && h.object.template ? { template: h.object.template, params: clip(h.object.params, 240) } : {}),
    }
  })
  const provisional = results.some(r => r.provisional)
  const decisionKeys = [...new Set(results.flatMap(r => r.decisionKeys))]
  const decisions = decisionBriefs(store, top.map(h => h.entry.period), decisionKeys)
  const rows = results.map(r => ({ name: r.name, kind: KIND_LABEL[r.kind]!, city: r.city, status: cellOf(r.provisional) }))
  return {
    value: {
      query, total: unique.length, returned: results.length, results, provisional, decisionKeys,
      ...(Object.keys(decisions).length ? { decisions } : {}),
      ...(hits.length ? {} : { hint: '指标库的指标、度量、考核项、覆盖规则、评级和奖惩规则里都没有命中。数仓字段用 catalog_list 看；两边都没有就直接告诉用户没有。总分、评级、奖金是汇总结果：全部站点的总分和评级用 score_compute（rule: "总分"），一个站点的失分用 station_diagnose；考核项、规则、覆盖的口径用 metric_get（名称或 id）。' }),
    },
    meta: step('metric_search', `“${query}” · ${hits.length} 个对象`, results.length ? statusOf(provisional) : 'warning', [],
      {
        columns: [
          textColumn('name', '名称', '搜索词在名称、别名、显示名、编号或定义里命中的指标或度量，这里显示其名称。'),
          textColumn('kind', '类型', '指标或度量。'),
          textColumn('city', '城市', '该对象所在方案的城市。'),
          textColumn('status', '状态', '对象挂着代确认决策时为“代确认”，否则为“已确认”。'),
        ],
        rows,
        totalRows: hits.length,
      }),
  }
}

/** Find an object by id, name, display name or alias (library or annotation file); metrics and measures first, then any other kind by id. */
function findObject(store: LibraryStore, doc: LibraryDoc, name: string, versionId: string): { kind: ObjectKind; object: any } | null {
  const q = norm(name)
  const file = store.annotations(versionId)
  const all = store.objects(doc)
  const aliasesOf = (o: any) => annotationOverlay(store, versionId, o, file).aliases
  const displayOf = (o: any) => annotationOverlay(store, versionId, o, file).displayName ?? ''
  const pick = (kinds: ObjectKind[], test: (o: any) => boolean) => all.find(o => kinds.includes(o.kind) && test(o.object))
  return pick(['metric', 'measure'], o => norm(o.id) === q || norm(o.name) === q || norm(displayOf(o)) === q || aliasesOf(o).some(a => norm(a) === q))
    ?? pick(['metric', 'measure'], o => norm(o.name).includes(q) || norm(displayOf(o)).includes(q) || aliasesOf(o).some(a => norm(a).includes(q)))
    ?? all.find(o => norm(o.object.id) === q || norm(o.object.name) === q || norm(o.object.item) === q || norm(displayOf(o.object)) === q || aliasesOf(o.object).some(a => norm(a) === q))
    ?? null
}

/** The first of the selected versions (current ones first) that has the object. */
function locate(store: LibraryStore, args: Args, name: string): { entry: LibraryIndexEntry; doc: LibraryDoc; kind: ObjectKind; object: any; others: string[] } | null {
  const versions = selectVersions(store, args).sort((a, b) => Number(b.state === 'current') - Number(a.state === 'current'))
  const found = versions.flatMap(entry => {
    const doc = store.doc(entry.versionId)
    const hit = doc && findObject(store, doc, name, entry.versionId)
    return hit ? [{ entry, doc, ...hit }] : []
  })
  const first = found[0]
  return first ? { ...first, others: found.slice(1).map(f => f.entry.versionId) } : null
}

const issueBrief = (i: any) => ({
  id: i.id, kind: i.kind, severity: i.severity, status: i.status, location: i.location, problem: clip(i.problem, 200),
  decisionKey: i.resolution?.decisionKey ?? null, decision: i.resolution ? clip(i.resolution.decision, 240) : null, provisional: i.resolution?.provisional ?? false,
})

/** metric_get: one object with formula, sources, issues, decision keys and change history. */
/** metric_get: one object, or several (`names`, at most 8) in one call. */
export function metricGet(store: LibraryStore, args: Args): ToolOutcome {
  const names = Array.isArray(args.names) ? [...new Set(args.names.map(x => String(x ?? '').trim()).filter(Boolean))].slice(0, 8) : []
  if (!names.length) return getOne(store, args)
  const each = names.map(name => getOne(store, { ...args, name }))
  // Objects of one scheme share its issues and version: say them once, each object keeps its issue ids.
  const found = each.map(out => out.value as Record<string, any>).filter(v => v.found)
  const versions = new Set(found.map(v => v.versionId))
  const issues = new Map<string, unknown>()
  const objects = each.map((out, i) => {
    const v = out.value as Record<string, any>
    if (!v.found) return { name: names[i], ...v }
    const { versionId, city: c, aliases, annotationAliases, notes, displayName, issues: own, ...rest } = v
    for (const issue of own ?? []) issues.set(`${versionId}#${issue.id}`, issue)
    return {
      name: names[i], ...(versions.size > 1 ? { versionId, city: c } : {}),
      ...(aliases?.length ? { aliases } : {}), ...(annotationAliases?.length ? { annotationAliases } : {}),
      ...(notes ? { notes } : {}), ...(displayName ? { displayName } : {}),
      ...rest, issues: (own ?? []).map((issue: any) => issue.id),
    }
  })
  const shared = versions.size === 1 ? { versionId: found[0]!.versionId, city: found[0]!.city } : {}
  return {
    value: { ...shared, objects, issues: [...issues.values()] },
    meta: { ...each[0]!.meta, summary: names.join(' · ') } as ToolOutcome['meta'],
  }
}

function getOne(store: LibraryStore, args: Args): ToolOutcome {
  const name = str(args.name)
  const hit = name ? locate(store, args, name) : null
  if (!hit) {
    const suggestions = name ? (metricSearch(store, { query: name, limit: 5 }).value.results as any[]).map(r => r.name) : []
    return notFound('metric_get', name ? `库中没有“${name}”` : '缺少 name', { suggestions })
  }
  const view = store.view(hit.entry.versionId, hit.doc, hit.kind, hit.object)
  const p = provenance(view)
  const o = hit.object
  const over = annotationOverlay(store, hit.entry.versionId, o)
  const sources = view.sources.map(s => ({ id: s.id, section: s.section, text: clip(s.text, 300) }))
  const issues = view.issues.map(issueBrief)
  const related = hit.kind === 'metric' ? {
    targets: hit.doc.targets.filter((t: any) => t.metric === o.id).map((t: any) => t.id),
    scoringRules: hit.doc.scoringRules.filter((r: any) => r.metric === o.id).map((r: any) => r.id),
  } : undefined
  const value = {
    found: true, versionId: hit.entry.versionId, city: city(hit.entry), kind: hit.kind, object: o,
    aliases: over.aliases, annotationAliases: over.annotationAliases, notes: over.notes, displayName: over.displayName,
    sources, issues, ...p, changes: view.changes.slice(0, 5), ...(related ? { related } : {}),
    ...(hit.others.length ? { alsoIn: hit.others } : {}),
  }
  const facts: StepMeta['facts'] = [
    { label: '方案版本', value: hit.entry.label },
    ...(o.definition ? [{ label: '业务定义', value: String(o.definition) }] : []),
    ...(over.displayName ? [{ label: '展示名', value: over.displayName }] : []),
    ...(over.aliases.length ? [{ label: '别名', value: over.aliases.join('、') }] : []),
    ...(over.notes ? [{ label: '备注', value: over.notes }] : []),
    ...(o.formula?.display ? [{ label: '公式', value: String(o.formula.display) }] : []),
    ...(o.filter ? [{ label: '口径', value: clip(o.filter, 200) }] : []),
    ...(o.template ? [{ label: '计分模板', value: `${o.template} · ${clip(o.params, 120)}` }] : []),
    ...(sources.length ? [{ label: '出处', value: sources.map(s => s.id).join('、') }] : []),
    ...(store.pendingKeys(hit.entry.period, p.decisionKeys).length ? [{ label: '代确认决策', value: store.pendingKeys(hit.entry.period, p.decisionKeys).join('、') }] : []),
  ]
  return { value, meta: step('metric_get', `${nameOf(o)} · ${hit.entry.label}${p.provisional ? ' · 代确认' : ''}`, statusOf(p.provisional), facts) }
}

interface Edge { from: string; to: string; relation: string }

/** Dependency edges of a library: `from` depends on `to`. */
function edges(doc: LibraryDoc): { nodes: Map<string, { kind: ObjectKind; object: any }>; edges: Edge[] } {
  const nodes = new Map<string, { kind: ObjectKind; object: any }>()
  const store0 = Object.entries({ entity: doc.entities, measure: doc.measures, metric: doc.metrics, target: doc.targets, scoringRule: doc.scoringRules, gradeRule: doc.gradeRules, payoutRule: doc.payoutRules, override: doc.overrides })
  for (const [kind, list] of store0) for (const object of list ?? []) nodes.set(object.id, { kind: kind as ObjectKind, object })
  if (doc.aggregation?.id) nodes.set(doc.aggregation.id, { kind: 'aggregation', object: doc.aggregation })
  const out: Edge[] = []
  const add = (from: string, to: unknown, relation: string) => { if (typeof to === 'string' && nodes.has(to) && to !== from) out.push({ from, to, relation }) }
  const refs = (ast: any, acc: string[] = []): string[] => {
    if (Array.isArray(ast)) ast.forEach(a => refs(a, acc))
    else if (ast && typeof ast === 'object') { if (typeof ast.ref === 'string') acc.push(ast.ref); Object.values(ast).forEach(v => refs(v, acc)) }
    return acc
  }
  for (const m of doc.metrics ?? []) for (const d of new Set([...(m.dependencies ?? []), ...refs(m.formula?.ast)])) add(m.id, d, '依赖度量')
  for (const t of doc.targets ?? []) add(t.id, t.metric, '目标值')
  for (const r of doc.scoringRules ?? []) add(r.id, r.metric, '计分')
  if (doc.aggregation?.id) for (const r of doc.scoringRules ?? []) add(doc.aggregation.id, r.id, '加权汇总')
  for (const o of doc.overrides ?? []) for (const t of o.targets ?? []) add(o.id, t, '覆盖')
  for (const g of doc.gradeRules ?? []) if (doc.aggregation?.id) add(g.id, doc.aggregation.id, '按总分评级')
  for (const p of doc.payoutRules ?? []) { add(p.id, p.machine?.gradeRule, '按评级分配'); add(p.id, p.machine?.weight, '按度量加权') }
  return { nodes, edges: out }
}

/** metric_lineage: upstream dependencies and downstream dependents of an object. */
export function metricLineage(store: LibraryStore, args: Args): ToolOutcome {
  const name = str(args.name)
  const hit = name ? locate(store, args, name) : null
  if (!hit) return notFound('metric_lineage', name ? `库中没有“${name}”` : '缺少 name')
  const depthMax = Math.min(Math.max(Number(args.depth) || 4, 1), 8)
  const { nodes, edges: all } = edges(hit.doc)
  const id = hit.object.id as string
  const walk = (dir: 'up' | 'down') => {
    const seen = new Set<string>([id]), out: any[] = []
    let frontier = [id]
    for (let depth = 1; depth <= depthMax && frontier.length; depth++) {
      const next: string[] = []
      for (const cur of frontier) for (const e of all) {
        const [from, to] = dir === 'up' ? [e.from, e.to] : [e.to, e.from]
        if (from !== cur || seen.has(to)) continue
        seen.add(to); next.push(to)
        const n = nodes.get(to)!
        const p = provenance(store.view(hit.entry.versionId, hit.doc, n.kind, n.object))
        out.push({ id: to, kind: n.kind, name: nameOf(n.object), depth, via: cur, relation: e.relation, ...(p.decisionKeys.length ? { decisionKeys: p.decisionKeys } : {}), ...(p.provisional ? { provisional: true } : {}) })
      }
      frontier = next
    }
    return out
  }
  const upstream = walk('up'), downstream = walk('down')
  const root = provenance(store.view(hit.entry.versionId, hit.doc, hit.kind, hit.object))
  const decisionKeys = [...new Set([...root.decisionKeys, ...[...upstream, ...downstream].flatMap(n => n.decisionKeys ?? [])])]
  const provisional = root.provisional || [...upstream, ...downstream].some(n => n.provisional)
  const group = (list: any[]) => {
    const g: Record<string, string[]> = {}
    for (const n of list) (g[n.kind] ??= []).push(n.id)
    return g
  }
  const value = {
    found: true, versionId: hit.entry.versionId, city: city(hit.entry), root: { id, kind: hit.kind, name: nameOf(hit.object) },
    upstream, downstream, upstreamByKind: group(upstream), downstreamByKind: group(downstream), provisional, decisionKeys,
  }
  const names = (list: any[], kind: string) => list.filter(n => n.kind === kind).map(n => n.name).join('、')
  return {
    value,
    meta: step('metric_lineage', `${nameOf(hit.object)} · 上游 ${upstream.length} · 下游 ${downstream.length}`, statusOf(provisional), [
      { label: '方案版本', value: hit.entry.label },
      ...(names(upstream, 'measure') ? [{ label: '度量', value: names(upstream, 'measure') }] : []),
      ...(names(downstream, 'target') ? [{ label: '目标值', value: names(downstream, 'target') }] : []),
      ...(names(downstream, 'scoringRule') ? [{ label: '计分规则', value: names(downstream, 'scoringRule') }] : []),
      ...(downstream.some(n => n.kind === 'aggregation') ? [{ label: '汇总', value: names(downstream, 'aggregation') }] : []),
      ...(store.pendingKeys(hit.entry.period, decisionKeys).length ? [{ label: '代确认决策', value: store.pendingKeys(hit.entry.period, decisionKeys).join('、') }] : []),
    ]),
  }
}

// --- scheme_diff ---------------------------------------------------------

interface FieldChange { path: string; change: 'added' | 'removed' | 'changed'; from?: unknown; to?: unknown }

const isPlain = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Key of an array element for matching across versions. */
function keyOf(el: any): string | undefined {
  if (!isPlain(el)) return undefined
  if (el.id !== undefined) return String(el.id)
  if (el.name !== undefined) return String(el.name)
  if (isPlain(el.group)) return Object.entries(el.group).map(([k, v]) => `${k}:${String(v)}`).join(',')
  return undefined
}

/** Field-level differences between two values; arrays of keyed objects match by key, others by index. */
export function deepDiff(a: unknown, b: unknown, path = '', out: FieldChange[] = []): FieldChange[] {
  if (same(a, b)) return out
  if (Array.isArray(a) && Array.isArray(b)) {
    const ka = a.map(keyOf), kb = b.map(keyOf)
    const keyed = a.length + b.length > 0 && ka.every(k => k !== undefined) && kb.every(k => k !== undefined) && new Set(ka).size === ka.length && new Set(kb).size === kb.length
    if (keyed) {
      const mb = new Map(b.map(x => [keyOf(x)!, x])), ma = new Map(a.map(x => [keyOf(x)!, x]))
      for (const [k, x] of ma) mb.has(k) ? deepDiff(x, mb.get(k), `${path}[${k}]`, out) : out.push({ path: `${path}[${k}]`, change: 'removed', from: x })
      for (const [k, x] of mb) if (!ma.has(k)) out.push({ path: `${path}[${k}]`, change: 'added', to: x })
      return out
    }
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (i >= a.length) out.push({ path: `${path}[${i}]`, change: 'added', to: b[i] })
      else if (i >= b.length) out.push({ path: `${path}[${i}]`, change: 'removed', from: a[i] })
      else deepDiff(a[i], b[i], `${path}[${i}]`, out)
    }
    return out
  }
  if (isPlain(a) && isPlain(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const p = path ? `${path}.${k}` : k
      if (!(k in a)) out.push({ path: p, change: 'added', to: b[k] })
      else if (!(k in b)) out.push({ path: p, change: 'removed', from: a[k] })
      else deepDiff(a[k], b[k], p, out)
    }
    return out
  }
  out.push({ path, change: 'changed', from: a, to: b })
  return out
}

/** Library arrays compared by scheme_diff, in report order; sourceBlocks, validationIssues, testCases and changeLog are not. */
const DIFF_ARRAYS: [string, ObjectKind][] = [
  ['gradeRules', 'gradeRule'], ['scoringRules', 'scoringRule'], ['targets', 'target'], ['payoutRules', 'payoutRule'], ['overrides', 'override'],
  ['metrics', 'metric'], ['measures', 'measure'], ['entities', 'entity'],
]
const KEY_FIELD = /(^|\.)(weight|value|score|anchors|lines|targetLine|safetyLine|basePerOrder|multiples|tier|min|max|template|direction)\b|\[.*\]/

const brief = (v: unknown): unknown => (typeof v === 'string' ? clip(v, 200) : typeof v === 'object' && v !== null && JSON.stringify(v).length > 400 ? clip(v, 400) : v)

/** scheme_diff: compare two library versions (city vs city now, month vs month later). */
export function schemeDiff(store: LibraryStore, args: Args): ToolOutcome {
  const period = str(args.period) || undefined
  const a = store.resolveVersion(str(args.from), period), b = store.resolveVersion(str(args.to), period)
  if (!a || !b) {
    const known = store.index().map(e => e.versionId)
    return notFound('scheme_diff', `无法确定要比较的版本：${!a ? `from=“${str(args.from)}”` : ''}${!a && !b ? '，' : ''}${!b ? `to=“${str(args.to)}”` : ''}。from/to 可以是 versionId、城市名或唯一的期间。`, { available: known })
  }
  const da = store.doc(a.versionId)!, db = store.doc(b.versionId)!
  const limit = Math.min(Math.max(Number(args.limit) || 60, 1), 300)
  const objects: any[] = []
  const counts = { added: 0, removed: 0, changed: 0, unchanged: 0 }
  const decisionKeys = new Set<string>()
  let provisional = da.scheme?.confirmation?.provisional === true || db.scheme?.confirmation?.provisional === true
  const keysOf = (entry: LibraryIndexEntry, doc: LibraryDoc, kind: ObjectKind, o: any) => {
    const v = store.view(entry.versionId, doc, kind, o)
    v.decisionKeys.forEach(k => decisionKeys.add(k))
    return v.decisionKeys
  }
  const compare = (kind: ObjectKind, ao: any | undefined, bo: any | undefined) => {
    const id = (ao ?? bo).id
    if (!ao || !bo) {
      const change = ao ? 'removed' : 'added'
      counts[change]++
      objects.push({ kind, id, name: nameOf(ao ?? bo), change, decisionKeys: ao ? keysOf(a, da, kind, ao) : keysOf(b, db, kind, bo) })
      return
    }
    const { meta: _ma, ...xa } = ao, { meta: _mb, ...xb } = bo
    const fields = deepDiff(xa, xb)
    if (!fields.length) { counts.unchanged++; return }
    counts.changed++
    const keys = [...new Set([...keysOf(a, da, kind, ao), ...keysOf(b, db, kind, bo)])]
    objects.push({
      kind, id, name: nameOf(bo), change: 'changed', decisionKeys: keys, fieldCount: fields.length,
      fields: fields.slice(0, 40).map(f => ({ path: f.path, change: f.change, ...(f.from !== undefined ? { from: brief(f.from) } : {}), ...(f.to !== undefined ? { to: brief(f.to) } : {}) })),
    })
  }
  for (const [key, kind] of DIFF_ARRAYS) {
    const la: any[] = (da as any)[key] ?? [], lb: any[] = (db as any)[key] ?? []
    const mb = new Map(lb.map(o => [o.id, o])), ma = new Map(la.map(o => [o.id, o]))
    for (const [id, o] of ma) compare(kind, o, mb.get(id))
    for (const [id, o] of mb) if (!ma.has(id)) compare(kind, undefined, o)
  }
  if (da.aggregation || db.aggregation) compare('aggregation', da.aggregation, db.aggregation)
  const highlights = objects.flatMap(o => (o.fields ?? []).filter((f: any) => KEY_FIELD.test(f.path)).map((f: any) => ({ kind: o.kind, id: o.id, ...f }))).slice(0, 40)
  const shown = objects.slice(0, limit)
  // only decisions still pending make the diff provisional; confirmed and auto-passed ones are settled
  const pending = [...decisionKeys].filter(k => store.pendingKeys(a.period, [k]).length > 0 || store.pendingKeys(b.period, [k]).length > 0)
  provisional ||= pending.length > 0
  const value = {
    found: true,
    from: { versionId: a.versionId, label: a.label, city: city(a), period: a.period },
    to: { versionId: b.versionId, label: b.label, city: city(b), period: b.period },
    counts, objects: shown, truncated: objects.length > shown.length, highlights,
    ignored: ['meta', 'sourceBlocks', 'validationIssues', 'testCases', 'changeLog'],
    provisional, decisionKeys: [...decisionKeys],
  }
  const rows = shown.map(o => ({
    object: o.name, kind: KIND_LABEL[o.kind]!, change: o.change === 'changed' ? `${o.fieldCount} 处字段` : o.change === 'added' ? '新增' : '删除',
  }))
  return {
    value,
    meta: step('scheme_diff', `${city(a)} → ${city(b)} · ${counts.changed} 项变化`, statusOf(provisional), [
      { label: '对比', value: `${a.label} → ${b.label}` },
      { label: '变化', value: `变更 ${counts.changed} · 新增 ${counts.added} · 删除 ${counts.removed} · 未变 ${counts.unchanged}` },
      ...(pending.length ? [{ label: '涉及代确认决策', value: pending.join('、') }] : []),
    ], {
      columns: [
        textColumn('object', '对象', '两个版本之间新增、删除或字段有差异的指标库对象。新增和变更取后一版本的名称，删除取前一版本。'),
        textColumn('kind', '类型', '对象种类：实体、度量、指标、目标、计分规则、汇总、评级规则、奖惩规则或覆盖规则。'),
        textColumn('change', '变化', '新增、删除，或变更了几处字段。字段数是两个版本同一对象去掉元信息后的差异条数。'),
      ],
      rows,
      totalRows: objects.length,
    }),
  }
}
