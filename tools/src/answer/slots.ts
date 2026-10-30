// Conclusion slots: every {名字} in the conclusion is filled from a cited result, the library or an engine trace. The
// model names the cell or the aggregate; the value and its text come from the source. A slot on a text column fills a
// name (the lowest station), so "{最低站}" is a station the table holds, not one the model typed.
import type { NumberTag, TaggedNumber } from '@dsa/fixtures'
import type { LibraryDoc } from '@dsa/library-host/client'
import { evaluateRow, parseFormula, type FormulaAst } from '../column-formula.ts'
import { provenanceForRun } from '../compute.ts'
import { fmtScore, fmtValue, loadRun, median, type RunServices } from '../run-util.ts'
import { parseFormat, joinStyles, styleOf, written, type Style } from './format.ts'
import { libNumber } from './quotes.ts'
import { findRow, isTotalRow, parseSort, parseWhere, sortedRows } from './select.ts'
import { columnOf, isEmptyCell, numberOf, textOf, type Got, type SourceCell, type SourceTable } from './sources.ts'

export type SlotValue =
  | { kind: 'number'; number: TaggedNumber; style: Style | null }
  | { kind: 'text'; text: string }

export interface SlotContext {
  svc: RunServices
  source(id: unknown): Got<SourceTable>
  /** The library the card is about, for `lib` slots. */
  library(): LibraryDoc | null
  /** Notes for 假设与口径: user-given numbers. */
  notes: string[]
}

type Spec = Record<string, unknown>
const isRecord = (v: unknown): v is Spec => typeof v === 'object' && v !== null && !Array.isArray(v)

const AGGREGATES = ['sum', 'avg', 'median', 'min', 'max'] as const
type Aggregate = typeof AGGREGATES[number]
const KINDS = ['cell', 'count', ...AGGREGATES, 'formula', 'lib', 'trace', 'user'] as const

/** Weaker tags win when numbers are combined: a sum over 假设 numbers is 假设. */
const RANK: Record<NumberTag, number> = { quoted: 0, computed: 1, temporary: 2, inferred: 3, sampled: 4, assumed: 5 }
export const weakest = (tags: readonly NumberTag[], fallback: NumberTag): NumberTag => tags.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), tags[0] ?? fallback)

const tagOfCell = (cell: SourceCell | undefined, source: SourceTable): NumberTag => (typeof cell === 'object' && cell !== null && 'tag' in cell && typeof cell.tag === 'string' ? cell.tag as NumberTag : source.tag)

function kindOf(spec: Spec): typeof KINDS[number] | null {
  const kinds = KINDS.filter(k => spec[k] !== undefined)
  return kinds.length === 1 ? kinds[0]! : null
}

function styled(v: number, tag: NumberTag, style: Style | null, format: unknown): Got<SlotValue> {
  const asked = parseFormat(format)
  if (asked && 'error' in asked) return { ok: false, error: asked.error }
  const s = asked ?? style
  return { ok: true, value: { kind: 'number', number: { v, text: written(v, s), tag }, style: s } }
}

/** One cell: by row name, or the rank-th row after where and sort. */
function cellSlot(spec: Spec, ctx: SlotContext): Got<SlotValue> {
  const got = ctx.source(spec.cell)
  if (!got.ok) return got
  const source = got.value
  const col = columnOf(source, spec.column)
  if (!col.ok) return col
  let row: Record<string, SourceCell> | undefined
  if (spec.row !== undefined) {
    if (spec.sort !== undefined || spec.rank !== undefined || spec.where !== undefined) return { ok: false, error: 'row 和 sort / rank / where 只写一种：按名字取一行写 row，按排序取第几行写 sort 加 rank' }
    const found = findRow(source, spec.row)
    if (!found.ok) return found
    row = found.value
  } else {
    const where = parseWhere(source, spec.where)
    if (!where.ok) return where
    const sort = parseSort(source, spec.sort)
    if (!sort.ok) return sort
    // a ranked slot never lands on the 全市 total row (it is not a group); a where can still pick it
    let rows = source.rows.filter(where.value)
    if (sort.value && spec.where === undefined) rows = rows.filter(r => !isTotalRow(source, r))
    rows = sortedRows(source, rows, sort.value, spec.where !== undefined)
    const rank = spec.rank === undefined ? 1 : Number(spec.rank)
    if (!Number.isInteger(rank) || rank < 1) return { ok: false, error: `rank 要写正整数（1 是排序后的第一行），写的是 ${JSON.stringify(spec.rank)}` }
    if (spec.rank === undefined && !sort.value && rows.length > 1) return { ok: false, error: `${source.id} 有 ${rows.length} 行：写 row（那一行的站点名等），或写 sort 加 rank 取排序后的第几行` }
    row = rows[rank - 1]
    if (!row) return { ok: false, error: `${source.id} 按条件只有 ${rows.length} 行，没有第 ${rank} 行` }
  }
  const cell = row[col.value.key]
  if (isEmptyCell(cell)) return { ok: false, error: `${source.id} 这一行的「${col.value.label}」是空的` }
  const n = numberOf(cell)
  if (n === null) return { ok: true, value: { kind: 'text', text: textOf(cell) } }
  const text = textOf(cell)
  const number: TaggedNumber = typeof cell === 'object' && cell !== null && 'v' in cell
    ? cell as TaggedNumber
    : { v: n, text, tag: tagOfCell(cell, source) }
  const asked = parseFormat(spec.format)
  if (asked && 'error' in asked) return { ok: false, error: asked.error }
  return { ok: true, value: { kind: 'number', number: asked ? { ...number, text: written(n, asked) } : number, style: asked ?? styleOf([text]) } }
}

