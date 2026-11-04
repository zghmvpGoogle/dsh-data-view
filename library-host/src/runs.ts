// Run store: engine runs persisted to data/runs/<runId>.json (gitignored) so a number can be explained after a reload.
// A run is a pure function of the library document, the engine and the input, so the id is a hash of all three:
// computing the same thing again finds the stored run instead of running the engine, and a changed library or engine
// gives a new run while the old one keeps explaining the numbers it produced. Free of dsh dependencies; the engine
// arrives through `pipeline`, its version through `engineVersion`.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Pipeline } from './proposals.ts'
import type { LibraryStore } from './store.ts'
import { assembleResults, runSynthetic } from './results.ts'
import type { DataService, DataSourceManager, DataSourceStatus, MappingEditor, LibraryDoc, LibraryIndexEntry, RunFetch, RunInput, RunProvenance, RunRecord, RunResults, RunSource, RunSummary, TraceNode, TraceView } from './types.ts'

export interface RunStoreOptions {
  /** Loads the engine; shared with the proposal service so it is imported once. */
  pipeline: () => Promise<Pipeline>
  /** The sample city input, or null when the repository has none. */
  sample: () => any | null
  /** Version of the engine `pipeline` loads (engineVersion(repoRoot)); part of every run id. */
  engineVersion: () => string
  /** Directory the runs are written to. */
  dir: string
  now?: () => Date
}

const hash = (value: unknown): string => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex')
const RUN_ID = /^run-[0-9a-f]{12}$/

const engineVersions = new Map<string, string>()
/**
 * Version of the engine source in a repository: `engine-` and 12 hex of the hash of every file below engine/src,
 * by relative path. Taken once per repository and process, like the engine module the pipeline imports, so a run
 * id names the engine that actually ran even when the files change on disk later.
 * @throws when the repository has no engine/src.
 */
export function engineVersion(repoRoot: string): string {
  const known = engineVersions.get(repoRoot)
  if (known) return known
  const root = join(repoRoot, 'engine/src')
  if (!existsSync(root)) throw new Error(`没有引擎源码 ${root}，算不出引擎版本`)
  const files: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else files.push(full)
    }
  }
  walk(root)
  const digest = createHash('sha256')
  for (const file of files.map(f => relative(root, f)).sort()) digest.update(`${file}\0`).update(readFileSync(join(root, file))).update('\0')
  const version = `engine-${digest.digest('hex').slice(0, 12)}`
  engineVersions.set(repoRoot, version)
  return version
}

/** Status returned when no data service is registered, or the service has no source. */
export function sampleDataStatus(error: string | null = null): DataSourceStatus {
  return {
    kind: 'sample',
    label: '样例数据',
    synthetic: false,
    note: '样例数据（构造值，只用于演示），不是真实经营数据。',
    mappings: { total: 0, measures: 0, verified: 0, file: null, measureIds: [] },
    error,
  }
}

function normalizeInput(input: RunInput, versionId: string): RunInput {
  if (!Array.isArray(input.stations) || input.stations.length === 0) throw new Error('输入需要 stations：至少一个站点')
  if (input.stations.some(s => !s || typeof s.id !== 'string' || typeof s.measures !== 'object' || typeof s.group !== 'object')) throw new Error('每个站点需要 id、group 和 measures')
  return { ...structuredClone(input), versionId }
}

/** The sample city (a Guangzhou month) for another city: same stations, ranking regions renamed to the city. */
export function adaptSample(sample: any, entry: LibraryIndexEntry): RunInput {
  const city = entry.scope.values[0] ?? ''
  const input = structuredClone(sample) as RunInput
  input.versionId = entry.versionId
  for (const station of input.stations) {
    const region = station.group?.['排名区域']
    if (typeof region === 'string' && city) station.group['排名区域'] = region.replace(/^[^-]+-/, `${city}-`)
  }
  return input
}

