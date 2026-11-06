// assessment_run: read one city's assessment and bindings, build the spec input, run it, and archive the result.
// The summary names roles and node names only. No scheme content is hardcoded here.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { SpecInputReport } from '@dsa/datasource'
import { notFound, step, str, type Args, type ToolOutcome } from './handlers.ts'
import { NO_BINDINGS, NO_SOURCE, NOT_SUBMITTED, assessmentPath, bindingsPath, readAssessment, type ConnectedSource } from './scheme-fields.ts'
import { loadSpecSdk, type SpecRunShape } from './spec-sdk.ts'
import { sourceNote } from './warehouse.ts'

const MISSING_LIMIT = 30
const UNMATCHED_LIMIT = 20
const REASON_LIMIT = 10
const BLOCKER_LIMIT = 15

interface RunTrace {
  node: string
  name?: string
  entity: string
  date: string | null
  value: unknown
  missing: { kind?: string; detail?: string } | null
}

interface RunResult {
  values?: Record<string, Record<string, unknown>>
  all?: Record<string, unknown>
  excluded?: Array<{ id: string; reason: string }>
  traces?: RunTrace[]
}

interface NodeInfo { id: string; name: string; over: string }

interface Column {
  name: string
  id: string
  node?: NodeInfo
  /** total, grade and money. An error here fails the object. An item column does not. */
  outcome: boolean
}

type Cell = unknown | { error: string }

let runSpecCache: ((spec: unknown, input: unknown) => RunResult) | null = null

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function segmentOk(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !name.includes('..') && !name.includes('/') && !name.includes('\\') && !name.includes('\0')
}

function pageOf(args: Args): { from: number; limit: number } {
  const from = typeof args.from === 'number' && Number.isFinite(args.from) ? Math.trunc(args.from) : 0
  const raw = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.trunc(args.limit) : 30
  return { from: Math.max(0, from), limit: Math.min(200, Math.max(1, raw)) }
}

/** Latest library period that already has this city's assessment. */
export function latestAssessmentPeriod(repoRoot: string, city: string): string | null {
  const root = join(repoRoot, 'data', 'library')
  if (!existsSync(root)) return null
  const periods = readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && segmentOk(entry.name))
    .map(entry => entry.name)
    .filter(period => existsSync(join(repoRoot, assessmentPath(period, city))))
    .sort((a, b) => a.localeCompare(b, 'en'))
  return periods.at(-1) ?? null
}

async function loadRunSpec(repoRoot: string): Promise<(spec: unknown, input: unknown) => RunResult> {
  if (runSpecCache) return runSpecCache
  const here = dirname(fileURLToPath(import.meta.url))
  const files = [join(here, '../../engine/src/spec/run.ts'), join(repoRoot, 'engine/src/spec/run.ts')]
  const errors: string[] = []
  for (const file of files) {
    if (!existsSync(file)) continue
    try {
      const mod = await import(pathToFileURL(file).href) as { runSpec?: (spec: unknown, input: unknown) => RunResult }
      if (typeof mod.runSpec !== 'function') throw new Error('runSpec 没有导出')
      runSpecCache = mod.runSpec
      return mod.runSpec
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error))
    }
  }
  throw new Error(`找不到 runSpec${errors.length ? `（${errors.join('；')}）` : ''}`)
}

function nodesOf(spec: Record<string, unknown>): Map<string, NodeInfo> {
  const out = new Map<string, NodeInfo>()
  const nodes = Array.isArray(spec.nodes) ? spec.nodes : []
  for (const node of nodes) {
    if (!isRecord(node) || typeof node.id !== 'string' || !node.id) continue
    const name = typeof node.name === 'string' && node.name ? node.name : node.id
    const over = typeof node.over === 'string' ? node.over : 'entity'
    out.set(node.id, { id: node.id, name, over })
  }
  return out
}

function columnName(used: Set<string>, node: NodeInfo | undefined, id: string): string {
  const base = node?.name || id
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  const alt = `${base}（${id}）`
  used.add(alt)
  return alt
}

function reasonOf(missing: { kind?: string; detail?: string } | null | undefined): string {
  if (!missing) return '没有值'
  if (typeof missing.detail === 'string' && missing.detail) return missing.detail
  if (typeof missing.kind === 'string' && missing.kind) return missing.kind
  return '没有值'
}

function cellOf(result: RunResult, objectId: string, node: NodeInfo | undefined, nodeId: string): Cell {
  if (node?.over === 'all') {
    const trace = (result.traces ?? []).find(item => item.node === nodeId && item.entity === '*')
    if (trace?.missing) return { error: reasonOf(trace.missing) }
    const value = result.all?.[nodeId]
    if (value === undefined || value === null) return { error: '没有值' }
    return value
  }
  const trace = (result.traces ?? []).find(item => item.node === nodeId && item.entity === objectId && item.date == null)
  if (trace?.missing) return { error: reasonOf(trace.missing) }
  const value = result.values?.[objectId]?.[nodeId]
  if (value === undefined || value === null) return { error: '没有值' }
  return value
}

