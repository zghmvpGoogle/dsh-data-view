/**
 * Guangzhou partner-station assessment scheme, October 2026: the sample the
 * design document uses end to end. Pure data; every object carries its scheme
 * version, source block, confidence, and confirmation status.
 */

/** Confirmation state of one knowledge-base object. */
export type ConfirmStatus = 'confirmed' | 'pending' | 'conflict' | 'unmodeled'

/** Scoring category of one assessment item. */
export type ItemCategory = 'weight' | 'adjust' | 'grade'

/** Location of a field's evidence in the parsed scheme document. */
export interface SourceRef {
  /** Parsed block index, e.g. `blocks[47]`. */
  readonly block: string
  /** Section number as written in the scheme. */
  readonly section: string
  /** Verbatim scheme text of that block (abridged). */
  readonly text: string
}

/** One scoring anchor: metric value mapped to score. */
export interface Anchor {
  readonly value: number
  readonly score: number
  /** Display label for the value side, e.g. `96.04%` or `目标×1.15`. */
  readonly label?: string
}

/** One assessment item (a metric plus its scoring rule). */
export interface MetricItem {
  readonly id: string
  readonly name: string
  readonly aliases: readonly string[]
  readonly category: ItemCategory
  /** Weight for weight items; absent for adjustment and grade items. */
  readonly weight?: number
  /** Inclusive score interval for adjustment items. */
  readonly scoreRange?: readonly [number, number]
  readonly direction: 'higher' | 'lower' | 'none'
  readonly unit: string
  readonly entity: string
  readonly definition: string
  /** Formula in display notation. */
  readonly formula: string
  readonly granularity: string
  readonly timeScope: string
  readonly scope: string
  readonly template: string
  readonly templateParams: string
  readonly anchors?: readonly Anchor[]
  readonly measures: readonly string[]
  readonly source: SourceRef
  readonly confidence: number
  readonly status: ConfirmStatus
  /** Validation issues attached to this item. */
  readonly issues: readonly number[]
}

/** One atomic measure. */
export interface Measure {
  readonly id: string
  readonly name: string
  readonly entity: string
  readonly aggregation: string
  readonly filter: string
  readonly unit: string
  /** Confirmed field mapping, or null while the mapping is still an assumption. */
  readonly mapping: string | null
}

/** One scoring template. */
export interface ScoringTemplate {
  readonly id: string
  readonly name: string
  readonly params: string
  readonly example: string
  readonly usedBy: number
}

/** One scenario override. */
export interface OverrideRule {
  readonly id: string
  readonly name: string
  readonly condition: string
  readonly layer: string
  readonly change: string
  readonly priority: number
}

/** One machine-validation issue raised during import. */
export interface ValidationIssue {
  readonly id: number
  readonly kind: string
  readonly severity: 'error' | 'warning'
  readonly location: string
  readonly problem: string
  /** Scheme wording the issue is about. */
  readonly original: string
  /** The extraction draft as written into the knowledge base. */
  readonly draft: string
  /** Suggested resolution the analyst may accept or rewrite. */
  readonly suggestion: string
  readonly metricId?: string
  readonly status: 'open' | 'resolved'
}

/** One change-log entry. */
export interface ChangeLogEntry {
  readonly seq: number
  readonly time: string
  readonly target: string
  readonly field: string
  readonly before: string
  readonly after: string
  readonly reason: string
  readonly origin: string
}

/** One scheme version. */
export interface SchemeVersion {
  readonly id: string
  readonly period: string
  readonly label: string
  readonly importedAt: string
  readonly items: number
  readonly state: 'current' | 'archived'
}

/** Scheme identity. */
export const SCHEME = {
  id: 'gz-partner-station',
  name: '广州合作商站点考核',
  period: '2026-10',
  versionId: 'sv_gz_202610',
  versionLabel: '广州合作商站点考核 2026-10',
  cycle: '2026-10-01 至 2026-10-31',
  file: '广州合作商站点考核方案-2026年10月.md',
  importedAt: '2026-10-13 09:12',
  changeLogHead: 42,
} as const

