// The results a conversation showed, one file per conversation in the state directory (session-results/<session>.json).
// A snapshot is part of the conversation record, like the card meta in the session log, so it keeps its numbers;
// a saved board keeps only recipes (boards.ts). The right-hand 结果 tab reads snapshots by ref, so it survives a
// reload and works for turns the transcript has not mounted. docs/board-redesign-plan.md §3.1.
import { createHash, randomBytes } from 'node:crypto'
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { LibraryStore } from './store.ts'
import type { JsonValue, Recipe, RerunOutcome, RerunnableTool, ResultEntry, ResultFile, ResultSnapshot } from './types.ts'

const FORMAT = 'dsa-results/1'
const DIR = 'session-results'

/** Tools whose result can be computed again from its recipe, without the model. */
export const RERUNNABLE_TOOLS: readonly RerunnableTool[] = [
  'metric_compute', 'score_compute', 'metric_query', 'station_rank', 'grade_distribution', 'station_diagnose',
  'score_simulate', 'reconcile', 'sql_query', 'answer',
]

export interface ResultStoreOptions {
  /** Snapshots kept per conversation; the oldest go first. Default 30. */
  perSession?: number
  /** Conversation files kept in all; the least recently written go first. Default 300. */
  sessions?: number
  /** A snapshot whose meta is larger than this many characters keeps only the first `rows` rows of each table. Default 512K. */
  maxChars?: number
  /** Rows kept per table when a snapshot is cut. Default 500. */
  rows?: number
  now?: () => Date
}

/** File name of a conversation: readable when safe, else a hash (session ids are opaque strings). */
export function sessionFile(sessionId: string): string {
  const safe = /^[A-Za-z0-9_.-]{1,80}$/u.test(sessionId) && !sessionId.startsWith('.')
  return `${DIR}/${safe ? sessionId : `h-${createHash('sha256').update(sessionId).digest('hex').slice(0, 24)}`}.json`
}

/** Cut every `rows` array of the meta to its first `keep` rows; returns whether anything was cut. */
function cutTables(value: JsonValue, keep: number): { value: JsonValue; cut: boolean } {
  if (Array.isArray(value)) {
    let cut = false
    const items = value.map(item => {
      const next = cutTables(item, keep)
      cut ||= next.cut
      return next.value
    })
    return { value: items, cut }
  }
  if (value && typeof value === 'object') {
    let cut = false
    const out: { [key: string]: JsonValue } = {}
    for (const [key, item] of Object.entries(value)) {
      if (key === 'rows' && Array.isArray(item) && item.length > keep) {
        out[key] = item.slice(0, keep).map(row => cutTables(row, keep).value)
        cut = true
        continue
      }
      const next = cutTables(item, keep)
      cut ||= next.cut
      out[key] = next.value
    }
    return { value: out, cut }
  }
  return { value, cut: false }
}

/** The results of every conversation, newest last in each file. */
export class ResultStore {
  readonly store: LibraryStore
  private readonly perSession: number
  private readonly sessions: number
  private readonly maxChars: number
  private readonly rows: number
  private readonly clock: () => Date

  constructor(store: LibraryStore, options: ResultStoreOptions = {}) {
    this.store = store
    this.perSession = options.perSession ?? 30
    this.sessions = options.sessions ?? 300
    this.maxChars = options.maxChars ?? 512 * 1024
    this.rows = options.rows ?? 500
    this.clock = options.now ?? (() => new Date())
  }

  /**
   * Keep one result of a conversation.
   * @param input - the conversation, the tool, its title and card meta, and the recipe when it can be rerun.
   * @returns the stored snapshot (its `ref` goes into the card meta as `resultRef`).
   */
  record(input: Omit<ResultSnapshot, 'ref' | 'createdAt' | 'truncated'>): ResultSnapshot {
    if (!input.sessionId) throw new Error('结果快照需要对话 id')
    const { tables: given, ...rest } = input
    let meta = input.meta
    let tables = given as JsonValue | undefined
    let truncated = false
    if (JSON.stringify([meta, tables ?? null]).length > this.maxChars) {
      const a = cutTables(meta, this.rows)
      const b = tables === undefined ? { value: undefined, cut: false } : cutTables(tables, this.rows)
      meta = a.value
      tables = b.value
      truncated = a.cut || b.cut
    }
    const snapshot: ResultSnapshot = {
      ...rest,
      meta,
      ...(tables !== undefined ? { tables: tables as NonNullable<ResultSnapshot['tables']> } : {}),
      ref: `rs_${randomBytes(6).toString('hex')}`,
      createdAt: this.clock().toISOString(),
      ...(truncated ? { truncated } : {}),
    }
    const file = this.read(input.sessionId)
    file.results = [...file.results, snapshot].slice(-this.perSession)
    this.store.writeState(sessionFile(input.sessionId), `${JSON.stringify(file)}\n`)
    this.prune(input.sessionId)
    return snapshot
  }

  /** The results of a conversation, oldest first, without their meta. */
  list(sessionId: string): ResultEntry[] {
    return this.read(sessionId).results.map(({ meta: _meta, recipe, tables: _tables, ...rest }) => ({ ...rest, rerunnable: Boolean(recipe) }))
  }

