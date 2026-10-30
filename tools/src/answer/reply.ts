// `answer`: the four-part reply where the model only cites and the tool fills every number (render v2,
// docs/review-2026-10-29.md §6.1). Conclusion slots and table columns name cells, aggregates or formulas over the
// results of this conversation (tb_… tool tables, sql_… query results), library fields and engine traces; the values
// and their text come from those sources. A number the model types into the conclusion is refused. Data-source
// labels, provisional decisions and date-range trials are added by the tool, not left to the model.
import type { AssumptionItem, DsaComponent, RenderMeta, RiskItem, TaggedNumber } from '@dsa/fixtures'
import type { LibraryDoc, LibraryIndexEntry } from '@dsa/library-host/client'
import { notFound, type Args, type ToolOutcome } from '../handlers.ts'
import { checkRenderAssumptions } from '../render-check.ts'
import { REPLY_RULE, treeOf } from '../run-cards.ts'
import { baselineOf, loadRun, pickEntry, SAMPLE_NOTE, type RunServices } from '../run-util.ts'
import { inSession } from '../session-scope.ts'
import { rangeOfInput } from '../warehouse.ts'
import { libSlotsFor } from './quotes.ts'
import { fillSlots, type SlotValue } from './slots.ts'
import { sourceOf, type Got, type SourceTable } from './sources.ts'
import { buildTable } from './tables.ts'

type Spec = Record<string, unknown>
const isRecord = (v: unknown): v is Spec => typeof v === 'object' && v !== null && !Array.isArray(v)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

const KINDS = new Set(['mapping', 'scope', 'premise', 'change'])
const LEVELS = new Set(['error', 'warning', 'info'])

/**
 * Digits that are not data: dates, months, ids, section and issue numbers, station names such as 花都048站 (the same
 * list the guards use for render).
 */
const NOT_DATA = [
  // first, whole: a date span (10/1–10/31) and a list of sections (按 5.4/5.5)
  /(?<![\d.])\d{1,2}\/\d{1,2}(?:\s*[–—~至\-]\s*\d{1,2}\/\d{1,2})?(?![\d.])/g,
  /(?:第|按|见|参见|依据|方案|条款)\s*\d+(?:\.\d+)+(?:\s*[/、和与及]\s*\d+(?:\.\d+)+)+/gu,
  /(?<=[一-鿿])\d{3}站/g, /\d{4}-\d{1,2}(?:-\d{1,2})?/g, /\d{1,2}-\d{1,2}/g, /\d+(?:\.\d+)*\s*[月日号年周]/g, /#\d+/g, /[A-Za-z_]+\d*[A-Za-z_\d]*/g,
  /(?:第|附则|疑点|章节|小节|见|按|参见|依据)\s*\d+(?:\.\d+)*/g,
  // a section of the scheme (方案 5.4、第 3.2 条): a reference, not a figure
  /(?:方案|条款|章)\s*\d+(?:\.\d+)+/g,
  // the label of a duration or distance band (超时 8–30 分钟档, 60 分钟以上, 2.1km 以内): a name, not a figure
  /\d+(?:\.\d+)?\s*(?:[–—\-~至到]\s*\d+(?:\.\d+)?\s*)?(?:分钟|km|公里)\s*(?:以上|以内|以下|档|段)/gu,
  /\d+(?:\.\d+)?\s*[–—~至到]\s*\d+(?:\.\d+)?\s*(?:分钟|km|公里)/gu,
  // a band or window the scheme names (改善 10% 那档, 新开站 15 天内): a name, not a figure
  /\d+(?:\.\d+)?\s*[%％]\s*(?:那|这|一)?档/gu, /\d+\s*天\s*(?:以内|之内|内)/gu,
  // a score band written as a range (60–80 分); a line (低于 80 分) is a figure and takes a lib slot
  /\d+\s*[–—\-~至到]\s*\d+\s*分/gu,
  // a band without its unit (超时 8至30、30–60)
  /\d+(?:\.\d+)?\s*[–—~至]\s*\d+(?:\.\d+)?/gu,
]

