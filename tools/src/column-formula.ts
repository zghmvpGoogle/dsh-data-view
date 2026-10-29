// Parse, display and row-check a formula a model declares on a table column.
// AST nodes match the engine ({op,args} / {ref} / {const}); a whole-column aggregate is {agg, ref}.
// Display follows library-host formulaTokens: + − × ÷, brackets only where precedence needs them.
// Pure: no I/O. render calls this; this does not call render.
import type { ColumnRef, ColumnToken } from '@dsa/fixtures'

export type FormulaAst =
  | { const: number }
  | { ref: string }
  | { op: 'add' | 'sub' | 'mul' | 'div' | 'min' | 'max' | 'abs' | 'neg'; args: FormulaAst[] }
  | { agg: 'sum' | 'avg' | 'median' | 'count'; ref: string }

/** `refs` is distinct `{名称}` in order of first appearance, row refs and aggregate refs together. */
export interface ParsedFormula {
  target?: string
  ast: FormulaAst
  refs: string[]
}

export interface FormulaEnv {
  rows: number
  /** Value of a ref on a row: number, null (empty cell / no value), or undefined when the ref is unknown. */
  value(ref: string, row: number): number | null | undefined
}

export type CheckResult =
  | { ok: true; rows: number }
  | { ok: false; kind: 'unknown-ref'; ref: string; error: string }
  | { ok: false; kind: 'missing'; ref: string; row: number; error: string }
  | { ok: false; kind: 'mismatch'; row: number; expected: string; actual: number | null; error: string }
  | { ok: false; kind: 'cycle'; path: string[]; error: string }

type OpName = 'add' | 'sub' | 'mul' | 'div' | 'min' | 'max' | 'abs' | 'neg'
type AggName = 'sum' | 'avg' | 'median' | 'count'
type BinaryOp = 'add' | 'sub' | 'mul' | 'div'

/** Accepted operator characters: ASCII + - * / and − × ÷ (U+2212, U+00D7, U+00F7). */
const BINARY: Record<string, BinaryOp> = {
  '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '−': 'sub', '×': 'mul', '÷': 'div',
}
const AGG_VERB: Record<AggName, string> = { sum: '求和', avg: '求平均', median: '求中位数', count: '计数' }

interface Parser {
  text: string
  i: number
  refs: string[]
  seen: Set<string>
}

interface Eval {
  value: number | null
  missing?: string
  missingRef?: string
}

class ParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ParseError'
  }
}

/**
 * Parse a model formula.
 * A top-level `=` (not inside braces or parentheses) splits `结果名 = 表达式`; otherwise the whole text is the expression.
 * @returns a Chinese error that names the 1-based character index and the nearby text, for the model.
 */
export function parseFormula(text: string): { ok: true; formula: ParsedFormula } | { ok: false; error: string } {
  if (typeof text !== 'string') return { ok: false, error: '公式不是字符串' }
  const st: Parser = { text, i: 0, refs: [], seen: new Set() }
  try {
    const eq = topEquals(text)
    let target = ''
    if (eq >= 0) {
      target = text.slice(0, eq).trim()
      if (!target) fail(st, eq, '等号左边缺少结果名')
      st.i = eq + 1
    }
    const ast = parseExpr(st)
    skip(st)
    if (st.i < text.length) fail(st, st.i, `多余的内容「${text[st.i] ?? ''}」`)
    const formula: ParsedFormula = target ? { target, ast, refs: st.refs } : { ast, refs: st.refs }
    return { ok: true, formula }
  } catch (e) {
    if (e instanceof ParseError) return { ok: false, error: e.message }
    throw e
  }
}

/**
 * Tokens a header can show. `target = ` is included when the formula named its result.
 * Operators are ` + ` ` − ` ` × ` ` ÷ `; unary minus is `−`; calls are `min(a, b)`, `abs(x)`, `sum(列)`.
 * Brackets follow library-host formulaTokens: weaker operands, and a same-precedence right operand of − ÷ (or ÷ under ×).
 * A ref `resolve` cannot map becomes plain text; adjacent plain-text tokens are merged.
 */
