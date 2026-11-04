// The tool loop's side of conversation results (docs/board-redesign-plan.md §3, §5.2): after a call of a result tool,
// link the tables it made to its recipe, keep a snapshot of the card in the host's result store, and put the
// snapshot's ref into the card meta. Also the rerun runners the host calls to compute a recipe again: the same tool
// bodies, in a conversation scope of their own, so a rerun never adds tables to the user's conversation.
import { randomBytes } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue, Recipe, RunRecord } from '@dsa/library-host'
import type { ToolOutcome } from './handlers.ts'
import { isRerunnable, linkRefs, recipeOf, refMark, refsSince, titleOf } from './recipe.ts'
import { baselineOf, onLiveData, type RunServices } from './run-util.ts'
import { currentSession, inSession } from './session-scope.ts'
import { toolTable } from './tool-tables.ts'
import { withFreshData } from './warehouse.ts'

/** Tools whose card is a result the 结果 tab can show: the rerunnable ones and v1 render (snapshot only, §3.2). */
export const RESULT_TOOLS = new Set(['metric_compute', 'score_compute', 'metric_query', 'station_rank', 'grade_distribution',
  'station_diagnose', 'score_simulate', 'reconcile', 'sql_query', 'answer', 'render'])

type Service = Context['dsaLibrary']
type Run = (service: Service, args: Readonly<Record<string, unknown>>, exec: ToolRunContext, ctx: Context) => ToolOutcome | Promise<ToolOutcome>

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

function runOf(service: Service, outcome: ToolOutcome): RunRecord | null {
  const meta = outcome.meta as { runId?: unknown } | undefined
  const id = str(meta?.runId) || str(outcome.value.runId) || str(outcome.value.baselineRunId)
  return id ? service.runStore.get(id) : null
}

function baseline(service: Service, run: RunRecord | null): Recipe['baseline'] {
  if (!run) return { kind: 'trial' }
  if (run.source === 'sample') return { kind: 'sample' }
  const found = baselineOf(service as unknown as RunServices, run)
  return found?.kind === 'settlement' ? { kind: 'settlement', id: found.settlement.id } : { kind: 'trial' }
}

/**
 * Tool tables behind these refs, in the same order: `{ id, columns, rows }`, the shape a snapshot stores.
 * A ref that is not a tool table (a query result) is left out.
 */
function tablesOf(refs: readonly string[]) {
  return refs.map(id => toolTable(id)).filter(t => t !== null).map(t => ({ id: t.id, columns: t.columns, rows: t.rows }))
}

/**
 * Run one tool call and, for a result tool inside a conversation, record its result.
 * Must be called inside the call's conversation scope (inSession).
 * @param record - false outside a conversation (a script or a test): recipes are still linked, nothing is stored.
 */
/**
 * The card meta with `provenance` (docs/foundation-plan.md F2.4): where the run's numbers came from, when they were
 * fetched, whether the result is incomplete, and whether it is the published settlement. A meta without a run is kept.
 */
export function withProvenance(service: Service, meta: ToolOutcome['meta'], run: RunRecord | null): ToolOutcome['meta'] {
  if (!meta || !run || typeof service.runStore?.provenance !== 'function') return meta
  const base = baseline(service, run)
  const provenance = service.runStore.provenance(run.id, base.kind === 'settlement' ? 'settlement' : 'trial')
  return provenance ? { ...meta, provenance } as unknown as ToolOutcome['meta'] : meta
}

export async function runAndRecord(tool: string, run: () => ToolOutcome | Promise<ToolOutcome>, args: Readonly<Record<string, unknown>>, service: Service, record: boolean): Promise<ToolOutcome> {
  if (!RESULT_TOOLS.has(tool)) return await run()
  const mark = refMark()
  const raw = await run()
  if (!raw.meta || raw.value.found === false || raw.value.error) return raw
  const loaded = runOf(service, raw)
  const outcome = { ...raw, meta: withProvenance(service, raw.meta, loaded) }
  const versionId = loaded?.versionId ?? (str(outcome.value.versionId) || undefined)
  const recipe = isRerunnable(tool) ? recipeOf({ tool, args, value: outcome.value, ...(versionId ? { versionId } : {}), baseline: baseline(service, loaded) }) : null
  const refs = refsSince(mark)
  if (recipe) {
    const result = str(outcome.value.resultId)
    linkRefs(result ? [...refs, result] : refs, recipe)
  }
  const tables = tablesOf(refs)
  const session = currentSession()
  if (!record || !session || !service.resultStore) return outcome
  try {
    const snapshot = service.resultStore.record({
      sessionId: session,
      tool,
      title: titleOf(tool, outcome.meta),
      meta: outcome.meta as unknown as JsonValue,
      ...(versionId ? { versionId } : {}),
      ...(loaded ? { runId: loaded.id } : {}),
      ...(recipe ? { recipe } : {}),
      ...(tables.length ? { tables: tables as unknown as { id: string; columns: JsonValue; rows: JsonValue }[] } : {}),
    })
    return { ...outcome, meta: { ...outcome.meta, resultRef: snapshot.ref } as unknown as ToolOutcome['meta'] }
  } catch {
    // a snapshot that cannot be written costs the 结果 tab this result, never the answer
    return outcome
  }
}

