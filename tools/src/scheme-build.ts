// scheme_build: read a scheme file, keep a draft assessment, check it, and write it after approval.
// The checks live in engine/src/spec and are loaded at call time (this package does not depend on the engine).
// Nothing in this file names a scheme concept: it only moves JSON sections and runs the content-free checks.
import { createHash } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { notFound, step, str, type Args, type ToolOutcome } from './handlers.ts'
import { GUIDE_ORDER, GUIDE_SECTIONS, guideText } from './scheme-build-guide.ts'
import { bindingsStatus, fieldView, NO_SOURCE, prepareBind, writeBindings, type ConnectedSource } from './scheme-fields.ts'

const ACTIONS = new Set(['guide', 'list', 'read', 'start', 'show', 'put', 'check', 'report', 'submit', 'fields', 'bind'])
const OBJECT_SECTIONS = ['scheme', 'outline', 'entity', 'inputs', 'roles'] as const
const ARRAY_SECTIONS = ['sourceBlocks', 'scales', 'nodes', 'testCases', 'notInvolved', 'validationIssues', 'changeLog'] as const
const SECTION_NAMES = [...OBJECT_SECTIONS, ...ARRAY_SECTIONS]
const OBJECT_SET = new Set<string>(OBJECT_SECTIONS)
const ARRAY_SET = new Set<string>(ARRAY_SECTIONS)
const SECTION_SET = new Set<string>(SECTION_NAMES)
const CHECKS = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6']
const ERROR_LIMIT = 30

export interface BuildApproval {
  city: string
  period: string
  nodes: number
  issues: number
  path: string
  reason: string
}

/** Asks dsh for approval. A falsy return means the write was not approved. */
export type BuildApprover = (request: BuildApproval) => Promise<Record<string, unknown> | false>

/** The current data source. Null means nothing is connected. */
export type SourceLookup = () => Promise<{ warehouse: ConnectedSource | null; error?: string }>

interface CheckError { check: string; path: string; message: string; hint: string }
interface RunTrace {
  entity: string
  node: string
  date: string | null
  value: unknown
  missing: { kind?: string; detail?: string } | null
}
interface RunResult {
  values?: Record<string, Record<string, unknown>>
  excluded?: Array<{ id: string; reason: string }>
  traces?: RunTrace[]
}
interface CaseRow { id: string; node: string; ok: boolean; message: string }
interface Engine {
  checkSpec(spec: unknown, tree: unknown, opts?: { sections?: string[] }): CheckError[]
  syntheticInput(spec: unknown, seed?: number): { objects: Array<{ id: string }> }
  runSpec(spec: unknown, input: unknown): RunResult
  runTestCases(spec: unknown): CaseRow[]
}
interface Unit {
  i: number
  address: string
  kind: 'heading' | 'paragraph' | 'cell' | 'item'
  section: string
  text: string
  block: number
  cell: { r: number; c: number } | null
}
interface Tree { schemeIdentity?: { brand?: unknown; title?: unknown; city?: unknown; period?: unknown }; blocks?: unknown[] }
interface Loaded { file: string; sha256: string; tree: Tree; units: Unit[] }
interface FullCheck {
  errors: CheckError[]
  errorCount: number
  byCheck: Record<string, number>
  run: { objects: number; totalOk: number; gradeOk: number; missing: Array<{ id: string; reason: string }> }
  cases: { pass: number; fail: number; failures: Array<{ id: string; node: string; message: string }> }
}

let engineCache: Engine | null = null

