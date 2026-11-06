// Node executor for an assessment spec (docs/assessment-spec.md sections 5, 6, 8 and 11).
// One node is finished for every object before the next node starts, so a group call
// reads values that are already computed for the whole group. No rounding happens here.
// Test cases evaluate only the named node; every name they read comes from that case's inputs.

import { apportionCents } from '../payout.ts'
import { evalExpr, exprNames, parseExpr } from './expr.ts'
import type { ExprAst, ExprEval, ExprExec } from './expr.ts'
import type {
  AssessmentSpec,
  SpecFact,
  SpecMeasure,
  SpecMissing,
  SpecNode,
  SpecObjectInput,
  SpecParam,
  SpecRunInput,
  SpecRunResult,
  SpecScale,
  SpecTestCase,
  SpecTrace,
} from './types.ts'

const DAY_FNS = new Set(['sum_days', 'count_days', 'avg_days', 'min_days', 'max_days'])
const GROUP_FNS = new Set([
  'group_sum', 'group_count', 'group_avg', 'group_min', 'group_max',
  'rank', 'cum_before', 'share_rank', 'apportion',
])
const EXEC_FNS = new Set<string>([...DAY_FNS, ...GROUP_FNS, 'prev', 'shift', 'index', 'worst', 'best'])

interface Cell {
  value: unknown
  missing: SpecMissing | null
}

interface Resolved extends Cell {
  from?: string
}

interface DayRow {
  date: string
  measures: Record<string, number | null>
  facts?: Record<string, unknown>
}

interface Obj {
  input: SpecObjectInput
  /** Set when the object is left out. The text is the excluded trace detail. */
  excluded: string | null
}

interface Ctx {
  kind: 'entity' | 'day' | 'all'
  phase: 'include' | 'node'
  object?: Obj
  day?: DayRow
}

interface Split {
  /** Evaluated arguments, not including `where` (where is its own tree). */
  args: ExprAst[]
  where?: ExprAst
  by?: string
  order?: 'asc' | 'desc'
  scale?: string
  prev?: string
  error?: string
}

interface ExecOut extends Cell {
  from?: string
}

interface EvalOut {
  cell: Cell
  inputs: SpecTrace['inputs']
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function dateUtc(value: string): number | null {
  const m = DATE_RE.exec(value)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const utc = Date.UTC(y, mo - 1, d)
  const dt = new Date(utc)
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return utc
}

function iso(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** period.start / period.end / period.day(n) / prev_month.day(n), n being the day of that month. */
function resolveBound(bound: string, range: { from: string; to: string }): string {
  if (bound === 'period.start') return range.from
  if (bound === 'period.end') return range.to
  const periodDay = /^period\.day\((\d+)\)$/.exec(bound)
  const prevDay = /^prev_month\.day\((\d+)\)$/.exec(bound)
  const hit = periodDay ?? prevDay
  if (!hit) throw new Error(`窗口界限「${bound}」无法识别`)
  const anchor = dateUtc(range.from)
  if (anchor === null) throw new Error(`期间起止不是合法日期`)
  const start = new Date(anchor)
  const shifted = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + (prevDay ? -1 : 0), 1))
  const year = shifted.getUTCFullYear()
  const month = shifted.getUTCMonth()
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const day = Number(hit[1])
  if (day < 1 || day > last) throw new Error(`窗口界限「${bound}」在这个月不存在`)
  return iso(year, month, day)
}

function periodLength(range: { from: string; to: string }): number {
  const a = dateUtc(range.from)
  const b = dateUtc(range.to)
  if (a === null || b === null) throw new Error('期间起止不是合法日期')
  return Math.round((b - a) / 86400000) + 1
}

function literalName(ast: ExprAst): string | null {
  if (ast.type === 'name') return ast.name
  if (ast.type === 'str') return ast.value
  return null
}

/** `by` is an attribute name, or `null` for all participants. */
function byOf(ast: ExprAst | undefined, attrIds: Set<string>): { by?: string; error?: string } {
  if (!ast || ast.type === 'null') return {}
  const by = literalName(ast)
  if (!by) return { error: '分组必须是属性名，或写 null 表示全体' }
  if (!attrIds.has(by)) return { error: `「${by}」不是属性` }
  return { by }
}

/** Optional tails are positional, as written in docs/assessment-spec.md section 6: `by?, where?` (group_count: `where?, by?`). */
function splitByWhere(tail: ExprAst[], attrIds: Set<string>, order: 'by-where' | 'where-by'): { where?: ExprAst; by?: string; error?: string } {
  const byAst = order === 'by-where' ? tail[0] : tail[1]
  const where = order === 'by-where' ? tail[1] : tail[0]
  return { ...(where ? { where } : {}), ...byOf(byAst, attrIds) }
}

function orderOf(ast: ExprAst | undefined): 'asc' | 'desc' | undefined {
  if (ast && ast.type === 'str' && (ast.value === 'asc' || ast.value === 'desc')) return ast.value
  return undefined
}

