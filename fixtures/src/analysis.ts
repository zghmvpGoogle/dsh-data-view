/**
 * Deterministic sample data for the October on-time-rate analysis: 186
 * stations, the data batch, the health check, and the traces behind every
 * tagged number. Generated from a fixed seed so Host tools and the Client
 * prototype always agree.
 */
import { SCHEME } from './scheme.ts'

/** Provenance tag of one displayed number (design doc §10.3). */
export type NumberTag = 'computed' | 'quoted' | 'temporary' | 'sampled' | 'inferred' | 'assumed'

/** One displayed number with its provenance and optional trace. */
export interface TaggedNumber {
  readonly v: number
  /** Display text; defaults to the formatted value. */
  readonly text?: string
  readonly tag: NumberTag
  readonly trace?: string
  /** Id of the stored engine run the trace belongs to (`dsaLibrary.trace(run, trace)`); absent for fixture traces. */
  readonly run?: string
}

/** One sample station with its period aggregates. */
export interface Station {
  readonly code: string
  readonly name: string
  readonly district: string
  readonly partner: string
  readonly difficulty: 'A' | 'B' | 'C'
  readonly newCity: boolean
  readonly pushOrders: number
  readonly ontimeOrders: number
  /** On-time rate in percent, two decimals. */
  readonly rate: number
  /** Score from the piecewise template, one decimal. */
  readonly score: number
  /** September same-period on-time rate in percent. */
  readonly prevRate: number
  /** Time slot with the most late orders. */
  readonly lateSlot: string
}

/** One intermediate value of a computation. */
export interface TraceValue {
  readonly label: string
  readonly value: string
}

/** One trace-ledger record (design doc §9.4). */
export interface TraceRecord {
  readonly id: string
  readonly title: string
  readonly path: '指标计算' | '计分计算' | '自由查询'
  readonly tag: NumberTag
  readonly result: string
  readonly formula: string
  readonly metric: string
  readonly version: string
  readonly template?: string
  readonly params: readonly TraceValue[]
  readonly intermediates: readonly TraceValue[]
  readonly sql: string
  readonly batch: string
  readonly changeLogSeq: number
  readonly source: { readonly block: string; readonly section: string; readonly text: string }
  readonly elapsedMs: number
  readonly computedAt: string
}

/** Small seeded PRNG (mulberry32) so every run produces the same stations. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const round = (value: number, digits: number): number => {
  const f = 10 ** digits
  return Math.round(value * f) / f
}

/**
 * Score one on-time rate with the October piecewise template.
 * @param rate - on-time rate in percent.
 * @returns score in [0, 100], one decimal.
 */
export function ontimeScore(rate: number): number {
  if (rate <= 88) return 0
  if (rate <= 94) return round((rate - 88) / 6 * 80, 1)
  if (rate < 96.04) return round(80 + (rate - 94) / 2.04 * 20, 1)
  return 100
}

/** Data batch the analysis binds to. */
export const BATCH = {
  id: 'B20261013-0600',
  fingerprint: 'orders:8,412,330 · rider_shift:96,214 · target_values:2,232 · max(updated_at)=2026-10-13 06:00',
  loadedAt: '2026-10-13 06:00',
  coverage: '2026-10-01 至 2026-10-12',
  tables: [
    { name: 'orders', rows: 8412330, updatedAt: '2026-10-13 06:00' },
    { name: 'rider_shift', rows: 96214, updatedAt: '2026-10-13 05:40' },
    { name: 'target_values', rows: 2232, updatedAt: '2026-10-02 18:21' },
    { name: 'complaints', rows: 3108, updatedAt: '2026-10-12 23:10' },
  ],
} as const

