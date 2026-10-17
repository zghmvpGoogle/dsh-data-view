/**
 * Mock tool outcomes: for each data-analysis tool, the compact value the model
 * reads and the presentation metadata the Web Client renders.
 */
import {
  BATCH, CITY, CITY_TRACE, DAILY, HEALTH, LOW_COUNT_TRACE, LOW_STATIONS, SCORE_BUCKETS, STATIONS, WORST_BREAKDOWN,
  stationTrace, tagged, type TraceRecord,
} from './analysis.ts'
import { CHANGE_LOG, IMPORT_SUMMARY, ISSUES, MEASURES, METRICS, SCHEME, VERSION_DIFF } from './scheme.ts'
import type { CellValue, DiffMeta, DsaMeta, ExportMeta, HealthMeta, ImportMeta, RenderMeta, StepMeta } from './views.ts'

/** One tool outcome: model-facing value plus UI metadata. */
export interface ToolOutcome {
  /** Compact JSON the model reads. */
  readonly value: Readonly<Record<string, unknown>>
  /** Presentation metadata for the Web card. */
  readonly meta: DsaMeta
}

const pct = (value: number): string => `${value.toFixed(2)}%`
const int = (value: number): string => value.toLocaleString('en-US')

/** Traces for every station under 80 points, both rate and score. */
function lowStationTraces(): Record<string, TraceRecord> {
  const traces: Record<string, TraceRecord> = {}
  for (const station of LOW_STATIONS) {
    const rate = stationTrace(station, 'rate')
    const score = stationTrace(station, 'score')
    traces[rate.id] = rate
    traces[score.id] = score
  }
  return traces
}

/** `scheme_import` outcome. */
export function schemeImport(): ToolOutcome {
  const meta: ImportMeta = {
    kind: 'dsa/import',
    file: IMPORT_SUMMARY.file,
    version: IMPORT_SUMMARY.version,
    blocks: IMPORT_SUMMARY.blocks,
    steps: IMPORT_SUMMARY.steps,
    counts: IMPORT_SUMMARY.counts,
    checks: IMPORT_SUMMARY.checks,
    issues: ISSUES.map(issue => ({ id: issue.id, kind: issue.kind, severity: issue.severity, location: issue.location, problem: issue.problem })),
    items: METRICS.map(metric => ({
      name: metric.name,
      category: metric.category,
      ...metric.weight !== undefined ? { weight: metric.weight } : {},
      template: metric.template,
      confidence: metric.confidence,
      status: metric.status,
    })),
  }
  return {
    value: {
      version: SCHEME.versionLabel,
      items: 17,
      weightSum: 100,
      validation: { errors: 3, warnings: 5, testsPassed: '29/31' },
      pendingConfirmation: 13,
      committed: false,
      issues: ISSUES.map(issue => `#${issue.id} ${issue.kind}（${issue.location}）：${issue.problem}`),
    },
    meta,
  }
}

/** September piecewise anchors: 87%→0, 94%→80, 95.5%→100. */
function septemberScore(rate: number): number {
  if (rate <= 87) return 0
  if (rate <= 94) return Math.round((rate - 87) / 7 * 800) / 10
  if (rate < 95.5) return Math.round((80 + (rate - 94) / 1.5 * 20) * 10) / 10
  return 100
}