function splitCall(name: string, args: ExprAst[], attrIds: Set<string>): Split {
  if (name === 'sum_days' || name === 'avg_days' || name === 'min_days' || name === 'max_days') {
    return { args: [args[0]], where: args[1] }
  }
  if (name === 'count_days') return { args: [], where: args[0] }
  if (name === 'prev') {
    const id = args[0] ? literalName(args[0]) : null
    if (!id) return { args: [], error: 'prev 的参数必须是度量或节点的名字' }
    return { args: [], prev: id }
  }
  if (name === 'group_sum' || name === 'group_avg' || name === 'group_min' || name === 'group_max') {
    const tail = splitByWhere(args.slice(1), attrIds, 'by-where')
    return { args: [args[0]], ...tail }
  }
  if (name === 'group_count') return { args: [], ...splitByWhere(args, attrIds, 'where-by') }
  if (name === 'rank' || name === 'share_rank') {
    const order = orderOf(args[1])
    const tail = splitByWhere(args.slice(2), attrIds, 'by-where')
    return { args: [args[0]], order, ...tail, error: order ? tail.error : '排序方向必须是 desc 或 asc' }
  }
  if (name === 'cum_before') {
    const order = orderOf(args[2])
    const tail = splitByWhere(args.slice(3), attrIds, 'by-where')
    return { args: [args[0], args[1]], order, ...tail, error: order ? tail.error : '排序方向必须是 desc 或 asc' }
  }
  if (name === 'apportion') {
    const tail = splitByWhere(args.slice(2), attrIds, 'by-where')
    return { args: [args[0], args[1]], ...tail }
  }
  if (name === 'shift' || name === 'index' || name === 'worst' || name === 'best') {
    const scaleAt = name === 'shift' ? 2 : name === 'index' ? 1 : 0
    const exprAt = name === 'shift' ? [0, 1] : name === 'index' ? [0] : []
    const scale = literalName(args[scaleAt])
    if (!scale) return { args: exprAt.map((i) => args[i]), error: '等级刻度必须是名字' }
    return { args: exprAt.map((i) => args[i]), scale }
  }
  return { args: [], error: `未知函数 ${name}` }
}

function containsExec(ast: ExprAst): boolean {
  switch (ast.type) {
    case 'unary': return containsExec(ast.arg)
    case 'binary': return containsExec(ast.left) || containsExec(ast.right)
    case 'list': return ast.items.some(containsExec)
    case 'points': return ast.items.some((p) => containsExec(p.x) || containsExec(p.y))
    case 'map': return ast.entries.some((e) => containsExec(e.value))
    case 'call': return EXEC_FNS.has(ast.name) || ast.args.some(containsExec)
    default: return false
  }
}

/** Names read as values. `by`, `scale` and `prev(...)` are not current-node dependencies. Uses exprNames on subtrees. */
function readNames(ast: ExprAst, attrIds: Set<string>): string[] {
  if (!containsExec(ast)) return exprNames(ast)
  switch (ast.type) {
    case 'unary': return readNames(ast.arg, attrIds)
    case 'binary': return readNames(ast.left, attrIds).concat(readNames(ast.right, attrIds))
    case 'list': return ast.items.flatMap((item) => readNames(item, attrIds))
    case 'points': return ast.items.flatMap((p) => readNames(p.x, attrIds).concat(readNames(p.y, attrIds)))
    case 'map': return ast.entries.flatMap((e) => readNames(e.value, attrIds))
    case 'call': {
      if (!EXEC_FNS.has(ast.name)) return ast.args.flatMap((arg) => readNames(arg, attrIds))
      const split = splitCall(ast.name, ast.args, attrIds)
      const parts = split.where ? split.args.concat(split.where) : split.args
      return parts.flatMap((part) => readNames(part, attrIds))
    }
    default: return []
  }
}

function topo(ids: string[], deps: Map<string, string[]>): string[] {
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const stack: string[] = []
  const order: string[] = []
  const walk = (id: string): void => {
    if (visited.has(id)) return
    if (visiting.has(id)) {
      const at = stack.indexOf(id)
      throw new Error(`节点存在循环依赖：${stack.slice(at).concat(id).join(' → ')}`)
    }
    visiting.add(id)
    stack.push(id)
    for (const dep of deps.get(id) ?? []) walk(dep)
    stack.pop()
    visiting.delete(id)
    visited.add(id)
    order.push(id)
  }
  for (const id of ids) walk(id)
  return order
}

function hasGiven(record: Record<string, unknown> | undefined, id: string): boolean {
  if (!record || !Object.prototype.hasOwnProperty.call(record, id)) return false
  return record[id] !== null && record[id] !== undefined
}

function isMapped(value: SpecParam['value']): value is { by: string; map: Record<string, number | string> } {
  return typeof value === 'object' && value !== null && 'by' in value && 'map' in value
}

function fail(kind: SpecMissing['kind'], detail: string, from?: string): ExecOut {
  return { value: null, missing: { kind, detail }, ...(from ? { from } : {}) }
}

function keyText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value === null) return ''
  return ''
}

export function runSpec(spec: AssessmentSpec, input: SpecRunInput): SpecRunResult {
  return new Runner(spec, input).run()
}

/** One testCases row (docs/assessment-spec.md section 8). `message` is empty when `ok` is true. */
export interface SpecCaseResult {
  id: string
  node: string
  ok: boolean
  got: unknown
  expected: unknown
  missing: SpecMissing | null
  message: string
}

/** Run every test case. A bad row is reported and the rest still run. */
export function runTestCases(spec: AssessmentSpec): SpecCaseResult[] {
  return (spec.testCases ?? []).map((tc) => runCase(spec, tc))
}

class Runner {
  private readonly objs: Obj[]
  private readonly nodeById = new Map<string, SpecNode>()
  private readonly measureById = new Map<string, SpecMeasure>()
  private readonly paramById = new Map<string, SpecParam>()
  private readonly factById = new Map<string, SpecFact>()
  private readonly scaleById = new Map<string, SpecScale>()
  private readonly attrIds: Set<string>
  private readonly defaults = new Map<string, ExprAst>()
  private readonly periodDays: number
  private readonly entityCells = new Map<string, Map<string, Cell>>()
  private readonly dayCells = new Map<string, Map<string, Cell>>()
  private readonly allCells = new Map<string, Cell>()
  private readonly values: Record<string, Record<string, unknown>> = {}
  private readonly all: Record<string, unknown> = {}
  private ctx: Ctx = { kind: 'all', phase: 'node' }
  private record = { on: false }
  private inputs: SpecTrace['inputs'] = []
  private execCounts = new Map<string, number>()
  private readonly attrStack = new Set<string>()
  private readonly handler: ExprExec = (name, args) => this.onExec(name, args)
  private readonly spec: AssessmentSpec
  private readonly input: SpecRunInput
  /** While a test case runs, each object's names resolve from this bag instead of the data layer. */
  private caseBags: Map<string, Record<string, unknown>> | null = null
  /** First name a test case read that the object's inputs did not provide. */
  private caseMissingInput: string | null = null