/** Monthly versions, newest first. */
export const VERSIONS: readonly SchemeVersion[] = [
  { id: 'sv_gz_202610', period: '2026-10', label: '广州合作商站点考核 2026-10', importedAt: '2026-10-13 09:12', items: 17, state: 'current' },
  { id: 'sv_gz_202609', period: '2026-09', label: '广州合作商站点考核 2026-09', importedAt: '2026-09-02 10:41', items: 17, state: 'archived' },
  { id: 'sv_gz_202608', period: '2026-08', label: '广州合作商站点考核 2026-08', importedAt: '2026-08-01 16:05', items: 16, state: 'archived' },
]

/** Entity types of the scheme (industry words are data, not model). */
export const ENTITIES = [
  { id: 'city', name: '城市', parent: null, groups: '新老城' },
  { id: 'station', name: '站点', parent: '城市', groups: '难度等级（A/B/C）、新老城、合作商' },
  { id: 'rider', name: '骑手', parent: '站点', groups: '骑手类型（A 类/普通）' },
] as const

/** Atomic measures. */
export const MEASURES: readonly Measure[] = [
  { id: 'm_push_orders', name: '推配送订单数', entity: '站点', aggregation: 'count', filter: '订单状态 ≠ 取消', unit: '单', mapping: null },
  { id: 'm_ontime_orders', name: '准时送达订单数', entity: '站点', aggregation: 'count', filter: '送达时间 ≤ 承诺送达时间', unit: '单', mapping: null },
  { id: 'm_overtime_orders', name: '超时订单数', entity: '站点', aggregation: 'count', filter: '送达时间 > 承诺送达时间', unit: '单', mapping: 'orders: delivered_at > promised_at' },
  { id: 'm_delivery_minutes', name: '配送时长合计', entity: '站点', aggregation: 'sum', filter: '已送达', unit: '分钟', mapping: 'orders: delivered_at − accepted_at' },
  { id: 'm_short_orders', name: '2.1km 以内订单数', entity: '站点', aggregation: 'count', filter: '导航距离 ≤ 2.1km', unit: '单', mapping: 'orders: nav_distance_m <= 2100' },
  { id: 'm_a_rider_orders', name: 'A 类骑手完单数', entity: '站点', aggregation: 'count', filter: '骑手类型 = A', unit: '单', mapping: 'orders ⋈ riders: rider_level = \'A\'' },
  { id: 'm_shift_capacity', name: '排班产能', entity: '站点', aggregation: 'sum', filter: '排班时段', unit: '人时', mapping: 'rider_shift: planned_hours' },
  { id: 'm_demand_riders', name: '需求人数', entity: '站点', aggregation: 'derived', filter: '需求单量 ÷ 站点人效', unit: '人', mapping: null },
  { id: 'm_cancel_orders', name: '配送原因取消订单数', entity: '站点', aggregation: 'count', filter: '取消原因 ∈ 配送类', unit: '单', mapping: 'orders: cancel_reason_group = \'delivery\'' },
  { id: 'm_abnormal_riders', name: '行为异常骑手数', entity: '站点', aggregation: 'count_distinct', filter: '行为类客诉', unit: '人', mapping: 'complaints: category = \'behavior\'' },
]

/** Scoring templates (closed but extensible). */
export const TEMPLATES: readonly ScoringTemplate[] = [
  { id: 'piecewise_linear', name: '分段线性插值', params: '方向、锚点列表（值→分）、上下限', example: '配送准时率 88% / 94% / 96.04% → 0 / 80 / 100', usedBy: 7 },
  { id: 'ratio_to_target', name: '达成率比例', params: '目标值、上限', example: 'A 类骑手完单占比', usedBy: 2 },
  { id: 'range_to_adjust', name: '区间映射为加减分', params: '方向、锚点、分值区间', example: '骑手行为异常率 [-5, 5]', usedBy: 2 },
  { id: 'rule_table', name: '规则表', params: '条件列表、每条加减分、是否叠加、总上下限', example: '安全管理 4 个子项', usedBy: 1 },
  { id: 'daily_breach_penalty', name: '按日超标扣分', params: '日指标、阈值、每日扣分、月上限', example: '配送原因取消订单占比：每天 -2，最多 -10', usedBy: 1 },
  { id: 'per_event_penalty', name: '按次扣分', params: '事件计数、每次扣分、上限', example: '薪资工单无效关单：每次 -1', usedBy: 1 },
  { id: 'volume_incentive', name: '按量激励', params: '门槛条件、步长、每步加分、上限', example: '筹建站地推：每 30 单 +0.1，最多 2 分', usedBy: 1 },
  { id: 'grade_adjust', name: '调级', params: '计数区间→降级数、最低级替代处罚', example: '配送刷单量 50–100 降 1 级，≥100 降至极差', usedBy: 2 },
]