export function formulaDisplay(formula: ParsedFormula, resolve: (ref: string) => ColumnRef | null): ColumnToken[] {
  const tokens: ColumnToken[] = []
  const pushText = (text: string): void => {
    if (!text) return
    const last = tokens[tokens.length - 1]
    if (last && last.ref === undefined) tokens[tokens.length - 1] = { text: last.text + text }
    else tokens.push({ text })
  }
  const pushRef = (name: string): void => {
    const ref = resolve(name)
    if (ref) tokens.push({ text: name, ref })
    else pushText(name)
  }
  const show = (node: FormulaAst): void => {
    if ('const' in node) {
      pushText(formatConst(node.const))
      return
    }
    if ('agg' in node) {
      pushText(`${node.agg}(`)
      pushRef(node.ref)
      pushText(')')
      return
    }
    if ('ref' in node) {
      pushRef(node.ref)
      return
    }
    if (node.op === 'min' || node.op === 'max' || node.op === 'abs') {
      pushText(`${node.op}(`)
      node.args.forEach((arg, i) => {
        if (i > 0) pushText(', ')
        show(arg)
      })
      pushText(')')
      return
    }
    if (node.op === 'neg') {
      const arg = node.args[0]
      pushText('−')
      if (!arg) return
      const wrap = precOf(arg) < precOf(node)
      if (wrap) pushText('(')
      show(arg)
      if (wrap) pushText(')')
      return
    }
    const symbol = symbolOf(node.op)
    node.args.forEach((arg, i) => {
      if (i > 0) pushText(symbol)
      // Left operand: brackets only when it binds weaker. Right operands of a non-associative
      // operator (− ÷), and a ÷ under ×, also need brackets at equal precedence.
      const weaker = precOf(arg) < precOf(node)
      const same = i > 0 && precOf(arg) === precOf(node)
      const equalOnRight = same && (node.op === 'sub' || node.op === 'div' || (node.op === 'mul' && 'op' in arg && arg.op === 'div'))
      if (weaker || equalOnRight) pushText('(')
      show(arg)
      if (weaker || equalOnRight) pushText(')')
    })
  }
  if (formula.target) pushText(`${formula.target} = `)
  show(formula.ast)
  return tokens
}

/**
 * Value of one row. Division by zero, a null or unknown operand, an all-empty aggregate, or a non-finite
 * result yields `value: null` and a Chinese `missing` reason. Unknown refs are missing here; {@link checkFormula}
 * reports them as `unknown-ref` before walking rows. Median of an even count averages the two middle numbers.
 */
export function evaluateRow(formula: ParsedFormula, row: number, env: FormulaEnv): { value: number | null; missing?: string } {
  const got = evalAst(formula.ast, row, env, new Map())
  if (got.value !== null && Number.isFinite(got.value)) return { value: got.value }
  return { value: null, missing: got.missing ?? '结果不是有限数' }
}

/**
 * Check a declared formula against the column the model wrote.
 * Refs are resolved at row 0 first (`env.rows === 0` skips that); `undefined` is `unknown-ref`, `null` is an empty cell.
 * Then each `expected` row: `null` requires a null result; otherwise `|actual − v| ≤ displayTolerance(v, text) + 1e-9 × max(1, |v|)`.
 * A null result whose reason is a missing value is `missing` (first such ref); any other disagreement is `mismatch`.
 * `row` is the 0-based index; the error text counts from 1 and is what the model should read.
 * Aggregates read `env.rows` rows, so that length should match `expected`. Cycles are not detected here — use {@link formulaOrder}.
 */
export function checkFormula(formula: ParsedFormula, expected: readonly ({ v: number; text?: string } | null)[], env: FormulaEnv): CheckResult {
  if (env.rows > 0) {
    for (const ref of formula.refs) {
      if (env.value(ref, 0) === undefined) {
        return { ok: false, kind: 'unknown-ref', ref, error: `引用「${ref}」不存在，公式无法验算` }
      }
    }
  }
  const cache = new Map<string, Eval>()
  for (let row = 0; row < expected.length; row++) {
    const cell = expected[row]
    const got = evalAst(formula.ast, row, env, cache)
    if (cell === undefined || cell === null) {
      if (got.value === null) continue
      return mismatch(row, '空', got.value)
    }
    const label = cell.text ? cell.text : String(cell.v)
    if (got.value === null) {
      if (got.missingRef) {
        return {
          ok: false,
          kind: 'missing',
          ref: got.missingRef,
          row,
          error: `第 ${row + 1} 行取不到「${got.missingRef}」的值：期望 ${label}，按公式算得 空`,
        }
      }
      return mismatch(row, label, null, got.missing)
    }
    const slack = displayTolerance(cell.v, cell.text) + 1e-9 * Math.max(1, Math.abs(cell.v))
    if (!Number.isFinite(cell.v) || Math.abs(got.value - cell.v) > slack) return mismatch(row, label, got.value)
  }
  return { ok: true, rows: expected.length }
}

