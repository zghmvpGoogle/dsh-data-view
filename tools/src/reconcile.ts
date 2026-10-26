// reconcile: compare an engine run with the official settlement, station by station, and attribute each difference to
// 映射 / 规则 / 覆盖 / 数据批次 from the run's traces (core in engine/src/reconcile.ts). The result is stored in
// data/runs/reconcile-*.json so the overview can show the latest agreement rate.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ColumnLineage, ColumnRef, ReconcileMeta, ReconcileRow } from '@dsa/fixtures'
import { columnRef, derivedNode, inline, libraryLink, officialNode, textNode } from './column-lineage.ts'
import type { ReconciliationRecord, LibraryDoc, LibraryIndexEntry, RunRecord } from '@dsa/library-host/client'
import type { ReconcileStore } from '@dsa/library-host'
import type { ToolOutcome } from './handlers.ts'
import { notFound, str, type Args } from './handlers.ts'
import { loadRun, parseResultId, pickEntry, SAMPLE_NOTE, type RunServices } from './run-util.ts'
import { provenanceForRun } from './compute.ts'
import { activeWarehouse } from './warehouse.ts'

/** What reconcile needs of the library host. */
export interface ReconcileServices extends RunServices { reconcileStore: ReconcileStore }

const ROWS_IN_CARD = 20
const ROWS_IN_RESULT = 10

/** The official file a call names: inside data/official/ or the temporary directory (demo and test files), nowhere else. */
export function resolveOfficialPath(repoRoot: string, file: string): string {
  const full = resolve(repoRoot, file)
  const inside = (root: string): boolean => { const rel = relative(root, full); return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) }
  if (!inside(join(repoRoot, 'data/official')) && !inside(tmpdir())) {
    throw new Error(`官方结果文件只能放在 data/official/ 下（或系统临时目录），${file} 不在其中`)
  }
  return full
}

/** The conventional file of a city-month: data/official/<period>/<city>.csv (or .json). */
function defaultOfficialFile(repoRoot: string, period: string, city: string): string | null {
  for (const ext of ['csv', 'json']) {
    const file = join(repoRoot, 'data/official', period, `${city}.${ext}`)
    if (existsSync(file)) return file
  }
  return null
}

const fmt = (v: unknown): string => (v === null || v === undefined ? '—' : typeof v === 'number' ? String(Math.round(v * 100) / 100) : String(v))

/** What reconcileText needs of the engine (the host pipeline, or the engine module itself). */
export interface ReconcileEngine {
  reconcile(input: any): any
  summarizeReport(report: any): string
  runCity(lib: any, input: any): any
}

/**
 * Reconcile a stored run with official results: mapping status, the counterfactual re-run without one override, the report
 * and the record to store. Shared by the reconcile tool and scripts/reconcile/backtest.mjs.
 */
export function reconcileText(o: {
  entry: LibraryIndexEntry
  doc: LibraryDoc
  run: Pick<RunRecord, 'id' | 'source' | 'logSeq' | 'result' | 'stationNames' | 'input'>
  official: unknown
  officialFile: string
  /** The official file's content, for the record id. */
  officialText: string
  mappings: Array<Record<string, any>>
  pipeline: ReconcileEngine
  tolerance?: number
  warnings?: string[]
}): { report: any; record: ReconciliationRecord; text: string } {
  const { entry, doc, run, pipeline } = o
  const city = entry.scope.values.join('、')
  const measures = o.mappings.filter(m => m.kind === 'measure')
  // same rule as the guards' isVerified: a failed verification record is not verified
  const verified = (m: Record<string, any>): boolean => {
    const v = m.verification
    return v === 'verified' || (typeof v === 'object' && v !== null && (v.state === 'verified' || v.verified === true))
  }
  const mappingOf = (id: string): 'verified' | 'mapped' | 'unmapped' => {
    const rows = measures.filter(x => x.target === id)
    return !rows.length ? 'unmapped' : rows.some(verified) ? 'verified' : 'mapped'
  }
  const overrideNames = Object.fromEntries((doc.overrides ?? []).map((x: any) => [x.id, x.name ?? x.id]))
  const probe = run.input
    ? (overrideId: string) => {
        if (!(doc.overrides ?? []).some((x: any) => x.id === overrideId)) return null
        const lib = structuredClone(doc) as any
        lib.overrides = lib.overrides.filter((x: any) => x.id !== overrideId)
        return pipeline.runCity(lib, structuredClone(run.input))
      }
    : undefined
  const tolerance = o.tolerance ?? 0.01
  const report = pipeline.reconcile({ result: run.result, official: o.official, names: run.stationNames, tolerance, mappingOf, ...(probe ? { probe } : {}), overrideNames })
  report.warnings.push(...(o.warnings ?? []))
  if (run.logSeq !== (doc.changeLog?.at(-1)?.seq ?? 0)) report.warnings.push('这次运行用的是库的旧版本（库之后有改动），反事实验证按当前库重算，可能与运行不符；建议重新计算后再对账')
  if (run.source === 'sample') report.warnings.push(`引擎一侧是样例城市数据，不是真实经营数据：${SAMPLE_NOTE}`)
  const text = pipeline.summarizeReport(report)
  const officialHash = createHash('sha256').update(o.officialText).digest('hex')
  const id = `reconcile-${createHash('sha256').update(JSON.stringify([run.id, officialHash, tolerance])).digest('hex').slice(0, 12)}`
  const record: ReconciliationRecord = {
    id, versionId: entry.versionId, city, period: entry.period, runId: run.id, createdAt: new Date().toISOString(), officialFile: o.officialFile,
    source: run.source, tolerance, stations: report.stations, agreed: report.agreed, rate: report.rate, passed: report.passed,
    differences: report.diffs.length, byCause: report.byCause, ambiguous: report.ambiguous, text, report,
    // the loader marks synthetic warehouse input in facts.note
    synthetic: run.source === 'warehouse' && /合成/.test(String((run.input as { facts?: { note?: unknown } } | undefined)?.facts?.note ?? '')),
  }
  return { report, record, text }
}

