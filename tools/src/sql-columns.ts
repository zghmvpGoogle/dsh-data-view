// Parse a SQLite SELECT into the columns a result header can open: expression text, the fields it
// reads (table alias resolved), and the where / group by / having text. CTE, subquery, UNION family,
// and SELECT * come back as complex with whatever outer list we could still read. Never throws.

export interface SqlField {
  table: string | null
  column: string
}

export interface SqlColumn {
  /** Output column name exactly as SQLite names it: the alias; for a bare (optionally qualified) column ref, the column name without table prefix or quotes; otherwise the expression text as written. */
  name: string
  /** The select-list expression as written (trimmed, alias removed). */
  expression: string
  /** Columns the expression reads, in order of appearance, duplicates dropped; table is the real table name (alias resolved), null when unqualified and the query reads several tables. Quotes removed. */
  fields: SqlField[]
  /** The expression calls an aggregate (count/sum/avg/min/max/total/group_concat) at top level or nested. */
  aggregate: boolean
}

export type SqlColumns =
  | { complex: false; tables: string[]; columns: SqlColumn[]; where?: string; groupBy: string[]; having?: string }
  | { complex: true; reason: string; tables: string[]; columns: { name: string; expression: string }[] }

const REASON_CTE = '含 CTE'
const REASON_SUBQUERY = '含子查询'
const REASON_UNION = '含 UNION'
const REASON_INTERSECT = '含 INTERSECT'
const REASON_EXCEPT = '含 EXCEPT'
const REASON_STAR = '含 SELECT *'
const REASON_BAD = '无法解析'

const AGGREGATES = new Set(['count', 'sum', 'avg', 'min', 'max', 'total', 'group_concat'])

const KEYWORDS = new Set([
  'select', 'distinct', 'all', 'from', 'where', 'group', 'by', 'having', 'order', 'limit', 'offset',
  'union', 'intersect', 'except', 'with', 'recursive', 'as', 'on', 'using', 'join', 'inner', 'left',
  'right', 'full', 'cross', 'outer', 'natural', 'indexed', 'not', 'and', 'or', 'in', 'is', 'null',
  'like', 'glob', 'regexp', 'match', 'between', 'escape', 'case', 'when', 'then', 'else', 'end',
  'cast', 'exists', 'over', 'partition', 'filter', 'window', 'asc', 'desc', 'nulls', 'first', 'last',
  'rows', 'range', 'groups', 'unbounded', 'preceding', 'following', 'current', 'row', 'exclude',
  'ties', 'others', 'no', 'collate', 'isnull', 'notnull', 'true', 'false', 'current_date', 'current_time',
  'current_timestamp', 'materialized', 'into', 'values', 'raise',
])

/** Keywords that end a select item (they cannot be a bare alias). */
const SELECT_END = new Set([
  'from', 'where', 'group', 'having', 'order', 'limit', 'union', 'intersect', 'except',
])

/** Keywords that end a table primary (they cannot be a bare table alias). */
const TABLE_ALIAS_END = new Set([
  'where', 'group', 'having', 'window', 'order', 'limit', 'union', 'intersect', 'except',
  'join', 'on', 'using', 'inner', 'left', 'right', 'full', 'cross', 'natural', 'indexed', 'outer',
])

const LITERALS = new Set(['null', 'true', 'false', 'current_date', 'current_time', 'current_timestamp'])

type Kind = 'ident' | 'string' | 'number' | 'blob' | 'param' | 'op' | 'star' | 'lparen' | 'rparen' | 'comma' | 'dot' | 'semi' | 'eof'

interface Tok {
  kind: Kind
  text: string
  value: string
  start: number
  end: number
  kw: string | null
}

interface RawField {
  qualifier: string | null
  column: string
}

interface Expr {
  fields: RawField[]
  aggregate: boolean
  /** Set when the expression is a bare (optionally qualified) column reference. */
  bare: string | null
  start: number
  end: number
}

interface RawCol {
  name: string
  expression: string
  rawFields: RawField[]
  fields: SqlField[]
  aggregate: boolean
}

interface Scope {
  aliasMap: Map<string, string>
  tableCount: number
  singleTable: string | null
  whereText: string | undefined
  havingText: string | undefined
  groupBy: string[]
}

function unparsed(): SqlColumns {
  return { complex: true, reason: REASON_BAD, tables: [], columns: [] }
}

function isIdStart(code: number): boolean {
  if (code >= 0x80) return true
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
}

function isIdCont(code: number): boolean {
  return isIdStart(code) || (code >= 48 && code <= 57) || code === 36
}

function step(sql: string, i: number): number {
  const code = sql.charCodeAt(i)
  return code >= 0xd800 && code <= 0xdbff ? i + 2 : i + 1
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9'
}

function isHex(ch: string): boolean {
  return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')
}