/** `scheme_diff` outcome: 2026-09 → 2026-10 with impact assessment. */
export function schemeDiff(): ToolOutcome {
  const payoutTrace: TraceRecord = {
    id: 'trc_diff_payout',
    title: '奖惩金额变化（9 月口径 → 10 月口径）',
    path: '计分计算',
    tag: 'computed',
    result: '−¥184,300',
    formula: 'Σ 奖惩金额(10 月口径) − Σ 奖惩金额(9 月口径)',
    metric: '奖惩汇总',
    version: `${VERSION_DIFF.from} → ${VERSION_DIFF.to}`,
    template: 'payout_rule',
    params: [{ label: '奖金包', value: '按站点单量 × 等级倍数（payout_rule）' }, { label: '数据批次', value: BATCH.id }],
    intermediates: [
      { label: 'Σ 奖惩（9 月口径）', value: '¥2,946,800' },
      { label: 'Σ 奖惩（10 月口径）', value: '¥2,762,500' },
      { label: '差额', value: '−¥184,300' },
    ],
    sql: [
      'SELECT sum(p10.amount) - sum(p09.amount) AS payout_delta',
      'FROM   dsa_meta.result_rows p10',
      'JOIN   dsa_meta.result_rows p09 USING (station_code)',
      "WHERE  p10.result_id = 'res_payout_202610' AND p09.result_id = 'res_payout_202609';",
    ].join('\n'),
    batch: BATCH.id,
    changeLogSeq: SCHEME.changeLogHead,
    source: { block: 'blocks[101]', section: '6.2', text: '奖金包=站点单量×单价×等级倍数；极差站点按扣款档位扣罚。' },
    elapsedMs: 5120,
    computedAt: '2026-10-13 11:20',
  }
  const meta: DiffMeta = {
    kind: 'dsa/diff',
    traces: { [payoutTrace.id]: payoutTrace },
    from: VERSION_DIFF.from,
    to: VERSION_DIFF.to,
    changes: VERSION_DIFF.changes,
    impact: {
      objects: CITY.stations,
      gradeDown: 22,
      gradeUp: 9,
      payoutDelta: tagged(-184300, 'computed', '−¥184,300', 'trc_diff_payout'),
      movement: [
        { label: '降 2 级', count: 3, highlight: true },
        { label: '降 1 级', count: 19, highlight: true },
        { label: '不变', count: 155, highlight: false },
        { label: '升 1 级', count: 9, highlight: false },
      ],
      examples: [
        { name: STATIONS[0]?.name ?? '', before: '合格', after: '极差', reason: `0 分档上调至 88%，准时率得分 ${septemberScore(STATIONS[0]?.rate ?? 0).toFixed(1)} → ${(STATIONS[0]?.score ?? 0).toFixed(1)}` },
        { name: STATIONS[1]?.name ?? '', before: '合格', after: '较差', reason: '0 分档上调；2.1km 时长权重提高' },
        { name: STATIONS[5]?.name ?? '', before: '良好', after: '合格', reason: '100 分档上调至 96.04%' },
        { name: '天河岗顶站', before: '合格', after: '良好', reason: '新增“新骑手首周完单率”得分 100' },
      ],
    },
  }
  return {
    value: { from: meta.from, to: meta.to, changes: meta.changes.length, gradeDown: 22, gradeUp: 9, payoutDelta: -184300, resultId: 'res_diff_0910' },
    meta,
  }
}

/** `data_profile` outcome: batch identification plus health check. */
export function dataProfile(): ToolOutcome {
  const meta: HealthMeta = {
    kind: 'dsa/health',
    batch: BATCH.id,
    fingerprint: BATCH.fingerprint,
    coverage: BATCH.coverage,
    tables: BATCH.tables,
    checks: HEALTH.checks,
  }
  return {
    value: { batch: BATCH.id, coverage: BATCH.coverage, warnings: HEALTH.checks.filter(check => check.state !== 'pass').map(check => `${check.name}：${check.detail}`) },
    meta,
  }
}

/** `metric_search` outcome. */
export function metricSearch(query: string): ToolOutcome {
  const matches = METRICS.filter(metric => metric.name.includes(query) || metric.aliases.some(alias => alias.includes(query)))
  const rows = (matches.length > 0 ? matches : METRICS.slice(0, 3)).map(metric => ({
    name: metric.name,
    category: metric.category === 'weight' ? `权重项 · ${metric.weight ?? 0}` : metric.category === 'adjust' ? '调分项' : '调级项',
    status: { status: metric.status === 'confirmed' ? 'ok' : metric.status === 'conflict' ? 'danger' : 'warning', text: statusText(metric.status) } as CellValue,
  }))
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'metric_search', status: 'ok', summary: `“${query}” · ${rows.length} 个指标`,
    facts: [],
    preview: { columns: [{ key: 'name', label: '指标' }, { key: 'category', label: '类别' }, { key: 'status', label: '状态' }], rows, totalRows: rows.length },
    traces: {},
  }
  return { value: { matches: rows.map(row => row.name) }, meta }
}

