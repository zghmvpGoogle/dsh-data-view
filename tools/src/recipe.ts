// Recipes of conversation results (docs/board-redesign-plan.md §3.2): how to compute a result again without the model.
// The tool loop (index.ts) builds one after every call of a rerunnable tool, links it to the tool tables and query
// results the call made (an answer that cites them later lists them as its sources), and keeps a snapshot of the card
// in the host's result store. Recipes go into the card meta only, never into the value the model reads.
import type { JsonValue, Recipe, RerunnableTool } from '@dsa/library-host'
import { parseResultId } from './run-util.ts'
import { currentSession } from './session-scope.ts'
import { sessionToolTables } from './tool-tables.ts'
import { sqlResultsFor } from './sql-results.ts'

/** Arguments a rerun drops: they point at runs and results of that day, and a rerun computes on the data of its own day. */
const RUN_BOUND = new Set(['runId', 'resultId'])

/** Kept recipes by table, query result or compute result id (newest last); every conversation shares the cap. */
const BY_REF = new Map<string, { recipe: Recipe; index: number; session: string }>()
const REFS = 1024

/** Same list as RERUNNABLE_TOOLS in library-host/src/session-results.ts (the host is not imported at run time here). */
const RERUNNABLE: readonly RerunnableTool[] = [
  'metric_compute', 'score_compute', 'metric_query', 'station_rank', 'grade_distribution', 'station_diagnose',
  'score_simulate', 'reconcile', 'sql_query', 'answer',
]

export const isRerunnable = (tool: string): tool is RerunnableTool => (RERUNNABLE as readonly string[]).includes(tool)

function json(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined
  try { return JSON.parse(JSON.stringify(value)) as JsonValue } catch { return undefined }
}

/**
 * Normalized arguments of a call: run-bound ids dropped (a result id becomes the metric or rule it names), the
 * version resolved, empty values left out.
 * @param args - the call's arguments.
 * @param versionId - the version the call actually used, when known.
 */
export function normalizeArgs(args: Readonly<Record<string, unknown>>, versionId?: string): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {}
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null || value === '') continue
    if (RUN_BOUND.has(key)) {
      const parsed = key === 'resultId' ? parseResultId(value) : null
      if (parsed?.kind === 'res' && args.metric === undefined) out.metric = parsed.object
      if (parsed?.kind === 'sc' && args.rule === undefined) out.rule = parsed.object
      continue
    }
    const copy = json(value)
    if (copy !== undefined) out[key] = copy
  }
  if (versionId) {
    out.versionId = versionId
    delete out.city
  }
  return out
}

/** Ids of the tables and query results the current conversation holds, to tell which ones a call made. */
export function refMark(): { tables: Set<string>; sql: Set<string> } {
  const session = currentSession()
  return { tables: new Set(sessionToolTables().map(t => t.id)), sql: new Set(sqlResultsFor(session).map(r => r.id)) }
}

/** Tables and query results made since `mark`, oldest first, each with its position in that call. */
export function refsSince(mark: { tables: Set<string>; sql: Set<string> }): string[] {
  const session = currentSession()
  const tables = sessionToolTables().filter(t => !mark.tables.has(t.id)).map(t => t.id).reverse()
  const sql = sqlResultsFor(session).filter(r => !mark.sql.has(r.id)).map(r => r.id)
  return [...tables, ...sql]
}

/**
 * Remember which recipe made these refs; `index` is the order the call made them in, so a rerun of the same recipe
 * finds the matching new table.
 */
export function linkRefs(refs: readonly string[], recipe: Recipe): void {
  const session = currentSession()
  refs.forEach((ref, index) => {
    BY_REF.delete(ref)
    BY_REF.set(ref, { recipe, index, session })
  })
  while (BY_REF.size > REFS) {
    const oldest = BY_REF.keys().next().value
    if (oldest === undefined) break
    BY_REF.delete(oldest)
  }
}

/** The recipe that made a table, query result or compute result of this conversation, with its position in that call. */
export function recipeOfRef(ref: string): { recipe: Recipe; index: number } | null {
  const hit = BY_REF.get(ref)
  return hit && (hit.session === '' || hit.session === currentSession()) ? { recipe: hit.recipe, index: hit.index } : null
}

/** Ids an answer or render cites: its value lists them under `cited`. */
function citedOf(value: Readonly<Record<string, unknown>>): string[] {
  return Array.isArray(value.cited) ? value.cited.filter((id): id is string => typeof id === 'string') : []
}

export interface RecipeInput {
  tool: string
  args: Readonly<Record<string, unknown>>
  value: Readonly<Record<string, unknown>>
  versionId?: string
  baseline: Recipe['baseline']
}

/**
 * The recipe of one call, or null when the tool cannot be rerun or a cited source has no recipe.
 * An answer is rerunnable only when every table it cites has a recipe: otherwise part of it would be numbers the
 * rerun cannot reproduce.
 */
export function recipeOf(input: RecipeInput): Recipe | null {
  if (!isRerunnable(input.tool)) return null
  const args = normalizeArgs(input.args, input.versionId)
  const from = typeof args.from === 'string' ? args.from : null
  const to = typeof args.to === 'string' ? args.to : null
  const base: Recipe = {
    tool: input.tool,
    args,
    baseline: input.baseline,
    ...(input.versionId ? { versionId: input.versionId } : {}),
    ...(from ? { range: { from, to: to ?? from } } : {}),
  }
  if (input.tool !== 'answer') return base
  const cited = citedOf(input.value)
  const sources: NonNullable<Recipe['sources']> = []
  for (const ref of cited) {
    const hit = recipeOfRef(ref)
    // an answer never makes the tables another answer cites, so a source never has sources of its own
    if (!hit || hit.recipe.tool === 'answer') return null
    const { sources: _nested, ...made } = hit.recipe
    sources.push({ ref, recipe: made, index: hit.index })
  }
  return sources.length ? { ...base, sources } : null
}

/** A business title for a result: the table title or the step summary, without the run id. */
export function titleOf(tool: string, meta: unknown): string {
  const m = meta as { kind?: string; summary?: string; evidence?: { type?: string; title?: string }[]; conclusion?: { text?: string }; version?: string }
  if (m?.kind === 'dsa/render') {
    const table = m.evidence?.find(item => item.type === 'table' && item.title)
    if (table?.title) return table.title
    const first = m.evidence?.find(item => item.title)
    if (first?.title) return first.title
    const text = (m.conclusion?.text ?? '').replace(/\{[^{}]*\}/gu, '…').trim()
    return text ? text.slice(0, 30) : '回答'
  }
  if (m?.kind === 'dsa/step' && m.summary) return m.summary.split(' · ').filter(part => !/^run-|^res_|^sc_/u.test(part)).slice(0, 2).join(' · ')
  if (m?.kind === 'dsa/reconcile') return `对账结果${m.version ? ` · ${m.version}` : ''}`
  return tool
}
