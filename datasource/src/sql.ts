import { DataSourceError } from './errors.ts'
import type { Scalar } from './types.ts'

/**
 * Write-ish statement keywords. `replace` followed by `(` is the string function and allowed. `into` covers PostgreSQL
 * SELECT INTO, which would otherwise look like a plain SELECT.
 */
const FORBIDDEN = new Set([
  'insert', 'update', 'delete', 'drop', 'alter', 'create', 'replace', 'attach', 'detach',
  'pragma', 'vacuum', 'reindex', 'truncate', 'grant', 'copy', 'into', 'merge', 'analyze',
  'revoke', 'call', 'execute',
])

const IDENT = /[A-Za-z_]+/g
const PLACEHOLDER = /^\{([A-Za-z_][A-Za-z0-9_]*)\}/

interface Scan {
  /** Comments removed; quoted text replaced so keywords inside quotes are invisible. */
  code: string
  comments: string[]
}

function scan(sql: string): Scan {
  let code = ''
  const comments: string[] = []
  const n = sql.length
  let i = 0
  while (i < n) {
    const c = sql[i]
    const next = sql[i + 1]
    if (c === '-' && next === '-') {
      const start = i + 2
      i += 2
      while (i < n && sql[i] !== '\n') i++
      comments.push(sql.slice(start, i))
      code += ' '
      continue
    }
    if (c === '/' && next === '*') {
      const start = i + 2
      i += 2
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i++
      comments.push(sql.slice(start, i))
      i += i < n ? 2 : 0
      code += ' '
      continue
    }
    if (c === "'" || c === '"' || c === '`') {
      const quote = c
      i++
      while (i < n) {
        if (sql[i] === quote && sql[i + 1] === quote) { i += 2; continue }
        if (sql[i] === quote) { i++; break }
        i++
      }
      code += quote + quote
      continue
    }
    if (c === '[') {
      i++
      while (i < n && sql[i] !== ']') i++
      if (i < n) i++
      code += ' '
      continue
    }
    code += c
    i++
  }
  return { code, comments }
}

function words(text: string): string[] {
  return text.match(IDENT)?.map(word => word.toLowerCase()) ?? []
}

function commentHidesStatement(comment: string): boolean {
  if (comment.includes(';')) return true
  return words(comment).some(word => FORBIDDEN.has(word))
}

function forbiddenWord(code: string): string | null {
  for (const match of code.matchAll(IDENT)) {
    const word = match[0].toLowerCase()
    if (!FORBIDDEN.has(word)) continue
    // replace(x, a, b) is the string function, not REPLACE INTO
    if (word === 'replace' && /^\s*\(/.test(code.slice(match.index + match[0].length))) continue
    return word
  }
  return null
}

/** More than one semicolon, or anything other than whitespace after the only semicolon. */
function multipleStatements(code: string): boolean {
  const first = code.indexOf(';')
  if (first < 0) return false
  if (code.indexOf(';', first + 1) >= 0) return true
  return code.slice(first + 1).trim() !== ''
}

/**
 * Allow a single SELECT or WITH. Comments, strings and quoted identifiers are not searched for
 * keywords; a comment that itself contains a write keyword or a semicolon is rejected, because
 * that is how a second statement is hidden from a strip-and-check.
 */
export function checkReadOnly(sql: string): { ok: true } | { ok: false; reason: string } {
  if (typeof sql !== 'string' || sql.trim() === '') return { ok: false, reason: '空语句' }
  const scanned = scan(sql)
  if (scanned.comments.some(commentHidesStatement)) return { ok: false, reason: '注释中含有不允许的语句' }
  if (scanned.code.trim() === '') return { ok: false, reason: '空语句' }
  if (multipleStatements(scanned.code)) return { ok: false, reason: '只允许单条语句' }
  const forbidden = forbiddenWord(scanned.code)
  if (forbidden) return { ok: false, reason: `不允许的关键字：${forbidden.toUpperCase()}` }
  const first = words(scanned.code)[0]
  if (first !== 'select' && first !== 'with') return { ok: false, reason: '只允许 SELECT 或 WITH 语句' }
  return { ok: true }
}

/**
 * Replace `{name}` outside quotes and comments with placeholders. Values are never interpolated.
 * SQLite (default) uses `?` and repeats the value each time. PostgreSQL uses `$1..$n` and reuses the
 * same `$n` for a repeated name. A missing key raises `missing-param` and names the placeholder.
 */
export function bindPlaceholders(
  sql: string,
  params: Record<string, Scalar> = {},
  dialect: 'sqlite' | 'postgres' = 'sqlite',
): { sql: string; values: Scalar[] } {
  const values: Scalar[] = []
  const indexByName = new Map<string, number>()
  let out = ''
  const n = sql.length
  let i = 0
  while (i < n) {
    const c = sql[i]
    const next = sql[i + 1]
    if (c === '-' && next === '-') {
      const start = i
      i += 2
      while (i < n && sql[i] !== '\n') i++
      out += sql.slice(start, i)
      continue
    }
    if (c === '/' && next === '*') {
      const start = i
      i += 2
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i++
      i += i < n ? 2 : 0
      out += sql.slice(start, i)
      continue
    }
    if (c === "'" || c === '"' || c === '`') {
      const quote = c
      const start = i
      i++
      while (i < n) {
        if (sql[i] === quote && sql[i + 1] === quote) { i += 2; continue }
        if (sql[i] === quote) { i++; break }
        i++
      }
      out += sql.slice(start, i)
      continue
    }
    if (c === '[') {
      const start = i
      i++
      while (i < n && sql[i] !== ']') i++
      if (i < n) i++
      out += sql.slice(start, i)
      continue
    }
    if (c === '{') {
      const match = PLACEHOLDER.exec(sql.slice(i))
      if (match) {
        const name = match[1]!
        if (!Object.prototype.hasOwnProperty.call(params, name)) throw new DataSourceError('missing-param', `缺少参数：${name}`)
        const value = params[name] ?? null
        if (dialect === 'postgres') {
          let index = indexByName.get(name)
          if (index === undefined) {
            values.push(value)
            index = values.length
            indexByName.set(name, index)
          }
          out += `$${index}`
        } else {
          values.push(value)
          out += '?'
        }
        i += match[0].length
        continue
      }
    }
    out += c
    i++
  }
  return { sql: out, values }
}

/** Double-quote a validated identifier. Callers must prove the name exists before interpolating it. */
export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}
