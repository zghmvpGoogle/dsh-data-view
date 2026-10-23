/** The 发布前需要解决 list of the overview, computed from the model. */
import { termOf } from '../../parts/terms.ts'
import type { LibraryModel } from '../data/index.ts'
import type { Coverage } from './source.ts'

export type BlockerTone = 'danger' | 'warning' | 'neutral'

export interface Blocker {
  tone: BlockerTone
  tag: string
  title: string
  detail: string
  action: string
  /** Where the button goes. */
  go: { view: 'review' | 'items' | 'measures' | 'changes' | 'cases' | 'results'; target?: string | number; measureFilter?: 'unmapped'; itemCategory?: 'attention' }
}

const OPS = /apply-decisions|\.mjs|data\/library\/|scripts\//

/** Drop file paths and script names. The analyst objects in the review queue instead. */
function scrub(text: string): string {
  if (!OPS.test(text)) return text
  const cleaned = text
    .replace(/[，,。；;]?\s*(?:再运行\s*)?node\s+scripts\/library\/apply-decisions\.mjs(?:\s*<城市>)?。?/g, '。在审核队列里对决策提出异议。')
    .replace(/node\s+scripts\/\S+/g, '')
    .replace(/data\/library\/\S+/g, '')
    .replace(/apply-decisions\.mjs/g, '')
    .replace(/改\s*后/g, '')
    .replace(/再运行/g, '')
    .replace(/；\s*理由：\s*[。，,；;]*/g, '。')
    .replace(/\s{2,}/g, ' ')
    .replace(/。{2,}/g, '。')
    .replace(/^[。；;，,\s]+/, '')
    .trim()
  if (!cleaned || OPS.test(cleaned) || /理由：\s*$/.test(cleaned)) return '在审核队列里对决策提出异议。'
  return cleaned
}

/**
 * List what stands between this library and release.
 * @param model - the selected library.
 * @param coverage - mapping coverage of the connected data source; null on the sample city.
 * @returns the blockers, most severe first. Details do not name files or scripts.
 */
export function deriveBlockers(model: LibraryModel, coverage: Coverage | null = null): Blocker[] {
  const { kpi } = model
  const out: Blocker[] = []
  for (const issue of model.issues.filter(i => i.blockingHint && !i.decided)) {
    out.push({ tone: 'danger', tag: '阻塞', title: `疑点 #${issue.id} ${issue.kind}：确认前先不要用`, detail: issue.problem, action: '去处理', go: { view: 'review', target: issue.id } })
  }
  if (model.deviations.length > 0) {
    for (const dev of model.deviations) {
      out.push({ tone: 'danger', tag: '偏离', title: `“${dev.before}”被替换为“${dev.after}”`, detail: `影响${dev.targets.join('、')}；理由：${dev.reason}`, action: '去查看', go: { view: 'changes' } })
    }
  }
  const noEvaluator = model.templates.filter(t => !t.evaluator).map(t => termOf(t.name))
  if (kpi.tests.executable < kpi.tests.total) {
    out.push({
      tone: 'warning',
      tag: '用例',
      title: `${kpi.tests.total - kpi.tests.executable} 个用例还不能跑`,
      detail: noEvaluator.length ? `涉及：${noEvaluator.join('、')}` : '这些用例还不能执行',
      action: '查看模板',
      go: { view: 'cases' },
    })
  }
  if (kpi.provisional) {
    out.push({ tone: 'warning', tag: '暂定', title: `${kpi.resolved} 条疑点由助手代为确认`, detail: '口径暂定。在审核队列里对决策提出异议。', action: '查看决策', go: { view: 'review' } })
  }
  if (kpi.lowConf > 0) {
    const min = Number.isFinite(kpi.minConf) ? kpi.minConf.toFixed(2) : '—'
    out.push({ tone: 'warning', tag: '置信度', title: `${kpi.lowConf} 个对象置信度偏低`, detail: `最低 ${min}，原因写在疑点里`, action: '查看考核项', go: { view: 'items', itemCategory: 'attention' } })
  }
  if (coverage) {
    if (coverage.missing.length) {
      const names = coverage.missing.slice(0, 5).join('、')
      const more = coverage.missing.length > 5 ? '等' : ''
      out.push({ tone: 'warning', tag: '映射', title: `还有 ${coverage.missing.length} 个度量没有字段`, detail: `${names}${more}，相关考核项算不出分`, action: '查看度量', go: { view: 'measures', measureFilter: 'unmapped' } })
    }
    if (coverage.synthetic) {
      out.push({ tone: 'warning', tag: '数据', title: '当前是合成数据', detail: '只用于测试和演示，不能当作真实结算。', action: '查看考核结果', go: { view: 'results' } })
    }
    return out.map(clean)
  }
  const unmapped = kpi.measures - kpi.mapped
  if (kpi.mappingKnown && unmapped > 0) {
    out.push({ tone: 'warning', tag: '映射', title: `${unmapped} 个度量没有字段`, detail: '相关考核项只能按假设估算', action: '查看度量', go: { view: 'measures', measureFilter: 'unmapped' } })
  }
  return out.map(clean)
}

function clean(blocker: Blocker): Blocker {
  return { ...blocker, title: scrub(blocker.title), detail: scrub(blocker.detail) }
}
