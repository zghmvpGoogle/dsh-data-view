/**
 * Pure helpers for the 考核结果 view: source-bar copy, grade distribution,
 * filtering, sorting, and attention heat below the 80-point band. No I/O.
 */
import * as fmt from '@dsa/fixtures'
import type { ResultRule, ResultStation } from '../../remote.ts'

/** Grades the engine emits, best first. Anything else is an unknown named grade. */
export const GRADE_ORDER = ['优秀', '良好', '合格', '极差'] as const

export type KnownGrade = typeof GRADE_ORDER[number]

const GRADE_RANK: Record<string, number> = { 优秀: 0, 良好: 1, 合格: 2, 极差: 3 }

export type SortKey = 'name' | 'region' | 'total' | 'grade' | 'rank' | 'bonus' | 'penalty' | `rule:${string}`
export type SortDir = 'asc' | 'desc'

export interface ResultsFilter {
  query: string
  /** `all`, `未评级`, or a grade name. */
  grade: string
  groupKey: string
  groupValue: string
  missingOnly: boolean
}

export interface GradeSlice {
  grade: string
  count: number
}

export interface ResultColumn {
  key: SortKey
  label: string
  /** Full name, and the weight, for the header tooltip. */
  title: string
  numeric: boolean
}

const FIXED_SORT = new Set<string>(['name', 'region', 'total', 'grade', 'rank', 'bonus', 'penalty'])

/** Display label: a missing grade is 未评级, never a blank chip. */
export function gradeLabel(grade: string | null | undefined): string {
  return grade && grade.length > 0 ? grade : '未评级'
}

/** CSS key. Unknown names share a neutral style so a new grade still has text. */
export function gradeKey(grade: string | null | undefined): string {
  const label = gradeLabel(grade)
  return label === '优秀' || label === '良好' || label === '合格' || label === '极差' || label === '未评级' ? label : 'other'
}

/** Lower is better. Null when the station was not graded. Unknown names sort after 极差. */
export function gradeRank(grade: string | null | undefined): number | null {
  if (!grade) return null
  return GRADE_RANK[grade] ?? GRADE_ORDER.length
}

/**
 * Counts for the stacked bar and the grade chips. Known grades stay in order
 * even at 0; unknown names follow; 未评级 is stations with no grade.
 */
export function gradeDistribution(stations: readonly ResultStation[]): GradeSlice[] {
  const counts = new Map<string, number>()
  let ungraded = 0
  for (const station of stations) {
    if (!station.grade) ungraded++
    else counts.set(station.grade, (counts.get(station.grade) ?? 0) + 1)
  }
  const slices: GradeSlice[] = GRADE_ORDER.map(grade => ({ grade, count: counts.get(grade) ?? 0 }))
  for (const [grade, count] of counts) {
    if (!GRADE_ORDER.includes(grade as KnownGrade)) slices.push({ grade, count })
  }
  slices.push({ grade: '未评级', count: ungraded })
  return slices
}

/**
 * 考核项的 80 分档。达到或超过这一档视为达标，结果表不再热度着色；
 * 低于这一档才按差距用注意色到错误色逐级加深。
 */
export const ATTENTION_SCORE = 80

/** Width of one shade below {@link ATTENTION_SCORE}. Four shades, warn then error. */
const HEAT_STEP = 20

/**
 * Attention shade for a score under the 80-point band.
 * Null when there is no score, or the score meets the band (no shading).
 * 0 is just under the band (warn); 3 is far below (error). Scores under 0 stay at 3.
 */
export function heatLevel(score: number | null): 0 | 1 | 2 | 3 | null {
  if (score === null || !Number.isFinite(score) || score >= ATTENTION_SCORE) return null
  if (score >= ATTENTION_SCORE - HEAT_STEP) return 0
  if (score >= ATTENTION_SCORE - 2 * HEAT_STEP) return 1
  if (score >= ATTENTION_SCORE - 3 * HEAT_STEP) return 2
  return 3
}

/** Column header: drop parenthetical notes and a few verbose phrases, then cap length. */
export function shortRuleName(name: string, max = 8): string {
  let text = name.replace(/[（(][^）)]*[）)]/g, '').replace(/\s+/g, '').trim()
  text = text.replaceAll('单均配送时长', '时长').replaceAll('全距离段', '全距').replaceAll('以内', '')
  for (const prefix of ['配送', '排班', '复合', '骑手']) {
    if (text.startsWith(prefix) && text.length - prefix.length >= 2) text = text.slice(prefix.length)
  }
  if (text.length === 0) return name.trim() || '指标'
  if (text.length <= max) return text
  return text.slice(0, max)
}

