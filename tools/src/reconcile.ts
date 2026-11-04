// reconcile: compare an engine run with the official settlement, station by station, and attribute each difference to
// 映射 / 规则 / 覆盖 / 数据批次 from the run's traces (core in engine/src/reconcile.ts). The result is stored in
// <runs dir>/reconcile-*.json so the overview can show the latest agreement rate.
import { formatNumber, formatRatio } from '@dsa/fixtures'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CellValue, ColumnLineage, ColumnRef, ReconcileMeta, ReconcileRow } from '@dsa/fixtures'
import { columnRef, derivedNode, inline, libraryLink, officialNode, textNode } from './column-lineage.ts'
import type { ReconciliationRecord, LibraryDoc, LibraryIndexEntry, RunRecord } from '@dsa/library-host/client'
import type { ReconcileStore } from '@dsa/library-host'
import type { ToolOutcome } from './handlers.ts'
import { notFound, str, type Args } from './handlers.ts'
import { loadRun, parseResultId, pickEntry, publishedRun, SAMPLE_NOTE, type RunServices } from './run-util.ts'
import { provenanceForRun } from './compute.ts'
import { saveToolTable } from './tool-tables.ts'
import { activeWarehouse } from './warehouse.ts'

/** What reconcile needs of the library host. */
export interface ReconcileServices extends RunServices { reconcileStore: ReconcileStore }

const ROWS_IN_CARD = 20
const ROWS_IN_RESULT = 10

/** The items a `fields` filter may name: the compared fields, and 站点名单 for a station on one side only. */
const FILTER_FIELDS: readonly string[] = ['总分', '评级', '奖金', '扣罚', '站点名单']
/** The causes a `causes` filter may name. */
const FILTER_CAUSES: readonly string[] = ['映射', '规则', '覆盖', '数据批次']