  constructor(spec: AssessmentSpec, input: SpecRunInput) {
    this.spec = spec
    this.input = input
    this.periodDays = periodLength(spec.scheme.range)
    this.attrIds = new Set(spec.entity.attributes.map((attr) => attr.id))
    for (const attr of spec.entity.attributes) {
      if (!attr.default) continue
      const parsed = parseExpr(attr.default)
      if (!parsed.ok) throw new Error(`属性「${attr.id}」的默认值不能解析：${parsed.error.message}`)
      this.defaults.set(attr.id, parsed.ast)
    }
    for (const node of spec.nodes) this.nodeById.set(node.id, node)
    for (const measure of spec.inputs?.measures ?? []) this.measureById.set(measure.id, measure)
    for (const param of spec.inputs?.params ?? []) this.paramById.set(param.id, param)
    for (const fact of spec.inputs?.facts ?? []) this.factById.set(fact.id, fact)
    for (const scale of spec.scales ?? []) this.scaleById.set(scale.id, scale)
    this.objs = input.objects.map((row) => ({ input: row, excluded: null }))
    for (const obj of this.objs) this.values[obj.input.id] = {}
  }

  run(): SpecRunResult {
    const asts = new Map<string, ExprAst>()
    const ids = this.spec.nodes.map((node) => node.id)
    const idSet = new Set(ids)
    const deps = new Map<string, string[]>()
    for (const node of this.spec.nodes) {
      const parsed = parseExpr(node.expr)
      if (!parsed.ok) throw new Error(`节点「${node.id}」的表达式不能解析：${parsed.error.message}`)
      asts.set(node.id, parsed.ast)
      deps.set(node.id, readNames(parsed.ast, this.attrIds).filter((name) => idSet.has(name)))
    }
    const order = topo(ids, deps)
    this.evalIncludes()
    const traces: SpecTrace[] = []
    for (const id of order) {
      const node = this.nodeById.get(id)!
      const ast = asts.get(id)!
      if (node.over === 'all') {
        const out = this.evalTop({ kind: 'all', phase: 'node' }, ast)
        this.allCells.set(id, out.cell)
        this.all[id] = out.cell.value
        traces.push(this.traceOf(node, '*', null, out))
        continue
      }
      for (const obj of this.objs) {
        if (node.over === 'entity') {
          const out = obj.excluded ? this.excludedOut(obj.excluded) : this.evalTop({ kind: 'entity', phase: 'node', object: obj }, ast)
          this.putEntity(obj, id, out.cell)
          traces.push(this.traceOf(node, obj.input.id, null, out))
          continue
        }
        for (const day of this.sortedDays(obj)) {
          const out = obj.excluded
            ? this.excludedOut(obj.excluded)
            : this.evalTop({ kind: 'day', phase: 'node', object: obj, day }, ast)
          this.putDay(obj, id, day.date, out.cell)
          traces.push(this.traceOf(node, obj.input.id, day.date, out))
        }
      }
    }
    return {
      versionId: this.input.versionId,
      values: this.values,
      all: this.all,
      excluded: this.objs.filter((obj) => obj.excluded).map((obj) => ({ id: obj.input.id, reason: obj.excluded! })),
      traces,
    }
  }

  /**
   * Evaluate one parsed node for a test case. Group calls still walk every object, and the node
   * itself is evaluated for every object; the caller keeps `targetId`.
   */
  evaluateCase(
    ast: ExprAst,
    over: 'entity' | 'all',
    bags: Map<string, Record<string, unknown>>,
    targetId: string,
  ): { cell: Cell; inputError: string | null } {
    this.caseBags = bags
    this.caseMissingInput = null
    try {
      if (over === 'all') {
        const out = this.evalTop({ kind: 'all', phase: 'node' }, ast)
        return { cell: out.cell, inputError: this.caseMissingInput }
      }
      let target: Cell | null = null
      for (const obj of this.objs) {
        const out = this.evalTop({ kind: 'entity', phase: 'node', object: obj }, ast)
        if (obj.input.id === targetId) target = out.cell
      }
      const inputError = this.caseMissingInput
      if (!target) {
        return { cell: { value: null, missing: { kind: 'error', detail: `用例里没有对象「${targetId}」` } }, inputError }
      }
      return { cell: target, inputError }
    } finally {
      this.caseBags = null
      this.caseMissingInput = null
    }
  }

  private evalIncludes(): void {
    const text = this.spec.entity.include
    if (!text) return
    const parsed = parseExpr(text)
    if (!parsed.ok) throw new Error(`纳入条件不能解析：${parsed.error.message}`)
    for (const obj of this.objs) {
      const got = this.evalIn({ kind: 'entity', phase: 'include', object: obj }, parsed.ast, false)
      if (got.missing) obj.excluded = `纳入条件算不出：${got.missing.detail}`
      else if (got.value === false) obj.excluded = this.spec.entity.excludeReason ?? '不纳入'
      else if (got.value !== true) obj.excluded = '纳入条件不是布尔值'
    }
  }

  private evalTop(next: Ctx, ast: ExprAst): EvalOut {
    this.inputs = []
    this.execCounts = new Map()
    const got = this.evalIn(next, ast, true)
    return { cell: { value: got.missing ? null : got.value, missing: got.missing }, inputs: this.inputs }
  }

