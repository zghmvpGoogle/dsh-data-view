// Decision-change proposals: validate a change to the decision table by a dry run against every library,
// measure its impact (objects per city, engine before/after on the sample city), and apply it with
// backup, regression and rollback. Free of dsh dependencies; approval is evidence passed in by the caller.
//
// The pipeline pieces live in the data repository, not in this package: the apply-decisions core
// (scripts/library/apply-decisions-core.mjs) and the engine (engine/src). They are loaded at run time from
// the repository root, which is two levels above the library root (data/library) unless told otherwise.
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { engineVersion } from './runs.ts'
import type { LibraryStore } from './store.ts'
import type {
  JsonValue, LibraryDoc, LibraryIndexEntry, Proposal, ProposalApproval, ProposalCityImpact, ProposalEngineImpact, ProposalEntry,
  ProposalFieldChange, ProposalImpact, ProposalInput, ProposalObjectChange, ProposalStationDiff,
} from './types.ts'

/** Library arrays whose objects can be changed by a decision, with the kind label shown to people. */
const OBJECT_ARRAYS: [string, string][] = [
  ['entities', 'entity'], ['measures', 'measure'], ['metrics', 'metric'], ['targets', 'target'], ['scoringRules', 'scoringRule'],
  ['overrides', 'override'], ['gradeRules', 'gradeRule'], ['payoutRules', 'payoutRule'],
]

type PatchOp = Record<string, any>

/** The two modules the flow takes from the data repository. */
export interface Pipeline {
  applyDecisions(options: { lib: any; table: any; now?: string; reasonSuffix?: string; period?: string }): {
    ok: boolean
    report: { applied: string[]; unmatched: string[]; ambiguous: string[]; missing: string[] }
    open: any[]
    applied: number
    newChanges: number
  }
  patchProblem(patch: unknown): string | null
  runCity(lib: any, input: any): any
  explain(traces: Record<string, any>, id: string): any
  /** One station's item losses (engine/src/diagnose.ts). */
  diagnose(result: any, station: string): any
  /** What-if scoring and next-grade search (engine/src/simulate.ts). */
  simulate(lib: any, input: any, changes: any[], options?: any): any
  nextGrade(lib: any, input: any, station: string, rule: string, options?: any): any
  applyMeasureChanges(input: any, changes: any[]): any
  /** Score one library test case input under its rule, and compare with the expected score. */
  score(rule: any, input: any): number | 'to_worst' | null
  sameScore(got: unknown, expected: unknown): boolean
  /** A scoring rule in words (engine/src/score.ts), as the trace shows it. */
  ruleText(rule: any, params: Record<string, number>): string
  /** Scoring templates that have an evaluator. */
  EVALUATED: Set<string>
  /** Reconciliation (engine/src/reconcile.ts). */
  reconcile(input: any): any
  parseOfficial(text: string): any
  summarizeReport(report: any): string
  /** A formula AST with its references looked up (engine/src/expr.ts): a metric over summed measures. */
  evalAst(node: any, lookup: (ref: string) => { value: number | null; missing?: { kind: string; detail: string } }): { value: number | null; missing?: { kind: string; detail: string } }
}

/** Result of one test run. */
export interface TestRun { ok: boolean; pass: number; fail: number; durationMs: number; tail: string }

/** 新月份决策表里“需重审”的标记；提案应用后去掉。 */
const REVIEW_MARKS = ['review', 'reviewCities', 'reviewDiff']

/** Runs the library checks after an apply; replaceable so unit tests do not spawn them. */
export type TestRunner = (repoRoot: string, timeoutMs: number) => Promise<TestRun>

export interface ProposalOptions {
  /** Root of the data repository (holds scripts/, engine/, tests/); omitted is two levels above the library root. */
  repoRoot?: string
  /** The gate after an apply; omitted is libraryTestRunner. */
  runTests?: TestRunner
  /** Time limit of the gate; omitted is two minutes. */
  testTimeoutMs?: number
  /** Clock for stamps and ids; omitted is the system clock. */
  now?: () => Date
}

/** Reports how a proposal deviates from the scheme text, as human-readable lines; empty when it does not. */
export type ProposalReviewer = (proposal: Proposal, store: LibraryStore) => string[]

/** Where `decision_get` / the card says an entry lives. */
interface Located { kind: 'decision' | 'interpretation'; entry: any; index: number }

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const clip = (value: unknown, n = 200): JsonValue => {
  if (value === undefined) return null
  if (typeof value === 'string') return value.length > n ? `${value.slice(0, n)}…` : value
  const text = JSON.stringify(value)
  return text !== undefined && text.length > n ? `${text.slice(0, n)}…` : (value as JsonValue)
}
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const entryOf = (e: any): ProposalEntry => ({
  decision: e.decision, rationale: e.rationale, ...(Array.isArray(e.patches) ? { patches: structuredClone(e.patches) } : {}),
})

/** An op on the same slot replaces the current one, any other op is appended. */
export function mergePatches(current: PatchOp[], incoming: PatchOp[]): PatchOp[] {
  const slot = (p: PatchOp): string => (p.op === 'addObject' ? `addObject:${p.value?.id}` : `${p.target}:${p.path}`)
  const out = current.map(p => structuredClone(p))
  for (const patch of incoming) {
    const at = out.findIndex(p => slot(p) === slot(patch))
    if (at >= 0) out[at] = structuredClone(patch)
    else out.push(structuredClone(patch))
  }
  return out
}

