// scheme_import: import a city's metric library through the repository pipeline (migrate, apply the decision
// table, run the library tests, audit report) and write it only for a real run whose tests pass and which the
// user approves. The pipeline lives in scripts/library/import-city-core.mjs, shared with the
// scripts/library/import-city.mjs command; this file loads it from the data repository and shapes the report
// for the model and for the import card.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ImportMeta } from '@dsa/fixtures'
import { clip, notFound, str, type Args, type ToolOutcome } from './handlers.ts'

/** The audit report import-city-core.mjs returns (the fields this tool reads). */
export interface ImportReport {
  city: string; period: string; base: string; dryRun: boolean
  status: 'dry-run' | 'written' | 'blocked' | 'declined' | 'error'
  state: 'draft' | 'current' | null
  existing: boolean
  label?: string
  reasons: string[]
  transfer?: { sourceRefs: Record<string, number>; todo: string[]; check: number }
  decisions?: { applied: number; newChanges: number; unmatched: string[]; ambiguous: string[]; missing: string[] }
  library?: { counts: Record<string, number>; objects: number; testCases: number; sourceBlocks: number; issues: number; unreferencedLowConfidence: string[] }
  openIssues?: { id: number; kind: string; severity: 'error' | 'warning'; location: string; problem: string; refs: string[] }[]
  lowConfidence?: { id: string; kind: string; name: string; confidence: number; issues: number[] }[]
  scoringRules?: { name: string; category: 'weight' | 'adjust' | 'grade'; weight?: number; template: string; confidence: number; open: boolean }[]
  tests?: { tests: number; pass: number; fail: number; todo: number; skipped: number; durationMs: number; failures: string[] }
  diff?: { base: string; removed: number; added: number; sections: number; rows: { section: string; base: string[]; city: string[] }[]; truncated: boolean }
  approval?: Record<string, unknown>
  written?: { library: string; tree: string; index: Record<string, unknown>; knownIssuesEntryRemoved: boolean }
  durationMs?: number
}

/** What the caller supplies to approve a real write; falsy means not approved. */
export type ImportApprover = (report: ImportReport) => Promise<Record<string, unknown> | false>

interface ImportCore { importCity(options: Record<string, unknown>): Promise<ImportReport> }

const loads = new Map<string, Promise<ImportCore>>()

/** The pipeline module of the data repository, loaded once per repository root. */
function core(repoRoot: string): Promise<ImportCore> {
  const file = join(repoRoot, 'scripts/library/import-city-core.mjs')
  if (!existsSync(file)) return Promise.reject(new Error(`scheme_import 需要数据仓库里的 scripts/library/import-city-core.mjs（仓库根目录 ${repoRoot}）`))
  let load = loads.get(file)
  if (!load) { load = import(pathToFileURL(file).href) as Promise<ImportCore>; loads.set(file, load) }
  return load
}

const STATUS_TEXT: Record<ImportReport['status'], string> = {
  'dry-run': 'dryRun：只出了审核报告，没有写入', written: '已写入指标库并登记', blocked: '测试没有全部通过，没有写入', declined: '没有得到审批，没有写入', error: '没有完成',
}

/** The import card for a report. */
function importMeta(report: ImportReport): ImportMeta {
  const tests = report.tests, decisions = report.decisions, rules = report.scoringRules ?? []
  const open = report.openIssues ?? []
  const unmatched = (decisions?.unmatched.length ?? 0) + (decisions?.ambiguous.length ?? 0) + (decisions?.missing.length ?? 0)
  const writeState = report.status === 'written' ? 'done' : report.status === 'dry-run' ? 'pending' : 'blocked'
  return {
    kind: 'dsa/import',
    file: `reference/${report.period}/${report.city}.json`,
    version: report.label ?? `${report.city} ${report.period}`,
    blocks: report.library?.sourceBlocks ?? 0,
    steps: [
      { key: 'transfer', name: '迁移', state: report.transfer?.todo.length ? 'warning' : 'done', detail: `参照${report.base}库，重新定位 ${Object.values(report.transfer?.sourceRefs ?? {}).reduce((a, b) => a + b, 0)} 处原文引用；待人工处理 ${report.transfer?.todo.length ?? 0} 项` },
      { key: 'decisions', name: '应用决策', state: unmatched ? 'warning' : 'done', detail: `应用 ${decisions?.applied ?? 0} 条决策；匹配不到 ${unmatched} 条；未解决疑点 ${open.length}` },
      { key: 'tests', name: '库测试', state: !tests || tests.fail ? 'blocked' : 'done', detail: tests ? `${tests.tests} 项，通过 ${tests.pass}，失败 ${tests.fail}` : '没有运行' },
      { key: 'report', name: '审核报告', state: report.status === 'error' ? 'blocked' : 'done', detail: `与${report.base}差异 ${report.diff?.sections ?? 0} 个小节；低置信度 ${report.lowConfidence?.length ?? 0} 个` },
      { key: 'commit', name: '入库', state: writeState, detail: report.status === 'written' ? `已登记为 ${report.state}` : STATUS_TEXT[report.status] },
    ],
    counts: {
      items: rules.length, weight: rules.filter(r => r.category === 'weight').length, adjust: rules.filter(r => r.category === 'adjust').length, grade: rules.filter(r => r.category === 'grade').length,
      measures: report.library?.counts.measures ?? 0, templates: new Set(rules.map(r => r.template)).size, overrides: report.library?.counts.overrides ?? 0,
      tests: tests?.tests ?? 0, testsPassed: tests?.pass ?? 0, lowConfidence: report.lowConfidence?.length ?? 0, unmodeled: 0,
    },
    checks: [
      { name: `${report.city} 库测试 0 失败`, state: tests && tests.tests > 0 && !tests.fail ? 'pass' : 'fail', detail: tests ? `${tests.pass}/${tests.tests} 通过` : '没有运行' },
      { name: '决策表全部匹配（没有匹配不到、匹配到多条、缺对象）', state: unmatched ? 'fail' : 'pass', ...(unmatched ? { detail: `${unmatched} 条` } : {}) },
      { name: '没有未解决的疑点', state: open.length ? 'fail' : 'pass', ...(open.length ? { detail: `${open.length} 条，库状态 ${report.state}` } : {}) },
      { name: '迁移无需人工处理的项', state: report.transfer?.todo.length ? 'fail' : 'pass', ...(report.transfer?.todo.length ? { detail: `${report.transfer.todo.length} 项` } : {}) },
    ],
    issues: open.map(i => ({ id: i.id, kind: i.kind, severity: i.severity, location: i.location, problem: i.problem })),
    items: rules.map(r => ({ name: r.name, category: r.category, ...(r.weight !== undefined ? { weight: r.weight } : {}), template: r.template, confidence: r.confidence, status: r.open ? 'pending' as const : 'confirmed' as const })),
  }
}

