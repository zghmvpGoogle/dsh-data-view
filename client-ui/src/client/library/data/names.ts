/** Display names and labels shared by the derived library model (from docs/prototype/build-data.mjs). */

export const TEMPLATE_NAMES: Record<string, string> = {
  piecewise_linear: '分段线性', ratio_to_target: '达成率比例', range_to_adjust: '区间加减分', rule_table: '规则表',
  daily_breach_penalty: '按日超标扣分', per_event_penalty: '按次扣分', volume_incentive: '按量激励', grade_adjust: '调级',
  lines_rank: '分数线 + 强排评级', per_unit_pool: '按单量计奖金包', allocate_by_multiple: '按倍数分配', rank_penalty: '强排扣罚',
}
export const CATEGORY_NAMES: Record<string, string> = { weight: '权重项', adjust: '调分项', grade: '调级项' }
export const DIRECTION_NAMES: Record<string, string> = { higher: '越高越好', lower: '越低越好', none: '无方向' }
export const UNIT_NAMES: Record<string, string> = { ratio: '%', minute: '分钟', order: '单', count: '次', point: '分' }
export const PAYOUT_NAMES: Record<string, string> = {
  payout_bonus_pool: '月度奖金包', payout_allocation: '奖金分配', payout_penalty: '极差扣罚', payout_penalty_boundary: '扣罚分界',
  payout_station_total: '站点奖惩总额', payout_special_day_pool: '特殊日奖金包', payout_special_day_allocation: '特殊日分配',
  payout_special_day_penalty: '特殊日扣罚', payout_accident_waiver: '事故扣罚豁免',
}
export const PAYOUT_KINDS: Record<string, string> = { bonus_pool: '奖金包', bonus_allocation: '分配', penalty: '扣罚', boundary: '边界规则' }
export const LAYER_NAMES: Record<string, string> = { scoring: '计分', grading: '评级', payout: '奖惩', metric: '指标', target: '目标', aggregation: '汇总' }

export const clip = (text: string | null | undefined, n: number): string => (text ?? '').length > n ? `${(text ?? '').slice(0, n)}…` : (text ?? '')
export const trim = (n: number): number => +n.toFixed(4)
export const fmtValue = (value: number, unit: string): string => unit === 'ratio' ? `${trim(value * 100)}%` : `${trim(value)}`
