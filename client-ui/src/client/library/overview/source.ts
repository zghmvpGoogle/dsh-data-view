/** What the overview says about the connected data source: mapping coverage and the latest reconciliation. */
import type { DataSourceStatus, ReconciliationSummary } from '../../remote.ts'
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

/**
 * The 度量字段映射 tile: the connected source's coverage when there is one, else the library's mapping file.
 * @param kpi - library counts.
 * @param coverage - from coverageOf.
 * @returns the tile.
 */
export function mappingTile(kpi: { measures: number; mapped: number; mappingKnown: boolean }, coverage: Coverage | null): Tile {
  if (coverage) {
    const full = coverage.covered === coverage.total && coverage.verified === coverage.covered
    return {
      label: '度量字段映射',
      value: `${coverage.covered} / ${coverage.total}`,
      sub: `${coverage.label} · 已验证 ${coverage.verified} 个${coverage.synthetic ? '（合成数据上）' : ''}`,
      tone: full ? (coverage.synthetic ? 'warn' : 'ok') : 'warn',
    }
  }
  if (!kpi.mappingKnown) return { label: '度量字段映射', value: '—', sub: '没有接数据源，映射数据未接入', tone: 'plain' }
  return { label: '度量字段映射', value: `${kpi.mapped} / ${kpi.measures}`, sub: '映射模板 · 没有接数据源', tone: 'warn' }
}

/** A reconciliation that does not count toward release: built-in sample city or a synthetic warehouse. */
export function practiceRun(latest: Pick<ReconciliationSummary, 'source' | 'synthetic'>): string | null {
  if (latest.source === 'sample') return '样例数据'
  if (latest.synthetic) return '合成数据'
  return null
}

/**
 * The 历史对账 tile.
 * @param latest - the newest reconciliation of the version, if any.
 * @returns the tile.
 */
export function reconcileTile(latest: ReconciliationSummary | undefined): Tile {
  if (!latest) return { label: '历史对账', value: '未对账', sub: '需要官方结算表', tone: 'plain' }
  const practice = practiceRun(latest)
  const head = `${latest.createdAt.slice(0, 10)} · ${latest.agreed} / ${latest.stations} 个站点一致`
  return {
    label: '历史对账',
    value: `${(latest.rate * 100).toFixed(2)}%`,
    sub: practice ? `${head} · ${practice}，只验证工具` : `${head}${latest.passed ? ' · 达标' : ' · 未达 99.5%'}`,
    tone: practice ? 'warn' : latest.passed ? 'ok' : 'bad',
  }
}

/** Gate detail and state for 历史对账: done only when real data met the line. */
export function reconcileGate(latest: ReconciliationSummary): { detail: string; state: 'done' | 'active' } {
  const practice = practiceRun(latest)
  return {
    detail: `${(latest.rate * 100).toFixed(2)}%${practice ? ` · ${practice}` : ''}`,
    state: latest.passed && !practice ? 'done' : 'active',
  }
}
