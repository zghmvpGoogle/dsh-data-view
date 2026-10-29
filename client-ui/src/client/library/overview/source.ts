/** What the overview and page header say, in short business language. */
import type { DataSourceStatus, ReconciliationSummary } from '../../remote.ts'
import { formatTime } from '../../parts/terms.ts'
import type { LibraryModel } from '../data/index.ts'

export type Tone = 'ok' | 'warn' | 'bad' | 'plain'

export interface Tile { label: string; value: string; sub: string; tone: Tone }

/** Library measures the connected warehouse maps, or null on the sample city. */
export interface Coverage {
  label: string
  synthetic: boolean
  /** Library measures with a mapping in the source. */
  covered: number
  /** Of those, the ones whose mapping passed verification. */
  verified: number
  total: number
  /** Names of library measures the source does not map. */
  missing: string[]
}

/**
 * Mapping coverage of the library on the connected warehouse.
 * @param model - the selected library.
 * @param status - dataSource(); null while loading.
 * @returns coverage, or null when the sample city is in use or the status is unknown.
 */
export function coverageOf(model: Pick<LibraryModel, 'measures'>, status: DataSourceStatus | null | undefined): Coverage | null {
  if (!status || status.kind !== 'warehouse' || status.error) return null
  const rows = new Map<string, boolean>()
  for (const row of status.mappings.measureIds ?? []) rows.set(row.id, (rows.get(row.id) ?? false) || row.verified)
  const covered = model.measures.filter(m => rows.has(m.id))
  return {
    label: status.label,
    synthetic: status.synthetic,
    covered: covered.length,
    verified: covered.filter(m => rows.get(m.id)).length,
    total: model.measures.length,
    missing: model.measures.filter(m => !rows.has(m.id)).map(m => m.name || m.id),
  }
}

/** 考核项确认 card. Provisional confirmation is a caution, not a finished review. */
export function confirmCard(provisional: boolean, items: number): Tile {
  if (items <= 0) return { label: '考核项确认', value: '—', sub: '没有考核项', tone: 'plain' }
  if (provisional) return { label: '考核项确认', value: `${items} / ${items}`, sub: '口径暂定，待人工核对', tone: 'warn' }
  return { label: '考核项确认', value: `0 / ${items}`, sub: '还没有确认', tone: 'warn' }
}

/**
 * 待决疑点 card. A word such as 未决 never occupies the large number. Once every issue has a decision, the card counts
 * the ones still to review (assistant decisions below the auto-pass confidence) instead.
 */
export function issueCard(open: number, errors: number, pending = 0): Tile {
  if (open <= 0 && pending > 0) return { label: '待审疑点', value: String(pending), sub: '置信度偏低，需要你确认', tone: 'warn' }
  if (open <= 0) return { label: '待决疑点', value: '0', sub: '没有待决疑点', tone: 'ok' }
  if (errors > 0) return { label: '待决疑点', value: String(open), sub: `其中 ${errors} 个较严重`, tone: 'bad' }
  return { label: '待决疑点', value: String(open), sub: '还要你来决定', tone: 'warn' }
}

/** 人工核对进度 card. Zeros stay out of the note. */
export function reviewCard(checked: number, items: number): Tile {
  if (items <= 0) return { label: '人工核对进度', value: '—', sub: '没有考核项', tone: 'plain' }
  if (checked <= 0) return { label: '人工核对进度', value: `0 / ${items}`, sub: '还没人工核对', tone: 'warn' }
  return { label: '人工核对进度', value: `${checked} / ${items}`, sub: '已有项对过原文', tone: 'ok' }
}

/** 原文用例 card. */
export function caseCard(tests: { total: number; executable: number; passed: number }): Tile {
  const { total, executable, passed } = tests
  if (total <= 0) return { label: '原文用例', value: '—', sub: '还没有用例', tone: 'plain' }
  if (executable < total) return { label: '原文用例', value: `${executable} / ${total}`, sub: '有的还不能跑', tone: 'warn' }
  if (passed < executable) return { label: '原文用例', value: `${passed} / ${total}`, sub: '有的没有通过', tone: 'bad' }
  return { label: '原文用例', value: `${passed} / ${total}`, sub: '能跑的都通过了', tone: 'ok' }
}