/** The audit report as the model sees it: counts and lists, with the long ones cut. */
function modelView(report: ImportReport): Record<string, unknown> {
  return {
    city: report.city, period: report.period, base: report.base, dryRun: report.dryRun, status: report.status, state: report.state, existing: report.existing,
    summary: STATUS_TEXT[report.status], reasons: report.reasons,
    tests: report.tests && { ...report.tests, failures: report.tests.failures.slice(0, 10) },
    library: report.library && { objects: report.library.objects, testCases: report.library.testCases, issues: report.library.issues, counts: report.library.counts },
    decisions: report.decisions && { applied: report.decisions.applied, newChanges: report.decisions.newChanges, unmatched: report.decisions.unmatched, ambiguous: report.decisions.ambiguous, missing: report.decisions.missing },
    newOpenIssues: (report.openIssues ?? []).map(i => ({ ...i, problem: clip(i.problem, 200) })),
    lowConfidence: { count: report.lowConfidence?.length ?? 0, threshold: 0.85, lowest: (report.lowConfidence ?? []).slice(0, 12), withoutOpenIssueBelow07: report.library?.unreferencedLowConfidence ?? [] },
    diffAgainstBase: report.diff && { base: report.diff.base, baseOnly: report.diff.removed, cityOnly: report.diff.added, sections: report.diff.sections, rows: report.diff.rows, truncated: report.diff.truncated },
    transfer: report.transfer && { sourceRefs: report.transfer.sourceRefs, needsManualWork: report.transfer.todo, autoCheckedItems: report.transfer.check },
    ...(report.written ? { written: report.written } : {}),
    provisional: true, decisionKeys: [],
    next: report.existing && report.status !== 'written'
      ? `${report.city} 在 ${report.period} 已经导入（库状态 ${report.state ?? '已登记'}），这次只是对照原文重新迁移的预演，不会也不能覆盖现有库（覆盖会丢掉决策痕迹和变更日志）。直接告诉用户已导入和这份对照结果；要改哪处口径走 decision_propose。不需要再去查文件确认。`
      : report.status === 'written'
      ? `已写入。库状态 ${report.state}；${report.openIssues?.length ? '还有未解决疑点，补城市特有的决策写进决策表后运行 apply-decisions，不要手改库' : '没有未解决疑点'}。`
      : report.status === 'dry-run' ? '这是预演。把审核报告读给用户，确认没有问题后，用 dryRun=false 再调用一次才会写入（会请求审批）。' : '没有写入；先处理 reasons 里的问题。',
  }
}

/**
 * scheme_import: dry run by default; `dryRun: false` writes after the tests pass and `approve` returns evidence.
 * @param repoRoot - data repository root (scripts/, tests/, reference/, data/library).
 * @param args - city (required), period, base, basePeriod, dryRun (default true).
 * @param approve - asks dsh for approval once the audit is done; only called for a real run whose tests pass.
 */
export async function schemeImport(repoRoot: string, args: Args, approve: ImportApprover): Promise<ToolOutcome> {
  const city = str(args.city)
  if (!city) return notFound('scheme_import', '缺少城市名 city，例如 上海')
  let report: ImportReport
  try {
    const { importCity } = await core(repoRoot)
    report = await importCity({
      city, repoRoot, dryRun: args.dryRun !== false, approve,
      ...(str(args.period) ? { period: str(args.period) } : {}), ...(str(args.base) ? { base: str(args.base) } : {}),
      ...(str(args.basePeriod) ? { basePeriod: str(args.basePeriod) } : {}),
    })
  } catch (error) {
    return notFound('scheme_import', `导入流水线出错：${error instanceof Error ? error.message : String(error)}`)
  }
  if (report.status === 'error' && !report.tests) return notFound('scheme_import', report.reasons.join('；') || '导入失败', { city })
  const meta = importMeta(report)
  return { value: modelView(report), meta: meta as unknown as ToolOutcome['meta'] }
}