const DISTRICTS: readonly [string, readonly string[]][] = [
  ['天河', ['体育西', '珠江新城', '岗顶', '车陂', '龙洞', '猎德', '石牌', '棠下', '天河公园', '员村', '五山', '东圃', '科韵路', '华景', '天河北', '黄村', '长湴', '沙河']],
  ['海珠', ['江南西', '客村', '赤岗', '琶洲', '昌岗', '工业大道', '南洲', '宝岗', '滨江东', '东晓南', '新港西', '凤阳', '瑞宝', '中大']],
  ['越秀', ['北京路', '东山口', '农林下', '公园前', '淘金', '流花', '西门口', '海珠广场', '小北', '建设六马路', '中山三路', '杨箕']],
  ['荔湾', ['芳村', '上下九', '西关', '坑口', '花地湾', '中山八', '陈家祠', '东漖', '鹤洞', '如意坊']],
  ['白云', ['同和', '嘉禾望岗', '京溪', '三元里', '黄石', '江夏', '永泰', '新市', '石井', '人和', '钟落潭', '太和', '白云大道', '同德围', '棠景', '萧岗']],
  ['黄埔', ['科学城', '萝岗', '大沙地', '鱼珠', '文冲', '长岭居', '知识城', '开发区西区', '夏园', '香雪']],
  ['番禺', ['市桥', '大石', '洛溪', '南村', '钟村', '大学城', '祈福', '汉溪长隆', '石碁', '沙湾', '化龙', '番禺广场', '东环', '亚运城']],
  ['花都', ['新华', '狮岭', '花山', '炭步', '秀全', '花东', '新雅', '花城']],
  ['南沙', ['金洲', '黄阁', '蕉门', '横沥', '万顷沙', '珠江街']],
  ['增城', ['荔城', '新塘', '永宁', '朱村', '中新', '石滩', '增江']],
  ['从化', ['街口', '江埔', '太平', '温泉']],
]

const PARTNERS = ['穗捷配送', '粤通物流', '羊城快线', '南粤跑腿', '广运达', '珠江速送']
const NEW_CITY = new Set(['番禺', '花都', '南沙', '增城', '从化'])
const SLOTS = ['晚高峰', '午高峰', '夜间', '下午']

/** Stations sorted by ascending on-time score. */
export const STATIONS: readonly Station[] = (() => {
  const random = rng(20261013)
  const names: { district: string; name: string }[] = []
  for (const [district, places] of DISTRICTS) {
    for (const place of places) names.push({ district, name: `${district}${place}站` })
  }
  // 136 names from the table; extend with numbered second stations in the
  // busiest districts to reach 186.
  const busy = ['天河', '海珠', '白云', '番禺', '越秀', '黄埔']
  let extra = 0
  while (names.length < 186) {
    const district = busy[extra % busy.length] ?? '天河'
    const places = DISTRICTS.find(([d]) => d === district)?.[1] ?? []
    const lap = Math.floor(extra / busy.length)
    const place = places[lap % places.length] ?? '中心'
    names.push({ district, name: `${district}${place}${lap >= places.length ? '三' : '二'}站` })
    extra += 1
  }
  // The 23 stations under 80 points: 14 C, 6 B, 3 A (design sample).
  const lowDifficulties: ('A' | 'B' | 'C')[] = [
    'C', 'C', 'B', 'C', 'C', 'A', 'C', 'B', 'C', 'C', 'C', 'B', 'C', 'C', 'B', 'C', 'A', 'C', 'B', 'C', 'B', 'C', 'A',
  ]
  const lowRates = [89.12, 89.87, 90.46, 90.93, 91.38, 91.71, 91.95, 92.24, 92.41, 92.58, 92.77, 92.93, 93.06, 93.18, 93.29, 93.41, 93.52, 93.6, 93.68, 93.75, 93.82, 93.88, 93.94]
  const lowNameIndexes = [131, 129, 52, 118, 143, 7, 124, 66, 156, 160, 104, 88, 133, 121, 37, 150, 21, 112, 75, 127, 61, 140, 3]
  const lowSet = new Map(lowNameIndexes.map((index, rank) => [index, rank]))
  const stations: Station[] = names.map((entry, index) => {
    const rank = lowSet.get(index)
    const roll = random()
    const difficulty = rank !== undefined ? lowDifficulties[rank] ?? 'C' : roll < 0.3 ? 'A' : roll < 0.72 ? 'B' : 'C'
    const base = difficulty === 'A' ? 95.95 : difficulty === 'B' ? 95.35 : 94.8
    const target = rank !== undefined ? lowRates[rank] ?? 93 : Math.max(94.06, Math.min(97.8, base + (random() - 0.45) * 2.4))
    const pushOrders = Math.round(2800 + random() * 11200)
    const ontimeOrders = Math.round(pushOrders * target / 100)
    const rate = round(ontimeOrders / pushOrders * 100, 2)
    const prevRate = round(Math.min(98.2, rate + (rank !== undefined ? 1.1 + random() * 1.6 : (random() - 0.4) * 1.2)), 2)
    const code = `GZ-${String(1001 + index)}`
    return {
      code,
      name: entry.name,
      district: entry.district,
      partner: PARTNERS[index % PARTNERS.length] ?? '穗捷配送',
      difficulty,
      newCity: NEW_CITY.has(entry.district),
      pushOrders,
      ontimeOrders,
      rate,
      score: ontimeScore(rate),
      prevRate,
      lateSlot: rank !== undefined && rank < 15 ? (SLOTS[0] ?? '') : SLOTS[Math.floor(random() * SLOTS.length)] ?? '',
    }
  })
  return stations.sort((a, b) => a.score - b.score || a.rate - b.rate)
})()