/** Chinese approval text. One place, so the card and the request stay the same. */
export function approvalReason(city: string, period: string, nodes: number, issues: number, path: string): string {
  return `写入 ${city} 的计算说明（${period}）：节点 ${nodes} 个，疑点 ${issues} 条，写入 ${path}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function segmentOk(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !name.includes('..') && !name.includes('/') && !name.includes('\\') && !name.includes('\0')
}

function listPeriods(reference: string): string[] {
  if (!existsSync(reference)) return []
  return readdirSync(reference, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en'))
}

function listCities(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(name => name.endsWith('.json'))
    .map(name => name.slice(0, -'.json'.length))
    .filter(name => name !== '')
    .sort((a, b) => a.localeCompare(b, 'zh'))
}

function resolvePeriod(repoRoot: string, requested: string): { period: string } | { error: string } {
  const periods = listPeriods(join(repoRoot, 'reference'))
  if (!requested) {
    const latest = periods.at(-1)
    if (!latest) return { error: 'reference/ 下没有期间目录' }
    return { period: latest }
  }
  if (!periods.includes(requested)) {
    return { error: `找不到期间「${requested}」。reference/ 下有：${periods.length ? periods.join('、') : '（没有）'}` }
  }
  return { period: requested }
}

function previousPeriod(period: string): string | null {
  const match = /^(\d{4})-(\d{2})$/.exec(period)
  if (!match?.[1] || !match[2]) return null
  const year = Number(match[1])
  const month = Number(match[2])
  if (!Number.isInteger(year) || month < 1 || month > 12) return null
  if (month === 1) return `${String(year - 1).padStart(4, '0')}-12`
  return `${match[1]}-${String(month - 1).padStart(2, '0')}`
}

function previousPath(repoRoot: string, period: string, city: string): string | null {
  const prev = previousPeriod(period)
  if (!prev) return null
  const rel = `data/library/${prev}/${city}/assessment.json`
  return existsSync(join(repoRoot, 'data', 'library', prev, city, 'assessment.json')) ? rel : null
}

function libraryPaths(period: string, city: string): { assessment: string; tree: string } {
  return {
    assessment: `data/library/${period}/${city}/assessment.json`,
    tree: `data/library/${period}/${city}/source/tree.json`,
  }
}

function draftRel(period: string, city: string): string {
  return `drafts/${period}/${city}/assessment.json`
}

function draftDir(stateDir: string, period: string, city: string): string {
  return join(stateDir, 'drafts', period, city)
}

function draftFile(stateDir: string, period: string, city: string): string {
  return join(draftDir(stateDir, period, city), 'assessment.json')
}

function isoDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Date pairs in one block of text. A repeated pair is one range; the caller drops conflicts. */
function rangesIn(text: string): Array<{ from: string; to: string }> {
  const re = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日|(\d{4})-(\d{2})-(\d{2})/g
  const hits: Array<{ from: number; to: number; date: string }> = []
  for (let match = re.exec(text); match; match = re.exec(text)) {
    const year = Number(match[1] ?? match[4])
    const month = Number(match[2] ?? match[5])
    const day = Number(match[3] ?? match[6])
    const date = isoDate(year, month, day)
    if (!date) continue
    hits.push({ from: match.index, to: match.index + match[0].length, date })
  }
  const ranges: Array<{ from: string; to: string }> = []
  for (let index = 0; index < hits.length - 1; index++) {
    const left = hits[index]
    const right = hits[index + 1]
    if (!left || !right) continue
    const between = text.slice(left.to, right.from)
    if (!/^\s*(?:至|到|~|～|—|–|-)\s*$/.test(between)) continue
    ranges.push({ from: left.date, to: right.date })
    index += 1
  }
  return ranges
}

function detectRange(tree: Tree): { from: string; to: string } | null {
  const found: Array<{ from: string; to: string }> = []
  for (const block of tree.blocks ?? []) {
    if (!isRecord(block)) continue
    if (block.kind !== 'heading' && block.kind !== 'paragraph') continue
    const text = typeof block.text === 'string' ? block.text : ''
    found.push(...rangesIn(text))
  }
  const first = found[0]
  if (!first) return null
  for (const range of found) {
    if (range.from !== first.from || range.to !== first.to) return null
  }
  return { from: first.from, to: first.to }
}

function textUnits(tree: Tree): Unit[] {
  const units: Unit[] = []
  let section = ''
  const blocks = tree.blocks ?? []
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]
    if (!isRecord(block)) continue
    if (block.kind === 'heading') {
      const level = typeof block.level === 'number' ? block.level : 1
      const text = typeof block.text === 'string' ? block.text : ''
      if (level <= 1) section = text
      units.push({ i: units.length, address: `b${index}`, kind: 'heading', section, text, block: index, cell: null })
      continue
    }
    if (block.kind === 'paragraph') {
      const text = typeof block.text === 'string' ? block.text : ''
      units.push({ i: units.length, address: `b${index}`, kind: 'paragraph', section, text, block: index, cell: null })
      continue
    }
    if (block.kind === 'table') {
      const cells = Array.isArray(block.cells) ? block.cells : []
      for (const cell of cells) {
        if (!isRecord(cell)) continue
        const r = cell.r
        const c = cell.c
        if (typeof r !== 'number' || typeof c !== 'number') continue
        const text = typeof cell.text === 'string' ? cell.text : ''
        units.push({ i: units.length, address: `b${index}r${r}c${c}`, kind: 'cell', section, text, block: index, cell: { r, c } })
      }
      continue
    }
    if (block.kind === 'list') {
      const items = Array.isArray(block.items) ? block.items : []
      for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
        const item = items[itemIndex]
        const text = isRecord(item) && typeof item.text === 'string' ? item.text : ''
        units.push({ i: units.length, address: `b${index}i${itemIndex}`, kind: 'item', section, text, block: index, cell: null })
      }
    }
  }
  return units
}

function loadSource(repoRoot: string, period: string, city: string): Loaded | { error: string } {
  const file = join(repoRoot, 'reference', period, `${city}.json`)
  if (!existsSync(file)) {
    const cities = listCities(join(repoRoot, 'reference', period))
    return { error: `找不到城市「${city}」在期间「${period}」的方案文件。该期间有这些城市：${cities.length ? cities.join('、') : '（没有）'}` }
  }
  try {
    const bytes = readFileSync(file)
    const parsed: unknown = JSON.parse(bytes.toString('utf8'))
    if (!isRecord(parsed)) return { error: '方案文件不是对象' }
    const tree = parsed as Tree
    return { file, sha256: createHash('sha256').update(bytes).digest('hex'), tree, units: textUnits(tree) }
  } catch (error) {
    return { error: `方案文件无法读取：${error instanceof Error ? error.message : String(error)}` }
  }
}

function textOf(value: unknown, fallback: string): string {
  return typeof value === 'string' && value ? value : fallback
}

function blankSpec(city: string, period: string, source: Loaded): Record<string, unknown> {
  const identity = source.tree.schemeIdentity
  const title = textOf(identity?.title, '')
  const schemeCity = textOf(identity?.city, city)
  const schemePeriod = textOf(identity?.period, period)
  const brand = typeof identity?.brand === 'string' ? identity.brand : ''
  const range = detectRange(source.tree) ?? { from: '', to: '' }
  const scheme: Record<string, unknown> = {
    versionId: `assessment:${city}:${period}`,
    label: title,
    title,
    city: schemeCity,
    period: schemePeriod,
    range,
    scope: { entity: '', values: schemeCity ? [schemeCity] : [] },
    source: { tree: 'source/tree.json', sha256: source.sha256 },
  }
  if (brand) scheme.brand = brand
  return {
    format: 'dsa-assessment/1',
    scheme,
    outline: { items: [], exceptions: [], total: { method: '', source: [] } },
    sourceBlocks: source.units.map(unit => ({ id: unit.address, block: unit.block, cell: unit.cell, section: unit.section, text: unit.text })),
    entity: { id: '', name: '', attributes: [], meta: { source: [], confidence: 0, status: 'pending' } },
    inputs: { measures: [], params: [], facts: [] },
    scales: [],
    nodes: [],
    roles: { total: '', items: [] },
    validationIssues: [],
    testCases: [],
    notInvolved: [],
    changeLog: [],
  }
}

function lengthOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}

function sectionCount(name: string, content: unknown): number {
  if (Array.isArray(content)) return content.length
  if (!isRecord(content)) return 0
  if (name === 'inputs') return lengthOf(content.measures) + lengthOf(content.params) + lengthOf(content.facts)
  if (name === 'outline' || name === 'roles') return lengthOf(content.items)
  return 1
}

function sectionCounts(spec: Record<string, unknown>): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const name of SECTION_NAMES) counts[name] = sectionCount(name, spec[name])
  return counts
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`)
  renameSync(tmp, file)
}

