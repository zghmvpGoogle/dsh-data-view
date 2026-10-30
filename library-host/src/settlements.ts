// Settlement runs (docs/review-2026-10-29.md §6.5): the frozen month of one city that exports, reconciliation,
// diagnosis and simulation read as their baseline, instead of whatever the warehouse holds at the moment.
// A settlement copies one stored run (library hash, engine version, the whole city input and the engine result) into
// <dir>/stl-<12 hex>.json once and never rewrites it, so reading it again gives the same bytes even after the
// warehouse, the mappings or data/runs change. Its state (draft → published → superseded) lives beside it in
// stl-<id>.state.json, an append-only list of transitions. Free of dsh dependencies.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LibraryStore } from './store.ts'
import type { MappingFacts, RunRecord, SettlementCheck, SettlementSummary, SettlementTransition } from './types.ts'

export type { CheckState, MappingFacts, SettlementCheck, SettlementState, SettlementSummary, SettlementTransition } from './types.ts'

/** The frozen file: the summary fields fixed at creation and the run itself. */
interface Frozen extends Omit<SettlementSummary, 'state' | 'history'> {
  format: 1
  run: RunRecord
}

const ID = /^stl-[0-9a-f]{12}$/
const hash = (value: unknown): string => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex')

/** The checks a settlement carries: what a reviewer approves by publishing it. */
export function settlementChecks(store: LibraryStore, run: RunRecord, period: string, mappings: MappingFacts | null): SettlementCheck[] {
  const checks: SettlementCheck[] = []
  const facts = (run.input?.facts ?? {}) as Record<string, unknown>
  const range = facts.range as { from?: unknown; to?: unknown } | undefined
  const synthetic = /合成/.test(String(facts.source ?? '')) || /合成/.test(String(facts.note ?? ''))
  checks.push(run.source === 'sample'
    ? { id: 'source', label: '数据来源', state: 'fail', detail: '样例数据（构造值）不能作为结算批次' }
    : run.scenarioOf
      ? { id: 'source', label: '数据来源', state: 'fail', detail: `模拟场景（基于 ${run.scenarioOf}）不能作为结算批次` }
      : typeof range?.from === 'string'
        ? { id: 'source', label: '数据来源', state: 'fail', detail: `日期区间试算（${String(range.from)} 至 ${String(range.to)}）不是整月，不能作为结算批次` }
        : synthetic
          ? { id: 'source', label: '数据来源', state: 'warning', detail: `${String(facts.source ?? '合成数仓')}：合成数据，不是真实经营数据，只能用于测试和演示` }
          : { id: 'source', label: '数据来源', state: 'pass', detail: run.label })
  const entry = store.entry(run.versionId)
  checks.push(entry?.state === 'current'
    ? { id: 'library', label: '指标库', state: 'pass', detail: `${entry.label}（current）` }
    : { id: 'library', label: '指标库', state: 'fail', detail: `${entry?.label ?? run.versionId} 是 ${entry?.state ?? '未知'} 版本，还有未解决的疑点，不能结算` })
  const review = (run.result?.clauseReview ?? []) as { executor: string; object: string }[]
  checks.push(review.length
    ? { id: 'clauses', label: '执行器条款', state: 'fail', detail: `执行器所依据的条款已变化，需工程复核：${review.map(r => `${r.object}（${r.executor}）`).join('、')}` }
    : { id: 'clauses', label: '执行器条款', state: 'pass', detail: '每个执行器依据的原文都和登记的一致' })
  const open = store.issues(run.versionId).filter((i: any) => i?.status !== 'resolved')
  if (open.length) checks.push({ id: 'issues', label: '库校验疑点', state: 'warning', detail: `${open.length} 个疑点未解决` })
  const keys = new Set<string>()
  for (const trace of Object.values((run.result?.traces ?? {}) as Record<string, { decisionKeys?: string[] }>)) for (const key of trace?.decisionKeys ?? []) keys.add(key)
  const pending = store.pendingKeys(period, [...keys])
  checks.push(pending.length
    ? { id: 'decisions', label: '待确认决策', state: 'warning', detail: `结果依赖 ${pending.length} 条还没人确认的决策：${pending.slice(0, 8).join('、')}${pending.length > 8 ? ' 等' : ''}` }
    : { id: 'decisions', label: '待确认决策', state: 'pass', detail: `用到的 ${keys.size} 条决策都已确认或自动通过` })
  const scores = (run.result?.scores ?? []) as { station: string; total?: { value: unknown; missing?: { detail?: string } } }[]
  const missing = scores.filter(s => typeof s.total?.value !== 'number')
  checks.push(missing.length
    ? { id: 'totals', label: '总分', state: 'warning', detail: `${missing.length} 个站点没有总分：${missing.slice(0, 5).map(s => `${run.stationNames[s.station] ?? s.station}（${s.total?.missing?.detail ?? '缺值'}）`).join('；')}` }
    : { id: 'totals', label: '总分', state: 'pass', detail: `${scores.length} 个站点都有总分` })
  if (mappings) {
    const unverified = mappings.measures - mappings.verified
    checks.push(unverified > 0
      ? { id: 'mappings', label: '字段映射', state: 'warning', detail: `${unverified} 个度量的映射未验证（共 ${mappings.measures} 个）` }
      : { id: 'mappings', label: '字段映射', state: 'pass', detail: `${mappings.measures} 个度量的映射都已验证` })
  }
  return checks
}

