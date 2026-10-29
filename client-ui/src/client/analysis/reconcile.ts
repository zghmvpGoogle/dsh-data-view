/**
 * Display model for 对账与回测: one row per stored reconciliation.
 * Sample and synthetic runs keep the same “只验工具” judgment as the old 对账 tile.
 */
import { formatTime } from '../parts/terms.ts'
import type { ReconciliationSummary } from '../remote.ts'
import { practiceRun, sourceFileText } from '../library/overview/source.ts'

/** Shown when this version has no stored reconciliation. */
export const EMPTY_RECONCILE = '还没有对账记录，可以在对话里让助手对账'

/** Status colour of a row. Practice runs are a caution even when the line was reached. */
export type ReconcileTone = 'ok' | 'warn' | 'error'

/** One cause and how many differences it explains. */
export interface CauseCount {
  cause: string
  count: number
}

/** One reconciliation, ready to render. Paths and script names stay out of the text. */
export interface ReconciliationRow {
  id: string
  time: string
  /** File name only. */
  file: string
  stations: number
  agreed: number
  rate: string
  /** Whether the stored record reached the 99.5% line. */
  reached: boolean
  reachedText: string
  /** Short status, at most 4 characters, for a badge. */
  badge: string
  tone: ReconcileTone
  differences: number
  causes: CauseCount[]
  causeText: string
  /** 样例数据 or 合成数据; null when the run can count toward release. */
  practice: string | null
  /** `样例数据，只验工具` / `合成数据，只验工具`, or null. */
  practiceNote: string | null
}

/** Caution for the top of the list when any row is not real official data. */
export interface PracticeBanner {
  kind: 'sample' | 'synthetic'
  text: string
}

const CAUSE_ORDER = ['映射', '规则', '覆盖', '数据批次']

function countOf(value: number): number {
  return Number.isFinite(value) ? value : 0
}

function rateText(rate: number): string {
  if (!Number.isFinite(rate)) return '—'
  return `${(rate * 100).toFixed(2)}%`
}

function when(at: string): string {
  const value = at.trim()
  if (!value) return '时间未知'
  return formatTime(value)
}

/** Official file as a name. A path never becomes the label. */
export function officialFileText(file: string): string {
  const trimmed = file.trim()
  if (!trimmed) return '未注明'
  const name = sourceFileText(trimmed)
  return name === '方案原文' ? '未注明' : name
}

/**
 * Group differences by cause. Known causes keep a fixed order; zeros are dropped.
 * @param byCause - counts from the stored summary.
 * @returns the groups to show.
 */
export function causeGroups(byCause: Record<string, number> | undefined): CauseCount[] {
  const entries = Object.entries(byCause ?? {}).filter((entry): entry is [string, number] => {
    const count = entry[1]
    return typeof count === 'number' && count > 0
  })
  return entries.sort((a, b) => {
    const ia = CAUSE_ORDER.indexOf(a[0])
    const ib = CAUSE_ORDER.indexOf(b[0])
    const ra = ia === -1 ? CAUSE_ORDER.length : ia
    const rb = ib === -1 ? CAUSE_ORDER.length : ib
    if (ra !== rb) return ra - rb
    return b[1] - a[1] || a[0].localeCompare(b[0], 'zh')
  }).map(([cause, count]) => ({ cause, count }))
}

function causeText(groups: readonly CauseCount[], differences: number): string {
  if (groups.length === 0) return differences > 0 ? '未分组' : '没有差异'
  return groups.map(group => `${group.cause} ${group.count}`).join(' · ')
}

function toRow(record: ReconciliationSummary): ReconciliationRow {
  const practice = practiceRun(record)
  const differences = countOf(record.differences)
  const causes = causeGroups(record.byCause)
  const reached = record.passed === true
  return {
    id: record.id,
    time: when(record.createdAt),
    file: officialFileText(record.officialFile),
    stations: countOf(record.stations),
    agreed: countOf(record.agreed),
    rate: rateText(record.rate),
    reached,
    reachedText: reached ? '达到 99.5%' : '未达 99.5%',
    badge: practice ? '只验工具' : reached ? '达标' : '未达标',
    tone: practice ? 'warn' : reached ? 'ok' : 'error',
    differences,
    causes,
    causeText: causeText(causes, differences),
    practice,
    practiceNote: practice ? `${practice}，只验工具` : null,
  }
}

/**
 * Rows for the reconciliation list, newest first.
 * @param records - summaries of the selected version.
 * @returns display rows. An empty input is an empty list.
 */
export function reconciliationRows(records: readonly ReconciliationSummary[]): ReconciliationRow[] {
  return [...records]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .map(toRow)
}

/**
 * One banner when the list contains a practice run. Mixed kinds say so once.
 * @param rows - display rows.
 * @returns the banner, or null when every row can count toward release.
 */
export function practiceBanner(rows: readonly ReconciliationRow[]): PracticeBanner | null {
  const kinds = new Set(rows.map(row => row.practice).filter((item): item is string => item !== null))
  if (kinds.size === 0) return null
  if (kinds.size > 1) return { kind: 'synthetic', text: '含样例数据或合成数据，只验工具' }
  const only = [...kinds][0]
  if (!only) return null
  return { kind: only === '样例数据' ? 'sample' : 'synthetic', text: `${only}，只验工具` }
}

/**
 * The list plus its banner.
 * @param records - summaries of the selected version.
 * @returns rows and the practice banner.
 */
export function reconciliationList(records: readonly ReconciliationSummary[]): { rows: ReconciliationRow[]; banner: PracticeBanner | null } {
  const rows = reconciliationRows(records)
  return { rows, banner: practiceBanner(rows) }
}