/** Scan a numeric literal. Returns the end index, or the start index when `i` is not a number. */
function scanNumber(sql: string, i: number): number {
  const n = sql.length
  const ch = sql[i] ?? ''
  const next = sql[i + 1] ?? ''
  if (ch === '0' && (next === 'x' || next === 'X') && isHex(sql[i + 2] ?? '')) {
    let j = i + 2
    while (j < n && (isHex(sql[j] ?? '') || sql[j] === '_')) j++
    return j
  }
  let j = i
  let saw = false
  if (ch === '.') {
    j++
    while (j < n && (isDigit(sql[j] ?? '') || sql[j] === '_')) {
      if (sql[j] !== '_') saw = true
      j++
    }
    if (!saw) return i
  } else {
    while (j < n && (isDigit(sql[j] ?? '') || sql[j] === '_')) {
      if (sql[j] !== '_') saw = true
      j++
    }
    if (!saw) return i
    if (j < n && sql[j] === '.') {
      j++
      while (j < n && (isDigit(sql[j] ?? '') || sql[j] === '_')) j++
    }
  }
  if (j < n && (sql[j] === 'e' || sql[j] === 'E')) {
    let k = j + 1
    if (k < n && (sql[k] === '+' || sql[k] === '-')) k++
    const exp = k
    while (k < n && (isDigit(sql[k] ?? '') || sql[k] === '_')) k++
    if (k > exp && sql[exp] !== '_') j = k
  }
  return j
}

function tokenize(sql: string): Tok[] | null {
  const toks: Tok[] = []
  const n = sql.length
  let i = 0
  const push = (kind: Kind, start: number, end: number, value: string, kw: string | null): void => {
    toks.push({ kind, text: sql.slice(start, end), value, start, end, kw })
  }
  while (i < n) {
    const ch = sql[i] ?? ''
    const code = sql.charCodeAt(i)
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      i++
      continue
    }
    if (ch === '-' && sql[i + 1] === '-') {
      i += 2
      while (i < n && sql[i] !== '\n' && sql[i] !== '\r') i++
      continue
    }
    if (ch === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end < 0 ? n : end + 2
      continue
    }
    if (ch === "'") {
      let j = i + 1
      let value = ''
      while (j < n) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            value += "'"
            j += 2
            continue
          }
          push('string', i, j + 1, value, null)
          i = j + 1
          break
        }
        value += sql[j]
        j++
      }
      if (j >= n) return null
      continue
    }
    if (ch === '"' || ch === '`' || ch === '[') {
      const close = ch === '[' ? ']' : ch
      let j = i + 1
      let value = ''
      let closed = false
      while (j < n) {
        if (sql[j] === close) {
          if (close !== ']' && sql[j + 1] === close) {
            value += close
            j += 2
            continue
          }
          push('ident', i, j + 1, value, null)
          i = j + 1
          closed = true
          break
        }
        value += sql[j]
        j++
      }
      if (!closed) return null
      continue
    }
    if ((ch === 'x' || ch === 'X') && sql[i + 1] === "'") {
      let j = i + 2
      while (j < n && isHex(sql[j] ?? '')) j++
      if (j === i + 2 || sql[j] !== "'" || (j - (i + 2)) % 2 !== 0) return null
      push('blob', i, j + 1, sql.slice(i, j + 1), null)
      i = j + 1
      continue
    }
    if (isDigit(ch) || (ch === '.' && isDigit(sql[i + 1] ?? ''))) {
      const end = scanNumber(sql, i)
      if (end === i) return null
      push('number', i, end, sql.slice(i, end), null)
      i = end
      continue
    }
    if (ch === '?') {
      let j = i + 1
      while (j < n && isDigit(sql[j] ?? '')) j++
      push('param', i, j, sql.slice(i, j), null)
      i = j
      continue
    }
    if ((ch === ':' || ch === '@' || ch === '$' || ch === '#') && isIdStart(sql.charCodeAt(i + 1) || 0)) {
      let j = step(sql, i + 1)
      while (j < n && isIdCont(sql.charCodeAt(j) || 0)) j = step(sql, j)
      push('param', i, j, sql.slice(i, j), null)
      i = j
      continue
    }
    const two = sql.slice(i, i + 3)
    const op3 = two === '->>' ? 3 : 0
    const pair = sql.slice(i, i + 2)
    const op2 = pair === '->' || pair === '||' || pair === '<<' || pair === '>>' || pair === '<=' || pair === '>=' || pair === '<>' || pair === '!=' || pair === '==' ? 2 : 0
    if (op3 || op2) {
      const len = op3 || op2
      push('op', i, i + len, sql.slice(i, i + len), null)
      i += len
      continue
    }
    if (ch === '*') {
      push('star', i, i + 1, '*', null)
      i++
      continue
    }
    if (ch === '(') {
      push('lparen', i, i + 1, '(', null)
      i++
      continue
    }
    if (ch === ')') {
      push('rparen', i, i + 1, ')', null)
      i++
      continue
    }
    if (ch === ',') {
      push('comma', i, i + 1, ',', null)
      i++
      continue
    }
    if (ch === '.') {
      push('dot', i, i + 1, '.', null)
      i++
      continue
    }
    if (ch === ';') {
      push('semi', i, i + 1, ';', null)
      i++
      continue
    }
    if ('+-/%=<>&|~'.includes(ch)) {
      push('op', i, i + 1, ch, null)
      i++
      continue
    }
    if (isIdStart(code)) {
      let j = step(sql, i)
      while (j < n && isIdCont(sql.charCodeAt(j) || 0)) j = step(sql, j)
      const text = sql.slice(i, j)
      const kw = KEYWORDS.has(text.toLowerCase()) ? text.toLowerCase() : null
      push('ident', i, j, text, kw)
      i = j
      continue
    }
    return null
  }
  toks.push({ kind: 'eof', text: '', value: '', start: n, end: n, kw: null })
  return toks
}