export class SettlementStore {
  readonly dir: string
  private readonly store: LibraryStore
  private readonly clock: () => Date

  constructor(store: LibraryStore, dir: string, now?: () => Date) {
    this.store = store
    this.dir = dir
    this.clock = now ?? (() => new Date())
  }

  private file(id: string): string { return join(this.dir, `${id}.json`) }
  private stateFile(id: string): string { return join(this.dir, `${id}.state.json`) }

  private write(file: string, text: string): void {
    mkdirSync(this.dir, { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, text)
    renameSync(tmp, file)
  }

  private frozen(id: string): Frozen | null {
    if (!ID.test(id) || !existsSync(this.file(id))) return null
    return JSON.parse(readFileSync(this.file(id), 'utf8')) as Frozen
  }

  private history(id: string): SettlementTransition[] {
    return existsSync(this.stateFile(id)) ? JSON.parse(readFileSync(this.stateFile(id), 'utf8')) as SettlementTransition[] : []
  }

  private summarize(f: Frozen): SettlementSummary {
    const { format: _format, run: _run, ...fixed } = f
    const history = this.history(f.id)
    return { ...fixed, state: history.at(-1)?.state ?? 'draft', history }
  }

  /**
   * Freeze a stored run as a draft settlement. The same run gives the same settlement (its id is the run's hash).
   * @throws when the run's version is unknown.
   */
  create(run: RunRecord, options: { by: string; mappings?: MappingFacts | null }): SettlementSummary {
    const entry = this.store.entry(run.versionId)
    if (!entry) throw new Error(`没有指标库版本 ${run.versionId}`)
    const id = `stl-${hash(['settlement', run.id]).slice(0, 12)}`
    const known = this.frozen(id)
    if (known) return this.summarize(known)
    const mappings = options.mappings ?? null
    const facts = (run.input?.facts ?? {}) as Record<string, unknown>
    const frozen: Frozen = {
      format: 1, id, city: run.city, period: entry.period, versionId: run.versionId, runId: run.id,
      library: { versionId: run.versionId, hash: run.libraryHash, state: entry.state },
      engine: run.engineVersion ?? 'unknown',
      input: {
        hash: hash(run.input ?? null).slice(0, 16), source: run.source, label: String(facts.source ?? run.label),
        fetchedAt: run.createdAt, stations: run.stations, mappings,
      },
      checks: settlementChecks(this.store, run, entry.period, mappings),
      createdAt: this.clock().toISOString(), createdBy: options.by,
      run: structuredClone(run),
    }
    this.write(this.file(id), JSON.stringify(frozen))
    this.write(this.stateFile(id), JSON.stringify([{ state: 'draft', at: frozen.createdAt, by: options.by }]))
    this.store.audit.record(options.by, 'settlement.create', `settlement:${id}`, { city: run.city, period: entry.period, runId: run.id, checks: frozen.checks.map(c => `${c.id}:${c.state}`) })
    return this.summarize(frozen)
  }

  /** A settlement's summary, or null. */
  get(id: string): SettlementSummary | null {
    const f = this.frozen(id)
    return f ? this.summarize(f) : null
  }

  /** The frozen run of a settlement, exactly as it was when the settlement was created. */
  run(id: string): RunRecord | null {
    return this.frozen(id)?.run ?? null
  }

  /** Settlements newest first; with a city and period only that month's. */
  list(filter?: { city?: string; period?: string }): SettlementSummary[] {
    if (!existsSync(this.dir)) return []
    return readdirSync(this.dir).filter(f => /^stl-[0-9a-f]{12}\.json$/.test(f))
      .flatMap(f => { const s = this.get(f.slice(0, -5)); return s ? [s] : [] })
      .filter(s => (!filter?.city || s.city === filter.city) && (!filter?.period || s.period === filter.period))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
  }

  /** The published settlement of a city's month, or null. */
  published(city: string, period: string): SettlementSummary | null {
    return this.list({ city, period }).find(s => s.state === 'published') ?? null
  }

  /**
   * Publish a draft: the month's published settlement before it becomes superseded.
   * @throws when the settlement is unknown, not a draft, or a check fails.
   */
  publish(id: string, by: string, note?: string): SettlementSummary {
    const s = this.get(id)
    if (!s) throw new Error(`没有结算批次 ${id}`)
    if (s.state !== 'draft') throw new Error(`结算批次 ${id} 是 ${s.state}，只有草稿能发布`)
    const failed = s.checks.filter(c => c.state === 'fail')
    if (failed.length) throw new Error(`结算批次 ${id} 有检查不通过，不能发布：${failed.map(c => `${c.label}：${c.detail}`).join('；')}`)
    const at = this.clock().toISOString()
    const before = this.published(s.city, s.period)
    if (before) this.write(this.stateFile(before.id), JSON.stringify([...before.history, { state: 'superseded', at, by, note: `被 ${id} 取代` }]))
    this.write(this.stateFile(id), JSON.stringify([...s.history, { state: 'published', at, by, ...(note ? { note } : {}) }]))
    this.store.audit.record(by, 'settlement.publish', `settlement:${id}`, { city: s.city, period: s.period, ...(before ? { supersedes: before.id } : {}), ...(note ? { note } : {}) })
    return this.get(id)!
  }
}