/** Weight rules only: the table columns. Adjust rules stay in the station detail. */
export function weightRules(rules: readonly ResultRule[]): ResultRule[] {
  return rules.filter(rule => rule.kind === 'weight')
}

/** Fixed columns, then one column per weight rule. Short labels are unique. */
export function columnsOf(rules: readonly ResultRule[]): ResultColumn[] {
  const fixed: ResultColumn[] = [
    { key: 'name', label: '站点', title: '站点名称', numeric: false },
    { key: 'region', label: '区域', title: '排名区域', numeric: false },
    { key: 'total', label: '总分', title: '总分', numeric: true },
    { key: 'grade', label: '评级', title: '评级', numeric: false },
    { key: 'rank', label: '区域排名', title: '站点在排名区域内按总分的名次，1 为最高，同分同名次', numeric: true },
    { key: 'bonus', label: '奖金', title: '奖金（元）', numeric: true },
    { key: 'penalty', label: '扣罚', title: '扣罚（元）', numeric: true },
  ]
  const taken = new Map<string, number>()
  const weights = weightRules(rules).map((rule): ResultColumn => {
    const base = shortRuleName(rule.name)
    const seen = taken.get(base) ?? 0
    taken.set(base, seen + 1)
    let label = base
    if (seen > 0) {
      const longer = shortRuleName(rule.name, Math.max(base.length + 2, 10))
      label = longer !== base ? longer : `${base}${seen + 1}`
    }
    const weight = rule.weight === null ? '权重未给出' : `权重 ${rule.weight}`
    return { key: `rule:${rule.id}`, label, title: `${rule.name} · ${weight}`, numeric: true }
  })
  return [...fixed, ...weights]
}

/**
 * The lineage id a results column opens (dsaLibrary.lineage): the station list, the total, the grade, or a rule.
 * Columns the library does not define (rank, bonus, penalty) return null and keep plain sorting.
 */
export function lineageIdOf(key: string): string | null {
  if (key === 'name' || key === 'region') return 'station'
  if (key === 'total') return 'total'
  if (key === 'grade') return 'grade'
  return ruleIdOf(key)
}

export function ruleIdOf(key: string): string | null {
  return key.startsWith('rule:') ? key.slice(5) : null
}

/**
 * Same definition as `summary.missing`: no total, or a weight item with no
 * score that is not an exemption. Adjust gaps and 免考 are not missing data.
 */
export function stationHasMissing(station: ResultStation, rules: readonly ResultRule[]): boolean {
  if (station.total === null) return true
  return rules.some(rule => rule.kind === 'weight' && station.items[rule.id]?.score === null && !station.items[rule.id]?.exempt)
}

/** Ranking region, falling back to the group field the engine ranks on. */
export function regionText(station: ResultStation): string {
  return station.region ?? station.group['排名区域'] ?? ''
}

/** Group dimensions in first-seen order (排名区域, 站点难度, …). */
export function groupKeys(stations: readonly ResultStation[]): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const station of stations) {
    for (const key of Object.keys(station.group)) {
      if (seen.has(key)) continue
      seen.add(key)
      keys.push(key)
    }
  }
  return keys
}

/** Distinct values of one group dimension, zh-sorted, with counts. */
export function groupValues(stations: readonly ResultStation[], key: string): { value: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const station of stations) {
    const value = station.group[key]
    if (!value) continue
    counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'zh'))
    .map(([value, count]) => ({ value, count }))
}

export function matchesGrade(station: ResultStation, grade: string): boolean {
  if (grade === '' || grade === 'all') return true
  if (grade === '未评级') return !station.grade
  return station.grade === grade
}

/** Picking the active grade clears it. `all` stays `all`. */
export function toggleGrade(current: string, grade: string): string {
  if (grade === 'all') return 'all'
  return current === grade ? 'all' : grade
}

export function filtersActive(filter: ResultsFilter): boolean {
  return filter.query.trim() !== '' || (filter.grade !== '' && filter.grade !== 'all') || filter.groupValue !== '' || filter.missingOnly
}