function statusText(status: string): string {
  return status === 'confirmed' ? '已确认' : status === 'conflict' ? '有冲突' : status === 'unmodeled' ? '未建模' : '待确认'
}

/** `metric_get` outcome. */
export function metricGet(name: string): ToolOutcome {
  const metric = METRICS.find(item => item.name === name || item.id === name || item.aliases.includes(name)) ?? METRICS[0]
  if (metric === undefined) throw new Error('metric library is empty')
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'metric_get', status: metric.status === 'confirmed' ? 'ok' : 'warning',
    summary: `${metric.name} · ${statusText(metric.status)}`,
    facts: [
      { label: '业务定义', value: metric.definition },
      { label: '公式', value: metric.formula },
      { label: '统计粒度', value: metric.granularity },
      { label: '时间口径', value: metric.timeScope },
      { label: '考核范围', value: metric.scope },
      { label: '计分模板', value: `${metric.template} · ${metric.templateParams}` },
      { label: '出处', value: `${metric.source.block} · ${metric.source.section}` },
      { label: '方案版本', value: SCHEME.versionLabel },
    ],
    traces: {},
  }
  return { value: { id: metric.id, name: metric.name, formula: metric.formula, template: metric.template, params: metric.templateParams, status: metric.status, source: metric.source.block }, meta }
}

/** `metric_lineage` outcome rendered as a step with a graph-ready preview. */
export function metricLineage(name: string): ToolOutcome {
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'metric_lineage', status: 'ok', summary: `${name} · 2 个度量 · 1 张表`,
    facts: [
      { label: '上游表', value: 'biz.orders' },
      { label: '度量', value: '准时送达订单数、推配送订单数' },
      { label: '下游', value: '配送准时率得分 → 汇总总分 → 评级 → 奖惩' },
    ],
    traces: {},
  }
  return { value: { metric: name, measures: ['准时送达订单数', '推配送订单数'], tables: ['biz.orders'] }, meta }
}

/** `catalog_describe` outcome. */
export function catalogDescribe(table: string): ToolOutcome {
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'catalog_describe', status: 'ok', summary: `${table} · 8,412,330 行（估算）`,
    facts: [{ label: '主键', value: 'order_id' }, { label: '注释', value: '订单明细（每日 06:00 入库）' }],
    preview: {
      columns: [{ key: 'field', label: '字段' }, { key: 'type', label: '类型' }, { key: 'sample', label: '样例 / 分布' }],
      rows: [
        { field: 'order_id', type: 'bigint', sample: '1027734410…' },
        { field: 'station_code', type: 'text', sample: 'GZ-1001 … GZ-1186（186 个）' },
        { field: 'status', type: 'text', sample: 'delivered 97.1% · cancelled 2.6% · other 0.3%' },
        { field: 'dispatch_type', type: 'text', sample: 'platform 98.4% · self_pickup 1.6%' },
        { field: 'promised_at', type: 'timestamptz', sample: '2026-10-12 18:42:00+08' },
        { field: 'delivered_at', type: 'timestamptz', sample: '2026-10-12 18:39:51+08（空值 2.9%）' },
        { field: 'nav_distance_m', type: 'integer', sample: 'p50 1,840 · p90 3,920' },
      ],
      totalRows: 23,
    },
    traces: {},
  }
  return { value: { table, columns: 23, estimatedRows: 8412330 }, meta }
}

