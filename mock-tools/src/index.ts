/**
 * Mock Host tools for the data-analyst workbench prototype. Each tool from
 * design doc §3.2 is registered with its real name and parameters, returns a
 * compact canonical value for the model, and persists presentation metadata
 * (`tool/result.meta`) that the `@dsa/client-ui` views render. Every outcome
 * comes from the fixed Guangzhou October 2026 sample in `@dsa/fixtures`.
 * `catalog_*`, `data_profile`, `sql_query` and `mapping_propose` are registered by `@dsa/tools`
 * (they fall back to these fixtures when `DSA_DATASOURCE` is unset).
 * `render` and `export_excel` still describe a stored engine run when the call
 * cites `metric_compute` / `score_compute` results (see `@dsa/tools` run-cards).
 * @module @dsa/mock-tools
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@dsa/library-host'
import { exportFromRuns, renderFromRuns, type RunServices } from '@dsa/tools/src/run-cards.ts'
import {
  catalogDescribe, dataProfile, exportExcel, mappingPropose, metricCompute, metricGet, metricLineage, metricSearch,
  metricUpdate, renderOntimeReply, schemeDiff, schemeImport, scoreCompute, sqlQuery, type ToolOutcome,
} from '@dsa/fixtures'

export const name = 'dsa-mock-tools'
export const inject = ['tools']

/** Serialize an outcome value for the model. */
function modelText(outcome: ToolOutcome): string {
  return JSON.stringify(outcome.value, null, 2)
}

