/**
 * Tools over the real metric library (served by @dsa/library-host):
 * - queries: metric_search, metric_get, metric_lineage, scheme_diff;
 * - decision feedback loop: decision_get, decision_propose, decision_apply;
 * - reconcile: engine run vs official settlement, station by station, differences attributed to 映射 / 规则 / 覆盖 / 数据批次;
 * - scheme_import: the city import pipeline (dry run by default; a real write asks dsh for approval after the audit).
 * - scheme_build: read a scheme file into a draft assessment, check it, and write it after approval.
 * Every result carries `provisional` and `decisionKeys`. decision_apply is guarded by a
 * `tools/pre-execute` ask, so dsh's approval service decides before anything is written.
 * A `tools/post-execute` check sends a `render` back when its conclusion rests on provisional
 * decisions that the assumptions do not list.
 * metric_compute, score_compute, station_diagnose and score_simulate run the engine through the host's run store (`ctx.dsaLibrary.runStore`).
 * Without DSA_DATASOURCE the data is the sample city (样例数据 / 假设); with it, buildCityInput reads the
 * version's city and period from the warehouse first. catalog_list, catalog_describe, data_profile and sql_query
 * use the same source and fall back to the fixtures when it is unset, so each name is registered once.
 * mapping_propose uses that source to draft field mappings (假设，待验证) and falls back to the sample proposal when it is unset.
 * metric_update writes aliases, notes and displayName to the annotation file (data/library/annotations). It does not change
 * library.json or any calculation. 口径 fields are refused; those go through decision_get → decision_propose → decision_apply.
 * `render` and `export_excel` are registered here. `render` builds from cited metric_compute / score_compute result ids, or from
 * components whose numbers carry a trace and a run (checked against the run store); with neither it returns an error. There is
 * no sample-card fallback. `export_excel` writes an xlsx from result ids or from a runId.
 * @module @dsa/tools
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@dsa/library-host'
import { catalogDescribe as sampleDescribe, dataProfile as sampleProfile, mappingPropose as sampleMappings, sqlQuery as sampleQuery } from '@dsa/fixtures'
import { metricGet, metricLineage, metricSearch, schemeDiff, type ToolOutcome } from './handlers.ts'
import { actorFrom, metricUpdate } from './metric-update.ts'
import { metricCompute, scoreCompute } from './compute.ts'
import { metricQuery } from './metric-query.ts'
import { diagnoseCard, gradeDistribution, simulateCard, stationRank } from './intents.ts'
import { ANSWER_DESCRIPTION } from './answer/description.ts'
import { stationDiagnose } from './diagnose.ts'
import { scoreSimulate } from './simulate.ts'
import { catalogDescribeTool, catalogListTool, dataProfileTool, libraryDataService, sqlQueryTool } from './data-tools.ts'
import { mappingPropose } from './mapping-propose.ts'
import { draftOfArgs, mappingSave } from './mapping-save.ts'
import { activeWarehouse, closeWarehouse, envSource, sourceProbe, useRegistry } from './warehouse.ts'
import { useStateOverlay } from './state.ts'
import { credentialSecrets, DataSourceRegistry, listFilePath, type CredentialRecords } from './datasources.ts'
import { decisionApply, decisionGet, decisionPropose } from './decisions.ts'
import { renderPostDecision } from './render-check.ts'
import { renderReply } from './render-reply.ts'
import { exportExcel, REPLY_RULE } from './run-cards.ts'
import { schemeImport, type ImportReport } from './scheme-import.ts'
import { schemeBuild, type BuildApproval } from './scheme-build.ts'
import { assessmentRun } from './assessment-run.ts'
import { reconcileTool } from './reconcile.ts'
import { inSession } from './session-scope.ts'
import { registerRerunners, rerunBodies, runAndRecord } from './results-hook.ts'
import { answer } from './answer/reply.ts'
import { toolGates, UNLOCKS } from './tool-gates.ts'
import { settlementCreate, settlementList, settlementPublish } from './settlement.ts'

export const name = 'dsa-tools'
export const inject = ['tools', 'dsaLibrary']

export { metricGet, metricLineage, metricSearch, schemeDiff } from './handlers.ts'
export { actorFrom, metricUpdate } from './metric-update.ts'
export { decisionApply, decisionGet, decisionPropose } from './decisions.ts'
export { checkRenderAssumptions, renderPostDecision } from './render-check.ts'
export { schemeImport } from './scheme-import.ts'
export { approvalReason, schemeBuild } from './scheme-build.ts'
export { reconcileTool, resolveOfficialPath, type ReconcileServices } from './reconcile.ts'
export { metricCompute, scoreCompute } from './compute.ts'
export { metricQuery } from './metric-query.ts'
export { diagnoseCard, gradeDistribution, simulateCard, stationRank } from './intents.ts'
export { stationDiagnose } from './diagnose.ts'
export { scoreSimulate } from './simulate.ts'
export { catalogDescribe, catalogDescribeTool, catalogList, catalogListTool, dataProfile, dataProfileTool, libraryDataService, sqlQuery, sqlQueryTool } from './data-tools.ts'
export { mappingPropose } from './mapping-propose.ts'
export { activeWarehouse, cityInputFor, closeWarehouse, openWarehouseFromEnv, resetWarehouseCache, type Warehouse } from './warehouse.ts'
export { citedResultIds, exportExcel, exportFromRuns, renderFromRuns } from './run-cards.ts'
export { renderReply } from './render-reply.ts'
export { answer, answerReply } from './answer/reply.ts'
export { normalizeArgs, recipeOf, recipeOfRef, titleOf } from './recipe.ts'
export { RESULT_TOOLS, registerRerunners, rerunBodies, runAndRecord } from './results-hook.ts'
export { parseResultId, resultIdOf, type RunServices } from './run-util.ts'
export type { ToolOutcome } from './handlers.ts'

type Parameters = Record<string, { type: 'string' | 'number' | 'boolean' | 'json'; description: string; required?: true } | { type: 'array'; description: string; items: { type: 'json' }; required?: true }>

/**
 * How replies are shown: `answer` (v2, the model cites and the tool fills; the default since docs/foundation-plan.md
 * F3.1) or `render` (v1, the model writes numbers and render checks them), kept one round as a fallback with
 * DSA_REPLY=render. The other reply tool is not registered, so an A/B run compares the profiles as a whole.
 */
export function replyMode(env: Readonly<Record<string, string | undefined>> = process.env): 'render' | 'answer' {
  return env.DSA_REPLY === 'render' ? 'render' : 'answer'
}

const VERSION = {
  versionId: { type: 'string', description: 'Library version id (see dsaLibrary list); omit to use every version' },
  city: { type: 'string', description: 'City name, e.g. 广州; omit to use every city' },
} as const satisfies Parameters

/**
 * Tools whose card is the whole answer (render adds the rule itself): a successful call tells the model that the
 * reply text after the card stays 1–3 sentences.
 */
const ANSWER_CARDS = new Set(['scheme_diff', 'reconcile', 'scheme_import', 'decision_propose'])

