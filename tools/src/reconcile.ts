// reconcile: compare an engine run with the official settlement, station by station, and attribute each difference to
// 映射 / 规则 / 覆盖 / 数据批次 from the run's traces (core in engine/src/reconcile.ts). The result is stored in
// data/runs/reconcile-*.json so the overview can show the latest agreement rate.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ReconcileMeta, ReconcileRow } from '@dsa/fixtures'
import type { ReconciliationRecord, LibraryDoc, LibraryIndexEntry, RunRecord } from '@dsa/library-host/client'
import type { ReconcileStore } from '@dsa/library-host'
import type { ToolOutcome } from './handlers.ts'
import { notFound, str, type Args } from './handlers.ts'
import { loadRun, parseResultId, pickEntry, SAMPLE_NOTE, type RunServices } from './run-util.ts'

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

  // The official results: a file, or text given inline.
  let text: string, officialFile: string
  try {
    if (str(args.officialText)) { text = str(args.officialText); officialFile = '（对话内给出的文本）' }
    else {
      const named = str(args.file)
      const path = named ? resolveOfficialPath(repoRoot, named) : defaultOfficialFile(repoRoot, entry.period, entry.scope.values[0] ?? '')
      if (!path || !existsSync(path)) return notFound('reconcile', named ? `找不到官方结果文件 ${named}` : `没有官方结果：data/official/${entry.period}/${entry.scope.values[0]}.csv 不存在。请向用户要官方结算表（格式见 data/official/README.md），不要用样例数据凑。`, { period: entry.period, city })
      text = readFileSync(path, 'utf8')
      const rel = relative(repoRoot, path)
      officialFile = rel.startsWith('..') ? path : rel.split(sep).join('/')
    }
  } catch (error) {
    return notFound('reconcile', error instanceof Error ? error.message : String(error))
  }

  const pipeline = await svc.proposalService.pipeline()
  let official
  try { official = pipeline.parseOfficial(text) } catch (error) {
    return notFound('reconcile', `官方结果文件读不了：${error instanceof Error ? error.message : String(error)}`, { file: officialFile })
  }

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
  }
  const decisionKeys = [...new Set(report.diffs.flatMap((d: any) => d.decisionKeys as string[]))].sort()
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
      label: sample ? 'assumed' : undefined, dataSource: run.source,
      provisional: decisionKeys.length > 0, decisionKeys,
    },
    meta,
  }
}