class Parser {
  private readonly sql: string
  private readonly toks: Tok[]
  private i = 0
  private failed = false
  private reason: string | null = null
  private readonly tables: string[] = []
  private readonly tableSpell = new Map<string, string>()
  private aliasMap = new Map<string, string>()
  private tableCount = 0
  private singleTable: string | null = null
  private readonly cteNames = new Set<string>()
  private whereText: string | undefined
  private havingText: string | undefined
  private groupBy: string[] = []
  private depth = 0

  constructor(sql: string, toks: Tok[]) {
    this.sql = sql
    this.toks = toks
  }

  run(): SqlColumns {
    while (this.atSemi()) this.next()
    const cols = this.parseQuery()
    while (this.atSemi()) this.next()
    if (!this.atEof()) this.fail()
    if (this.failed && !this.reason) this.reason = REASON_BAD
    return this.finish(cols)
  }

  private finish(cols: RawCol[]): SqlColumns {
    const tables = [...this.tables]
    if (this.reason) {
      return {
        complex: true,
        reason: this.reason,
        tables,
        columns: cols.map(col => ({ name: col.name, expression: col.expression })),
      }
    }
    const where = this.whereText
    const having = this.havingText
    return {
      complex: false,
      tables,
      columns: cols.map(col => ({
        name: col.name,
        expression: col.expression,
        fields: col.fields,
        aggregate: col.aggregate,
      })),
      groupBy: [...this.groupBy],
      ...(where !== undefined ? { where } : {}),
      ...(having !== undefined ? { having } : {}),
    }
  }

  private parseQuery(): RawCol[] {
    if (this.failed) return []
    if (this.atKw('with')) {
      this.setReason(REASON_CTE)
      this.parseWith()
      if (this.failed) return []
    }
    if (!this.atKw('select')) {
      this.fail()
      return []
    }
    return this.parseSelectStmt()
  }

  private parseWith(): void {
    this.next()
    this.eatKw('recursive')
    while (!this.failed) {
      if (!this.atIdent()) {
        this.fail()
        return
      }
      this.cteNames.add(this.readIdent().toLowerCase())
      if (this.atLparen()) this.skipParenGroup()
      if (!this.eatKw('as')) {
        this.fail()
        return
      }
      this.eatKw('not')
      this.eatKw('materialized')
      if (!this.eatLparen()) {
        this.fail()
        return
      }
      const saved = this.enterScope()
      if (this.atKw('select') || this.atKw('with')) this.parseQuery()
      else this.skipToClose()
      this.exitScope(saved)
      this.expectRparen()
      if (!this.eatComma()) break
    }
  }

  private parseSelectStmt(): RawCol[] {
    if (this.failed) return []
    const cols = this.parseSelectList()
    this.parseFrom()
    this.resolveCols(cols)
    this.parseWhere()
    this.parseGroupBy()
    this.parseHaving()
    this.parseWindowClause()
    this.parseCompounds()
    this.parseOrderBy()
    this.parseLimit()
    return cols
  }

  private parseSelectList(): RawCol[] {
    const cols: RawCol[] = []
    if (!this.eatKw('select')) {
      this.fail()
      return cols
    }
    if (this.atKw('distinct') || this.atKw('all')) this.next()
    if (this.isSelectEnd() || this.atEof()) {
      this.fail()
      return cols
    }
    while (!this.failed) {
      const col = this.parseSelectItem()
      if (col) cols.push(col)
      if (!this.eatComma()) break
      if (this.isSelectEnd() || this.atEof()) {
        this.fail()
        break
      }
    }
    return cols
  }

  private parseSelectItem(): RawCol | null {
    if (this.failed) return null
    if (this.atStar() || this.isQualifiedStar()) return this.parseStarItem()
    const expr = this.parseExpr()
    if (this.failed) return null
    const alias = this.parseSelectAlias()
    const expression = this.span(expr.start, expr.end)
    const name = alias ?? expr.bare ?? expression
    if (!name && !expression) return null
    return { name, expression, rawFields: expr.fields, fields: [], aggregate: expr.aggregate }
  }

  private parseStarItem(): RawCol {
    this.setReason(REASON_STAR)
    const start = this.i
    if (this.atStar()) this.next()
    else {
      while (!this.atStar() && !this.atEof()) this.next()
      if (this.atStar()) this.next()
    }
    const expression = this.span(start, this.i - 1)
    const alias = this.parseSelectAlias()
    return { name: alias ?? '*', expression, rawFields: [], fields: [], aggregate: false }
  }

  private parseSelectAlias(): string | null {
    if (this.failed) return null
    if (this.eatKw('as')) {
      if (!this.atIdent()) {
        this.fail()
        return null
      }
      return this.readIdent()
    }
    if (this.atIdent() && !this.isSelectEnd(this.peek())) return this.readIdent()
    return null
  }

  private parseFrom(): void {
    if (this.failed || !this.eatKw('from')) return
    this.parseFromItem()
  }

  private parseFromItem(): void {
    this.parseTablePrimary()
    this.parseJoinTail()
  }

  private parseJoinTail(): void {
    while (!this.failed) {
      if (this.eatComma()) {
        this.parseTablePrimary()
        continue
      }
      if (!this.startsJoin()) break
      this.parseJoinOp()
      this.parseTablePrimary()
      if (this.eatKw('on')) this.parseExpr()
      else if (this.eatKw('using')) this.parseUsing()
    }
  }

