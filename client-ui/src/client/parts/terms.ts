/**
 * Chinese for English template names, rule categories and object kinds
 * (docs/ui-guidelines.md §5). Unknown text is returned unchanged so an id can
 * pass through `termOf` without being rewritten.
 */

const TERMS: Readonly<Record<string, string>> = {
  // Scoring, grade and payout templates (engine/src/templates.ts and library machine.template).
  piecewise_linear: '分段线性',
  ratio_to_target: '达成率比例',
  range_to_adjust: '区间加减分',
  rule_table: '规则表',
  daily_breach_penalty: '按日超标扣分',
  per_event_penalty: '按次扣分',
  volume_incentive: '按量激励',
  grade_adjust: '调级',
  lines_rank: '分数线 + 强排评级',
  per_unit_pool: '按单量计奖金包',
  allocate_by_multiple: '按倍数分配',
  rank_penalty: '强排扣罚',

  // Rule categories. Library scoring rules store the 调级 category as `grade`;
  // §5 maps that word to 评级 (the grade object). Callers showing the scoring
  // category still use the items view's「调级项」until that view switches.
  weight: '权重项',
  adjust: '调分项',
  grade: '评级',

  // What a step or override acts on (trace kind / override layer).
  payout: '奖惩',
  target: '目标',
  score: '得分',
  scoring: '计分',
  metric: '指标',
  measure: '度量',
  aggregate: '汇总',
  aggregation: '汇总',
  total: '总分',
  override: '覆盖',
  grading: '评级',

  // Direction and payout-rule kind, as stored on library objects.
  higher: '越高越好',
  lower: '越低越好',
  none: '无方向',
  bonus_pool: '奖金包',
  bonus_allocation: '奖金分配',
  penalty: '扣罚',
  boundary: '边界规则',

  // Status words from §5.
  confirmed: '已确认',
  provisional: '代确认',
  pending: '待确认',
}

/**
 * Chinese label for an English template, category or object kind.
 * @param english - template name, category, or object kind.
 * @returns the Chinese label, or `english` when it is not in the glossary.
 */
export function termOf(english: string): string {
  return TERMS[english] ?? english
}

/**
 * Format an instant to the minute in the local timezone, `2026-10-17 14:44`.
 * Seconds and the timezone name are omitted. An unparseable string is returned as-is.
 * @param iso - an ISO-8601 timestamp.
 * @returns local `YYYY-MM-DD HH:mm`, or `iso` when it is not a time.
 */
export function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Readable lead plus the decision key, for `DecisionLabel`. */
export interface DecisionText {
  /** Title, or the first 20 characters of the decision text; null when only the key is shown. */
  lead: string | null
  key: string
}

/** First `max` Unicode code points, with … appended when the text is longer. */
function clipChars(text: string, max: number): string {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  return `${chars.slice(0, max).join('')}…`
}

/**
 * How a provisional decision is named (docs/ui-guidelines.md §4.5).
 * A title wins; otherwise the first 20 characters of the decision text; otherwise no lead.
 * @param title - decision-table title, when the row has one.
 * @param text - decision text, used only when there is no title.
 * @param key - decision key, always returned for the weakened id.
 * @returns the lead to show beside the key.
 */
export function decisionText(title: string | null | undefined, text: string | null | undefined, key: string): DecisionText {
  const heading = (title ?? '').trim()
  if (heading) return { lead: heading, key }
  const body = (text ?? '').trim()
  if (body) return { lead: clipChars(body, 20), key }
  return { lead: null, key }
}
