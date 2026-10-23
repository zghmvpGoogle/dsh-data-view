/**
 * Turn English field names in 抽取草稿 / 机器建议 into Chinese.
 * Known terms use `termOf`; object ids are resolved by the caller; leftover ids stay identifiers.
 */
import { termOf } from '../../parts/terms.ts'

const GLOSSARY: Readonly<Record<string, string>> = {
  direction: '方向',
  scale: '得分系数',
  cap: '上限',
  stack: '叠加',
  range: '分值区间',
  matched: '命中项',
  unit: '单位',
  item: '名称',
  filter: '过滤条件',
  gate: '起算门槛',
  step: '步长',
  tier: '档位',
  params: '参数',
  example: '示例',
  values: '取值',
  cities: '适用城市',
  delta: '改动量',
  distance: '距离',
  order: '单',
  true: '是',
  false: '否',
  null: '空',
  min: '较小值',
  AST: '计算公式',
  param_view: '参数',
  substituteValue: '替代值',
  atWorst: '已为极差时',
  KPI: '考核指标',
  FAQ: '常见问题',
  fixtures: '样例',
}

export type Piece = { kind: 'text'; text: string } | { kind: 'id'; value: string }

function pieceFor(word: string, nameOf: (id: string) => string): Piece {
  if (word.length <= 1) return { kind: 'text', text: word }
  const named = nameOf(word)
  if (named !== word) return { kind: 'text', text: named }
  const local = GLOSSARY[word]
  if (local) return { kind: 'text', text: local }
  const mapped = termOf(word)
  if (mapped !== word) return { kind: 'text', text: mapped }
  if (word.includes('_') || /[a-z][A-Z]/.test(word)) return { kind: 'id', value: word }
  return { kind: 'text', text: word }
}

function tighten(text: string): string {
  let next = text
  let prev = ''
  while (next !== prev) {
    prev = next
    next = next.replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2').replace(/([\u4e00-\u9fff])=([\u4e00-\u9fff])/g, '$1为$2')
  }
  return next
}

/** Split draft text into readable runs and leftover identifiers. */
export function readablePieces(text: string, nameOf: (id: string) => string = id => id): Piece[] {
  const prepared = text.replaceAll('T-1', '前一日')
  const re = /[A-Za-z][A-Za-z0-9_]*/g
  const parts: Piece[] = []
  let last = 0
  for (const match of prepared.matchAll(re)) {
    const word = match[0]
    const index = match.index ?? 0
    if (!word || index < last) continue
    if (index > last) parts.push({ kind: 'text', text: prepared.slice(last, index) })
    parts.push(pieceFor(word, nameOf))
    last = index + word.length
  }
  if (last < prepared.length) parts.push({ kind: 'text', text: prepared.slice(last) })
  const merged: Piece[] = []
  for (const part of parts) {
    const prev = merged[merged.length - 1]
    if (part.kind === 'text' && prev?.kind === 'text') prev.text += part.text
    else merged.push(part.kind === 'text' ? { kind: 'text', text: part.text } : part)
  }
  for (const part of merged) {
    if (part.kind === 'text') part.text = tighten(part.text)
  }
  return merged.filter(part => part.kind === 'id' || part.text !== '')
}

/** Same as `readablePieces`, with leftover ids replaced by 该项 so a one-line summary stays Chinese. */
export function readablePlain(text: string, nameOf: (id: string) => string = id => id): string {
  return readablePieces(text, nameOf).map(part => part.kind === 'text' ? part.text : '该项').join('').replace(/\s{2,}/g, ' ').trim()
}

/** Collapsed 核对清单 line: 核对进度：○ 已抽取 · 0/4 项已勾选. */
export function reviewProgressLine(glyph: string, label: string, ticked: number, total: number): string {
  return `核对进度：${glyph} ${label} · ${ticked}/${total} 项已勾选`
}

/** “助手代为确认 · 2026-10-17 14:44 · 决策置信度 0.9”. */
export function decisionMetaLine(who: string, time: string, confidence: number | undefined): string {
  const conf = confidence === undefined || Number.isNaN(confidence) ? '' : ` · 决策置信度 ${confidence}`
  return time ? `${who} · ${time}${conf}` : `${who}${conf}`
}

export function whoConfirmed(by: string): string {
  if (by === 'assistant') return '助手代为确认'
  if (by === 'owner') return '本机用户'
  if (by === 'user') return '用户'
  return '已确认'
}