/** The 17 assessment items: 9 weight items (sum 100), 6 adjustments, 2 grade adjustments. */
export const METRICS: readonly MetricItem[] = [
  {
    id: 'ontime_rate', name: '配送准时率', aliases: ['准时率', '订单准时率'], category: 'weight', weight: 25, direction: 'higher', unit: '%', entity: '站点',
    definition: '考核周期内，准时送达订单占推配送订单的比例。',
    formula: '准时送达订单数 ÷ 推配送订单数', granularity: '站点 · 日，汇总到考核周期', timeScope: '考核周期 2026-10-01 至 10-31', scope: '全部在营站点（新开站 14 天内免考）',
    template: 'piecewise_linear', templateParams: '正向；锚点 88%→0，94%→80，96.04%→100；上限 100',
    anchors: [{ value: 88, score: 0, label: '88%' }, { value: 94, score: 80, label: '94%' }, { value: 96.04, score: 100, label: '96.04%' }],
    measures: ['m_ontime_orders', 'm_push_orders'],
    source: { block: 'blocks[47]', section: '4.1', text: '配送准时率=准时送达订单量/推配送订单量。准时率≤88%得0分，准时率=94%得80分，准时率≥96.04%得100分，区间内线性插值。' },
    confidence: 0.97, status: 'confirmed', issues: [],
  },
  {
    id: 'short_delivery_minutes', name: '2.1km 以内单均配送时长', aliases: ['短距离单均时长'], category: 'weight', weight: 15, direction: 'lower', unit: '分钟', entity: '站点',
    definition: '导航距离 2.1km 以内已送达订单的平均配送时长。',
    formula: '2.1km 以内配送时长合计 ÷ 2.1km 以内订单数', granularity: '站点 · 考核周期', timeScope: '考核周期', scope: '全部在营站点',
    template: 'piecewise_linear', templateParams: '负向；锚点 目标×1.15→0，目标→80，目标×0.9→100',
    anchors: [{ value: 115, score: 0, label: '目标×1.15' }, { value: 100, score: 80, label: '目标' }, { value: 90, score: 100, label: '目标×0.9' }],
    measures: ['m_delivery_minutes', 'm_short_orders'],
    source: { block: 'blocks[38]', section: '3.1', text: '正向指标：配送准时率、2.1km以内单均配送时长、A类骑手完单占比……' },
    confidence: 0.62, status: 'conflict', issues: [1],
  },
  {
    id: 'overtime_share', name: '超时订单占比', aliases: ['超时率'], category: 'weight', weight: 10, direction: 'lower', unit: '%', entity: '站点',
    definition: '超时订单占推配送订单的比例。', formula: '超时订单数 ÷ 推配送订单数', granularity: '站点 · 考核周期', timeScope: '考核周期', scope: '全部在营站点',
    template: 'piecewise_linear', templateParams: '负向；锚点 8%→0，4%→80，2.5%→100',
    anchors: [{ value: 8, score: 0, label: '8%' }, { value: 4, score: 80, label: '4%' }, { value: 2.5, score: 100, label: '2.5%' }],
    measures: ['m_overtime_orders', 'm_push_orders'],
    source: { block: 'blocks[49]', section: '4.2', text: '超时订单占比=超时订单量/推配送订单量……' }, confidence: 0.93, status: 'confirmed', issues: [],
  },
  {
    id: 'a_rider_order_share', name: 'A 类骑手完单占比', aliases: ['A类完单占比'], category: 'weight', weight: 5, direction: 'higher', unit: '%', entity: '站点',
    definition: 'A 类骑手完成订单占站点完成订单的比例。', formula: 'A 类骑手完单数 ÷ 完成订单数', granularity: '站点 · 考核周期', timeScope: '考核周期', scope: '有核心运力目标的站点',
    template: 'ratio_to_target', templateParams: '目标值取自下发表；得分 = 达成率 × 100，上限 100',
    measures: ['m_a_rider_orders'],
    source: { block: 'blocks[61]', section: '4.6', text: 'A类骑手完单占比得分=实际值/目标值×100，最高100分。' }, confidence: 0.58, status: 'conflict', issues: [2],
  },
  {
    id: 'a_rider_count_rate', name: 'A 类骑手人数达成率', aliases: [], category: 'weight', weight: 5, direction: 'higher', unit: '%', entity: '站点',
    definition: '在岗 A 类骑手人数相对目标人数的达成率。', formula: 'A 类在岗骑手数 ÷ A 类目标人数', granularity: '站点 · 日均', timeScope: '考核周期', scope: '有核心运力目标的站点',
    template: 'ratio_to_target', templateParams: '目标值取自下发表；上限 100',
    measures: [], source: { block: 'blocks[63]', section: '4.7', text: 'A类骑手人数达成率=日均A类在岗人数/A类目标人数……' }, confidence: 0.9, status: 'confirmed', issues: [],
  },
  {
    id: 'shift_capacity_rate', name: '排班产能满足率', aliases: [], category: 'weight', weight: 10, direction: 'higher', unit: '%', entity: '站点',
    definition: '排班产能对需求人数的满足程度。', formula: '排班产能 ÷ 需求人数', granularity: '站点 · 时段', timeScope: '考核周期', scope: '全部在营站点（新开站 14 天内不计分）',
    template: 'piecewise_linear', templateParams: '正向；锚点 85%→0，95%→80，100%→100',
    anchors: [{ value: 85, score: 0, label: '85%' }, { value: 95, score: 80, label: '95%' }, { value: 100, score: 100, label: '100%' }],
    measures: ['m_shift_capacity', 'm_demand_riders'],
    source: { block: 'blocks[66]', section: '4.10', text: '排班产能满足率=排班产能/需求人数……' }, confidence: 0.71, status: 'pending', issues: [6],
  },
  {
    id: 'shift_attendance', name: '排班出勤准确率', aliases: [], category: 'weight', weight: 10, direction: 'higher', unit: '%', entity: '站点',
    definition: '排班骑手按排班实际出勤的比例。', formula: '按班出勤人次 ÷ 排班人次', granularity: '站点 · 日', timeScope: '考核周期', scope: '全部在营站点（新开站 14 天内不计分）',
    template: 'piecewise_linear', templateParams: '正向；4 档锚点，最高 120',
    anchors: [{ value: 80, score: 0, label: '80%' }, { value: 90, score: 80, label: '90%' }, { value: 95, score: 100, label: '95%' }, { value: 98, score: 120, label: '98%' }],
    measures: [], source: { block: 'blocks[69]', section: '4.11', text: '排班出勤准确率……≥98%得120分。' }, confidence: 0.94, status: 'confirmed', issues: [],
  },
  {
    id: 'rider_retention', name: '骑手留存率', aliases: [], category: 'weight', weight: 10, direction: 'higher', unit: '%', entity: '站点',
    definition: '上月在岗骑手本月仍在岗的比例。', formula: '本月在岗的上月骑手数 ÷ 上月在岗骑手数', granularity: '站点 · 月', timeScope: '自然月', scope: '全部在营站点',
    template: 'piecewise_linear', templateParams: '正向；锚点 60%→0，75%→80，85%→100',
    anchors: [{ value: 60, score: 0, label: '60%' }, { value: 75, score: 80, label: '75%' }, { value: 85, score: 100, label: '85%' }],
    measures: [], source: { block: 'blocks[72]', section: '4.13', text: '骑手留存率……' }, confidence: 0.92, status: 'confirmed', issues: [],
  },
  {
    id: 'new_rider_first_week', name: '新骑手首周完单率', aliases: [], category: 'weight', weight: 10, direction: 'higher', unit: '%', entity: '站点',
    definition: '入职首周完成至少 1 单的新骑手比例。', formula: '首周有完单的新骑手数 ÷ 新入职骑手数', granularity: '站点 · 考核周期', timeScope: '考核周期', scope: '全部在营站点',
    template: 'piecewise_linear', templateParams: '正向；锚点 50%→0，70%→80，80%→100',
    anchors: [{ value: 50, score: 0, label: '50%' }, { value: 70, score: 80, label: '70%' }, { value: 80, score: 100, label: '80%' }],
    measures: [], source: { block: 'blocks[75]', section: '4.14', text: '新骑手首周完单率……' }, confidence: 0.95, status: 'confirmed', issues: [],
  },
  {
    id: 'behavior_abnormal', name: '骑手行为异常率', aliases: ['行为类客诉率'], category: 'adjust', scoreRange: [-5, 5], direction: 'lower', unit: '‱', entity: '站点',
    definition: '行为类客诉对应骑手数占在岗骑手数的比例。', formula: '行为异常骑手数 ÷ 在岗骑手数', granularity: '站点 · 考核周期', timeScope: '考核周期', scope: '全部在营站点',
    template: 'range_to_adjust', templateParams: '负向；锚点 3‱→+5，8‱→0，15‱→-5',
    measures: ['m_abnormal_riders'], source: { block: 'blocks[78]', section: '4.12', text: '行为类客诉率=行为类客诉骑手数/在岗骑手数……' }, confidence: 0.66, status: 'pending', issues: [4],
  },
  {
    id: 'all_distance_minutes', name: '全距离段单均配送时长', aliases: [], category: 'adjust', scoreRange: [-3, 3], direction: 'lower', unit: '分钟', entity: '站点',
    definition: '全部已送达订单的平均配送时长。', formula: '配送时长合计 ÷ 已送达订单数', granularity: '站点 · 考核周期', timeScope: '考核周期', scope: '全部在营站点',
    template: 'range_to_adjust', templateParams: '负向；锚点 目标×0.95→+3，目标→0，目标×1.1→-3',
    measures: ['m_delivery_minutes'], source: { block: 'blocks[80]', section: '4.15', text: '全距离段单均配送时长……' }, confidence: 0.91, status: 'confirmed', issues: [],
  },
  {
    id: 'safety', name: '安全管理', aliases: [], category: 'adjust', scoreRange: [-5, 5], direction: 'none', unit: '分', entity: '站点',
    definition: '安全培训、头盔佩戴、事故、整改 4 个子项按规则加减分。', formula: '规则表合计', granularity: '站点 · 考核周期', timeScope: '考核周期', scope: '全部在营站点',
    template: 'rule_table', templateParams: '4 条规则；达成挑战值 +1，环比改善 10% +1；总上下限 ±5',
    measures: [], source: { block: 'blocks[58]', section: '4.8', text: '各子项达成挑战值加1分；较上月改善10%加1分……合计不超过5分。' }, confidence: 0.74, status: 'pending', issues: [7],
  },
  {
    id: 'delivery_cancel_share', name: '配送原因取消订单占比', aliases: [], category: 'adjust', scoreRange: [-10, 0], direction: 'lower', unit: '%', entity: '站点',
    definition: '每日配送原因取消订单占推配送订单的比例，按日判定超标。', formula: '配送原因取消订单数 ÷ 推配送订单数（日）', granularity: '站点 · 日', timeScope: '考核周期', scope: '全部在营站点',
    template: 'daily_breach_penalty', templateParams: '阈值 0.5%；每超标 1 天 -2；月上限 -10',
    measures: ['m_cancel_orders', 'm_push_orders'], source: { block: 'blocks[83]', section: '4.16', text: '配送原因取消订单占比日超0.5%的，每天扣2分，最多扣10分。' }, confidence: 0.96, status: 'confirmed', issues: [],
  },
  {
    id: 'payroll_ticket', name: '薪资工单无效关单', aliases: [], category: 'adjust', scoreRange: [-5, 0], direction: 'lower', unit: '次', entity: '站点',
    definition: '骑手薪资工单被无效关闭的次数。', formula: '无效关单次数', granularity: '站点 · 考核周期', timeScope: '上月 29 日至本月 28 日', scope: '全部在营站点',
    template: 'per_event_penalty', templateParams: '每次 -1；上限 -5',
    measures: [], source: { block: 'blocks[96]', section: '4.17', text: '薪资工单无效关单每次扣1分……考核周期为上月29日至本月28日。' }, confidence: 0.55, status: 'pending', issues: [8],
  },
  {
    id: 'prep_station_promo', name: '筹建站地推', aliases: [], category: 'adjust', scoreRange: [0, 2], direction: 'higher', unit: '单', entity: '站点',
    definition: '筹建站地推带来的首单数量。', formula: '地推首单数', granularity: '站点 · 考核周期', timeScope: '考核周期', scope: '筹建期站点',
    template: 'volume_incentive', templateParams: '每 30 单 +0.1；上限 2 分',
    measures: [], source: { block: 'blocks[86]', section: '4.9', text: '筹建站地推每30单加0.1分，最多加2分。' }, confidence: 0.95, status: 'confirmed', issues: [],
  },
  {
    id: 'fake_orders', name: '配送刷单量', aliases: [], category: 'grade', direction: 'lower', unit: '单', entity: '站点',
    definition: '经核实的配送刷单数量。', formula: '刷单订单数', granularity: '站点 · 考核周期', timeScope: '考核周期', scope: '全部在营站点',
    template: 'grade_adjust', templateParams: '50–100 单降 1 级；≥100 单降至极差；已为极差时扣罚系数 ×1.5',
    measures: [], source: { block: 'blocks[90]', section: '5.3', text: '配送刷单量50-100单降一级，100单及以上直接降为极差。' }, confidence: 0.93, status: 'confirmed', issues: [],
  },
  {
    id: 'major_accident', name: '重大安全事故', aliases: [], category: 'grade', direction: 'lower', unit: '起', entity: '站点',
    definition: '经认定的重大安全事故起数。', formula: '事故起数', granularity: '站点 · 考核周期', timeScope: '考核周期', scope: '全部在营站点',
    template: 'grade_adjust', templateParams: '≥1 起降 1 级', measures: [], source: { block: 'blocks[91]', section: '5.4', text: '发生重大安全事故的，评级下调一级。' }, confidence: 0.88, status: 'confirmed', issues: [],
  },
]