function placeFile(src: string, dest: string): void {
  mkdirSync(dirname(dest), { recursive: true })
  const tmp = `${dest}.${process.pid}.tmp`
  copyFileSync(src, tmp)
  renameSync(tmp, dest)
}

function appendLog(dir: string, action: string, section: string | null, errorCount: number | null): void {
  if (!existsSync(dir)) return
  const line = JSON.stringify({ at: new Date().toISOString(), action, section, errorCount })
  appendFileSync(join(dir, 'build-log.jsonl'), `${line}\n`)
}

/** Last build-log record whose action is not read. Missing file or no such record is null. */
function draftStatus(stateDir: string, period: string, city: string): { lastAction: string; errorCount: number | null; at: string } | null {
  const file = join(draftDir(stateDir, period, city), 'build-log.jsonl')
  if (!existsSync(file)) return null
  const lines = readFileSync(file, 'utf8').split('\n')
  for (let index = lines.length - 1; index >= 0; index--) {
    const trimmed = lines[index]?.trim() ?? ''
    if (!trimmed) continue
    let row: unknown
    try {
      row = JSON.parse(trimmed) as unknown
    } catch {
      continue
    }
    if (!isRecord(row) || typeof row.action !== 'string' || row.action === 'read' || typeof row.at !== 'string') continue
    return { lastAction: row.action, errorCount: typeof row.errorCount === 'number' ? row.errorCount : null, at: row.at }
  }
  return null
}