/** How the card and the result name a synthetic settlement. */
const SYNTHETIC_OFFICIAL = '（合成官方结果：由当前合成数据生成并植入已知差异，不是真实结算）'

/**
 * A synthetic settlement for a run on synthetic or sample data (scripts/synthetic/official.mjs): the engine's own
 * result on the run's input with a few planted differences, or without them when the city is too small to plant.
 */
async function syntheticOfficial(repoRoot: string, run: RunRecord, doc: LibraryDoc): Promise<string> {
  const file = join(repoRoot, 'scripts/synthetic/official.mjs')
  if (!existsSync(file)) throw new Error('数据仓库里没有 scripts/synthetic/official.mjs')
  const { makeOfficial } = await import(pathToFileURL(file).href) as { makeOfficial: (o: { truth: unknown; lib: unknown; plant?: boolean }) => { csv: string } }
  try { return makeOfficial({ truth: run.input, lib: doc, plant: true }).csv } catch { return makeOfficial({ truth: run.input, lib: doc }).csv }
}

/** reconcile tool body. */
export async function reconcileTool(svc: ReconcileServices, args: Args): Promise<ToolOutcome> {
  const entry0 = pickEntry(svc.store, args)
  const runArg = str(args.runId)
  const parsed = parseResultId(runArg)
  const runId = parsed?.runId ?? (runArg || undefined)
  if (runId !== undefined && !/^run-[0-9a-f]{12}$/.test(runId)) return notFound('reconcile', `运行 ${runArg} 不是 run-… 或 metric_compute / score_compute 返回的结果 id`, { runId: runArg })
  const found = runId ? loadRun(svc, runId) : null
  if (runId && !found) return notFound('reconcile', `运行 ${runId} 不存在或已被清理，请重新计算`, { runId })
  const entry = found?.entry ?? entry0
  const doc = found?.doc ?? (entry ? svc.store.doc(entry.versionId) : null)
  if (!entry || !doc) return notFound('reconcile', '没有可用的指标库版本')
  const repoRoot = svc.proposalService.repoRoot
  const city = entry.scope.values.join('、')

  // The official results: a file, text given inline, or (synthetic data only) a synthetic settlement made after the run.
  const synthetic = args.synthetic === true
  const looked = await activeWarehouse(svc)
  const syntheticHint = looked.warehouse?.synthetic || !looked.warehouse ? '当前是合成或样例数据：要演示对账，可以用 synthetic: true 生成合成官方结果（标“合成数据”，不是真实结算）。' : ''
  let text = '', officialFile = SYNTHETIC_OFFICIAL
  try {
    if (synthetic) { /* made below, from the run */ }
    else if (str(args.officialText)) { text = str(args.officialText); officialFile = '（对话内给出的文本）' }
    else {
      const named = str(args.file)
      const path = named ? resolveOfficialPath(repoRoot, named) : defaultOfficialFile(repoRoot, entry.period, entry.scope.values[0] ?? '')
      if (!path || !existsSync(path)) return notFound('reconcile', named ? `找不到官方结果文件 ${named}` : `没有官方结果：data/official/${entry.period}/${entry.scope.values[0]}.csv 不存在。请向用户要官方结算表（格式见 data/official/README.md），不要用样例数据凑。${syntheticHint}`, { period: entry.period, city })
      text = readFileSync(path, 'utf8')
      const rel = relative(repoRoot, path)
      officialFile = rel.startsWith('..') ? path : rel.split(sep).join('/')
    }
  } catch (error) {
    return notFound('reconcile', error instanceof Error ? error.message : String(error))
  }

  const pipeline = await svc.proposalService.pipeline()

  // The run: given, or computed now on the input file / inline input / sample city.
  let summaryId = runId
  if (!summaryId) {
    let input: any
    const inputFile = str(args.inputFile)
    if (inputFile) {
      try { input = JSON.parse(readFileSync(resolve(repoRoot, inputFile), 'utf8')) } catch (error) { return notFound('reconcile', `站点输入文件读不了：${error instanceof Error ? error.message : String(error)}`, { inputFile }) }
    } else if (args.input && typeof args.input === 'object') input = args.input
    try { summaryId = (await svc.runStore.compute(entry.versionId, input)).id } catch (error) { return notFound('reconcile', error instanceof Error ? error.message : String(error)) }
  }
  const { run } = loadRun(svc, summaryId)!

  if (synthetic) {
    const unreal = run.source === 'sample' || provenanceForRun(run, looked.warehouse).synthetic
    if (!unreal) return notFound('reconcile', '这次运行用的是真实数据源，不能拿合成官方结果对账；请向用户要官方结算表。', { runId: run.id })
    try { text = await syntheticOfficial(repoRoot, run, doc) } catch (error) {
      return notFound('reconcile', `合成官方结果生成失败：${error instanceof Error ? error.message : String(error)}`, { runId: run.id })
    }
  }
  let official
  try { official = pipeline.parseOfficial(text) } catch (error) {
    return notFound('reconcile', `官方结果文件读不了：${error instanceof Error ? error.message : String(error)}`, { file: officialFile })
  }

  const { report, record, text: summaryText } = reconcileText({
    entry, doc, run, official, officialFile, officialText: text, mappings: svc.store.mappings(), pipeline,
    ...(typeof args.tolerance === 'number' && args.tolerance >= 0 ? { tolerance: args.tolerance } : {}),
  })
  svc.reconcileStore.save(record)
  const { id } = record
  const text0 = summaryText
  const sample = run.source === 'sample'

  const rowOf = (d: any): ReconcileRow => {
    const f = d.fields.find((x: any) => x.field === d.stage) ?? null
    return {
      station: d.station, name: d.name, field: f ? f.label : '站点名单',
      engine: f ? fmt(f.engine) : d.cause === '数据批次' && d.trace ? '有' : '无', official: f ? fmt(f.official) : d.trace ? '无' : '有',
      delta: f?.delta === null || f?.delta === undefined ? '—' : (f.delta > 0 ? '+' : '') + String(f.delta),
      cause: d.cause, ambiguous: d.ambiguous,
      candidates: d.candidates.filter((c: any) => c.strength > 0).slice(0, 3).map((c: any) => ({ cause: c.cause, label: c.label, keys: c.keys.slice(0, 12), strength: c.strength })),
      decisionKeys: d.decisionKeys, trace: d.trace, note: d.note,
    }
  }
  const rows = report.diffs.slice(0, ROWS_IN_CARD).map(rowOf)
  const meta: ReconcileMeta = {
    kind: 'dsa/reconcile', traces: {}, id, version: entry.label, period: entry.period, runId: run.id, officialFile, sample, tolerance: record.tolerance,
    stations: report.stations, agreed: report.agreed, rate: report.rate, passed: report.passed,
    byCause: (Object.entries(report.byCause) as Array<[string, number]>).map(([cause, count]) => ({ cause, count })),
    ambiguous: report.ambiguous, totalDiffs: report.diffs.length, rows, warnings: report.warnings,
    columns: reconcileColumns(entry.versionId, [...new Set<string>(rows.map((row: ReconcileRow) => row.field))], officialFile, synthetic, record.tolerance),
  }
  const decisionKeys = [...new Set(report.diffs.flatMap((d: any) => d.decisionKeys as string[]))].sort()
  const pendingKeys = svc.store.pendingKeys(entry.period, decisionKeys as string[])
  return {
    value: {
      reconciliationId: id, runId: run.id, versionId: entry.versionId, city, period: entry.period, officialFile,
      stations: report.stations, agreed: report.agreed, rate: report.rate, ratePercent: `${(report.rate * 100).toFixed(2)}%`, passed: report.passed,
      threshold: '99.5%', tolerance: record.tolerance, differences: report.diffs.length, byCause: report.byCause, ambiguous: report.ambiguous, byField: report.byField,
      summary: text0,
      topDifferences: report.diffs.slice(0, ROWS_IN_RESULT).map((d: any) => ({
        station: d.station, name: d.name, stage: d.stage, fields: d.fields, cause: d.cause, ambiguous: d.ambiguous,
        candidates: d.candidates.slice(0, 4), ruledOut: d.ruledOut, decisionKeys: d.decisionKeys, trace: d.trace, note: d.note,
      })),
      warnings: report.warnings,
      label: sample || synthetic ? 'assumed' : undefined, dataSource: run.source,
      ...(synthetic ? { syntheticOfficial: '官方一侧是合成结果：由这次运行的输入算出，再植入几处已知差异（映射、规则、覆盖、数据批次），只用于演示对账，一致率不是验收结果' } : {}),
      provisional: pendingKeys.length > 0, decisionKeys,
    },
    meta,
  }
}

