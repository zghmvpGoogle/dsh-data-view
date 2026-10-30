// B4, grade level: overrides that act on grades after grading. Call order after gradeStations():
// applyConsecutiveDowngrade -> applyWorstRatioExemption -> applyApprovedGrades.
// All three return new grade objects (inputs are not mutated); traces get the override id in `overrides`.
import { decisionKeysOf, tid } from './decisions.ts'
import type { Skipped } from './overrides.ts'
import { param } from './params.ts'
import { gradeRuleOf, overrideOf } from './executors.ts'
import type { LibraryDoc, StationGrade, StationInput, StationScore, TraceSink } from './types.ts'

export interface GradeOverrideResult {
  grades: StationGrade[]
  /** Override ids that changed at least one grade. */
  applied: string[]
  skipped: Skipped[]
}

const EPS = 1e-9

function ladder(lib: LibraryDoc): { names: string[]; worst: string; pass: string } {
  const rule = gradeRuleOf(lib, 'monthly')
  const p = rule?.machine?.params ?? {}
  const names: string[] = [p.above ?? '优秀', p.rankTop ?? '良好', p.rankRest ?? '合格', p.below ?? '极差']
  return { names, worst: names[3], pass: names[2] }
}

/** Mark a grade trace and write the override trace of a station. */
function record(lib: LibraryDoc, sink: TraceSink, g: StationGrade, overrideId: string, rule: string, inputs: Array<{ name: string; value: unknown }>, value: unknown): void {
  const t = sink.get(g.trace)
  if (t) {
    if (!t.overrides.includes(overrideId)) t.overrides.push(overrideId)
    t.decisionKeys = [...new Set([...t.decisionKeys, ...decisionKeysOf(lib, [overrideId])])].sort()
    t.value = value
  }
  sink.add({
    id: tid(g.station, 'override', overrideId), kind: 'override', object: overrideId, inputs, rule,
    overrides: [], decisionKeys: decisionKeysOf(lib, [overrideId]), value,
  })
}

/** Triggered 调级 items of a score, in library order. */
function triggered(sc: StationScore | undefined): Array<{ rule: string; steps: 1 | 'to_worst' }> {
  if (!sc) return []
  if (sc.gradeAdjust) return sc.gradeAdjust
  return sc.items.filter(i => i.category === 'grade' && typeof i.score.value === 'number' && i.score.value < 0).map(i => ({ rule: i.rule, steps: i.score.value! <= -3 ? 'to_worst' as const : 1 as const }))
}

/**
 * Consecutive downgrade (override_consecutive_downgrade, decision consecutive-downgrade): when brush and fake-supplement both
 * reach their downgrade threshold, the two adjustments run one after the other (1 step each, "to worst" goes straight down)
 * from the base grade, never below the worst grade. Derived from `baseGrade`, so it is idempotent with gradeStations.
 */
export function applyConsecutiveDowngrade(lib: LibraryDoc, grades: StationGrade[], scores: StationScore[], sink: TraceSink): GradeOverrideResult {
  const ov = overrideOf(lib, 'consecutive_downgrade')
  const { names, worst } = ladder(lib)
  const byStation = new Map(scores.map(s => [s.station, s]))
  const applied: string[] = []
  const out = grades.map(g => {
    if (!ov || g.baseGrade == null) return g
    const hits = triggered(byStation.get(g.station)).filter(h => (ov.targets ?? []).includes(h.rule))
    if (!hits.length || hits.length < (ov.targets ?? []).length) return g
    let idx = names.indexOf(g.baseGrade)
    if (idx < 0) return g
    for (const h of hits) idx = h.steps === 'to_worst' ? names.length - 1 : Math.min(names.length - 1, idx + 1)
    const grade = names[idx]
    if (!applied.includes(ov.id)) applied.push(ov.id)
    record(lib, sink, g, ov.id, `${hits.length} 项调级先后执行：${g.baseGrade} → ${grade}（最低到${worst}）`, [{ name: '基础评级', value: g.baseGrade }, { name: '触发项', value: hits.map(h => h.rule).join('、') }], grade)
    return { ...g, grade, steps: -(idx - names.indexOf(g.baseGrade)) }
  })
  return { grades: out, applied, skipped: [] }
}

/**
 * Worst-ratio exemption (override_worst_ratio_exemption, decisions worst-ratio-equal, delivery-complaint-rate): in each ranking
 * region where the share of worst stations is greater than `cut` (20%; equal does not trigger), the worst stations are ranked
 * by the sum of their on-time, severe-timeout and main-effort-complaint item scores; the line is drawn at cut x region size
 * (interpretation worst-ratio-quota): ceil(cut x region size) stations stay worst, the ones ranked above them become 合格
 * (the scheme's example: 20 stations, 6 worst, the top 2 exempt and the last 4 stay worst). A station whose violation
 * downgrade fired is never exempt, whether or not its score was already below the safety line (override_violation_no_exemption,
 * interpretation violator-never-exempt); stations without all three scores cannot be ranked and stay worst.
 * Region = grade.region, else station.group['排名区域'].
 */