function countSlot(spec: Spec, ctx: SlotContext): Got<SlotValue> {
  const got = ctx.source(spec.count)
  if (!got.ok) return got
  const where = parseWhere(got.value, spec.where)
  if (!where.ok) return where
  const n = got.value.rows.filter(where.value).length
  return styled(n, got.value.tag, { decimals: 0, percent: false, unit: '' }, spec.format)
}

function aggregateSlot(kind: Aggregate, spec: Spec, ctx: SlotContext): Got<SlotValue> {
  const got = ctx.source(spec[kind])
  if (!got.ok) return got
  const source = got.value
  const col = columnOf(source, spec.column)
  if (!col.ok) return col
  const where = parseWhere(source, spec.where)
  if (!where.ok) return where
  const cells = source.rows.filter(where.value).map(r => r[col.value.key]).filter(c => numberOf(c) !== null)
  if (!cells.length) {
    const text = source.rows.some(r => typeof r[col.value.key] === 'string' && !isEmptyCell(r[col.value.key]))
    if (text && !source.rows.some(r => numberOf(r[col.value.key]) !== null)) return { ok: false, error: `${source.id} 的「${col.value.label}」是文字列，不能 ${kind}：取一行的文字用 cell（row，或 where + sort + rank），数行数用 count` }
    return { ok: false, error: `${source.id} 的「${col.value.label}」${spec.where ? '按条件' : ''}没有可算的数` }
  }
  const values = cells.map(c => numberOf(c)!)
  const v = kind === 'sum' ? values.reduce((a, b) => a + b, 0)
    : kind === 'avg' ? values.reduce((a, b) => a + b, 0) / values.length
      : kind === 'median' ? median(values)!
        : kind === 'min' ? Math.min(...values) : Math.max(...values)
  const style = styleOf(cells.map(textOf))
  // an average of whole numbers (站数, 单量) keeps one decimal
  const keep = style && (kind === 'avg' || kind === 'median') && style.decimals === 0 && !Number.isInteger(v) ? { ...style, decimals: 1 } : style
  return styled(v, weakest(cells.map(c => tagOfCell(c, source)), source.tag), keep, spec.format)
}

function libSlot(spec: Spec, ctx: SlotContext): Got<SlotValue> {
  const doc = ctx.library()
  if (!doc) return { ok: false, error: '找不到要引用的指标库：引用一个结果（它带着运行和库版本），或写 city' }
  const got = libNumber(doc, spec.lib, spec.path)
  if (!got.ok) return got
  return styled(got.value.value, 'quoted', null, spec.format)
}

function traceSlot(spec: Spec, ctx: SlotContext): Got<SlotValue> {
  const trace = typeof spec.trace === 'string' ? spec.trace.trim() : ''
  const runId = typeof spec.run === 'string' ? spec.run.trim() : ''
  if (!runId) return { ok: false, error: `trace ${trace} 缺少 run：写它所在运行的 runId（run-…）` }
  const loaded = loadRun(ctx.svc, runId)
  if (!loaded) return { ok: false, error: `运行 ${runId} 不存在或已被清理` }
  const node = (loaded.run.result as any)?.traces?.[trace]
  if (!node) return { ok: false, error: `运行 ${runId} 里没有 trace ${trace}` }
  if (typeof node.value !== 'number') return { ok: false, error: `trace ${trace} 没有数值（${node.missing?.detail ?? '缺值'}）` }
  const p = provenanceForRun(loaded.run, null)
  const unit = node.kind === 'metric' ? (loaded.doc.metrics ?? []).find((m: any) => m.id === node.object)?.unit : undefined
  const text = node.kind === 'score' || node.kind === 'total' ? fmtScore(node.value) : node.kind === 'metric' ? fmtValue(node.value, unit) : written(node.value, null)
  const number: TaggedNumber = { v: node.value, text, tag: p.label === 'measured' ? 'computed' : 'assumed', trace, run: runId }
  const asked = parseFormat(spec.format)
  if (asked && 'error' in asked) return { ok: false, error: asked.error }
  return { ok: true, value: { kind: 'number', number: asked ? { ...number, text: written(node.value, asked) } : number, style: asked ?? styleOf([text]) } }
}

