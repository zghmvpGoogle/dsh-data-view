/**
 * Quality gates over the metric library's confirmation flow:
 * - `metric_update` may not change a 口径 field (formula, definition, filter, scope, targets, anchors, weights,
 *   direction ...): refused by a monotonic `ctx.tools.guard`, with a message steering to `decision_propose`;
 *   aliases, notes and displayName are allowed (they are written to the annotation file, not the library);
 * - `score_compute` is refused for a locked rule (referenced by an open error issue whose suggestion says
 *   “确认前不得使用”, or `meta.locked`): same guard;
 * - `metric_compute` on a metric that rests on measures without a verified field mapping (mappings.json
 *   `verification`) is labelled 假设 by `tools/post-execute`, in the model text and in the card meta;
 * - `render` whose numbers have neither a trace id nor a tag is bounced by `tools/post-execute`; this composes
 *   with @dsa/tools's assumptions check (the two hooks look at different things and both must pass);
 * - proposals that deviate from the scheme text: a reviewer on the proposal service lists the deviations, and
 *   `ProposalService.apply` refuses unless the approval evidence shows them, so `decision_apply` (its
 *   `tools/pre-execute` ask) and the Remote `applyProposal` (`ctx.approval`) both put them in front of the approver.
 * - dsh's bash / glob / grep / read may not read the workbench's data directly (library, official results, scheme
 *   trees, fixtures, mappings, warehouse): the same guard refuses them and names the dsa tool to use; a command a
 *   skill names (node scripts/…, npm test) still runs.
 * - a reply that closes with a Markdown table in its text is sent back once per turn (`agent/turn-stopping`) to put
 *   the table into render, where its headers open their lineage and its numbers are checked.
 * The checks themselves are pure functions in checks.ts.
 * @module @dsa/guards
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@dsa/library-host'
import type { LibraryStore } from '@dsa/library-host/store'
import {
  checkFileExploration, checkMetricUpdate, checkProseTables, checkRenderNumbers, checkScoreCompute, labelAssumed, metricMappingFinding, proposalDeviations,
  type ScoreTarget, type Version,
} from './checks.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** The note the guards send back when a reply closes with a Markdown table. */
    'dsa-guards': { kind: 'dsa-guards' } & ContextFormed
  }
}

export const name = 'dsa-guards'
export const inject = ['tools', 'dsaLibrary']

export * from './checks.ts'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = (v: unknown): string[] => (typeof v === 'string' && v.trim() ? [v.trim()] : Array.isArray(v) ? v.flatMap(strings) : [])

/** The library versions a call is about: `versionId` or `city` when given, else every version. */
export function versionsFor(store: LibraryStore, args: Readonly<Record<string, unknown>>): Version[] {
  const versionId = typeof args.versionId === 'string' ? args.versionId : '', city = typeof args.city === 'string' ? args.city : ''
  const entries = versionId ? [store.resolveVersion(versionId)].filter(e => e !== null) : store.index().filter(e => !city || e.scope.values.includes(city))
  return entries.flatMap(entry => { const doc = store.doc(entry.versionId); return doc ? [{ entry, doc }] : [] })
}

/** What a score_compute call names: rules, a metric, or a result id that an earlier metric_compute produced. */
export function scoreTarget(args: Readonly<Record<string, unknown>>, resultMetrics: ReadonlyMap<string, string>): ScoreTarget {
  const rules = [...strings(args.rule), ...strings(args.rules), ...strings(args.ruleId), ...strings(args.ruleIds), ...strings(args.scoringRule)]
  const metric = strings(args.metric)[0] ?? (typeof args.resultId === 'string' ? resultMetrics.get(args.resultId) : undefined)
  return { ...(rules.length ? { rules } : {}), ...(metric ? { metric } : {}) }
}

/**
 * Register the guards.
 * @param ctx - Host plugin context; `ctx.dsaLibrary` holds the library store and the proposal service.
 */
export function apply(ctx: Context): void {
  const store = ctx.dsaLibrary.store
  /** metric_compute result id → the metric it computed, so a later score_compute on that result is matched to its rules. */
  const resultMetrics = new Map<string, string>()

  // A monotonic guard runs after every `tools/pre-execute` listener and cannot be turned back into permission.
  ctx.tools.guard(exec => {
    const args = isRecord(exec.arguments) ? exec.arguments : {}
    if (exec.name === 'metric_update') return checkMetricUpdate(args).message
    if (exec.name === 'score_compute') return checkScoreCompute(versionsFor(store, args), scoreTarget(args, resultMetrics)).message
    return checkFileExploration(exec.name, args).message
  })

  ctx.on('tools/post-execute', (exec, result, next) => {
    if (result.isError) return next()
    const args = isRecord(exec.arguments) ? exec.arguments : {}
    if (exec.name === 'metric_compute') {
      const model = isRecord(result.value) && isRecord(result.value.model) ? result.value.model : undefined
      const requested = typeof args.metric === 'string' ? args.metric : ''
      if (model && typeof model.resultId === 'string' && requested) resultMetrics.set(model.resultId, requested)
      if (!requested) return next()
      // the mappings the primary data source reads with (the library's own file only when no source is connected)
      const library = ctx.dsaLibrary as { mappings?: () => Promise<readonly Record<string, any>[]> }
      return (library.mappings ? library.mappings().catch(() => store.mappings()) : Promise.resolve(store.mappings())).then(mappings => {
        const finding = metricMappingFinding(versionsFor(store, args), mappings, requested)
        if (!finding) return next()
        return { kind: 'accept' as const, value: labelAssumed(result.value, finding) as JsonValue }
      })
    }
    if (exec.name === 'render') {
      const check = checkRenderNumbers(exec.arguments, result.value)
      if (!check.ok) return Promise.resolve({ kind: 'block' as const, feedback: [{ type: 'text' as const, text: check.message ?? '' }] })
    }
    return next()
  })

  // The text a session's agent wrote last, and the turn it was last sent back in (once per turn).
  const lastText = new WeakMap<object, string>()
  const sentBack = new WeakMap<object, number>()
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'assistant/message') return
    lastText.set(session, event.data.message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n'))
  })
  ctx.on('agent/turn-stopping', async ({ agent, turn }) => {
    const check = checkProseTables(lastText.get(agent.session) ?? '', process.env.DSA_REPLY === 'render' ? 'render' : 'answer')
    if (check.ok || sentBack.get(agent.session) === turn) return
    sentBack.set(agent.session, turn)
    // loaded here so the checks and their tests do not need the host's llm package
    const { createUserMessage } = await import('@deepseek-ai/dsh-llm')
    agent.steer(createUserMessage({ content: [{ type: 'text', text: check.message ?? '' }], source: { kind: 'dsa-guards' } }))
  })

  // Deviations are listed by the proposal service for both approval paths; apply refuses a deviating proposal
  // whose approval evidence does not show them.
  ctx.effect(() => ctx.dsaLibrary.proposalService.addReviewer((proposal, s) => {
    try { return proposalDeviations(proposal, s) } catch (error) { return [`无法核对提案是否偏离方案原文：${error instanceof Error ? error.message : String(error)}`] }
  }))
}