/** `mapping_propose` outcome: field mappings waiting for confirmation. */
export function mappingPropose(): ToolOutcome {
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'mapping_propose', status: 'assumption', summary: '2 个字段映射待确认',
    facts: [],
    preview: {
      columns: [{ key: 'measure', label: '度量' }, { key: 'mapping', label: '映射（假设）' }, { key: 'evidence', label: '依据' }],
      rows: [
        { measure: '推配送订单数', mapping: 'orders 中 status ≠ cancelled 且 dispatch_type = platform 的记录数', evidence: '注释“订单状态”；自提单 1.6%' },
        { measure: '准时送达订单数', mapping: '上述记录中 delivered_at ≤ promised_at 的记录数', evidence: '字段名与样例时间' },
      ],
      totalRows: 2,
    },
    traces: {},
  }
  return {
    value: {
      proposals: [
        { measure: '推配送订单数', mapping: "orders WHERE status <> 'cancelled' AND dispatch_type = 'platform'", confirmed: false },
        { measure: '准时送达订单数', mapping: 'delivered_at <= promised_at', confirmed: false },
      ],
    },
    meta,
  }
}

/** `metric_compute` outcome for the on-time rate. */
export function metricCompute(): ToolOutcome {
  const worst = STATIONS[0]
  const traces: Record<string, TraceRecord> = { [CITY_TRACE.id]: CITY_TRACE }
  const rows = STATIONS.slice(0, 5).map(station => {
    const trace = stationTrace(station, 'rate')
    traces[trace.id] = trace
    return { name: station.name, push: tagged(station.pushOrders, 'computed', int(station.pushOrders), trace.id), rate: tagged(station.rate, 'computed', pct(station.rate), trace.id) }
  })
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'metric_compute', status: 'ok', summary: `配送准时率 · ${CITY.stations} 个站点 · res_ontime_1012`,
    facts: [
      { label: '城市准时率', value: tagged(CITY.rate, 'computed', pct(CITY.rate), CITY_TRACE.id) },
      { label: '中位数', value: tagged(CITY.median, 'computed', pct(CITY.median)) },
      { label: '最低', value: tagged(CITY.min, 'computed', `${pct(CITY.min)}（${worst?.name ?? ''}）`) },
      { label: '数据批次', value: BATCH.id },
      { label: '耗时', value: '2.9 秒（EXPLAIN 预估 1.1M 代价，未超阈值）' },
    ],
    preview: { columns: [{ key: 'name', label: '站点' }, { key: 'push', label: '推配送订单', align: 'end' }, { key: 'rate', label: '准时率', align: 'end' }], rows, totalRows: CITY.stations },
    code: { language: 'sql', text: CITY_TRACE.sql },
    traces,
  }
  return {
    value: { resultId: 'res_ontime_1012', rows: CITY.stations, cityRate: CITY.rate, median: CITY.median, min: CITY.min, trace: CITY_TRACE.id, label: 'computed' },
    meta,
  }
}

/** `score_compute` outcome for the on-time score. */
export function scoreCompute(): ToolOutcome {
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'score_compute', status: 'ok', summary: `piecewise_linear · ${CITY.lowCount} 个站点低于 80 分`,
    facts: [
      { label: '模板', value: 'piecewise_linear · 88%→0 · 94%→80 · 96.04%→100' },
      { label: '参与计分', value: tagged(CITY.stations, 'computed', `${CITY.stations} 个站点`) },
      { label: '低于 80 分', value: tagged(CITY.lowCount, 'computed', `${CITY.lowCount} 个`, LOW_COUNT_TRACE.id) },
      { label: '原文测试用例', value: '3 / 3 通过（blocks[47] 举例）' },
      { label: '覆盖规则', value: '未命中（无新开站，非必达日）' },
    ],
    traces: { [LOW_COUNT_TRACE.id]: LOW_COUNT_TRACE },
  }
  return { value: { resultId: 'res_ontime_score_1012', scored: CITY.stations, below80: CITY.lowCount, belowC: CITY.lowC, trace: LOW_COUNT_TRACE.id }, meta }
}