/** Scenario overrides: condition → layer → change → priority. */
export const OVERRIDES: readonly OverrideRule[] = [
  { id: 'ov_new_station_exempt', name: '新开站免考', condition: '首日单量 > 50 起 14 天内', layer: '计分', change: '排班产能满足率、排班出勤准确率不计分', priority: 10 },
  { id: 'ov_new_station_no_penalty', name: '新开站免罚', condition: '开业 15 天内', layer: '奖惩', change: '合格线以下不扣罚', priority: 10 },
  { id: 'ov_weight_shift', name: '权重迁移', condition: '无核心运力目标', layer: '汇总', change: 'A 类两项权重转入排班两项，各 5', priority: 20 },
  { id: 'ov_must_day', name: '必达日', condition: '指定日期', layer: '指标', change: '当日分子、分母 × n（2–5）', priority: 30 },
  { id: 'ov_bad_weather', name: '恶劣天气', condition: '比较恶劣天气日', layer: '目标、汇总', change: '目标值按分级调整，得分按单量加权融合', priority: 40 },
  { id: 'ov_special_day', name: '特殊日', condition: '极端天气且城市准时率 ≤ 90%', layer: '计分、评级、奖惩', change: '换用特殊日计分方式与强排', priority: 50 },
  { id: 'ov_worst_share', name: '极差占比豁免', condition: '分组内极差站占比 > 20%', layer: '评级', change: '按三项核心指标得分强排，前段改评为合格', priority: 60 },
]