  private excludedOut(reason: string): EvalOut {
    return { cell: { value: null, missing: { kind: 'excluded', detail: reason } }, inputs: [] }
  }

  private evalIn(next: Ctx, ast: ExprAst, capture: boolean): ExprEval {
    const prevCtx = this.ctx
    const prevRec = this.record.on
    this.ctx = next
    this.record.on = capture
    try {
      return evalExpr(ast, this.scope, this.handler)
    } finally {
      this.ctx = prevCtx
      this.record.on = prevRec
    }
  }

  private scope = (name: string): { value: unknown; missing: SpecMissing | null } => {
    const got = this.resolve(name)
    if (this.record.on) {
      const item: SpecTrace['inputs'][number] = { name, value: got.missing ? null : got.value }
      if (got.from) item.from = got.from
      this.inputs.push(item)
    }
    return { value: got.missing ? null : got.value, missing: got.missing }
  }

  private onExec(name: string, args: ExprAst[]): ExprEval {
    if (GROUP_FNS.has(name) && this.ctx.phase === 'include') {
      return { value: null, missing: { kind: 'error', detail: `纳入条件不能用函数 ${name}` } }
    }
    if ((DAY_FNS.has(name) || GROUP_FNS.has(name)) && this.ctx.kind !== 'entity') {
      throw new Error(`函数 ${name} 只能在对象节点里用`)
    }
    if (name === 'prev' && !this.ctx.object) throw new Error('函数 prev 只能在对象节点里用')
    const capture = this.record.on
    const out = this.exec(name, args)
    if (capture) {
      const n = (this.execCounts.get(name) ?? 0) + 1
      this.execCounts.set(name, n)
      const item: SpecTrace['inputs'][number] = { name: `${name}#${n}`, value: out.missing ? null : out.value }
      if (out.from) item.from = out.from
      this.inputs.push(item)
    }
    return { value: out.missing ? null : out.value, missing: out.missing }
  }

  private exec(name: string, args: ExprAst[]): ExecOut {
    const split = splitCall(name, args, this.attrIds)
    if (split.error) return fail('error', split.error)
    if (DAY_FNS.has(name)) return this.execDays(name, split)
    if (name === 'prev') return this.execPrev(split.prev!)
    if (name === 'shift' || name === 'index' || name === 'worst' || name === 'best') return this.execGrade(name, split)
    return this.execGroup(name, split)
  }

  private execDays(name: string, split: Split): ExecOut {
    const obj = this.ctx.object!
    const days = this.sortedDays(obj)
    const nums: number[] = []
    let participants = 0
    for (const day of days) {
      const dayCtx: Ctx = { kind: 'day', phase: this.ctx.phase, object: obj, day }
      if (split.where) {
        const where = this.evalIn(dayCtx, split.where, false)
        if (where.missing) return fail(where.missing.kind, where.missing.detail, `days:${participants}`)
        if (typeof where.value !== 'boolean') return fail('error', '条件必须是布尔值', `days:${participants}`)
        if (!where.value) continue
      }
      participants++
      if (name === 'count_days') continue
      const got = this.evalIn(dayCtx, split.args[0], false)
      if (got.missing) return fail(got.missing.kind, got.missing.detail, `days:${participants}`)
      if (typeof got.value !== 'number' || !Number.isFinite(got.value)) return fail('error', '逐日汇总的值必须是数字', `days:${participants}`)
      nums.push(got.value)
    }
    const from = `days:${participants}`
    if (name === 'count_days') return { value: participants, missing: null, from }
    if (participants === 0) {
      if (name === 'sum_days') return { value: 0, missing: null, from }
      return fail('error', '没有满足条件的天', from)
    }
    const sum = nums.reduce((a, b) => a + b, 0)
    if (name === 'sum_days') return { value: sum, missing: null, from }
    if (name === 'avg_days') return { value: sum / nums.length, missing: null, from }
    if (name === 'min_days') return { value: nums.reduce((a, b) => Math.min(a, b)), missing: null, from }
    return { value: nums.reduce((a, b) => Math.max(a, b)), missing: null, from }
  }

  private execPrev(id: string): ExecOut {
    const obj = this.ctx.object!
    const from = `prev:${id}`
    const previous = obj.input.previous
    const bag = this.nodeById.has(id) ? previous?.nodes : previous?.measures
    if (!bag || !Object.prototype.hasOwnProperty.call(bag, id) || bag[id] === undefined || bag[id] === null) {
      return fail('missing-measure', `缺上期 ${id}`, from)
    }
    return { value: bag[id], missing: null, from }
  }

  private execGrade(name: string, split: Split): ExecOut {
    const scaleId = split.scale!
    const from = `scale:${scaleId}`
    const scale = this.scaleById.get(scaleId)
    if (!scale) return fail('error', `没有等级「${scaleId}」`, from)
    if (scale.values.length === 0) return fail('error', `等级「${scaleId}」是空的`, from)
    if (name === 'best') return { value: scale.values[0], missing: null, from }
    if (name === 'worst') return { value: scale.values[scale.values.length - 1], missing: null, from }
    const grade = this.evalHere(split.args[0])
    if (grade.missing) return fail(grade.missing.kind, grade.missing.detail, from)
    if (typeof grade.value !== 'string') return fail('error', '等级必须是文字', from)
    const index = scale.values.indexOf(grade.value)
    if (index < 0) return fail('error', `「${grade.value}」不在等级「${scaleId}」里`, from)
    if (name === 'index') return { value: index, missing: null, from }
    const step = this.evalHere(split.args[1])
    if (step.missing) return fail(step.missing.kind, step.missing.detail, from)
    if (typeof step.value !== 'number' || !Number.isInteger(step.value)) return fail('error', '移动的级数必须是整数', from)
    let next = index - step.value
    if (next < 0) next = 0
    if (next > scale.values.length - 1) next = scale.values.length - 1
    return { value: scale.values[next], missing: null, from }
  }