/** Stations under 80 points. */
export const LOW_STATIONS: readonly Station[] = STATIONS.filter(station => station.score < 80)

/** City-level aggregate over all stations. */
export const CITY = (() => {
  const push = STATIONS.reduce((sum, station) => sum + station.pushOrders, 0)
  const ontime = STATIONS.reduce((sum, station) => sum + station.ontimeOrders, 0)
  const rates = STATIONS.map(station => station.rate).sort((a, b) => a - b)
  const median = ((rates[92] ?? 0) + (rates[93] ?? 0)) / 2
  return {
    pushOrders: push,
    ontimeOrders: ontime,
    rate: round(ontime / push * 100, 2),
    median: round(median, 2),
    min: rates[0] ?? 0,
    max: rates[rates.length - 1] ?? 0,
    stations: STATIONS.length,
    lowCount: LOW_STATIONS.length,
    lowC: LOW_STATIONS.filter(station => station.difficulty === 'C').length,
  }
})()

/** Daily on-time rate, city versus the under-80 group. */
export const DAILY = {
  days: ['10-01', '10-02', '10-03', '10-04', '10-05', '10-06', '10-07', '10-08', '10-09', '10-10', '10-11', '10-12'],
  city: [95.62, 95.21, 93.08, 92.41, 92.93, 93.64, 95.02, 95.81, 96.08, 95.93, 96.02, 95.71],
  low: [92.81, 92.13, 88.92, 87.63, 88.41, 90.12, 92.64, 93.38, 93.92, 93.57, 93.81, 93.22],
}

/** Score distribution buckets over all stations. */
export const SCORE_BUCKETS = (() => {
  const edges: [string, number, number][] = [['0–60', 0, 60], ['60–70', 60, 70], ['70–80', 70, 80], ['80–90', 80, 90], ['90–95', 90, 95], ['95–100', 95, 100], ['100', 100, 101]]
  return edges.map(([label, lo, hi]) => ({ label, count: STATIONS.filter(station => station.score >= lo && station.score < hi).length, low: hi <= 80 }))
})()

/** Late-order breakdown of the worst station by distance band. */
export const WORST_BREAKDOWN = (() => {
  const worst = STATIONS[0]
  const push = worst?.pushOrders ?? 0
  const bands = [
    { label: '0–1km', share: 0.21, rate: 96.4 },
    { label: '1–2.1km', share: 0.38, rate: 92.1 },
    { label: '2.1–3km', share: 0.27, rate: 85.3 },
    { label: '3km 以上', share: 0.14, rate: 79.6 },
  ]
  return bands.map(band => {
    const orders = Math.round(push * band.share)
    return { label: band.label, orders, ontime: Math.round(orders * band.rate / 100), rate: band.rate }
  })
})()