  private startsJoin(): boolean {
    return this.atKw('join') || this.atKw('natural') || this.atKw('cross')
      || this.atKw('inner') || this.atKw('left') || this.atKw('right') || this.atKw('full')
  }

  private parseJoinOp(): void {
    if (this.eatKw('natural')) {
      this.eatJoinType()
      if (!this.eatKw('join')) this.fail()
      return
    }
    if (this.eatKw('cross')) {
      if (!this.eatKw('join')) this.fail()
      return
    }
    this.eatJoinType()
    if (!this.eatKw('join')) this.fail()
  }

  private eatJoinType(): void {
    if (this.atKw('inner') || this.atKw('left') || this.atKw('right') || this.atKw('full')) {
      this.next()
      this.eatKw('outer')
    }
  }

  private parseTablePrimary(): void {
    if (this.failed) return
    if (this.atLparen()) {
      if (this.lookaheadKw(1, 'select') || this.lookaheadKw(1, 'with')) {
        this.next()
        this.parseSubqueryBody()
        this.expectRparen()
        this.parseTableAlias(null)
        this.parseIndexed()
        return
      }
      this.next()
      this.parseFromItem()
      this.expectRparen()
      this.parseTableAlias(null)
      return
    }
    if (!this.atIdent()) {
      this.fail()
      return
    }
    const parts = this.readQualName()
    if (!parts || parts.length === 0) {
      this.fail()
      return
    }
    if (this.atLparen()) this.parseParenArgs()
    const name = parts[parts.length - 1] ?? ''
    if (this.cteNames.has(name.toLowerCase())) {
      this.parseTableAlias(null)
      this.parseIndexed()
      return
    }
    const real = this.addTable(name)
    const alias = this.parseTableAlias(real)
    if (alias) this.addAlias(alias, real)
    this.parseIndexed()
  }

  private parseTableAlias(table: string | null): string | null {
    if (this.failed) return null
    if (this.eatKw('as')) {
      if (!this.atIdent()) {
        this.fail()
        return null
      }
      const alias = this.readIdent()
      if (table) this.addAlias(alias, table)
      return alias
    }
    if (this.atKw('not') && this.lookaheadKw(1, 'indexed')) return null
    if (this.atIdent() && !TABLE_ALIAS_END.has(this.peek().kw ?? '')) {
      const alias = this.readIdent()
      if (table) this.addAlias(alias, table)
      return alias
    }
    return null
  }

  private parseIndexed(): void {
    if (this.eatKw('indexed')) {
      this.eatKw('by')
      if (this.atIdent()) this.next()
      return
    }
    if (this.atKw('not') && this.lookaheadKw(1, 'indexed')) {
      this.next()
      this.next()
    }
  }

  private parseUsing(): void {
    if (!this.eatLparen()) {
      this.fail()
      return
    }
    while (!this.failed && !this.atRparen() && !this.atEof()) {
      if (this.atIdent() || this.atComma()) this.next()
      else {
        this.fail()
        return
      }
    }
    this.expectRparen()
  }

  private parseParenArgs(): void {
    if (!this.eatLparen()) return
    if (this.atRparen()) {
      this.next()
      return
    }
    while (!this.failed) {
      this.parseExpr()
      if (!this.eatComma()) break
    }
    this.expectRparen()
  }

  private parseWhere(): void {
    if (this.failed || !this.eatKw('where')) return
    const expr = this.parseExpr()
    if (!this.failed) this.whereText = this.span(expr.start, expr.end)
  }

  private parseGroupBy(): void {
    if (this.failed || !this.eatKw('group')) return
    if (!this.eatKw('by')) {
      this.fail()
      return
    }
    const items: string[] = []
    while (!this.failed && !this.isGroupStop() && !this.atEof()) {
      const start = this.i
      this.parseExpr()
      if (this.atKw('asc') || this.atKw('desc')) this.next()
      items.push(this.span(start, this.i - 1))
      if (!this.eatComma()) break
    }
    this.groupBy = items
  }

  private parseHaving(): void {
    if (this.failed || !this.eatKw('having')) return
    const expr = this.parseExpr()
    if (!this.failed) this.havingText = this.span(expr.start, expr.end)
  }

  private parseWindowClause(): void {
    if (this.failed || !this.atKw('window')) return
    this.next()
    while (!this.failed) {
      if (!this.atIdent()) {
        this.fail()
        return
      }
      this.next()
      if (!this.eatKw('as')) {
        this.fail()
        return
      }
      this.parseWindowSpec(this.blank(this.i))
      if (!this.eatComma()) break
    }
  }

  private parseCompounds(): void {
    while (!this.failed && (this.atKw('union') || this.atKw('intersect') || this.atKw('except'))) {
      const kw = this.peek().kw
      this.setReason(kw === 'intersect' ? REASON_INTERSECT : kw === 'except' ? REASON_EXCEPT : REASON_UNION)
      this.next()
      if (this.atKw('all')) this.next()
      if (!this.atKw('select')) {
        this.fail()
        return
      }
      const saved = this.enterScope()
      this.parseSelectStmt()
      this.exitScope(saved)
    }
  }