/**
 * Half a unit in the last displayed place: `0.5 × 10^-d`.
 * Without `text`, `d` is the decimal places of `v`, capped at 6.
 * With `text`, `d` is the decimal places of the first number (thousands commas allowed).
 * If `text` contains `%` / `％` and that number is within 1% of `v × 100`, `v` is a ratio and `d` grows by 2.
 */
export function displayTolerance(v: number, text: string | undefined): number {
  const places = text ? placesFromText(v, text) : placesOfValue(v)
  return 0.5 * 10 ** -places
}

/**
 * Computation order of columns, dependencies first.
 * `formulas` maps a column to the columns its formula cites; citations that are not keys are ignored.
 * A cycle returns the loop with the start repeated, e.g. `['a', 'b', 'a']`.
 */
export function formulaOrder(formulas: Readonly<Record<string, readonly string[]>>): { ok: true; order: string[] } | { ok: false; path: string[] } {
  const keys = Object.keys(formulas)
  const known = new Set(keys)
  const deps = new Map<string, string[]>()
  const users = new Map<string, string[]>()
  for (const key of keys) users.set(key, [])
  for (const key of keys) {
    const list: string[] = []
    const seen = new Set<string>()
    for (const ref of formulas[key] ?? []) {
      if (!known.has(ref) || seen.has(ref)) continue
      seen.add(ref)
      list.push(ref)
      users.get(ref)?.push(key)
    }
    deps.set(key, list)
  }
  const indegree = new Map<string, number>()
  for (const key of keys) indegree.set(key, deps.get(key)?.length ?? 0)
  const ready = keys.filter(key => (indegree.get(key) ?? 0) === 0)
  const order: string[] = []
  for (let cursor = 0; cursor < ready.length; cursor++) {
    const key = ready[cursor]
    if (key === undefined) break
    order.push(key)
    for (const user of users.get(key) ?? []) {
      const left = (indegree.get(user) ?? 1) - 1
      indegree.set(user, left)
      if (left === 0) ready.push(user)
    }
  }
  if (order.length === keys.length) return { ok: true, order }
  const done = new Set(order)
  return { ok: false, path: cyclePath(keys.filter(key => !done.has(key)), deps) }
}

function mismatch(row: number, expected: string, actual: number | null, reason?: string): CheckResult {
  const got = actual === null || !Number.isFinite(actual) ? '空' : actual.toPrecision(6)
  const why = reason ? `（${reason}）` : ''
  return { ok: false, kind: 'mismatch', row, expected, actual, error: `第 ${row + 1} 行不符：期望 ${expected}，按公式算得 ${got}${why}` }
}

function topEquals(text: string): number {
  let brace = 0
  let paren = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{') brace++
    else if (ch === '}') { if (brace > 0) brace-- }
    else if (brace > 0) continue
    else if (ch === '(' || ch === '（') paren++
    else if (ch === ')' || ch === '）') { if (paren > 0) paren-- }
    else if (paren === 0 && (ch === '=' || ch === '＝')) return i
  }
  return -1
}

function parseExpr(st: Parser): FormulaAst {
  let left = parseTerm(st)
  for (;;) {
    skip(st)
    const op = binaryAt(st)
    if (op !== 'add' && op !== 'sub') break
    st.i++
    const right = parseTerm(st)
    left = { op, args: [left, right] }
  }
  return left
}

function parseTerm(st: Parser): FormulaAst {
  let left = parseUnary(st)
  for (;;) {
    skip(st)
    const op = binaryAt(st)
    if (op !== 'mul' && op !== 'div') break
    st.i++
    const right = parseUnary(st)
    left = { op, args: [left, right] }
  }
  return left
}

function parseUnary(st: Parser): FormulaAst {
  skip(st)
  const ch = st.text[st.i]
  if (ch === '-' || ch === '−') {
    st.i++
    return { op: 'neg', args: [parseUnary(st)] }
  }
  return parsePrimary(st)
}