  private execGroup(name: string, split: Split): ExecOut {
    const current = this.ctx.object!
    const selected = this.selectMembers(current, split.by, split.where)
    if (selected.missing) return fail(selected.missing.kind, selected.missing.detail, selected.from)
    const { members, from } = selected
    const mine = members.some((obj) => obj.input.id === current.input.id)
    if (name === 'group_count') return { value: members.length, missing: null, from }
    const positional = name === 'rank' || name === 'cum_before' || name === 'share_rank' || name === 'apportion'
    if (positional && !mine) return fail('error', '不在范围内', from)
    if (name === 'apportion') return this.execApportion(current, members, split, from)
    if (name === 'cum_before') return this.execCum(current, members, split, from)
    if (name === 'rank' || name === 'share_rank') return this.execRank(name, current, members, split, from)
    return this.execAggregate(name, current, members, split.args[0], from)
  }

  private selectMembers(current: Obj, by: string | undefined, where: ExprAst | undefined): { members: Obj[]; from: string; missing: SpecMissing | null } {
    let prefix = 'group:*'
    let key: unknown
    if (by) {
      const attr = this.attributeValue(current, by)
      if (attr.missing) return { members: [], from: `group:${by}=?:0`, missing: attr.missing }
      key = attr.value
      prefix = `group:${by}=${keyText(key)}`
    }
    const members: Obj[] = []
    for (const obj of this.objs) {
      if (obj.excluded) continue
      if (by) {
        const attr = this.attributeValue(obj, by)
        if (attr.missing || attr.value !== key) continue
      }
      if (where) {
        const capture = this.record.on && obj === current
        const got = this.evalIn({ kind: 'entity', phase: this.ctx.phase, object: obj }, where, capture)
        if (got.missing) return { members, from: `${prefix}:${members.length}`, missing: got.missing }
        if (typeof got.value !== 'boolean') return { members, from: `${prefix}:${members.length}`, missing: { kind: 'error', detail: '条件必须是布尔值' } }
        if (!got.value) continue
      }
      members.push(obj)
    }
    return { members, from: `${prefix}:${members.length}`, missing: null }
  }

  private execAggregate(name: string, current: Obj, members: Obj[], expr: ExprAst, from: string): ExecOut {
    if (members.length === 0) {
      if (name === 'group_sum') return { value: 0, missing: null, from }
      return fail('error', '没有满足条件的对象', from)
    }
    let sum = 0
    let acc: number | null = null
    for (const obj of members) {
      const got = this.evalOn(obj, expr, obj === current)
      if (got.missing) return fail(got.missing.kind, got.missing.detail, from)
      if (typeof got.value !== 'number' || !Number.isFinite(got.value)) return fail('error', '组内汇总的值必须是数字', from)
      sum += got.value
      acc = acc === null ? got.value : name === 'group_min' ? Math.min(acc, got.value) : name === 'group_max' ? Math.max(acc, got.value) : acc
    }
    if (name === 'group_sum') return { value: sum, missing: null, from }
    if (name === 'group_avg') return { value: sum / members.length, missing: null, from }
    return { value: acc, missing: null, from }
  }