/**
 * The 字段映射 tile: the connected source's coverage when there is one, else the library's mapping file.
 * @param kpi - library counts.
 * @param coverage - from coverageOf.
 * @returns the tile. The note stays within 20 characters.
 */
export function mappingTile(kpi: { measures: number; mapped: number; mappingKnown: boolean }, coverage: Coverage | null): Tile {
  if (coverage) {
    const gap = coverage.total - coverage.covered
    const full = gap === 0 && coverage.verified === coverage.covered
    const sub = gap > 0
      ? (coverage.synthetic ? `缺 ${gap} 个（合成）` : `还缺 ${gap} 个`)
      : coverage.synthetic
        ? `已验证 ${coverage.verified}（合成）`
        : coverage.verified === coverage.covered
          ? '都已核对'
          : `已验证 ${coverage.verified} 个`
    return {
      label: '字段映射',
      value: `${coverage.covered} / ${coverage.total}`,
      sub,
      tone: full ? (coverage.synthetic ? 'warn' : 'ok') : 'warn',
    }
  }
  if (!kpi.mappingKnown) return { label: '字段映射', value: '—', sub: '还没有字段映射', tone: 'plain' }
  return { label: '字段映射', value: `${kpi.mapped} / ${kpi.measures}`, sub: '还没接上数据源', tone: 'warn' }
}

/** A reconciliation that does not count toward release: built-in sample city or a synthetic warehouse. */
export function practiceRun(latest: Pick<ReconciliationSummary, 'source' | 'synthetic'>): string | null {
  if (latest.source === 'sample') return '样例数据'
  if (latest.synthetic) return '合成数据'
  return null
}

/**
 * The 对账 tile. No reconciliation is a dash, not the words 未对账 in the large number.
 * @param latest - the newest reconciliation of the version, if any.
 * @returns the tile.
 */
export function reconcileTile(latest: ReconciliationSummary | undefined): Tile {
  if (!latest) return { label: '对账', value: '—', sub: '还没有对账', tone: 'plain' }
  const practice = practiceRun(latest)
  const value = `${(latest.rate * 100).toFixed(2)}%`
  if (practice) return { label: '对账', value, sub: `${practice}，只验工具`, tone: 'warn' }
  return { label: '对账', value, sub: latest.passed ? '达到对账标准' : '还没达到标准', tone: latest.passed ? 'ok' : 'bad' }
}

/** Gate detail and state for 历史对账: done only when real data met the line. */
export function reconcileGate(latest: ReconciliationSummary): { detail: string; state: 'done' | 'active' } {
  const practice = practiceRun(latest)
  const rate = `${(latest.rate * 100).toFixed(2)}%`
  return {
    detail: practice ? `${rate} · ${practice}，只验工具` : `${rate} · ${latest.passed ? '达标' : '未达标'}`,
    state: latest.passed && !practice ? 'done' : 'active',
  }
}

/**
 * 历史对账 on the library release stepper: pass, in progress, or not started.
 * The agreement rate stays on 数据分析; this step does not repeat it.
 * @param latest - the newest reconciliation, if any.
 * @returns status only.
 */
export function historyGate(latest: ReconciliationSummary | undefined): { state: 'done' | 'active' | 'todo'; detail: string } {
  if (!latest) return { state: 'todo', detail: '' }
  return { state: reconcileGate(latest).state, detail: '' }
}

export type SchemeTone = 'ok' | 'warn' | 'neutral'

/** The single status badge beside the scheme name. Text is at most 4 characters. */
export function schemeStatus(state: string, provisional: boolean): { tone: SchemeTone; text: string; tip: string } {
  if (state === 'archived') {
    return provisional
      ? { tone: 'warn', text: '暂定只读', tip: '历史版本，口径暂定，只能查看' }
      : { tone: 'neutral', text: '归档只读', tip: '历史版本，只能查看' }
  }
  if (state === 'draft') {
    return provisional
      ? { tone: 'warn', text: '暂定草稿', tip: '草稿，口径由助手代为确认' }
      : { tone: 'warn', text: '草稿', tip: '还不是当前方案' }
  }
  if (provisional) return { tone: 'warn', text: '代确认', tip: '助手代为确认，口径暂定' }
  return { tone: 'ok', text: '当前', tip: '正在使用的方案' }
}