/** The eight issues machine validation raises on this scheme (design doc §6.1). */
export const ISSUES: readonly ValidationIssue[] = [
  {
    id: 1, kind: '方向冲突', severity: 'error', location: '3.1 与 4.3', metricId: 'short_delivery_minutes', status: 'open',
    problem: '2.1km 以内单均配送时长被列为正向指标，但阈值（目标值 × 1.15 得 0 分）表明越低越好',
    original: '3.1 正向指标：配送准时率、2.1km以内单均配送时长……\n4.3 单均配送时长≥目标值×1.15得0分，=目标值得80分。',
    draft: '方向：正向（取自 3.1）', suggestion: '方向改为负向，锚点按 4.3 保持不变',
  },
  {
    id: 2, kind: '规则冲突', severity: 'error', location: '3.1 与 4.6', metricId: 'a_rider_order_share', status: 'open',
    problem: 'A 类骑手完单占比：3.1 按 0/80/100 分段，4.6 按达成率 × 100',
    original: '3.1 A类骑手完单占比按0/80/100三档计分。\n4.6 A类骑手完单占比得分=实际值/目标值×100，最高100分。',
    draft: '模板：ratio_to_target（取自 4.6）', suggestion: '以 4.6 正文为准，或向方案发布方确认',
  },
  {
    id: 3, kind: '公式错误', severity: 'error', location: '附则 4', status: 'open',
    problem: '负向公式写“下限 120”；且达到目标时得 0 分，与正向公式不对称',
    original: '负向指标得分=(目标值-实际值)/目标值×100+100，下限120。',
    draft: '未采用（依赖 4.x 各项锚点）', suggestion: '确认“下限 120”应为“上限 120”，并补充达标得分',
  },
  {
    id: 4, kind: '命名不一致', severity: 'warning', location: '考核表与 4.12', metricId: 'behavior_abnormal', status: 'open',
    problem: '表中为“骑手行为异常率”，正文定义为“行为类客诉率”',
    original: '考核表：骑手行为异常率\n4.12 行为类客诉率=行为类客诉骑手数/在岗骑手数',
    draft: '名称：骑手行为异常率；别名：行为类客诉率', suggestion: '确认两者为同一指标后合并',
  },
  {
    id: 5, kind: '术语未定义', severity: 'warning', location: '5.2', status: 'open',
    problem: '“合格线”未定义；强排范围是难度等级还是排名区域，前后不一致',
    original: '5.2 合格线以下站点按难度等级强排……\n5.2.3 按排名区域强排，前30%评为良好。',
    draft: '强排分组：难度等级（置信度 0.48）', suggestion: '补充“合格线”取值，并指定强排分组维度',
  },
  {
    id: 6, kind: '定义缺失', severity: 'warning', location: '4.10', metricId: 'shift_capacity_rate', status: 'open',
    problem: '“需求人数”未直接定义，只能推断为需求单量 ÷ 站点人效',
    original: '排班产能满足率=排班产能/需求人数。',
    draft: '需求人数 = 需求单量 ÷ 站点人效（推断）', suggestion: '确认推断口径，或补充需求人数下发表',
  },
  {
    id: 7, kind: '上限冲突', severity: 'warning', location: '4.8', metricId: 'safety', status: 'open',
    problem: '达成挑战值与改善 10% 若可叠加加分，4 项合计可超过 +5',
    original: '各子项达成挑战值加1分；较上月改善10%加1分……合计不超过5分。',
    draft: '可叠加：是；总上限 +5', suggestion: '确认是否叠加；总上限按 +5 截断',
  },
  {
    id: 8, kind: '结构异常', severity: 'warning', location: '4.17', metricId: 'payroll_ticket', status: 'open',
    problem: '位于落款之后；考核周期为上月 29 日至本月 28 日，与方案周期不同',
    original: '（落款之后）4.17 薪资工单无效关单每次扣1分……考核周期为上月29日至本月28日。',
    draft: '时间口径：2026-09-29 至 2026-10-28', suggestion: '确认该条款是否有效，以及是否使用独立周期',
  },
]

