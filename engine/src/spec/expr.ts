// Assessment expression language (docs/assessment-spec.md section 6).
// Text in, one value out. Day, previous-period, group, rank, grade and apportion
// calls are parsed and arity-checked here; evaluating them needs the executor.

import type { SpecMissing } from './types.ts'

export type ExprBinOp = '+' | '-' | '*' | '/' | '=' | '!=' | '<' | '<=' | '>' | '>=' | 'and' | 'or'
export type ExprUnaryOp = 'not' | 'neg'

export type ExprAst =
  | { type: 'num'; value: number }
  | { type: 'str'; value: string }
  | { type: 'bool'; value: boolean }
  | { type: 'null' }
  | { type: 'name'; name: string }
  | { type: 'list'; items: ExprAst[] }
  | { type: 'points'; items: Array<{ x: ExprAst; y: ExprAst }> }
  | { type: 'map'; entries: Array<{ key: string; value: ExprAst }> }
  | { type: 'unary'; op: ExprUnaryOp; arg: ExprAst }
  | { type: 'binary'; op: ExprBinOp; left: ExprAst; right: ExprAst }
  | { type: 'call'; name: string; args: ExprAst[] }

export interface ExprEval {
  value: unknown
  missing: SpecMissing | null
}

/** scope(name) resolves one dotted name, such as `period.start`, to a value or the earliest missing reason. */
export type ExprScope = (name: string) => { value: unknown; missing: SpecMissing | null }

/**
 * Evaluates one call marked `exec`. Arguments stay as trees: `by` and `scale` are names, and `where`
 * is evaluated once per row by the executor. `evalArg` evaluates an argument in the current scope.
 * Omitted: those calls throw `需要执行器`, unchanged.
 */
export type ExprExec = (name: string, args: ExprAst[], evalArg: (ast: ExprAst) => ExprEval) => ExprEval

export type ParseResult =
  | { ok: true; ast: ExprAst }
  | { ok: false; error: { message: string; at: number } }

type Arity =
  | { kind: 'exact'; n: number }
  | { kind: 'min'; n: number }
  | { kind: 'range'; min: number; max: number }
  | { kind: 'case' }

interface FuncSpec { arity: Arity; exec?: boolean }

// Optional tails follow the signatures in section 6. min_days / max_days / group_avg /
// group_min / group_max are written there without a full parameter list; they take the
// same optional tail as the sibling in their row (sum_days, or group_sum).
const FUNCTIONS: Record<string, FuncSpec> = {
  min: { arity: { kind: 'min', n: 2 } },
  max: { arity: { kind: 'min', n: 2 } },
  clamp: { arity: { kind: 'exact', n: 3 } },
  abs: { arity: { kind: 'exact', n: 1 } },
  round: { arity: { kind: 'exact', n: 2 } },
  floor: { arity: { kind: 'exact', n: 1 } },
  ceil: { arity: { kind: 'exact', n: 1 } },
  if: { arity: { kind: 'exact', n: 3 } },
  case: { arity: { kind: 'case' } },
  coalesce: { arity: { kind: 'exact', n: 2 } },
  known: { arity: { kind: 'exact', n: 1 } },
  interp: { arity: { kind: 'exact', n: 2 } },
  step: { arity: { kind: 'exact', n: 3 } },
  lookup: { arity: { kind: 'exact', n: 2 } },
  in: { arity: { kind: 'exact', n: 2 } },
  concat: { arity: { kind: 'min', n: 1 } },
  fail: { arity: { kind: 'exact', n: 1 } },
  days_between: { arity: { kind: 'exact', n: 2 } },
  sum_days: { arity: { kind: 'range', min: 1, max: 2 }, exec: true },
  count_days: { arity: { kind: 'range', min: 0, max: 1 }, exec: true },
  avg_days: { arity: { kind: 'range', min: 1, max: 2 }, exec: true },
  min_days: { arity: { kind: 'range', min: 1, max: 2 }, exec: true },
  max_days: { arity: { kind: 'range', min: 1, max: 2 }, exec: true },
  prev: { arity: { kind: 'exact', n: 1 }, exec: true },
  group_sum: { arity: { kind: 'range', min: 1, max: 3 }, exec: true },
  group_count: { arity: { kind: 'range', min: 0, max: 2 }, exec: true },
  group_avg: { arity: { kind: 'range', min: 1, max: 3 }, exec: true },
  group_min: { arity: { kind: 'range', min: 1, max: 3 }, exec: true },
  group_max: { arity: { kind: 'range', min: 1, max: 3 }, exec: true },
  rank: { arity: { kind: 'range', min: 2, max: 4 }, exec: true },
  cum_before: { arity: { kind: 'range', min: 3, max: 5 }, exec: true },
  share_rank: { arity: { kind: 'range', min: 2, max: 4 }, exec: true },
  shift: { arity: { kind: 'exact', n: 3 }, exec: true },
  index: { arity: { kind: 'exact', n: 2 }, exec: true },
  worst: { arity: { kind: 'exact', n: 1 }, exec: true },
  best: { arity: { kind: 'exact', n: 1 }, exec: true },
  apportion: { arity: { kind: 'range', min: 2, max: 4 }, exec: true },
}

