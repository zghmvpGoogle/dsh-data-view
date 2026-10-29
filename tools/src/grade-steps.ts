// How one station got its grade in an engine run, step by step: the base grade from the score lines (or the forced
// ranking between them), the 调级 items that moved it, then each grade override (consecutive downgrade, worst-ratio
// exemption, approved grade). station_diagnose returns it so a reply can quote why a station is 极差 instead of
// comparing the total with the safety line alone (第十轮发现 43: a 刷单 downgrade was called groundless).
import type { TableColumn } from '@dsa/fixtures'
import type { RunRecord } from '@dsa/library-host/client'
import { inline, libraryLink, textNode } from './column-lineage.ts'
import { fmtScore } from './run-util.ts'
import { saveToolTable } from './tool-tables.ts'

export interface GradeStep {
  /** 基础评级, 调级, or the name of a grade override. */
  step: string
  /** The grade after this step; null when the station is not graded. */
  grade: string | null
  detail: string
  trace?: string
}

/** Overrides the base step already explains (the first-month line) or that only mark the 调级 step. */
const NOT_A_STEP = new Set(['grade_adjust', 'override_first_month_grade_b'])

const pct = (v: number): string => `${Math.round(v * 1000) / 10}%`

/**
 * The grade steps of one station.
 * @param doc - the run's library (grade rule, scoring rules and overrides give the names).
 */
export function gradeSteps(run: RunRecord, doc: any, station: string): GradeStep[] {
  const traces = run.result.traces as Record<string, any>
  const grade = (run.result.grades as any[]).find(g => g.station === station)
  const score = (run.result.scores as any[]).find(s => s.station === station)
  if (!grade) return [{ step: '基础评级', grade: null, detail: '本次运行没有这个站点的评级' }]
  const rule = (doc.gradeRules ?? []).find((r: any) => r.id === 'grade_monthly') ?? doc.gradeRules?.[0]
  const ladder: string[] = (rule?.grades ?? []).map((g: any) => String(g.name))
  const trace = traces[grade.trace]
  const total: number | null = typeof score?.total?.value === 'number' ? score.total.value : null
  const steps: GradeStep[] = []
  if (grade.baseGrade == null) {
    const why = total === null ? `没有总分（${traces[score?.total?.trace]?.missing?.detail ?? '汇总项缺失'}）` : (trace?.missing?.detail ?? '没有对应的目标线 / 安全线')
    return [{ step: '基础评级', grade: null, detail: `${why}，不评级`, trace: grade.trace }]
  }
  const difficulty = trace?.inputs?.find((i: any) => i.name === '站点难度')?.value ?? '—'
  const firstMonth = trace?.overrides?.includes('override_first_month_grade_b') ? '（首月站按这一档的线）' : ''
  const line = grade.line as { targetLine: number; safetyLine: number }
  const share = rule?.machine?.params?.rankShare
  const base = total! >= line.targetLine
    ? `总分 ${fmtScore(total!)} ≥ 站点难度 ${difficulty}${firstMonth} 的目标线 ${line.targetLine}`
    : total! < line.safetyLine
      ? `总分 ${fmtScore(total!)} < 站点难度 ${difficulty}${firstMonth} 的安全线 ${line.safetyLine}`
      : `总分 ${fmtScore(total!)} 在站点难度 ${difficulty}${firstMonth} 的安全线 ${line.safetyLine} 与目标线 ${line.targetLine} 之间，${grade.region ?? '排名区域'} 内订单加权强排位置 ${grade.rankPosition === null ? '—' : pct(grade.rankPosition)}${typeof share === 'number' ? `（前 ${pct(share)} 为良好）` : ''}`
  steps.push({ step: '基础评级', grade: grade.baseGrade, detail: base, trace: grade.trace })

  const adjust = (score?.gradeAdjust ?? []) as Array<{ rule: string; steps: 1 | 'to_worst' }>
  if (adjust.length) {
    const item = (id: string) => (doc.scoringRules ?? []).find((r: any) => r.id === id)?.item ?? id
    const worst = ladder.at(-1) ?? '最低一级'
    const moved = (from: string, by: number): string => {
      const i = ladder.indexOf(from)
      return i < 0 ? from : ladder[Math.min(ladder.length - 1, Math.max(0, i - by))] as string
    }
    const itemTrace: string | undefined = score.items?.find((i: any) => i.rule === adjust[0]!.rule)?.score?.trace
    steps.push({
      step: '调级',
      grade: moved(grade.baseGrade, score.gradeSteps ?? 0),
      detail: adjust.map(a => `${item(a.rule)}触发调级：${a.steps === 'to_worst' ? `直接降为${worst}` : '降一级'}`).join('；'),
      ...(itemTrace ? { trace: itemTrace } : {}),
    })
  }
  for (const id of (trace?.overrides ?? []) as string[]) {
    if (NOT_A_STEP.has(id)) continue
    const applied = traces[`${station}/override/${id}`]
    const name = (doc.overrides ?? []).find((o: any) => o.id === id)?.name ?? id
    steps.push({ step: name, grade: applied?.value ?? null, detail: applied?.rule ?? '覆盖规则改了评级', ...(applied ? { trace: applied.id } : {}) })
  }
  const last = steps.at(-1)!
  if (last.grade !== grade.grade) steps.push({ step: '最终评级', grade: grade.grade, detail: '以上各步之后的评级' })
  return steps
}

/** The steps as a tool table (步骤, 评级, 依据) that answer and render can cite. */
export function saveGradeSteps(tool: string, run: RunRecord, versionId: string, gradeRuleId: string, steps: readonly GradeStep[]): string {
  const columns: TableColumn[] = [
    { key: 'step', label: '步骤', lineage: inline(textNode('步骤', '评级的计算顺序：基础评级（分数线和强排）→ 调级项 → 评级覆盖规则，取自本次运行的评级计算记录。')) },
    { key: 'grade', label: '评级', lineage: libraryLink(versionId, gradeRuleId) },
    { key: 'detail', label: '依据', lineage: inline(textNode('依据', '这一步用到的分数线、强排位置、触发的调级项或覆盖规则，取自对应的计算记录。')) },
  ]
  return saveToolTable(tool, run.id, columns, steps.map(s => ({ step: s.step, grade: s.grade ?? '无评级', detail: s.detail })))
}