function fetchFields(fetch: RunFetch): Pick<RunRecord, 'fetchedAt' | 'unmapped'> {
  return { fetchedAt: fetch.fetchedAt, ...(fetch.unmapped.length ? { unmapped: [...fetch.unmapped] } : {}) }
}

export class RunStore {
  private readonly cache = new Map<string, { mtime: number; run: RunRecord }>()
  private readonly clock: () => Date
  readonly store: LibraryStore
  private readonly options: RunStoreOptions
  /** Set by the library service. Null keeps compute() on the sample city. */
  private dataService: DataService | null = null

  constructor(store: LibraryStore, options: RunStoreOptions) {
    this.store = store
    this.options = options
    this.clock = options.now ?? (() => new Date())
  }

  /** Register (or clear) the adapter that supplies warehouse input when compute() is given none. */
  setDataService(service: DataService | null): void {
    this.dataService = service
  }

  /** Connected source, or the sample status when nothing is registered. */
  dataSource(): Promise<DataSourceStatus> {
    return this.dataService ? this.dataService.status() : Promise.resolve(sampleDataStatus())
  }

  /** The 数据源 page's connections. Fails when the tools are not loaded, since they own the connections. */
  sources(): DataSourceManager {
    const manager = this.dataService?.sources
    if (!manager) throw new Error('数据源管理没有加载（@dsa/tools 未启动），不能配置数据源')
    return manager
  }

  /** The field mapping editor. Fails when the tools are not loaded, since they own the data source. */
  mappingEditor(): MappingEditor {
    const editor = this.dataService?.mappingEditor
    if (!editor) throw new Error('映射编辑没有加载（@dsa/tools 未启动），不能建映射')
    return editor
  }

  /** The newest month the connected source holds, or null (sample city, or no month column mapped). */
  async latestDataMonth(): Promise<string | null> {
    try { return (await this.dataService?.latestMonth?.()) ?? null } catch { return null }
  }

  /** Field mappings in use: the connected source's, else the library's mapping file. */
  async mappings(): Promise<Record<string, any>[]> {
    return (await this.dataService?.mappings?.()) ?? this.store.mappings()
  }

  /** Health card of one version, or null on the sample city. Unknown versions throw. */
  async health(versionId: string): Promise<any | null> {
    if (!this.dataService) return null
    const entry = this.store.resolveVersion(versionId)
    if (!entry) throw new Error(`没有指标库版本 ${versionId}`)
    return this.dataService.health(entry)
  }

  /** Table view of a stored run, or null. */
  results(runId: string): RunResults | null {
    const run = this.get(runId)
    return run ? assembleResults(run, this.store.doc(run.versionId)) : null
  }

  /**
   * Where a stored run's numbers came from, for a card (docs/foundation-plan.md F2.4). The label is the source's name
   * (the run label before its first ` · `), the partial counts are the 考核结果 view's.
   * @param baseline - settlement when the run is the month's published settlement.
   */
  provenance(runId: string, baseline: 'trial' | 'settlement' = 'trial'): RunProvenance | null {
    const run = this.get(runId)
    if (!run) return null
    const label = run.label.split(' · ')[0] ?? run.label
    const kind = run.source === 'sample' ? 'sample' : run.source === 'custom' ? 'custom' : runSynthetic(run) ? 'synthetic' : 'warehouse'
    const partial = run.source === 'warehouse' ? assembleResults(run, this.store.doc(run.versionId)).partial : null
    return {
      kind, label, baseline,
      ...(run.fetchedAt && run.source === 'warehouse' ? { fetchedAt: run.fetchedAt } : {}),
      ...(partial ? { partial } : {}),
    }
  }

  get dir(): string { return this.options.dir }
  private path(id: string): string { return join(this.options.dir, `${id}.json`) }

  private summary(run: RunRecord): RunSummary {
    const { stationNames: _names, result: _result, input: _input, ...summary } = run
    return summary
  }

