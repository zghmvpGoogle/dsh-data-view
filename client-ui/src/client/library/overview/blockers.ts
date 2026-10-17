/** The 发布前需要解决 list of the overview, computed from the model. */
import type { LibraryModel } from '../data/index.ts'

export type BlockerTone = 'danger' | 'warning' | 'neutral'

export interface Blocker {
  tone: BlockerTone
  tag: string
  title: string
  detail: string
  action: string
  /** Where the button goes. */
  go: { view: 'review' | 'items' | 'measures' | 'changes' | 'cases'; target?: string | number; measureFilter?: 'unmapped'; itemCategory?: 'attention' }
}

/**
 * List what stands between this library and release.
 * @param model - the selected library.
 * @returns the blockers, most severe first.
 */
export function deriveBlockers(model: LibraryModel): Blocker[] {
  const { kpi } = model
  const out: Blocker[] = []
  for (const issue of model.issues.filter(i => i.blockingHint && !i.decided)) {
    out.push({ tone: 'danger', tag: '阻塞', title: `疑点 #${issue.id} ${issue.kind}：建议写明确认前不要使用`, detail: issue.problem, action: '去处理', go: { view: 'review', target: issue.id } })
  }
  if (model.deviations.length > 0) {
    for (const dev of model.deviations) {
      out.push({ tone: 'danger', tag: '偏离', title: `“${dev.before}”被替换为“${dev.after}”`, detail: `影响${dev.targets.join('、')}；理由：${dev.reason}`, action: '去查看', go: { view: 'changes' } })
    }
  }
  const noEvaluator = model.templates.filter(t => !t.evaluator).map(t => t.name)
  if (kpi.tests.executable < kpi.tests.total) {
    out.push({ tone: 'warning', tag: '用例', title: `${kpi.tests.total - kpi.tests.executable} 个用例没有求值器，未执行`, detail: `涉及模板：${noEvaluator.join('、')}`, action: '查看模板', go: { view: 'cases' } })
  }
  if (kpi.provisional) {
    out.push({ tone: 'neutral', tag: '暂定', title: `${kpi.resolved} 条疑点由助手代为确认`, detail: `口径为暂定；发现问题时改 ${model.decisionsFile || '决策表'}，再用 apply-decisions.mjs 重新应用`, action: '查看决策', go: { view: 'review' } })
  }
  if (kpi.lowConf > 0) {
    out.push({ tone: 'warning', tag: '置信度', title: `${kpi.lowConf} 个对象置信度低于 0.7`, detail: `最低 ${kpi.minConf}；每个都有疑点说明原因`, action: '查看考核项', go: { view: 'items', itemCategory: 'attention' } })
  }
  const unmapped = kpi.measures - kpi.mapped
  if (kpi.mappingKnown && unmapped > 0) {
    out.push({ tone: 'warning', tag: '映射', title: `${unmapped} 个度量没有字段映射`, detail: '依赖它们的考核项只能按假设计算', action: '查看度量', go: { view: 'measures', measureFilter: 'unmapped' } })
  }
  return out
}