function arityOk(arity: Arity, n: number): boolean {
  switch (arity.kind) {
    case 'exact': return n === arity.n
    case 'min': return n >= arity.n
    case 'range': return n >= arity.min && n <= arity.max
    case 'case': return n >= 1 && n % 2 === 1
  }
}

function arityExpect(arity: Arity): string {
  switch (arity.kind) {
    case 'exact': return `应为 ${arity.n} 个`
    case 'min': return `应至少为 ${arity.n} 个`
    case 'range': return `应为 ${arity.min} 到 ${arity.max} 个`
    case 'case': return '应为奇数个且至少 1 个'
  }
}

function arityMessage(name: string, arity: Arity, n: number): string {
  return `函数 ${name} 的参数个数${arityExpect(arity)}，实际是 ${n} 个`
}

class ParseFailure extends Error {
  at: number
  constructor(message: string, at: number) {
    super(message)
    this.name = 'ParseFailure'
    this.at = at
  }
}

type Token =
  | { k: 'num'; v: number; raw: string; at: number }
  | { k: 'str'; v: string; at: number }
  | { k: 'name'; v: string; at: number }
  | { k: 'bool'; v: boolean; at: number }
  | { k: 'null'; at: number }
  | { k: 'op'; v: string; at: number }
  | { k: 'punct'; v: string; at: number }
  | { k: 'eof'; at: number }

function isStart(ch: string): boolean {
  return /[\p{L}_]/u.test(ch)
}

function isCont(ch: string): boolean {
  return /[\p{L}\p{Nd}_]/u.test(ch)
}

function isAsciiDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9'
}

function isNd(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{Nd}]/u.test(ch)
}

function isSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'
}

function tokenText(t: Token): string {
  switch (t.k) {
    case 'num': return t.raw
    case 'str': return `"${t.v}"`
    case 'name': return t.v
    case 'bool': return t.v ? 'true' : 'false'
    case 'null': return 'null'
    case 'op': return t.v
    case 'punct': return t.v
    case 'eof': return '结尾'
  }
}

function tokenize(text: string): Token[] {
  const toks: Token[] = []
  const n = text.length
  let i = 0
  while (i < n) {
    const c = text[i]
    if (isSpace(c)) { i++; continue }
    if (c === '"') {
      const at = i
      i++
      let s = ''
      let closed = false
      while (i < n) {
        const ch = text[i]
        if (ch === '"') { i++; closed = true; break }
        if (ch === '\\') {
          const escAt = i
          i++
          if (i >= n) throw new ParseFailure('字符串没有结束', at)
          const e = text[i++]
          if (e === '"' || e === '\\' || e === '/') s += e
          else if (e === 'n') s += '\n'
          else if (e === 't') s += '\t'
          else if (e === 'r') s += '\r'
          else if (e === 'u') {
            const hex = text.slice(i, i + 4)
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new ParseFailure('字符串里的转义不完整', escAt)
            s += String.fromCharCode(Number.parseInt(hex, 16))
            i += 4
          } else throw new ParseFailure('字符串里的转义不认识', escAt)
          continue
        }
        s += ch
        i++
      }
      if (!closed) throw new ParseFailure('字符串没有结束', at)
      toks.push({ k: 'str', v: s, at })
      continue
    }
    if (isAsciiDigit(c)) {
      const at = i
      let raw = ''
      while (isAsciiDigit(text[i])) raw += text[i++]
      if (text[i] === '.' && isAsciiDigit(text[i + 1])) {
        raw += text[i++]
        while (isAsciiDigit(text[i])) raw += text[i++]
      }
      let percent = false
      if (text[i] === '%') { percent = true; raw += text[i++] }
      const num = Number(percent ? raw.slice(0, -1) : raw)
      if (!Number.isFinite(num)) throw new ParseFailure('数字读不出来', at)
      toks.push({ k: 'num', v: percent ? num / 100 : num, raw, at })
      continue
    }
    if (isStart(c)) {
      const at = i
      let j = i + 1
      while (j < n && isCont(text[j])) j++
      let name = text.slice(i, j)
      while (text[j] === '.') {
        const k = j + 1
        if (k < n && isStart(text[k])) {
          let t = k + 1
          while (t < n && isCont(text[t])) t++
          name += text.slice(j, t)
          j = t
          continue
        }
        if (isNd(text[k])) throw new ParseFailure('点号后面的名字不能以数字开头', k)
        break
      }
      i = j
      if (!name.includes('.')) {
        if (name === 'and' || name === 'or' || name === 'not') { toks.push({ k: 'op', v: name, at }); continue }
        if (name === 'true' || name === 'false') { toks.push({ k: 'bool', v: name === 'true', at }); continue }
        if (name === 'null') { toks.push({ k: 'null', at }); continue }
      }
      toks.push({ k: 'name', v: name, at })
      continue
    }
    if (c === '-') {
      // `->` is an arrow even with whitespace (`x -> y`). A minus is never followed by `>`.
      let j = i + 1
      while (isSpace(text[j])) j++
      if (text[j] === '>') {
        toks.push({ k: 'op', v: '->', at: i })
        i = j + 1
        continue
      }
      toks.push({ k: 'op', v: '-', at: i })
      i++
      continue
    }
    if (c === '!' || c === '<' || c === '>') {
      if (text[i + 1] === '=') { toks.push({ k: 'op', v: c + '=', at: i }); i += 2; continue }
      if (c === '!') throw new ParseFailure('不能识别「!」', i)
      toks.push({ k: 'op', v: c, at: i })
      i++
      continue
    }
    if (c === '=' || c === '+' || c === '*' || c === '/') {
      toks.push({ k: 'op', v: c, at: i })
      i++
      continue
    }
    if ('()[]{},:'.includes(c)) {
      toks.push({ k: 'punct', v: c, at: i })
      i++
      continue
    }
    throw new ParseFailure(`不能识别「${c}」`, i)
  }
  toks.push({ k: 'eof', at: n })
  return toks
}