function loadDraft(file: string): { spec: Record<string, unknown> } | { error: string } {
  if (!existsSync(file)) return { error: '还没有草稿，请先 start' }
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!isRecord(parsed)) return { error: '草稿不是对象，请 start 并传 restart: true' }
    return { spec: parsed }
  } catch (error) {
    return { error: `草稿文件损坏：${error instanceof Error ? error.message : String(error)}` }
  }
}

function done(summary: string, status: 'ok' | 'warning', facts: Array<{ label: string; value: string }>, value: Record<string, unknown>): ToolOutcome {
  return {
    value: { ...value, provisional: false, decisionKeys: [] },
    meta: step('scheme_build', summary, status, facts),
  }
}

function pageArgs(args: Args): { from: number; limit: number } {
  const from = typeof args.from === 'number' && Number.isFinite(args.from) ? Math.trunc(args.from) : 0
  const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.trunc(args.limit) : 150
  return { from: Math.max(0, from), limit: Math.min(400, Math.max(1, limit)) }
}

function parseContent(content: unknown): { value: unknown } | { error: string } {
  if (typeof content !== 'string') return { value: content }
  try {
    return { value: JSON.parse(content) as unknown }
  } catch {
    return { error: 'content 不是合法的 JSON' }
  }
}

function mergeById(current: unknown[], incoming: unknown[]): unknown[] {
  const next = [...current]
  const indexOf = (id: string): number => next.findIndex(item => isRecord(item) && item.id === id)
  for (const item of incoming) {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id === '') {
      next.push(item)
      continue
    }
    const at = indexOf(item.id)
    if (item.delete === true) {
      if (at >= 0) next.splice(at, 1)
      continue
    }
    if (at >= 0) next[at] = item
    else next.push(item)
  }
  return next
}

async function importEngine(repoRoot: string): Promise<Engine> {
  const here = dirname(fileURLToPath(import.meta.url))
  const bases = [join(here, '../../engine/src/spec'), join(repoRoot, 'engine/src/spec')]
  const errors: string[] = []
  for (const base of bases) {
    const checksFile = join(base, 'checks.ts')
    const runFile = join(base, 'run.ts')
    if (!existsSync(checksFile) || !existsSync(runFile)) continue
    try {
      const checks = await import(pathToFileURL(checksFile).href) as Pick<Engine, 'checkSpec' | 'syntheticInput'>
      const run = await import(pathToFileURL(runFile).href) as Pick<Engine, 'runSpec' | 'runTestCases'>
      return { checkSpec: checks.checkSpec, syntheticInput: checks.syntheticInput, runSpec: run.runSpec, runTestCases: run.runTestCases }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error))
    }
  }
  throw new Error(`scheme_build 找不到核对模块 engine/src/spec${errors.length ? `（${errors.join('；')}）` : ''}`)
}

async function loadEngine(repoRoot: string): Promise<Engine> {
  if (engineCache) return engineCache
  const engine = await importEngine(repoRoot)
  engineCache = engine
  return engine
}

function byCheck(errors: CheckError[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const id of CHECKS) counts[id] = 0
  for (const item of errors) counts[item.check] = (counts[item.check] ?? 0) + 1
  return counts
}

function reasonOf(trace: RunTrace | undefined, fallback: string): string {
  const missing = trace?.missing
  if (!missing) return fallback
  const kind = typeof missing.kind === 'string' ? missing.kind : ''
  const detail = typeof missing.detail === 'string' ? missing.detail : ''
  return kind || detail ? `${kind}：${detail}` : fallback
}