/** Lineage id (dsaLibrary.lineage accepts these aliases) of an engine-side field of the settlement. */
const FIELD_OBJECT: Record<string, string> = { 总分: 'total', 评级: 'grade', 奖金: 'bonus', 扣罚: 'penalty', 站点名单: 'station' }

/**
 * Header lineage of the 对账结果 table.
 * @param fields - the compared fields the rows show (总分 / 评级 / 奖金 / 扣罚 / 站点名单).
 * @param synthetic - the official side was generated by this run for a demonstration.
 */
export function reconcileColumns(versionId: string, fields: readonly string[], officialFile: string, synthetic: boolean, tolerance: number): Record<string, ColumnLineage> {
  const refs: Record<string, ColumnRef> = {}
  for (const field of fields) {
    const id = FIELD_OBJECT[field]
    if (id) refs[field] = libraryLink(versionId, id)
  }
  const linked = fields.filter(field => refs[field])
  const single = fields.length === 1 && linked.length === 1 ? refs[linked[0] as string] : undefined
  const engine: ColumnLineage = single && 'id' in single
    ? single
    : inline(derivedNode('引擎值', `引擎值 = 本行「{字段}」对应项目的引擎计算结果${linked.length ? `：${linked.map(field => `{${field}}`).join('、')}` : ''}`, { 字段: columnRef('field'), ...refs }, {
      description: '每行比对的项目见「字段」列；数值是这次运行按方案算出的结果，点开单元格可看计算过程。',
    }))
  const officialColumn = fields.length === 1 ? fields[0] : undefined
  return {
    station: libraryLink(versionId, 'station'),
    field: inline(textNode('字段', '这一行比对的项目：按 总分 → 评级 → 奖金 → 扣罚 的顺序，取第一个不一致的项目（后面的项目通常随之不同）；只有一边有这个站点时写“站点名单”。')),
    engine,
    official: inline(officialNode('官方值', { file: officialFile, ...(officialColumn ? { column: officialColumn } : {}), synthetic })),
    delta: inline(derivedNode('差异', '差异 = {引擎值} − {官方值}', { 引擎值: columnRef('engine'), 官方值: columnRef('official') }, {
      description: `评级、站点名单这类非数值项写“—”；差值不超过 ${tolerance} 视为一致，不列出。`,
    })),
    cause: inline(textNode('归因', '对这一行比对的项目，查这一步计算用到的 trace 判定原因：只有一边有这个站点 → 数据批次；总分下的度量缺值、或用的字段映射未映射 / 未验证 → 映射；依赖代确认决策或规则对象 → 规则；这个站被覆盖规则改过分（去掉覆盖重算能还原官方值时为确认） → 覆盖。证据强度相同的原因并列时标“待判断”，写最上游的一个。', [
      { label: '可能取值', value: '映射、规则、覆盖、数据批次' },
    ])),
    basis: inline(textNode('依据', '判定归因时用到的证据：首要归因的说明，以及相关的代确认决策和其余候选归因（点开可看）。')),
  }
}

