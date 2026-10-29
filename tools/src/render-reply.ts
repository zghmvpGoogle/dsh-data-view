// `render` when the model does not cite a metric_compute / score_compute result id.
// Components are turned into a RenderMeta as given (conclusion, evidence, assumptions, risks). Every `run` must
// exist in the run store and every `trace` must be a key of that run's result.traces; misses are listed, never
// dropped. Sample and synthetic runs add a data-source assumption and a 不是真实结果 risk when the model omitted
// them. Provisional decision keys follow checkRenderAssumptions. No fixture reply.
import type { AssumptionItem, CellValue, DsaComponent, NumberTag, RenderMeta, RiskItem, TaggedNumber, TreeNode } from '@dsa/fixtures'
import type { LibraryIndexEntry, RunRecord } from '@dsa/library-host/client'
import { provenanceForRun, type Provenance } from './compute.ts'
import { notFound, type Args, type ToolOutcome } from './handlers.ts'
import { displayTolerance } from './column-formula.ts'
import { bindingProblem, hasBinding } from './conclusion-binding.ts'
import { hasObject, quotedProblem } from './quoted-values.ts'
import { checkRenderAssumptions } from './render-check.ts'
import { bareLabel, citedSqlResults, citedToolTables, namedSqlResults, resolveColumns } from './render-columns.ts'
import { groundProse, type ProseGround } from './render-prose.ts'
import { sqlColumnRef, sqlResultsFor, type SqlResult } from './sql-results.ts'
import { numberOfText, shownNumber, toolColumnRef, toolTablesFor } from './tool-tables.ts'
import { currentSession, inSession } from './session-scope.ts'
import { citedResultIds, renderFromRuns, REPLY_RULE } from './run-cards.ts'
import { loadRun, parseResultId, stationOf, type RunServices } from './run-util.ts'

const TAGS: readonly NumberTag[] = ['computed', 'quoted', 'temporary', 'sampled', 'inferred', 'assumed']
const ASSUMPTION_KINDS = ['mapping', 'scope', 'premise', 'change'] as const
const RISK_LEVELS = ['error', 'warning', 'info'] as const
const STATUSES = ['ok', 'warning', 'danger', 'info', 'neutral'] as const
const EVIDENCE = new Set(['table', 'tree', 'graph', 'trend', 'bars', 'distribution', 'process'])
const GRAPH_KINDS = new Set(['table', 'measure', 'metric', 'score'])
const RUN_ID = /^run-[0-9a-f]{12}$/

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isTag = (v: string): v is NumberTag => (TAGS as readonly string[]).includes(v)
const isKind = (v: string): v is AssumptionItem['kind'] => (ASSUMPTION_KINDS as readonly string[]).includes(v)
const isLevel = (v: string): v is RiskItem['level'] => (RISK_LEVELS as readonly string[]).includes(v)
const isStatus = (v: string): v is 'ok' | 'warning' | 'danger' | 'info' | 'neutral' => (STATUSES as readonly string[]).includes(v)

interface Problem { where: string; what: string }
interface Cite { where: string; run?: string; trace?: string }
interface Ready { run: RunRecord; entry: LibraryIndexEntry; p: Provenance }

const runField = (node: Record<string, unknown>): string => {
  const run = typeof node.run === 'string' ? node.run.trim() : ''
  return run || (typeof node.runId === 'string' ? node.runId.trim() : '')
}
const traceField = (node: Record<string, unknown>): string => {
  const trace = typeof node.trace === 'string' ? node.trace.trim() : ''
  return trace || (typeof node.traceId === 'string' ? node.traceId.trim() : '')
}

function hasRunField(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasRunField)
  if (!isRecord(node)) return false
  if (runField(node)) return true
  return Object.values(node).some(hasRunField)
}

/** Numbers, series, distributions and processes that claim a run or a trace. A parent `run` is inherited. */
function collect(node: unknown, path: string, ancestorRun: string, out: Cite[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, i) => collect(item, `${path}[${i}]`, ancestorRun, out))
    return
  }
  if (!isRecord(node)) return
  const ownRun = runField(node)
  const trace = traceField(node)
  const run = ownRun || ancestorRun
  const series = Array.isArray(node.values)
  const shaped = node.type === 'distribution' || node.type === 'process' || series || typeof node.v === 'number'
  if (trace || (shaped && ownRun)) out.push({ where: path, ...(run ? { run } : {}), ...(trace ? { trace } : {}) })
  const next = ownRun || ancestorRun
  for (const [key, value] of Object.entries(node)) {
    if (key === 'run' || key === 'runId' || key === 'trace' || key === 'traceId') continue
    if (isRecord(value) || Array.isArray(value)) collect(value, `${path}.${key}`, next, out)
  }
}

/** Columns whose from is a result id (res_…@run-… / sc_…@run-…): the id cites its run, so the column needs no other cite. */
function fromResultCites(node: unknown, path: string, out: Cite[]): void {
  if (Array.isArray(node)) { node.forEach((item, i) => fromResultCites(item, `${path}[${i}]`, out)); return }
  if (!isRecord(node)) return
  const parsed = parseResultId(node.from)
  if (parsed) out.push({ where: `${path}.from`, run: parsed.runId })
  for (const [key, value] of Object.entries(node)) if (isRecord(value) || Array.isArray(value)) fromResultCites(value, `${path}.${key}`, out)
}