/** Numbers written straight into the conclusion, names that hold digits (2.1km以内单均配送时长, 天河1站) set aside. */
function typedNumbers(text: string, names: readonly string[]): string[] {
  let rest = text.replace(/\{[^{}]*\}/g, ' ')
  for (const name of [...names].sort((a, b) => b.length - a.length)) if (name) rest = rest.split(name).join(' ')
  for (const pattern of NOT_DATA) rest = rest.replace(pattern, ' ')
  return rest.match(/\d+(?:[.,]\d+)*\s*[%％]?/g)?.map(s => s.trim()) ?? []
}

/** A placeholder followed by the unit its number already shows ({低分}分 → 85.3 分): the second unit is dropped. */
function dropRepeatedUnits(text: string, numbers: Readonly<Record<string, TaggedNumber>>): string {
  return text.replace(/\{([^{}]+)\}(\s*)(%|％|分钟|分|元|单|个|站|天|次|人)/gu, (whole, name: string, _space: string, unit: string) => {
    const shown = numbers[name]?.text ?? ''
    return shown.endsWith(unit) || (unit === '％' && shown.endsWith('%')) ? `{${name}}` : whole
  })
}

function assumptionsOf(raw: unknown, errors: string[]): AssumptionItem[] {
  return list(raw).flatMap((item, i): AssumptionItem[] => {
    if (typeof item === 'string' && item.trim()) return [{ kind: 'premise', text: item.trim(), confirmed: false }]
    if (!isRecord(item) || !str(item.text)) { errors.push(`assumptions[${i}]：写 { kind, text }，kind 是 mapping、scope、premise、change 之一`); return [] }
    const kind = str(item.kind) || 'premise'
    // a kind outside the four (data, source…) is still a premise the answer rests on
    return [{ kind: (KINDS.has(kind) ? kind : 'premise') as AssumptionItem['kind'], text: str(item.text), confirmed: item.confirmed === true }]
  })
}

function risksOf(raw: unknown, errors: string[]): RiskItem[] {
  return list(raw).flatMap((item, i): RiskItem[] => {
    if (typeof item === 'string' && item.trim()) return [{ level: 'warning', title: item.trim(), detail: '' }]
    if (!isRecord(item) || !str(item.title)) { errors.push(`risks[${i}]：写 { level, title, detail }，level 是 error、warning、info 之一`); return [] }
    const level = str(item.level) || 'warning'
    if (!LEVELS.has(level)) { errors.push(`risks[${i}].level「${level}」不是 error、warning、info 之一`); return [] }
    return [{ level: level as RiskItem['level'], title: str(item.title), detail: str(item.detail) }]
  })
}

function estimatesOf(raw: unknown, errors: string[]): AssumptionItem[] {
  return list(raw).flatMap((item, i): AssumptionItem[] => {
    const text = isRecord(item) ? str(item.text) : str(item)
    const basis = isRecord(item) ? str(item.basis) : ''
    if (!text) { errors.push(`estimates[${i}]：写 { text, basis }`); return [] }
    if (!basis) { errors.push(`estimates[${i}]：估计要写 basis（怎么估出来的）`); return [] }
    return [{ kind: 'premise', text: `推断：${text}（依据：${basis}）`, confirmed: false }]
  })
}

/** What the decision table says about a key, shortened for the assumptions list. */
function decisionText(svc: RunServices, period: string, key: string): string {
  const table = svc.store.decisions(period) as { decisions?: { key?: string; decision?: string }[]; interpretations?: { key?: string; decision?: string }[] } | null
  const found = [...(table?.decisions ?? []), ...(table?.interpretations ?? [])].find(d => d.key === key)?.decision
  return typeof found === 'string' ? (found.length > 80 ? `${found.slice(0, 80)}…` : found) : ''
}

