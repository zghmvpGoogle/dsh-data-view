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

/**
 * @returns the starter questions, in display order.
 */
export function starterPrompts(): readonly string[] {
  return STARTER_PROMPTS
}