class Parser {
  toks: Token[]
  i: number
  constructor(text: string) {
    this.toks = tokenize(text)
    this.i = 0
  }

  peek(): Token {
    return this.toks[this.i]
  }

  eatPunct(v: string): boolean {
    const t = this.peek()
    if (t.k === 'punct' && t.v === v) { this.i++; return true }
    return false
  }

  expectPunct(v: string): void {
    if (!this.eatPunct(v)) throw new ParseFailure(`这里缺了「${v}」`, this.peek().at)
  }

  eatOp(v: string): boolean {
    const t = this.peek()
    if (t.k === 'op' && t.v === v) { this.i++; return true }
    return false
  }

  eatComma(): number | null {
    const t = this.peek()
    if (t.k === 'punct' && t.v === ',') { this.i++; return t.at }
    return null
  }

  parse(): ExprAst {
    if (this.peek().k === 'eof') throw new ParseFailure('表达式是空的', 0)
    const ast = this.parseOr()
    const t = this.peek()
    if (t.k !== 'eof') throw new ParseFailure(`这里不该出现「${tokenText(t)}」`, t.at)
    return ast
  }

  parseOr(): ExprAst { return this.parseBin(['or'], () => this.parseAnd()) }
  parseAnd(): ExprAst { return this.parseBin(['and'], () => this.parseNot()) }
  // not binds looser than a comparison: `not 总分 > 80` is `not (总分 > 80)`
  parseNot(): ExprAst {
    const t = this.peek()
    if (t.k === 'op' && t.v === 'not') {
      this.i++
      return { type: 'unary', op: 'not', arg: this.parseNot() }
    }
    return this.parseCmp()
  }
  parseCmp(): ExprAst { return this.parseBin(['=', '!=', '<', '<=', '>', '>='], () => this.parseAdd()) }
  parseAdd(): ExprAst { return this.parseBin(['+', '-'], () => this.parseMul()) }
  parseMul(): ExprAst { return this.parseBin(['*', '/'], () => this.parseUnary()) }

  parseBin(ops: string[], higher: () => ExprAst): ExprAst {
    let left = higher()
    for (;;) {
      const t = this.peek()
      if (t.k !== 'op' || !ops.includes(t.v)) break
      this.i++
      const right = higher()
      left = { type: 'binary', op: t.v as ExprBinOp, left, right }
    }
    return left
  }

  parseUnary(): ExprAst {
    const t = this.peek()
    if (t.k === 'op' && t.v === '-') {
      this.i++
      return { type: 'unary', op: 'neg', arg: this.parseUnary() }
    }
    return this.parsePrimary()
  }