/** A filter list: an array of values, or one string with the values separated by comma / 顿号. */
function listArg(v: unknown): string[] {
  const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,，、]/) : []
  return items.map(x => typeof x === 'string' ? x.trim() : String(x ?? '')).filter(Boolean)
}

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

  // The user's filter of the listed differences; the rate and counts stay over all stations.
  const wantedFields = listArg(args.fields)
  const wantedCauses = listArg(args.causes)
  const badFields = wantedFields.filter(f => !FILTER_FIELDS.includes(f))
  if (badFields.length) return notFound('reconcile', `fields 里的「${badFields.join('、')}」不是可比对的项目；可用值：${FILTER_FIELDS.join('、')}`, { fields: badFields, availableFields: [...FILTER_FIELDS] })
  const badCauses = wantedCauses.filter(c => !FILTER_CAUSES.includes(c))
  if (badCauses.length) return notFound('reconcile', `causes 里的「${badCauses.join('、')}」不是可用的归因；可用值：${FILTER_CAUSES.join('、')}`, { causes: badCauses, availableCauses: [...FILTER_CAUSES] })
  const fieldIds = wantedFields.filter(f => f !== '站点名单').map(f => FIELD_OBJECT[f] as string)
  const wantsStationList = wantedFields.includes('站点名单')

  // The official results: a file, text given inline, or (synthetic data only) a synthetic settlement made after the run.
  let synthetic = args.synthetic === true
  const looked = await activeWarehouse(svc)
  // On a synthetic warehouse with no official file and none named, the synthetic settlement is the only one there can
  // be: use it (labelled) rather than stop the conversation to ask for a file that does not exist.
  let autoSynthetic = false
  const syntheticHint = looked.warehouse?.synthetic || !looked.warehouse ? '当前是合成或样例数据：要演示对账，可以用 synthetic: true 生成合成官方结果（标“合成数据”，不是真实结算）。' : ''
  let text = '', officialFile = SYNTHETIC_OFFICIAL
  try {
    if (synthetic) { /* made below, from the run */ }
    else if (str(args.officialText)) { text = str(args.officialText); officialFile = '（对话内给出的文本）' }
    else {
      const named = str(args.file)
      const path = named ? resolveOfficialPath(repoRoot, named) : defaultOfficialFile(repoRoot, entry.period, entry.scope.values[0] ?? '')
      if ((!path || !existsSync(path)) && !named && looked.warehouse?.synthetic) { synthetic = autoSynthetic = true }
      else if (!path || !existsSync(path)) return notFound('reconcile', named ? `找不到官方结果文件 ${named}` : `没有官方结果：data/official/${entry.period}/${entry.scope.values[0]}.csv 不存在。请向用户要官方结算表（格式见 data/official/README.md），不要用样例数据凑。${syntheticHint}`, { period: entry.period, city })
      else {
        text = readFileSync(path, 'utf8')
        const rel = relative(repoRoot, path)
        officialFile = rel.startsWith('..') ? path : rel.split(sep).join('/')
      }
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
    // without an input, the month's published settlement is what the official result is compared with
    if (input === undefined) summaryId = publishedRun(svc, entry)?.run.id ?? ''
    if (!summaryId) try { summaryId = (await svc.runStore.compute(entry.versionId, input)).id } catch (error) { return notFound('reconcile', error instanceof Error ? error.message : String(error)) }
  }
  const { run } = loadRun(svc, summaryId)!
  // A sample city or a synthetic warehouse may be compared with a synthetic settlement (a demonstration only).
  const provenance = provenanceForRun(run, looked.warehouse)
  const unreal = run.source === 'sample' || provenance.synthetic
  // Either side being synthetic makes the agreement rate a demonstration, not an acceptance result.
  const synth = provenance.synthetic || synthetic

  if (synthetic) {
    if (!unreal) return notFound('reconcile', '这次运行用的是真实数据源，不能拿合成官方结果对账；请向用户要官方结算表。', { runId: run.id })
    // a synthetic warehouse made by scripts/synthetic/ keeps its planted settlement beside the database
    const beside = looked.warehouse?.synthetic && looked.warehouse.path ? join(dirname(looked.warehouse.path), 'official.csv') : ''
    if (beside && existsSync(beside)) { text = readFileSync(beside, 'utf8'); officialFile = `${SYNTHETIC_OFFICIAL} ${beside}` }
    else try { text = await syntheticOfficial(repoRoot, run, doc) } catch (error) {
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

  /** The field a row shows: the stage, or with a fields filter the first filtered field that differs. */
  const shownField = (d: any): string | null => {
    if (!wantedFields.length) return d.stage
    return fieldIds.find(id => d.fields.some((x: any) => x.field === id)) ?? d.stage
  }
  const rowOf = (d: any, stage: string | null): ReconcileRow => {
    const f = d.fields.find((x: any) => x.field === stage) ?? null
    return {
      station: d.station, name: d.name, field: f ? f.label : '站点名单',
      engine: f ? fmt(f.engine) : d.cause === '数据批次' && d.trace ? '有' : '无', official: f ? fmt(f.official) : d.trace ? '无' : '有',
      delta: f?.delta === null || f?.delta === undefined ? '—' : (f.delta > 0 ? '+' : '') + fmt(f.delta),
      cause: d.cause, ambiguous: d.ambiguous,
      candidates: d.candidates.filter((c: any) => c.strength > 0).slice(0, 3).map((c: any) => ({ cause: c.cause, label: c.label, keys: c.keys.slice(0, 12), strength: c.strength })),
      decisionKeys: d.decisionKeys, trace: d.trace, note: d.note,
    }
  }
  // A difference stays when it differs in one of the filtered fields (or is a station on one side only) and its cause is one of the filtered causes.
  const keeps = (d: any): boolean => {
    if (wantedCauses.length && !wantedCauses.includes(d.cause)) return false
    if (!wantedFields.length) return true
    if (d.stage === null) return wantsStationList
    return fieldIds.some(id => d.fields.some((x: any) => x.field === id))
  }
  const picked = report.diffs.filter(keeps)
  const filter: NonNullable<ReconcileMeta['filter']> | undefined = wantedFields.length || wantedCauses.length
    ? { ...(wantedFields.length ? { fields: wantedFields } : {}), ...(wantedCauses.length ? { causes: wantedCauses } : {}), matched: picked.length }
    : undefined
  const rows = picked.slice(0, ROWS_IN_CARD).map((d: any) => rowOf(d, shownField(d)))
  const meta: ReconcileMeta = {
    kind: 'dsa/reconcile', traces: {}, id, version: entry.label, period: entry.period, runId: run.id, officialFile, sample, tolerance: record.tolerance,
    stations: report.stations, agreed: report.agreed, rate: report.rate, passed: report.passed,
    byCause: (Object.entries(report.byCause) as Array<[string, number]>).map(([cause, count]) => ({ cause, count })),
    ambiguous: report.ambiguous, totalDiffs: report.diffs.length, rows, warnings: report.warnings,
    ...(filter ? { filter } : {}),
    ...(synth ? { synthetic: true } : {}),
    columns: reconcileColumns(entry.versionId, [...new Set<string>(rows.map((row: ReconcileRow) => row.field))], officialFile, synthetic, record.tolerance),
  }
  // Every listed difference (not only the card's rows) as a tool table, so a follow-up answer can cite it.
  const tag = sample ? 'sampled' : synth ? 'assumed' : 'computed'
  const cell = (v: unknown, trace: string | null, side: 'engine' | 'official'): CellValue | number =>
    typeof v !== 'number' ? fmt(v)
      : side === 'engine' ? { v, tag, ...(trace ? { trace, run: run.id } : {}) }
        : { v, tag: synth ? 'assumed' : 'quoted' }
  const groupOf = (station: string, field: string): string => {
    const v = (run.input?.stations as { id?: string; group?: Record<string, unknown> }[] | undefined)?.find(x => x.id === station)?.group?.[field]
    return typeof v === 'string' && v ? v : '—'
  }
  const tableRows = picked.map((d: any) => {
    const stage = shownField(d)
    const f = d.fields.find((x: any) => x.field === stage) ?? null
    const row = rowOf(d, stage)
    return {
      station: d.station, name: d.name ?? d.station, region: groupOf(d.station, '排名区域'), difficulty: groupOf(d.station, '站点难度'), field: row.field,
      engine: f ? cell(f.engine, d.trace, 'engine') : row.engine, official: f ? cell(f.official, null, 'official') : row.official,
      delta: typeof f?.delta === 'number' ? f.delta : '—', cause: d.ambiguous ? `${d.cause}（归因不唯一）` : d.cause,
      basis: basisOf(d),
    }
  })
  const lineage = reconcileColumns(entry.versionId, [...new Set<string>(tableRows.map((r: { field: string }) => r.field))], officialFile, synthetic, record.tolerance)
  const tableId = saveToolTable('reconcile', run.id, [
    { key: 'station', label: '站点ID', lineage: lineage.station! },
    { key: 'name', label: '站点', lineage: lineage.station! },
    { key: 'region', label: '排名区域', lineage: REGION },
    { key: 'difficulty', label: '站点难度', lineage: DIFFICULTY },
    { key: 'field', label: '项目', lineage: lineage.field! },
    { key: 'engine', label: '引擎值', align: 'end', lineage: lineage.engine! },
    { key: 'official', label: '官方值', align: 'end', lineage: lineage.official! },
    { key: 'delta', label: '差异', align: 'end', lineage: lineage.delta! },
    { key: 'cause', label: '归因', lineage: lineage.cause! },
    { key: 'basis', label: '依据', lineage: lineage.basis! },
  ], tableRows)
  // Every station side by side (engine and official total, grade, bonus, penalty, with the grade lines of its
  // difficulty), so a question about one region or one field needs no second tool.
  const causeOf = new Map<string, string>(report.diffs.map((d: any) => [d.station as string, d.ambiguous ? `${d.cause}（归因不唯一）` : String(d.cause)]))
  const scoreOf = new Map((run.result.scores as any[]).map(x => [x.station as string, x]))
  const gradeOf = new Map((run.result.grades as any[]).map(x => [x.station as string, x]))
  const payOf = new Map((((run.result as any).payout?.stations ?? []) as any[]).map(x => [x.station as string, x]))
  const officialOf = new Map((official.rows as any[]).map(x => [x.station as string, x]))
  const ids = [...new Set([...scoreOf.keys(), ...officialOf.keys()])]
  // scores and money are shown to 2 decimals (an engine total is 75.50345106771836 unrounded): a reconciliation must
  // show a 0.01 difference that the 1-decimal score writing (ui-guidelines 4.11) would hide
  const twoDecimals = (v: number): string => formatNumber(v, 2)
  const engineCell = (v: unknown, trace: string | undefined): CellValue | number | string => typeof v === 'number' ? { v, text: twoDecimals(v), tag, ...(trace ? { trace, run: run.id } : {}) } : fmt(v)
  const officialCell = (v: unknown): CellValue | number | string => typeof v === 'number' ? { v, text: twoDecimals(v), tag: synth ? 'assumed' : 'quoted' } : v === undefined ? '（未比对）' : fmt(v)
  const minus = (a: unknown, b: unknown): number | string => typeof a === 'number' && typeof b === 'number' ? Math.round((a - b) * 100) / 100 : '—'
  const stationRows = ids.map(sid => {
    const sc = scoreOf.get(sid), g = gradeOf.get(sid), x = payOf.get(sid), o = officialOf.get(sid)
    const total = sc?.total?.value
    return {
      station: sid, name: run.stationNames[sid] ?? o?.name ?? sid, region: groupOf(sid, '排名区域'), difficulty: groupOf(sid, '站点难度'),
      targetLine: g?.line ? g.line.targetLine : '—', safetyLine: g?.line ? g.line.safetyLine : '—',
      engineTotal: sc ? engineCell(total, sc.total?.trace) : '（无此站）', officialTotal: o ? officialCell(o.total) : '（无此站）', totalDelta: minus(total, o?.total),
      engineGrade: g ? (g.grade ?? '—') : '（无此站）', officialGrade: o ? (o.grade === undefined ? '（未比对）' : fmt(o.grade)) : '（无此站）',
      gradeSame: g && o && o.grade !== undefined ? ((g.grade ?? null) === (o.grade ?? null) ? '一致' : '不一致') : '—',
      engineBonus: x ? engineCell(x.bonus, x.trace) : '—', officialBonus: o ? officialCell(o.bonus) : '（无此站）', bonusDelta: minus(x?.bonus, o?.bonus),
      enginePenalty: x ? engineCell(x.penalty, x.trace) : '—', officialPenalty: o ? officialCell(o.penalty) : '（无此站）', penaltyDelta: minus(x?.penalty, o?.penalty),
      cause: causeOf.get(sid) ?? '一致',
    }
  })
  const side = (field: string): ColumnLineage => (FIELD_OBJECT[field] ? libraryLink(entry.versionId, FIELD_OBJECT[field]!) : lineage.engine!)
  const officialSide = (label: string, field: string): ColumnLineage => inline(officialNode(label, { file: officialFile, column: field, synthetic }))
  const deltaOf = (label: string, a: string, b: string): ColumnLineage => inline(derivedNode(label, `${label} = {${a}} − {${b}}`, { [a]: columnRef(a), [b]: columnRef(b) }))
  const stationsTableId = saveToolTable('reconcile', run.id, [
    { key: 'station', label: '站点ID', lineage: lineage.station! },
    { key: 'name', label: '站点', lineage: lineage.station! },
    { key: 'region', label: '排名区域', lineage: REGION },
    { key: 'difficulty', label: '站点难度', lineage: DIFFICULTY },
    { key: 'targetLine', label: '目标线', align: 'end', lineage: libraryLink(entry.versionId, 'grade') },
    { key: 'safetyLine', label: '安全线', align: 'end', lineage: libraryLink(entry.versionId, 'grade') },
    { key: 'engineTotal', label: '引擎总分', align: 'end', lineage: side('总分') },
    { key: 'officialTotal', label: '官方总分', align: 'end', lineage: officialSide('官方总分', '总分') },
    { key: 'totalDelta', label: '总分差', align: 'end', lineage: deltaOf('总分差', 'engineTotal', 'officialTotal') },
    { key: 'engineGrade', label: '引擎评级', lineage: side('评级') },
    { key: 'officialGrade', label: '官方评级', lineage: officialSide('官方评级', '评级') },
    { key: 'gradeSame', label: '评级是否一致', lineage: inline(textNode('评级是否一致', '引擎评级与官方评级逐字比较。')) },
    { key: 'engineBonus', label: '引擎奖金', align: 'end', lineage: side('奖金') },
    { key: 'officialBonus', label: '官方奖金', align: 'end', lineage: officialSide('官方奖金', '奖金') },
    { key: 'bonusDelta', label: '奖金差', align: 'end', lineage: deltaOf('奖金差', 'engineBonus', 'officialBonus') },
    { key: 'enginePenalty', label: '引擎扣罚', align: 'end', lineage: side('扣罚') },
    { key: 'officialPenalty', label: '官方扣罚', align: 'end', lineage: officialSide('官方扣罚', '扣罚') },
    { key: 'penaltyDelta', label: '扣罚差', align: 'end', lineage: deltaOf('扣罚差', 'enginePenalty', 'officialPenalty') },
    { key: 'cause', label: '归因', lineage: lineage.cause! },
  ], stationRows)
  const decisionKeys = [...new Set(report.diffs.flatMap((d: any) => d.decisionKeys as string[]))].sort()
  const pendingKeys = svc.store.pendingKeys(entry.period, decisionKeys as string[])
  return {
    value: {
      reconciliationId: id, tableId, stationsTableId, runId: run.id, versionId: entry.versionId, city, period: entry.period, officialFile,
      stations: report.stations, agreed: report.agreed, rate: report.rate, ratePercent: formatRatio(report.rate), passed: report.passed,
      threshold: '99.5%', tolerance: record.tolerance, differences: report.diffs.length, byCause: report.byCause, ambiguous: report.ambiguous, byField: report.byField,
      summary: text0,
      reasons: reasonsOf(picked),
      reply: '正文用 1–3 句：一致率，再照 reasons 逐类说原因（站名、缺哪个度量、哪条覆盖、哪类决策），最后下一步；只报类别名不算说明原因',
      topDifferences: picked.slice(0, ROWS_IN_RESULT).map((d: any) => ({
        station: d.station, name: d.name, stage: d.stage, fields: d.fields, cause: d.cause, ambiguous: d.ambiguous,
        basis: basisOf(d), candidates: d.candidates.slice(0, 4), ruledOut: d.ruledOut, decisionKeys: d.decisionKeys, trace: d.trace, note: d.note,
      })),
      warnings: report.warnings,
      label: sample || synthetic ? 'assumed' : undefined, dataSource: run.source,
      ...(filter ? { filter, matchedDifferences: picked.length } : {}),
      ...(synth ? { dataLabel: '合成数据' } : {}),
      ...(autoSynthetic ? { autoSynthetic: '当前是合成数仓、没有官方结算表，已自动用合成结算对账（合成数据）；拿到真实结算表后用 file 重新对账' } : {}),
      ...(synthetic ? { syntheticOfficial: '官方一侧是合成结果：由这次运行的输入算出，再植入几处已知差异（映射、规则、覆盖、数据批次），只用于演示对账，一致率不是验收结果' } : {}),
      provisional: pendingKeys.length > 0, decisionKeys,
    },
    meta,
  }
}

/** Header lineage of the station groups in the tool tables (the card has no such columns). */
const REGION: ColumnLineage = inline(textNode('排名区域', '站点资料里的排名区域，取自本次运行的输入。'))
const DIFFICULTY: ColumnLineage = inline(textNode('站点难度', '站点资料里的站点难度等级，取自本次运行的输入；目标线、安全线按它取。'))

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

/** The evidence behind a difference's cause, so a reply can say why and not only 规则 / 映射: the strongest of its cause. */
/**
 * One line per cause over the listed differences: the stations and their distinct bases, e.g. "映射 2 站（越秀003站、
 * 天河001站）：1 个考核项缺值算不出：缺少度量「有排班且考勤正常骑手数」". The reply says why, not only the category.
 */
function reasonsOf(diffs: any[]): string[] {
  const by = new Map<string, { names: string[]; bases: string[] }>()
  for (const d of diffs) {
    const g = by.get(d.cause) ?? { names: [], bases: [] }
    const name = String(d.name ?? d.station)
    if (!g.names.includes(name)) g.names.push(name)
    const basis = basisOf(d)
    if (basis !== '—' && !g.bases.includes(basis)) g.bases.push(basis)
    by.set(d.cause, g)
  }
  return [...by].map(([cause, g]) => `${cause} ${g.names.length} 站（${g.names.slice(0, 5).join('、')}${g.names.length > 5 ? ' 等' : ''}）：${g.bases.slice(0, 3).join('；') || '没有更具体的依据'}`)
}

function basisOf(d: { cause: string; candidates: { cause: string; label: string; keys: string[]; strength: number }[] }): string {
  const top = d.candidates.filter(c => c.cause === d.cause).sort((a, b) => b.strength - a.strength)[0]
  if (!top) return '—'
  const keys = top.cause === '规则' && top.keys.length ? `（${top.keys.slice(0, 3).join('、')}${top.keys.length > 3 ? ' 等' : ''}）` : ''
  return `${top.label}${keys}`
}