  /** Explicit input stays custom. Omitted input uses the data service when it returns stations, else the sample city. */
  private async resolveInput(entry: LibraryIndexEntry, doc: LibraryDoc, input: RunInput | undefined, refresh = false): Promise<{ city: RunInput; source: RunSource; label: string; fetch?: RunFetch }> {
    if (input !== undefined) {
      // an input read from the warehouse names its source (facts.source), so the tools' runs and the page's agree
      const city = normalizeInput(input, entry.versionId)
      const fact = typeof city.facts?.source === 'string' ? city.facts.source.trim() : ''
      return fact ? { city, source: 'warehouse', label: fact } : { city, source: 'custom', label: '' }
    }
    const data = this.dataService
    if (data) {
      const fetched = await data.input(entry, doc, refresh ? { refresh: true } : undefined)
      if (fetched) {
        const city = normalizeInput(fetched.input, entry.versionId)
        const fact = typeof city.facts?.source === 'string' ? city.facts.source.trim() : ''
        let label = fact
        if (!label) {
          try { label = (await data.status()).label } catch { label = '数仓' }
        }
        return { city, source: 'warehouse', label, ...(fetched.fetch ? { fetch: fetched.fetch } : {}) }
      }
    }
    const sample = this.options.sample()
    if (!sample) throw new Error('数据仓库里没有样例城市（engine/fixtures/sample-city.json），没有可算的数据')
    return { city: adaptSample(sample, entry), source: 'sample', label: '样例数据' }
  }

  /**
   * Run the engine for a version, or return the stored run of the same library and input.
   * @param input - a city-month input; omitted asks the data service, then falls back to the sample city.
   * @param options - `scenarioOf`: the run this input is a what-if edit of; the new run keeps that run's source and says it is a scenario.
   * @throws when the version is unknown, the repository has no sample city for an omitted input, or the input is malformed.
   */
  async compute(versionId: string, input?: RunInput, options?: { scenarioOf?: string; refresh?: boolean; fetch?: RunFetch }): Promise<RunSummary> {
    const entry = this.store.resolveVersion(versionId)
    const doc = entry ? this.store.doc(entry.versionId) : null
    if (!entry || !doc) throw new Error(`没有指标库版本 ${versionId}`)
    const resolved = await this.resolveInput(entry, doc, input, options?.refresh === true)
    const fetch = options?.fetch ?? resolved.fetch
    const base = options?.scenarioOf ? this.get(options.scenarioOf) : null
    if (options?.scenarioOf && !base) throw new Error(`模拟的基线运行 ${options.scenarioOf} 不存在`)
    const { city } = resolved
    const source = base ? base.source : resolved.source
    const libraryHash = hash(doc).slice(0, 16)
    const engine = this.options.engineVersion()
    const id = `run-${hash([entry.versionId, libraryHash, engine, city]).slice(0, 12)}`
    const stored = this.get(id)
    if (stored) return this.summary(fetch && !base ? this.noteFetch(stored, fetch) : stored)

    const { runCity } = await this.options.pipeline()
    const result = runCity(structuredClone(doc), structuredClone(city))
    const cityName = entry.scope.values.join('、')
    // A warehouse fetch sets facts.source to the data-source label; the id still hashes the whole input.
    // An explicit input stays `custom` even when it came from the same warehouse, so the hash matches.
    const factSource = typeof city.facts?.source === 'string' ? city.facts.source.trim() : ''
    const plainLabel = source === 'sample' ? '样例数据' : source === 'warehouse' ? (factSource || resolved.label || '数仓') : (factSource || '自定义数据')
    const sourceLabel = base ? `模拟场景（基于 ${base.id}，${base.label.split(' · ')[0]}）` : plainLabel
    const run: RunRecord = {
      id, versionId: entry.versionId, city: cityName, createdAt: this.clock().toISOString(), source,
      label: `${sourceLabel} · ${cityName} · ${city.stations.length} 个站点`,
      stations: city.stations.length, traces: Object.keys(result.traces).length, libraryHash, engineVersion: engine, logSeq: doc.changeLog?.at(-1)?.seq ?? 0,
      ...(base ? { scenarioOf: base.id } : {}),
      ...(fetch && !base ? fetchFields(fetch) : {}),
      stationNames: Object.fromEntries(city.stations.map(s => [s.id, s.name ?? s.id])), result, input: city,
    }
    mkdirSync(this.options.dir, { recursive: true })
    const tmp = `${this.path(id)}.tmp`
    writeFileSync(tmp, JSON.stringify(run))
    renameSync(tmp, this.path(id))
    return this.summary(run)
  }