  parsePrimary(): ExprAst {
    const t = this.peek()
    if (t.k === 'num') { this.i++; return { type: 'num', value: t.v } }
    if (t.k === 'str') { this.i++; return { type: 'str', value: t.v } }
    if (t.k === 'bool') { this.i++; return { type: 'bool', value: t.v } }
    if (t.k === 'null') { this.i++; return { type: 'null' } }
    if (t.k === 'name') {
      this.i++
      const next = this.peek()
      if (next.k === 'punct' && next.v === '(') return this.parseCall(t.v, t.at)
      return { type: 'name', name: t.v }
    }
    if (t.k === 'punct' && t.v === '(') {
      this.i++
      const inner = this.parseOr()
      this.expectPunct(')')
      return inner
    }
    if (t.k === 'punct' && t.v === '[') { this.i++; return this.parseBracket() }
    if (t.k === 'punct' && t.v === '{') { this.i++; return this.parseMap() }
    throw this.bad(t, true)
  }

  bad(t: Token, wantExpr: boolean): ParseFailure {
    if (wantExpr && (t.k === 'eof' || (t.k === 'punct' && (t.v === ')' || t.v === ']' || t.v === '}' || t.v === ',' || t.v === ':')))) {
      return new ParseFailure('这里缺了表达式', t.at)
    }
    if (t.k === 'eof') return new ParseFailure('这里缺了表达式', t.at)
    return new ParseFailure(`这里不该出现「${tokenText(t)}」`, t.at)
  }

  parseCall(name: string, at: number): ExprAst {
    this.expectPunct('(')
    const args: ExprAst[] = []
    if (!this.eatPunct(')')) {
      for (;;) {
        args.push(this.parseOr())
        const commaAt = this.eatComma()
        if (commaAt === null) break
        const next = this.peek()
        if (next.k === 'punct' && next.v === ')') throw new ParseFailure('这里多了一个逗号', commaAt)
      }
      this.expectPunct(')')
    }
    const spec = FUNCTIONS[name]
    if (!spec) throw new ParseFailure(`未知函数 ${name}`, at)
    if (!arityOk(spec.arity, args.length)) throw new ParseFailure(arityMessage(name, spec.arity, args.length), at)
    return { type: 'call', name, args }
  }

  parseBracket(): ExprAst {
    if (this.eatPunct(']')) return { type: 'list', items: [] }
    const first = this.parseOr()
    if (this.eatOp('->')) {
      const y = this.parseOr()
      const items = [{ x: first, y }]
      for (;;) {
        const commaAt = this.eatComma()
        if (commaAt === null) break
        if (this.peek().k === 'punct' && this.peek().v === ']') throw new ParseFailure('这里多了一个逗号', commaAt)
        const x = this.parseOr()
        if (!this.eatOp('->')) throw new ParseFailure('点列的每一项都要写成 x -> y', this.peek().at)
        items.push({ x, y: this.parseOr() })
      }
      this.expectPunct(']')
      return { type: 'points', items }
    }
    const items = [first]
    for (;;) {
      const commaAt = this.eatComma()
      if (commaAt === null) break
      if (this.peek().k === 'punct' && this.peek().v === ']') throw new ParseFailure('这里多了一个逗号', commaAt)
      const expr = this.parseOr()
      if (this.peek().k === 'op' && this.peek().v === '->') {
        throw new ParseFailure('列表里不能写 ->，点列要每一项都写成 x -> y', this.peek().at)
      }
      items.push(expr)
    }
    this.expectPunct(']')
    return { type: 'list', items }
  }

  parseMap(): ExprAst {
    const entries: Array<{ key: string; value: ExprAst }> = []
    const seen = new Set<string>()
    if (this.eatPunct('}')) return { type: 'map', entries }
    for (;;) {
      const keyTok = this.peek()
      if (keyTok.k !== 'str') throw new ParseFailure('映射的键必须是双引号文字', keyTok.at)
      this.i++
      if (seen.has(keyTok.v)) throw new ParseFailure(`映射的键「${keyTok.v}」重复了`, keyTok.at)
      seen.add(keyTok.v)
      this.expectPunct(':')
      entries.push({ key: keyTok.v, value: this.parseOr() })
      const commaAt = this.eatComma()
      if (commaAt === null) break
      if (this.peek().k === 'punct' && this.peek().v === '}') throw new ParseFailure('这里多了一个逗号', commaAt)
    }
    this.expectPunct('}')
    return { type: 'map', entries }
  }
}

export function parseExpr(text: string): ParseResult {
  try {
    return { ok: true, ast: new Parser(text).parse() }
  } catch (e) {
    if (e instanceof ParseFailure) return { ok: false, error: { message: e.message, at: e.at } }
    throw e
  }
}

