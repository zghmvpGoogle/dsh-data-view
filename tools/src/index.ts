/**
 * Query tools over the real metric library (served by @dsa/library-host):
 * metric_search, metric_get, metric_lineage, scheme_diff. Every result carries
 * `provisional` and `decisionKeys`. The computing tools stay in @dsa/mock-tools
 * until the engine lands.
 * @module @dsa/tools
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@dsa/library-host'
import { metricGet, metricLineage, metricSearch, schemeDiff, type ToolOutcome } from './handlers.ts'

export const name = 'dsa-tools'
export const inject = ['tools', 'dsaLibrary']

export { metricGet, metricLineage, metricSearch, schemeDiff } from './handlers.ts'
export type { ToolOutcome } from './handlers.ts'

type Parameters = Record<string, { type: 'string' | 'number'; description: string; required?: true }>

const VERSION = {
  versionId: { type: 'string', description: 'Library version id (see dsaLibrary list); omit to use every version' },
  city: { type: 'string', description: 'City name, e.g. 广州; omit to use every city' },
} as const satisfies Parameters

/** Tool definitions keyed by wire name. */
const TOOLS: readonly {
  name: string
  description: string
  parameters: Parameters
  run: (store: Context['dsaLibrary']['store'], args: Readonly<Record<string, unknown>>) => ToolOutcome
}[] = [
  {
    name: 'metric_search',
    description: 'Search the metric library by name, alias, id or definition text over metrics and measures. Results carry provisional (decided by the assistant on the user\'s authorization) and decisionKeys (entries of the decision table).',
    parameters: { query: { type: 'string', description: 'Name, alias, id or definition fragment', required: true }, ...VERSION, limit: { type: 'number', description: 'Maximum results, default 20' } },
    run: (store, args) => metricSearch(store, args),
  },
  {
    name: 'metric_get',
    description: 'Read one library object (metric, measure, scoring rule, ...) with formula, source text, validation issues, decisionKeys, provisional flag and recent changes.',
    parameters: { name: { type: 'string', description: 'Name, alias or id', required: true }, ...VERSION },
    run: (store, args) => metricGet(store, args),
  },
  {
    name: 'metric_lineage',
    description: 'Show what an object depends on (measures it is built from) and what depends on it (targets, scoring rules, aggregation, overrides, grading, payout), both directions.',
    parameters: { name: { type: 'string', description: 'Name, alias or id', required: true }, ...VERSION, depth: { type: 'number', description: 'Maximum hops, default 4' } },
    run: (store, args) => metricLineage(store, args),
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
    run: (store, args) => schemeDiff(store, args),
  },
]

/** Detach an outcome into lossless JSON. */
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue

/**
 * Register the library query tools.
 * @param ctx - Host plugin context; `ctx.dsaLibrary.store` is the shared library loader.
 */
export function apply(ctx: Context): void {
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
      async execute(args) {
        const outcome = tool.run(ctx.dsaLibrary.store, args)
        return json({ model: outcome.value, meta: outcome.meta })
      },
    }))
  }
}