/** `sql_query` outcome: an exploratory read-only query labelled temporary. */
export function sqlQuery(sql: string): ToolOutcome {
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'sql_query', status: 'warning', summary: '临时口径 · 12 行',
    facts: [{ label: '结果标签', value: '临时口径（自由查询，未经指标库）' }],
    preview: {
      columns: [{ key: 'day', label: '日期' }, { key: 'city', label: '城市准时率', align: 'end' }, { key: 'low', label: '低分组准时率', align: 'end' }],
      rows: DAILY.days.map((day, index) => ({
        day,
        city: tagged(DAILY.city[index] ?? 0, 'temporary', pct(DAILY.city[index] ?? 0)),
        low: tagged(DAILY.low[index] ?? 0, 'temporary', pct(DAILY.low[index] ?? 0)),
      })),
      totalRows: 12,
    },
    code: { language: 'sql', text: sql },
    traces: {},
  }
  return { value: { rows: 12, label: 'temporary', columns: ['day', 'city', 'low'] }, meta }
}

/** `metric_update` outcome: the change-log entry written. */
export function metricUpdate(): ToolOutcome {
  const entry = CHANGE_LOG[0]
  if (entry === undefined) throw new Error('change log is empty')
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'metric_update', status: 'ok', summary: `${entry.target} · ${entry.field} · 日志 #${entry.seq}`,
    facts: [
      { label: '修改前', value: entry.before },
      { label: '修改后', value: entry.after },
      { label: '原因', value: entry.reason },
    ],
    traces: {},
  }
  return { value: { changeLog: entry.seq, target: entry.target }, meta }
}

/** `export_excel` outcome. */
export function exportExcel(): ToolOutcome {
  const fileName = '广州-配送准时率-2026-10-01至12.xlsx'
  const meta: ExportMeta = {
    kind: 'dsa/export',
    path: `~/dsa-exports/${fileName}`,
    fileName,
    sizeKb: 86,
    sheets: [{ name: '站点明细', rows: CITY.stations }, { name: '低于80分', rows: CITY.lowCount }, { name: '口径说明', rows: 14 }],
  }
  return { value: { path: meta.path, sheets: meta.sheets.map(sheet => sheet.name) }, meta }
}

