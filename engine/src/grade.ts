// Grading: score lines + forced ranking (monthly), grade steps and grade overrides, special-day bands.

import type { LibraryDoc, StationGrade, StationInput, StationScore, Trace, TraceSink } from './types.ts'
import { decisionKeysFor, traceId } from './trace.ts'
import { applyApprovedGrades, applyConsecutiveDowngrade, applyWorstRatioExemption } from './overrides-grade.ts'
import { param } from './params.ts'
import { gradeRuleOf, markedRules, overrideOf, periodDays } from './executors.ts'

/** Best to worst. */
export const GRADE_ORDER = ['优秀', '良好', '合格', '极差']

const EPS = 1e-9

/** Move a grade by steps (negative = down), clamped to [优秀, 极差]. */
export function stepGrade(grade: string, steps: number): string {
  const i = GRADE_ORDER.indexOf(grade)
  if (i < 0) return grade
  return GRADE_ORDER[Math.min(GRADE_ORDER.length - 1, Math.max(0, i - steps))]
}

/** A station is a violator when it declares `facts.violation`, else when a brush / fake-supplement rule triggered a downgrade. */
export function isViolator(lib: LibraryDoc, score: StationScore, station?: StationInput): boolean {
  const declared = station?.facts?.violation
  if (typeof declared === 'boolean') return declared
  const violation = markedRules(lib, 'violation')
  if (score.gradeAdjust) return score.gradeAdjust.some(a => violation.includes(a.rule))
  return score.items.some(it => violation.includes(it.rule) && it.score.value !== null && it.score.value !== 0)
}

export interface GradeFacts {
  /** Receives rules that could not be executed. */
  skipped?: Array<{ object: string; reason: string }>
  /** Receives ids of grade overrides that changed at least one grade. */
  applied?: string[]
}

interface Work {
  st: StationInput
  sc: StationScore | undefined
  difficulty: string | undefined
  line: { targetLine: number; safetyLine: number } | null
  region: string | null
  total: number | null
  orders: number
  base: string | null
  position: number | null
  trace: Trace
}

function sameGroup(lineGroup: Record<string, string>, group: Record<string, string>, difficulty: string | undefined): boolean {
  return Object.entries(lineGroup).every(([k, v]) => (k === '站点难度' ? difficulty : group[k]) === v)
}

/**
 * Rank positions within pending stations (between the lines), by the library's formula:
 * position = (orders before + orders before and including self) / 2 / total orders.
 * Ties: stations with equal total form a block, all take the block's midpoint, so equal scores always get equal grades.
 * Order weights fall back to 1 per station when the pending orders sum to 0.
 */
export function rankPositions(items: Array<{ id: string; total: number; orders: number }>): Map<string, number> {
  const sorted = [...items].sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : 1))
  const sum = sorted.reduce((a, s) => a + s.orders, 0)
  const weight = (s: { orders: number }) => (sum > 0 ? s.orders : 1)
  const all = sum > 0 ? sum : sorted.length
  const out = new Map<string, number>()
  let before = 0
  let i = 0
  while (i < sorted.length) {
    let j = i
    while (j + 1 < sorted.length && Math.abs(sorted[j + 1].total - sorted[i].total) < EPS) j++
    const block = sorted.slice(i, j + 1).reduce((a, s) => a + weight(s), 0)
    const position = (before + block / 2) / all
    for (let k = i; k <= j; k++) out.set(sorted[k].id, position)
    before += block
    i = j + 1
  }
  return out
}