/** Name or id substring, grade, one group value, and the missing-data switch. Combined with AND. */
export function filterStations(stations: readonly ResultStation[], rules: readonly ResultRule[], filter: ResultsFilter): ResultStation[] {
  const needle = filter.query.trim().toLowerCase()
  return stations.filter(station => {
    if (needle !== '' && !station.name.toLowerCase().includes(needle) && !station.id.toLowerCase().includes(needle)) return false
    if (!matchesGrade(station, filter.grade)) return false
    if (filter.groupKey !== '' && filter.groupValue !== '' && station.group[filter.groupKey] !== filter.groupValue) return false
    if (filter.missingOnly && !stationHasMissing(station, rules)) return false
    return true
  })
}

function isEmptySortValue(value: string | number | null): boolean {
  return value === null || value === '' || (typeof value === 'number' && !Number.isFinite(value))
}

function valueOf(station: ResultStation, key: SortKey): string | number | null {
  switch (key) {
    case 'name': return station.name
    case 'region': return regionText(station) || null
    case 'total': return station.total
    case 'grade': return gradeRank(station.grade)
    case 'rank': return station.rank
    case 'bonus': return station.bonus
    case 'penalty': return station.penalty
    default: {
      const item = station.items[key.slice(5)]
      if (!item || item.exempt || item.score === null) return null
      return item.score
    }
  }
}

/** Unknown store values fall back to the default column. */
export function asSortKey(value: string): SortKey {
  if (FIXED_SORT.has(value) || value.startsWith('rule:')) return value as SortKey
  return 'total'
}

/**
 * Sort a copy. Nulls, blanks, exemptions and non-finite numbers stay last in
 * both directions. Ties break by station id, independent of direction.
 * Grade ascending is best-first (优秀 → 极差).
 */
export function sortStations(stations: readonly ResultStation[], key: SortKey, dir: SortDir): ResultStation[] {
  const sign = dir === 'asc' ? 1 : -1
  return [...stations].sort((a, b) => {
    const av = valueOf(a, key)
    const bv = valueOf(b, key)
    const aMissing = isEmptySortValue(av)
    const bMissing = isEmptySortValue(bv)
    if (aMissing || bMissing) {
      if (aMissing && bMissing) return a.id.localeCompare(b.id, 'zh')
      return aMissing ? 1 : -1
    }
    const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv), 'zh')
    if (cmp === 0) return a.id.localeCompare(b.id, 'zh')
    return cmp * sign
  })
}

/** First click: names, regions, grades and ranks ascend; scores and money descend. A second click flips. */
export function nextSort(current: { key: SortKey; dir: SortDir }, key: SortKey): { key: SortKey; dir: SortDir } {
  if (current.key === key) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
  const ascFirst = key === 'name' || key === 'region' || key === 'grade' || key === 'rank'
  return { key, dir: ascFirst ? 'asc' : 'desc' }
}

export function visibleStations(
  stations: readonly ResultStation[],
  rules: readonly ResultRule[],
  filter: ResultsFilter,
  sortKey: string,
  sortDir: SortDir,
): ResultStation[] {
  return sortStations(filterStations(stations, rules, filter), asSortKey(sortKey), sortDir)
}

/** Highest total in the run. The inline bar uses this as 满分, not 100. */
export function maxTotal(stations: readonly ResultStation[]): number {
  let max = 0
  for (const station of stations) if (station.total !== null && station.total > max) max = station.total
  return max
}