  private parseOrderBy(): void {
    if (this.failed || !this.eatKw('order')) return
    if (!this.eatKw('by')) {
      this.fail()
      return
    }
    while (!this.failed && !this.isOrderStop() && !this.atEof()) {
      this.parseExpr()
      this.eatOrderSuffix()
      if (!this.eatComma()) break
    }
  }

  private parseLimit(): void {
    if (this.failed || !this.eatKw('limit')) return
    this.parseExpr()
    if (this.eatComma() || this.eatKw('offset')) this.parseExpr()
  }

  private parseExpr(): Expr {
    if (this.failed) return this.dummy()
    if (++this.depth > 80) {
      this.depth--
      this.fail()
      return this.dummy()
    }
    const expr = this.parseOr()
    this.depth--
    return expr
  }

  private parseOr(): Expr {
    let left = this.parseAnd()
    while (!this.failed && this.eatKw('or')) left = this.merge(left, this.parseAnd())
    return left
  }

  private parseAnd(): Expr {
    let left = this.parseNot()
    while (!this.failed && this.eatKw('and')) left = this.merge(left, this.parseNot())
    return left
  }

  private parseNot(): Expr {
    if (this.failed) return this.dummy()
    if (this.atKw('not')) {
      const start = this.i
      this.next()
      const inner = this.parseNot()
      return { fields: inner.fields, aggregate: inner.aggregate, bare: null, start, end: inner.end }
    }
    return this.parseComparison()
  }

  private parseComparison(): Expr {
    let left = this.parseBitOr()
    while (!this.failed) {
      if (this.eatKw('is')) {
        this.eatKw('not')
        if (this.eatKw('distinct')) {
          if (!this.eatKw('from')) this.fail()
          left = this.merge(left, this.parseBitOr())
        } else {
          left = this.merge(left, this.parseBitOr())
        }
        continue
      }
      if (this.atKw('not') && this.isNotPred()) {
        this.next()
        left = this.parsePredicate(left)
        continue
      }
      if (this.atKw('in') || this.atKw('like') || this.atKw('glob') || this.atKw('match') || this.atKw('regexp') || this.atKw('between')) {
        left = this.parsePredicate(left)
        continue
      }
      if (this.atKw('isnull') || this.atKw('notnull')) {
        this.next()
        left = { ...left, bare: null, end: this.i - 1 }
        continue
      }
      if (this.atOp('=') || this.atOp('==') || this.atOp('!=') || this.atOp('<>') || this.atOp('<') || this.atOp('>') || this.atOp('<=') || this.atOp('>=')) {
        this.next()
        left = this.merge(left, this.parseBitOr())
        continue
      }
      break
    }
    return left
  }

  private isNotPred(): boolean {
    const kw = this.peek(1).kw
    return kw === 'in' || kw === 'like' || kw === 'glob' || kw === 'match' || kw === 'regexp' || kw === 'between'
  }

  private parsePredicate(left: Expr): Expr {
    const kw = this.peek().kw
    this.next()
    if (kw === 'in') {
      if (!this.eatLparen()) {
        this.fail()
        return left
      }
      if (this.lookaheadKw(0, 'select') || this.lookaheadKw(0, 'with')) {
        this.parseSubqueryBody()
        this.expectRparen()
        return { ...left, bare: null, end: this.i - 1 }
      }
      if (!this.atRparen()) {
        while (!this.failed && !this.atRparen() && !this.atEof()) {
          left = this.merge(left, this.parseExpr())
          if (!this.eatComma()) break
        }
      }
      this.expectRparen()
      return { ...left, bare: null, end: this.i - 1 }
    }
    if (kw === 'between') {
      left = this.merge(left, this.parseBitOr())
      if (!this.eatKw('and')) this.fail()
      left = this.merge(left, this.parseBitOr())
      return left
    }
    left = this.merge(left, this.parseBitOr())
    if (this.eatKw('escape')) left = this.merge(left, this.parseBitOr())
    return left
  }

  private parseBitOr(): Expr {
    let left = this.parseBitAnd()
    while (!this.failed && this.atOp('|')) {
      this.next()
      left = this.merge(left, this.parseBitAnd())
    }
    return left
  }

  private parseBitAnd(): Expr {
    let left = this.parseShift()
    while (!this.failed && this.atOp('&')) {
      this.next()
      left = this.merge(left, this.parseShift())
    }
    return left
  }

  private parseShift(): Expr {
    let left = this.parseConcat()
    while (!this.failed && (this.atOp('<<') || this.atOp('>>'))) {
      this.next()
      left = this.merge(left, this.parseConcat())
    }
    return left
  }

  private parseConcat(): Expr {
    let left = this.parseAdd()
    while (!this.failed && this.atOp('||')) {
      this.next()
      left = this.merge(left, this.parseAdd())
    }
    return left
  }

  private parseAdd(): Expr {
    let left = this.parseMul()
    while (!this.failed && (this.atOp('+') || this.atOp('-'))) {
      this.next()
      left = this.merge(left, this.parseMul())
    }
    return left
  }

  private parseMul(): Expr {
    let left = this.parseArrow()
    while (!this.failed && (this.atStar() || this.atOp('/') || this.atOp('%'))) {
      this.next()
      left = this.merge(left, this.parseArrow())
    }
    return left
  }

  private parseArrow(): Expr {
    let left = this.parseUnary()
    while (!this.failed && (this.atOp('->') || this.atOp('->>'))) {
      this.next()
      left = this.merge(left, this.parseUnary())
    }
    return left
  }