export function gradeStations(
  lib: LibraryDoc,
  scores: StationScore[],
  stations: StationInput[],
  sink: TraceSink,
  facts: GradeFacts = {},
): StationGrade[] {
  const skipped = facts.skipped ?? []
  const rule = gradeRuleOf(lib, 'monthly')
  if (!rule) throw new Error('库里没有 kind 为 monthly 的评级规则')
  const firstMonthOverride = overrideOf(lib, 'first_month_grade')
  const name = (key: string): string => param(rule, rule.id, `machine.params.${key}`, 'string')
  const names = { above: name('above'), rankTop: name('rankTop'), rankRest: name('rankRest'), below: name('below') }
  const rankShare = param(rule, rule.id, 'machine.params.rankShare', 'number')
  const orderMeasure = param(rule, rule.id, 'machine.weight', 'string')
  const firstMonthDifficulty = firstMonthOverride ? param(firstMonthOverride, firstMonthOverride.id, 'change.difficulty', 'string') : null
  const scoreOf = new Map(scores.map(s => [s.station, s]))
  const keys = decisionKeysFor(lib, [rule.id, ...(firstMonthOverride ? [firstMonthOverride.id] : [])])

  const work: Work[] = stations.map(st => {
    const sc = scoreOf.get(st.id)
    // a station opened inside the period is in its first month even when the input does not say so (the loader writes
    // newStationDays, not firstMonth); facts.firstMonth false still wins
    const opened = typeof st.facts?.newStationDays === 'number' && st.facts.newStationDays <= periodDays(lib)
    const firstMonth = (st.facts?.firstMonth ?? opened) === true && !!firstMonthOverride
    const difficulty = firstMonth ? firstMonthDifficulty : st.group['站点难度']
    // decision grade-lines-b-only: a scheme that fills only some grades grades every station on the fallback line
    const fallback = rule.lineFallback?.['站点难度']
    const line = (rule.lines as any[]).find(l => sameGroup(l.group, st.group, difficulty))
      ?? (fallback ? (rule.lines as any[]).find(l => sameGroup(l.group, st.group, fallback)) : null) ?? null
    const region = st.group[rule.groupBy ?? '排名区域'] ?? difficulty ?? null
    const total = sc?.total.value ?? null
    const orders = st.measures[orderMeasure] ?? 0
    return {
      st, sc, difficulty, line: line ? { targetLine: line.targetLine, safetyLine: line.safetyLine } : null,
      region, total, orders, base: null, position: null,
      trace: {
        id: traceId(st.id, 'grade', rule.id), kind: 'grade', object: rule.id, inputs: [], rule: '', overrides: firstMonth && firstMonthOverride ? [firstMonthOverride.id] : [],
        decisionKeys: keys, value: null,
      },
    }
  })

  // Lines first.
  for (const w of work) {
    if (!w.line) {
      skipped.push({ object: `${w.st.id}/${rule.id}`, reason: `没有站点难度 ${w.difficulty ?? '(缺失)'} 对应的目标线/安全线` })
    } else if (w.total === null) {
      skipped.push({ object: `${w.st.id}/${rule.id}`, reason: '总分缺失，无法评级' })
    } else if (w.total >= w.line.targetLine) {
      w.base = names.above
    } else if (w.total < w.line.safetyLine) {
      w.base = names.below
    }
  }

  // Forced ranking per region among stations strictly between the lines.
  const pendingByRegion = new Map<string, Work[]>()
  for (const w of work) {
    if (w.line && w.total !== null && w.base === null) {
      const key = w.region ?? ''
      if (!pendingByRegion.has(key)) pendingByRegion.set(key, [])
      pendingByRegion.get(key)!.push(w)
    }
  }
  for (const group of pendingByRegion.values()) {
    const pos = rankPositions(group.map(w => ({ id: w.st.id, total: w.total as number, orders: w.orders })))
    for (const w of group) {
      w.position = pos.get(w.st.id) ?? null
      w.base = (w.position as number) <= rankShare + EPS ? names.rankTop : names.rankRest
    }
  }

  const results: StationGrade[] = work.map(w => {
    const steps = w.sc?.gradeSteps ?? 0
    const grade = w.base === null ? null : stepGrade(w.base, steps)
    return finish(w, grade, steps, rankShare, sink)
  })
  // Grade overrides in order: consecutive downgrade -> worst-ratio exemption (violators never exempt) -> approved grade.
  let current = results
  for (const step of [
    (g: StationGrade[]) => applyConsecutiveDowngrade(lib, g, scores, sink),
    (g: StationGrade[]) => applyWorstRatioExemption(lib, g, scores, stations, sink),
    (g: StationGrade[]) => applyApprovedGrades(lib, g, scores, sink),
  ]) {
    const r = step(current)
    current = r.grades
    skipped.push(...r.skipped)
    if (facts.applied) facts.applied.push(...r.applied)
  }
  return current
}