function isErrorCell(value: Cell): value is { error: string } {
  return isRecord(value) && typeof value.error === 'string'
}

/** “缺度量 X” / “缺参数 X” / “缺事实 X” collapse to X. Any other reason stays as written. */
function blockerKey(error: string): string {
  const match = /^缺(?:度量|参数|事实) (.+)$/.exec(error)
  const id = match?.[1]?.trim()
  return id ? id : error
}

function summarizeBlockers(rows: Array<{ id: string; values: Record<string, Cell> }>): Array<{ reason: string; cells: number; objects: number }> {
  const map = new Map<string, { cells: number; objects: Set<string> }>()
  for (const row of rows) {
    for (const cell of Object.values(row.values)) {
      if (!isErrorCell(cell)) continue
      const reason = blockerKey(cell.error)
      let acc = map.get(reason)
      if (!acc) {
        acc = { cells: 0, objects: new Set() }
        map.set(reason, acc)
      }
      acc.cells += 1
      acc.objects.add(row.id)
    }
  }
  return [...map.entries()]
    .map(([reason, acc]) => ({ reason, cells: acc.cells, objects: acc.objects.size }))
    .sort((a, b) => b.objects - a.objects || b.cells - a.cells || a.reason.localeCompare(b.reason, 'zh'))
    .slice(0, BLOCKER_LIMIT)
}

/** Copy the spec and point `scheme.range` at the shifted trial range. The executor keeps reading `scheme.range`. */
function specWithRange(spec: Record<string, unknown>, range: { from: string; to: string }): Record<string, unknown> {
  const copy = structuredClone(spec)
  if (!isRecord(copy.scheme)) return spec
  copy.scheme.range = range
  return copy
}

function readBindings(repoRoot: string, period: string, city: string): { bindings: Record<string, unknown> } | { error: string } {
  const file = join(repoRoot, bindingsPath(period, city))
  if (!existsSync(file)) return { error: NO_BINDINGS }
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!isRecord(parsed)) return { error: '绑定表不是对象' }
    return { bindings: parsed }
  } catch (error) {
    return { error: `绑定表无法读取：${error instanceof Error ? error.message : String(error)}` }
  }
}

function summarizeMissing(report: SpecInputReport): Array<{ id: string; objects: number }> {
  const byId = new Map<string, Set<string>>()
  for (const gap of report.missing) {
    if (gap.reason === 'unmatched') continue
    const set = byId.get(gap.id) ?? new Set<string>()
    set.add(gap.object ?? '')
    byId.set(gap.id, set)
  }
  return [...byId.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'zh'))
    .slice(0, MISSING_LIMIT)
    .map(([id, set]) => ({ id, objects: set.size }))
}

function saveRun(stateDir: string, period: string, city: string, report: SpecInputReport, result: RunResult, dataPeriod?: string): string {
  const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`
  const name = dataPeriod ? `trial-${dataPeriod}-${stamp}.json` : `${stamp}.json`
  const rel = join('spec-runs', period, city, name)
  const file = join(stateDir, rel)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ report, result })}\n`)
  return rel
}

/**
 * Run one submitted assessment against the current data source.
 * @param lookup - the connected source. Null means nothing is connected.
 */