  private parseUnary(): Expr {
    if (this.failed) return this.dummy()
    if (this.atOp('+') || this.atOp('-') || this.atOp('~')) {
      const start = this.i
      this.next()
      const inner = this.parseUnary()
      return { fields: inner.fields, aggregate: inner.aggregate, bare: null, start, end: inner.end }
    }
    let expr = this.parsePrimary()
    while (!this.failed) {
      if (this.eatKw('collate')) {
        if (this.atIdent()) this.next()
        else this.fail()
      } else if (this.atKw('isnull') || this.atKw('notnull')) {
        this.next()
      } else {
        break
      }
      expr = { ...expr, bare: null, end: this.i - 1 }
    }
    return expr
  }

  private parsePrimary(): Expr {
    if (this.failed) return this.dummy()
    const start = this.i
    if (this.atLparen()) {
      if (this.lookaheadKw(1, 'select') || this.lookaheadKw(1, 'with')) {
        this.next()
        this.parseSubqueryBody()
        this.expectRparen()
        return { fields: [], aggregate: false, bare: null, start, end: this.i - 1 }
      }
      this.next()
      const inner = this.parseExpr()
      this.expectRparen()
      // SQLite keeps the column name through parentheses: `(t.a)` is still named `a`.
      return { fields: inner.fields, aggregate: inner.aggregate, bare: inner.bare, start, end: this.i - 1 }
    }
    if (this.atStar()) {
      this.next()
      return { fields: [], aggregate: false, bare: null, start, end: start }
    }
    if (this.atIdent()) {
      const kw = this.peek().kw
      if (kw === 'case') return this.parseCase()
      if (kw === 'cast' && this.peek(1).kind === 'lparen') return this.parseCast()
      if (kw === 'exists' && this.peek(1).kind === 'lparen') return this.parseExists()
      if (kw && LITERALS.has(kw) && this.peek(1).kind !== 'lparen') {
        this.next()
        return { fields: [], aggregate: false, bare: null, start, end: start }
      }
      const parts = this.readQualName()
      if (!parts) {
        this.fail()
        return this.dummy()
      }
      if (this.atDot() && this.peek(1).kind === 'star') {
        this.setReason(REASON_STAR)
        this.next()
        this.next()
        return { fields: [], aggregate: false, bare: null, start, end: this.i - 1 }
      }
      if (this.atLparen()) return this.parseCall(start, parts)
      const column = parts[parts.length - 1] ?? ''
      const qualifier = parts.length >= 2 ? (parts[parts.length - 2] ?? null) : null
      return { fields: [{ qualifier, column }], aggregate: false, bare: column, start, end: this.i - 1 }
    }
    if (this.peek().kind === 'number' || this.peek().kind === 'string' || this.peek().kind === 'blob' || this.peek().kind === 'param') {
      this.next()
      return { fields: [], aggregate: false, bare: null, start, end: start }
    }
    this.fail()
    if (this.i === start && !this.atEof()) this.next()
    return this.dummy()
  }

  private parseCall(start: number, parts: string[]): Expr {
    const name = (parts[parts.length - 1] ?? '').toLowerCase()
    const expr = this.blank(start)
    expr.aggregate = AGGREGATES.has(name)
    expr.end = this.i - 1
    this.parseArgs(expr)
    return this.parseFilterOver(expr)
  }

  private parseArgs(into: Expr): void {
    if (!this.eatLparen()) {
      this.fail()
      return
    }
    if (this.eatRparen()) {
      into.end = this.i - 1
      return
    }
    if (this.atKw('distinct')) this.next()
    while (!this.failed && !this.atRparen() && !this.atEof()) {
      this.take(into, this.parseExpr())
      if (!this.eatComma()) break
    }
    this.expectRparen()
    into.end = this.i - 1
    into.bare = null
  }

  private parseFilterOver(expr: Expr): Expr {
    if (this.atKw('filter')) {
      this.next()
      if (!this.eatLparen() || !this.eatKw('where')) this.fail()
      this.take(expr, this.parseExpr())
      this.expectRparen()
    }
    if (this.atKw('over')) {
      this.next()
      if (this.atLparen()) this.parseWindowSpec(expr)
      else if (this.atIdent()) this.next()
      else this.fail()
    }
    expr.end = this.i - 1
    expr.bare = null
    return expr
  }

  private parseWindowSpec(into: Expr): void {
    if (!this.eatLparen()) {
      this.fail()
      return
    }
    if (this.eatKw('partition')) {
      if (!this.eatKw('by')) this.fail()
      this.parseWindowExprs(into, () => this.atKw('order') || this.atFrame() || this.atRparen())
    }
    if (this.eatKw('order')) {
      if (!this.eatKw('by')) this.fail()
      while (!this.failed && !this.atFrame() && !this.atRparen() && !this.atEof()) {
        this.take(into, this.parseExpr())
        this.eatOrderSuffix()
        if (!this.eatComma()) break
      }
    }
    if (this.atFrame()) this.parseFrame(into)
    this.expectRparen()
    into.end = this.i - 1
  }

  private parseWindowExprs(into: Expr, stop: () => boolean): void {
    while (!this.failed && !stop() && !this.atEof()) {
      this.take(into, this.parseExpr())
      if (!this.eatComma()) break
    }
  }