/** A number the user gave (目标 95%): tagged quoted, and listed under 假设与口径 with its basis. */
function userSlot(name: string, spec: Spec, ctx: SlotContext): Got<SlotValue> {
  const v = spec.user
  const basis = typeof spec.basis === 'string' ? spec.basis.trim() : ''
  if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false, error: 'user 写用户给的那个数（百分数写成小数，如 0.95，再写 format: "0%"）' }
  if (!basis) return { ok: false, error: 'user 槽位要写 basis：用户在哪句话里给了这个数' }
  const got = styled(v, 'quoted', null, spec.format)
  if (got.ok && got.value.kind === 'number') ctx.notes.push(`用户给定：${name} = ${got.value.number.text}（${basis}）`)
  return got
}

const ADDITIVE = (node: FormulaAst): boolean => 'const' in node || 'ref' in node || ('op' in node && ['add', 'sub', 'neg', 'min', 'max', 'abs'].includes(node.op) && node.args.every(ADDITIVE))

/**
 * Fill every slot. Formula slots read other slots by name, so they are filled after the slots they name; a cycle or
 * a formula over a name slot is refused. Errors are collected per slot.
 */
export function fillSlots(specs: unknown, ctx: SlotContext): { values: Record<string, SlotValue>; errors: string[] } {
  const values: Record<string, SlotValue> = {}
  const errors: string[] = []
  if (specs === undefined || specs === null) return { values, errors }
  if (!isRecord(specs)) return { values, errors: ['slots 要写成对象：{ 名字: { cell | count | sum | avg | median | min | max | formula | lib | trace | user … } }'] }
  const formulas: [string, Spec][] = []
  const failed = new Set<string>()
  const fail = (name: string, error: string) => { failed.add(name); errors.push(`slots.${name}：${error}`) }
  for (const [name, spec] of Object.entries(specs)) {
    if (!isRecord(spec)) { fail(name, '要写成对象，如 { "cell": "tb_…", "column": "总分", "row": "天河一站" }'); continue }
    const typed = ['v', 'value', 'text', 'number'].filter(k => spec[k] !== undefined)
    if (typed.length) { fail(name, `槽位不写值（${typed.join('、')}）：值由工具从来源填，只写取哪一格或哪种汇总`); continue }
    const kind = kindOf(spec)
    if (!kind) { fail(name, `只写 ${KINDS.join('、')} 其中一种`); continue }
    if (kind === 'formula') { formulas.push([name, spec]); continue }
    const got = kind === 'cell' ? cellSlot(spec, ctx)
      : kind === 'count' ? countSlot(spec, ctx)
        : kind === 'lib' ? libSlot(spec, ctx)
          : kind === 'trace' ? traceSlot(spec, ctx)
            : kind === 'user' ? userSlot(name, spec, ctx)
              : aggregateSlot(kind, spec, ctx)
    if (got.ok) values[name] = got.value
    else fail(name, got.error)
  }
  // formulas in dependency order: each pass fills those whose operands are known
  let pending = formulas
  while (pending.length) {
    const next: [string, Spec][] = []
    for (const [name, spec] of pending) {
      const parsed = parseFormula(String(spec.formula ?? ''))
      if (!parsed.ok) { fail(name, `公式 ${parsed.error}`); continue }
      const refs = parsed.formula.refs
      const unknown = refs.filter(r => !(r in specs))
      if (unknown.length) { fail(name, `公式里的 {${unknown.join('}、{')}} 不是槽位；公式只能引用别的槽位`); continue }
      const broken = refs.filter(r => failed.has(r))
      if (broken.length) { fail(name, `公式引用的槽位 {${broken.join('}、{')}} 没有算出来`); continue }
      if (refs.some(r => !(r in values))) { next.push([name, spec]); continue }
      const operands = refs.map(r => values[r]!)
      const names = refs.filter(r => values[r]!.kind !== 'number')
      if (names.length) { fail(name, `公式只能引用数字槽位，{${names.join('}、{')}} 是名字`); continue }
      const numbers = operands as Extract<SlotValue, { kind: 'number' }>[]
      const got = evaluateRow(parsed.formula, 0, { rows: 1, value: ref => (values[ref] as Extract<SlotValue, { kind: 'number' }> | undefined)?.number.v })
      if (got.value === null) { fail(name, `公式算不出来（${got.missing ?? '结果不是有限数'}）`); continue }
      const style = joinStyles(numbers.map(n => n.style), ADDITIVE(parsed.formula.ast))
      const filled = styled(got.value, weakest(numbers.map(n => n.number.tag), 'computed'), style, spec.format)
      if (filled.ok) values[name] = filled.value
      else fail(name, filled.error)
    }
    if (next.length === pending.length) {
      for (const [name] of next) fail(name, '公式互相引用，算不出来')
      break
    }
    pending = next
  }
  return { values, errors }
}