/** The reason a failed tool outcome gives, in words. */
function reasonOf(outcome: ToolOutcome): string {
  const v = outcome.value as { error?: unknown; message?: unknown; reason?: unknown }
  return str(v.error) || str(v.message) || str(v.reason) || '重算没有得到结果'
}

/** Arguments of a recipe on another version: the version replaced, the city dropped (the version names it). */
function argsFor(recipe: Recipe, versionId?: string): Record<string, unknown> {
  const args: Record<string, unknown> = { ...recipe.args }
  if (versionId) {
    args.versionId = versionId
    delete args.city
  }
  return args
}

/**
 * The body a rerun uses for each tool name. A name defined once per reply mode (station_diagnose, score_simulate:
 * a step card in render mode, an answer card in answer mode) takes the current mode's body, so a snapshot made in
 * this mode comes back as the same kind of card; the other mode's body is used only for a name the current mode lacks.
 * A snapshot made in the other mode and rerun after a mode switch can still come back as the other kind of card.
 */
export function rerunBodies<R>(tools: readonly { name: string; mode?: 'render' | 'answer'; run: R }[], mode: 'render' | 'answer'): Map<string, R> {
  const bodies = new Map<string, R>()
  for (const tool of tools) if (tool.mode !== undefined && tool.mode !== mode && !bodies.has(tool.name)) bodies.set(tool.name, tool.run)
  for (const tool of tools) if (tool.mode === undefined || tool.mode === mode) bodies.set(tool.name, tool.run)
  return bodies
}

/**
 * Register a rerun runner for every rerunnable tool with the host.
 * @param tools - the tool bodies by name.
 * @returns the disposers.
 */
export function registerRerunners(ctx: Context, tools: ReadonlyMap<string, Run>): (() => void)[] {
  const service = ctx.dsaLibrary
  if (!service.rerun) return []
  const fakeExec = (scope: string) => ({ agent: { id: scope }, callId: `rerun-${scope}` }) as unknown as ToolRunContext

  // one recipe, inside the current (rerun) scope; returns the outcome and the refs it made, in order
  const once = async (recipe: Recipe, versionId: string | undefined, scope: string): Promise<{ outcome: ToolOutcome; refs: string[] } | { reason: string }> => {
    const body = tools.get(recipe.tool)
    if (!body) return { reason: '这类结果暂时不能重算' }
    if (recipe.tool === 'answer') return answerOnce(recipe, versionId, scope)
    const mark = refMark()
    const outcome = await body(service, argsFor(recipe, versionId), fakeExec(scope), ctx)
    if (outcome.value.found === false || outcome.value.error || !outcome.meta) return { reason: reasonOf(outcome) }
    return { outcome, refs: refsSince(mark) }
  }

  // an answer: each distinct source once, then the answer with the cited ids mapped to the new ones
  const answerOnce = async (recipe: Recipe, versionId: string | undefined, scope: string): Promise<{ outcome: ToolOutcome; refs: string[] } | { reason: string }> => {
    const body = tools.get('answer')
    if (!body || !recipe.sources?.length) return { reason: '这个回答没有可重算的来源' }
    const made = new Map<string, string[]>()
    const mapped = new Map<string, string>()
    for (const source of recipe.sources) {
      const key = JSON.stringify(source.recipe)
      if (!made.has(key)) {
        const got = await once(source.recipe, versionId, scope)
        if ('reason' in got) return got
        made.set(key, got.refs)
      }
      const fresh = made.get(key)![source.index]
      if (!fresh) return { reason: '来源的表格结构变了，回答不能按原样重算' }
      mapped.set(source.ref, fresh)
    }
    let text = JSON.stringify(argsFor(recipe, versionId))
    for (const [old, fresh] of mapped) text = text.split(old).join(fresh)
    const mark = refMark()
    const outcome = await body(service, JSON.parse(text) as Record<string, unknown>, fakeExec(scope), ctx)
    if (outcome.value.found === false || outcome.value.error || !outcome.meta) return { reason: reasonOf(outcome) }
    return { outcome, refs: refsSince(mark) }
  }

  const disposers: (() => void)[] = []
  for (const name of tools.keys()) {
    if (!isRerunnable(name)) continue
    disposers.push(service.rerun.register(name, async (recipe, scope) => {
      const id = `rerun:${randomBytes(6).toString('hex')}`
      // a rerun is a user's 重算: it reads the source again, once per city (docs/foundation-plan.md F1.2)
      return await withFreshData(() => inSession(id, async () => {
        const got = scope.live ? await onLiveData(() => once(recipe, scope.versionId, id)) : await once(recipe, scope.versionId, id)
        if ('reason' in got) return { reason: got.reason, ...(scope.versionId ? { versionId: scope.versionId } : {}) }
        const loaded = runOf(service, got.outcome)
        // got.refs is this call's. An answer's are the tables answerOnce registered itself, not the sources it reran.
        const tables = tablesOf(got.refs)
        return {
          meta: withProvenance(service, got.outcome.meta, loaded) as unknown as JsonValue,
          ...(tables.length ? { tables } : {}),
          ...(loaded ? { runId: loaded.id, versionId: loaded.versionId } : scope.versionId ? { versionId: scope.versionId } : {}),
        }
      }))
    }))
  }
  return disposers
}