/** Build the card. Errors are collected across slots, tables and lists, so one call reports them all. */
export async function answer(svc: RunServices, args: Args): Promise<ToolOutcome> {
  const errors: string[] = []
  const cache = new Map<string, Got<SourceTable>>()
  const cited = new Map<string, SourceTable>()
  const source = (id: unknown): Got<SourceTable> => {
    const key = typeof id === 'string' ? id.trim() : String(id)
    let got = cache.get(key)
    if (!got) { got = sourceOf(svc, id); cache.set(key, got) }
    if (got.ok) cited.set(got.value.id, got.value)
    return got
  }

  // tables first: the library a lib slot reads is the one of the runs they cite
  const evidence: DsaComponent[] = []
  const emptyTables: string[] = []
  const droppedColumns: string[] = []
  const tableCells: TaggedNumber[] = []
  list(args.tables).forEach((spec, i) => {
    const built = buildTable(spec, `tables[${i}]`, source)
    if (!built.ok) { if (built.empty) emptyTables.push(built.empty); errors.push(...built.errors); return }
    evidence.push(built.value.component)
    droppedColumns.push(...built.value.dropped)
    tableCells.push(...built.value.cells)
  })

  const given = str(args.versionId) || str(args.city)
  const entryOf = (): LibraryIndexEntry | null => {
    if (given) return pickEntry(svc.store, args)
    for (const s of cited.values()) {
      const loaded = s.runId ? loadRun(svc, s.runId) : null
      if (loaded) return loaded.entry
    }
    return pickEntry(svc.store, args)
  }
  const notes: string[] = []
  const filled = fillSlots(args.slots, { svc, source, notes, library: (): LibraryDoc | null => { const e = entryOf(); return e ? svc.store.doc(e.versionId) : null } })
  errors.push(...filled.errors)

  const conclusionSpec = isRecord(args.conclusion) ? args.conclusion : { text: args.conclusion }
  let text = str(conclusionSpec.text)
  if (!text) errors.push('conclusion：写 1–3 句结论，数和名字写成 {槽位}，在 slots 里说明从哪取')
  const used = [...new Set([...text.matchAll(/\{([^{}]+)\}/g)].map(m => m[1]!.trim()))]
  const slotNames = isRecord(args.slots) ? Object.keys(args.slots) : []
  for (const name of used) if (!slotNames.includes(name)) errors.push(`conclusion 里的 {${name}} 没有槽位${slotNames.length ? `（slots 里有：${slotNames.join('、')}）` : '：在 slots 里写它从哪取'}`)

  const entry = entryOf()
  const doc = entry ? svc.store.doc(entry.versionId) : null
  // names that hold digits are not numbers: station and item names of the cited results, library names
  const names = [
    ...[...cited.values()].flatMap(s => s.rows.flatMap(r => Object.values(r).filter((c): c is string => typeof c === 'string' && /\d/.test(c)))),
    // band headers of the cited results (低于 60 分, 60–80 分)
    ...[...cited.values()].flatMap(s => s.columns.map(c => c.label).filter(l => /\d/.test(l))),
    ...(doc ? [...(doc.metrics ?? []), ...(doc.measures ?? []), ...(doc.scoringRules ?? [])].flatMap((o: any) => [o.name, o.item].filter((n: unknown): n is string => typeof n === 'string' && /\d/.test(n))) : []),
    ...Object.values(filled.values).flatMap(v => (v.kind === 'text' ? [v.text] : [])),
  ]
  const typed = text ? typedNumbers(text, names) : []
  if (typed.length) {
    const unique = [...new Set(typed)]
    // a figure the scheme states: name the library fields that hold it
    const quotable = doc ? unique.flatMap(t => { const at = libSlotsFor(doc, t); return at.length ? [`${t} 可写 ${at.join(' 或 ')}`] : [] }) : []
    errors.push(`conclusion 里直接写了数 ${unique.join('、')}：每个数都写成 {槽位}，在 slots 里写它取自哪个结果的哪一格、哪种汇总或哪个库字段；方案里的分数线用 lib 槽位${quotable.length ? `。如果是方案里的数，库里有：${quotable.join('；')}` : ''}`)
  }

  const assumptions = [...assumptionsOf(args.assumptions, errors), ...estimatesOf(args.estimates, errors)]
  const risks = risksOf(args.risks, errors)
  if (droppedColumns.length) risks.push({ level: 'info', title: '有的列结果里没有', detail: `${droppedColumns.join('、')}不是所引用结果的列，卡片里不列出。` })
  for (const title of emptyTables) risks.push({ level: 'info', title: `「${title}」按条件没有行`, detail: '这张表按所写的条件一行也没有，卡片里不列出。' })
  // a card with no number and no table is a statement (库里和数仓里都没有这个数据): allowed, and labelled as such
  if (!evidence.length && !used.length && !emptyTables.length) risks.push({ level: 'info', title: '文字说明，没有引用计算结果', detail: '结论里没有数字，也没有表格；它说明的是查过的范围和结论，不是计算结果。' })
  if (errors.length) return notFound('answer', `answer 没有生成卡片，请按下面逐条改正后重新调用：\n- ${errors.join('\n- ')}`)

  // conclusion: names go into the text, numbers stay placeholders the card opens
  const numbers: Record<string, TaggedNumber> = {}
  text = text.replace(/\{([^{}]+)\}/g, (whole, raw: string) => {
    const name = raw.trim()
    const value = filled.values[name] as SlotValue | undefined
    if (!value) return whole
    if (value.kind === 'text') return value.text
    numbers[name] = value.number
    return `{${name}}`
  })
  text = dropRepeatedUnits(text, numbers)
  const shownText = text.replace(/\{([^{}]+)\}/g, (whole, name: string) => numbers[name]?.text ?? whole)

  // what the card rests on: runs and traces of the cells it shows
  const traced = [...Object.values(numbers), ...tableCells].filter(n => n.trace && n.run)
  const traceIds = [...new Set(traced.map(n => n.trace!))]
  const runIds = [...new Set([...[...cited.values()].flatMap(s => (s.runId ? [s.runId] : [])), ...traced.map(n => n.run!)])]
  const primary = runIds[0] ? loadRun(svc, runIds[0]) : null

  // 计算过程 trees for the traces the model asks to explain
  for (const [i, item] of list(args.explain).entries()) {
    const trace = isRecord(item) ? str(item.trace) : str(item)
    const runId = isRecord(item) && str(item.run) ? str(item.run) : runIds[0] ?? ''
    const loaded = runId ? loadRun(svc, runId) : null
    const node = loaded ? (loaded.run.result as any).traces?.[trace] : null
    if (!loaded || !node) return notFound('answer', `explain[${i}]：运行 ${runId || '（无）'} 里没有 trace ${trace || '（空）'}`)
    const { explain } = await svc.proposalService.pipeline()
    const root = explain(loaded.run.result.traces, trace)
    if (!root) continue
    const objectNames = new Map<string, string>()
    for (const group of [loaded.doc.measures, loaded.doc.metrics, loaded.doc.scoringRules, loaded.doc.overrides]) for (const o of (group ?? []) as any[]) objectNames.set(o.id, o.name ?? o.item ?? o.id)
    evidence.push({ type: 'tree', title: `计算过程 · ${loaded.run.stationNames[trace.split('/')[0] ?? ''] ?? trace}`, root: treeOf(root, objectNames, loaded.run.id, 2) })
    traceIds.push(root.id)
  }

  // labels the tool adds: data source, date-range trial, provisional decisions, user-given numbers
  const sources = [...cited.values()]
  const said = (pattern: RegExp) => risks.some(r => pattern.test(r.title)) || assumptions.some(a => pattern.test(a.text))
  const autoAssumptions: AssumptionItem[] = []
  const autoRisks: RiskItem[] = []
  if (sources.some(s => s.sample) && !said(/样例/)) {
    autoAssumptions.push({ kind: 'scope', text: SAMPLE_NOTE, confirmed: false })
    autoRisks.push({ level: 'warning', title: '样例数据，不是真实结果', detail: '数字来自内置样例城市，只能当作假设。' })
  }
  if (sources.some(s => s.synthetic) && !said(/合成/)) {
    autoAssumptions.push({ kind: 'scope', text: '数据来自合成数仓（scripts/synthetic/ 生成），映射只在合成数据上验证过；结果不能当作考核结果。', confirmed: false })
    autoRisks.push({ level: 'warning', title: '合成数据，不是真实结果', detail: '合成数仓按映射生成，结论只说明计算过程，不代表真实经营情况。' })
  }
  if (sources.some(s => s.tool === 'sql_query') && !said(/自由查询|临时口径/)) {
    autoRisks.push({ level: 'info', title: '含自由查询结果（临时口径）', detail: 'sql_query 的结果没有经过指标库口径；点开表头可以看查询和字段。' })
  }
  for (const runId of runIds) {
    const loaded = loadRun(svc, runId)
    const range = loaded ? rangeOfInput(loaded.run.input) : null
    if (range && !said(/区间试算/)) autoAssumptions.push({ kind: 'scope', text: `日期区间试算（${range.from} 至 ${range.to}），不是月度考核结果。`, confirmed: false })
    const baseline = loaded ? baselineOf(svc, loaded.run) : null
    if (baseline?.kind === 'settlement' && !said(/结算批次/)) {
      const at = baseline.settlement.history.at(-1)?.at.slice(0, 10) ?? ''
      autoAssumptions.push({ kind: 'scope', text: `基于已发布的结算批次 ${baseline.settlement.id}（${at} 发布，输入已冻结）。`, confirmed: true })
    } else if (baseline?.kind === 'trial' && !said(/试算/)) {
      autoAssumptions.push({ kind: 'scope', text: baseline.published
        ? `试算：按当前数据计算，不是本月已发布的结算批次 ${baseline.published.id}。`
        : '试算：本月还没有发布结算批次，数据按当前数据源实时计算。', confirmed: false })
    }
  }
  const keys = new Set<string>()
  for (const n of traced) {
    const loaded = loadRun(svc, n.run!)
    for (const key of ((loaded?.run.result as any)?.traces?.[n.trace!]?.decisionKeys ?? []) as string[]) keys.add(key)
  }
  const premise = (key: string): AssumptionItem => ({ kind: 'premise', text: `代确认口径 ${key}：${entry ? decisionText(svc, entry.period, key) : ''}`, confirmed: false })
  const pending = entry ? svc.store.pendingKeys(entry.period, [...keys]) : []
  for (const note of notes) autoAssumptions.push({ kind: 'premise', text: note, confirmed: false })

  const label = sources.map(s => s.dataLabel)[0] ?? (primary ? '运行结果' : '')
  const meta: RenderMeta = {
    kind: 'dsa/render',
    scheme: entry?.label ?? '',
    batch: `${label}${primary ? ` · ${primary.run.id}` : sources.some(s => s.tool === 'sql_query') ? ' · 自由查询' : ''}`,
    conclusion: { text, numbers },
    evidence,
    assumptions: [...assumptions, ...autoAssumptions, ...pending.filter(k => !assumptions.some(a => a.text.includes(k))).map(premise)],
    risks: [...risks, ...autoRisks],
    traces: {},
    ...(primary ? { runId: primary.run.id } : {}),
    ...(traceIds.length ? { traceIds } : {}),
  }
  // objects the conclusion and the tables name: their provisional decisions are listed too
  const check = checkRenderAssumptions(svc.store, { components: [{ type: 'conclusion', text: shownText }] }, { meta })
  const withMissing: RenderMeta = check.missing.length ? { ...meta, assumptions: [...meta.assumptions, ...check.missing.map(premise)] } : meta
  return {
    value: {
      rendered: ['conclusion', ...evidence.map(e => e.type)],
      conclusion: shownText,
      ...(primary ? { runId: primary.run.id } : {}),
      cited: sources.map(s => s.id),
      reply: REPLY_RULE,
    },
    meta: withMissing,
  }
}

/** The tool entry: runs in the conversation's scope so only its own results can be cited. */
export function answerReply(svc: RunServices, args: Args, session: string): Promise<ToolOutcome> {
  return inSession(session, () => answer(svc, args))
}