  /** One result, or null when it was cleared or never existed. */
  get(sessionId: string, ref: string): ResultSnapshot | null {
    return this.read(sessionId).results.find(result => result.ref === ref) ?? null
  }

  private read(sessionId: string): ResultFile {
    try {
      const parsed = JSON.parse(readFileSync(this.store.statePath(sessionFile(sessionId)), 'utf8')) as ResultFile
      if (parsed?.format !== FORMAT || parsed.sessionId !== sessionId || !Array.isArray(parsed.results)) return { format: FORMAT, sessionId, results: [] }
      return { format: FORMAT, sessionId, results: parsed.results.filter(r => r && typeof r.ref === 'string') }
    } catch {
      return { format: FORMAT, sessionId, results: [] }
    }
  }

  /** Drop the least recently written conversation files beyond the cap; never the one just written. */
  private prune(keep: string): void {
    const dir = join(this.store.stateDir, DIR)
    let names: string[]
    try { names = readdirSync(dir).filter(name => name.endsWith('.json')) } catch { return }
    if (names.length <= this.sessions) return
    const mine = sessionFile(keep).slice(DIR.length + 1)
    const aged = names.filter(name => name !== mine).map(name => {
      try { return { name, at: statSync(join(dir, name)).mtimeMs } } catch { return { name, at: 0 } }
    }).sort((a, b) => a.at - b.at)
    for (const { name } of aged.slice(0, names.length - this.sessions)) rmSync(join(dir, name), { force: true })
  }
}

/** Computes one tool's recipe again. `versionId` replaces the recipe's (another month or city). */
/** `live` reads the warehouse now even when the recipe's baseline is a published settlement (按当前数据试算). */
/** `tables` is the tool tables this call registered, same shape as ResultSnapshot.tables. */
export type RerunRunner = (recipe: Recipe, scope: { versionId?: string; live?: boolean }) => Promise<{ meta?: JsonValue; reason?: string; versionId?: string; runId?: string; tables?: RerunOutcome['tables'] }>

/**
 * Runners by tool, registered by @dsa/tools (the host cannot import the tools: they depend on it). The same pattern
 * as ProposalService.addReviewer. At most `parallel` recipes run at once; the rest wait their turn.
 */
export class RerunRegistry {
  private readonly runners = new Map<string, RerunRunner>()
  private readonly clock: () => Date
  private readonly parallel: number
  /** Rows kept per table when a rerun's table is longer. Same default as ResultStore. */
  private readonly rows: number
  private running = 0
  private readonly waiting: (() => void)[] = []

  constructor(options: { parallel?: number; now?: () => Date; rows?: number } = {}) {
    this.parallel = Math.max(1, options.parallel ?? 2)
    this.rows = options.rows ?? 500
    this.clock = options.now ?? (() => new Date())
  }

  /** Register the runner of one tool; returns a disposer. */
  register(tool: string, runner: RerunRunner): () => void {
    this.runners.set(tool, runner)
    return () => { if (this.runners.get(tool) === runner) this.runners.delete(tool) }
  }

  /** Whether a runner is registered for the tool. */
  has(tool: string): boolean {
    return this.runners.has(tool)
  }

  /**
   * Compute a recipe again. Failures come back as `{ ok: false, reason }` in words, never as a thrown error.
   * The runner's tables go on the outcome as they are. A table longer than the row cap (default 500, the same cap a
   * snapshot uses) keeps its first rows and the outcome is marked `truncated`.
   * @param recipe - what to compute.
   * @param scope - another version to compute it on; `live` computes on the current warehouse data instead of the
   *   published settlement's frozen run (按当前数据试算).
   */
  async run(recipe: Recipe, scope: { versionId?: string; live?: boolean } = {}): Promise<RerunOutcome> {
    const runner = this.runners.get(recipe.tool)
    const at = () => this.clock().toISOString()
    if (!runner) return { ok: false, reason: '这类结果暂时不能重算', at: at() }
    await this.slot()
    try {
      const out = await runner(recipe, scope)
      if (out.reason || out.meta === undefined) return { ok: false, reason: out.reason ?? '重算没有得到结果', at: at(), ...(out.versionId ? { versionId: out.versionId } : {}) }
      const cut = out.tables === undefined ? undefined : cutTables(out.tables as unknown as JsonValue, this.rows)
      return {
        ok: true,
        meta: out.meta,
        at: at(),
        ...(out.versionId ? { versionId: out.versionId } : {}),
        ...(out.runId ? { runId: out.runId } : {}),
        ...(cut ? { tables: cut.value as NonNullable<RerunOutcome['tables']> } : {}),
        ...(cut?.cut ? { truncated: true } : {}),
      }
    } catch (error) {
      return { ok: false, reason: error instanceof Error && error.message ? error.message : '重算失败', at: at() }
    } finally {
      // hand the slot straight to the next waiter, so a new caller cannot slip in between
      const next = this.waiting.shift()
      if (next) next()
      else this.running -= 1
    }
  }

  private async slot(): Promise<void> {
    if (this.running < this.parallel) {
      this.running += 1
      return
    }
    await new Promise<void>(resolve => { this.waiting.push(resolve) })
  }
}