/** Import pipeline outcome for this scheme. */
export const IMPORT_SUMMARY = {
  file: SCHEME.file,
  version: SCHEME.versionLabel,
  blocks: 112,
  steps: [
    { key: 'parse', name: '解析', state: 'done', detail: '112 个块，保留位置' },
    { key: 'extract', name: '抽取', state: 'done', detail: '17 个考核项，平均置信度 0.84' },
    { key: 'validate', name: '机器校验', state: 'warning', detail: '8 个疑点（3 个错误）' },
    { key: 'confirm', name: '人工确认', state: 'pending', detail: '待确认 13 项' },
    { key: 'commit', name: '入库', state: 'blocked', detail: '确认后写入当前版本' },
  ],
  counts: { items: 17, weight: 9, adjust: 6, grade: 2, measures: 10, templates: 8, overrides: 7, tests: 31, testsPassed: 29, lowConfidence: 5, unmodeled: 0 },
  checks: [
    { name: '公式可解析、引用存在、无循环依赖', state: 'pass' },
    { name: '单位和量纲一致', state: 'pass' },
    { name: '权重合计、分值区间与汇总规则一致', state: 'pass', detail: '9 个权重项合计 100' },
    { name: '计分锚点单调，方向与阈值一致', state: 'fail', detail: '1 项方向冲突' },
    { name: '同名同义指标口径不冲突', state: 'fail', detail: '1 项规则冲突、1 项命名不一致' },
    { name: '覆盖规则之间没有冲突', state: 'pass' },
    { name: '原文举例测试用例全部通过', state: 'fail', detail: '31 个用例通过 29 个' },
  ],
} as const