  private parseFrame(into: Expr): void {
    this.next()
    if (this.eatKw('between')) {
      this.parseFrameBound(into)
      if (!this.eatKw('and')) this.fail()
      this.parseFrameBound(into)
    } else {
      this.parseFrameBound(into)
    }
    if (!this.eatKw('exclude')) return
    if (this.eatKw('current')) {
      if (!this.eatKw('row')) this.fail()
    } else if (this.eatKw('group') || this.eatKw('ties')) {
      return
    } else if (this.eatKw('no')) {
      if (!this.eatKw('others')) this.fail()
    } else {
      this.fail()
    }
  }

  private parseFrameBound(into: Expr): void {
    if (this.eatKw('unbounded')) {
      if (this.atKw('preceding') || this.atKw('following')) this.next()
      else this.fail()
      return
    }
    if (this.eatKw('current')) {
      if (!this.eatKw('row')) this.fail()
      return
    }
    this.take(into, this.parseExpr())
    if (this.atKw('preceding') || this.atKw('following')) this.next()
    else this.fail()
  }

  private parseCase(): Expr {
    const start = this.i
    this.next()
    const expr = this.blank(start)
    if (!this.atKw('when')) this.take(expr, this.parseExpr())
    if (!this.atKw('when')) this.fail()
    while (this.eatKw('when')) {
      this.take(expr, this.parseExpr())
      if (!this.eatKw('then')) this.fail()
      this.take(expr, this.parseExpr())
    }
    if (this.eatKw('else')) this.take(expr, this.parseExpr())
    if (!this.eatKw('end')) this.fail()
    expr.end = this.i - 1
    expr.bare = null
    return expr
  }

  private parseCast(): Expr {
    const start = this.i
    this.next()
    const expr = this.blank(start)
    if (!this.eatLparen()) this.fail()
    this.take(expr, this.parseExpr())
    if (!this.eatKw('as')) this.fail()
    this.parseTypeName()
    this.expectRparen()
    expr.end = this.i - 1
    expr.bare = null
    return expr
  }

  private parseTypeName(): void {
    if (!this.atIdent()) {
      this.fail()
      return
    }
    this.next()
    while (this.atIdent()) this.next()
    if (this.atLparen()) this.skipParenGroup()
  }

  private parseExists(): Expr {
    const start = this.i
    this.next()
    if (!this.eatLparen()) {
      this.fail()
      return this.dummy()
    }
    this.parseSubqueryBody()
    this.expectRparen()
    return { fields: [], aggregate: false, bare: null, start, end: this.i - 1 }
  }

  private parseSubqueryBody(): void {
    this.setReason(REASON_SUBQUERY)
    const saved = this.enterScope()
    if (this.atKw('select') || this.atKw('with')) this.parseQuery()
    else this.fail()
    this.exitScope(saved)
  }

  private eatOrderSuffix(): void {
    if (this.atKw('asc') || this.atKw('desc')) this.next()
    if (this.eatKw('nulls')) {
      if (this.atKw('first') || this.atKw('last')) this.next()
    }
  }

  private resolveCols(cols: RawCol[]): void {
    for (const col of cols) col.fields = this.dedupe(col.rawFields.map(field => this.resolve(field)))
  }

  private resolve(raw: RawField): SqlField {
    if (raw.qualifier !== null) {
      return { table: this.aliasMap.get(raw.qualifier.toLowerCase()) ?? null, column: raw.column }
    }
    if (this.tableCount === 1 && this.singleTable !== null) return { table: this.singleTable, column: raw.column }
    return { table: null, column: raw.column }
  }