function runSummary(spec: Record<string, unknown>, objects: Array<{ id: string }>, result: RunResult | null, thrown: string | null): FullCheck['run'] {
  if (!result) {
    return { objects: objects.length, totalOk: 0, gradeOk: 0, missing: thrown ? [{ id: '', reason: thrown }] : [] }
  }
  const roles = isRecord(spec.roles) ? spec.roles : {}
  const totalId = typeof roles.total === 'string' ? roles.total : ''
  const gradeId = typeof roles.grade === 'string' ? roles.grade : ''
  const excluded = new Map((result.excluded ?? []).map(row => [row.id, row.reason]))
  const traces = new Map<string, RunTrace>()
  for (const trace of result.traces ?? []) {
    if (trace.date !== null) continue
    traces.set(`${trace.entity}\0${trace.node}`, trace)
  }
  let totalOk = 0
  let gradeOk = 0
  const missing: Array<{ id: string; reason: string }> = []
  for (const object of objects) {
    const excludedReason = excluded.get(object.id)
    if (excludedReason !== undefined) {
      missing.push({ id: object.id, reason: excludedReason || '没有值' })
      continue
    }
    const bag = result.values?.[object.id]
    const totalTrace = traces.get(`${object.id}\0${totalId}`)
    const totalValue = totalTrace ? totalTrace.value : bag?.[totalId]
    const totalGood = totalValue !== null && totalValue !== undefined
    if (totalGood) totalOk += 1
    let gradeGood = true
    if (gradeId) {
      const gradeTrace = traces.get(`${object.id}\0${gradeId}`)
      const gradeValue = gradeTrace ? gradeTrace.value : bag?.[gradeId]
      gradeGood = gradeValue !== null && gradeValue !== undefined
      if (gradeGood) gradeOk += 1
    }
    if (totalGood && gradeGood) continue
    const trace = !totalGood ? totalTrace : traces.get(`${object.id}\0${gradeId}`)
    missing.push({ id: object.id, reason: reasonOf(trace, '没有值') })
  }
  return { objects: objects.length, totalOk, gradeOk, missing: missing.slice(0, 10) }
}

async function fullCheck(repoRoot: string, spec: Record<string, unknown>, tree: Tree): Promise<FullCheck> {
  const engine = await loadEngine(repoRoot)
  const errors = engine.checkSpec(spec, tree)
  const caseRows = engine.runTestCases(spec)
  const input = engine.syntheticInput(spec)
  let result: RunResult | null = null
  let thrown: string | null = null
  try {
    result = engine.runSpec(spec, input)
  } catch (error) {
    thrown = error instanceof Error ? error.message : String(error)
  }
  const failures = caseRows.filter(row => !row.ok).map(row => ({ id: row.id, node: row.node, message: row.message }))
  return {
    errors,
    errorCount: errors.length,
    byCheck: byCheck(errors),
    run: runSummary(spec, input.objects ?? [], result, thrown),
    cases: { pass: caseRows.length - failures.length, fail: failures.length, failures },
  }
}

function countsOf(spec: Record<string, unknown>): { measures: number; params: number; facts: number; nodes: number; testCases: number; notInvolved: number; issues: number } {
  const inputs = isRecord(spec.inputs) ? spec.inputs : {}
  return {
    measures: lengthOf(inputs.measures),
    params: lengthOf(inputs.params),
    facts: lengthOf(inputs.facts),
    nodes: lengthOf(spec.nodes),
    testCases: lengthOf(spec.testCases),
    notInvolved: lengthOf(spec.notInvolved),
    issues: lengthOf(spec.validationIssues),
  }
}

function pendingParams(spec: Record<string, unknown>): string[] {
  const inputs = isRecord(spec.inputs) ? spec.inputs : {}
  const params = Array.isArray(inputs.params) ? inputs.params : []
  const ids: string[] = []
  for (const param of params) {
    if (isRecord(param) && param.origin === 'pending' && typeof param.id === 'string') ids.push(param.id)
  }
  return ids
}