/** Batch health check (design doc §8.7). */
export const HEALTH = {
  batch: BATCH.id,
  coverage: BATCH.coverage,
  checks: [
    { name: '周期完整性', state: 'pass', detail: '10-01 至 10-12 每天都有数据（考核周期已过 12/31 天）' },
    { name: '对象覆盖', state: 'warning', detail: '186 个站点中 3 个缺少 10 月 A 类骑手目标值（增城中新站、从化温泉站、南沙万顷沙站）' },
    { name: '重复与空值', state: 'pass', detail: 'orders.order_id 无重复；promised_at 空值 0 行' },
    { name: '异常波动', state: 'warning', detail: '南沙金洲站 10-07 单量为前 7 日均值的 0.31 倍' },
  ],
} as const

const NOW = '2026-10-13 11:06'

/**
 * Build the trace for one station's on-time rate or score.
 * @param station - station whose numbers the trace explains.
 * @param kind - `rate` for the metric value, `score` for the template score.
 * @returns the trace record.
 */
export function stationTrace(station: Station, kind: 'rate' | 'score'): TraceRecord {
  const metricSql = [
    'SELECT o.station_code,',
    '       count(*) FILTER (WHERE o.delivered_at <= o.promised_at) AS ontime_orders,',
    '       count(*)                                                AS push_orders',
    'FROM   biz.orders o',
    "WHERE  o.status <> 'cancelled'",
    "  AND  o.dispatch_type = 'platform'",
    "  AND  o.biz_date BETWEEN '2026-10-01' AND '2026-10-12'",
    `  AND  o.station_code = '${station.code}'`,
    'GROUP  BY o.station_code;',
  ].join('\n')
  const common = {
    metric: '配送准时率',
    version: SCHEME.versionLabel,
    batch: BATCH.id,
    changeLogSeq: SCHEME.changeLogHead,
    source: { block: 'blocks[47]', section: '4.1', text: '配送准时率=准时送达订单量/推配送订单量。准时率≤88%得0分，=94%得80分，≥96.04%得100分，区间内线性插值。' },
    computedAt: NOW,
  }
  if (kind === 'rate') {
    return {
      ...common,
      id: `trc_${station.code}_rate`,
      title: `${station.name} · 配送准时率`,
      path: '指标计算',
      tag: 'computed',
      result: `${station.rate.toFixed(2)}%`,
      formula: '准时送达订单数 ÷ 推配送订单数',
      params: [{ label: '统计粒度', value: '站点 · 2026-10-01 至 10-12' }],
      intermediates: [
        { label: '准时送达订单数', value: station.ontimeOrders.toLocaleString('en-US') },
        { label: '推配送订单数', value: station.pushOrders.toLocaleString('en-US') },
        { label: '结果', value: `${station.ontimeOrders.toLocaleString('en-US')} ÷ ${station.pushOrders.toLocaleString('en-US')} = ${station.rate.toFixed(2)}%` },
      ],
      sql: metricSql,
      elapsedMs: 412,
    }
  }
  const segment = station.rate <= 88 ? '≤ 88% 段' : station.rate <= 94 ? '88% – 94% 段' : station.rate < 96.04 ? '94% – 96.04% 段' : '≥ 96.04% 段'
  const formula = station.rate <= 88 ? '0' : station.rate <= 94
    ? `(${station.rate.toFixed(2)} − 88) ÷ (94 − 88) × 80`
    : station.rate < 96.04 ? `80 + (${station.rate.toFixed(2)} − 94) ÷ (96.04 − 94) × 20` : '100'
  return {
    ...common,
    id: `trc_${station.code}_score`,
    title: `${station.name} · 配送准时率得分`,
    path: '计分计算',
    tag: 'computed',
    result: `${station.score.toFixed(1)} 分`,
    formula: 'piecewise_linear(准时率; 88%→0, 94%→80, 96.04%→100)',
    template: 'piecewise_linear',
    params: [
      { label: '方向', value: '正向' },
      { label: '锚点', value: '88%→0 · 94%→80 · 96.04%→100（引用 blocks[47]）' },
      { label: '上下限', value: '0 – 100' },
    ],
    intermediates: [
      { label: '指标值', value: `${station.rate.toFixed(2)}%（trc_${station.code}_rate）` },
      { label: '命中区间', value: segment },
      { label: '插值', value: `${formula} = ${station.score.toFixed(1)}` },
    ],
    sql: metricSql,
    elapsedMs: 38,
  }
}