/** Names the tree reads, left to right, duplicates kept. Function names and map keys are not names. */
export function exprNames(ast: ExprAst): string[] {
  switch (ast.type) {
    case 'name': return [ast.name]
    case 'unary': return exprNames(ast.arg)
    case 'binary': return exprNames(ast.left).concat(exprNames(ast.right))
    case 'call': return ast.args.flatMap(exprNames)
    case 'list': return ast.items.flatMap(exprNames)
    case 'points': return ast.items.flatMap((p) => exprNames(p.x).concat(exprNames(p.y)))
    case 'map': return ast.entries.flatMap((e) => exprNames(e.value))
    case 'num':
    case 'str':
    case 'bool':
    case 'null':
      return []
  }
}

function ok(value: unknown): ExprEval {
  return { value, missing: null }
}

function miss(kind: SpecMissing['kind'], detail: string): ExprEval {
  return { value: null, missing: { kind, detail } }
}

function evalAst(ast: ExprAst, scope: ExprScope): ExprEval {
  switch (ast.type) {
    case 'num': return ok(ast.value)
    case 'str': return ok(ast.value)
    case 'bool': return ok(ast.value)
    case 'null': return ok(null)
    case 'name': return evalName(ast.name, scope)
    case 'unary': return evalUnary(ast.op, ast.arg, scope)
    case 'binary': return evalBinary(ast.op, ast.left, ast.right, scope)
    case 'list': return evalList(ast.items, scope)
    case 'points': return evalPoints(ast.items, scope)
    case 'map': return evalMap(ast.entries, scope)
    case 'call': return evalCall(ast.name, ast.args, scope)
  }
}

function evalName(name: string, scope: ExprScope): ExprEval {
  const got = scope(name)
  if (!got || typeof got !== 'object') return miss('error', `取不到「${name}」`)
  if (got.missing) return { value: null, missing: got.missing }
  return { value: got.value, missing: null }
}

function evalUnary(op: ExprUnaryOp, arg: ExprAst, scope: ExprScope): ExprEval {
  const r = evalAst(arg, scope)
  if (r.missing) return r
  if (op === 'not') {
    if (typeof r.value !== 'boolean') return miss('error', '「not」后面必须是布尔值')
    return ok(!r.value)
  }
  if (typeof r.value !== 'number' || !Number.isFinite(r.value)) return miss('error', '负号后面必须是数字')
  return ok(-r.value)
}

/**
 * and / or with three-valued logic: one side decides the result whenever it can (false and 缺值 = false,
 * true or 缺值 = true), so a filter over objects with a missing value still keeps or drops them; otherwise the
 * earliest missing reason stays.
 */
function evalLogic(op: 'and' | 'or', left: ExprAst, right: ExprAst, scope: ExprScope): ExprEval {
  const decides = op === 'and' ? false : true
  const l = evalAst(left, scope)
  if (!l.missing && typeof l.value !== 'boolean') return miss('error', `「${op}」两边都要是布尔值`)
  if (!l.missing && l.value === decides) return ok(decides)
  const r = evalAst(right, scope)
  if (!r.missing && typeof r.value !== 'boolean') return miss('error', `「${op}」两边都要是布尔值`)
  if (!r.missing && r.value === decides) return ok(decides)
  if (l.missing) return l
  if (r.missing) return r
  return ok(!decides)
}

function evalBinary(op: ExprBinOp, left: ExprAst, right: ExprAst, scope: ExprScope): ExprEval {
  if (op === 'and' || op === 'or') return evalLogic(op, left, right, scope)
  const l = evalAst(left, scope)
  if (l.missing) return l
  const r = evalAst(right, scope)
  if (r.missing) return r
  if (op === '=' || op === '!=') {
    const eq = equalValues(l.value, r.value)
    if (eq === 'bad') return miss('error', `「${op}」只能比较数字、文字、布尔或空值`)
    return ok(op === '=' ? eq : !eq)
  }
  if (op === '<' || op === '<=' || op === '>' || op === '>=') {
    if (typeof l.value === 'number' && typeof r.value === 'number') return ok(compare(l.value, r.value, op))
    if (typeof l.value === 'string' && typeof r.value === 'string') return ok(compare(l.value, r.value, op))
    return miss('error', `「${op}」只能比较数字或文字`)
  }
  if (typeof l.value !== 'number' || !Number.isFinite(l.value) || typeof r.value !== 'number' || !Number.isFinite(r.value)) {
    return miss('error', `「${op}」两边都要是数字`)
  }
  if (op === '+') return finite(l.value + r.value)
  if (op === '-') return finite(l.value - r.value)
  if (op === '*') return finite(l.value * r.value)
  if (r.value === 0) return miss('divide-by-zero', '分母为 0')
  return finite(l.value / r.value)
}