/** Second header line: period, then item counts. Same-year dates drop the year. */
export function periodParts(range: { from: string; to: string }, counts: { weight: number; adjust: number; grade: number }): string[] {
  return [
    `考核周期 ${shortRange(range.from, range.to)}`,
    `${counts.weight} 个权重项`,
    `${counts.adjust} 个调分项`,
    `${counts.grade} 个调级项`,
  ]
}

function shortRange(from: string, to: string): string {
  const start = /^(\d{4})-(\d{2}-\d{2})/.exec(from.trim())
  const end = /^(\d{4})-(\d{2}-\d{2})/.exec(to.trim())
  const startYear = start?.[1]
  const startDay = start?.[2]
  const endYear = end?.[1]
  const endDay = end?.[2]
  if (startYear && startDay && endYear && endDay && startYear === endYear) return `${startDay} 至 ${endDay}`
  const left = from.trim()
  const right = to.trim()
  if (left && right) return `${left} 至 ${right}`
  return [left, right].filter(Boolean).join(' 至 ')
}

const INTERNAL_EXTRACTOR = /subagent|dsa-|agent/i

/** Hide internal extractor ids. A Chinese name is kept. */
export function extractorText(by: string): string {
  const name = by.trim()
  if (!name || INTERNAL_EXTRACTOR.test(name) || /^[A-Za-z0-9._-]+$/.test(name)) return '自动抽取'
  return name
}

/** File name only. A path never appears in the header. */
export function sourceFileText(file: string): string {
  const base = file.split(/[/\\]/).filter(Boolean).pop()?.trim() ?? ''
  return base || '方案原文'
}

/** Date, or minute precision when a time is present. Seconds and the zone are omitted. */
export function extractedWhen(at: string): string {
  const value = at.trim()
  if (!value) return '时间未知'
  if (value.includes('T')) return formatTime(value)
  return value.length > 16 ? value.slice(0, 16) : value
}

/**
 * Caution banner for sample or synthetic data, and for a source that failed to load.
 * A real warehouse draws nothing: the banner is not repeated on every card.
 * @param status - dataSource(); null while loading.
 * @returns the banner, or null.
 */
export function sourceBanner(status: Pick<DataSourceStatus, 'kind' | 'synthetic' | 'error'> | null | undefined): { kind: 'sample' | 'synthetic' | 'custom'; text: string } | null {
  if (!status) return null
  if (status.error) return { kind: 'custom', text: safeSourceError(status.error) }
  if (status.kind === 'sample') return { kind: 'sample', text: '当前是样例数据，只用于演示，不是真实结算。' }
  if (status.synthetic) return { kind: 'synthetic', text: '当前是合成数据，只用于测试，不是真实结算。' }
  return null
}

function safeSourceError(error: string): string {
  const text = error.trim()
  if (!text || /[/\\]|\.mjs|\.json|data\/library|scripts\//.test(text)) return '数据源暂时不可用，请稍后重试。'
  const chars = Array.from(text)
  const short = chars.length > 24 ? `${chars.slice(0, 24).join('')}…` : text
  return `数据源暂时不可用：${short}`
}

/**
 * One sentence under a release step. Internal extractor names and stiff zero-counts are rewritten.
 * @param detail - the gate detail from the model.
 * @returns the sentence to show.
 */
export function readableGateDetail(detail: string): string {
  const mapped = detail.replace(
    /已映射 (\d+) \/ (\d+) · 已验证 (\d+)(?: · 合成数据上验证 (\d+))?/g,
    (_all, mappedCount: string, total: string, verified: string, synthetic?: string) => (
      synthetic ? `已映射 ${mappedCount}/${total}，合成数据上验证 ${synthetic}` : `已映射 ${mappedCount}/${total}，已验证 ${verified}`
    ),
  )
  return mapped
    .replace(/dsa-subagent/gi, '自动抽取')
    .replace(/\bsubagent\b/gi, '自动抽取')
    .replace(/映射数据未接入/g, '还没接入映射')
    .replace(/已验证 0 · 还没接入映射/g, '还没接入映射')
    .replace(/^未对账$/, '还没有对账')
    .replace(/\s*·\s*·\s*/g, ' · ')
    .replace(/\s*·\s*$/g, '')
    .replace(/^\s*·\s*/g, '')
    .trim()
}