/** Detach a fixture outcome into lossless JSON. */
function json(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

/** Tool definitions keyed by wire name: description, parameters, and the fixture outcome. */
const TOOLS: readonly {
  name: string
  description: string
  parameters: Record<string, { type: 'string' | 'array' | 'boolean'; description: string; required?: true; items?: { type: 'json' } }>
  run: (args: Readonly<Record<string, unknown>>) => ToolOutcome
  /** Builds the outcome from the turn's real compute results (the engine run store) when the call cites them; null falls back to `run`. */
  real?: (svc: RunServices, args: Readonly<Record<string, unknown>>) => Promise<{ value: Readonly<Record<string, unknown>>; meta: unknown } | null> | { value: Readonly<Record<string, unknown>>; meta: unknown } | null
}[] = [
  {
    name: 'scheme_import',
    description: 'Import a structured assessment scheme (Markdown or JSON) and run the validation pipeline: parse, extract, machine validation, and the list of items needing analyst confirmation. Nothing is committed until the analyst confirms.',
    parameters: { path: { type: 'string', description: 'Scheme file path', required: true } },
    run: () => schemeImport(),
  },
  {
    name: 'scheme_diff',
    description: 'Compare two scheme versions item by item and assess the impact by scoring the same data batch under both versions.',
    parameters: { from: { type: 'string', description: 'Older period, e.g. 2026-09', required: true }, to: { type: 'string', description: 'Newer period, e.g. 2026-10', required: true } },
    run: () => schemeDiff(),
  },
  {
    name: 'metric_search',
    description: 'Search the metric library by name or alias.',
    parameters: { query: { type: 'string', description: 'Name or alias fragment', required: true } },
    run: args => metricSearch(String(args.query ?? '')),
  },
  {
    name: 'metric_get',
    description: 'Read one metric definition with formula, scoring template, scope, and source block.',
    parameters: { name: { type: 'string', description: 'Metric name, alias, or id', required: true } },
    run: args => metricGet(String(args.name ?? '')),
  },
  {
    name: 'metric_lineage',
    description: 'Show a metric\'s dependencies and data lineage.',
    parameters: { name: { type: 'string', description: 'Metric name', required: true } },
    run: args => metricLineage(String(args.name ?? '')),
  },
  {
    name: 'metric_update',
    description: 'Change a metric definition in the current version; the change log is written automatically.',
    parameters: {
      target: { type: 'string', description: 'Metric or measure name', required: true },
      field: { type: 'string', description: 'Field to change', required: true },
      value: { type: 'string', description: 'New value', required: true },
      reason: { type: 'string', description: 'Why the definition changes', required: true },
    },
    run: () => metricUpdate(),
  },
  {
    name: 'catalog_list',
    description: 'List business tables with estimated row counts.',
    parameters: {},
    run: () => catalogDescribe('biz.orders'),
  },
  {
    name: 'catalog_describe',
    description: 'Describe one table: columns, comments, samples, and value distributions.',
    parameters: { table: { type: 'string', description: 'Schema-qualified table name', required: true } },
    run: args => catalogDescribe(String(args.table ?? 'biz.orders')),
  },
  {
    name: 'data_profile',
    description: 'Identify the current data batch and run the health check (period completeness, object coverage, duplicates and nulls, abnormal swings). Run before an analysis.',
    parameters: { period: { type: 'string', description: 'Period to check, e.g. 2026-10', required: true } },
    run: () => dataProfile(),
  },
  {
    name: 'mapping_propose',
    description: 'Propose field mappings for measures; proposals stay assumptions until the analyst confirms them.',
    parameters: { measures: { type: 'array', description: 'Measure names', items: { type: 'json' }, required: true } },
    run: () => mappingPropose(),
  },
  {
    name: 'metric_compute',
    description: 'Compute a library metric in the database. Returns a result id and summary; full rows stay on the platform.',
    parameters: {
      metric: { type: 'string', description: 'Metric name', required: true },
      groupBy: { type: 'string', description: 'Entity to group by', required: true },
      from: { type: 'string', description: 'Start date', required: true },
      to: { type: 'string', description: 'End date', required: true },
    },
    run: () => metricCompute(),
  },
  {
    name: 'score_compute',
    description: 'Score a computed metric with its scoring template and active overrides; runs the scheme example tests first.',
    parameters: { resultId: { type: 'string', description: 'metric_compute result id', required: true } },
    run: () => scoreCompute(),
  },
  {
    name: 'sql_query',
    description: 'Run one read-only SELECT for exploration. Results are labelled temporary.',
    parameters: { sql: { type: 'string', description: 'Single SELECT or WITH statement', required: true } },
    run: args => sqlQuery(String(args.sql ?? '')),
  },
  {
    name: 'render',
    description: 'Render the reply as fixed components: conclusion, evidence components referencing result ids, assumptions, and risks. Every data number must carry a trace id or be labelled inferred or assumed.',
    parameters: { components: { type: 'array', description: 'Component descriptors', items: { type: 'json' }, required: true } },
    run: () => renderOntimeReply(),
    real: (svc, args) => renderFromRuns(svc, args),
  },
  {
    name: 'export_excel',
    description: 'Export result components to an Excel workbook with a definitions sheet.',
    parameters: { resultIds: { type: 'array', description: 'Result ids to export', items: { type: 'json' }, required: true } },
    run: () => exportExcel(),
    real: (svc, args) => exportFromRuns(svc, args),
  },
]

/** Tools @dsa/tools registers, so each name is registered once. Catalog and sql fall back to fixtures when no source is set; mapping_propose does not. */
const REAL = new Set([
  'scheme_diff', 'metric_search', 'metric_get', 'metric_lineage', 'scheme_import', 'metric_compute', 'score_compute',
  'catalog_list', 'catalog_describe', 'data_profile', 'sql_query', 'mapping_propose',
])

/**
 * Register the mock tools that have no real implementation yet.
 * @param ctx - Host plugin context.
 */
export function apply(ctx: Context): void {
  for (const tool of TOOLS) {
    if (REAL.has(tool.name)) continue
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
        // render and export_excel build from the turn's real compute results when they cite them (the library host's run store).
        const svc = tool.real ? (ctx as unknown as { get(name: string): unknown }).get('dsaLibrary') as RunServices | undefined : undefined
        const real = svc && tool.real ? await tool.real(svc, args) : null
        const outcome = real ?? tool.run(args)
        // A short pause so the running row is visible in the live UI.
        await new Promise(resolve => setTimeout(resolve, 350))
        return json({ model: JSON.parse(modelText(outcome as ToolOutcome)), meta: outcome.meta })
      },
    }))
  }
}