  private dedupe(fields: SqlField[]): SqlField[] {
    const out: SqlField[] = []
    const seen = new Set<string>()
    for (const field of fields) {
      const key = `${field.table?.toLowerCase() ?? ''}\0${field.column.toLowerCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(field)
    }
    return out
  }

  private addTable(name: string): string {
    const key = name.toLowerCase()
    let real = this.tableSpell.get(key)
    if (!real) {
      real = name
      this.tableSpell.set(key, name)
      this.tables.push(name)
    }
    this.tableCount++
    this.singleTable = this.tableCount === 1 ? real : null
    this.aliasMap.set(key, real)
    return real
  }

  private addAlias(alias: string, table: string): void {
    this.aliasMap.set(alias.toLowerCase(), table)
  }

  private enterScope(): Scope {
    const saved: Scope = {
      aliasMap: this.aliasMap,
      tableCount: this.tableCount,
      singleTable: this.singleTable,
      whereText: this.whereText,
      havingText: this.havingText,
      groupBy: this.groupBy,
    }
    this.aliasMap = new Map()
    this.tableCount = 0
    this.singleTable = null
    this.whereText = undefined
    this.havingText = undefined
    this.groupBy = []
    return saved
  }

  private exitScope(saved: Scope): void {
    this.aliasMap = saved.aliasMap
    this.tableCount = saved.tableCount
    this.singleTable = saved.singleTable
    this.whereText = saved.whereText
    this.havingText = saved.havingText
    this.groupBy = saved.groupBy
  }

  private readQualName(): string[] | null {
    if (!this.atIdent()) return null
    const parts = [this.readIdent()]
    while (this.atDot() && this.peek(1).kind === 'ident') {
      this.next()
      parts.push(this.readIdent())
    }
    return parts
  }

  private readIdent(): string {
    return this.next().value
  }

  private merge(left: Expr, right: Expr): Expr {
    return {
      fields: [...left.fields, ...right.fields],
      aggregate: left.aggregate || right.aggregate,
      bare: null,
      start: left.start,
      end: right.end >= left.start ? right.end : left.end,
    }
  }

  private take(into: Expr, extra: Expr): void {
    into.fields.push(...extra.fields)
    if (extra.aggregate) into.aggregate = true
    into.bare = null
    if (extra.end > into.end) into.end = extra.end
  }

  private blank(start: number): Expr {
    return { fields: [], aggregate: false, bare: null, start, end: start }
  }

  private dummy(): Expr {
    const at = Math.min(this.i, Math.max(this.toks.length - 1, 0))
    return { fields: [], aggregate: false, bare: null, start: at, end: at }
  }

  /** Source of the tokens themselves. Trailing comments after the last token are not part of the expression. */
  private span(start: number, end: number): string {
    const a = this.toks[start]
    const b = this.toks[end]
    if (!a || !b || b.end < a.start) return ''
    return this.sql.slice(a.start, b.end).trim()
  }

  private skipParenGroup(): void {
    if (!this.eatLparen()) {
      this.fail()
      return
    }
    this.skipToClose()
    this.expectRparen()
  }

  private skipToClose(): void {
    let depth = 1
    while (!this.atEof() && depth > 0) {
      if (this.atLparen()) depth++
      else if (this.atRparen()) {
        depth--
        if (depth === 0) return
      }
      this.next()
    }
  }

  private isQualifiedStar(): boolean {
    if (!this.atIdent() || this.peek(1).kind !== 'dot') return false
    let j = this.i + 2
    while (this.tok(j).kind === 'ident' && this.tok(j + 1).kind === 'dot') j += 2
    return this.tok(j).kind === 'star'
  }

  private isSelectEnd(tok: Tok = this.peek()): boolean {
    return tok.kind === 'rparen' || tok.kind === 'semi' || tok.kind === 'eof' || (tok.kw !== null && SELECT_END.has(tok.kw))
  }

  private isGroupStop(): boolean {
    const tok = this.peek()
    return tok.kind === 'rparen' || tok.kind === 'semi' || tok.kind === 'eof'
      || tok.kw === 'having' || tok.kw === 'window' || tok.kw === 'order' || tok.kw === 'limit'
      || tok.kw === 'union' || tok.kw === 'intersect' || tok.kw === 'except'
  }

  private isOrderStop(): boolean {
    const tok = this.peek()
    return tok.kind === 'rparen' || tok.kind === 'semi' || tok.kind === 'eof'
      || tok.kw === 'limit' || tok.kw === 'union' || tok.kw === 'intersect' || tok.kw === 'except'
  }

  private atFrame(): boolean {
    return this.atKw('rows') || this.atKw('range') || this.atKw('groups')
  }

  private setReason(reason: string): void {
    if (!this.reason) this.reason = reason
  }

  private fail(): void {
    this.failed = true
    this.setReason(REASON_BAD)
  }

  private peek(offset = 0): Tok {
    return this.tok(this.i + offset)
  }

  private tok(index: number): Tok {
    return this.toks[index] ?? this.toks[this.toks.length - 1] ?? { kind: 'eof', text: '', value: '', start: 0, end: 0, kw: null }
  }

  private next(): Tok {
    const tok = this.peek()
    if (this.i < this.toks.length - 1) this.i++
    return tok
  }

  private atEof(): boolean {
    return this.peek().kind === 'eof'
  }

  private atSemi(): boolean {
    return this.peek().kind === 'semi'
  }

  private atStar(): boolean {
    return this.peek().kind === 'star'
  }

  private atLparen(): boolean {
    return this.peek().kind === 'lparen'
  }

  private atRparen(): boolean {
    return this.peek().kind === 'rparen'
  }

  private atComma(): boolean {
    return this.peek().kind === 'comma'
  }

  private atDot(): boolean {
    return this.peek().kind === 'dot'
  }

  private atIdent(): boolean {
    return this.peek().kind === 'ident'
  }

  private atKw(kw: string): boolean {
    return this.peek().kw === kw
  }

  private atOp(op: string): boolean {
    const tok = this.peek()
    return tok.kind === 'op' && tok.text === op
  }

  private lookaheadKw(offset: number, kw: string): boolean {
    return this.peek(offset).kw === kw
  }

  private eatKw(kw: string): boolean {
    if (!this.atKw(kw)) return false
    this.next()
    return true
  }

  private eatComma(): boolean {
    if (!this.atComma()) return false
    this.next()
    return true
  }

  private eatLparen(): boolean {
    if (!this.atLparen()) return false
    this.next()
    return true
  }

  private eatRparen(): boolean {
    if (!this.atRparen()) return false
    this.next()
    return true
  }

  private expectRparen(): void {
    if (!this.eatRparen()) this.fail()
  }
}

/** Read one SELECT (or WITH … SELECT). Any input returns a result; unreadable SQL is `complex`. */
export function parseSelectColumns(sql: string): SqlColumns {
  try {
    if (typeof sql !== 'string') return unparsed()
    const text = sql.charCodeAt(0) === 0xfeff ? sql.slice(1) : sql
    const toks = tokenize(text)
    if (!toks) return unparsed()
    return new Parser(text, toks).run()
  } catch {
    return unparsed()
  }
}
