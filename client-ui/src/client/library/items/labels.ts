/**
 * Chinese for change-log fields and scoring copy on 考核项.
 * Kept in this directory so the view can say 置信度 / 公式 / 锚点
 * without showing `meta.confidence` (docs/ui-guidelines.md §5).
 */
import { formatNumber } from '@dsa/fixtures'
import { formatTime } from '../../parts/terms.ts'

/** Below this, extraction confidence is called out as 低置信. */
export const CONFIDENCE_FLOOR = 0.7

const FIELDS: Readonly<Record<string, string>> = {
  '*': '整项',
  'meta.confidence': '置信度',
  'meta.status': '确认状态',
  'formula.ast': '公式',
  'formula.display': '公式',
  formula: '公式',
  formulaDecided: '公式是否已定',
  direction: '方向',
  unit: '单位',
  definition: '口径',
  name: '名称',
  aliases: '别名',
  filter: '过滤条件',
  dependencies: '依赖度量',
  weight: '权重',
  'machine.weight': '权重',
  weightScale: '权重比例',
  period: '统计周期',
  resolution: '决策',
  state: '状态',
  condition: '条件',
  when: '适用条件',
  effect: '效果',
  tier: '档位',
  bands: '分档',
  params: '参数',
  'params.anchors': '锚点',
  'params.itemClamp': '子项上下限',
  'params.continuousImprovement': '持续改善',
  'params.precondition': '前提',
  'params.atWorstMode': '已为极差时',
  'params.pool': '奖金池',
  'params.scopeNote': '适用范围说明',
  'params.linesAreExamples': '分数线是否示例',
  'params.zeroLine': '零分线',
  'params.fullLine': '满分线',
  'change.text': '覆盖说明',
  'change.negative': '负向公式',
  'change.decided': '覆盖是否已定',
  'change.reweight': '权重重分配',
  'change.substituteValue': '替代值',
  'change.applicable': '是否适用',
  'change.note': '说明',
  'change.cities': '适用城市',
  lineFallback: '分数线回退',
}

/** Chinese name of a change-log field. Unknown English paths become empty, not the raw field. */
export function fieldLabel(field: string): string {
  const exact = FIELDS[field]
  if (exact !== undefined) return exact
  const lower = field.toLowerCase()
  if (field.startsWith('params.') && lower.includes('anchor')) return '锚点'
  if (field.startsWith('params.')) return '参数'
  if (field.startsWith('change.')) return '覆盖规则'
  if (field.startsWith('formula')) return '公式'
  if (field.startsWith('meta.')) return '状态'
  if (field.startsWith('groupAttributes')) return '分组'
  if (/[A-Za-z]/.test(field)) return ''
  return field
}

const KEY_IN_REASON = /[（(]([A-Za-z][A-Za-z0-9._-]*[A-Za-z0-9])[）)]/g

/** Reasons that read as a continuation of the field name (“置信度按…”) stay glued; others get a dot. */
function joinField(label: string, reason: string): string {
  if (!label) return reason
  if (!reason) return label
  if (/^[按改从把将调重设补删增]/.test(reason)) return `${label}${reason}`
  return `${label} · ${reason}`
}

/**
 * One change-log line without the sequence number or the clock.
 * A decision key in parentheses is pulled out so the view can show its title.
 */
export function changeSummary(field: string, reason: string): { text: string; decisionKey: string | null } {
  let decisionKey: string | null = null
  const cleaned = reason.replace(KEY_IN_REASON, (_full, key: string) => {
    if (decisionKey === null && key) decisionKey = key
    return ''
  }).replace(/\s{2,}/g, ' ').trim()
  return { text: joinField(fieldLabel(field), cleaned), decisionKey }
}

/** `YYYY-MM-DD HH:mm` from the clock written in the stamp. Odd strings fall back to `formatTime`. */
export function clockMinute(iso: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(iso)
  if (match?.[1] && match[2]) return `${match[1]} ${match[2]}`
  return formatTime(iso)
}

export function confidenceText(value: number): string {
  return `抽取置信度 ${formatNumber(value, 2)}（门槛 ${formatNumber(CONFIDENCE_FLOOR, 2)}）`
}

export function isLowConfidence(value: number): boolean {
  return value < CONFIDENCE_FLOOR
}

export interface BadgeCopy {
  text: string
  title: string
}

/** Category and weight, at most 6 characters in `text`. */
export function categoryBadge(item: { category: string; categoryName: string; weight: number | null }): BadgeCopy {
  if (item.weight !== null) {
    return { text: `权重·${item.weight}`, title: `${item.categoryName}，权重 ${item.weight}` }
  }
  if (item.category === 'adjust') return { text: '调分项', title: '调分项' }
  if (item.category === 'grade') return { text: '调级项', title: '调级项' }
  const text = Array.from(item.categoryName).slice(0, 6).join('')
  return { text, title: item.categoryName }
}

export type ConfirmTone = 'ok' | 'warn' | 'neutral'

/** Confirmation status. Provisional is the short badge; the title has the full status word. */
export function confirmBadge(item: { provisional: boolean; confirmed: boolean }): BadgeCopy & { tone: ConfirmTone } {
  if (item.provisional) return { tone: 'warn', text: '代确认', title: '代确认（暂定）' }
  if (item.confirmed) return { tone: 'ok', text: '已确认', title: '已确认' }
  return { tone: 'neutral', text: '待确认', title: '待确认' }
}

/** Right-hand column of a list row: the weight number, or the score range. */
export function sideText(item: { weight: number | null; range: [number, number] | null; category: string }): BadgeCopy {
  if (item.weight !== null) return { text: String(item.weight), title: `权重 ${item.weight}` }
  if (item.range) {
    const text = `${item.range[0]} ~ ${item.range[1]}`
    return { text, title: `分值 ${text}` }
  }
  if (item.category === 'grade') return { text: '调级', title: '调级项' }
  return { text: '调分', title: '调分项' }
}

/**
 * One sentence under a scoring curve.
 * Ends use ≤ / ≥; middle anchors are just “标签 得 N 分”.
 * Example: 越低越好：≤ X 得 100 分，X×1.05 得 80 分，≥ X×1.15 得 0 分.
 */
export function scoringSentence(direction: string, anchors: readonly { label: string; score: number }[]): string {
  if (anchors.length === 0) return ''
  const head = direction.trim() || '计分'
  const bits = anchors.map((anchor, index) => {
    const mark = anchors.length === 1 ? '' : index === 0 ? '≤ ' : index === anchors.length - 1 ? '≥ ' : ''
    return `${mark}${anchor.label} 得 ${anchor.score} 分`
  })
  return `${head}：${bits.join('，')}`
}

/** “X → 100 分” beside a curve anchor. */
export function anchorTick(label: string, score: number): string {
  return `${label} → ${score} 分`
}