  /** The same data fetched again: the stored run keeps its numbers and moves its fetch time (a newer fetch only). */
  private noteFetch(run: RunRecord, fetch: RunFetch): RunRecord {
    if (run.fetchedAt && run.fetchedAt >= fetch.fetchedAt) return run
    const next: RunRecord = { ...run, ...fetchFields(fetch) }
    if (!fetch.unmapped.length) delete next.unmapped
    const tmp = `${this.path(run.id)}.tmp`
    writeFileSync(tmp, JSON.stringify(next))
    renameSync(tmp, this.path(run.id))
    return next
  }

  /**
   * Put a run back under its id (a settlement's frozen run when data/runs was cleared), so tools that load runs by id
   * read it. A stored run of that id is left as it is: the id is a hash of what it holds.
   */
  restore(run: RunRecord): void {
    if (!RUN_ID.test(run.id) || existsSync(this.path(run.id))) return
    mkdirSync(this.options.dir, { recursive: true })
    const tmp = `${this.path(run.id)}.tmp`
    writeFileSync(tmp, JSON.stringify(run))
    renameSync(tmp, this.path(run.id))
  }

  /** A stored run, or null. Cached until the file changes. */
  get(id: string): RunRecord | null {
    if (!RUN_ID.test(id)) return null
    const file = this.path(id)
    let mtime: number
    try { mtime = statSync(file).mtimeMs } catch { this.cache.delete(id); return null }
    const hit = this.cache.get(id)
    if (hit?.mtime === mtime) return hit.run
    try {
      const run = JSON.parse(readFileSync(file, 'utf8')) as RunRecord
      this.cache.set(id, { mtime, run })
      return run
    } catch { return null }
  }

  /** Stored runs, newest first. */
  list(): RunSummary[] {
    if (!existsSync(this.options.dir)) return []
    return readdirSync(this.options.dir).filter(f => /^run-[0-9a-f]{12}\.json$/.test(f))
      .flatMap(f => { const run = this.get(f.slice(0, -5)); return run ? [this.summary(run)] : [] })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
  }

  /** The explain tree of one trace of a run, with the library names and the scheme text of the root object. */
  async trace(runId: string, traceId: string): Promise<TraceView | null> {
    const run = this.get(runId)
    if (!run) return null
    const { explain } = await this.options.pipeline()
    const node = explain(run.result.traces, traceId) as TraceNode | null
    if (!node) return null
    const doc = this.store.doc(run.versionId)
    const names: Record<string, string> = {}
    const keys = new Set<string>()
    const walk = (n: TraceNode): void => {
      keys.add(n.object)
      for (const k of n.decisionKeys) keys.add(`decision:${k}`)
      n.children.forEach(walk)
    }
    walk(node)
    const decisionKeys = [...keys].filter(k => k.startsWith('decision:')).map(k => k.slice(9)).sort()
    if (doc) {
      for (const { object } of this.store.objects(doc)) if (object?.id && keys.has(object.id)) names[object.id] = object.name ?? object.item ?? object.id
    }
    const view = doc && node.object ? this.store.object(run.versionId, node.object) : null
    const stationId = traceId.split('/')[0] ?? ''
    return {
      runId, traceId, versionId: run.versionId, city: run.city, createdAt: run.createdAt, source: run.source, label: run.label,
      station: run.stationNames[stationId] !== undefined ? { id: stationId, name: run.stationNames[stationId]! } : null,
      node, names, sources: view?.sources ?? [], decisionKeys,
    }
  }
}