/** Write the grade trace of one station and build its StationGrade. */
function finish(w: Work, grade: string | null, steps: number, rankShare: number, sink: TraceSink): StationGrade {
  const t = w.trace
  t.inputs = [
    { name: '总分', value: w.total, from: w.sc?.total.trace },
    { name: '站点难度', value: w.difficulty },
    { name: '目标线', value: w.line?.targetLine ?? null },
    { name: '安全线', value: w.line?.safetyLine ?? null },
    { name: '强排位置', value: w.position },
    { name: '调级', value: steps },
  ]
  t.rule = w.line === null || w.total === null
    ? '无法评级'
    : `总分≥目标线(${w.line.targetLine})为优秀；<安全线(${w.line.safetyLine})为极差；之间按排名区域内订单加权强排位置，位于[0, ${rankShare * 100}%]为良好，其余合格；再按调级项调整`
  t.value = grade
  if (w.base === null) t.missing = { kind: 'not-assessed', detail: t.rule }
  if (steps !== 0) t.overrides.push('grade_adjust')
  sink.add(t)
  return {
    station: w.st.id, grade, baseGrade: w.base,
    line: w.line, rankPosition: w.position, region: w.base === null ? null : w.region, steps, trace: t.id,
  }
}

export interface SpecialDayInput { station: string; total: number | null }
export interface SpecialDayGrade { station: string; grade: string | null; baseGrade: string | null; ratio: number | null; lowScoreDowngrade: boolean; trace: string }

/**
 * Special-day grading (grade_special_day): rank by total score within the city, ratio = rank / N,
 * bands are left-open right-closed (0,30%] (30%,46%] (46%,70%] (70%,100%] (decision special-day-rank-bounds).
 * Ties share the best rank of their block. A score <= city average x params.lowScoreFactor (0.8 in the 2026-10
 * schemes; decision-table parameter special-day-low-score-factor) drops the grade one level.
 */
export function gradeSpecialDay(lib: LibraryDoc, days: SpecialDayInput[], sink: TraceSink, date = ''): SpecialDayGrade[] {
  const rule = gradeRuleOf(lib, 'special_day')
  if (!rule) throw new Error('库里没有 kind 为 special_day 的评级规则')
  const bands = param<Array<{ grade: string; above: number; atMost: number }>>(rule, rule.id, 'bands', 'object')
  const factor = param(rule, rule.id, 'params.lowScoreFactor', 'number')
  const pct = (v: number): string => v === 0 ? '0' : `${Math.round(v * 10000) / 100}%`
  const ruleText = `特殊日按城市内总分排名比例强排：${bands.map(b => `(${pct(b.above)},${pct(b.atMost)}]${b.grade}`).join('、')}；得分≤城市平均分×${factor} 降一级`
  const keys = decisionKeysFor(lib, [rule.id, ...(overrideOf(lib, 'special_day') ? [overrideOf(lib, 'special_day').id] : [])])
  const valid = days.filter(d => d.total !== null) as Array<{ station: string; total: number }>
  const n = valid.length
  const avg = n ? valid.reduce((a, d) => a + d.total, 0) / n : 0
  const sorted = [...valid].sort((a, b) => b.total - a.total || (a.station < b.station ? -1 : 1))
  const rankOf = new Map<string, number>()
  sorted.forEach((d, i) => {
    const prev = i > 0 ? sorted[i - 1] : null
    rankOf.set(d.station, prev && Math.abs(prev.total - d.total) < EPS ? rankOf.get(prev.station) as number : i + 1)
  })
  return days.map(d => {
    const tid = traceId(d.station, 'grade', `${rule.id}${date ? '@' + date : ''}`)
    let base: string | null = null
    let ratio: number | null = null
    let low = false
    let grade: string | null = null
    if (d.total !== null) {
      ratio = (rankOf.get(d.station) as number) / n
      base = bands.find(b => ratio! > b.above + EPS && ratio! <= b.atMost + EPS)?.grade ?? bands[bands.length - 1].grade
      low = d.total <= avg * factor + EPS
      grade = low ? stepGrade(base, -1) : base
    }
    sink.add({
      id: tid, kind: 'grade', object: rule.id,
      inputs: [{ name: '当日总分', value: d.total }, { name: '城市平均分', value: avg }, { name: '排名比例', value: ratio }],
      rule: ruleText,
      overrides: low ? [`${rule.id}.low-score-downgrade`] : [], decisionKeys: keys, value: grade,
      ...(d.total === null ? { missing: { kind: 'not-assessed' as const, detail: '当日总分缺失' } } : {}),
    })
    return { station: d.station, grade, baseGrade: base, ratio, lowScoreDowngrade: low, trace: tid }
  })
}
