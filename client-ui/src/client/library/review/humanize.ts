/**
 * Turn English field names in 抽取草稿 / 机器建议 into Chinese.
 * Known terms use `termOf`; object ids are resolved by the caller; leftover ids stay identifiers.
 */
import { formatMoneyShort } from '@dsa/fixtures'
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

export interface StateCopy {
  tone: 'ok' | 'warn' | 'neutral'
  text: string
  title: string
}

/** The confidence at or above which a decision passes without review (mirrors AUTO_PASS_CONFIDENCE in the Host). */
export const AUTO_PASS = 0.8

type ReviewLike = {
  state: 'confirmed' | 'auto' | 'pending'; confidence: number | null; basis?: 'person' | 'impact' | 'confidence'
  impact?: { level: string; gradeStations: number; payout: number }
}

/** “另一种理解在合成数据上让 38 站评级变化、奖惩变化 12.99 万元”. */
export function impactLine(impact: { gradeStations: number; payout: number }): string {
  const money = `${formatMoneyShort(impact.payout)}${impact.payout >= 10000 ? '元' : ' 元'}`
  return `另一种理解在合成数据上让 ${impact.gradeStations} 站评级变化、奖惩变化 ${money}`
}

/**
 * Review state of one issue: 待审 (pending), 自动通过 or 已确认 (a person confirmed it). The impact decides when it was
 * computed (high stays 待审, medium / low pass); otherwise the confidence does (≥ 0.8 passes).
 */
export function issueState(issue: { decided: { provisional: boolean; review?: ReviewLike } | null }): StateCopy {
  if (!issue.decided) return { tone: 'neutral', text: '待确认', title: '还没有决策' }
  const review = issue.decided.review
  const state = review?.state ?? (issue.decided.provisional ? 'pending' : 'confirmed')
  const conf = review?.confidence
  const byImpact = review?.basis === 'impact' && review.impact
  if (state === 'pending') {
    if (byImpact) return { tone: 'warn', text: '待审', title: `高影响：${impactLine(review.impact!)}，需要你确认（置信度不再决定）` }
    return { tone: 'warn', text: '待审', title: `助手代确认，决策置信度${conf === null || conf === undefined ? '未知' : ` ${conf}`}，低于 ${AUTO_PASS}，需要你确认` }
  }
  if (state === 'auto') {
    if (byImpact) return { tone: 'ok', text: '自动通过', title: review.impact!.level === 'medium' ? `中影响：${impactLine(review.impact!)}，自动通过，每周抽审` : '各种理解在合成数据上结果相同，自动通过' }
    return { tone: 'ok', text: '自动通过', title: `决策置信度 ${conf ?? ''} ≥ ${AUTO_PASS}，默认通过` }
  }
  return { tone: 'ok', text: '已确认', title: '已确认' }
}

const LEVEL_RANK: Record<string, number> = { high: 4, medium: 3, untested: 2, none: 1, low: 0 }
const impactRank = (issue: { decided: { review?: ReviewLike } | null }): number => {
  const impact = issue.decided?.review?.impact
  return impact ? (LEVEL_RANK[impact.level] ?? 1) * 1e12 + Math.min(impact.payout, 1e9) * 1e2 + Math.min(impact.gradeStations, 99) : 1e12
}

/** Issues by review state, the largest impact first in each group (queue order among equals): what needs a look first. */
export function reviewGroups<T extends { decided: { provisional: boolean; review?: ReviewLike } | null }>(issues: readonly T[]): { pending: T[]; confirmed: T[]; auto: T[] } {
  const out = { pending: [] as T[], confirmed: [] as T[], auto: [] as T[] }
  const ordered = issues.map((issue, i) => ({ issue, i })).sort((a, b) => impactRank(b.issue) - impactRank(a.issue) || a.i - b.i).map(x => x.issue)
  for (const issue of ordered) {
    const text = issueState(issue).text
    if (text === '自动通过') out.auto.push(issue)
    else if (text === '已确认') out.confirmed.push(issue)
    else out.pending.push(issue)
  }
  return out
}

export interface ObjectKinds {
  rules: ReadonlySet<string>
  metrics: ReadonlySet<string>
  measures: ReadonlySet<string>
  overrides: ReadonlySet<string>
  grades: ReadonlySet<string>
  payouts: ReadonlySet<string>
}

/** Chinese type of a library object id. Empty when the id is not in the model. */
export function objectKind(id: string, kinds: ObjectKinds): string {
  if (kinds.rules.has(id)) return '计分规则'
  if (kinds.metrics.has(id)) return '指标'
  if (kinds.measures.has(id)) return '度量'
  if (kinds.overrides.has(id)) return '覆盖规则'
  if (kinds.grades.has(id)) return '评级规则'
  if (kinds.payouts.has(id)) return '奖惩规则'
  return ''
}

export interface RefChip {
  id: string
  name: string
  label: string
}

/**
 * Involved objects for one issue.
 * Duplicate ids collapse. The same name on different ids gets a type suffix.
 */
export function refChips(refs: readonly { id: string; name: string }[], kindOf: (id: string) => string): RefChip[] {
  const seen = new Set<string>()
  const unique: { id: string; name: string }[] = []
  for (const ref of refs) {
    if (seen.has(ref.id)) continue
    seen.add(ref.id)
    unique.push(ref)
  }
  const counts = new Map<string, number>()
  for (const ref of unique) counts.set(ref.name, (counts.get(ref.name) ?? 0) + 1)
  return unique.map(ref => {
    const shared = (counts.get(ref.name) ?? 0) > 1
    const type = shared ? kindOf(ref.id) : ''
    return { id: ref.id, name: ref.name, label: type ? `${ref.name}（${type}）` : ref.name }
  })
}