/** `node --test` over `globs` from the repository root; a run that ran no test at all does not pass. */
function runNodeTests(repoRoot: string, globs: readonly string[], timeoutMs: number): Promise<TestRun> {
  return new Promise(done => {
    const started = Date.now()
    const env = { ...process.env }
    // A host started by `node --test` would make the child report into the parent run.
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', ...globs], { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const take = (chunk: Buffer) => { out = (out + chunk.toString('utf8')).slice(-400_000) }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)
    const finish = (code: number | null, extra = '') => {
      clearTimeout(timer)
      const count = (name: string) => Number(new RegExp(`^# ${name} (\\d+)`, 'm').exec(out)?.[1] ?? 0)
      const lines = out.trimEnd().split('\n')
      const failing = lines.filter(l => /^\s*not ok /.test(l) && !/# (TODO|SKIP)/i.test(l)).slice(0, 8)
      const tail = [extra, ...failing, ...lines.slice(-12)].filter(Boolean).join('\n')
      done({ ok: code === 0 && !timedOut && count('fail') === 0 && count('tests') > 0, pass: count('pass'), fail: count('fail'), durationMs: Date.now() - started, tail: timedOut ? `测试超过 ${Math.round(timeoutMs / 1000)} 秒未结束，已终止\n${tail}` : tail })
    }
    child.on('error', error => { finish(null, `无法启动测试：${error.message}`) })
    child.on('close', code => { finish(code) })
  })
}

/** The library checks (structure, source quotes, values, scheme parameters): the gate that city imports run too. */
export const LIBRARY_TESTS = ['tests/library/*.test.mjs']

/**
 * A runner of `node --test` over `globs` from the repository root, counted from its summary.
 * @param globs - test files relative to the repository root.
 */
export function testRunner(globs: readonly string[]): TestRunner {
  return (repoRoot, timeoutMs) => runNodeTests(repoRoot, globs, timeoutMs)
}

/**
 * Default gate of an apply: the library checks over what the apply just wrote, about a second. Not the whole
 * `npm test`: that suite also pins the repository's own runtime state (who confirmed what), and a confirmation made
 * on the page must not make every later proposal fail. The engine regression runs in apply itself.
 */
export const libraryTestRunner: TestRunner = testRunner(LIBRARY_TESTS)

export class ProposalService {
  readonly repoRoot: string
  private readonly runTests: TestRunner
  private readonly testTimeoutMs: number
  private readonly clock: () => Date
  private pipelineLoad: Promise<Pipeline> | undefined
  private busy: string | null = null
  private sampleCache: { mtime: number; value: any } | undefined
  private traceCache = new WeakMap<object, any>()

  readonly store: LibraryStore
  private readonly reviewers = new Set<ProposalReviewer>()

  constructor(store: LibraryStore, options: ProposalOptions = {}) {
    this.store = store
    this.repoRoot = resolve(options.repoRoot ?? join(store.root, '../..'))
    this.runTests = options.runTests ?? libraryTestRunner
    this.testTimeoutMs = options.testTimeoutMs ?? 120_000
    this.clock = options.now ?? (() => new Date())
  }

  // --- review ---------------------------------------------------------------

  /**
   * Register a reviewer that reports how a proposal deviates from the scheme text (the guards plugin does).
   * Every deviation has to be shown to the approver and listed in the approval evidence, or `apply` refuses.
   * @returns the disposer that removes the reviewer.
   */
  addReviewer(reviewer: ProposalReviewer): () => void {
    this.reviewers.add(reviewer)
    return () => { this.reviewers.delete(reviewer) }
  }

  /** Deviations from the scheme text that the registered reviewers report for a proposal; empty when none. */
  deviations(proposal: Proposal): string[] {
    return [...new Set([...this.reviewers].flatMap(review => review(proposal, this.store)))]
  }

  // --- paths and files ------------------------------------------------------

  /** Decision proposals are runtime state: written to the state directory (LibraryStore.stateDir). */
  private get proposalsDir(): string { return join(this.store.stateDir, 'proposals') }
  private tablePath(period: string): string { return join(this.store.root, 'decisions', `${period}.json`) }
  private libPath(entry: LibraryIndexEntry): string { return join(this.store.root, entry.dir, 'library.json') }
  private proposalPath(id: string): string { return this.store.statePath(`proposals/${id}.json`) }
  private samplePath(): string { return join(this.repoRoot, 'engine/fixtures/sample-city.json') }

  /** The apply-decisions core and the engine, loaded from the data repository once. */
  pipeline(): Promise<Pipeline> {
    this.pipelineLoad ??= (async () => {
      const load = async (rel: string): Promise<any> => {
        const file = join(this.repoRoot, rel)
        if (!existsSync(file)) throw new Error(`决策提案流程需要数据仓库里的 ${rel}（仓库根目录 ${this.repoRoot}）`)
        return import(pathToFileURL(file).href)
      }
      const [core, engine] = await Promise.all([load('scripts/library/apply-decisions-core.mjs'), load('engine/src/index.ts')])
      return { applyDecisions: core.applyDecisions, patchProblem: core.patchProblem, runCity: engine.runCity, explain: engine.explain, score: engine.score, sameScore: engine.sameScore, ruleText: engine.ruleText, EVALUATED: engine.EVALUATED, reconcile: engine.reconcile, diagnose: engine.diagnose, simulate: engine.simulate, nextGrade: engine.nextGrade, applyMeasureChanges: engine.applyMeasureChanges, parseOfficial: engine.parseOfficial, summarizeReport: engine.summarizeReport, evalAst: engine.evalAst } as Pipeline
    })()
    this.pipelineLoad.catch(() => { this.pipelineLoad = undefined })
    return this.pipelineLoad
  }

  /** Version of the engine `pipeline()` loads (engine/src of the data repository). */
  engineVersion(): string {
    return engineVersion(this.repoRoot)
  }

  /** The sample city input, or null when the repository has none. */
  sample(): any | null {
    const file = this.samplePath()
    let mtime: number
    try { mtime = statSync(file).mtimeMs } catch { return null }
    if (this.sampleCache?.mtime !== mtime) this.sampleCache = { mtime, value: JSON.parse(readFileSync(file, 'utf8')) }
    return this.sampleCache.value
  }

  private writeProposal(proposal: Proposal): Proposal {
    proposal.updatedAt = this.clock().toISOString()
    const before = this.get(proposal.id)?.status
    this.store.writeState(`proposals/${proposal.id}.json`, `${JSON.stringify(proposal, null, 2)}\n`)
    if (before !== proposal.status) {
      this.store.audit.record(before ? 'owner' : proposal.createdBy, `proposal.${proposal.status}`, `proposal:${proposal.id}`, { period: proposal.period, key: proposal.key })
    }
    return proposal
  }

  // --- lookups --------------------------------------------------------------

  /** Every proposal (dp-*.json), newest first. */
  list(): Proposal[] {
    // the state directory, and proposals a host before the state move left beside the library
    const names = new Set<string>()
    for (const dir of new Set([this.proposalsDir, join(this.store.root, 'proposals')])) {
      if (existsSync(dir)) for (const f of readdirSync(dir)) if (/^dp-[\w-]+\.json$/.test(f)) names.add(f.slice(0, -5))
    }
    return [...names]
      .flatMap(id => {
        try { return [JSON.parse(readFileSync(this.proposalPath(id), 'utf8')) as Proposal] } catch { return [] }
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
  }

  get(id: string): Proposal | null {
    if (!/^dp-[\w-]+$/.test(id)) return null
    const file = this.proposalPath(id)
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Proposal) : null
  }

  /** The period decisions are proposed for: the newest period of the current library versions. */
  defaultPeriod(): string {
    const entries = this.store.index()
    const current = entries.filter(e => e.state === 'current')
    return [...(current.length ? current : entries)].sort((a, b) => b.period.localeCompare(a.period))[0]?.period ?? '2026-10'
  }

  private locate(table: any, key: string): Located | null {
    for (const [field, kind] of [['decisions', 'decision'], ['interpretations', 'interpretation']] as const) {
      const index = (table?.[field] ?? []).findIndex((e: any) => e.key === key)
      if (index >= 0) return { kind, entry: table[field][index], index }
    }
    return null
  }

  // --- propose --------------------------------------------------------------

  /**
   * Validate a requested change by a dry run and save it as a proposal (`pending`, or `needs-patch` when a decision
   * change comes without patch ops). A change that does not apply cleanly is refused and nothing is saved.
   * @throws when the key is unknown, the patches are malformed, or the dry run does not apply cleanly.
   */
  async propose(input: ProposalInput): Promise<Proposal> {
    const feedback = (input.feedback ?? '').trim()
    if (!feedback) throw new Error('缺少用户反馈 feedback：提案要记录是什么意见触发了这次修改')
    const completing = input.proposalId ? this.get(input.proposalId) : null
    if (input.proposalId && !completing) throw new Error(`没有提案 ${input.proposalId}`)
    if (completing && completing.status !== 'needs-patch' && completing.status !== 'pending') throw new Error(`提案 ${completing.id} 已是 ${completing.status}，不能再补充`)
    const key = (input.key ?? completing?.key ?? '').trim()
    const period = input.period || completing?.period || this.defaultPeriod()
    const inPeriod = this.store.index().filter(e => e.period === period)
    if (inPeriod.length && inPeriod.every(e => e.state === 'archived')) throw new Error(`${period} 的库都已归档，归档版本只读，不能提案；要改口径请在当前月份的决策表上提案`)
    const table = this.store.decisions(period)
    if (!table) throw new Error(`没有 ${period} 的决策表`)
    const found = this.locate(table, key)
    if (!found) throw new Error(`决策表 ${period} 里没有 key 为“${key}”的决策或引擎口径`)

    const before = entryOf(found.entry)
    // Completing an existing proposal builds on what it already proposed.
    const basis: ProposalEntry = completing ? completing.after : before
    const decision = (input.decision ?? '').trim() || basis.decision
    const rationale = (input.rationale ?? '').trim() || basis.rationale
    const incoming = (input.patches ?? []) as PatchOp[]
    if (found.kind === 'interpretation' && incoming.length) throw new Error('引擎口径（interpretations）不改库，不能带修改操作；只能修改说明文字，同时手动同步引擎代码与测试')
    // A user's objection from the review queue may carry no proposed change yet: it is kept as needs-patch for the assistant to complete.
    if (input.createdBy !== 'user' && !completing && !(input.decision ?? '').trim() && !(input.rationale ?? '').trim() && !incoming.length) throw new Error('没有给出任何修改：至少提供新的决策文字、理由或修改操作之一')
    const pipeline = await this.pipeline()
    for (const [n, patch] of incoming.entries()) {
      const problem = pipeline.patchProblem(patch)
      if (problem) throw new Error(`修改操作 #${n + 1} 不合格：${problem}`)
    }
    const merged = found.kind === 'decision' ? mergePatches((basis.patches ?? []) as PatchOp[], incoming) : undefined
    const after: ProposalEntry = { decision, rationale, ...(merged ? { patches: merged as JsonValue[] } : {}) }
    // A change to a decision without any patch op is recorded but waits for ops: its effect on the libraries is not known.
    const needsPatch = found.kind === 'decision' && incoming.length === 0 && completing?.status !== 'pending'

    const baseHash = hash(entryOf(found.entry))
    const now = this.clock().toISOString()
    const id = completing?.id ?? this.newId({ period, key, after, feedback, baseHash })
    const analysis = await this.analyse(period, found, after, id)
    if (!analysis.validation.ok) throw new Error(`提案无法通过校验：${analysis.validation.errors.join('；')}`)
    const proposal: Proposal = {
      id, status: needsPatch ? 'needs-patch' : 'pending', period, kind: found.kind, key,
      createdAt: completing?.createdAt ?? now, createdBy: input.createdBy ?? completing?.createdBy ?? 'assistant', feedback: completing && completing.feedback !== feedback ? `${completing.feedback}\n${feedback}` : feedback,
      ...(input.issueId !== undefined ? { issueId: input.issueId } : completing?.issueId !== undefined ? { issueId: completing.issueId } : {}),
      ...(input.versionId ? { versionId: input.versionId } : completing?.versionId ? { versionId: completing.versionId } : {}),
      baseHash, before, after, validation: analysis.validation, impact: analysis.impact, updatedAt: now,
    }
    return this.writeProposal(proposal)
  }

  private newId(parts: unknown): string {
    let seed = hash(parts).slice(0, 12)
    // A rejected, applied or failed proposal with the same content is history; a new proposal gets its own id.
    const existing = this.get(`dp-${seed}`)
    if (existing && existing.status !== 'pending' && existing.status !== 'needs-patch') seed = hash([parts, this.clock().toISOString()]).slice(0, 12)
    return `dp-${seed}`
  }

  /** Dry run of the table with the entry replaced, against every library of the period. */
  private async analyse(period: string, found: Located, after: ProposalEntry, id: string): Promise<{ validation: Proposal['validation']; impact: ProposalImpact }> {
    const pipeline = await this.pipeline()
    const errors: string[] = []
    const warnings: string[] = []
    const table = structuredClone(this.store.decisions(period)) as Record<string, any>
    const field = found.kind === 'decision' ? 'decisions' : 'interpretations'
    Object.assign(table[field][found.index], { decision: after.decision, rationale: after.rationale, ...(after.patches ? { patches: structuredClone(after.patches) } : {}) })
    for (const mark of REVIEW_MARKS) delete table[field][found.index][mark]
    const sample = this.sample()
    const cities: ProposalCityImpact[] = []
    const engine: ProposalEngineImpact[] = []
    const entries = this.store.index().filter(e => e.period === period && e.state !== 'archived')
    if (!entries.length) warnings.push(`没有 ${period} 的指标库，只检查了决策表`)
    for (const entry of entries) {
      // the file as applyDecisions sees it: doc() overlays the decision review, which would read as a change on every issue
      const base = this.store.rawDoc(entry.versionId)
      if (!base) continue
      const city = entry.scope.values.join('、')
      const lib = structuredClone(base)
      const now = this.clock().toISOString()
      const baseSeq = lib.changeLog.at(-1)?.seq ?? 0
      let run
      try {
        run = pipeline.applyDecisions({ lib, table: structuredClone(table), now, reasonSuffix: `；提案 ${id}（试算）`, period })
      } catch (error) {
        errors.push(`${city}：${errorText(error)}`)
        continue
      }
      if (!run.ok) {
        errors.push(...[...run.report.unmatched.map(k => `${city}：决策 ${k} 匹配不到疑点`), ...run.report.ambiguous.map(k => `${city}：${k} 匹配到多条疑点`), ...run.report.missing.map(m => `${city}：${m}`)])
        continue
      }
      errors.push(...this.brokenRefs(lib).map(m => `${city}：${m}`))
      const impact = this.cityImpact(entry, lib, baseSeq)
      cities.push(impact)
      if (!impact.objects.length && !impact.issues.length) continue
      if (sample) {
        const run = await this.engineImpact(entry, base, lib, sample, errors)
        engine.push(run)
        if (!run.error && run.changed === 0) warnings.push(`${city}：样例城市 ${run.stations} 个站点的总分、评级、奖金都没有变化（样例数据可能没有覆盖这个修改涉及的度量）`)
      }
    }
    if (!sample) warnings.push('数据仓库里没有样例城市（engine/fixtures/sample-city.json），没有做引擎前后对比')
    if (cities.length && cities.every(c => !c.objects.length && !c.issues.length)) warnings.push('这个修改没有改变任何库对象（可能与现有口径相同）')
    if (found.kind === 'interpretation') warnings.push('这是引擎执行口径：不改库。应用后需要同时修改引擎代码（见条目的 where）和测试，应用流程只改决策表说明并跑测试')
    return {
      validation: { ok: errors.length === 0, errors, warnings },
      impact: { cities, engine, sample: sample ? relative(this.repoRoot, this.samplePath()) : null, testFiles: this.testFilesMentioning(found.entry.key) },
    }
  }

  /** Formula references that point at nothing after the change. */
  private brokenRefs(lib: any): string[] {
    const ids = new Set<string>([...(lib.measures ?? []), ...(lib.metrics ?? [])].map((o: any) => o.id))
    const problems: string[] = []
    const refs = (ast: any, acc: string[] = []): string[] => {
      if (Array.isArray(ast)) ast.forEach(a => refs(a, acc))
      else if (ast && typeof ast === 'object') { if (typeof ast.ref === 'string') acc.push(ast.ref); Object.values(ast).forEach(v => refs(v, acc)) }
      return acc
    }
    for (const metric of lib.metrics ?? []) {
      for (const ref of new Set(refs(metric.formula?.ast))) if (!ids.has(ref)) problems.push(`指标 ${metric.id} 的公式引用了不存在的 ${ref}`)
      for (const dep of metric.dependencies ?? []) if (!ids.has(dep)) problems.push(`指标 ${metric.id} 的 dependencies 含有不存在的 ${dep}`)
    }
    return problems
  }

  private cityImpact(entry: LibraryIndexEntry, lib: any, baseSeq: number): ProposalCityImpact {
    const names = new Map<string, { kind: string; name: string }>()
    for (const [arrayKey, kind] of OBJECT_ARRAYS) for (const o of lib[arrayKey] ?? []) names.set(o.id, { kind, name: o.name ?? o.item ?? o.id })
    const objects = new Map<string, ProposalObjectChange>()
    const issues: { id: number; decisionKey: string }[] = []
    for (const change of lib.changeLog.filter((c: any) => c.seq > baseSeq)) {
      const issue = /^validationIssues\[(\d+)\]$/.exec(change.target)
      if (issue) { issues.push({ id: Number(issue[1]), decisionKey: change.after?.decisionKey ?? '' }); continue }
      if (change.target === '*' && change.field === 'meta.status') continue
      const info = names.get(change.target) ?? { kind: change.target === lib.scheme?.versionId ? 'scheme' : 'object', name: change.target }
      const row = objects.get(change.target) ?? { id: change.target, kind: info.kind, name: info.name, fields: [] as ProposalFieldChange[] }
      row.fields.push({ field: change.field, before: clip(change.before), after: clip(change.after) })
      objects.set(change.target, row)
    }
    return { versionId: entry.versionId, city: entry.scope.values.join('、'), objects: [...objects.values()], issues }
  }

  private summarize(result: any): { totals: Map<string, number | null>; grades: Map<string, string | null>; nets: Map<string, number | null>; pool: number | null } {
    return {
      totals: new Map(result.scores.map((s: any) => [s.station, s.total.value ?? null])),
      grades: new Map(result.grades.map((g: any) => [g.station, g.grade ?? null])),
      nets: new Map(result.payout.stations.map((p: any) => [p.station, p.net ?? null])),
      pool: result.payout.pool?.value ?? null,
    }
  }

  /** Engine run of one library on the sample city. */
  private async runSample(lib: any, sample: any): Promise<any> {
    return (await this.pipeline()).runCity(structuredClone(lib), structuredClone(sample))
  }

  private async engineImpact(entry: LibraryIndexEntry, before: LibraryDoc, after: any, sample: any, errors: string[]): Promise<ProposalEngineImpact> {
    const city = entry.scope.values.join('、')
    const base = { versionId: entry.versionId, city, stations: sample.stations.length }
    try {
      const a = this.summarize(await this.runSample(before, sample))
      const b = this.summarize(await this.runSample(after, sample))
      const names = new Map<string, string>(sample.stations.map((s: any) => [s.id, s.name ?? s.id]))
      const rows: ProposalStationDiff[] = []
      const differs = (x: number | null, y: number | null) => (x === null || y === null ? x !== y : Math.abs(x - y) > 1e-9)
      for (const station of b.totals.keys()) {
        const row: ProposalStationDiff = {
          station, name: names.get(station) ?? station,
          total: [a.totals.get(station) ?? null, b.totals.get(station) ?? null],
          grade: [a.grades.get(station) ?? null, b.grades.get(station) ?? null],
          net: [a.nets.get(station) ?? null, b.nets.get(station) ?? null],
        }
        if (differs(row.total[0], row.total[1]) || row.grade[0] !== row.grade[1] || differs(row.net[0], row.net[1])) rows.push(row)
      }
      return { ...base, changed: rows.length, rows, pool: [a.pool, b.pool], afterDigest: this.digest(b) }
    } catch (error) {
      errors.push(`${city}：引擎在样例城市上运行失败：${errorText(error)}`)
      return { ...base, changed: 0, rows: [], pool: [null, null], afterDigest: '', error: errorText(error) }
    }
  }

  private digest(s: { totals: Map<string, number | null>; grades: Map<string, string | null>; nets: Map<string, number | null>; pool: number | null }): string {
    return hash([[...s.totals], [...s.grades], [...s.nets], s.pool]).slice(0, 16)
  }

  /** Test files that spell out the decision key. */
  testFilesMentioning(key: string): string[] {
    const out: string[] = []
    const walk = (dir: string) => {
      if (!existsSync(dir)) return
      for (const name of readdirSync(dir, { withFileTypes: true })) {
        if (name.name === 'node_modules' || name.name.startsWith('.')) continue
        const full = join(dir, name.name)
        if (name.isDirectory()) walk(full)
        else if (/\.test\.mjs$/.test(name.name) && readFileSync(full, 'utf8').includes(key)) out.push(relative(this.repoRoot, full))
      }
    }
    walk(join(this.repoRoot, 'tests'))
    walk(join(this.repoRoot, 'scripts'))
    return out.sort()
  }

  /**
   * Engine traces of the sample city that rely on a decision, per library version of the period.
   * Used by decision_get; empty when the repository has no engine or sample.
   */
  async dependentTraces(period: string, key: string): Promise<{ versionId: string; city: string; count: number; byKind: Record<string, number>; examples: string[]; error?: string }[]> {
    const sample = this.sample()
    if (!sample) return []
    const out = []
    for (const entry of this.store.index().filter(e => e.period === period && e.state !== 'archived')) {
      const doc = this.store.doc(entry.versionId)
      if (!doc) continue
      const city = entry.scope.values.join('、')
      try {
        let result = this.traceCache.get(doc)
        if (!result) { result = await this.runSample(doc, sample); this.traceCache.set(doc, result) }
        const hits = Object.values(result.traces as Record<string, any>).filter(t => t.decisionKeys?.includes(key))
        const byKind: Record<string, number> = {}
        for (const t of hits) byKind[t.kind] = (byKind[t.kind] ?? 0) + 1
        out.push({ versionId: entry.versionId, city, count: hits.length, byKind, examples: hits.slice(0, 3).map(t => t.id) })
      } catch (error) {
        out.push({ versionId: entry.versionId, city, count: 0, byKind: {}, examples: [], error: errorText(error) })
      }
    }
    return out
  }

  // --- reject ---------------------------------------------------------------

  /** Reject a pending or needs-patch proposal. Rejection changes nothing, so it needs no approval. */
  reject(id: string, reason: string): Proposal {
    const proposal = this.get(id)
    if (!proposal) throw new Error(`没有提案 ${id}`)
    if (this.busy === id) throw new Error(`提案 ${id} 正在应用`)
    if (proposal.status !== 'pending' && proposal.status !== 'needs-patch') throw new Error(`提案 ${id} 已是 ${proposal.status}，不能驳回`)
    proposal.status = 'rejected'
    proposal.rejection = { reason: reason.trim() || '未说明理由', at: this.clock().toISOString() }
    return this.writeProposal(proposal)
  }

  // --- revert ---------------------------------------------------------------

  /**
   * Create the reverse proposal of an applied one: the decision table entry goes back to what it was before that
   * proposal (decision text, rationale and patch ops; ops the proposal added to a slot that had none are undone by
   * a `set` of the value the library had before, read from the change log). It is a proposal like any other: it is
   * validated by a dry run, shown with its impact, and applied only after approval, with the tests and a rollback.
   * The entry's `revisions` records it with `revert: <source id>`.
   * @throws when the proposal was not applied, is already reverted or being reverted, a later change touched the
   *   entry (revert that one first), or the proposal added an object, which cannot be taken back automatically.
   */
  async revert(id: string, reason: string): Promise<Proposal> {
    const source = this.get(id)
    if (!source) throw new Error(`没有提案 ${id}`)
    if (source.status !== 'applied') throw new Error(`提案 ${id} 是 ${source.status}，只有已应用的提案可以回滚`)
    if (source.revertedBy) throw new Error(`提案 ${id} 已被 ${source.revertedBy} 回滚`)
    const open = this.list().find(p => p.reverts === id && (p.status === 'pending' || p.status === 'needs-patch'))
    if (open) throw new Error(`提案 ${id} 已有待处理的回滚提案 ${open.id}`)
    const table = this.store.decisions(source.period)
    const found = table ? this.locate(table, source.key) : null
    if (!found) throw new Error(`决策表里已经没有 ${source.key}`)
    if (hash(entryOf(found.entry)) !== hash(entryOf(source.after))) throw new Error(`决策表里 ${source.key} 在提案 ${id} 之后又改过了，请先回滚更晚的提案，或基于现在的内容重新提案`)

    const after: ProposalEntry = structuredClone(source.before)
    const slot = (p: PatchOp): string => (p.op === 'addObject' ? `addObject:${p.value?.id}` : `${p.target}:${p.path}`)
    const had = new Set((source.before.patches ?? []).map(p => slot(p as PatchOp)))
    const undo: PatchOp[] = []
    for (const patch of (source.after.patches ?? []) as PatchOp[]) {
      if (had.has(slot(patch))) continue
      if (patch.op === 'addObject') throw new Error(`提案 ${id} 新增了对象 ${patch.value?.id}，不能自动回滚；请另行提案处理`)
      const suffix = `；提案 ${id}`
      let prior: { value: any } | null = null
      for (const entry of this.store.index().filter(e => e.period === source.period && e.state !== 'archived')) {
        const change = this.store.doc(entry.versionId)?.changeLog.find((c: any) => c.target === patch.target && c.field === patch.path && String(c.reason).endsWith(suffix))
        if (change) { prior = { value: structuredClone(change.before) }; break }
      }
      if (prior) undo.push({ op: 'set', target: patch.target, path: patch.path, value: prior.value, revertOf: id })
    }
    if (undo.length) after.patches = mergePatches((after.patches ?? []) as PatchOp[], undo) as JsonValue[]

    const pipeline = await this.pipeline()
    for (const [n, patch] of (after.patches ?? []).entries()) {
      const problem = pipeline.patchProblem(patch)
      if (problem) throw new Error(`回滚操作 #${n + 1} 不合格：${problem}`)
    }
    const baseHash = hash(entryOf(found.entry))
    const feedback = `回滚提案 ${id}：${reason.trim() || '未说明理由'}`
    const proposalId = this.newId({ revert: id, period: source.period, key: source.key, baseHash })
    const analysis = await this.analyse(source.period, found, after, proposalId)
    if (!analysis.validation.ok) throw new Error(`回滚提案无法通过校验：${analysis.validation.errors.join('；')}`)
    const now = this.clock().toISOString()
    return this.writeProposal({
      id: proposalId, status: 'pending', period: source.period, kind: found.kind, key: source.key, createdAt: now, createdBy: 'user', feedback,
      ...(source.issueId !== undefined ? { issueId: source.issueId } : {}), ...(source.versionId ? { versionId: source.versionId } : {}),
      reverts: id, baseHash, before: entryOf(found.entry), after, validation: analysis.validation, impact: analysis.impact, updatedAt: now,
    })
  }

  // --- apply ----------------------------------------------------------------

  /**
   * Apply a pending proposal: write the decision table, apply it to every library of the period, run the engine
   * on the sample city and the repository's tests; on any failure restore every file byte for byte.
   * Needs approval evidence from dsh (`ctx.approval` or a `tools/pre-execute` ask); one apply runs at a time.
   * @throws when approval evidence is missing, another apply is running, or the proposal is not pending.
   *   A failure after the first write does not throw: it returns the proposal with status `failed`.
   */
  async apply(id: string, approval: ProposalApproval | undefined): Promise<Proposal> {
    if (approval?.outcome !== 'allowed-once') throw new Error('应用提案需要经 dsh 审批（ctx.approval）通过，没有收到审批结果')
    if (this.busy) throw new Error(`已有提案 ${this.busy} 正在应用，请等它结束后再试`)
    const proposal = this.get(id)
    if (!proposal) throw new Error(`没有提案 ${id}`)
    if (proposal.status === 'needs-patch') throw new Error(`提案 ${id} 还缺修改操作（needs-patch），先用 decision_propose 补全`)
    if (proposal.status !== 'pending') throw new Error(`提案 ${id} 已是 ${proposal.status}，只有 pending 的提案可以应用`)
    // A proposal that departs from the scheme text is applied only if the approver was shown every deviation.
    const unseen = this.deviations(proposal).filter(d => !approval.deviations?.includes(d))
    if (unseen.length) throw new Error(`提案 ${id} 偏离方案原文，审批时必须逐条展示这些偏离，现在缺：${unseen.join('；')}`)
    this.busy = id
    try {
      return await this.applyLocked(proposal, approval)
    } finally {
      this.busy = null
    }
  }

  private async applyLocked(proposal: Proposal, approval: ProposalApproval): Promise<Proposal> {
    const { period } = proposal
    const tablePath = this.tablePath(period)
    const table = JSON.parse(readFileSync(tablePath, 'utf8'))
    const found = this.locate(table, proposal.key)
    if (!found || hash(entryOf(found.entry)) !== proposal.baseHash) {
      proposal.status = 'failed'
      proposal.error = found ? '决策表里这条决策在提案之后又改过了（提案已过期），没有做任何修改；请基于现在的内容重新提案' : `决策表里已经没有 ${proposal.key}`
      return this.writeProposal(proposal)
    }
    const entries = this.store.index().filter(e => e.period === period && e.state !== 'archived')
    // 库因此成为 current 时，同一城市更早月份的库会归档（index.json 和那些库的状态），一并备份
    const earlier = this.store.index().filter(o => o.state !== 'archived' && entries.some(e => e.period > o.period && e.dir.split('/').at(-1) === o.dir.split('/').at(-1)))
    const files = [tablePath, ...entries.map(e => this.libPath(e))]
    const backup = new Map<string, Buffer | null>(files.map(f => [f, existsSync(f) ? readFileSync(f) : null]))
    const lifecycleFiles = [join(this.store.root, 'index.json'), ...earlier.map(e => this.libPath(e))]
    const lifecycleBackup = new Map<string, Buffer | null>(lifecycleFiles.map(f => [f, existsSync(f) ? readFileSync(f) : null]))
    const started = this.clock()
    try {
      const pipeline = await this.pipeline()
      const field = found.kind === 'decision' ? 'decisions' : 'interpretations'
      const entry = table[field][found.index]
      entry.decision = proposal.after.decision
      entry.rationale = proposal.after.rationale
      if (proposal.after.patches) entry.patches = structuredClone(proposal.after.patches)
      else if (proposal.reverts) delete entry.patches
      for (const mark of REVIEW_MARKS) delete entry[mark] // 提案应用 = 重审完成：去掉“需重审”标记
      entry.revisions = [...(entry.revisions ?? []), {
        proposal: proposal.id, at: started.toISOString(), feedback: proposal.feedback,
        before: { decision: proposal.before.decision, rationale: proposal.before.rationale },
        ...(proposal.reverts ? { revert: proposal.reverts } : {}),
      }]
      writeFileSync(tablePath, `${JSON.stringify(table, null, 2)}\n`)

      const now = started.toISOString()
      const cities: NonNullable<Proposal['result']>['cities'] = []
      const libs = new Map<string, any>()
      for (const e of entries) {
        const lib = JSON.parse(readFileSync(this.libPath(e), 'utf8'))
        const run = pipeline.applyDecisions({ lib, table, now, reasonSuffix: `；提案 ${proposal.id}`, period })
        if (!run.ok) throw new Error(`${e.scope.values.join('、')} 应用决策表失败：${[...run.report.unmatched, ...run.report.ambiguous, ...run.report.missing].join('；')}`)
        writeFileSync(this.libPath(e), `${JSON.stringify(lib, null, 2)}\n`)
        libs.set(e.versionId, lib)
        cities.push({ versionId: e.versionId, city: e.scope.values.join('、'), newChanges: run.newChanges })
      }
      await this.syncLifecycle(entries, now)
      this.store.invalidate()

      // Engine regression: the sample city must still run on every library, and reproduce what the dry run showed.
      const sample = this.sample()
      const engine: NonNullable<Proposal['result']>['engine'] = []
      if (sample) {
        for (const e of entries) {
          const after = this.summarize(await this.runSample(libs.get(e.versionId), sample))
          const predicted = proposal.impact?.engine.find(x => x.versionId === e.versionId)
          if (predicted?.afterDigest && predicted.afterDigest !== this.digest(after)) throw new Error(`${e.scope.values.join('、')}：应用后样例城市的结果与提案试算不一致`)
          engine.push({ versionId: e.versionId, stations: after.totals.size })
        }
      }

      const tests = await this.runTests(this.repoRoot, this.testTimeoutMs)
      if (!tests.ok) {
        const error = new Error(`库校验（${LIBRARY_TESTS.join(' ')}）未通过：${tests.fail} 项失败`) as Error & { tail?: string }
        error.tail = tests.tail
        throw error
      }
      proposal.status = 'applied'
      proposal.approval = approval
      proposal.result = { at: this.clock().toISOString(), cities, engine, tests: { pass: tests.pass, fail: tests.fail, durationMs: tests.durationMs } }
      delete proposal.error
      if (proposal.reverts) {
        const source = this.get(proposal.reverts)
        if (source) this.writeProposal({ ...source, revertedBy: proposal.id })
      }
      return this.writeProposal(proposal)
    } catch (error) {
      const verified = this.restore(new Map([...backup, ...lifecycleBackup]))
      proposal.status = 'failed'
      proposal.approval = approval
      proposal.error = errorText(error)
      const tail = (error as { tail?: string }).tail
      if (tail) proposal.testTail = tail
      proposal.rollback = { files: backup.size, verified }
      return this.writeProposal(proposal)
    }
  }

  /** 库的状态因决策变化而成为 current 时，同步 index.json 并归档同一城市更早月份的库（scripts/library/lifecycle.mjs）。 */
  private async syncLifecycle(entries: LibraryIndexEntry[], now: string): Promise<void> {
    const file = join(this.repoRoot, 'scripts/library/lifecycle.mjs')
    if (!existsSync(file)) return
    const { syncIndexState } = await import(pathToFileURL(file).href) as { syncIndexState(options: { libraryRoot: string; dir: string; now: string }): string[] }
    for (const e of entries) syncIndexState({ libraryRoot: this.store.root, dir: e.dir, now })
  }

  /** Put every file back byte for byte; true when each reads back identical. */
  private restore(backup: Map<string, Buffer | null>): boolean {
    let verified = true
    for (const [file, bytes] of backup) {
      try {
        if (bytes === null) { if (existsSync(file)) unlinkSync(file) } else {
          mkdirSync(dirname(file), { recursive: true })
          writeFileSync(file, bytes)
        }
        const now = existsSync(file) ? readFileSync(file) : null
        if (!(bytes === null ? now === null : now !== null && bytes.equals(now))) verified = false
      } catch { verified = false }
    }
    this.store.invalidate()
    return verified
  }
}