  private execRank(name: 'rank' | 'share_rank', current: Obj, members: Obj[], split: Split, from: string): ExecOut {
    const rows: Array<{ id: string; value: number | string }> = []
    for (const obj of members) {
      const got = this.evalOn(obj, split.args[0], obj === current)
      if (got.missing) return fail(got.missing.kind, got.missing.detail, from)
      if ((typeof got.value !== 'number' || !Number.isFinite(got.value)) && typeof got.value !== 'string') {
        return fail('error', '排名的值必须是数字或文字', from)
      }
      rows.push({ id: obj.input.id, value: got.value })
    }
    const kind = typeof rows[0].value
    if (rows.some((row) => typeof row.value !== kind)) return fail('error', '排名的值类型不一致', from)
    const dir = split.order === 'asc' ? 1 : -1
    rows.sort((a, b) => {
      const cmp = a.value < b.value ? -1 : a.value > b.value ? 1 : 0
      if (cmp !== 0) return cmp * dir
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    const rank = rows.findIndex((row) => row.id === current.input.id) + 1
    if (name === 'rank') return { value: rank, missing: null, from }
    return { value: (rank - 1) / rows.length, missing: null, from }
  }

  private execCum(current: Obj, members: Obj[], split: Split, from: string): ExecOut {
    const rows: Array<{ id: string; order: number | string; w: number }> = []
    for (const obj of members) {
      const capture = obj === current
      const order = this.evalOn(obj, split.args[1], capture)
      if (order.missing) return fail(order.missing.kind, order.missing.detail, from)
      const weight = this.evalOn(obj, split.args[0], capture)
      if (weight.missing) return fail(weight.missing.kind, weight.missing.detail, from)
      if ((typeof order.value !== 'number' || !Number.isFinite(order.value)) && typeof order.value !== 'string') {
        return fail('error', '排名的值必须是数字或文字', from)
      }
      if (typeof weight.value !== 'number' || !Number.isFinite(weight.value)) return fail('error', '组内汇总的值必须是数字', from)
      rows.push({ id: obj.input.id, order: order.value, w: weight.value })
    }
    const kind = typeof rows[0].order
    if (rows.some((row) => typeof row.order !== kind)) return fail('error', '排名的值类型不一致', from)
    const dir = split.order === 'asc' ? 1 : -1
    rows.sort((a, b) => {
      const cmp = a.order < b.order ? -1 : a.order > b.order ? 1 : 0
      if (cmp !== 0) return cmp * dir
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    let sum = 0
    for (const row of rows) {
      if (row.id === current.input.id) break
      sum += row.w
    }
    return { value: sum, missing: null, from }
  }

  private execApportion(current: Obj, members: Obj[], split: Split, from: string): ExecOut {
    const rows: Array<{ id: string; total: number; w: number }> = []
    for (const obj of members) {
      const capture = obj === current
      const total = this.evalOn(obj, split.args[0], capture)
      if (total.missing) return fail(total.missing.kind, total.missing.detail, from)
      const weight = this.evalOn(obj, split.args[1], capture)
      if (weight.missing) return fail(weight.missing.kind, weight.missing.detail, from)
      if (typeof total.value !== 'number' || !Number.isFinite(total.value)) return fail('error', '分摊的总额必须是数字', from)
      if (typeof weight.value !== 'number' || !Number.isFinite(weight.value)) return fail('error', '分摊的权重必须是数字', from)
      rows.push({ id: obj.input.id, total: total.value, w: weight.value })
    }
    const total0 = rows[0].total
    if (rows.some((row) => row.total !== total0)) return fail('error', '分摊的总额不一致', from)
    const sumW = rows.reduce((a, row) => a + row.w, 0)
    if (sumW === 0) return fail('divide-by-zero', '分母为 0', from)
    const ordered = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const cents = apportionCents(ordered.map((row) => (total0 * row.w) / sumW))
    const mine = cents[ordered.findIndex((row) => row.id === current.input.id)]
    return { value: mine / 100, missing: null, from }
  }

  private evalOn(obj: Obj, ast: ExprAst, capture: boolean): ExprEval {
    return this.evalIn({ kind: 'entity', phase: this.ctx.phase, object: obj }, ast, this.record.on && capture)
  }

  private evalHere(ast: ExprAst): ExprEval {
    return evalExpr(ast, this.scope, this.handler)
  }

  /** The bag of the object being evaluated. An `all` node has one bag and no object. */
  private currentBag(): Record<string, unknown> | undefined {
    if (!this.caseBags) return undefined
    const id = this.ctx.object?.input.id
    if (id !== undefined && this.caseBags.has(id)) return this.caseBags.get(id)
    if (!this.ctx.object && this.caseBags.size === 1) return this.caseBags.values().next().value
    return undefined
  }

  private missingInput(name: string): Resolved {
    const detail = `用例缺少输入 ${name}`
    if (!this.caseMissingInput) this.caseMissingInput = detail
    return { value: null, missing: { kind: 'error', detail } }
  }

  private resolve(name: string): Resolved {
    if (this.caseBags) {
      const bag = this.currentBag()
      if (bag && Object.prototype.hasOwnProperty.call(bag, name)) {
        const value = bag[name]
        return { value: value === undefined ? null : value, missing: null, from: `input/${name}` }
      }
      // A constant written in the scheme does not have to be repeated in every test case.
      const param = this.paramById.get(name)
      if (param?.origin === 'scheme' && param.value !== undefined) {
        if (!isMapped(param.value)) return { value: param.value, missing: null, from: `param/${name}` }
        const by = param.value.by
        if (bag && Object.prototype.hasOwnProperty.call(bag, by)) {
          const key = String(bag[by])
          if (Object.prototype.hasOwnProperty.call(param.value.map, key)) return { value: param.value.map[key], missing: null, from: `param/${name}` }
        }
      }
      return this.missingInput(name)
    }
    const obj = this.ctx.object
    const node = this.nodeById.get(name)
    if (node) {
      if (this.ctx.phase === 'include') return { value: null, missing: { kind: 'error', detail: `纳入条件不能读节点「${name}」` } }
      if (node.over === 'all') return this.readAll(node.id)
      if (this.ctx.kind === 'all') return { value: null, missing: { kind: 'error', detail: `全体节点不能读「${name}」` } }
      if (node.over === 'day') {
        if (this.ctx.kind !== 'day' || !this.ctx.day || !obj) {
          return { value: null, missing: { kind: 'error', detail: `「${name}」是逐日节点` } }
        }
        return this.readDay(obj, node.id, this.ctx.day.date)
      }
      if (!obj) return { value: null, missing: { kind: 'error', detail: `全体节点不能读「${name}」` } }
      return this.readEntity(obj, node.id)
    }
    if (this.ctx.kind === 'day' && this.ctx.day && obj) {
      if (this.measureById.get(name)?.grain === 'day') return this.dayMeasure(obj, this.ctx.day, name)
      if (this.factById.get(name)?.grain === 'day') return this.factValue(obj, name, this.ctx.day)
    }
    const measure = this.measureById.get(name)
    if (measure) {
      if (!obj || this.ctx.kind === 'all') return { value: null, missing: { kind: 'error', detail: `全体节点不能读「${name}」` } }
      return this.monthMeasure(obj, measure)
    }
    if (this.paramById.has(name)) return this.paramValue(this.ctx.kind === 'all' ? null : obj ?? null, name)
    if (this.factById.has(name)) return this.factValue(this.ctx.kind === 'all' ? null : obj ?? null, name)
    if (this.attrIds.has(name)) {
      if (!obj || this.ctx.kind === 'all') return { value: null, missing: { kind: 'error', detail: `全体节点不能读「${name}」` } }
      const got = this.attributeValue(obj, name)
      return { ...got, from: `attr/${name}` }
    }
    if (this.ctx.kind !== 'all') {
      if (name === 'period.start') return { value: this.spec.scheme.range.from, missing: null }
      if (name === 'period.end') return { value: this.spec.scheme.range.to, missing: null }
      if (name === 'period.days') return { value: this.periodDays, missing: null }
      if (this.ctx.kind === 'day' && name === 'date' && this.ctx.day) return { value: this.ctx.day.date, missing: null }
    }
    return { value: null, missing: { kind: 'error', detail: `取不到「${name}」` } }
  }

  private readAll(id: string): Resolved {
    const from = `*/${id}`
    const cell = this.allCells.get(id)
    if (!cell) return { value: null, missing: { kind: 'error', detail: `节点「${id}」还没有值` }, from }
    return { ...cell, from }
  }

  private readEntity(obj: Obj, id: string): Resolved {
    const from = `${obj.input.id}/${id}`
    const cell = this.entityCells.get(obj.input.id)?.get(id)
    if (!cell) return { value: null, missing: { kind: 'error', detail: `节点「${id}」还没有值` }, from }
    return { ...cell, from }
  }

  private readDay(obj: Obj, id: string, date: string): Resolved {
    const from = `${obj.input.id}/${id}@${date}`
    const cell = this.dayCells.get(obj.input.id)?.get(`${id}@${date}`)
    if (!cell) return { value: null, missing: { kind: 'error', detail: `节点「${id}」还没有值` }, from }
    return { ...cell, from }
  }

  private dayMeasure(obj: Obj, day: DayRow, id: string): Resolved {
    const from = `${obj.input.id}/${id}`
    const value = day.measures[id]
    if (typeof value === 'number') return { value, missing: null, from }
    return { value: null, missing: { kind: 'missing-measure', detail: `缺度量 ${id}` }, from }
  }

  private monthMeasure(obj: Obj, measure: SpecMeasure): Resolved {
    const from = `${obj.input.id}/${measure.id}`
    const given = obj.input.measures?.[measure.id]
    if (typeof given === 'number') return { value: given, missing: null, from }
    const missing = { value: null, missing: { kind: 'missing-measure' as const, detail: `缺度量 ${measure.id}` }, from }
    if (measure.grain !== 'day' || measure.monthly === 'none') return missing
    const days = this.windowDays(obj, measure.window)
    if (days.length === 0) return missing
    if ((measure.monthly ?? 'sum') === 'last') {
      const last = [...days].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))[0]
      const value = last.measures[measure.id]
      if (typeof value !== 'number') return missing
      return { value, missing: null, from }
    }
    const nums: number[] = []
    for (const day of days) {
      const value = day.measures[measure.id]
      if (typeof value !== 'number') return missing
      nums.push(value)
    }
    const sum = nums.reduce((a, b) => a + b, 0)
    if (measure.monthly === 'avg') return { value: sum / nums.length, missing: null, from }
    return { value: sum, missing: null, from }
  }

  private windowDays(obj: Obj, window: { from: string; to: string } | undefined): DayRow[] {
    const days = obj.input.days ?? []
    if (!window) return days
    const from = resolveBound(window.from, this.spec.scheme.range)
    const to = resolveBound(window.to, this.spec.scheme.range)
    return days.filter((day) => day.date >= from && day.date <= to)
  }

  private paramValue(obj: Obj | null, id: string): Resolved {
    const from = `param/${id}`
    const spec = this.paramById.get(id)!
    if (obj && hasGiven(obj.input.params, id)) return { value: obj.input.params![id], missing: null, from }
    if (hasGiven(this.input.params, id)) return { value: this.input.params![id], missing: null, from }
    if (spec.origin === 'scheme' && spec.value !== undefined) {
      if (!isMapped(spec.value)) return { value: spec.value, missing: null, from }
      if (!obj) return fail('missing-param', `参数 ${id} 需要对象属性`, from)
      const attr = this.attributeValue(obj, spec.value.by)
      if (attr.missing) return fail('missing-param', `参数 ${id} 需要属性 ${spec.value.by}：${attr.missing.detail}`, from)
      const key = typeof attr.value === 'string' ? attr.value : typeof attr.value === 'number' ? String(attr.value) : null
      if (key === null || !Object.prototype.hasOwnProperty.call(spec.value.map, key)) {
        return fail('missing-param', `参数 ${id} 的映射里没有「${key ?? ''}」`, from)
      }
      return { value: spec.value.map[key], missing: null, from }
    }
    if (spec.origin === 'pending') return fail('pending-param', `参数 ${id} 待通知`, from)
    return fail('missing-param', `缺参数 ${id}`, from)
  }

  private factValue(obj: Obj | null, id: string, day?: DayRow): Resolved {
    const from = `fact/${id}`
    const spec = this.factById.get(id)!
    if (day && spec.grain === 'day') {
      const facts = day.facts ?? {}
      if (Object.prototype.hasOwnProperty.call(facts, id)) return { value: facts[id], missing: null, from }
      return fail('missing-fact', `缺事实 ${id}`, from)
    }
    if (obj && obj.input.facts && Object.prototype.hasOwnProperty.call(obj.input.facts, id)) {
      return { value: obj.input.facts[id], missing: null, from }
    }
    if (this.input.facts && Object.prototype.hasOwnProperty.call(this.input.facts, id)) {
      return { value: this.input.facts[id], missing: null, from }
    }
    return fail('missing-fact', `缺事实 ${id}`, from)
  }

  private attributeValue(obj: Obj, id: string): Cell {
    if (this.caseBags) {
      const bag = this.caseBags.get(obj.input.id)
      if (bag && Object.prototype.hasOwnProperty.call(bag, id)) {
        const value = bag[id]
        return { value: value === undefined ? null : value, missing: null }
      }
      return this.missingInput(id)
    }
    const given = obj.input.attributes?.[id]
    if (given !== undefined && given !== null) return { value: given, missing: null }
    const def = this.defaults.get(id)
    if (!def) return { value: null, missing: { kind: 'error', detail: `缺属性 ${id}` } }
    const stackKey = `${obj.input.id}/${id}`
    if (this.attrStack.has(stackKey)) return { value: null, missing: { kind: 'error', detail: `属性「${id}」循环引用` } }
    this.attrStack.add(stackKey)
    const prevCtx = this.ctx
    const prevRec = this.record.on
    this.ctx = { kind: 'entity', phase: this.ctx.phase, object: obj }
    this.record.on = false
    try {
      const got = evalExpr(def, this.scope, this.handler)
      return { value: got.missing ? null : got.value, missing: got.missing }
    } finally {
      this.attrStack.delete(stackKey)
      this.ctx = prevCtx
      this.record.on = prevRec
    }
  }

  private sortedDays(obj: Obj): DayRow[] {
    return [...(obj.input.days ?? [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  }

  private putEntity(obj: Obj, id: string, cell: Cell): void {
    let bag = this.entityCells.get(obj.input.id)
    if (!bag) {
      bag = new Map()
      this.entityCells.set(obj.input.id, bag)
    }
    bag.set(id, cell)
    this.values[obj.input.id][id] = cell.value
  }

  private putDay(obj: Obj, id: string, date: string, cell: Cell): void {
    let bag = this.dayCells.get(obj.input.id)
    if (!bag) {
      bag = new Map()
      this.dayCells.set(obj.input.id, bag)
    }
    bag.set(`${id}@${date}`, cell)
    this.values[obj.input.id][`${id}@${date}`] = cell.value
  }

  private traceOf(node: SpecNode, entity: string, date: string | null, out: EvalOut): SpecTrace {
    const id = entity === '*' ? `*/${node.id}` : date ? `${entity}/${node.id}@${date}` : `${entity}/${node.id}`
    return {
      id,
      node: node.id,
      name: node.name,
      entity,
      date,
      expr: node.expr,
      inputs: out.inputs,
      value: out.cell.value,
      missing: out.cell.missing,
      source: node.meta.source,
      decisions: node.meta.decisions ?? [],
    }
  }
}

function blankCase(tc: SpecTestCase): SpecCaseResult {
  return { id: tc.id, node: tc.node, ok: false, got: null, expected: tc.expected, missing: null, message: '' }
}

function runCase(spec: AssessmentSpec, tc: SpecTestCase): SpecCaseResult {
  const row = blankCase(tc)
  try {
    const node = spec.nodes.find((item) => item.id === tc.node)
    if (!node) {
      row.message = `节点「${tc.node}」不存在`
      return row
    }
    const parsed = parseExpr(node.expr)
    if (!parsed.ok) {
      row.message = `节点「${tc.node}」的表达式不能解析：${parsed.error.message}`
      return row
    }
    if (node.over === 'all' && (tc.entities?.length ?? 0) > 0) {
      row.message = `节点「${tc.node}」是全体一个值，不用 entities`
      return row
    }
    const built = caseObjects(tc)
    if ('error' in built) {
      row.message = built.error
      return row
    }
    const runner = new Runner(spec, { versionId: tc.id, objects: built.objects })
    // A day node's case gives one day's values (date included when the expression reads it).
    const out = runner.evaluateCase(parsed.ast, node.over === 'all' ? 'all' : 'entity', built.bags, built.targetId)
    if (out.inputError) {
      row.got = null
      row.missing = { kind: 'error', detail: out.inputError }
      row.message = out.inputError
      return row
    }
    row.got = out.cell.value
    row.missing = out.cell.missing
    const verdict = judgeCase(row.got, row.missing, tc.expected, tc.tolerance)
    row.ok = verdict.ok
    row.message = verdict.message
    return row
  } catch (err) {
    row.message = err instanceof Error ? err.message : String(err)
    return row
  }
}

function caseObjects(tc: SpecTestCase): { objects: SpecObjectInput[]; bags: Map<string, Record<string, unknown>>; targetId: string } | { error: string } {
  const entities = tc.entities ?? []
  if (entities.length > 0) {
    const bags = new Map<string, Record<string, unknown>>()
    const objects: SpecObjectInput[] = []
    for (const entity of entities) {
      if (bags.has(entity.id)) return { error: `用例对象「${entity.id}」重复` }
      bags.set(entity.id, entity.values ?? {})
      objects.push({ id: entity.id, attributes: {}, measures: {} })
    }
    const targetId = tc.entity ?? (entities.length === 1 ? entities[0].id : '')
    if (!targetId) return { error: '用例有多个对象，但没有指定 entity' }
    if (!bags.has(targetId)) return { error: `用例里没有对象「${targetId}」` }
    return { objects, bags, targetId }
  }
  const id = tc.entity || 'case'
  const values = tc.inputs ?? {}
  return {
    objects: [{ id, attributes: {}, measures: {} }],
    bags: new Map([[id, values]]),
    targetId: id,
  }
}

function judgeCase(got: unknown, missing: SpecMissing | null, expected: unknown, tolerance: number | undefined): { ok: boolean; message: string } {
  if (expected === null) {
    if (got === null && missing) return { ok: true, message: '' }
    if (got === null) return { ok: false, message: '期望算不出，但没有缺值原因' }
    return { ok: false, message: `期望算不出，得到 ${showValue(got)}` }
  }
  if (typeof expected === 'number' && typeof got === 'number' && Number.isFinite(expected) && Number.isFinite(got)) {
    const tol = tolerance ?? 1e-9
    if (Math.abs(got - expected) <= tol) return { ok: true, message: '' }
    return { ok: false, message: `期望 ${expected}，得到 ${got}` }
  }
  if (got === expected) return { ok: true, message: '' }
  if (missing && got === null) return { ok: false, message: `算不出：${missing.detail}` }
  return { ok: false, message: `期望 ${showValue(expected)}，得到 ${showValue(got)}` }
}

function showValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}