function finite(n: number): ExprEval {
  return Number.isFinite(n) ? ok(n) : miss('error', '结果不是有限数')
}

function compare(a: number | string, b: number | string, op: '<' | '<=' | '>' | '>='): boolean {
  switch (op) {
    case '<': return a < b
    case '<=': return a <= b
    case '>': return a > b
    case '>=': return a >= b
  }
}

/** Scalars of different types are not equal. Lists, maps and point lists cannot be compared. */
function equalValues(a: unknown, b: unknown): boolean | 'bad' {
  const scalar = (v: unknown) => v === null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean'
  if (!scalar(a) || !scalar(b)) return 'bad'
  if (typeof a === 'number' && typeof b === 'number') return a === b
  if (typeof a === 'string' && typeof b === 'string') return a === b
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b
  if (a === null && b === null) return true
  return false
}

function evalList(items: ExprAst[], scope: ExprScope): ExprEval {
  const out: unknown[] = []
  for (const item of items) {
    const r = evalAst(item, scope)
    if (r.missing) return r
    out.push(r.value)
  }
  return ok(out)
}

function evalPoints(items: Array<{ x: ExprAst; y: ExprAst }>, scope: ExprScope): ExprEval {
  const out: Array<{ x: unknown; y: unknown }> = []
  for (const item of items) {
    const x = evalAst(item.x, scope)
    if (x.missing) return x
    const y = evalAst(item.y, scope)
    if (y.missing) return y
    out.push({ x: x.value, y: y.value })
  }
  return ok({ points: out })
}

function evalMap(entries: Array<{ key: string; value: ExprAst }>, scope: ExprScope): ExprEval {
  const map: Record<string, unknown> = Object.create(null)
  for (const entry of entries) {
    const v = evalAst(entry.value, scope)
    if (v.missing) return v
    Object.defineProperty(map, entry.key, { value: v.value, enumerable: true, configurable: true, writable: true })
  }
  return ok({ map })
}

// The executor is installed by evalExpr for the duration of one evaluation, including nested evalExpr calls.
const execStack: Array<ExprExec | undefined> = []

function evalCall(name: string, args: ExprAst[], scope: ExprScope): ExprEval {
  const spec = FUNCTIONS[name]
  if (!spec) return miss('error', `未知函数 ${name}`)
  if (!arityOk(spec.arity, args.length)) return miss('error', arityMessage(name, spec.arity, args.length))
  // where / by clauses are per object or per day; this evaluator has no row to run them on.
  if (spec.exec) {
    const exec = execStack[execStack.length - 1]
    if (!exec) throw new Error(`需要执行器：${name}`)
    return exec(name, args, (ast) => evalAst(ast, scope))
  }
  switch (name) {
    case 'min':
    case 'max':
      return evalMinMax(name, args, scope)
    case 'clamp': return evalClamp(args, scope)
    case 'abs': return evalUnaryNum(args[0], scope, (n) => Math.abs(n), 'abs 的参数必须是数字')
    case 'floor': return evalUnaryNum(args[0], scope, (n) => Math.floor(n), 'floor 的参数必须是数字')
    case 'ceil': return evalUnaryNum(args[0], scope, (n) => Math.ceil(n), 'ceil 的参数必须是数字')
    case 'round': return evalRound(args, scope)
    case 'if': return evalIf(args, scope)
    case 'case': return evalCase(args, scope)
    case 'coalesce': return evalCoalesce(args, scope)
    case 'known': return evalKnown(args[0], scope)
    case 'interp': return evalInterp(args, scope)
    case 'step': return evalStep(args, scope)
    case 'lookup': return evalLookup(args, scope)
    case 'in': return evalIn(args, scope)
    case 'concat': return evalConcat(args, scope)
    case 'days_between': return evalDays(args, scope)
    case 'fail': return evalFail(args[0], scope)
    default: return miss('error', `未知函数 ${name}`)
  }
}

function needNum(value: unknown, message: string): number | ExprEval {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return miss('error', message)
}

function evalUnaryNum(arg: ExprAst, scope: ExprScope, fn: (n: number) => number, message: string): ExprEval {
  const r = evalAst(arg, scope)
  if (r.missing) return r
  const n = needNum(r.value, message)
  if (typeof n !== 'number') return n
  return finite(fn(n))
}

