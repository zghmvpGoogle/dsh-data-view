/**
 * Blank-session questions, in on-screen order. A click fills the composer
 * with one of these; nothing in this module sends.
 */
export const STARTER_PROMPTS: readonly string[] = Object.freeze([
  '本月考核结果里哪些站点是极差？主要扣在哪些考核项？',
  '配送准时率在各排名区域的得分分布',
  '给本月的数据做一次体检',
  '把本月结果和官方结算表对账，差异按原因分类',
])

/** The starter that needs an official settlement file. */
export const RECONCILE_PROMPT = '把本月结果和官方结算表对账，差异按原因分类'

/**
 * @param state - what the data can answer; without an official settlement file the reconciliation starter is left
 *   out (docs/foundation-plan.md F1.3). Unknown state keeps every starter.
 * @returns the starter questions, in display order.
 */
export function starterPrompts(state?: { official?: boolean } | null): readonly string[] {
  if (state?.official === false) return STARTER_PROMPTS.filter(prompt => prompt !== RECONCILE_PROMPT)
  return STARTER_PROMPTS
}