function verify(svc: RunServices, cites: readonly Cite[]): { problems: Problem[]; runs: Map<string, Ready> } {
  const problems: Problem[] = []
  const runs = new Map<string, Ready>()
  const missing = new Set<string>()
  const seen = new Set<string>()
  for (const cite of cites) {
    const key = `${cite.where}\0${cite.run ?? ''}\0${cite.trace ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    if (!cite.run) {
      problems.push({ where: cite.where, what: `trace ${cite.trace ?? '（空）'} 没有 run，无法在运行里核对。请把 station_diagnose / score_simulate / metric_compute / score_compute 返回的 runId 写到 run。` })
      continue
    }
    if (!RUN_ID.test(cite.run)) {
      problems.push({ where: cite.where, what: `run ${cite.run} 不是 run-… 形式的运行 id。` })
      continue
    }
    if (missing.has(cite.run)) {
      problems.push({ where: cite.where, what: `运行 ${cite.run} 不存在或已被清理。` })
      continue
    }
    let ready = runs.get(cite.run)
    if (!ready) {
      const found = loadRun(svc, cite.run)
      if (!found) {
        missing.add(cite.run)
        problems.push({ where: cite.where, what: `运行 ${cite.run} 不存在或已被清理。` })
        continue
      }
      ready = { run: found.run, entry: found.entry, p: provenanceForRun(found.run, null) }
      runs.set(cite.run, ready)
    }
    // a run with no trace (奖金 from score_simulate, a count over stations) only labels the data: nothing to check
    if (!cite.trace) continue
    const traces = ready.run.result?.traces ?? {}
    if (!Object.hasOwn(traces, cite.trace)) {
      problems.push({ where: cite.where, what: `运行 ${cite.run} 的 result.traces 里没有 trace ${cite.trace}。` })
    }
  }
  return { problems, runs }
}

function dataLabel(p: Provenance): string {
  if (p.kind === 'sample') return '样例数据'
  if (p.synthetic) return '合成数据'
  return '数仓'
}

function tagFor(run: string, runs: ReadonlyMap<string, Ready>, given: string): NumberTag | string {
  if (given && !isTag(given)) return `tag「${given}」不是 computed、quoted、temporary、sampled、inferred、assumed 之一`
  if (given && isTag(given)) return given
  const p = runs.get(run)?.p ?? [...runs.values()][0]?.p
  return p && p.label !== 'assumed' ? 'computed' : 'assumed'
}

/**
 * The card shows a number's text, not its v, so the text must be v as shown: one number, equal to v at the
 * precision written (84.8 分 for 84.78, 6.31% for 0.0631). Null when it is; else why not, in Chinese.
 */
function shownTextProblem(v: number, text: string): string | null {
  const hits = [...text.matchAll(/[+\-−]?\d[\d,]*(?:\.\d+)?/gu)].map(hit => hit[0])
  const write = `卡片上显示的是 text，要写成 v 按显示精度写出来的样子（如 ${shownNumber(v)}），只放这一个数`
  if (!hits.length) return `text「${text}」里没有数（${write}；不要写占位符或汉字数字）`
  if (hits.length > 1) return `text「${text}」里有 ${hits.length} 个数（${write}；别的文字写进正文）`
  const raw = hits[0] as string
  const n = Number(raw.replaceAll(',', '').replace('−', '-'))
  const dot = raw.indexOf('.')
  const tolerance = 0.5 * 10 ** -(dot < 0 ? 0 : raw.length - dot - 1) + 1e-9 * Math.max(1, Math.abs(v))
  const scale = /万/u.test(text) ? 10000 : 1
  const percent = /[%％]/u.test(text)
  const shows = [n * scale, ...(percent ? [n / 100] : [])]
  if (shows.some(value => Math.abs(value - v) <= tolerance * (value === n / 100 && percent ? 0.01 : scale))) return null
  return `text「${text}」显示的数和 v ${shownNumber(v)} 不一致（${write}）`
}

/** @param checkValue - false for table cells: resolveColumns checks them column by column, with the column's name. */
function taggedFrom(node: Record<string, unknown>, where: string, runs: ReadonlyMap<string, Ready>, checkValue = true): TaggedNumber | string {
  if (typeof node.v !== 'number' || !Number.isFinite(node.v)) return `${where} 缺少有限的 v`
  const run = runField(node)
  const trace = traceField(node)
  const tag = tagFor(run, runs, typeof node.tag === 'string' ? node.tag.trim() : '')
  if (!isTag(tag)) return `${where}：${tag}`
  const text = typeof node.text === 'string' ? node.text : undefined
  const shown = text !== undefined ? shownTextProblem(node.v, text) : null
  if (shown) return `${where}：${shown}`
  const ready = checkValue && trace && run ? runs.get(run) : undefined
  if (ready) {
    const wrong = traceValueProblem(ready.run, run, trace, node.v, text)
    if (wrong) return `${where}：${wrong}`
  }
  // a run is kept only with its trace: without one, the number cannot open a calculation
  return { v: node.v, tag, ...(text !== undefined ? { text } : {}), ...(trace ? { trace, ...(run ? { run } : {}) } : {}) }
}

/**
 * A number that carries a trace must be a value of that step: the trace's own value, for a score its item's
 * weight, effective weight or loss (station_diagnose puts losses on the score trace), or a number in a tool table
 * row of the run that shows that trace. Anything else only borrows the trace. Null when it is one of them.
 */
function traceValueProblem(run: RunRecord, runId: string, traceId: string, v: number, text: string | undefined): string | null {
  const trace = (run.result as any)?.traces?.[traceId]
  if (!trace) return null
  const values: number[] = []
  if (typeof trace.value === 'number') values.push(trace.value)
  if (trace.kind === 'score') {
    for (const score of (run.result as any)?.scores ?? []) {
      for (const item of score.items ?? []) {
        if (item.score?.trace !== traceId) continue
        for (const w of [item.weight, item.effectiveWeight]) if (typeof w === 'number') values.push(w)
        if (typeof item.effectiveWeight === 'number' && typeof item.score.value === 'number') values.push(item.effectiveWeight * (100 - item.score.value) / 100)
      }
    }
  }
  // a tool table row that shows this trace: its numbers are that item's (诊断表的失分、区域中位数、差 sit beside the score)
  for (const table of toolTablesFor([runId])) {
    for (const row of table.rows) {
      const cells: unknown[] = Object.values(row)
      if (!cells.some(cell => isRecord(cell) && cell.trace === traceId)) continue
      for (const cell of cells) {
        const value = isRecord(cell) && typeof cell.v === 'number' ? cell.v : typeof cell === 'string' ? numberOfText(cell) : typeof cell === 'number' ? cell : null
        if (value !== null) values.push(value)
      }
    }
  }
  const tolerance = displayTolerance(v, text) + 1e-9 * Math.max(1, Math.abs(v))
  // a percent written as 85.8 (text 85.8%) is the same number as 0.858
  const percent = text !== undefined && /[%％]/.test(text)
  if (!values.length || values.some(value => Math.abs(value - v) <= tolerance || (percent && Math.abs(value * 100 - v) <= tolerance))) return null
  return `写的是 ${text ?? v}，但 trace ${traceId} 在运行 ${runId} 里是 ${values.map(value => String(Math.round(value * 1e6) / 1e6)).join(' / ')}。trace 只能挂在它自己的数上；算出来的数写成表格的 formula 列，或不带 trace 只写 tag`
}

/** A quoted conclusion number under ref, checked in the library versions of the reply's runs; null when it is there or no run knows the ref. */
function quotedRefProblem(svc: RunServices, runs: ReadonlyMap<string, Ready>, ref: string, v: number, text: string | undefined): string | null {
  let first: string | null = null
  for (const versionId of new Set([...runs.values()].map(item => item.entry.versionId))) {
    const doc = svc.store.get(versionId)
    if (!doc) continue
    const id = hasObject(doc, ref) ? ref : svc.store.resolveColumn(doc, ref) ?? ref
    const problem = quotedProblem(doc, id, v, text)
    if (problem === null) return null
    first ??= problem
  }
  return first
}

/** Why a conclusion number tagged computed or temporary, with no trace, from or formula, is refused. */
function unboundNumber(tag: NumberTag): string {
  return `tag ${tag} 说这个数是${tag === 'computed' ? '指标库算的' : '查询查出来的'}，但它没有 trace，也没有用 from 或 formula 写明出处，门禁核对不了。`
    + '指标库算的数带 trace 和 run；查询或工具表里的一个数写 from（"sql_…:列名" 或 "tb_…:列名"）和 row（那一行的站点名等文字，结果只有一行时不写）；'
    + '行数、合计、平均、中位数写 formula，如 "count({sql_…:站点})"、"count({tb_…:总分} < 80)"、"sum({sql_…:缺口})"、"{sql_…:三段合计} ÷ {sql_…:超时单量}"；'
    + '自己估算或推理得到的数改标 inferred，在正文写明怎么得来的'
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

/** `{n} 个` where n's text is already `57 个` would read 57 个 个: drop the unit the text repeats. */
export function withoutRepeatedUnit(text: string, key: string, shown: string | undefined): string {
  const unit = /[^\d.,%\s–-]+$/.exec(shown?.trim() ?? '')?.[0]
  if (!unit) return text
  return text.split(`{${key}}`).map((part, i) => (i > 0 && part.replace(/^\s*/, '').startsWith(unit) ? part.replace(/^\s*/, '').slice(unit.length) : part)).join(`{${key}}`)
}

function cellOf(cell: unknown, where: string, runs: ReadonlyMap<string, Ready>): Parsed<CellValue> {
  if (typeof cell === 'string') return { ok: true, value: cell }
  if (typeof cell === 'number') return { ok: false, error: `${where} 是裸数字 ${cell}，请写成 { v, text, tag, trace, run }` }
  if (cell === null || cell === undefined) return { ok: true, value: '—' }
  if (!isRecord(cell)) return { ok: false, error: `${where} 不是单元格` }
  if (typeof cell.v === 'number' || traceField(cell) || runField(cell)) {
    const tagged = taggedFrom(cell, where, runs, false)
    return typeof tagged === 'string' ? { ok: false, error: tagged } : { ok: true, value: tagged }
  }
  if (typeof cell.status === 'string' && typeof cell.text === 'string') {
    if (!isStatus(cell.status)) return { ok: false, error: `${where}.status 必须是 ok、warning、danger、info、neutral` }
    return { ok: true, value: { status: cell.status, text: cell.text } }
  }
  if (cell.v === null) return { ok: true, value: typeof cell.text === 'string' && cell.text ? cell.text : '—' }
  // words written like a number ({v: '低于 60 分', text, tag}) are a text cell
  if (typeof cell.v === 'string' || (cell.v === undefined && typeof cell.text === 'string')) {
    const words = [cell.text, cell.v].find((v): v is string => typeof v === 'string' && v.trim() !== '')
    return { ok: true, value: words ?? '—' }
  }
  return { ok: false, error: `${where} 不是文字、状态或带 tag / trace 的数字` }
}

function citedRuns(raw: Record<string, unknown>): string[] {
  const out: string[] = []
  const add = (value: unknown): void => {
    const id = typeof value === 'string' ? value.trim() : ''
    if (id && !out.includes(id)) out.push(id)
  }
  add(raw.run)
  add(raw.runId)
  if (!Array.isArray(raw.rows)) return out
  for (const row of raw.rows) {
    if (!isRecord(row)) continue
    for (const cell of Object.values(row)) {
      if (!isRecord(cell)) continue
      add(cell.run)
      add(cell.runId)
    }
  }
  return out
}

function treeNode(node: unknown, where: string, runs: ReadonlyMap<string, Ready>): TreeNode | string {
  if (!isRecord(node)) return `${where} 不是树节点`
  const label = typeof node.label === 'string' ? node.label : ''
  if (!label) return `${where} 缺少 label`
  if (!isRecord(node.value)) return `${where}.value 必须是带 v、tag、trace、run 的数字`
  const value = taggedFrom(node.value, `${where}.value`, runs)
  if (typeof value === 'string') return value
  const note = typeof node.note === 'string' ? node.note : typeof node.rule === 'string' ? node.rule : undefined
  const unit = typeof node.unit === 'string' ? node.unit : undefined
  const children: TreeNode[] = []
  if (Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i++) {
      const child = treeNode(node.children[i], `${where}.children[${i}]`, runs)
      if (typeof child === 'string') return child
      children.push(child)
    }
  }
  return { label, value, ...(unit !== undefined ? { unit } : {}), ...(note !== undefined ? { note } : {}), ...(children.length ? { children } : {}) }
}

const fromOf = (column: unknown): string | null => (isRecord(column) && typeof column.from === 'string' && column.from.trim() ? column.from.trim() : null)

/**
 * The tag a bare number gets in a column whose numbers render checks against their source: a query column's are
 * temporary, a tool column's or a formula's computed. Null for any other column, where a bare number is refused.
 */
function sourcedTag(column: unknown): NumberTag | null {
  const from = fromOf(column)
  if (from) return from.startsWith('sql_') ? 'temporary' : 'computed'
  return isRecord(column) && typeof column.formula === 'string' && column.formula.trim() ? 'computed' : null
}

/**
 * The rows of a table whose every column says `from` the same sql_query result or tool table, copied from it so the
 * model need not write them out, and the columns with the `from` a header-matched column was given. The model's
 * column objects are never written (dsh may hand them over frozen); the returned columns are copies. Null when the
 * columns do not all name one source.
 */
function copiedRows(columns: unknown, keys: readonly string[]): { rows: Record<string, unknown>[]; columns: unknown[] } | null {
  if (!Array.isArray(columns) || !columns.length) return null
  const froms = columns.map(fromOf)
  const ids = new Set(froms.filter((from): from is string => from !== null).map(from => from.split(/[:：]/)[0]))
  if (ids.size !== 1) return null
  // a column without from (排名区域, 站点) whose header the same result has is copied from it too
  const id = [...ids][0] as string
  const labelOf = (column: unknown): string => isRecord(column) ? [column.label, column.name, column.title, column.header].find((v): v is string => typeof v === 'string' && v !== '') ?? '' : ''
  const sameResult = (label: string): string | null => {
    for (const name of [...new Set([label, bareLabel(label)])].filter(Boolean)) {
      const ref = `${id}:${name}`
      const found = id.startsWith('sql_') ? sqlColumnRef(ref) : toolColumnRef(ref)
      if (found && !('error' in found)) return ref
    }
    return null
  }
  const inferred = froms.map((from, i) => from ?? sameResult(labelOf(columns[i])))
  if (inferred.some(from => from === null)) return null
  const completed = columns.map((column, i) => froms[i] === null && isRecord(column) ? { ...column, from: inferred[i] } : column)
  froms.splice(0, froms.length, ...inferred)
  const number = (v: number, tag: NumberTag) => ({ v, text: shownNumber(v), tag })
  const sql = froms.map(from => sqlColumnRef(from as string))
  if (sql.every(ref => ref && !('error' in ref))) {
    const refs = sql as { result: SqlResult; column: string }[]
    const rows = (refs[0] as { result: SqlResult }).result.rows.map(row => Object.fromEntries(keys.map((key, i) => {
      const value = row[(refs[i] as { column: string }).column]
      return [key, typeof value === 'number' ? number(value, 'temporary') : value ?? null]
    })))
    return { rows, columns: completed }
  }
  const tool = froms.map(from => toolColumnRef(from as string))
  if (tool.every(ref => ref && !('error' in ref))) {
    const refs = tool as Exclude<ReturnType<typeof toolColumnRef>, null | { error: string }>[]
    const rows = (refs[0] as (typeof refs)[number]).table.rows.map(row => Object.fromEntries(keys.map((key, i) => {
      const cell = row[(refs[i] as (typeof refs)[number]).column.key]
      return [key, typeof cell === 'number' ? number(cell, 'computed') : cell ?? null]
    })))
    return { rows, columns: completed }
  }
  return null
}

/**
 * What a bare number in the conclusion may stand for: the band lines of score_compute (60, 80, full marks) and the
 * grade lines of the cited runs' schemes; the station count of a cited run, or a station count in this session's
 * queries (a column named like 站数 or 站点数).
 */
function proseGround(svc: RunServices, runs: ReadonlyMap<string, Ready>, session: string): ProseGround {
  const lines = new Set<number>()
  const counts = new Map<number, NumberTag>()
  const weights = new Set<number>()
  const itemWeights = new Map<string, number>()
  const names = new Set<string>()
  for (const { run, entry } of runs.values()) {
    for (const v of [60, 80, 100]) lines.add(v)
    const doc = svc.store.doc(entry.versionId) as Record<string, unknown> | null
    const list = (key: string): Record<string, unknown>[] => (Array.isArray(doc?.[key]) ? (doc![key] as unknown[]).filter(isRecord) : [])
    for (const rule of list('gradeRules')) for (const line of Array.isArray(rule.lines) ? rule.lines.filter(isRecord) : []) {
      for (const v of [line.targetLine, line.safetyLine]) if (typeof v === 'number') lines.add(v)
    }
    for (const rule of list('scoringRules')) {
      if (typeof rule.weight !== 'number') continue
      weights.add(rule.weight)
      if (typeof rule.item === 'string') itemWeights.set(rule.item, rule.weight)
    }
    for (const key of ['metrics', 'measures', 'scoringRules', 'overrides', 'targets']) {
      for (const object of list(key)) for (const name of [object.name, object.item]) if (typeof name === 'string' && /\d/.test(name)) names.add(name)
    }
    const scores = (run.result as { scores?: unknown[] } | undefined)?.scores
    if (Array.isArray(scores)) counts.set(scores.length, 'computed')
  }
  for (const result of session ? sqlResultsFor(session) : []) {
    for (const column of result.columns.filter(c => /站(?:点)?数$/.test(bareLabel(c)))) {
      for (const row of result.rows) if (typeof row[column] === 'number' && !counts.has(row[column] as number)) counts.set(row[column] as number, 'temporary')
    }
  }
  return { lines, counts, weights, itemWeights, names: [...names] }
}

/** A table whose columns were refused: the gate counts refusals per table. */
interface TableRefusal { table: string; problems: string[] }

/**
 * Rows keyed by a tool's own field names (name, score) instead of the columns: when the columns no row fills and
 * the keys no column names are equally many, they are the same columns in the same order.
 */
function rekeyRows(columns: unknown, keys: readonly string[], rows: Record<string, CellValue>[]): void {
  if (!Array.isArray(columns) || !rows.length) return
  const unused = Object.keys(rows[0] ?? {}).filter(key => !keys.includes(key) && rows.every(row => row[key] !== undefined))
  if (!unused.length) return
  const empty = keys.filter(key => rows.every(row => row[key] === undefined))
  // a column with from or formula may be left empty on purpose: it counts only when every empty column is needed
  const unsourced = empty.filter(key => {
    const column = columns[keys.indexOf(key)]
    return !(isRecord(column) && ((typeof column.from === 'string' && column.from) || (typeof column.formula === 'string' && column.formula)))
  })
  const absent = [empty, unsourced].find(list => list.length === unused.length)
  if (!absent) return
  // a field that names one empty column (得分 → 现行得分) goes there; only fields naming no column pair by order, so
  // 失分 written before 得分 does not land under 现行得分
  const names = (key: string, column: string): boolean => key.length >= 2 && (column.includes(key) || key.includes(column))
  const target = new Map<string, string>()
  for (const key of unused) {
    const hits = absent.filter(column => names(key, column))
    if (hits.length === 1 && unused.filter(other => names(other, hits[0] as string)).length === 1) target.set(key, hits[0] as string)
  }
  const restKeys = unused.filter(key => !target.has(key))
  const restColumns = absent.filter(column => ![...target.values()].includes(column))
  if (restKeys.some(key => keys.some(column => names(key, column)))) return
  restKeys.forEach((key, j) => target.set(key, restColumns[j] as string))
  for (const row of rows) for (const [key, column] of target) { row[column] = row[key] as CellValue; delete row[key] }
}

/**
 * A row that names one station must carry that station's traces: a trace id starts with its station
 * (`G012/score/…`), so a score written under another station's name opens the wrong calculation. Rows naming no
 * station (考核项 rows of one station's diagnosis) or several stations are not checked, except that cells naming a
 * station by themselves must agree.
 */
function rowStationProblems(rows: readonly Record<string, CellValue>[], runs: ReadonlyMap<string, Ready>): string[] {
  const names = new Map<string, string>()
  for (const { run } of runs.values()) for (const [id, name] of Object.entries(run.stationNames ?? {})) names.set(id, name)
  if (!names.size) return []
  const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const idPattern = new Map([...names.keys()].map(id => [id, new RegExp(`(?:^|[^A-Za-z0-9])${escape(id)}(?![0-9])`)]))
  const problems: string[] = []
  rows.forEach((row, i) => {
    const words = Object.values(row).flatMap(cell => (typeof cell === 'string' ? [cell] : isRecord(cell) && !('v' in cell) && typeof cell.text === 'string' ? [cell.text] : []))
    // cells that are a station by themselves (站点 G012, 站点名称 南沙012站) must be the same station (baseline h02 r1
    // with the ids of two rows swapped showed G046 beside 南沙012站's scores)
    const exact = new Set(words.flatMap(word => [...names].filter(([id, name]) => word.trim() === id || word.trim() === name).map(([id]) => id)))
    if (exact.size > 1) {
      problems.push(`第 ${i + 1} 行同时写了 ${[...exact].map(id => `${names.get(id)}（${id}）`).join('、')}：一行的站点 ID 和站点名称要是同一个站`)
      return
    }
    const named = [...names].filter(([id, name]) => words.some(word => word.includes(name) || idPattern.get(id)!.test(word))).map(([id]) => id)
    if (named.length !== 1) return
    const station = named[0] as string
    for (const [key, cell] of Object.entries(row)) {
      const trace = isRecord(cell) && 'trace' in cell && typeof cell.trace === 'string' ? cell.trace : ''
      const owner = trace ? stationOf(trace) : ''
      if (!owner || owner === station || !names.has(owner)) continue
      problems.push(`第 ${i + 1} 行是 ${names.get(station)}，但「${key}」的 trace ${trace} 是 ${names.get(owner)}（${owner}）的。每一格的 trace 要是本行站点自己的`)
    }
  })
  return problems
}

/**
 * A row that names one assessment item (考核项 复合严重超时率) must carry that item's traces: swapping two item names
 * left each score under the other item, and the trace check alone let it pass (h12 r2). A trace counts as an item's
 * when its object is the item's scoring rule or that rule's metric; traces of other objects (总分) are not checked.
 * Rows that name a station are left to rowStationProblems.
 */
function rowItemProblems(svc: RunServices, rows: readonly Record<string, CellValue>[], runs: ReadonlyMap<string, Ready>): string[] {
  const ids = new Set<string>()
  const names: string[] = []
  for (const { run } of runs.values()) for (const [id, name] of Object.entries(run.stationNames ?? {})) { ids.add(id); names.push(String(name)) }
  const namesStation = (word: string): boolean => ids.has(word) || names.some(name => name.length >= 2 && word.includes(name))
  const problems: string[] = []
  rows.forEach((row, i) => {
    const words = Object.values(row).flatMap(cell => (typeof cell === 'string' ? [cell.trim()] : []))
    // a station's row (its 最大失分项 written as text) is the station check's; only rows of items are checked here
    if (words.some(namesStation)) return
    for (const [key, cell] of Object.entries(row)) {
      const traced = isRecord(cell) ? (cell as { trace?: unknown; run?: unknown }) : {}
      const trace = typeof traced.trace === 'string' ? traced.trace : ''
      if (!trace || typeof traced.run !== 'string') continue
      const ready = runs.get(traced.run)
      const doc = ready ? svc.store.get(ready.entry.versionId) : undefined
      if (!ready || !doc) continue
      const rules = (doc.scoringRules ?? []) as { id?: string; metric?: string; item?: string }[]
      const metricName = (id?: string): string | undefined => (doc.metrics as { id?: string; name?: string }[] | undefined)?.find(m => m.id === id)?.name
      const items = rules.filter(rule => rule.id && rule.item).map(rule => ({ item: rule.item as string, names: [rule.item, metricName(rule.metric)].filter(Boolean) as string[], objects: [rule.id, rule.metric].filter(Boolean) as string[] }))
      const named = items.filter(item => words.some(word => item.names.includes(word)))
      if (named.length !== 1) continue
      const object = String(((ready.run.result as any)?.traces ?? {})[trace]?.object ?? trace.split('/').at(-1) ?? '')
      const owner = items.find(item => item.objects.includes(object))
      if (!owner || owner.item === named[0]!.item) continue
      problems.push(`第 ${i + 1} 行是「${named[0]!.item}」，但「${key}」的 trace ${trace} 是「${owner.item}」的。每一格的 trace 要是本行考核项自己的`)
    }
  })
  return problems
}

function evidenceOf(svc: RunServices, raw: Record<string, unknown>, where: string, runs: ReadonlyMap<string, Ready>, fallbackRun: string, session = '', used?: Set<string>): DsaComponent | TableRefusal | string {
  const type = typeof raw.type === 'string' ? raw.type : ''
  const title = typeof raw.title === 'string' && raw.title ? raw.title : ''
  if (type === 'table') {
    const rows: Record<string, CellValue>[] = []
    // the same keys as render-columns specOf: a column's key, the string itself, else c<i>
    const keyOf = (c: unknown, i: number): string => {
      if (typeof c === 'string' && c) return c
      if (!isRecord(c)) return `c${i}`
      if (typeof c.key === 'string' && c.key) return c.key
      return [c.label, c.name, c.title, c.header].find((v): v is string => typeof v === 'string' && v !== '') ?? `c${i}`
    }
    const keys = Array.isArray(raw.columns) ? raw.columns.map(keyOf) : []
    const copied = Array.isArray(raw.rows) ? null : copiedRows(raw.columns, keys)
    const givenRows = Array.isArray(raw.rows) ? raw.rows : copied?.rows ?? null
    // copied rows come with copies of the columns that carry the inferred from; raw.columns is left as given
    const columnsIn: unknown = copied?.columns ?? raw.columns
    if (!givenRows) {
      // rows left out because a from does not resolve: say why, not that rows are missing
      const froms = Array.isArray(raw.columns) ? raw.columns.map(fromOf).filter((from): from is string => from !== null) : []
      const failed = froms.map(from => from.startsWith('sql_') ? sqlColumnRef(from) : toolColumnRef(from)).find(ref => ref && 'error' in ref)
      if (failed && 'error' in failed) return `${where}：${failed.error}`
      return `${where} 表格缺少 rows（每一列都写 from 同一个 sql_… 或 tb_… 结果时可以省略 rows，render 照结果填上）`
    }
    const tags = new Map(Array.isArray(columnsIn) ? columnsIn.flatMap((c, i) => { const tag = sourcedTag(c); return tag ? [[keys[i] as string, tag] as const] : [] }) : [])
    for (let i = 0; i < givenRows.length; i++) {
      // a row given as cells in column order is keyed by the columns
      const given = givenRows[i]
      const row = Array.isArray(given) && keys.length === given.length && keys.every(Boolean) ? Object.fromEntries(keys.map((key, k) => [key, given[k]])) : given
      if (!isRecord(row)) return `${where}.rows[${i}] 不是一行${Array.isArray(given) ? `：按列顺序写的行要和 columns 一样长（${keys.length} 列），或写成 { 列 key: 单元格 }` : ''}`
      const built: Record<string, CellValue> = {}
      for (const [key, given] of Object.entries(row)) {
        // a bare number in a column checked against its source or formula keeps that column's tag
        const tag = tags.get(key)
        const cell = typeof given === 'number' && tag ? { v: given, text: shownNumber(given), tag } : given
        const parsed = cellOf(cell, `${where}.rows[${i}].${key}`, runs)
        if (!parsed.ok) return parsed.error
        built[key] = parsed.value
      }
      rows.push(built)
    }
    rekeyRows(columnsIn, keys, rows)
    const built = resolveColumns(columnsIn, rows, where, { svc, runs, fallbackRun, tableRuns: citedRuns(raw), session })
    if ('problems' in built) return { table: title || '表格', problems: built.problems }
    for (const id of built.against) used?.add(id)
    for (const [key, cells] of Object.entries(built.filled)) cells.forEach((cell, i) => { if (rows[i]) rows[i][key] = cell })
    const mixed = [...rowStationProblems(rows, runs), ...rowItemProblems(svc, rows, runs)]
    if (mixed.length) return { table: title || '表格', problems: mixed }
    const columns = built.columns
    const resultId = typeof raw.resultId === 'string' && raw.resultId ? raw.resultId : fallbackRun || 'trace'
    const totalRows = typeof raw.totalRows === 'number' && Number.isFinite(raw.totalRows) ? raw.totalRows : rows.length
    const note = typeof raw.note === 'string' ? raw.note : undefined
    return { type: 'table', title: title || '表格', resultId, columns, rows, totalRows, ...(note !== undefined ? { note } : {}) }
  }
  if (type === 'tree') {
    const root = treeNode(raw.root, `${where}.root`, runs)
    if (typeof root === 'string') return root
    return { type: 'tree', title: title || '计算过程', root }
  }
  if (type === 'distribution') {
    if (!Array.isArray(raw.buckets)) return `${where} 分布缺少 buckets`
    const buckets: { label: string; count: number; highlight: boolean }[] = []
    for (let i = 0; i < raw.buckets.length; i++) {
      const bucket = raw.buckets[i]
      if (!isRecord(bucket) || typeof bucket.label !== 'string' || typeof bucket.count !== 'number') return `${where}.buckets[${i}] 需要 label 和 count`
      buckets.push({ label: bucket.label, count: bucket.count, highlight: bucket.highlight === true })
    }
    const tag = tagFor(runField(raw), runs, typeof raw.tag === 'string' ? raw.tag.trim() : '')
    if (!isTag(tag)) return `${where}：${tag}`
    const trace = traceField(raw)
    const note = typeof raw.note === 'string' ? raw.note : undefined
    return {
      type: 'distribution', title: title || '分布', unit: typeof raw.unit === 'string' ? raw.unit : '个', buckets, tag,
      ...(trace ? { trace } : {}), ...(note !== undefined ? { note } : {}),
    }
  }
  if (type === 'trend') {
    if (!Array.isArray(raw.x) || !raw.x.every(x => typeof x === 'string')) return `${where} 趋势缺少字符串 x`
    if (!Array.isArray(raw.series)) return `${where} 趋势缺少 series`
    const series: { name: string; values: number[]; tag: NumberTag; trace?: string }[] = []
    for (let i = 0; i < raw.series.length; i++) {
      const s = raw.series[i]
      if (!isRecord(s) || typeof s.name !== 'string' || !Array.isArray(s.values)) return `${where}.series[${i}] 需要 name 和 values`
      const values: number[] = []
      for (const value of s.values) {
        if (typeof value === 'number' && Number.isFinite(value)) values.push(value)
        else if (isRecord(value) && typeof value.v === 'number') values.push(value.v)
        else return `${where}.series[${i}].values 必须是数字`
      }
      const tag = tagFor(runField(s), runs, typeof s.tag === 'string' ? s.tag.trim() : '')
      if (!isTag(tag)) return `${where}.series[${i}]：${tag}`
      const trace = traceField(s)
      series.push({ name: s.name, values, tag, ...(trace ? { trace } : {}) })
    }
    const band = isRecord(raw.band) && typeof raw.band.from === 'string' && typeof raw.band.to === 'string'
      ? { from: raw.band.from, to: raw.band.to, label: typeof raw.band.label === 'string' ? raw.band.label : '' }
      : undefined
    const reference = isRecord(raw.reference) && typeof raw.reference.value === 'number'
      ? { value: raw.reference.value, label: typeof raw.reference.label === 'string' ? raw.reference.label : '' }
      : undefined
    return {
      type: 'trend', title: title || '趋势', unit: typeof raw.unit === 'string' ? raw.unit : '', x: raw.x as string[], series,
      ...(band ? { band } : {}), ...(reference ? { reference } : {}),
    }
  }
  if (type === 'bars') {
    if (!Array.isArray(raw.rows)) return `${where} 对比条缺少 rows`
    const rows: { label: string; actual: TaggedNumber; target: TaggedNumber }[] = []
    for (let i = 0; i < raw.rows.length; i++) {
      const row = raw.rows[i]
      if (!isRecord(row) || typeof row.label !== 'string') return `${where}.rows[${i}] 需要 label`
      if (!isRecord(row.actual) || !isRecord(row.target)) return `${where}.rows[${i}] 的 actual 和 target 必须是带 v 的数字（对比条是实际值对目标值；只有一组数时用 table，数写成单元格）`
      const actual = taggedFrom(row.actual, `${where}.rows[${i}].actual`, runs)
      const target = taggedFrom(row.target, `${where}.rows[${i}].target`, runs)
      if (typeof actual === 'string') return actual
      if (typeof target === 'string') return target
      rows.push({ label: row.label, actual, target })
    }
    return { type: 'bars', title: title || '对比', unit: typeof raw.unit === 'string' ? raw.unit : '', rows }
  }
  if (type === 'graph') {
    if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return `${where} 图缺少 nodes 或 edges`
    const nodes: { id: string; label: string; kind: 'table' | 'measure' | 'metric' | 'score' }[] = []
    for (let i = 0; i < raw.nodes.length; i++) {
      const node = raw.nodes[i]
      if (!isRecord(node) || typeof node.id !== 'string' || typeof node.label !== 'string' || typeof node.kind !== 'string' || !GRAPH_KINDS.has(node.kind)) {
        return `${where}.nodes[${i}] 需要 id、label，kind 为 table、measure、metric 或 score`
      }
      nodes.push({ id: node.id, label: node.label, kind: node.kind as 'table' | 'measure' | 'metric' | 'score' })
    }
    const edges: { from: string; to: string }[] = []
    for (let i = 0; i < raw.edges.length; i++) {
      const edge = raw.edges[i]
      if (!isRecord(edge) || typeof edge.from !== 'string' || typeof edge.to !== 'string') return `${where}.edges[${i}] 需要 from 和 to`
      edges.push({ from: edge.from, to: edge.to })
    }
    return { type: 'graph', title: title || '血缘', nodes, edges }
  }
  if (type === 'process') {
    const trace = traceField(raw)
    if (!trace) return `${where} 过程组件缺少 trace`
    return { type: 'process', trace }
  }
  return `${where} 的 type「${type || '（空）'}」不是证据组件。证据用 table、tree、distribution、trend、bars、graph、process。`
}

function assumptionOf(item: unknown, where: string): AssumptionItem | string {
  if (typeof item === 'string' && item.trim()) return { kind: 'premise', text: item.trim(), confirmed: false }
  if (!isRecord(item)) return `${where} 不是假设项`
  const text = typeof item.text === 'string' ? item.text.trim() : ''
  if (!text) return `${where} 缺少 text`
  const kind = typeof item.kind === 'string' ? item.kind : 'premise'
  if (!isKind(kind)) return `${where}.kind 必须是 mapping、scope、premise 或 change`
  return { kind, text, confirmed: item.confirmed === true }
}

function riskOf(item: unknown, where: string): RiskItem | string {
  if (!isRecord(item)) return `${where} 不是风险项`
  const title = typeof item.title === 'string' ? item.title.trim() : ''
  const detail = typeof item.detail === 'string' ? item.detail : typeof item.text === 'string' ? item.text : ''
  if (!title) return `${where} 缺少 title`
  const level = typeof item.level === 'string' ? item.level : 'info'
  if (!isLevel(level)) return `${where}.level 必须是 error、warning 或 info`
  return { level, title, detail }
}

interface Parts {
  conclusion: { text: string; numbers: Record<string, unknown> } | null
  conclusionWhere: string
  evidence: { raw: Record<string, unknown>; where: string }[]
  assumptions: { item: unknown; where: string }[]
  risks: { item: unknown; where: string }[]
  problems: Problem[]
}

function takeConclusion(raw: Record<string, unknown>, where: string, parts: Parts): void {
  if (parts.conclusion) {
    parts.problems.push({ where, what: '结论组件只能有一个，这一条没有被并入，请合并后再调用' })
    return
  }
  const text = typeof raw.text === 'string' ? raw.text : typeof raw.title === 'string' ? raw.title : ''
  const numbers = isRecord(raw.numbers) ? raw.numbers : {}
  parts.conclusion = { text, numbers }
  parts.conclusionWhere = where
}

function classify(raw: unknown, where: string, parts: Parts): void {
  if (!isRecord(raw)) {
    parts.problems.push({ where, what: '不是组件对象' })
    return
  }
  const given = typeof raw.type === 'string' ? raw.type.trim() : ''
  // items without a type say what they are: a risk has a level, an assumption a kind or confirmed
  const items = !given && Array.isArray(raw.items) ? raw.items.filter(isRecord) : []
  const type = given || (items.length && items.every(item => typeof item.level === 'string') ? 'risks'
    : items.length && items.every(item => typeof item.kind === 'string' || typeof item.confirmed === 'boolean') ? 'assumptions' : '')
  if ((!type || type === 'reply') && (isRecord(raw.conclusion) || Array.isArray(raw.evidence) || Array.isArray(raw.assumptions) || Array.isArray(raw.risks))) {
    if (isRecord(raw.conclusion)) takeConclusion(raw.conclusion, `${where}.conclusion`, parts)
    if (Array.isArray(raw.evidence)) raw.evidence.forEach((item, i) => classify(item, `${where}.evidence[${i}]`, parts))
    if (Array.isArray(raw.assumptions)) raw.assumptions.forEach((item, i) => parts.assumptions.push({ item, where: `${where}.assumptions[${i}]` }))
    if (Array.isArray(raw.risks)) raw.risks.forEach((item, i) => parts.risks.push({ item, where: `${where}.risks[${i}]` }))
    return
  }
  if (type === 'conclusion' || (!type && isRecord(raw.numbers))) {
    takeConclusion(raw, where, parts)
    return
  }
  if (type === 'assumptions' || type === 'assumption') {
    if (Array.isArray(raw.items)) {
      raw.items.forEach((item, i) => parts.assumptions.push({ item, where: `${where}.items[${i}]` }))
      if (typeof raw.text === 'string' && raw.text.trim()) parts.assumptions.push({ item: raw.text, where: `${where}.text` })
    } else parts.assumptions.push({ item: raw, where })
    return
  }
  if (type === 'risks' || type === 'risk' || type === 'doubts') {
    const items = Array.isArray(raw.items) ? raw.items : [raw]
    items.forEach((item, i) => parts.risks.push({ item, where: `${where}${Array.isArray(raw.items) ? `.items[${i}]` : ''}` }))
    return
  }
  if (type === 'evidence') {
    // { type: 'evidence', table: {...} } names its one component by type
    const named = ['table', 'tree', 'distribution', 'trend', 'bars', 'graph', 'process'].find(kind => isRecord(raw[kind]))
    const single = named ? { type: named, ...(typeof raw.title === 'string' ? { title: raw.title } : {}), ...(raw[named] as Record<string, unknown>) } : null
    // { type: 'evidence', tables: [...] } lists components of one type
    const plural = ([['tables', 'table'], ['trees', 'tree'], ['distributions', 'distribution'], ['trends', 'trend'], ['graphs', 'graph'], ['processes', 'process']] as const)
      .flatMap(([key, kind]) => (Array.isArray(raw[key]) ? (raw[key] as unknown[]).map(item => (isRecord(item) ? { type: kind, ...item } : item)) : []))
    const inner = Array.isArray(raw.components) ? raw.components : Array.isArray(raw.items) ? raw.items : single ? [single] : plural.length ? plural : null
    if (!inner) parts.problems.push({ where, what: '证据包装缺少 components（写 { type: "evidence", components: [表格…] }，或直接写 { type: "table", … }）' })
    else inner.forEach((item, i) => classify(item, `${where}.components[${i}]`, parts))
    return
  }
  if (EVIDENCE.has(type) || (!type && (Array.isArray(raw.columns) || Array.isArray(raw.rows) || isRecord(raw.root) || Array.isArray(raw.buckets) || Array.isArray(raw.series)))) {
    const guessed = type || (isRecord(raw.root) ? 'tree' : Array.isArray(raw.buckets) ? 'distribution' : Array.isArray(raw.series) ? 'trend' : 'table')
    parts.evidence.push({ raw: type ? raw : { ...raw, type: guessed }, where })
    return
  }
  parts.problems.push({ where, what: `不认识的组件类型「${type || '（空）'}」。用 conclusion、table / tree / distribution / trend / bars、assumptions、risks。` })
}

function decisionText(svc: RunServices, periods: readonly string[], key: string): string {
  for (const period of periods) {
    const table = svc.store.decisions(period) as Record<string, unknown> | null
    if (!table) continue
    for (const list of [table.decisions, table.interpretations]) {
      if (!Array.isArray(list)) continue
      const found = list.find(d => isRecord(d) && d.key === key)
      if (isRecord(found) && typeof found.decision === 'string' && found.decision) {
        return found.decision.length > 80 ? `${found.decision.slice(0, 80)}…` : found.decision
      }
    }
  }
  return ''
}

/** A table refused this many times in a row (per session and title) gets only the two ways out. */
const REFUSALS_BEFORE_WAYS_OUT = 3
const refusals = new Map<string, number>()

const WAYS_OUT = '这张表已连续 3 次没通过列检查。只剩两种改法：删掉没通过的列；或改用指标库里的现成指标、工具结果（metric_compute、score_compute 的结果 id，或 sql_query 的 sql_… 结果，列上写 from），不要再自己算这一列。'

function refuse(problems: readonly Problem[], waysOut: readonly string[] = []): ToolOutcome {
  const shown = problems.slice(0, 12)
  return notFound('render', [
    'render 无法生成：下列位置的 run、trace 或组件对不上，请修正后重新调用。不要改用无关数字，也不会回落到样例卡。',
    ...shown.map(p => `- ${p.where}：${p.what}`),
    ...(problems.length > shown.length ? [`- …另有 ${problems.length - shown.length} 处`] : []),
    'run 必须是 run store 里的运行 id，trace 必须是该运行 result.traces 的键（metric_compute、score_compute、station_diagnose、score_simulate 返回的 trace id 和 runId）。',
    ...waysOut.map(table => `「${table}」：${WAYS_OUT}`),
  ].join('\n'))
}

/**
 * Generic render: the model's components, after every cited run and trace has been checked.
 * @returns null when no number carries `run` (the caller then asks for a compute). An error outcome lists every
 *   miss; a success outcome is the four-part reply.
 */
export function renderFromComponents(svc: RunServices, args: Args, session = ''): ToolOutcome | null {
  // tables and queries are looked up in the conversation the reply belongs to
  if (session && session !== currentSession()) return inSession(session, () => renderFromComponents(svc, args, session))
  const components = args.components
  const cited = citedSqlResults(components)
  const tools = citedToolTables(components)
  // a table may copy this session's queries without citing them; the column check decides whether it did
  const named = namedSqlResults(components, session)
  const fromResults: Cite[] = []
  fromResultCites(components, 'components', fromResults)
  if (!hasRunField(components) && !cited.length && !tools.length && !named.length && !fromResults.length) return null
  const cites: Cite[] = []
  collect(components, 'components', '', cites)
  cites.push(...fromResults)
  // a column taken from a tool table rests on that tool's run, like a number written with run
  for (const table of tools) cites.push({ where: `components（${table.id}）`, run: table.runId })
  if (!cites.length && !cited.length && !named.length) {
    return notFound('render', '组件带了 run，但没有找到带 trace 的数字。请把 trace 和 run 写在结论 numbers、表格单元格、序列、分布或树节点上，不要只写在外层。')
  }
  const { problems, runs } = verify(svc, cites)
  const parts: Parts = { conclusion: null, conclusionWhere: 'components', evidence: [], assumptions: [], risks: [], problems: [] }
  const list = Array.isArray(components) ? components : [components]
  list.forEach((item, i) => classify(item, `components[${i}]`, parts))
  if (!parts.conclusion) parts.problems.push({ where: 'components', what: '缺少结论组件（type: conclusion，含 text 和 numbers）' })
  const all = [...problems, ...parts.problems]
  if (all.length) return refuse(all)

  const conclusion = parts.conclusion
  if (!conclusion) return refuse(parts.problems)
  const numbers: Record<string, TaggedNumber> = {}
  // score lines and station counts written straight into the text, when the reply's runs or queries ground them
  const ground = proseGround(svc, runs, session)
  const grounded = groundProse(conclusion.text, ground, new Set(Object.keys(conclusion.numbers)))
  let text = grounded.text
  for (const [key, value] of Object.entries({ ...conclusion.numbers, ...grounded.numbers })) {
    // a placeholder for words (a date range, a station name) is written into the text; it is not a number
    if (isRecord(value) && typeof value.v === 'string' && !traceField(value) && !runField(value)) {
      text = text.split(`{${key}}`).join(typeof value.text === 'string' && value.text ? value.text : value.v)
      continue
    }
    if (!isRecord(value)) {
      all.push({ where: `${parts.conclusionWhere}.numbers.${key}`, what: '不是带 v 的数字' })
      continue
    }
    const tagged = taggedFrom(value, `${parts.conclusionWhere}.numbers.${key}`, runs)
    if (typeof tagged === 'string') all.push({ where: `${parts.conclusionWhere}.numbers.${key}`, what: tagged })
    else {
      numbers[key] = tagged
      text = withoutRepeatedUnit(text, key, tagged.text)
      // a scheme number that names its library object is a number written in that object
      const ref = typeof value.ref === 'string' ? value.ref.trim() : isRecord(value.ref) && typeof value.ref.id === 'string' ? value.ref.id : ''
      if (tagged.tag === 'quoted' && !tagged.trace && ref) {
        const problem = quotedRefProblem(svc, runs, ref, tagged.v, tagged.text)
        if (problem) all.push({ where: `${parts.conclusionWhere}.numbers.${key}`, what: problem })
      }
      // a number without a trace names its cell (from and row) or its formula; one matched only by value is not let in
      if (!tagged.trace && !Object.hasOwn(grounded.numbers, key)) {
        const where = `${parts.conclusionWhere}.numbers.${key}`
        if (hasBinding(value)) {
          const problem = bindingProblem(value, tagged.v, tagged.text)
          if (problem) all.push({ where, what: problem })
        } else if (tagged.tag === 'computed' || tagged.tag === 'temporary') all.push({ where, what: unboundNumber(tagged.tag) })
      }
    }
  }
  const fallbackRun = [...runs.keys()][0] ?? ''
  const evidence: DsaComponent[] = []
  const refusedTables: string[] = []
  const used = new Set<string>()
  for (const item of parts.evidence) {
    const component = evidenceOf(svc, item.raw, item.where, runs, fallbackRun, session, used)
    if (typeof component === 'string') all.push({ where: item.where, what: component })
    else if ('problems' in component) {
      refusedTables.push(component.table)
      for (const what of component.problems) all.push({ where: item.where, what })
    } else evidence.push(component)
  }
  const assumptions: AssumptionItem[] = []
  for (const item of parts.assumptions) {
    const assumption = assumptionOf(item.item, item.where)
    if (typeof assumption === 'string') all.push({ where: item.where, what: assumption })
    else assumptions.push(assumption)
  }
  const risks: RiskItem[] = []
  for (const item of parts.risks) {
    const risk = riskOf(item.item, item.where)
    if (typeof risk === 'string') all.push({ where: item.where, what: risk })
    else risks.push(risk)
  }
  if (all.length) {
    const waysOut: string[] = []
    for (const table of new Set(refusedTables)) {
      const key = `${session}\0${table}`
      const count = (refusals.get(key) ?? 0) + 1
      refusals.set(key, count)
      if (count >= REFUSALS_BEFORE_WAYS_OUT) waysOut.push(table)
    }
    return refuse(all, waysOut)
  }
  // let in only because a header named one of this session's queries, and no column copied it: nothing grounds the reply
  if (!runs.size && !cited.length && !used.size) return null
  for (const key of [...refusals.keys()]) if (key.startsWith(`${session}\0`)) refusals.delete(key)

  // the queries the reply rests on: those it cites and those a column turned out to copy
  const sqls = [...cited, ...named.filter(result => used.has(result.id) && !cited.includes(result))]
  const ready = [...runs.values()]
  const seenLabels = new Set<string>()
  for (const item of ready) {
    if (item.p.kind !== 'sample' && !item.p.synthetic) continue
    const label = dataLabel(item.p)
    if (seenLabels.has(label)) continue
    seenLabels.add(label)
    if (!assumptions.some(a => a.text.includes(label))) assumptions.push({ kind: 'scope', text: `${label}。${item.p.note}`, confirmed: false })
    const wroteUnreal = risks.some(r => `${r.title}
${r.detail}`.includes(label) && `${r.title}
${r.detail}`.includes('不是真实结果'))
    if (!wroteUnreal) risks.push({ level: 'warning', title: `${label}，不是真实结果`, detail: item.p.sourceText || item.p.note })
  }
  for (const sql of sqlSources(sqls)) {
    if (seenLabels.has(sql.label)) continue
    seenLabels.add(sql.label)
    if (!assumptions.some(a => a.text.includes(sql.label))) assumptions.push({ kind: 'scope', text: sql.assumption, confirmed: false })
    if (sql.unreal && !risks.some(r => `${r.title}${r.detail}`.includes('不是真实结果'))) risks.push({ level: 'warning', title: `${sql.label}，不是真实结果`, detail: sql.assumption })
  }
  const scheme = [...new Set(ready.map(item => item.entry.label))].join('、')
  const batch = runs.size
    ? `${[...new Set(ready.map(item => item.p.summarySuffix))].join('、')} · ${[...runs.keys()].join('、')}`
    : `自由查询 · ${sqls.map(sql => sql.id).join('、')}`
  const traceIds = [...new Set(cites.flatMap(c => c.trace ? [c.trace] : []))]
  const only = runs.size === 1 ? [...runs.keys()][0] : undefined
  let meta: RenderMeta = {
    kind: 'dsa/render', scheme, batch,
    conclusion: { text, numbers, ...(grounded.names.length ? { names: grounded.names } : {}) },
    evidence, assumptions, risks, traces: {}, traceIds,
    ...(only ? { runId: only } : {}),
  }
  const periods = [...new Set(ready.map(item => item.entry.period))]
  const check = checkRenderAssumptions(svc.store, args, { meta })
  if (check.missing.length) {
    meta = {
      ...meta,
      assumptions: [...meta.assumptions, ...check.missing.map(key => ({ kind: 'premise' as const, text: `代确认口径 ${key}：${decisionText(svc, periods, key)}`, confirmed: false }))],
    }
  }
  return {
    value: {
      rendered: ['conclusion', ...evidence.map(e => e.type)],
      runIds: [...runs.keys()],
      ...(only ? { runId: only } : {}),
      traceIds,
      dataLabels: [...new Set([...ready.map(item => dataLabel(item.p)), ...sqlSources(sqls).map(sql => sql.label)])],
      note: '已按给出的组件生成回复，并核对了每个 run 和 trace。样例数据或合成数据不是真实结果。',
      reply: REPLY_RULE,
    },
    meta,
  }
}

/** What a reply resting on sql_query results says about its data. */
function sqlSources(sqls: readonly SqlResult[]): { label: string; assumption: string; unreal: boolean }[] {
  const out = new Map<string, { label: string; assumption: string; unreal: boolean }>()
  for (const sql of sqls) {
    const label = sql.synthetic ? '合成数据' : '数仓'
    out.set(label, {
      label, unreal: sql.synthetic,
      assumption: `${label}。表里的数来自自由查询（sql_query，临时口径，未经指标库），数据源：${sql.dataSource}。`,
    })
  }
  return [...out.values()]
}

const NEED_COMPUTE = '没有引用 metric_compute / score_compute 的结果 id，组件里也没有任何带 run 的数字。请先用 metric_compute、score_compute、station_diagnose 或 score_simulate 计算，再引用其结果 id，或把返回的 trace 和 runId 写进结论 numbers、表格单元格或序列的 trace 与 run。不会回落到固定样例。'

/**
 * `render`: result ids use `renderFromRuns`; otherwise trace-grounded components; otherwise an error.
 * A cited result id that cannot be rendered is an error, not a fall-through to the fixture or to trace mode.
 */
export async function renderReply(svc: RunServices, args: Args, session = ''): Promise<ToolOutcome> {
  const refs = citedResultIds(args.components)
  if (refs.length) {
    const built = await renderFromRuns(svc, args)
    if (built) return built
    const ids = refs.map(r => `${r.kind}_${r.object}@${r.runId}`)
    return notFound('render', `引用了计算结果 ${ids.join('、')}，但无法按该运行生成回复（运行不存在、没有对应的计分规则，或没有可渲染的得分）。请重新调用 metric_compute 或 score_compute，再引用返回的结果 id。不会回落到样例卡。`)
  }
  return renderFromComponents(svc, args, session) ?? notFound('render', NEED_COMPUTE)
}