function evalMinMax(name: 'min' | 'max', args: ExprAst[], scope: ExprScope): ExprEval {
  let acc: number | null = null
  for (const arg of args) {
    const r = evalAst(arg, scope)
    if (r.missing) return r
    const n = needNum(r.value, `${name} 的参数必须是数字`)
    if (typeof n !== 'number') return n
    acc = acc === null ? n : (name === 'min' ? Math.min(acc, n) : Math.max(acc, n))
  }
  return ok(acc)
}

function evalClamp(args: ExprAst[], scope: ExprScope): ExprEval {
  const nums: number[] = []
  for (const arg of args) {
    const r = evalAst(arg, scope)
    if (r.missing) return r
    const n = needNum(r.value, 'clamp 的参数必须是数字')
    if (typeof n !== 'number') return n
    nums.push(n)
  }
  const [x, lo, hi] = nums
  if (lo > hi) return miss('error', 'clamp 的下限大于上限')
  return ok(Math.min(hi, Math.max(lo, x)))
}

/** Half away from zero. The 1e-9 nudges binary values that land just under n.5 (1.005 * 100). */
function roundHalfAway(value: number, digits: number): number {
  const p = 10 ** digits
  const n = Math.abs(value) * p
  const r = Math.floor(n + 0.5 + 1e-9)
  const out = (value < 0 ? -1 : 1) * r / p
  return Object.is(out, -0) ? 0 : out
}

function evalRound(args: ExprAst[], scope: ExprScope): ExprEval {
  const x = evalAst(args[0], scope)
  if (x.missing) return x
  const n = evalAst(args[1], scope)
  if (n.missing) return n
  const xv = needNum(x.value, 'round 的第一个参数必须是数字')
  if (typeof xv !== 'number') return xv
  const nv = needNum(n.value, 'round 的小数位数必须是数字')
  if (typeof nv !== 'number') return nv
  if (!Number.isInteger(nv) || nv < 0 || nv > 12) return miss('error', 'round 的小数位数必须是 0 到 12 的整数')
  return ok(roundHalfAway(xv, nv))
}

function evalIf(args: ExprAst[], scope: ExprScope): ExprEval {
  const c = evalAst(args[0], scope)
  if (c.missing) return c
  if (typeof c.value !== 'boolean') return miss('error', 'if 的条件必须是布尔值')
  return evalAst(c.value ? args[1] : args[2], scope)
}

function evalCase(args: ExprAst[], scope: ExprScope): ExprEval {
  const last = args.length - 1
  for (let i = 0; i < last; i += 2) {
    const c = evalAst(args[i], scope)
    if (c.missing) return c
    if (typeof c.value !== 'boolean') return miss('error', 'case 的条件必须是布尔值')
    if (c.value) return evalAst(args[i + 1], scope)
  }
  return evalAst(args[last], scope)
}

function evalCoalesce(args: ExprAst[], scope: ExprScope): ExprEval {
  const first = evalAst(args[0], scope)
  if (!first.missing && first.value !== null) return first
  return evalAst(args[1], scope)
}

function evalKnown(arg: ExprAst, scope: ExprScope): ExprEval {
  const r = evalAst(arg, scope)
  return ok(!r.missing)
}

interface NumPoint { x: number; y: number }

function asPoints(value: unknown): Array<{ x: unknown; y: unknown }> | null {
  if (!value || typeof value !== 'object' || !('points' in value)) return null
  const items = (value as { points: unknown }).points
  if (!Array.isArray(items)) return null
  for (const item of items) {
    if (!item || typeof item !== 'object' || !('x' in item) || !('y' in item)) return null
  }
  return items as Array<{ x: unknown; y: unknown }>
}

function asMap(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || !('map' in value)) return null
  const map = (value as { map: unknown }).map
  if (!map || typeof map !== 'object' || Array.isArray(map)) return null
  return map as Record<string, unknown>
}

function evalInterp(args: ExprAst[], scope: ExprScope): ExprEval {
  const x = evalAst(args[0], scope)
  if (x.missing) return x
  const raw = evalAst(args[1], scope)
  if (raw.missing) return raw
  const xv = needNum(x.value, 'interp 的第一个参数必须是数字')
  if (typeof xv !== 'number') return xv
  const pts = asPoints(raw.value)
  if (!pts) return miss('error', 'interp 的第二个参数必须是点列')
  if (pts.length === 0) return miss('error', 'interp 至少需要一个点')
  const rows: NumPoint[] = []
  for (const pt of pts) {
    if (typeof pt.x !== 'number' || !Number.isFinite(pt.x) || typeof pt.y !== 'number' || !Number.isFinite(pt.y)) {
      return miss('error', 'interp 的点必须是数字')
    }
    rows.push({ x: pt.x, y: pt.y })
  }
  rows.sort((a, b) => a.x - b.x)
  if (xv <= rows[0].x) return ok(rows[0].y)
  const last = rows[rows.length - 1]
  if (xv >= last.x) return ok(last.y)
  for (let i = 0; i < rows.length - 1; i++) {
    const a = rows[i]
    const b = rows[i + 1]
    if (xv <= b.x) {
      if (b.x === a.x) return ok(a.y)
      const t = (xv - a.x) / (b.x - a.x)
      return ok(a.y + t * (b.y - a.y))
    }
  }
  return ok(last.y)
}