export async function assessmentRun(
  repoRoot: string,
  stateDir: string,
  args: Args,
  lookup: () => Promise<{ warehouse: ConnectedSource | null; error?: string }>,
): Promise<ToolOutcome> {
  const city = str(args.city)
  if (!city) return notFound('assessment_run', '缺少城市名 city')
  if (!segmentOk(city)) return notFound('assessment_run', '城市名不合法')
  const periodArg = str(args.period)
  if (periodArg && !segmentOk(periodArg)) return notFound('assessment_run', '期间不合法')
  const dataPeriodArg = str(args.dataPeriod)
  if (dataPeriodArg && !/^\d{4}-(0[1-9]|1[0-2])$/.test(dataPeriodArg)) return notFound('assessment_run', 'dataPeriod 要写 YYYY-MM')
  const period = periodArg || latestAssessmentPeriod(repoRoot, city)
  if (!period) return notFound('assessment_run', NOT_SUBMITTED)
  const loaded = readAssessment(repoRoot, period, city)
  if ('error' in loaded) return notFound('assessment_run', loaded.error)
  const bindings = readBindings(repoRoot, period, city)
  if ('error' in bindings) return notFound('assessment_run', bindings.error)
  const looked = await lookup()
  if (!looked.warehouse) return notFound('assessment_run', looked.error || NO_SOURCE)

  let built: { input: SpecRunShape; report: SpecInputReport; rangeOverride?: { from: string; to: string } }
  try {
    const sdk = await loadSpecSdk(repoRoot)
    built = await sdk.buildSpecInput({
      ds: looked.warehouse.ds,
      mappings: looked.warehouse.mappings,
      spec: loaded.spec,
      bindings: bindings.bindings,
      period,
      ...(dataPeriodArg ? { dataPeriod: dataPeriodArg } : {}),
    })
  } catch (error) {
    return notFound('assessment_run', error instanceof Error ? error.message : String(error))
  }
  let result: RunResult
  try {
    const runSpec = await loadRunSpec(repoRoot)
    const specForRun = built.rangeOverride ? specWithRange(loaded.spec, built.rangeOverride) : loaded.spec
    result = runSpec(specForRun, built.input)
  } catch (error) {
    return notFound('assessment_run', error instanceof Error ? error.message : String(error))
  }

  const roles = isRecord(loaded.spec.roles) ? loaded.spec.roles : {}
  const nodes = nodesOf(loaded.spec)
  const used = new Set<string>()
  const columns: Column[] = []
  const add = (id: unknown, outcome: boolean): void => {
    if (typeof id !== 'string' || !id) return
    if (columns.some(column => column.id === id)) return
    const node = nodes.get(id)
    columns.push({ name: columnName(used, node, id), id, ...(node ? { node } : {}), outcome })
  }
  add(roles.total, true)
  add(roles.grade, true)
  if (Array.isArray(roles.money)) {
    for (const item of roles.money) {
      if (isRecord(item)) add(item.node, true)
    }
  }
  if (Array.isArray(roles.items)) {
    for (const item of roles.items) {
      if (isRecord(item)) add(item.score, false)
    }
  }
  const groupBy = typeof roles.groupBy === 'string' && roles.groupBy ? roles.groupBy : ''
  const grade = typeof roles.grade === 'string' && roles.grade ? columns.find(column => column.id === roles.grade) : undefined

  const allRows = built.input.objects.map(object => {
    const values: Record<string, Cell> = {}
    for (const column of columns) values[column.name] = cellOf(result, object.id, column.node, column.id)
    const row: Record<string, unknown> = {
      id: object.id,
      name: typeof object.name === 'string' && object.name ? object.name : object.id,
      values,
    }
    if (groupBy) {
      const group = object.attributes?.[groupBy]
      row['分组'] = typeof group === 'string' || typeof group === 'number' ? group : null
    }
    return row
  })

  const distribution: Record<string, number> = {}
  const reasonCounts = new Map<string, number>()
  let failedObjects = 0
  for (const row of allRows) {
    const values = row.values as Record<string, Cell>
    let reason = ''
    for (const column of columns) {
      if (!column.outcome) continue
      const cell = values[column.name]
      if (isErrorCell(cell)) {
        reason = cell.error
        break
      }
    }
    if (reason) {
      failedObjects += 1
      reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1)
    }
    if (grade && !isErrorCell(values[grade.name])) {
      const key = String(values[grade.name])
      distribution[key] = (distribution[key] ?? 0) + 1
    }
  }
  const reasons = [...reasonCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
    .slice(0, REASON_LIMIT)
    .map(([reason, objects]) => ({ reason, objects }))

  const blockers = summarizeBlockers(allRows.map(row => ({
    id: String(row.id),
    values: row.values as Record<string, Cell>,
  })))
  const page = pageOf(args)
  const rows = allRows.slice(page.from, page.from + page.limit)
  const next = page.from + rows.length < allRows.length ? page.from + rows.length : null
  const saved = dataPeriodArg
    ? saveRun(stateDir, period, city, built.report, result, dataPeriodArg)
    : saveRun(stateDir, period, city, built.report, result)
  const note = sourceNote(looked.warehouse.label, looked.warehouse.synthetic)
  const summary = `${city} ${period}：${allRows.length} 个对象`
  const conclusion = dataPeriodArg ? `试算：${period}口径、${dataPeriodArg}数据。${summary}` : summary
  const value: Record<string, unknown> = {
    city,
    period,
    note,
    columns: columns.map(column => column.name),
    rows,
    total: allRows.length,
    from: page.from,
    limit: page.limit,
    next,
    data: {
      objects: built.report.objects,
      unbound: built.report.unbound,
      missing: summarizeMissing(built.report),
      unmatchedValues: built.report.unmatchedValues.slice(0, UNMATCHED_LIMIT),
      queries: built.report.queries,
      elapsedMs: built.report.elapsedMs,
    },
    failed: { objects: failedObjects, reasons },
    blockers,
    conclusion,
    saved,
  }
  if (dataPeriodArg) value.trial = { period, dataPeriod: dataPeriodArg }
  if (grade) value.distribution = distribution
  const facts = [
    { label: '城市', value: city },
    { label: '期间', value: period },
    { label: '对象', value: String(allRows.length) },
    { label: '来源', value: note },
  ]
  if (dataPeriodArg) facts.push({ label: '数据月份', value: dataPeriodArg })
  return {
    value: { ...value, provisional: false, decisionKeys: [] },
    meta: step('assessment_run', conclusion, looked.warehouse.synthetic ? 'assumption' : 'ok', facts),
  }
}
