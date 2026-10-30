// 引擎源码里的数值字面量（review §6.4.4）：方案里的数都应来自库字段，引擎代码里只留 0、1、100 和 EPS 这类常量。
// 不依赖 TypeScript 编译器：先用 node 的 stripTypeScriptTypes 去掉类型，再逐字符跳过注释、字符串、模板和正则字面量，
// 剩下的数字记下行号。用法：node scripts/engine/numeric-literals.mjs（列出全部，非 0 退出表示有未登记的字面量）。
import { readdirSync, readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ENGINE_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../engine/src')
/** Values allowed anywhere: identity, percent scale. */
export const ALLOWED = new Set([0, 1, 100])

const REGEX_BEFORE = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^', ''])
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'throw', 'else', 'do'])

/** Numeric literals in a piece of JavaScript: [{value, text, line, lineText}]. */
export function numericLiterals(js) {
  const out = []
  let i = 0
  let line = 1
  let prev = '' // last significant token (punctuator char or word)
  const lines = js.split('\n')
  const n = js.length
  const advance = to => { for (; i < to; i++) if (js[i] === '\n') line++ }
  function skipString(q) {
    let j = i + 1
    while (j < n && js[j] !== q) { if (js[j] === '\\') j++; j++ }
    advance(j + 1)
  }
  function skipTemplate() {
    let j = i + 1
    while (j < n && js[j] !== '`') {
      if (js[j] === '\\') { j += 2; continue }
      if (js[j] === '$' && js[j + 1] === '{') {
        // Scan the expression inside ${…} recursively.
        advance(j + 2)
        let depth = 1
        while (i < n && depth > 0) {
          const c = js[i]
          if (c === '{') { depth++; i++; continue }
          if (c === '}') { depth--; i++; continue }
          if (!step()) i++
        }
        j = i
        continue
      }
      j++
    }
    advance(j + 1)
  }
  // One token at i; returns true when it consumed something itself.
  function step() {
    const c = js[i]
    if (c === '\n') { line++; i++; return true }
    if (/\s/.test(c)) { i++; return true }
    if (c === '/' && js[i + 1] === '/') { const e = js.indexOf('\n', i); advance(e < 0 ? n : e); return true }
    if (c === '/' && js[i + 1] === '*') { const e = js.indexOf('*/', i + 2); advance(e < 0 ? n : e + 2); return true }
    if (c === '"' || c === "'") { skipString(c); prev = 'str'; return true }
    if (c === '`') { skipTemplate(); prev = 'str'; return true }
    if (c === '/' && (REGEX_BEFORE.has(prev) || REGEX_KEYWORDS.has(prev))) {
      let j = i + 1
      let cls = false
      while (j < n && (cls || js[j] !== '/')) { if (js[j] === '\\') j++; else if (js[j] === '[') cls = true; else if (js[j] === ']') cls = false; j++ }
      j++
      while (/[a-z]/.test(js[j] ?? '')) j++
      advance(j)
      prev = 'regex'
      return true
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(js.slice(i, i + 64))
    if (word) { i += word[0].length; prev = word[0]; return true }
    const num = /^(?:0[xX][\da-fA-F_]+|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][-+]?\d+)?)n?/.exec(js.slice(i, i + 64))
    if (num && /\d/.test(c) || (c === '.' && /\d/.test(js[i + 1] ?? '') && num)) {
      const text = num[0]
      out.push({ value: Number(text.replace(/_/g, '').replace(/n$/, '')), text, line, lineText: lines[line - 1].trim() })
      i += text.length
      prev = 'num'
      return true
    }
    prev = c
    i++
    return true
  }
  while (i < n) step()
  return out
}

/** Every literal in engine/src outside ALLOWED, with its file. */
export function engineLiterals(dir = ENGINE_DIR) {
  const found = []
  for (const file of readdirSync(dir).filter(f => f.endsWith('.ts')).sort()) {
    const js = stripTypeScriptTypes(readFileSync(join(dir, file), 'utf8'), { mode: 'strip' })
    for (const lit of numericLiterals(js)) if (!ALLOWED.has(lit.value)) found.push({ file, ...lit })
  }
  return found
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const found = engineLiterals()
  for (const f of found) console.log(`${f.file}:${f.line}  ${f.text}  ${f.lineText.slice(0, 120)}`)
  console.log(`${found.length} 个`)
}
