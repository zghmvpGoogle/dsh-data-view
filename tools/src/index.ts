/**
 * Tools over the real metric library (served by @dsa/library-host):
 * - queries: metric_search, metric_get, metric_lineage, scheme_diff;
 * - decision feedback loop: decision_get, decision_propose, decision_apply.
 * Every result carries `provisional` and `decisionKeys`. decision_apply is guarded by a
 * `tools/pre-execute` ask, so dsh's approval service decides before anything is written.
 * A `tools/post-execute` check sends a `render` back when its conclusion rests on provisional
 * decisions that the assumptions do not list. The computing tools stay in @dsa/mock-tools
 * until the engine lands.
 * @module @dsa/tools
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@dsa/library-host'
import { metricGet, metricLineage, metricSearch, schemeDiff, type ToolOutcome } from './handlers.ts'
import { decisionApply, decisionGet, decisionPropose } from './decisions.ts'
import { renderPostDecision } from './render-check.ts'

export const name = 'dsa-tools'
export const inject = ['tools', 'dsaLibrary']

export { metricGet, metricLineage, metricSearch, schemeDiff } from './handlers.ts'
export { decisionApply, decisionGet, decisionPropose } from './decisions.ts'
export { checkRenderAssumptions, renderPostDecision } from './render-check.ts'
export type { ToolOutcome } from './handlers.ts'

type Parameters = Record<string, { type: 'string' | 'number'; description: string; required?: true } | { type: 'array'; description: string; items: { type: 'json' }; required?: true }>

const VERSION = {
  versionId: { type: 'string', description: 'Library version id (see dsaLibrary list); omit to use every version' },
  city: { type: 'string', description: 'City name, e.g. 广州; omit to use every city' },
} as const satisfies Parameters

/** Tool definitions keyed by wire name. */
const TOOLS: readonly {
  name: string
  description: string
  parameters: Parameters
  run: (service: Context['dsaLibrary'], args: Readonly<Record<string, unknown>>, exec: ToolRunContext) => ToolOutcome | Promise<ToolOutcome>
}[] = [
  {
    name: 'metric_search',
    description: 'Search the metric library by name, alias, id or definition text over metrics and measures. Results carry provisional (decided by the assistant on the user\'s authorization) and decisionKeys (entries of the decision table).',
    parameters: { query: { type: 'string', description: 'Name, alias, id or definition fragment', required: true }, ...VERSION, limit: { type: 'number', description: 'Maximum results, default 20' } },
    run: (service, args) => metricSearch(service.store, args),
  },
  {
    name: 'metric_get',
    description: 'Read one library object (metric, measure, scoring rule, ...) with formula, source text, validation issues, decisionKeys, provisional flag and recent changes.',
    parameters: { name: { type: 'string', description: 'Name, alias or id', required: true }, ...VERSION },
    run: (service, args) => metricGet(service.store, args),
  },
  {
    name: 'metric_lineage',
    description: 'Show what an object depends on (measures it is built from) and what depends on it (targets, scoring rules, aggregation, overrides, grading, payout), both directions.',
    parameters: { name: { type: 'string', description: 'Name, alias or id', required: true }, ...VERSION, depth: { type: 'number', description: 'Maximum hops, default 4' } },
    run: (service, args) => metricLineage(service.store, args),
  },
  {
    name: 'scheme_diff',
    description: 'Compare two library versions object by object: added, removed and changed objects with field-level before/after values (weights, anchors, grade lines, targets). from and to are version ids, city names, or unique periods.',
    parameters: {
      from: { type: 'string', description: 'Base version: versionId, city name or period', required: true },
      to: { type: 'string', description: 'Compared version: versionId, city name or period', required: true },
      period: { type: 'string', description: 'Period used when from/to are city names, e.g. 2026-10' },
      limit: { type: 'number', description: 'Maximum changed objects listed, default 60' },
    },
    run: (service, args) => schemeDiff(service.store, args),
  },
  {
    name: 'decision_get',
    description: 'Look up the assistant-made (provisional) decisions of the decision table and the engine interpretations: by decision key, validation issue number (e.g. #11), the name or id of a metric, rule or measure, or a keyword. Returns the decision, rationale, whether it is provisional, the affected objects per city, and what depends on it (engine traces of the sample city, library test cases, test files).',
    parameters: {
      query: { type: 'string', description: 'Decision key, issue number such as #11, object name or id, or keyword', required: true },
      city: { type: 'string', description: 'City name to limit the affected objects to' },
      versionId: { type: 'string', description: 'Library version id to limit to' },
      period: { type: 'string', description: 'Decision table period, default the current one' },
      limit: { type: 'number', description: 'Maximum decisions returned, default 5' },
    },
    run: (service, args) => decisionGet(service.proposalService, args),
  },
  {
    name: 'decision_propose',
    description: 'Propose a change to one decision (or engine interpretation) after the user objects to it. Validates the patch ops by a dry run against every library of the period, computes the impact (changed objects per city, engine before/after on the sample city) and saves the proposal for the user to confirm on a card. Nothing changes until the user confirms; do not call decision_apply before they do. Without patches a decision change is saved as needs-patch: call again with proposalId and the patches. Patch ops use the apply-decisions format: {op:"set",target,path,value}, {op:"append",target,path,value}, {op:"copy",target,path,from:{target,path}}, {op:"addObject",kind,value,sourceTextIncludes}; an op on the same target and path replaces the one the decision already has. Use decision_get first to find the key and its current patches.',
    parameters: {
      key: { type: 'string', description: 'Key of the decision or interpretation to change', required: true },
      feedback: { type: 'string', description: 'The user feedback that triggered the change, in the user\'s words', required: true },
      decision: { type: 'string', description: 'New decision text; omit to keep the current one' },
      rationale: { type: 'string', description: 'New rationale; omit to keep the current one' },
      patches: { type: 'array', description: 'Patch ops that replace or add to the decision\'s patches', items: { type: 'json' } },
      proposalId: { type: 'string', description: 'An existing needs-patch or pending proposal to complete' },
      issueId: { type: 'number', description: 'Validation issue number the feedback is about' },
      period: { type: 'string', description: 'Decision table period, default the current one' },
    },
    run: (service, args) => decisionPropose(service.proposalService, args),
  },
  {
    name: 'decision_apply',
    description: 'Apply a proposal the user has confirmed: writes the decision table, re-applies it to every library, runs the engine on the sample city and the repository tests, and rolls everything back if any step fails. dsh asks the user for approval before it runs. Call it only after the user has confirmed the proposal (they send a message such as "确认应用决策提案 dp-...").',
    parameters: { id: { type: 'string', description: 'Proposal id, dp-...', required: true } },
    run: (service, args, exec) => decisionApply(service.proposalService, args, {
      outcome: 'allowed-once', via: 'tools/pre-execute ask', at: new Date().toISOString(),
      ...(exec.agent ? { sessionId: String(exec.agent.id) } : {}), callId: String(exec.callId),
    }),
  },
]