/** Trace for the count of stations under 80 points. */
export const LOW_COUNT_TRACE: TraceRecord = {
  id: 'trc_low_count',
  title: '得分低于 80 分的站点数',
  path: '计分计算',
  tag: 'computed',
  result: `${CITY.lowCount} 个`,
  formula: 'count(站点) WHERE 配送准时率得分 < 80',
  metric: '配送准时率',
  version: SCHEME.versionLabel,
  template: 'piecewise_linear',
  params: [{ label: '门槛', value: '80 分（引用 5.1 合格线说明）' }, { label: '统计范围', value: `${CITY.stations} 个在营站点` }],
  intermediates: [
    { label: '参与计分站点', value: String(CITY.stations) },
    { label: '得分 < 80', value: String(CITY.lowCount) },
    { label: '其中 C 级难度', value: String(CITY.lowC) },
  ],
  sql: [
    'SELECT count(*) FILTER (WHERE s.score < 80) AS low_count,',
    "       count(*) FILTER (WHERE s.score < 80 AND st.difficulty = 'C') AS low_c",
    'FROM   dsa_meta.result_rows s',
    'JOIN   biz.stations st USING (station_code)',
    "WHERE  s.result_id = 'res_ontime_score_1012';",
  ].join('\n'),
  batch: BATCH.id,
  changeLogSeq: SCHEME.changeLogHead,
  source: { block: 'blocks[47]', section: '4.1', text: '配送准时率=准时送达订单量/推配送订单量……' },
  elapsedMs: 21,
  computedAt: NOW,
}

/** Trace for the city-level on-time rate. */
export const CITY_TRACE: TraceRecord = {
  id: 'trc_city_rate',
  title: '广州 · 配送准时率（10-01 至 10-12）',
  path: '指标计算',
  tag: 'computed',
  result: `${CITY.rate.toFixed(2)}%`,
  formula: 'Σ 准时送达订单数 ÷ Σ 推配送订单数',
  metric: '配送准时率',
  version: SCHEME.versionLabel,
  params: [{ label: '统计粒度', value: '城市 · 2026-10-01 至 10-12' }],
  intermediates: [
    { label: 'Σ 准时送达订单数', value: CITY.ontimeOrders.toLocaleString('en-US') },
    { label: 'Σ 推配送订单数', value: CITY.pushOrders.toLocaleString('en-US') },
  ],
  sql: [
    'SELECT count(*) FILTER (WHERE o.delivered_at <= o.promised_at)::numeric',
    '       / count(*) AS ontime_rate',
    'FROM   biz.orders o',
    "WHERE  o.status <> 'cancelled' AND o.dispatch_type = 'platform'",
    "  AND  o.biz_date BETWEEN '2026-10-01' AND '2026-10-12';",
  ].join('\n'),
  batch: BATCH.id,
  changeLogSeq: SCHEME.changeLogHead,
  source: { block: 'blocks[47]', section: '4.1', text: '配送准时率=准时送达订单量/推配送订单量……' },
  elapsedMs: 2864,
  computedAt: NOW,
}

/**
 * Tagged number with its trace id.
 * @param v - numeric value.
 * @param tag - provenance tag.
 * @param text - display text.
 * @param trace - trace id, when the number is traceable.
 * @returns the tagged number.
 */
export function tagged(v: number, tag: NumberTag, text?: string, trace?: string): TaggedNumber {
  return { v, tag, ...text !== undefined ? { text } : {}, ...trace !== undefined ? { trace } : {} }
}