/** Change log of the current version, newest first. */
export const CHANGE_LOG: readonly ChangeLogEntry[] = [
  { seq: 42, time: '2026-10-13 10:58', target: '推配送订单数', field: '过滤条件', before: '订单状态 ≠ 取消', after: '订单状态 ≠ 取消 且 配送方式 = 平台配送', reason: '自提单不计入推配送', origin: '对话 · 10 月上旬准时率分析' },
  { seq: 41, time: '2026-10-13 09:47', target: '骑手行为异常率', field: '别名', before: '—', after: '行为类客诉率', reason: '确认疑点 #4 为同一指标', origin: '指标库 · 人工确认' },
  { seq: 40, time: '2026-10-13 09:40', target: '配送准时率', field: '状态', before: '待确认', after: '已确认', reason: '原文举例测试 3/3 通过', origin: '指标库 · 人工确认' },
  { seq: 39, time: '2026-10-13 09:12', target: '方案版本', field: '导入', before: '—', after: '广州合作商站点考核 2026-10', reason: '月度方案导入', origin: '对话 · 导入 10 月考核方案' },
]

/** Version diff: 2026-09 → 2026-10. */
export const VERSION_DIFF = {
  from: '广州合作商站点考核 2026-09',
  to: '广州合作商站点考核 2026-10',
  changes: [
    { type: '指标增删', target: '新骑手首周完单率', before: '—', after: '新增权重项，权重 10' },
    { type: '指标增删', target: '站点投诉率', before: '权重项，权重 10', after: '删除' },
    { type: '阈值变化', target: '配送准时率', before: '0 分档 87%；100 分档 95.5%', after: '0 分档 88%；100 分档 96.04%' },
    { type: '权重变化', target: '2.1km 以内单均配送时长', before: '10', after: '15' },
    { type: '权重变化', target: '骑手留存率', before: '15', after: '10' },
    { type: '计分规则变化', target: 'A 类骑手完单占比', before: 'piecewise_linear 0/80/100', after: 'ratio_to_target（达成率 × 100）' },
    { type: '覆盖规则变化', target: '新城名单', before: '番禺、花都、南沙', after: '番禺、花都、南沙、增城、从化' },
    { type: '评级与奖惩变化', target: '极差门槛', before: '60 分', after: '62 分' },
  ],
} as const