/** Tool definitions keyed by wire name. */
const TOOLS: readonly {
  name: string
  description: string
  parameters: Parameters
  /** Registered only in this reply mode (see replyMode); omitted for tools of both. */
  mode?: 'render' | 'answer'
  run: (service: Context['dsaLibrary'], args: Readonly<Record<string, unknown>>, exec: ToolRunContext, ctx: Context) => ToolOutcome | Promise<ToolOutcome>
}[] = [
  {
    name: 'metric_search',
    description: 'Search the metric library by name, alias (including aliases added with metric_update; an alias hit is marked matched: alias, and aliasFrom is library or annotation), id or definition text over metrics, measures, scoring items, overrides (new-station, weather, exemption rules …), grade and payout rules. Search several terms in one call (queries, or query 甲、乙) instead of one call per synonym. Results carry provisional (decided by the assistant on the user\'s authorization) and decisionKeys; decisions says what each key decides, so decision_get is only for its rationale, issue and dependents. One object with the same text in several cities is one result listing them.',
    parameters: {
      query: { type: 'string', description: 'Name, alias, id or definition fragment; several terms at once separated by 、 (each term gets its own hits)' },
      queries: { type: 'array', description: 'Several terms at once, e.g. ["电瓶车故障", "工伤"]; terms with no hit come back under missing', items: { type: 'json' } },
      ...VERSION, limit: { type: 'number', description: 'Maximum results, default 20 (5 per term with several terms)' },
    },
    run: (service, args) => metricSearch(service.store, args),
  },
  {
    name: 'metric_get',
    description: 'Read one library object (metric, measure, scoring rule, ...) with formula, source text, validation issues, decisionKeys, provisional flag and recent changes. Also returns aliases (library plus annotation file), notes and displayName. Those do not affect calculation. Read several objects in one call with names.',
    parameters: { name: { type: 'string', description: 'Name, alias or id' }, names: { type: 'array', description: 'Several objects in one call, e.g. ["新开站免考", "新开站免罚"]', items: { type: 'json' } }, ...VERSION },
    run: (service, args) => metricGet(service.store, args),
  },
  {
    name: 'metric_lineage',
    description: 'Show what an object depends on (measures it is built from) and what depends on it (targets, scoring rules, aggregation, overrides, grading, payout), both directions.',
    parameters: { name: { type: 'string', description: 'Name, alias or id', required: true }, ...VERSION, depth: { type: 'number', description: 'Maximum hops, default 4' } },
    run: (service, args) => metricLineage(service.store, args),
  },
  {
    name: 'metric_update',
    description: 'Update a non-口径 field of one library object: aliases, notes or displayName. Writes data/library/annotations/<period>/<city>.json only. Does not change library.json, the decision table, mappings or any calculation. reason is required. target is an object id or a unique name; pass city or versionId when the name exists in more than one city, or write target as 城市/名称. For aliases, value is a comma/顿号-separated string or a JSON array string: a token prefixed with + appends, - removes it from the annotation file, and a list with neither replaces the annotation aliases (library aliases stay and cannot be removed here). An empty string clears notes or displayName. Any other field, including formula, definition, filter, scope, targets, anchors, weights and direction, is refused: use decision_get, then decision_propose, then decision_apply. The card says the edit is annotation-only and does not affect calculation.',
    parameters: {
      target: { type: 'string', description: 'Object id or unique name. A name shared by a metric and a rule selects the metric or measure; pass the object id to annotate the rule. Use 城市/名称, or city / versionId, when the name is not unique across versions.', required: true },
      field: { type: 'string', description: 'aliases, notes or displayName. 口径 fields are refused.', required: true },
      value: { type: 'string', description: 'New note or display name; for aliases a comma/顿号 list, +alias/-alias operations, or a JSON array string such as ["甲","乙"]. Empty string clears notes or displayName.', required: true },
      reason: { type: 'string', description: 'Why this annotation changes. Required.', required: true },
      ...VERSION,
    },
    run: (service, args, exec, ctx) => metricUpdate(service.store, service.annotationStore, args, actorFrom(ctx, exec)),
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
    name: 'metric_compute',
    description: 'Compute a library metric for every station through the calculation engine. When DSA_DATASOURCE is set, values are read from that warehouse through the field mappings for the version\'s city and period (synthetic warehouses stay 假设; a real source is 实测). Otherwise the data is the built-in sample city and the result is labelled 样例数据 / 假设 (every number is tagged assumed); a metric whose measures have no verified field mapping is also labelled by the guards. Returns resultId (pass it to score_compute and render), runId, the lowest / median / highest station and the trace ids; every number opens its calculation in the 计算过程 panel.',
    parameters: {
      metric: { type: 'string', description: 'Metric name, alias or id', required: true },
      groupBy: { type: 'string', description: 'Entity to group by; the engine computes per station' },
      from: { type: 'string', description: 'First day to read, YYYY-MM-DD inside the version\'s month (e.g. 上旬 = the 1st to the 10th). With a warehouse only these days are read and the result is a 日期区间试算, not the monthly assessment; month-column measures stay whole-month and are listed. The sample city has only the whole month and says so. Omit from and to for the month.' },
      to: { type: 'string', description: 'Last day to read, YYYY-MM-DD inside the version\'s month; defaults to the month\'s last day' },
      ...VERSION,
    },
    run: (service, args) => metricCompute(service, args),
  },
  {
    name: 'score_compute',
    description: 'Score a metric with its scoring rule through the calculation engine: runs the rule\'s original-text test cases, then scores every station with the active overrides. When DSA_DATASOURCE is set, the stations come from that warehouse (synthetic stays 假设; a real source is 实测); otherwise the data is the built-in sample city, labelled 样例数据 / 假设. Pass the resultId of metric_compute, or a rule (id or item name) / metric. Refused for a locked rule. Returns resultId, runId, tableId, lowest / median / highest scores with trace ids, bands (stations below 60, 60–80, 80 to full, full marks), bandTableId (the same bands counted per 排名区域 with a 全市 row: 区域, 站数, one column per band; cite it for a distribution by region instead of counting stations yourself) and below80Stations (each with its score trace). rule: "总分" (or 评级, the aggregation or grade rule id) returns the whole result instead: every station\'s total (with trace) and grade, the grade counts, the stations of the lowest grade (极差) and each station\'s two largest losses — use it for "哪些站点是极差", then station_diagnose for one station.',
    parameters: {
      resultId: { type: 'string', description: 'Result id returned by metric_compute' },
      rule: { type: 'string', description: 'Scoring rule id or item name; "总分" for every station\'s total and grade' },
      metric: { type: 'string', description: 'Metric name; its scoring rule is used' },
      ...VERSION,
    },
    run: (service, args) => scoreCompute(service, args),
  },
  {
    name: 'station_diagnose',
    mode: 'render',
    description: 'Explain one station\'s total as item losses. station is a station id or name. city / versionId select the library the same way as score_compute; runId reuses an existing run (or a metric_compute / score_compute result id), otherwise the run is computed with the same source rule as score_compute (warehouse when DSA_DATASOURCE is set, else the sample city). Returns the five largest losses, each item\'s gap to the ranking-region median, and the overrides that hit it. Every number carries a trace id. Sample data is labelled 样例数据; a synthetic warehouse is labelled 合成数据.',
    parameters: {
      station: { type: 'string', description: 'Station id or name', required: true },
      runId: { type: 'string', description: 'Run id (run-…) or a metric_compute / score_compute result id to reuse; omit to compute one' },
      ...VERSION,
    },
    run: (service, args) => stationDiagnose(service, args),
  },
  {
    name: 'score_simulate',
    mode: 'render',
    description: 'Simulate a station improvement on the calculation engine. changes edits one or more stations\' monthly measures ({station, measure, value} or {station, measure, delta}; metric values cannot be overridden) and re-scores the whole city, because forced ranking and the bonus pool move other stations. nextGrade (item name or rule id) binary-searches the smallest measure change that lifts station to the next grade, or explains why it cannot (already top grade, item already full, not assessed). Give changes or nextGrade or both. city / versionId / runId (or a metric_compute resultId) select the library and the input the same way as score_compute: a connected warehouse when DSA_DATASOURCE is set (synthetic stays 合成数据 / 假设; a real source is 实测), otherwise the sample city (样例数据 / 假设). Returns baselineRunId, scenarioRunId and the before/after total, grade, bonus and penalty; tableId (the stations the change moves: 站点, 评级, 现行总分, 改动后总分, 现行奖金, 改动后奖金), compareTableId (this station 现行 / 改动后 × 总分、评级、奖金、扣罚) and itemTableId (this station\'s scoring items the change moved: 考核项, 权重, 现行得分, 改动后得分, 现行失分, 改动后失分; each score on its own run). To show before/after in a table, cite these with from: "<id>:列名" and write only the text column of the rows (场景: 现行 / 改动后, 考核项, or 站点); render fills the rest. Do not copy 奖金, 扣罚 or 失分 into a table yourself, and never write a changed score on the baseline run.',
    parameters: {
      station: { type: 'string', description: 'Station id or name the question is about', required: true },
      changes: { type: 'array', description: 'Measure edits: {station?, measure, value} or {station?, measure, delta}. station defaults to the station argument. At least one of changes and nextGrade is required.', items: { type: 'json' } },
      nextGrade: { type: 'string', description: 'Assessment item name or scoring rule id: smallest measure change that reaches the next grade' },
      runId: { type: 'string', description: 'Existing run id (run-…) whose input is the baseline; omit to compute one' },
      resultId: { type: 'string', description: 'metric_compute / score_compute result id; its run is the baseline' },
      ...VERSION,
    },
    run: (service, args) => scoreSimulate(service, args),
  },
  {
    name: 'station_rank',
    mode: 'answer',
    description: 'Card of the worst (or best) stations: by 总分 the list with region, difficulty, grade and two largest losses, the grade counts of the range and the items the listed stations lose most on; by a metric the list in the metric\'s own direction with the median. For "which stations are 极差" pass where: 评级 = 极差 and limit 60, so the list is complete. The station table (tableId) holds the stations the where keeps (allStationsTableId every station) and also has 站点ID, 目标线, 安全线 (of each station\'s own difficulty), 距安全线 (< 0 is below the line), 权重项失分, 调节项合计, 降级前评级, 调级 (negative = down, -2 = two grades), 覆盖改判 (是 when a grade override changed it), 奖金, 扣罚 and per item 「<考核项>失分」 (weighted) / 「<考核项>调分」 (adjustment); where can use them and columns adds them to the card, so one call answers "below the safety line, losing on weighted or adjustment items, downgraded, paid" (stations below the line: where 距安全线 < 0). The card is the reply.',
    parameters: {
      order: { type: 'string', description: 'worst (default) or best' },
      by: { type: 'string', description: '总分 (default) or a metric name' },
      limit: { type: 'number', description: 'Stations listed, default 5, at most 60' },
      where: { type: 'string', description: 'Range, e.g. 排名区域 = 广州-A 且 距安全线 < 0; 站点难度 in (A, B)' },
      columns: { type: 'array', description: 'Extra columns of the station table for the card, e.g. ["安全线", "距安全线", "权重项失分", "调节项合计"]', items: { type: 'json' } },
      ...VERSION,
    },
    run: (service, args) => stationRank(service, args),
  },
  {
    name: 'grade_distribution',
    mode: 'answer',
    description: 'Card of the grade distribution: counts and shares of each grade, and a cross table by 排名区域 (or 站点难度) with a 全市 row; with rule (an item name) also that item\'s score bands per region. The card is the reply.',
    parameters: {
      by: { type: 'string', description: '排名区域 (default) or 站点难度' },
      where: { type: 'string', description: 'Range, e.g. 站点难度 = A' },
      rule: { type: 'string', description: 'Item name for its score bands, e.g. 配送准时率' },
      ...VERSION,
    },
    run: (service, args) => gradeDistribution(service, args),
  },
  {
    name: 'station_diagnose',
    mode: 'answer',
    description: 'Card of one station: total, grade with how it was reached (score lines, forced ranking, 调级 items, grade overrides such as the worst-ratio exemption), and the items it loses most on with the gap to the regional median. The card is the reply; cite tableId (items) or gradeTableId (grade steps) in answer for more.',
    parameters: {
      station: { type: 'string', description: 'Station id or name', required: true },
      runId: { type: 'string', description: 'Run id (run-…) to reuse; omit to compute one' },
      ...VERSION,
    },
    run: (service, args) => diagnoseCard(service, args),
  },
  {
    name: 'score_simulate',
    mode: 'answer',
    description: 'Card of a what-if: changes edits station measures ({station?, measure, value | delta}); nextGrade (an item) finds the smallest change of that item reaching the next grade, or says why not. The whole city is re-scored. The card shows the measures before and after, the items with weights and losses, this station\'s total, grade, bonus and penalty, and the other stations moved. The card is the reply.',
    parameters: {
      station: { type: 'string', description: 'Station id or name', required: true },
      changes: { type: 'array', description: '{station?, measure, value} or {station?, measure, delta}', items: { type: 'json' } },
      nextGrade: { type: 'string', description: 'Item name or rule id' },
      runId: { type: 'string', description: 'Baseline run id; omit to compute one' },
      ...VERSION,
    },
    run: (service, args) => simulateCard(service, args),
  },
  {
    name: 'catalog_list',
    description: 'List tables of the connected read-only data source (name, column count, row count, and fields: each table\'s column names, so a query needs no catalog_describe per table). Without DSA_DATASOURCE this returns the sample catalog card. Each row carries dataSource (the source label) and synthetic.',
    parameters: {},
    run: (service, args) => catalogListTool(service, args, () => sampleDescribe('biz.orders')),
  },
  {
    name: 'catalog_describe',
    description: 'Describe one table of the connected data source: columns and types, plus a sample cell. A missing table returns a Chinese reason and the closest table names. Without DSA_DATASOURCE this returns the sample describe card.',
    parameters: { table: { type: 'string', description: 'Table name', required: true } },
    run: (service, args) => catalogDescribeTool(service, args, a => sampleDescribe(typeof a.table === 'string' && a.table ? a.table : 'biz.orders')),
  },
  {
    name: 'data_profile',
    description: 'Data health check on the connected data source. With period (and optionally city): the batch check of that month over the tables the field mappings read — station list, day coverage, nulls (each station and measure, whole-month ones first: those stations lose the metric and maybe the total), rows outside the month, stations outside the list (name and why), unmapped measures, unverified mappings; with one city it returns stationList.sql, the period\'s station list as a query to put in a with clause when querying daily tables directly. With table: row count, nulls, distinct count, min, max and samples of that table or some of its columns. Without DSA_DATASOURCE this returns the sample health card.',
    parameters: {
      period: { type: 'string', description: 'Month to check, e.g. 2026-10; omit with table, or for 本月 (the current library period: a newer month in the data has no scheme yet)' },
      city: { type: 'string', description: 'City for the station list, e.g. 广州; omit to use the library version of the period' },
      table: { type: 'string', description: 'Table name: profile this table instead of the batch check' },
      columns: { type: 'string', description: 'Comma-separated column names of table; omit to profile every column' },
    },
    run: (service, args) => dataProfileTool(service, args, () => sampleProfile()),
  },
  {
    name: 'sql_query',
    description: 'Run one read-only SELECT or WITH on the primary data source (the one marked 主数据库 on the 数据源 page). Write the SQL in that source\'s dialect: every data tool result says dialect (PostgreSQL or SQLite). At most 200 rows are returned to the model, labelled temporary (自由查询); a statement the gate refuses comes back with the Chinese reason. Returns resultId (sql_…): a render table column taken from this result says from: "sql_…:列名", a formula reads {sql_…:列名}, a conclusion number says from: "sql_…:列名" and row (or a formula such as count({sql_…:列名})), and render checks the numbers against these rows; every header of the result card opens the expression of the column, tables and fields. Without a data source this returns the sample query card.',
    parameters: { sql: { type: 'string', description: 'Single SELECT or WITH statement', required: true } },
    run: (service, args, exec) => sqlQueryTool(service, args, a => sampleQuery(typeof a.sql === 'string' ? a.sql : ''), exec.agent ? String(exec.agent.id) : ''),
  },
  {
    name: 'mapping_propose',
    description: 'Propose field mappings for measures by scoring catalog columns (table, column, comment, type) against each measure\'s name, aliases, unit and filter text. Returns up to 3 candidates with reasons and a draft mapping for the top one (table, value expression, station key, date or month column, recognized filters; conditions that do not match a flag column go to openConditions), then runs that SQL for a row count, null count and 20-row sample. Results are labelled 假设，待验证 (verification.state = proposed) and are not written to the mapping file; verify with /mapping-verify. Without DSA_DATASOURCE returns an error instead of a fixed sample.',
    parameters: {
      measures: { type: 'array', description: 'Measure names or ids', items: { type: 'json' }, required: true },
      ...VERSION,
      period: { type: 'string', description: 'Month to probe on the data source, e.g. 2026-10; default is the library version period' },
    },
    run: (service, args) => mappingPropose(service, args, () => sampleMappings()),
  },
  {
    name: 'mapping_save',
    description: 'Write one field mapping into the primary data source\'s own mapping file, after the same trial the 度量与映射 page runs: the mapping is read the way metric_compute reads (the station list plus this one measure, for the version\'s cities and month). A trial passes when the query runs, at least one station gets a value and none is negative; only a passing mapping is saved, and it is then recorded as verified (by trial), so metrics that depend on it are no longer labelled 假设 for it. dsh asks the user before it writes; dryRun: true only tries and needs no approval. Take table, value, keyColumn and dateColumn / monthColumn from mapping_propose or catalog_describe; value is an SQL expression aggregated per station, e.g. sum("推配单量") or sum("分子") / nullif(sum("分母"), 0); filter is an SQL condition for the definition\'s exclusions. When the fact table holds no station id of its own (a surrogate key joined to a station dimension, a code to translate, a long table to filter by code), give sql instead of table / value / keyColumn: one query returning key (the station id the station list uses) and value, with {from}/{to} or {period}; a measure the rules also read by day needs dailySql returning key, date and value. kind: "entity" saves the station list instead (sql selecting key, name and optional opened and group columns, with {city}, {from}, {to}); a measure cannot be tried before the station list exists. Returns the trial (stations with a value, missing stations, 20 sample rows) and the file written.',
    parameters: {
      measure: { type: 'string', description: 'Measure id, name or alias (not needed for kind entity)' },
      kind: { type: 'string', description: 'measure (default) or entity for the station list' },
      table: { type: 'string', description: 'Table on the primary source' },
      value: { type: 'string', description: 'Value expression aggregated per station, e.g. sum("推配单量")' },
      keyColumn: { type: 'string', description: 'Column holding the station id' },
      dateColumn: { type: 'string', description: 'Date column (daily rows); give this or monthColumn' },
      monthColumn: { type: 'string', description: 'Month column (YYYY-MM rows); give this or dateColumn' },
      filter: { type: 'string', description: 'SQL condition for the definition\'s inclusions and exclusions' },
      sql: { type: 'string', description: 'Station list query (kind entity), or a whole measure query returning key and value, in place of table / value / keyColumn' },
      dailySql: { type: 'string', description: 'Daily query (key, date, value) of a measure saved with sql' },
      note: { type: 'string', description: 'One line on how the mapping follows the definition' },
      dryRun: { type: 'boolean', description: 'Only try, do not write (no approval needed)' },
      ...VERSION,
    },
    run: (service, args, exec) => mappingSave(service, args, exec.agent ? String(exec.agent.id) : undefined),
  },
  {
    name: 'decision_get',
    description: 'Look up the assistant-made (provisional) decisions of the decision table and the engine interpretations: by decision key, validation issue number (e.g. #11), the name or id of a metric, rule or measure, or a keyword. Returns the decision, rationale, whether it is provisional, the affected objects per city, what depends on it (engine traces of the sample city, library test cases, test files), and the open proposals on it with their decision text, feedback and patches (pass proposalId to decision_propose to update one). queries (several at once) return each decision briefly: decision, rationale, review state and issue.',
    parameters: {
      query: { type: 'string', description: 'Decision key, issue number such as #11, object name or id, or keyword' },
      queries: { type: 'array', description: 'Several queries in one call, e.g. ["新开站", "免罚", "首月"]', items: { type: 'json' } },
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
    name: 'settlement_list',
    description: 'List the settlement runs of a city (or all): a settlement freezes one month\'s input and engine result; the published one is the baseline every computing tool reads, and anything else is a trial (试算). Each lists its state (draft / published / superseded) and its checks.',
    parameters: { ...VERSION },
    run: (service, args) => settlementList(service as never, args),
  },
  {
    name: 'settlement_create',
    description: 'Freeze this month of a city as a draft settlement: computes on the data source now (not on the published settlement), then stores the input, the result, the library hash and engine version with the checks a publication needs (data source, library state, open issues, unconfirmed decisions, missing totals, unverified mappings). The same data gives the same draft. Publish it with settlement_publish once the user agrees.',
    parameters: { ...VERSION },
    run: async (service, args, exec, ctx) => settlementCreate(service as never, args, actorFrom(ctx as never, exec).by),
  },
  {
    name: 'settlement_publish',
    description: 'Publish a draft settlement (id stl-...): it becomes the month\'s baseline and the month\'s published one before is superseded. A failing check refuses. dsh asks the user for approval before it runs; call it only when the user asked to publish.',
    parameters: { id: { type: 'string', description: 'Settlement id, stl-...', required: true }, note: { type: 'string', description: 'Why it is published, kept in its history' } },
    run: (service, args, exec, ctx) => settlementPublish(service as never, args, actorFrom(ctx as never, exec).by),
  },
  {
    name: 'decision_apply',
    description: 'Apply a proposal the user has confirmed: writes the decision table, re-applies it to every library, runs the engine on the sample city and the repository tests, and rolls everything back if any step fails. dsh asks the user for approval before it runs. Call it only after the user has confirmed the proposal (they send a message such as "确认应用决策提案 dp-...").',
    parameters: { id: { type: 'string', description: 'Proposal id, dp-...', required: true } },
    run: (service, args, exec) => decisionApply(service.proposalService, args, {
      outcome: 'allowed-once', via: 'tools/pre-execute ask', at: new Date().toISOString(),
      ...(exec.agent ? { sessionId: String(exec.agent.id) } : {}), callId: String(exec.callId),
      // The ask above showed the approver every deviation from the scheme text that the guards report.
      ...deviationEvidence(service, String((args as { id?: unknown }).id ?? '')),
    }),
  },
  {
    name: 'reconcile',
    description: 'Reconcile an engine run with the official settlement, station by station: total score and bonus / penalty within the tolerance (default 0.01), grade exactly. Every difference is attributed from the run\'s traces to 映射 (unmapped or unverified measure, missing value), 规则 (decision keys and rule objects of the stage), 覆盖 (an override applied or skipped differently, confirmed by re-running the city without it) or 数据批次 (station on one side only); an ambiguous one lists its candidates. Returns the agreement rate (acceptance line 99.5%), counts by cause and the top differing stations with trace ids, stores the reconciliation (the overview shows the latest) and shows the 对账结果 card; tableId holds every listed difference (站点, 排名区域, 站点难度, 项目, 引擎值, 官方值, 差异, 归因, 依据: the concrete reason — which measure is missing, which decision or override; each topDifferences item has it as basis, and reasons sums it up per cause — say these reasons in the reply, filtered or not) and stationsTableId every station side by side (排名区域, 站点难度, 目标线, 安全线, 引擎 / 官方 总分, 评级, 奖金, 扣罚, their differences, 评级是否一致, 归因) for answer to cite: a question about one region or one field (e.g. 广州-B, or 扣罚 > 0 but not 极差) is an answer over stationsTableId with where, not another tool. The official file is CSV or JSON (columns in Chinese or English, see data/official/README.md); default data/official/<period>/<city>.csv. Never reconcile real data against made-up official numbers: without an official file, ask the user for it; on synthetic or sample data synthetic: true makes a labelled synthetic settlement instead, and on a synthetic warehouse with no official file reconcile uses it by itself (autoSynthetic) — do not stop to ask for a file. The engine side is the given run, else a run on inputFile / input, else the built-in sample city (then labelled 样例数据). fields / causes narrow the card to the differences the user asked about; the rate stays over all stations.',
    parameters: {
      file: { type: 'string', description: 'Official results file (CSV or JSON), under data/official/; default data/official/<period>/<city>.csv' },
      officialText: { type: 'string', description: 'Official results as CSV or JSON text instead of a file' },
      synthetic: { type: 'boolean', description: 'Only for a run on synthetic or sample data with no official file: make a synthetic settlement from the run (a few known differences planted) to demonstrate reconciliation; labelled 合成数据, never an acceptance result. Refused for a real data source.' },
      runId: { type: 'string', description: 'Run id (run-…) or a metric_compute / score_compute result id to reconcile; omit to compute one' },
      inputFile: { type: 'string', description: 'City-month input JSON (stations, facts) to run the engine on when no runId is given; path relative to the repository' },
      tolerance: { type: 'number', description: 'Tolerance for total score and money, default 0.01' },
      fields: { type: 'array', description: 'Only list differences in these items (any of 总分 / 评级 / 奖金 / 扣罚 / 站点名单); an unknown item is refused with the list of usable ones', items: { type: 'json' } },
      causes: { type: 'array', description: 'Only list differences with these causes (any of 映射 / 规则 / 覆盖 / 数据批次); an unknown cause is refused with the list of usable ones', items: { type: 'json' } },
      ...VERSION,
    },
    run: (service, args) => reconcileTool(service, args),
  },
  {
    name: 'scheme_import',
    description: 'Import one city\'s metric library from its scheme tree (reference/<period>/<city>.json) in a temporary working copy: migrate from the base city\'s library, apply the decision table, run that city\'s library tests, and produce an audit report (test counts, differences against the base scheme, unmatched decisions, new open issues, low-confidence objects). dryRun defaults to true and only reports. With dryRun=false it writes data/library/<period>/<city>/, registers index.json (draft while open issues remain, else current) and drops the city\'s coverage entry in known-issues.mjs, only if the tests pass and dsh approval is granted. Load the scheme-import skill first.',
    parameters: {
      city: { type: 'string', description: 'City to import, e.g. 上海', required: true },
      period: { type: 'string', description: 'Scheme period, default the newest period under reference/' },
      base: { type: 'string', description: 'Base city whose library supplies the structure; default is the same city\'s library of the previous month when there is one, else 广州 of the same period' },
      basePeriod: { type: 'string', description: 'Period of the base library, default the period itself (or the previous month when the base is chosen automatically)' },
      dryRun: { type: 'boolean', description: 'true (default) only produces the audit report; false writes after tests pass and approval' },
    },
    run: (service, args, exec, ctx) => schemeImport(service.proposalService.repoRoot, args, report => askImportApproval(ctx, exec, report)),
  },
  {
    name: 'scheme_build',
    description: 'Build an assessment spec from one city scheme file at reference/<period>/<city>.json. action is guide, list, read, start, show, put, check, report, submit, fields, or bind. list needs no city (period defaults to the latest directory under reference/) and returns { period, cities: [{ city, draft, library, bindings }] }, where draft is null or { lastAction, errorCount, at } from the last build-log.jsonl record whose action is not read, library is whether data/library/<period>/<city>/assessment.json exists, and bindings is null or { unbound, at } from data/library/<period>/<city>/bindings.json (at is the file modification time, unbound is how many inputs have field null). Order: guide (the field structure of every section and the expression language; call it before writing, and again with section for one section), start a draft, read until every text unit has been returned, put the outline first and then each other section, check until there are 0 errors, report, and submit only after the user agrees. read returns one page of text units (from defaults to 0, limit defaults to 150 and is at most 400): total, from, next (the from of the next page, null at the end), and units with address, kind, section, and text; cite a unit by its address, never by a position. start writes <stateDir>/drafts/<period>/<city>/assessment.json (restart true rebuilds it; the default keeps an existing draft) and returns the draft path, a count for each section, sourceBlocks as that count, and previous (the previous month assessment path, or null). show returns the current draft of one section (array sections a page: from defaults to 0, limit defaults to 30 and is at most 60; total, from, next, content); use it to continue or fix an existing draft, for example after start kept one. put saves one section and then checks that section. mode replace is the default; array sections also accept merge, which replaces rows with the same id, appends rows without an id, and removes a row given {id, delete: true}. scheme, outline, entity, inputs, and roles are objects; sourceBlocks, scales, nodes, testCases, notInvolved, validationIssues, and changeLog are arrays. The put result is saved, section, count, errors (at most 30), and errorCount. check runs every check plus the synthetic run and returns errors, errorCount, byCheck, run, and cases. report returns the audit and a dsa/build card; ready is true only when errorCount is 0. submit refuses while any check fails and does not ask for approval; otherwise it asks for approval and, once granted, writes data/library/<period>/<city>/assessment.json and copies the scheme file to source/tree.json. It does not register index.json. An existing assessment.json or source/tree.json is refused unless overwrite is true. fields lists the current data source for a city that is already submitted: source id, a format note with an example, the entity query (target and columns, each with up to 8 sample values), and fields (field, kind, name, note, daily, ranged; day and fact text values also have up to 8 samples). No connected source returns 没有接数据源，先在数据源页面接上. No assessment.json returns 城市还没入库，先 submit. bind checks the whole bindings object and, only when there are no errors, asks for approval and writes data/library/<period>/<city>/bindings.json. Errors are returned and nothing is written. Missing format, period, city and source are filled in; source is the current data source id. The written result is { written: true, warnings, unbound }. Load the scheme-build skill first.',
    parameters: {
      action: { type: 'string', description: 'guide, list, read, start, show, put, check, report, submit, fields, or bind', required: true },
      city: { type: 'string', description: 'City whose scheme file is reference/<period>/<city>.json. Required for every action except guide and list' },
      period: { type: 'string', description: 'Period directory under reference/. Default: the latest directory name' },
      from: { type: 'number', description: 'read: first text-unit index, default 0. show: first row of an array section, default 0' },
      limit: { type: 'number', description: 'read: page size, default 150, at most 400. show: default 30, at most 60' },
      restart: { type: 'boolean', description: 'start: true rebuilds an existing draft; default false keeps it' },
      section: { type: 'string', description: 'guide: one section to explain (optional). show and put: scheme, outline, entity, inputs, roles, sourceBlocks, scales, nodes, testCases, notInvolved, validationIssues, or changeLog' },
      content: { type: 'json', description: 'put: that section. scheme, outline, entity, inputs, and roles are objects; the other sections are arrays' },
      mode: { type: 'string', description: 'put: replace (default) or merge. merge is only for an array section' },
      overwrite: { type: 'boolean', description: 'submit: true replaces an existing assessment.json or source/tree.json. Default false refuses and does not ask for approval' },
      bindings: { type: 'json', description: 'bind: the whole dsa-bindings/1 object. Missing format, period, city and source are filled in' },
    },
    run: (service, args, exec, ctx) => schemeBuild(
      service.proposalService.repoRoot,
      service.store.stateDir,
      args,
      approval => askBuildApproval(ctx, exec, approval),
      () => activeWarehouse(service),
    ),
  },
  {
    name: 'assessment_run',
    description: '按计算说明和绑定表，在当前数据源上算出结果。city 必填。period 省略时用这个城市最新一份已入库计算说明的期间。dataPeriod 给了就是试算：用那个月的数据按本期计算说明算，结论第一句写明，存档文件名带 trial，结果只作试算。limit 是返回的对象行数，默认 30，最大 200。from 是分页偏移，默认 0。没有绑定表时先用 scheme_build 的 fields、bind。列是 roles.total、roles.grade、roles.money，然后是 roles.items 的得分节点，列名用节点中文名。每个对象一行（有 roles.groupBy 时带分组）。grade 各取值的对象数。缺数据。算不出的对象只看总分、等级、奖惩这几列；考核项算不出不算失败。blockers 把算不出的格子按缺的输入汇总。结果存档路径。数字来自当前数据源，来源说明会标明是合成数据还是这个数据源。',
    parameters: {
      city: { type: 'string', description: '城市。库目录是 data/library/<期间>/<城市>/', required: true },
      period: { type: 'string', description: '期间 YYYY-MM。省略时用这个城市最新一份已入库计算说明的期间' },
      dataPeriod: { type: 'string', description: '试算：用这个月份的数据按本月计算说明算，结果只作试算' },
      limit: { type: 'number', description: '对象行数，默认 30，最大 200' },
      from: { type: 'number', description: '分页偏移，默认 0' },
    },
    run: (service, args) => assessmentRun(service.proposalService.repoRoot, service.store.stateDir, args, () => activeWarehouse(service)),
  },
  {
    name: 'render',
    mode: 'render',
    description: 'Render the four-part reply (conclusion, evidence, assumptions, risks). Two ways to ground numbers, and no sample-card fallback: (1) cite metric_compute / score_compute result ids in ref, refs, resultId or resultIds (res_<metric>@run-… or sc_<rule>@run-…) and the reply is built from that run; (2) write the numbers yourself — conclusion.numbers, table cells, tree values and bar actual/target as {v, text, tag, trace, run}, series and distribution with trace and run — using trace ids and runId from metric_compute, score_compute, station_diagnose or score_simulate. Every run must exist and every trace must be in that run\'s result.traces; mismatches are listed by location and the call fails (nothing is dropped). With neither a result id nor a number that carries run, the call fails and asks you to compute first. Sample or synthetic runs add a 不是真实结果 risk and a data-source assumption when you omitted them. Provisional decision keys the conclusion relies on are added under assumptions.',
    parameters: {
      components: { type: 'array', description: 'conclusion {type, text, numbers:{name:{v,text,tag,trace,run}}}: every number in text is a {name} placeholder, scheme thresholds included (tag quoted). A number tagged computed or temporary says where it comes from, and render checks it: a library number carries trace+run; one cell of a query or tool table says from: "sql_…:列名" or "tb_…:列名" and row (the text of that row, e.g. the station name; {列名: 值, …} when one column is not enough; left out for a one-row result); a count, sum, average, median or ratio says formula over such columns, e.g. "count({sql_…:站点})", "count({tb_…:得分} < 80)", "count({sql_…:区域} = \"花都\")", "sum({sql_…:缺口})", "{sql_…:三段} ÷ {sql_…:超时}". With none of these it is refused (a value is never looked up by itself); your own estimate is tag inferred, explained in the text. Evidence (table, tree, distribution, trend, bars, graph, process; every table header opens where its column comes from, and every numeric column is checked: a library column names its object in the header or ref (name or id) and its numbers carry trace+run or match the cited run per station (keep a 站点 column); a whole column taken from a tool result says from: "tb_…:列名" (the tableId of station_diagnose, score_simulate, score_compute), "sql_…:列名" (sql_query resultId) or a res_/sc_ result id (when every column says from the same sql_ or tb_ result, leave out rows and render copies them; to pick rows, write only the text column that names them, e.g. 站点, and leave the from columns empty: render fills them by those rows; numbers in a from or formula column may be plain numbers; an empty column whose header is a column of a tool table of this reply or of a result another column cites is filled the same way without from, and a column whose header and numbers equal one of this conversation\'s sql_query results is that query column), and a column with the label and values of a tool card column needs no from (keep the text column that names the rows, e.g. 考核项 or 站点, as the tool wrote it); a column you computed says formula, e.g. "{本月配送准时率} − {上月配送准时率}" with {} naming another column of the table, a library object of a cited run ({名称@run-…} for a specific run) or {sql_…:列名}, operators + − × ÷, parentheses, min/max/abs, whole-column sum/avg/median/count, and it is recomputed row by row (a wrong row or an operand without a value is refused; put a missing operand in the table as a column; leave the cells of a formula column empty and render computes them); scheme numbers (tag quoted) say ref to their scoring rule, parameter or target, and must be a number written in that object (for a grade rule, the 目标线 / 安全线 of the 站点难度 in the same row; a quoted conclusion number with ref is checked the same way); numbers are number cells {v,text,tag}, never text; text is what the card shows, so it is v written at its shown precision (84.8 for 84.78, 6.31% for 0.0631, keep the sign), one number and no placeholder (a number written as text is checked as a number; "低 100.0" is refused: use a sign); a transposed table whose rows are different objects is fine when every cell carries its trace and run; text columns and rank/序号 columns need nothing (shown as 模型撰写); rank and regional median come from tools, not formulas; after 3 refusals of one table only dropping the column or using a tool result is left), assumptions {type, items:[{kind: mapping | scope | premise | change, text, confirmed}]}, risks {type, items:[{level: error | warning | info, title, detail}]}. Or cite result ids via ref/refs/resultId.', items: { type: 'json' }, required: true },
    },
    run: async (service, args, exec) => {
      const outcome = await renderReply(service, args, exec.agent ? String(exec.agent.id) : '')
      // A failed render must be a tool error. Otherwise tools/post-execute would judge the model's input (which may
      // name a provisional object) and replace this message with a different block.
      if (outcome.value.found === false) throw new Error(typeof outcome.value.error === 'string' ? outcome.value.error : 'render 失败')
      return outcome
    },
  },
  {
    name: 'metric_query',
    mode: 'answer',
    description: 'Query library metrics or measures over one engine run: per station, or grouped by 排名区域 / 站点难度 / 全市. A station value is the engine trace; a group value puts the group\'s summed measures into the metric formula (sum of numerators ÷ sum of denominators, never an average of station ratios); a metric that cannot be grouped is listed under notGrouped with the reason. Returns tableId for answer to cite.',
    parameters: {
      metrics: { type: 'array', description: 'Metric or measure names, aliases or ids, e.g. ["配送准时率"]', items: { type: 'json' }, required: true },
      by: { type: 'string', description: '站点 (default), 排名区域, 站点难度 or 全市' },
      where: { type: 'string', description: 'Station filter, e.g. 站点难度 = A 且 配送准时率 < 95%' },
      sort: { type: 'string', description: 'e.g. 配送准时率 asc; default the first metric ascending' },
      limit: { type: 'number', description: 'Maximum rows' },
      from: { type: 'string', description: 'First day YYYY-MM-DD for a date range trial; omit for the month' },
      to: { type: 'string', description: 'Last day YYYY-MM-DD' },
      ...VERSION,
    },
    run: (service, args) => metricQuery(service, args),
  },
  {
    name: 'answer',
    mode: 'answer',
    description: ANSWER_DESCRIPTION,
    parameters: {
      conclusion: { type: 'string', description: '1–3 sentences; every number and every station name is a {slot}', required: true },
      slots: { type: 'json', description: 'Object: slot name → where its value comes from (kinds above)' },
      tables: { type: 'array', description: '{title, from, columns, rows, join?, note?}; columns: source column names, {column, header}, or {header, formula}; rows: {where, sort, limit} or a list of row names', items: { type: 'json' } },
      assumptions: { type: 'array', description: '{kind: mapping | scope | premise | change, text}', items: { type: 'json' } },
      risks: { type: 'array', description: '{level: error | warning | info, title, detail}', items: { type: 'json' } },
      estimates: { type: 'array', description: 'Your own estimates as text: {text, basis}; shown as 推断, never as numbers', items: { type: 'json' } },
      explain: { type: 'array', description: '{trace, run}: show the calculation tree of an engine trace', items: { type: 'json' } },
      city: { type: 'string', description: 'City of the library a lib slot reads, when no cited result names it' },
    },
    run: async (service, args) => {
      const outcome = await answer(service, args)
      if (outcome.value.found === false) throw new Error(typeof outcome.value.error === 'string' ? outcome.value.error : 'answer 失败')
      return outcome
    },
  },
  {
    name: 'export_excel',
    description: 'Export an engine run to an xlsx workbook (站点明细, 口径说明, Trace 清单) under DSA_EXPORT_DIR (default exports/ in the state directory). Pass resultIds from metric_compute / score_compute, or runId (run-…, or a result id) to export that whole run. With neither, the call fails. There is no sample workbook fallback.',
    parameters: {
      resultIds: { type: 'array', description: 'metric_compute / score_compute result ids (res_…@run-… / sc_…@run-…). Omit when passing runId.', items: { type: 'json' } },
      runId: { type: 'string', description: 'Run id (run-…) or a metric_compute / score_compute result id. Exports the whole run when resultIds is omitted.' },
    },
    run: (service, args) => exportExcel(service, args),
  },
]

/** Approval evidence naming the deviations from the scheme text that the guards reported for a proposal. */
function deviationEvidence(service: Context['dsaLibrary'], id: string): { deviations?: string[] } {
  const proposal = id ? service.proposalService.get(id) : null
  const deviations = proposal ? service.proposalService.deviations(proposal) : []
  return deviations.length ? { deviations } : {}
}

/** Ask dsh (`ctx.approval`) to let a real import write, once the audit shows the tests pass. Fails closed without an answerer. */
async function askImportApproval(ctx: Context, exec: ToolRunContext, report: ImportReport): Promise<Record<string, unknown> | false> {
  const get = (name: string): any => (ctx as unknown as { get(name: string): unknown }).get(name)
  const approval = get('approval')
  if (!approval || !exec.agent) throw new Error('没有 dsh 审批服务或不在对话回合内，不能写入指标库')
  const tests = report.tests
  const reason = `导入 ${report.city} 的指标库（${report.period}）：库测试 ${tests?.pass ?? 0}/${tests?.tests ?? 0} 通过，未解决疑点 ${report.openIssues?.length ?? 0} 条，将登记为 ${report.state}；写入 data/library/${report.period}/${report.city}/、index.json，并删除 known-issues.mjs 里该城市的 coverage 条目`
  const outcome: string = await approval.request({
    agent: exec.agent, toolName: 'scheme_import', callId: exec.callId, reason,
    displayReason: { en: `Import the ${report.city} metric library (${report.period}): tests pass, register as ${report.state}`, zh: reason },
  })
  return outcome === 'allowed-once' ? { outcome, via: 'ctx.approval', at: new Date().toISOString(), callId: String(exec.callId) } : false
}

/** Ask dsh (`ctx.approval`) to let scheme_build write, once every check has passed. Fails closed without an answerer. */
async function askBuildApproval(ctx: Context, exec: ToolRunContext, request: BuildApproval): Promise<Record<string, unknown> | false> {
  const get = (name: string): any => (ctx as unknown as { get(name: string): unknown }).get(name)
  const approval = get('approval')
  if (!approval || !exec.agent) throw new Error('没有 dsh 审批服务或不在对话回合内，不能写入计算说明')
  const outcome: string = await approval.request({
    agent: exec.agent, toolName: 'scheme_build', callId: exec.callId, reason: request.reason,
    displayReason: {
      en: request.path.endsWith('/bindings.json')
        ? `Write ${request.path}`
        : `Write the assessment for ${request.city} (${request.period}): ${request.nodes} nodes, ${request.issues} issues, ${request.path}`,
      zh: request.reason,
    },
  })
  return outcome === 'allowed-once' ? { outcome, via: 'ctx.approval', at: new Date().toISOString(), callId: String(exec.callId) } : false
}

/** Tools whose execution waits for dsh's approval. */
const NEEDS_APPROVAL: ReadonlySet<string> = new Set(['decision_apply'])

/** Detach an outcome into lossless JSON. */
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue

/**
 * Register the library tools and their policies.
 * @param ctx - Host plugin context; `ctx.dsaLibrary` holds the shared library loader and the proposal service.
 */
export function apply(ctx: Context): void {
  // compute() without an input asks this service; the compute tools still fetch and pass the input themselves.
  // The 数据源 page's connections: the list lives under $DSH_HOME, passwords in dsh's credential store when it is loaded.
  ctx.effect(() => {
    const repoRoot = ctx.dsaLibrary.proposalService.repoRoot
    const get = (name: string): unknown => (ctx as unknown as { get(name: string): unknown }).get(name)
    const sources = new DataSourceRegistry({
      file: listFilePath(),
      repoRoot,
      secrets: () => {
        const credentials = get('credentials') as CredentialRecords | undefined
        return credentials ? credentialSecrets(credentials) : null
      },
      env: () => envSource(process.env, repoRoot),
      probe: sourceProbe(repoRoot),
    })
    useRegistry(sources)
    // field mappings saved in use go to the state directory, not the repository's files
    const { store } = ctx.dsaLibrary
    useStateOverlay(store.stateDir !== store.root ? { repoRoot, stateDir: store.stateDir } : null)
    ctx.dsaLibrary.setDataService(libraryDataService(ctx.dsaLibrary, sources))
    return () => {
      ctx.dsaLibrary.setDataService(null)
      useRegistry(null)
      useStateOverlay(null)
      void closeWarehouse()
    }
  })
  // Applying a proposal rewrites the decision table and the libraries: dsh asks the user before the tool body runs
  // (`ask` goes through ctx.approval and fails closed without an answerer or under the `never` policy).
  // Saving a field mapping writes the primary source's mapping file; a dry run only reads.
  ctx.on('tools/pre-execute', (exec, next) => {
    if (exec.name !== 'mapping_save') return next()
    const args = (exec.arguments ?? {}) as Record<string, unknown>
    if (args.dryRun === true) return next()
    const draft = draftOfArgs(args)
    const what = draft.kind === 'entity' ? '站点映射（站点列表）' : `度量 ${String(args.measure ?? '')} 的映射（${draft.sql ? `整段查询 ${draft.sql.slice(0, 80)}` : `${draft.table ?? ''} · ${draft.value ?? ''}`}）`
    return Promise.resolve({
      kind: 'ask' as const,
      reason: `保存${what}：先在主数据库上试算，通过才写进这个数据源的映射文件，并记为已验证`,
      displayReason: { en: `Save the field mapping of ${String(args.measure ?? 'the station list')} into the primary source's mapping file after a passing trial`, zh: `保存${what}：试算通过才写入主数据库的映射文件，记为已验证` },
    })
  })

  ctx.on('tools/pre-execute', (exec, next) => {
    if (exec.name !== 'settlement_publish') return next()
    const id = String((exec.arguments as { id?: unknown } | null)?.id ?? '')
    const s = ctx.dsaLibrary.settlementStore.get(id)
    const warnings = s ? s.checks.filter(c => c.state !== 'pass').map(c => `${c.label}：${c.detail}`) : []
    return Promise.resolve({
      kind: 'ask' as const,
      reason: `发布结算批次 ${id}${s ? `（${s.city} ${s.period}，${s.input.stations} 个站点）` : ''}：本月工具结果以它为基线，原来已发布的批次作废${warnings.length ? `。需注意：${warnings.join('；')}` : ''}`,
      displayReason: { en: `Publish settlement ${id} as the month's baseline`, zh: `发布结算批次 ${id}，作为本月基线${warnings.length ? `（${warnings.length} 项需注意）` : ''}` },
    })
  })

  ctx.on('tools/pre-execute', (exec, next) => {
    if (!NEEDS_APPROVAL.has(exec.name)) return next()
    const id = typeof (exec.arguments as { id?: unknown } | null)?.id === 'string' ? (exec.arguments as { id: string }).id : ''
    const proposal = id ? ctx.dsaLibrary.proposalService.get(id) : null
    const deviations = proposal ? ctx.dsaLibrary.proposalService.deviations(proposal) : []
    const note = deviations.length ? `。注意：该提案偏离方案原文：${deviations.join('；')}` : ''
    return Promise.resolve({
      kind: 'ask' as const,
      reason: `应用决策提案 ${id}${proposal ? `（修改 ${proposal.key}）` : ''}：写入决策表，重新应用到全部指标库，跑引擎回归和库校验，失败则整体回退${note}`,
      displayReason: { en: `Apply decision proposal ${id}: rewrite the decision table and libraries, run tests, roll back on failure${deviations.length ? ' — deviates from the scheme text' : ''}`, zh: `应用决策提案 ${id}${proposal ? `（修改 ${proposal.key}）` : ''}：改决策表和指标库，跑测试，失败则回退${note}` },
    })
  })

  // A rendered conclusion that rests on provisional decisions has to list them under its assumptions.
  ctx.on('tools/post-execute', (exec, result, next) => {
    const block = renderPostDecision(ctx.dsaLibrary.store, exec, result)
    return block ? Promise.resolve(block) : next()
  })

  const mode = replyMode()
  if (mode === 'answer') gateTools(ctx)
  // reruns use the current mode's body of a tool defined per mode (a Map over TOOLS kept the last one, so a render-mode
  // station_diagnose snapshot came back as an answer card), and the other mode's body only for names this mode lacks
  ctx.effect(() => {
    const disposers = registerRerunners(ctx, rerunBodies(TOOLS, mode))
    return () => { for (const dispose of disposers) dispose() }
  })
  for (const tool of TOOLS) {
    if (tool.mode && tool.mode !== mode) continue
    ctx.tools.register(defineTool({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      output: {
        schema: { type: 'json' },
        // one line: every later model call re-reads the result, and indentation is a third of its size
        render: (_args, value) => [{ type: 'text', text: JSON.stringify((value as { model?: JsonValue }).model ?? value) }],
        presentationMeta: (_args, value) => (value as { meta?: JsonValue }).meta ?? null,
      },
      async execute(args, exec) {
        // tool tables and sql results are kept per conversation (session-scope.ts); a call outside one is its own
        // a result tool's card is also kept as a snapshot with its recipe, for the 结果 tab (results-hook.ts)
        const outcome = await inSession(exec.agent ? String(exec.agent.id) : `call:${String(exec.callId)}`,
          () => runAndRecord(tool.name, () => tool.run(ctx.dsaLibrary, args, exec, ctx), args, ctx.dsaLibrary, Boolean(exec.agent)))
        // the answer card is the reply: the turn ends with it, so no model call follows only to say so
        if (tool.name === 'answer' && outcome.value.found !== false) exec.concludeTurn()
        const answered = ANSWER_CARDS.has(tool.name) && outcome.meta && outcome.value.found !== false
        return json({ model: answered ? { ...outcome.value, reply: REPLY_RULE } : outcome.value, meta: outcome.meta })
      },
    }))
  }
}

/** A conversation's agent as the gates use it: its scoped context masks tools for that conversation alone. */
interface GatedAgent { ctx: { tools: { restrict(filter: { deny: string[] }): () => void } } }

/** `/<skill>` at a line start of the user's own message loads that skill without the skill tool (tool-skill). */
const SKILL_GESTURE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g

/** Answer mode: the host's development, shell and library-writing tools stay out of the request until needed (tool-gates.ts). */
function gateTools(ctx: Context): void {
  const gates = toolGates<GatedAgent>({
    names: agent => ctx.tools.schemas(agent as never).map(tool => tool.name),
    deny: (agent, names) => agent.ctx.tools.restrict({ deny: [...names] }),
  })
  ctx.on('agent/created', ({ agent }) => { gates.created(agent as unknown as GatedAgent) })
  ctx.on('tools/post-execute', (exec, _result, next) => {
    const name = (exec.arguments as { name?: unknown } | null)?.name
    if (exec.name === 'skill' && exec.agent && typeof name === 'string') gates.skillLoaded(exec.agent as unknown as GatedAgent, name)
    else if (exec.agent) gates.toolRan(exec.agent as unknown as GatedAgent, exec.name)
    return next()
  })
  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    for (const message of messages) {
      if ((message.source as { kind?: unknown }).kind !== 'user') continue
      for (const block of message.content) {
        if (block.type !== 'text') continue
        for (const match of block.text.matchAll(SKILL_GESTURE)) {
          if (match[2] && UNLOCKS[match[2]]) gates.skillLoaded(agent as unknown as GatedAgent, match[2])
        }
      }
    }
    return next()
  })
}