function parsePrimary(st: Parser): FormulaAst {
  skip(st)
  const ch = st.text[st.i]
  if (ch === undefined) fail(st, st.i, '缺少表达式')
  if (ch === '(' || ch === '（') {
    const open = st.i
    st.i++
    skip(st)
    if (st.text[st.i] === ')' || st.text[st.i] === '）') fail(st, open, '括号里缺少表达式')
    const inner = parseExpr(st)
    skip(st)
    const close = st.text[st.i]
    if (close !== ')' && close !== '）') fail(st, st.i, '缺少右括号')
    st.i++
    return inner
  }
  if (ch === '{') return parseRef(st)
  if (isDigit(ch) || (ch === '.' && isDigit(st.text[st.i + 1]))) return parseNumber(st)
  if (isIdentStart(ch)) return parseCall(st)
  if (ch === '＝') fail(st, st.i, '请把全角等号「＝」改成半角「=」')
  const hint = /\p{L}/u.test(ch) ? '，列名要写成 {列名}' : ''
  fail(st, st.i, `无法识别的符号「${ch}」${hint}`)
}

function parseNumber(st: Parser): FormulaAst {
  const start = st.i
  if (st.text[st.i] === '.') st.i++
  while (isDigit(st.text[st.i])) st.i++
  if (st.text[start] !== '.' && st.text[st.i] === '.') {
    const dot = st.i
    st.i++
    if (!isDigit(st.text[st.i])) fail(st, dot, '小数点后缺少数字')
    while (isDigit(st.text[st.i])) st.i++
  }
  const raw = st.text.slice(start, st.i)
  const n = Number(raw)
  if (!Number.isFinite(n)) fail(st, start, `数字「${raw}」超出范围`)
  return { const: n }
}

function parseRef(st: Parser): FormulaAst {
  const start = st.i
  st.i++
  const begin = st.i
  while (st.i < st.text.length && st.text[st.i] !== '}') st.i++
  if (st.i >= st.text.length) fail(st, start, '缺少右花括号')
  const name = st.text.slice(begin, st.i).trim()
  st.i++
  if (!name) fail(st, start, '花括号里缺少列名')
  if (!st.seen.has(name)) {
    st.seen.add(name)
    st.refs.push(name)
  }
  return { ref: name }
}

function parseCall(st: Parser): FormulaAst {
  const start = st.i
  st.i++
  while (isIdentPart(st.text[st.i])) st.i++
  const name = st.text.slice(start, st.i)
  skip(st)
  const next = st.text[st.i]
  if (next !== '(' && next !== '（') {
    if (isFn(name)) fail(st, start, `函数「${name}」后面缺少括号`)
    fail(st, start, `未知的写法「${name}」，列名要写成 {${name}}`)
  }
  st.i++
  const args: FormulaAst[] = []
  skip(st)
  if (!isClose(st)) {
    for (;;) {
      args.push(parseExpr(st))
      skip(st)
      if (isComma(st)) {
        st.i++
        skip(st)
        if (isClose(st) || st.text[st.i] === undefined) fail(st, st.i, '逗号后面缺少参数')
        continue
      }
      break
    }
  }
  if (!isClose(st)) fail(st, st.i, '缺少右括号')
  st.i++
  return finishCall(name, args, st, start)
}

function finishCall(name: string, args: FormulaAst[], st: Parser, pos: number): FormulaAst {
  if (isAgg(name)) {
    const arg = args.length === 1 ? args[0] : undefined
    if (!arg || !isPlainRef(arg)) fail(st, pos, `${name} 的参数必须正好是一个 {列名}`)
    return { agg: name, ref: arg.ref }
  }
  if (name === 'abs') {
    const arg = args.length === 1 ? args[0] : undefined
    if (!arg) fail(st, pos, 'abs 只接受一个参数')
    return { op: 'abs', args: [arg] }
  }
  if (name === 'min' || name === 'max') {
    if (args.length < 1) fail(st, pos, `${name} 至少需要一个参数`)
    return { op: name, args }
  }
  fail(st, pos, `未知函数「${name}」，只支持 min、max、abs、sum、avg、median、count`)
}

function evalAst(node: FormulaAst, row: number, env: FormulaEnv, cache: Map<string, Eval>): Eval {
  if ('const' in node) return Number.isFinite(node.const) ? { value: node.const } : { value: null, missing: '结果不是有限数' }
  if ('agg' in node) {
    const key = `${node.agg}\0${node.ref}`
    const hit = cache.get(key)
    if (hit) return hit
    const computed = aggregate(node.agg, node.ref, env)
    cache.set(key, computed)
    return computed
  }
  if ('ref' in node) return readRef(node.ref, env.value(node.ref, row))
  return evalOp(node.op, node.args, row, env, cache)
}