export function applyWorstRatioExemption(lib: LibraryDoc, grades: StationGrade[], scores: StationScore[], stations: StationInput[], sink: TraceSink): GradeOverrideResult {
  const ov = overrideOf(lib, 'worst_ratio_exemption')
  const skipped: Skipped[] = []
  if (!ov) return { grades, applied: [], skipped }
  const { worst, pass } = ladder(lib)
  const cut = param(ov, ov.id, 'change.cut', 'number')
  const rankRules: string[] = (ov.targets ?? []).filter((t: string) => t.startsWith('score_'))
  const byStation = new Map(scores.map(s => [s.station, s]))
  const stationOf = new Map(stations.map(s => [s.id, s]))
  const regionOf = (g: StationGrade): string => g.region ?? stationOf.get(g.station)?.group?.['排名区域'] ?? ''
  const regions = new Map<string, StationGrade[]>()
  for (const g of grades) {
    if (g.grade == null) continue
    const key = regionOf(g)
    if (!regions.has(key)) regions.set(key, [])
    regions.get(key)!.push(g)
  }
  const change = new Map<string, { score: number; ratio: number; rank: number; quota: number; region: string }>()
  for (const [region, members] of regions) {
    const bad = members.filter(g => g.grade === worst)
    const ratio = bad.length / members.length
    // change.exemptAtCut (decision worst-ratio-equal; absent = false): whether a share of exactly the cut is exempted too
    const atCut = Math.abs(ratio - cut) < EPS
    if (atCut && ov.change?.exemptAtCut !== true) { skipped.push({ object: ov.id, reason: `排名区域「${region}」极差占比正好 ${cut * 100}%，按决策 worst-ratio-equal 不豁免` }); continue }
    if (!(ratio > cut) && !atCut) continue
    // the bottom ceil(cut x region size) stay worst (a station the line falls on is in the bottom part, so a region that
    // triggers keeps a worst station); quota is how many of the worst ranked above that line are exempt
    const quota = bad.length - Math.ceil(cut * members.length - EPS)
    const rankable = bad.flatMap(g => {
      const sc = byStation.get(g.station)
      // exempting a violator that was worst by score would let a lower score earn a better grade than a higher one
      const violated = triggered(sc).length > 0
      const parts = rankRules.map(r => sc?.items.find(i => i.rule === r)?.score.value ?? null)
      if (violated || parts.some(p => p === null)) return []
      return [{ g, score: parts.reduce((s: number, p) => s + (p as number), 0), total: sc?.total.value ?? 0 }]
    }).sort((a, b) => b.score - a.score || b.total - a.total || (a.g.station < b.g.station ? -1 : 1))
    // interpretation worst-ratio-quota / rank-ties: stations tied across the quota line are kept together and stay worst,
    // so the order of station ids never decides a grade and the quota is never exceeded
    const tied = (a: { score: number; total: number }, b: { score: number; total: number }) => Math.abs(a.score - b.score) < EPS && Math.abs(a.total - b.total) < EPS
    let take = Math.min(quota, rankable.length)
    const edge = rankable[take]
    if (take > 0 && edge && tied(rankable[take - 1]!, edge)) {
      while (take > 0 && tied(rankable[take - 1]!, edge)) take--
      skipped.push({ object: ov.id, reason: `排名区域「${region}」名额边界上有同分站点，按引擎解释 worst-ratio-quota 整组不豁免（豁免 ${take} 个，名额 ${quota}）` })
    }
    rankable.slice(0, take).forEach((r, i) => change.set(r.g.station, { score: r.score, ratio, rank: i + 1, quota, region }))
  }
  const out = grades.map(g => {
    const c = change.get(g.station)
    if (!c) return g
    record(lib, sink, g, ov.id, `排名区域「${c.region}」极差占比 ${(c.ratio * 100).toFixed(1)}% > ${cut * 100}%：按准时率+严重超时率+客诉率得分排第 ${c.rank}（名额 ${c.quota}），改为${pass}`, [{ name: '极差占比', value: c.ratio }, { name: '强排得分合计', value: c.score }, { name: '排名', value: c.rank }, { name: '名额', value: c.quota }], pass)
    return { ...g, grade: pass }
  })
  return { grades: out, applied: change.size ? [ov.id] : [], skipped }
}

/** Approved grade (override_approved_adjustment, decision approved-adjustment): a grade named in facts.approvedAdjustments replaces the final grade. */
export function applyApprovedGrades(lib: LibraryDoc, grades: StationGrade[], scores: StationScore[], sink: TraceSink): GradeOverrideResult {
  const ov = overrideOf(lib, 'approved_adjustment')
  const { names } = ladder(lib)
  const skipped: Skipped[] = []
  const byStation = new Map(scores.map(s => [s.station, s]))
  let any = false
  const out = grades.map(g => {
    const want = byStation.get(g.station)?.approvedGrade
    if (!ov || !want) return g
    if (!names.includes(want)) { skipped.push({ object: ov.id, reason: `${g.station}：审批评级「${want}」不在评级序列中` }); return g }
    any = true
    record(lib, sink, g, ov.id, `审批通过的调整：评级由${g.grade ?? '无'}改为${want}`, [{ name: '原评级', value: g.grade }], want)
    return { ...g, grade: want }
  })
  return { grades: out, applied: any && ov ? [ov.id] : [], skipped }
}