/** Tools whose execution waits for dsh's approval. */
const NEEDS_APPROVAL: ReadonlySet<string> = new Set(['decision_apply'])

/** Detach an outcome into lossless JSON. */
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue

/**
 * Register the library tools and their policies.
 * @param ctx - Host plugin context; `ctx.dsaLibrary` holds the shared library loader and the proposal service.
 */
export function apply(ctx: Context): void {
  // Applying a proposal rewrites the decision table and the libraries: dsh asks the user before the tool body runs
  // (`ask` goes through ctx.approval and fails closed without an answerer or under the `never` policy).
  ctx.on('tools/pre-execute', (exec, next) => {
    if (!NEEDS_APPROVAL.has(exec.name)) return next()
    const id = typeof (exec.arguments as { id?: unknown } | null)?.id === 'string' ? (exec.arguments as { id: string }).id : ''
    const proposal = id ? ctx.dsaLibrary.proposalService.get(id) : null
    return Promise.resolve({
      kind: 'ask' as const,
      reason: `应用决策提案 ${id}${proposal ? `（修改 ${proposal.key}）` : ''}：写入决策表，重新应用到全部指标库，跑引擎回归和 npm test，失败则整体回退`,
      displayReason: { en: `Apply decision proposal ${id}: rewrite the decision table and libraries, run tests, roll back on failure`, zh: `应用决策提案 ${id}${proposal ? `（修改 ${proposal.key}）` : ''}：改决策表和指标库，跑测试，失败则回退` },
    })
  })

  // A rendered conclusion that rests on provisional decisions has to list them under its assumptions.
  ctx.on('tools/post-execute', (exec, result, next) => {
    const block = renderPostDecision(ctx.dsaLibrary.store, exec, result)
    return block ? Promise.resolve(block) : next()
  })

  for (const tool of TOOLS) {
    ctx.tools.register(defineTool({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      output: {
        schema: { type: 'json' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify((value as { model?: JsonValue }).model ?? value, null, 2) }],
        presentationMeta: (_args, value) => (value as { meta?: JsonValue }).meta ?? null,
      },
      async execute(args, exec) {
        const outcome = await tool.run(ctx.dsaLibrary, args, exec)
        return json({ model: outcome.value, meta: outcome.meta })
      },
    }))
  }
}