function readRef(ref: string, v: number | null | undefined): Eval {
  if (v === undefined) return { value: null, missing: `引用「${ref}」不存在`, missingRef: ref }
  if (v === null) return { value: null, missing: `取不到「${ref}」的值`, missingRef: ref }
  if (!Number.isFinite(v)) return { value: null, missing: `「${ref}」不是有限数` }
  return { value: v }
}

function evalOp(op: OpName, args: readonly FormulaAst[], row: number, env: FormulaEnv, cache: Map<string, Eval>): Eval {
  const vals: number[] = []
  for (const arg of args) {
    const got = evalAst(arg, row, env, cache)
    if (got.value === null) return got
    vals.push(got.value)
  }
  if (op === 'neg') return finite(neg(vals), '结果不是有限数')
  if (op === 'abs') return finite(abs(vals), '结果不是有限数')
  if (op === 'min') return finite(pick(vals, Math.min), '结果不是有限数')
  if (op === 'max') return finite(pick(vals, Math.max), '结果不是有限数')
  if (op === 'add') return finite(vals.reduce((a, b) => a + b, 0), '加法结果不是有限数')
  if (op === 'mul') return finite(vals.reduce((a, b) => a * b, 1), '乘法结果不是有限数')
  if (op === 'sub') return foldSub(vals)
  return foldDiv(vals)
}

function neg(vals: readonly number[]): number {
  const v = vals[0]
  return v === undefined ? Number.NaN : -v
}

function abs(vals: readonly number[]): number {
  const v = vals[0]
  return v === undefined ? Number.NaN : Math.abs(v)
}

function pick(vals: readonly number[], fn: (...ns: number[]) => number): number {
  return vals.length === 0 ? Number.NaN : fn(...vals)
}

function foldSub(vals: readonly number[]): Eval {
  const first = vals[0]
  if (first === undefined) return { value: null, missing: '减法缺少操作数' }
  let acc = first
  for (let i = 1; i < vals.length; i++) {
    const v = vals[i]
    if (v === undefined) return { value: null, missing: '减法缺少操作数' }
    acc -= v
  }
  return finite(acc, '减法结果不是有限数')
}

function foldDiv(vals: readonly number[]): Eval {
  const first = vals[0]
  if (first === undefined) return { value: null, missing: '除法缺少操作数' }
  let acc = first
  for (let i = 1; i < vals.length; i++) {
    const d = vals[i]
    if (d === undefined) return { value: null, missing: '除法缺少操作数' }
    if (d === 0) return { value: null, missing: '除数为 0' }
    acc /= d
  }
  return finite(acc, '除法结果不是有限数')
}

function aggregate(kind: AggName, ref: string, env: FormulaEnv): Eval {
  const values: number[] = []
  for (let row = 0; row < env.rows; row++) {
    const v = env.value(ref, row)
    if (v === undefined) return { value: null, missing: `引用「${ref}」不存在`, missingRef: ref }
    if (v === null) continue
    if (!Number.isFinite(v)) return { value: null, missing: `「${ref}」不是有限数` }
    values.push(v)
  }
  // An all-empty column has nothing to aggregate, count included: the non-empty count is not invented as 0.
  if (values.length === 0) return { value: null, missing: `「${ref}」全为空，无法${AGG_VERB[kind]}` }
  if (kind === 'count') return { value: values.length }
  if (kind === 'sum') return finite(values.reduce((a, b) => a + b, 0), '求和结果不是有限数')
  if (kind === 'avg') return finite(values.reduce((a, b) => a + b, 0) / values.length, '平均结果不是有限数')
  return finite(medianOf(values), '中位数结果不是有限数')
}

function medianOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  const hi = sorted[mid]
  if (hi === undefined) return Number.NaN
  if (sorted.length % 2 === 1) return hi
  const lo = sorted[mid - 1]
  return lo === undefined ? hi : (lo + hi) / 2
}

function finite(value: number, missing: string): Eval {
  if (!Number.isFinite(value)) return { value: null, missing }
  return { value: value === 0 ? 0 : value }
}