function lowConfidence(spec: Record<string, unknown>): Array<{ path: string; confidence: number }> {
  const out: Array<{ path: string; confidence: number }> = []
  const walk = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}[${index}]`))
      return
    }
    if (!isRecord(value)) return
    const meta = isRecord(value.meta) ? value.meta : null
    if (meta && typeof meta.confidence === 'number' && meta.confidence < 0.8) {
      out.push({ path: path ? `${path}.meta` : 'meta', confidence: meta.confidence })
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === 'meta' || !child || typeof child !== 'object') continue
      walk(child, path ? `${path}.${key}` : key)
    }
  }
  walk(spec, '')
  return out
}

function buildReport(city: string, period: string, spec: Record<string, unknown>, full: FullCheck): Record<string, unknown> {
  const scheme = isRecord(spec.scheme) ? spec.scheme : {}
  const outline = isRecord(spec.outline) ? spec.outline : { items: [], exceptions: [], total: { method: '', source: [] } }
  return {
    city,
    period,
    title: typeof scheme.title === 'string' ? scheme.title : '',
    outline,
    counts: countsOf(spec),
    checks: { errorCount: full.errorCount, byCheck: full.byCheck, first: full.errors.slice(0, ERROR_LIMIT) },
    run: { objects: full.run.objects, totalOk: full.run.totalOk, gradeOk: full.run.gradeOk },
    pendingParams: pendingParams(spec),
    lowConfidence: lowConfidence(spec),
    changesFromPrevious: Array.isArray(outline.changesFromPrevious) ? outline.changesFromPrevious : [],
    ready: full.errorCount === 0,
  }
}

function startView(repoRoot: string, period: string, city: string, spec: Record<string, unknown>): Record<string, unknown> {
  const sections = sectionCounts(spec)
  return {
    draft: draftRel(period, city),
    sections,
    sourceBlocks: sections.sourceBlocks ?? 0,
    previous: previousPath(repoRoot, period, city),
  }
}

/**
 * Read a scheme file, draft an assessment, check it, and write it after `approve` returns evidence.
 * @param repoRoot - data repository root (`reference/`, `data/library/`).
 * @param stateDir - runtime state directory; drafts live under `drafts/`.
 * @param approve - called only by submit, and by bind once checkBindings passes.
 * @param lookup - the current data source. fields and bind need it; other actions ignore it.
 */
export async function schemeBuild(repoRoot: string, stateDir: string, args: Args, approve: BuildApprover, lookup?: SourceLookup): Promise<ToolOutcome> {
  const action = str(args.action)
  if (!ACTIONS.has(action)) return notFound('scheme_build', 'action 只能是 guide、list、read、start、show、put、check、report、submit、fields、bind')
  if (action === 'guide') {
    const section = str(args.section)
    if (section && !GUIDE_SECTIONS[section]) return notFound('scheme_build', `没有「${section}」这一节；可选：${GUIDE_ORDER.join('、')}`)
    return done(section ? `「${section}」的格式` : '计算说明的格式和写作顺序', 'ok', [{ label: '节', value: section || '全部' }], { section: section || null, guide: guideText(section || undefined) })
  }
  if (action === 'list') {
    const periodArg = str(args.period)
    if (periodArg && !segmentOk(periodArg)) return notFound('scheme_build', '期间不合法')
    const resolved = resolvePeriod(repoRoot, periodArg)
    if ('error' in resolved) return notFound('scheme_build', resolved.error)
    const period = resolved.period
    const cities = listCities(join(repoRoot, 'reference', period)).map(city => ({
      city,
      draft: draftStatus(stateDir, period, city),
      library: existsSync(join(repoRoot, 'data', 'library', period, city, 'assessment.json')),
      bindings: bindingsStatus(repoRoot, period, city),
    }))
    return done(`期间 ${period} 有 ${cities.length} 个城市`, 'ok', [
      { label: '期间', value: period },
      { label: '城市', value: String(cities.length) },
    ], { period, cities })
  }
  const city = str(args.city)
  if (!city) return notFound('scheme_build', '缺少城市名 city')
  if (!segmentOk(city)) return notFound('scheme_build', '城市名不合法')
  const periodArg = str(args.period)
  if (periodArg && !segmentOk(periodArg)) return notFound('scheme_build', '期间不合法')
  const resolved = resolvePeriod(repoRoot, periodArg)
  if ('error' in resolved) return notFound('scheme_build', resolved.error)
  const period = resolved.period
  const source = loadSource(repoRoot, period, city)
  if ('error' in source) return notFound('scheme_build', source.error)

  if (action === 'fields' || action === 'bind') {
    const looked = lookup ? await lookup() : { warehouse: null }
    if (!looked.warehouse) return notFound('scheme_build', looked.error || NO_SOURCE)
    if (action === 'fields') {
      const view = await fieldView(repoRoot, period, city, looked.warehouse)
      if ('error' in view) return notFound('scheme_build', view.error)
      return done(`字段 ${view.fields.length} 个`, 'ok', [
        { label: '数据源', value: looked.warehouse.id },
        { label: '字段', value: String(view.fields.length) },
      ], { ...view })
    }
    const prepared = await prepareBind(repoRoot, period, city, args.bindings, looked.warehouse)
    if ('error' in prepared) return notFound('scheme_build', prepared.error)
    if ('errors' in prepared) {
      return done(`绑定有 ${prepared.errors.length} 条错误，没有写入`, 'warning', [
        { label: '错误', value: String(prepared.errors.length) },
      ], { written: false, errors: prepared.errors, warnings: prepared.warnings })
    }
    const rel = `data/library/${period}/${city}/bindings.json`
    const request: BuildApproval = {
      city, period, nodes: 0, issues: prepared.unbound.length, path: rel,
      reason: `写入绑定表 ${rel}`,
    }
    const evidence = await approve(request)
    if (!evidence) {
      return done('没有得到审批，没有写入', 'warning', [
        { label: '路径', value: rel },
      ], { written: false, approved: false })
    }
    writeBindings(repoRoot, period, city, prepared.bindings)
    return done(`已写入 ${rel}`, 'ok', [
      { label: '路径', value: rel },
      { label: '未绑定', value: String(prepared.unbound.length) },
    ], { written: true, warnings: prepared.warnings, unbound: prepared.unbound, approval: evidence })
  }

  const dir = draftDir(stateDir, period, city)
  const file = draftFile(stateDir, period, city)

  if (action === 'read') {
    const page = pageArgs(args)
    // No running index in the page: the model cites `address`, and an index next to it gets cited instead.
    const units = source.units.slice(page.from, page.from + page.limit).map(unit => ({
      address: unit.address, kind: unit.kind, section: unit.section, text: unit.text,
    }))
    const next = page.from + units.length < source.units.length ? page.from + units.length : null
    appendLog(dir, 'read', null, null)
    return done(`读到 ${units.length} 条，共 ${source.units.length} 条`, 'ok', [
      { label: '城市', value: city },
      { label: '期间', value: period },
      { label: '条数', value: `${units.length}/${source.units.length}` },
    ], { total: source.units.length, from: page.from, next, units, cite: '引用原文用 address（如 b22r4c4、b31、b34i2），不是 from / next 这样的序号' })
  }

  if (action === 'start') {
    if (args.restart !== true && existsSync(file)) {
      const loaded = loadDraft(file)
      if ('error' in loaded) return notFound('scheme_build', loaded.error)
      appendLog(dir, 'start', null, null)
      const view = startView(repoRoot, period, city, loaded.spec)
      return done('沿用已有草稿', 'ok', [
        { label: '草稿', value: String(view.draft) },
        { label: '原文单元', value: String(view.sourceBlocks) },
      ], view)
    }
    const spec = blankSpec(city, period, source)
    writeJson(file, spec)
    appendLog(dir, 'start', null, null)
    const view = startView(repoRoot, period, city, spec)
    return done('已开草稿', 'ok', [
      { label: '草稿', value: String(view.draft) },
      { label: '原文单元', value: String(view.sourceBlocks) },
    ], view)
  }

  const loaded = loadDraft(file)
  if ('error' in loaded) return notFound('scheme_build', loaded.error)
  const spec = loaded.spec

  if (action === 'show') {
    // The current draft of one section, so a later session can pick up and fix what an earlier one wrote.
    const section = str(args.section)
    if (!SECTION_SET.has(section)) return notFound('scheme_build', `show 需要 section：${SECTION_NAMES.join('、')}`)
    const value = (spec as unknown as Record<string, unknown>)[section]
    if (!ARRAY_SET.has(section) || !Array.isArray(value)) {
      return done(`草稿的「${section}」`, 'ok', [{ label: '节', value: section }], { section, content: value ?? null })
    }
    const from = typeof args.from === 'number' && Number.isFinite(args.from) ? Math.max(0, Math.trunc(args.from)) : 0
    const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.min(60, Math.max(1, Math.trunc(args.limit))) : 30
    const rows = value.slice(from, from + limit)
    const next = from + rows.length < value.length ? from + rows.length : null
    return done(`草稿的「${section}」第 ${from + 1}–${from + rows.length} 条，共 ${value.length} 条`, 'ok', [
      { label: '节', value: section },
      { label: '条数', value: `${rows.length}/${value.length}` },
    ], { section, total: value.length, from, next, content: rows })
  }

  if (action === 'put') {
    const section = str(args.section)
    if (!section) {
      appendLog(dir, 'put', null, null)
      return notFound('scheme_build', 'put 需要 section 和 content')
    }
    if (!SECTION_SET.has(section)) {
      appendLog(dir, 'put', section, null)
      return notFound('scheme_build', `section 只能是：${SECTION_NAMES.join('、')}`)
    }
    if (args.content === undefined) {
      appendLog(dir, 'put', section, null)
      return notFound('scheme_build', 'put 需要 section 和 content')
    }
    const parsed = parseContent(args.content)
    if ('error' in parsed) {
      appendLog(dir, 'put', section, null)
      return notFound('scheme_build', parsed.error)
    }
    const mode = str(args.mode) || 'replace'
    if (mode !== 'replace' && mode !== 'merge') {
      appendLog(dir, 'put', section, null)
      return notFound('scheme_build', 'mode 只能是 replace 或 merge')
    }
    if (mode === 'merge' && !ARRAY_SET.has(section)) {
      appendLog(dir, 'put', section, null)
      return notFound('scheme_build', `只有数组节可以用 merge：${ARRAY_SECTIONS.join('、')}`)
    }
    if (ARRAY_SET.has(section) && !Array.isArray(parsed.value)) {
      appendLog(dir, 'put', section, null)
      return notFound('scheme_build', `section「${section}」的内容必须是数组`)
    }
    if (OBJECT_SET.has(section) && !isRecord(parsed.value)) {
      appendLog(dir, 'put', section, null)
      return notFound('scheme_build', `section「${section}」的内容必须是对象`)
    }
    if (mode === 'merge') {
      const current = Array.isArray(spec[section]) ? spec[section] as unknown[] : []
      spec[section] = mergeById(current, parsed.value as unknown[])
    } else {
      spec[section] = parsed.value
    }
    writeJson(file, spec)
    let errors: CheckError[]
    try {
      errors = (await loadEngine(repoRoot)).checkSpec(spec, source.tree, { sections: [section] })
    } catch (error) {
      appendLog(dir, 'put', section, null)
      return notFound('scheme_build', `核对失败：${error instanceof Error ? error.message : String(error)}`, { saved: true, section })
    }
    const count = sectionCount(section, spec[section])
    appendLog(dir, 'put', section, errors.length)
    return done(`已保存 ${section}，${errors.length} 条错误`, errors.length ? 'warning' : 'ok', [
      { label: '节', value: section },
      { label: '条数', value: String(count) },
      { label: '错误', value: String(errors.length) },
    ], { saved: true, section, count, errors: errors.slice(0, ERROR_LIMIT), errorCount: errors.length })
  }

  let full: FullCheck
  try {
    full = await fullCheck(repoRoot, spec, source.tree)
  } catch (error) {
    appendLog(dir, action, null, null)
    return notFound('scheme_build', `核对失败：${error instanceof Error ? error.message : String(error)}`)
  }

  if (action === 'check') {
    appendLog(dir, 'check', null, full.errorCount)
    return done(`全量核对 ${full.errorCount} 条错误`, full.errorCount ? 'warning' : 'ok', [
      { label: '错误', value: String(full.errorCount) },
      { label: '用例', value: `${full.cases.pass} 过 / ${full.cases.fail} 失败` },
    ], {
      errors: full.errors,
      errorCount: full.errorCount,
      byCheck: full.byCheck,
      run: full.run,
      cases: full.cases,
    })
  }

  const report = buildReport(city, period, spec, full)
  if (action === 'report') {
    appendLog(dir, 'report', null, full.errorCount)
    return {
      value: { ...report, provisional: false, decisionKeys: [] },
      meta: { kind: 'dsa/build', ...report } as unknown as ToolOutcome['meta'],
    }
  }

  if (full.errorCount > 0) {
    appendLog(dir, 'submit', null, full.errorCount)
    return done(`核对还有 ${full.errorCount} 条错误，没有请求审批`, 'warning', [
      { label: '错误', value: String(full.errorCount) },
    ], {
      submitted: false,
      ready: false,
      errorCount: full.errorCount,
      byCheck: full.byCheck,
      errors: full.errors.slice(0, ERROR_LIMIT),
    })
  }

  const paths = libraryPaths(period, city)
  const targets = [
    { rel: paths.assessment, abs: join(repoRoot, paths.assessment) },
    { rel: paths.tree, abs: join(repoRoot, paths.tree) },
  ]
  const existing = targets.filter(target => existsSync(target.abs)).map(target => target.rel)
  if (existing.length > 0 && args.overwrite !== true) {
    appendLog(dir, 'submit', null, 0)
    return notFound('scheme_build', `已有文件，拒绝覆盖：${existing.join('、')}。要覆盖请传 overwrite: true`)
  }

  const nodes = lengthOf(spec.nodes)
  const issues = lengthOf(spec.validationIssues)
  const request: BuildApproval = {
    city, period, nodes, issues, path: paths.assessment,
    reason: approvalReason(city, period, nodes, issues, paths.assessment),
  }
  const evidence = await approve(request)
  if (!evidence) {
    appendLog(dir, 'submit', null, 0)
    return done('没有得到审批，没有写入', 'warning', [
      { label: '路径', value: paths.assessment },
    ], { submitted: false, approved: false })
  }
  placeFile(file, join(repoRoot, paths.assessment))
  placeFile(source.file, join(repoRoot, paths.tree))
  appendLog(dir, 'submit', null, 0)
  return done(`已写入 ${paths.assessment}`, 'ok', [
    { label: '路径', value: paths.assessment },
    { label: '节点', value: String(nodes) },
    { label: '疑点', value: String(issues) },
  ], { written: paths.assessment, tree: paths.tree, approval: evidence })
}