/** `render` outcome: the four-part reply for the October on-time analysis. */
export function renderOntimeReply(): ToolOutcome {
  const traces: Record<string, TraceRecord> = { ...lowStationTraces(), [LOW_COUNT_TRACE.id]: LOW_COUNT_TRACE, [CITY_TRACE.id]: CITY_TRACE }
  const worst = STATIONS[0]
  if (worst === undefined) throw new Error('no stations')
  const rows = LOW_STATIONS.map(station => ({
    name: station.name,
    difficulty: station.difficulty,
    partner: station.partner,
    push: tagged(station.pushOrders, 'computed', int(station.pushOrders), `trc_${station.code}_rate`),
    rate: tagged(station.rate, 'computed', pct(station.rate), `trc_${station.code}_rate`),
    score: tagged(station.score, 'computed', station.score.toFixed(1), `trc_${station.code}_score`),
    delta: tagged(station.rate - station.prevRate, 'temporary', `${(station.rate - station.prevRate).toFixed(2)}`),
    slot: station.lateSlot,
  }))
  const worstOntime = worst.ontimeOrders
  const meta: RenderMeta = {
    kind: 'dsa/render',
    scheme: SCHEME.versionLabel,
    batch: BATCH.id,
    conclusion: {
      text: '10-01 至 10-12，{low} 个站点配送准时率得分低于 {threshold} 分，其中 {lowC} 个是 C 级难度站点；全市准时率 {city}，低分站点在 10-03 至 10-06 晚高峰集中超时。',
      numbers: {
        low: tagged(CITY.lowCount, 'computed', String(CITY.lowCount), LOW_COUNT_TRACE.id),
        threshold: tagged(80, 'quoted', '80'),
        lowC: tagged(CITY.lowC, 'computed', String(CITY.lowC), LOW_COUNT_TRACE.id),
        city: tagged(CITY.rate, 'computed', pct(CITY.rate), CITY_TRACE.id),
      },
    },
    evidence: [
      {
        type: 'table', title: '得分低于 80 分的站点', resultId: 'res_ontime_score_1012', totalRows: rows.length,
        columns: [
          { key: 'name', label: '站点' }, { key: 'difficulty', label: '难度' }, { key: 'partner', label: '合作商' },
          { key: 'push', label: '推配送订单', align: 'end' }, { key: 'rate', label: '准时率', align: 'end' },
          { key: 'score', label: '得分', align: 'end' }, { key: 'delta', label: '较 9 月同期', align: 'end', unit: 'pp' }, { key: 'slot', label: '主要超时时段' },
        ],
        rows,
        note: '“较 9 月同期”来自自由查询，口径未入库',
      },
      {
        type: 'trend', title: '每日配送准时率', unit: '%', x: DAILY.days,
        series: [
          { name: '全市', values: DAILY.city, tag: 'computed', trace: CITY_TRACE.id },
          { name: '低分组（23 站）', values: DAILY.low, tag: 'computed' },
        ],
        band: { from: '10-03', to: '10-06', label: '国庆返程' },
        reference: { value: 94, label: '80 分线 94%' },
      },
      {
        type: 'distribution', title: '全部站点得分分布', unit: '个站点', tag: 'computed', trace: LOW_COUNT_TRACE.id,
        buckets: SCORE_BUCKETS.map(bucket => ({ label: bucket.label, count: bucket.count, highlight: bucket.low })),
        note: '80 分以下为低分组',
      },
      {
        type: 'tree', title: `指标拆解 · ${worst.name}`,
        root: {
          label: '配送准时率', value: tagged(worst.rate, 'computed', pct(worst.rate), `trc_${worst.code}_rate`), unit: '%',
          note: '准时送达订单数 ÷ 推配送订单数',
          children: [
            { label: '准时送达订单数', value: tagged(worstOntime, 'computed', int(worstOntime), `trc_${worst.code}_rate`) },
            {
              label: '推配送订单数', value: tagged(worst.pushOrders, 'computed', int(worst.pushOrders), `trc_${worst.code}_rate`),
              children: WORST_BREAKDOWN.map(band => ({
                label: band.label, value: tagged(band.rate, 'temporary', pct(band.rate)), note: `${int(band.orders)} 单`,
              })),
            },
          ],
        },
      },
      {
        type: 'bars', title: '准时率与 80 分线（最低 6 站）', unit: '%',
        rows: LOW_STATIONS.slice(0, 6).map(station => ({
          label: station.name,
          actual: tagged(station.rate, 'computed', pct(station.rate), `trc_${station.code}_rate`),
          target: tagged(94, 'quoted', '94.00%'),
        })),
      },
    ],
    assumptions: [
      { kind: 'mapping', text: '推配送订单数 = orders 中 status ≠ cancelled 且 dispatch_type = platform 的记录数', confirmed: false },
      { kind: 'mapping', text: '准时送达 = delivered_at ≤ promised_at', confirmed: false },
      { kind: 'scope', text: '时间口径取 10-01 至 10-12 已入库数据；考核周期尚未结束', confirmed: true },
      { kind: 'premise', text: '配送准时率用的是代确认口径：决策 ontime-fake-orders（分子再剔除未计入超时的虚假单）、denominator-exclusions（分母口径），由助手代为确认，方案发布方尚未答复', confirmed: false },
      { kind: 'change', text: '本次分析中把“推配送订单数”的过滤条件加上“配送方式 = 平台配送”（修改日志 #42）', confirmed: true },
    ],
    risks: [
      { level: 'warning', title: '结果不是月度考核结果', detail: '周期只覆盖 12/31 天，得分会随后续数据变化' },
      { level: 'warning', title: '3 个站点缺少 A 类骑手目标值', detail: '不影响本次准时率计分，但会影响总分汇总' },
      { level: 'info', title: '南沙金洲站 10-07 单量异常', detail: '当日单量为前 7 日均值的 0.31 倍，可能是数据延迟' },
    ],
    traces,
  }
  return {
    value: { rendered: ['conclusion', 'table', 'distribution', 'trend', 'tree', 'bars'], resultRefs: ['res_ontime_1012', 'res_ontime_score_1012'] },
    meta,
  }
}

/** Measures re-exported for the lineage view. */
export { MEASURES }