const STEP: Record<string, (x: number, t: number) => boolean> = {
  le: (x, t) => x <= t,
  lt: (x, t) => x < t,
  ge: (x, t) => x >= t,
  gt: (x, t) => x > t,
}

function evalStep(args: ExprAst[], scope: ExprScope): ExprEval {
  const x = evalAst(args[0], scope)
  if (x.missing) return x
  const raw = evalAst(args[1], scope)
  if (raw.missing) return raw
  const mode = evalAst(args[2], scope)
  if (mode.missing) return mode
  const xv = needNum(x.value, 'step 的第一个参数必须是数字')
  if (typeof xv !== 'number') return xv
  const pts = asPoints(raw.value)
  if (!pts) return miss('error', 'step 的第二个参数必须是点列')
  if (typeof mode.value !== 'string' || !Object.hasOwn(STEP, mode.value)) {
    return miss('error', 'step 的比较方式必须是 le、lt、ge、gt 之一')
  }
  const pred = STEP[mode.value]
  for (const pt of pts) {
    if (typeof pt.x !== 'number' || !Number.isFinite(pt.x)) return miss('error', 'step 的门槛必须是数字')
    if (pred(xv, pt.x)) return ok(pt.y)
  }
  return miss('error', '没有落在任何一档')
}

function evalLookup(args: ExprAst[], scope: ExprScope): ExprEval {
  const key = evalAst(args[0], scope)
  if (key.missing) return key
  const raw = evalAst(args[1], scope)
  if (raw.missing) return raw
  let k: string
  if (typeof key.value === 'string') k = key.value
  else if (typeof key.value === 'number' && Number.isFinite(key.value)) k = String(key.value)
  else return miss('error', 'lookup 的键必须是文字或数字')
  const map = asMap(raw.value)
  if (!map) return miss('error', 'lookup 的第二个参数必须是映射')
  if (!Object.hasOwn(map, k)) return miss('error', `映射里没有「${k}」`)
  return ok(map[k])
}

function evalIn(args: ExprAst[], scope: ExprScope): ExprEval {
  const x = evalAst(args[0], scope)
  if (x.missing) return x
  const raw = evalAst(args[1], scope)
  if (raw.missing) return raw
  if (!Array.isArray(raw.value)) return miss('error', 'in 的第二个参数必须是列表')
  for (const item of raw.value) {
    if (equalValues(x.value, item) === true) return ok(true)
  }
  return ok(false)
}

function textOf(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (value === null) return ''
  return null
}

function evalConcat(args: ExprAst[], scope: ExprScope): ExprEval {
  let s = ''
  for (const arg of args) {
    const r = evalAst(arg, scope)
    if (r.missing) return r
    const part = textOf(r.value)
    if (part === null) return miss('error', 'concat 的参数必须是文字、数字、布尔或空值')
    s += part
  }
  return ok(s)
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

function evalDays(args: ExprAst[], scope: ExprScope): ExprEval {
  const a = evalAst(args[0], scope)
  if (a.missing) return a
  const b = evalAst(args[1], scope)
  if (b.missing) return b
  if (typeof a.value !== 'string' || typeof b.value !== 'string') return miss('error', 'days_between 的参数必须是日期文字')
  const da = dateUtc(a.value)
  const db = dateUtc(b.value)
  if (da === null) return miss('error', `「${a.value}」不是 YYYY-MM-DD 日期`)
  if (db === null) return miss('error', `「${b.value}」不是 YYYY-MM-DD 日期`)
  return ok(Math.round((db - da) / 86400000))
}

/** fail(text): the value cannot be computed, for the reason written. */
function evalFail(arg: ExprAst, scope: ExprScope): ExprEval {
  const r = evalAst(arg, scope)
  if (r.missing) return r
  return miss('error', typeof r.value === 'string' ? r.value : String(r.value))
}

export function evalExpr(ast: ExprAst, scope: ExprScope, exec?: ExprExec): ExprEval {
  execStack.push(exec)
  try {
    return evalAst(ast, scope)
  } finally {
    execStack.pop()
  }
}