const NUMBER_IN_TEXT = /[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+/

function placesFromText(v: number, text: string): number {
  const match = NUMBER_IN_TEXT.exec(text)
  const raw = match?.[0]
  if (!raw) return placesOfValue(v)
  let places = placesOfTextNumber(raw)
  if ((text.includes('%') || text.includes('％')) && closeToScaled(Number(raw.replace(/,/g, '')), v)) places += 2
  return places
}

function placesOfTextNumber(raw: string): number {
  const body = raw.replace(/^[+-]/, '').replace(/,/g, '')
  const dot = body.indexOf('.')
  return dot < 0 ? 0 : body.length - dot - 1
}

function placesOfValue(v: number): number {
  if (!Number.isFinite(v)) return 0
  const fixed = Math.abs(v).toFixed(6)
  if (fixed.includes('e') || fixed.includes('E')) return 0
  const trimmed = fixed.replace(/0+$/, '').replace(/\.$/, '')
  const dot = trimmed.indexOf('.')
  return dot < 0 ? 0 : trimmed.length - dot - 1
}

function closeToScaled(shown: number, v: number): boolean {
  if (!Number.isFinite(shown) || !Number.isFinite(v)) return false
  const scaled = v * 100
  const diff = Math.abs(shown - scaled)
  const base = Math.abs(scaled)
  if (base === 0) return diff <= 1e-9
  return diff / base <= 0.01
}

function cyclePath(nodes: readonly string[], deps: ReadonlyMap<string, readonly string[]>): string[] {
  const inSet = new Set(nodes)
  const color = new Map<string, number>()
  const stack: string[] = []
  const visit = (key: string): string[] | null => {
    color.set(key, 1)
    stack.push(key)
    for (const dep of deps.get(key) ?? []) {
      if (!inSet.has(dep)) continue
      const state = color.get(dep) ?? 0
      if (state === 1) {
        const at = stack.indexOf(dep)
        return at < 0 ? [dep, dep] : [...stack.slice(at), dep]
      }
      if (state === 0) {
        const found = visit(dep)
        if (found) return found
      }
    }
    stack.pop()
    color.set(key, 2)
    return null
  }
  for (const key of nodes) {
    if ((color.get(key) ?? 0) !== 0) continue
    const found = visit(key)
    if (found) return found
  }
  const first = nodes[0]
  return first === undefined ? [] : [first, first]
}

function precOf(node: FormulaAst): number {
  if ('op' in node) {
    if (node.op === 'add' || node.op === 'sub') return 1
    if (node.op === 'mul' || node.op === 'div') return 2
  }
  return 3
}

function symbolOf(op: BinaryOp): string {
  if (op === 'add') return ' + '
  if (op === 'sub') return ' − '
  if (op === 'mul') return ' × '
  return ' ÷ '
}

function formatConst(n: number): string {
  if (!Number.isFinite(n)) return String(n)
  const text = String(Math.abs(n))
  return n < 0 ? `−${text}` : text
}

function fail(st: Parser, pos: number, reason: string): never {
  const at = pos >= st.text.length && st.text.length > 0 ? st.text.length - 1 : Math.max(0, Math.min(pos, st.text.length))
  const snip = nearby(st.text, at)
  const detail = snip && !reason.includes('「') ? `${reason}，附近是「${snip}」` : reason
  throw new ParseError(`第 ${at + 1} 个字符附近：${detail}`)
}

function nearby(text: string, pos: number): string {
  if (!text) return ''
  const at = Math.max(0, Math.min(pos, text.length))
  const from = Math.max(0, at - 6)
  const to = Math.min(text.length, Math.max(at + 1, at + 6))
  let snip = text.slice(from, to).replace(/\s+/g, ' ')
  if (!snip) return ''
  if (from > 0) snip = `…${snip}`
  if (to < text.length) snip = `${snip}…`
  return snip
}

function binaryAt(st: Parser): BinaryOp | null {
  const ch = st.text[st.i]
  if (ch === undefined) return null
  return BINARY[ch] ?? null
}

function skip(st: Parser): void {
  while (st.i < st.text.length && isSpace(st.text[st.i])) st.i++
}

function isSpace(ch: string | undefined): boolean {
  return ch !== undefined && /\s/.test(ch)
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9'
}

function isIdentStart(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z_]/.test(ch)
}

function isIdentPart(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch)
}

function isClose(st: Parser): boolean {
  const ch = st.text[st.i]
  return ch === ')' || ch === '）'
}

function isComma(st: Parser): boolean {
  const ch = st.text[st.i]
  return ch === ',' || ch === '，'
}

function isFn(name: string): boolean {
  return isAgg(name) || name === 'min' || name === 'max' || name === 'abs'
}

function isAgg(name: string): name is AggName {
  return name === 'sum' || name === 'avg' || name === 'median' || name === 'count'
}

function isPlainRef(node: FormulaAst): node is { ref: string } {
  return 'ref' in node && !('agg' in node)
}