/** Width of a thin bar, 0–100, clamped. A non-positive scale yields an empty bar. */
export function barPercent(value: number | null, max: number): number {
  if (value === null || !Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 0
  return Math.max(0, Math.min(100, value / max * 100))
}

/** One decimal, including trailing zero. Null and non-finite render as an em dash. */
export function formatScore(value: number | null): string {
  return fmt.formatScore(value)
}

/** Grouped yuan with two decimals so a column lines up (ui-guidelines 4.11). Null renders as an em dash. */
export function formatMoney(value: number | null): string {
  return fmt.formatMoney(value)
}

/**
 * One table cell of the 考核结果 view (F2.2): a value that could not be computed is “—” with the reason for the
 * tooltip; 0 only when the run really computed 0. `muted` greys a computed zero so a real fine still stands out.
 */
export interface Cell {
  text: string
  reason?: string
  muted?: boolean
  /** Heat shade of an item score under the 80-point band. */
  heat?: 0 | 1 | 2 | 3
  /** The item is not assessed for this station (免考): text, not a number. */
  mark?: boolean
}

const missing = (reason: string): Cell => ({ text: fmt.MISSING, reason })

/** Why a station has no total, grade or money: 不参评, then the first missing-data note. */
function stationGap(station: ResultStation): string {
  if (station.excluded) return `不参评：${station.excluded}`
  return '缺度量，算不出总分'
}

export function totalCell(station: ResultStation): Cell {
  return station.total === null ? missing(stationGap(station)) : { text: formatScore(station.total) }
}

export function rankCell(station: ResultStation): Cell {
  if (station.total === null) return missing(station.excluded ? stationGap(station) : '没有总分，不排名')
  return station.rank === null ? missing('没有排名区域') : { text: String(station.rank) }
}

/** Money is not computed when the station has no grade or the run has no payout row for it. */
function moneyGap(station: ResultStation): string | null {
  if (station.excluded) return stationGap(station)
  if (station.paid === false) return station.grade ? '这个站点没有奖惩记录' : '未评级，不算奖惩'
  if (!station.grade && station.paid === undefined && station.bonus === 0 && station.penalty === 0) return '未评级，不算奖惩'
  return null
}

export function bonusCell(station: ResultStation): Cell {
  const gap = moneyGap(station)
  return gap ? missing(gap) : { text: formatMoney(station.bonus) }
}

/** A computed zero deduction is written 0.00, greyed, so a real fine stands out. */
export function penaltyCell(station: ResultStation): Cell {
  const gap = moneyGap(station)
  if (gap) return missing(gap)
  return Math.abs(station.penalty) < 0.005 ? { text: formatMoney(0), muted: true } : { text: formatMoney(station.penalty) }
}

/** A weight item's score: 免考 is a mark, a missing score “—” with the reason, else the score with its heat. */
export function itemCell(station: ResultStation, rule: ResultRule): Cell {
  const item = station.items[rule.id]
  if (!item) return missing('这次运行没有这个考核项')
  if (item.exempt) return { text: '免考', mark: true, ...(item.missing ? { reason: item.missing } : {}) }
  if (item.score === null || !Number.isFinite(item.score)) {
    return missing(item.missing || (station.excluded ? stationGap(station) : '缺度量，算不出'))
  }
  const heat = heatLevel(item.score)
  return { text: formatScore(item.score), ...(heat === null ? {} : { heat }) }
}

/** Accessible name of a cell: the text, then the reason when the value is missing. */
export function cellLabel(cell: Cell): string {
  return cell.reason ? `${cell.text === fmt.MISSING ? '算不出' : cell.text}，${cell.reason}` : cell.text
}

/** The station detail header and notes (F2.5): every reason once, region once, item reasons left to the item rows. */
export interface DetailView {
  total: Cell
  /** Why there is no total, shown once under it. */
  totalReason: string | null
  /** 区域排名 3 · 东区, or a single 无排名区域. */
  rankLine: string
  bonus: Cell
  penalty: Cell
  /** Notes the header and item rows do not already say. */
  notes: string[]
  /** Reason the 改善模拟 form is replaced, null when it can run. */
  simBlocked: string | null
}

export function detailView(station: ResultStation, rules: readonly ResultRule[]): DetailView {
  const totalNote = station.notes.find(note => note.startsWith('总分：'))
  const totalReason = station.total !== null ? null
    : station.excluded ? `不参评：${station.excluded}`
    : totalNote ? totalNote.slice(3) : '缺度量，算不出总分'
  const region = regionText(station)
  const rank = rankCell(station)
  const rankLine = !region ? '无排名区域' : `区域排名 ${rank.text} · ${region}`
  const itemNames = rules.map(rule => `${rule.name}：`)
  const notes = station.notes.filter(note =>
    note !== station.excluded && !note.startsWith('总分：') && !itemNames.some(prefix => note.startsWith(prefix)))
  return {
    total: totalCell(station),
    totalReason,
    rankLine,
    bonus: bonusCell(station),
    penalty: penaltyCell(station),
    notes,
    simBlocked: station.total === null ? '这个站点没有总分，改善模拟要先有总分才能算。' : null,
  }
}

/** Tile-sized yuan: 万 from ten thousand on (18.76 万), else the grouped amount. */
export function formatMoneyShort(value: number | null): string {
  return fmt.formatMoneyShort(value)
}

/** Line under the bonus pool: how much of it went out, or why none did. */
export function poolNote(summary: { pool: number | null; bonus: number; skipped: { object: string; reason: string }[]; graded?: number }): string {
  // F2.3: with no station graded the pool is not shared; say so instead of a bare big number
  if (summary.graded === 0) return '没有站点参评，奖金不分配'
  if (summary.pool === null) return '方案没有给出奖金包'
  const cents = (n: number) => Math.round(n * 100)
  if (summary.bonus === 0 && summary.pool > 0) {
    return summary.skipped.some(s => s.object === 'payout_allocation') ? '未分配：没有可分配奖金的站点' : '未分配'
  }
  return cents(summary.bonus) === cents(summary.pool) ? '已全部分配' : `已分配 ${formatMoney(summary.bonus)}`
}

/** Metric values are not scores: ratios as percentages, small values readable, large integers grouped. */
export function formatMetric(value: number | null, unit: string | null = null): string {
  if (value === null || !Number.isFinite(value)) return fmt.MISSING
  if (unit === 'ratio') return fmt.formatRatio(value)
  if (unit === 'minute') return fmt.formatMinutes(value)
  return Number.isInteger(value) ? fmt.formatCount(value) : fmt.formatPlain(value, 4)
}

/** Visible phrase on the source bar. Sample and synthetic copy is fixed; a real source uses its label. */
export function sourcePhrase(status: { kind: 'sample' | 'warehouse'; label: string; synthetic: boolean }): string {
  if (status.kind === 'sample') return '样例数据（构造值，只用于演示）'
  const label = status.label.trim() || (status.synthetic ? '合成数仓' : '数据源')
  if (status.synthetic && !label.includes('不是真实经营数据')) return `${label}（不是真实经营数据）`
  return label
}

/** Phrase from a stored run when the data-source call has not returned yet. */
export function phraseFromRun(run: { source: string; synthetic: boolean; label: string }): string {
  if (run.source === 'sample') return '样例数据（构造值，只用于演示）'
  const head = run.label.split(' · ')[0]?.trim() || (run.synthetic ? '合成数仓' : '数据源')
  if (run.synthetic && !head.includes('不是真实经营数据')) return `${head}（不是真实经营数据）`
  return head
}

/** Banner kind. Sample wins over synthetic; a real warehouse draws no caution banner. */
export type SourceKind = 'sample' | 'synthetic' | 'warehouse' | 'custom'

export function sourceKind(input: {
  status?: { kind: 'sample' | 'warehouse'; synthetic: boolean } | null | undefined
  run?: { source: string; synthetic: boolean } | null | undefined
}): SourceKind {
  if (input.status?.kind === 'sample' || input.run?.source === 'sample') return 'sample'
  if (input.status?.synthetic === true || input.run?.synthetic === true) return 'synthetic'
  if (input.run?.source === 'custom') return 'custom'
  return 'warehouse'
}

export function sourceTone(status: { kind: 'sample' | 'warehouse'; synthetic: boolean } | null | undefined): 'warn' | 'neutral' {
  if (!status) return 'neutral'
  return status.kind === 'sample' || status.synthetic ? 'warn' : 'neutral'
}

/** Error wins over the synthetic warning. Otherwise follow the source, then the run. */
export function barTone(input: {
  sourceError?: string | null | undefined
  status?: { kind: 'sample' | 'warehouse'; synthetic: boolean } | null | undefined
  run?: { source: string; synthetic: boolean } | null | undefined
}): 'error' | 'warn' | 'neutral' {
  if (input.sourceError) return 'error'
  if (input.status) return sourceTone(input.status)
  if (input.run && (input.run.source === 'sample' || input.run.synthetic)) return 'warn'
  return 'neutral'
}

/** One line: 数据来源 … · 城市 周期 · N 个站点 · 运行 id. Omitted parts are skipped. */
export function sourceBarText(input: {
  phrase: string
  city?: string | undefined
  period?: string | undefined
  stations?: number | undefined
  runId?: string | undefined
  computing?: boolean | undefined
}): string {
  const tail: string[] = []
  const place = [input.city, input.period].filter((part): part is string => Boolean(part && part.length > 0)).join(' ')
  if (place) tail.push(place)
  if (typeof input.stations === 'number') tail.push(`${input.stations} 个站点`)
  if (input.runId) tail.push(`运行 ${input.runId}`)
  else if (input.computing) tail.push('正在计算')
  return tail.length > 0 ? `数据来源 ${input.phrase} · ${tail.join(' · ')}` : `数据来源 ${input.phrase}`
}
