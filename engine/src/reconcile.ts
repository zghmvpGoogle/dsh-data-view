// Reconciliation: compare the engine's station results with the official settlement, station by station, and attribute
// every difference to one of four causes using the run's traces. Pure functions: no files, no dsh dependencies.
//
// Official file (CSV or JSON, columns in Chinese or English, see data/official/README.md):
//   站点ID | 总分 | 评级 | 奖金 | 扣罚   (+ optional 站点名称)
// A column that is absent is not compared; a present column left blank means "the official result has no value"
// (blank bonus / penalty count as 0).
//
// Attribution works on the first differing field in pipeline order (total, then grade, then payout; later fields
// differ as a consequence) and looks at the traces of that stage only:
//   数据批次  the station exists on one side only
//   映射      a measure under the total is missing, or rests on an unmapped / unverified field mapping
//   规则      decision keys (代确认决策 / 引擎解读) and rule objects the stage relies on
//   覆盖      overrides applied to the station in that stage; a counterfactual re-run without the override either
//            reproduces the official value (confirmed) or rules it out
// Evidence has a strength (3 confirmed, 2 specific, 1 general, 0 background). The primary cause is the strongest;
// ties between causes are ambiguous, the most upstream is named and every candidate is listed.

import type { CityResult } from './types.ts'
import type { ExplainNode } from './trace.ts'
import { explain } from './trace.ts'

export type Cause = '映射' | '规则' | '覆盖' | '数据批次'
export type Field = 'total' | 'grade' | 'bonus' | 'penalty'

/** Pipeline order: the earliest cause is the most upstream. */
export const CAUSES: readonly Cause[] = ['数据批次', '映射', '规则', '覆盖']
const FIELDS: readonly Field[] = ['total', 'grade', 'bonus', 'penalty']
export const FIELD_LABEL: Record<Field, string> = { total: '总分', grade: '评级', bonus: '奖金', penalty: '扣罚' }

/** One station of the official settlement; a field that is `undefined` was not in the file. */
export interface OfficialRow { station: string; name?: string; total?: number | null; grade?: string | null; bonus?: number | null; penalty?: number | null }

export interface OfficialFile {
  rows: OfficialRow[]
  /** The result columns the file has; only these are compared. */
  fields: Field[]
  warnings: string[]
}

// --- parsing -----------------------------------------------------------------------------------------------------

const normKey = (s: string): string => s.replace(/^﻿/, '').replace(/[（(][^）)]*[）)]/g, '').replace(/[\s_\-.]+/g, '').replace(/元$/, '').toLowerCase()

const COLUMNS: Record<string, string[]> = {
  station: ['站点id', '站点编号', '站点编码', '站点代码', '站点', 'station', 'stationid', 'stationcode', 'id', 'code'],
  name: ['站点名称', '站点名', '名称', 'name', 'stationname'],
  total: ['总分', '总得分', '总评分', '考核总分', '得分', 'total', 'totalscore', 'score'],
  grade: ['评级', '等级', '月度评级', '考核等级', 'grade', 'rating', 'level'],
  bonus: ['奖金', '奖励', '奖金金额', '奖励金额', 'bonus', 'reward'],
  penalty: ['扣罚', '罚款', '扣款', '扣罚金额', '处罚', 'penalty', 'fine'],
}

const GRADE_ALIAS: Record<string, string> = {
  excellent: '优秀', good: '良好', qualified: '合格', pass: '合格', worst: '极差', poor: '极差', bad: '极差',
}

/** Split CSV text into rows of cells (quotes, doubled quotes, comma / tab / semicolon, CRLF, BOM). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '')
  const first = src.split(/\r?\n/, 1)[0] ?? ''
  const delimiter = [',', '\t', ';'].map(d => [d, first.split(d).length] as const).sort((a, b) => b[1] - a[1])[0]![0]
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === delimiter) { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some(v => v.trim() !== '')) rows.push(row)
      row = []
    } else cell += c
  }
  row.push(cell)
  if (row.some(v => v.trim() !== '')) rows.push(row)
  return rows
}

function toNumber(raw: unknown, where: string): number | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new Error(`${where}：不是有效数字`)
    return raw
  }
  const s = String(raw).trim().replace(/[,，\s]/g, '').replace(/元$/, '')
  if (s === '' || s === '-' || s === '—' || s === '/') return null
  const n = Number(s)
  if (!Number.isFinite(n)) throw new Error(`${where}：“${String(raw).trim()}”不是数字`)
  return n
}

const toGrade = (raw: unknown): string | null => {
  if (raw === null || raw === undefined) return null
  const s = String(raw).trim()
  return s === '' || s === '-' || s === '—' || s === '/' ? null : GRADE_ALIAS[s.toLowerCase()] ?? s
}

/**
 * Parse an official results file.
 * @param text - file content; JSON when it starts with `[` or `{`, else CSV.
 * @throws when there is no station column, a number is malformed, or a station id repeats.
 */
export function parseOfficial(text: string): OfficialFile {
  const trimmed = text.replace(/^﻿/, '').trim()
  if (!trimmed) throw new Error('官方结果文件是空的')
  let table: Array<Record<string, unknown>>
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const data = JSON.parse(trimmed) as unknown
    const list = Array.isArray(data) ? data : (data as any)?.stations ?? (data as any)?.rows ?? (data as any)?.results
    if (!Array.isArray(list)) throw new Error('JSON 需要是站点数组，或 {"stations": [...]}')
    table = list as Array<Record<string, unknown>>
  } else {
    const grid = parseCsv(trimmed)
    const head = grid[0] ?? []
    table = grid.slice(1).map(cells => Object.fromEntries(head.map((h, i) => [h, cells[i] ?? ''])))
    if (!table.length) throw new Error('官方结果文件只有表头，没有站点行')
    ;(table as any).header = head
  }
  const header: string[] = (table as any).header ?? [...new Set(table.flatMap(r => Object.keys(r)))]
  const column: Partial<Record<keyof typeof COLUMNS, string>> = {}
  for (const key of header) {
    const nk = normKey(key)
    for (const [field, aliases] of Object.entries(COLUMNS)) if (column[field] === undefined && aliases.includes(nk)) column[field] = key
  }
  if (column.station === undefined) throw new Error(`找不到站点列：表头需要有“站点ID”（或 站点编号 / station_id 等），现有列：${header.join('、')}`)
  const fields = FIELDS.filter(f => column[f] !== undefined)
  if (!fields.length) throw new Error('没有任何可比对的结果列：至少需要 总分 / 评级 / 奖金 / 扣罚 之一')
  const known = new Set(Object.values(column))
  const warnings: string[] = []
  const unknown = header.filter(h => !known.has(h))
  if (unknown.length) warnings.push(`忽略了不认识的列：${unknown.join('、')}`)

  const rows: OfficialRow[] = []
  const seen = new Set<string>()
  table.forEach((record, index) => {
    const line = index + 2
    const id = String(record[column.station!] ?? '').trim()
    if (!id) { warnings.push(`第 ${line} 行没有站点 ID，已跳过`); return }
    if (seen.has(id)) throw new Error(`站点 ${id} 在官方结果里出现了不止一次（第 ${line} 行）`)
    seen.add(id)
    const row: OfficialRow = { station: id }
    if (column.name !== undefined) { const n = String(record[column.name] ?? '').trim(); if (n) row.name = n }
    if (column.total !== undefined) row.total = toNumber(record[column.total], `第 ${line} 行（${id}）的总分`)
    if (column.grade !== undefined) row.grade = toGrade(record[column.grade])
    if (column.bonus !== undefined) row.bonus = toNumber(record[column.bonus], `第 ${line} 行（${id}）的奖金`) ?? 0
    if (column.penalty !== undefined) {
      const p = toNumber(record[column.penalty], `第 ${line} 行（${id}）的扣罚`)
      row.penalty = p === null ? 0 : Math.abs(p)
    }
    rows.push(row)
  })
  return { rows, fields, warnings }
}

// --- comparison --------------------------------------------------------------------------------------------------

export interface FieldDiff { field: Field; label: string; engine: number | string | null; official: number | string | null; delta: number | null }

export interface Candidate {
  cause: Cause
  /** Decision keys, override ids or measure ids behind the candidate. */
  keys: string[]
  label: string
  /** 3 confirmed by a counterfactual, 2 specific, 1 general, 0 background. */
  strength: number
}

export interface StationDiff {
  station: string
  name: string
  fields: FieldDiff[]
  /** The field the cause was determined for (the earliest differing one in pipeline order); null for a station on one side only. */
  stage: Field | null
  cause: Cause
  /** More than one cause has the strongest evidence: `cause` is the most upstream of them, see `candidates`. */
  ambiguous: boolean
  candidates: Candidate[]
  /** Counterfactuals that were tried and did not reproduce the official value. */
  ruledOut: string[]
  /** Decision keys of the primary cause. */
  decisionKeys: string[]
  /** The engine trace to open for the difference (total, grade or payout trace), when the engine has the station. */
  trace: string | null
  /** Size used to rank the differences. */
  magnitude: number
  note: string
}

export interface ReconcileReport {
  tolerance: number
  fields: Field[]
  /** Stations on either side. */
  stations: number
  /** Stations on both sides. */
  compared: number
  agreed: number
  /** agreed / stations. */
  rate: number
  passed: boolean
  byCause: Record<Cause, number>
  ambiguous: number
  byField: Record<Field, number>
  diffs: StationDiff[]
  warnings: string[]
}

export interface ReconcileInput {
  result: CityResult
  official: OfficialFile
  /** Station names by id. */
  names?: Record<string, string>
  /** Fields to compare; default the columns of the official file. */
  fields?: Field[]
  tolerance?: number
  /** Acceptance line for `passed`; default 0.995. */
  threshold?: number
  /** Status of a measure's field mapping; without it mapping evidence is limited to missing values. */
  mappingOf?: (measureId: string) => 'verified' | 'mapped' | 'unmapped'
  /** Re-run the city without one override; used as a counterfactual for 覆盖. Null when it cannot be re-run. */
  probe?: (overrideId: string) => CityResult | null
  /** Display names of overrides, for labels. */
  overrideNames?: Record<string, string>
}

interface Side { total: number | null; grade: string | null; bonus: number; penalty: number; scoreTrace: string; gradeTrace: string; payoutTrace: string; region: string | null }

const EPS = 1e-9
const round = (v: number, d = 4): number => Math.round(v * 10 ** d) / 10 ** d

function engineSides(result: CityResult): Map<string, Side> {
  const sides = new Map<string, Side>()
  const grades = new Map(result.grades.map(g => [g.station, g]))
  const payouts = new Map(result.payout.stations.map(p => [p.station, p]))
  for (const s of result.scores) {
    const g = grades.get(s.station), p = payouts.get(s.station)
    sides.set(s.station, {
      total: typeof s.total.value === 'number' ? s.total.value : null, grade: g?.grade ?? null,
      bonus: p?.bonus ?? 0, penalty: p?.penalty ?? 0,
      scoreTrace: s.trace ?? s.total.trace, gradeTrace: g?.trace ?? '', payoutTrace: p?.trace ?? '', region: g?.region ?? null,
    })
  }
  return sides
}

function diffFields(side: Side, row: OfficialRow, fields: readonly Field[], tolerance: number): FieldDiff[] {
  const out: FieldDiff[] = []
  for (const field of fields) {
    const official = row[field]
    if (official === undefined) continue
    const engine = side[field]
    let differs: boolean, delta: number | null = null
    if (field === 'grade') differs = (engine ?? null) !== (official ?? null)
    else if (engine === null || official === null) differs = engine !== official
    else { delta = round((engine as number) - (official as number)); differs = Math.abs((engine as number) - (official as number)) > tolerance + EPS }
    if (differs) out.push({ field, label: FIELD_LABEL[field], engine: typeof engine === 'number' ? round(engine) : engine, official: typeof official === 'number' ? round(official) : (official ?? null), delta })
  }
  return out
}

/** Nodes of the explain tree the stage's evidence is read from. */
function stageNodes(result: CityResult, side: Side, stage: Field): ExplainNode[] {
  const trace = stage === 'total' ? side.scoreTrace : stage === 'grade' ? side.gradeTrace : side.payoutTrace
  const root = trace ? explain(result.traces, trace) : null
  if (!root) return []
  const all: ExplainNode[] = []
  const walk = (n: ExplainNode, depth: number): void => {
    all.push(n)
    for (const child of n.children) {
      // Grade and payout stage: the score subtree is upstream and was already compared, keep the stage's own nodes.
      if (stage !== 'total' && ['score', 'metric', 'measure', 'total'].includes(child.kind)) continue
      walk(child, depth + 1)
    }
  }
  walk(root, 0)
  return all
}

function agrees(side: Side | undefined, row: OfficialRow, fields: readonly Field[], tolerance: number, only: readonly FieldDiff[]): boolean {
  if (!side) return false
  return only.every(d => {
    const v = side[d.field]
    const official = row[d.field]
    if (d.field === 'grade') return (v ?? null) === (official ?? null)
    if (v === null || official === null || official === undefined) return v === (official ?? null)
    return Math.abs((v as number) - official) <= tolerance + EPS
  }) && fields.length > 0
}

const stageObject = (stage: Field): string => (stage === 'total' ? 'aggregation_total' : stage === 'grade' ? '评级规则' : '奖惩规则')

/** Reconcile a run with the official results. */
export function reconcile(input: ReconcileInput): ReconcileReport {
  const { result, official } = input
  const tolerance = input.tolerance ?? 0.01
  const fields = input.fields ?? official.fields
  const names = input.names ?? {}
  const sides = engineSides(result)
  const excluded = new Map((result.excluded ?? []).map(e => [e.station, e]))
  const officialBy = new Map(official.rows.map(r => [r.station, r]))
  const ids = [...new Set([...sides.keys(), ...officialBy.keys(), ...excluded.keys()])]
  const warnings = [...official.warnings]
  const nameOf = (id: string): string => names[id] ?? officialBy.get(id)?.name ?? id
  const overrideLabel = (id: string): string => input.overrideNames?.[id] ?? id
  const probeCache = new Map<string, CityResult | null>()
  const probeOf = (id: string): CityResult | null => {
    if (!input.probe) return null
    if (!probeCache.has(id)) { let r: CityResult | null = null; try { r = input.probe(id) } catch { r = null } probeCache.set(id, r) }
    return probeCache.get(id)!
  }

  const diffs: StationDiff[] = []
  let agreed = 0, compared = 0

  const oneSided = (station: string, cause: Cause, label: string, note: string, side: Side | undefined, extra: Candidate[] = []): StationDiff => ({
    station, name: nameOf(station), fields: [], stage: null, cause, ambiguous: false,
    candidates: [{ cause, keys: [], label, strength: 3 }, ...extra], ruledOut: [], decisionKeys: [],
    trace: side?.scoreTrace ?? null, magnitude: Math.abs(side?.total ?? 0), note,
  })

  // Pass 1: stations on both sides whose total differs (the others may be consequences of these).
  const both: Array<{ id: string; side: Side; row: OfficialRow; diffs: FieldDiff[] }> = []
  for (const id of ids) {
    const side = sides.get(id), row = officialBy.get(id)
    if (side && row) {
      compared++
      const d = diffFields(side, row, fields, tolerance)
      if (!d.length) { agreed++; continue }
      both.push({ id, side, row, diffs: d })
    } else if (!side && row) {
      const ex = excluded.get(id)
      diffs.push(oneSided(id, ex ? '覆盖' : '数据批次',
        ex ? `引擎按覆盖规则 ${overrideLabel(ex.override)} 把该站点排除在外，官方结果里有它` : '官方结果里有这个站点，引擎输入里没有',
        ex ? `引擎排除：${ex.reason}` : '官方有、引擎没有：检查站点名单 / 数据批次 / 截止日期',
        undefined, ex ? [{ cause: '数据批次', keys: [], label: '官方的站点名单与引擎输入不同', strength: 1 }] : []))
    } else if (side && !row) {
      diffs.push(oneSided(id, '数据批次', '引擎有这个站点，官方结果里没有', '引擎有、官方没有：检查站点名单 / 停用站点 / 数据批次', side))
    } else if (excluded.has(id) && !row) {
      // excluded on the engine side and absent from the official file: agreement
    }
  }

  const diagnose = (entry: typeof both[number], cascade: Candidate[]): StationDiff => {
    const { id, side, row, diffs: fieldDiffs } = entry
    const stage = FIELDS.find(f => fieldDiffs.some(d => d.field === f))!
    const nodes = stageNodes(result, side, stage)
    const evidence: Candidate[] = []
    const ruledOut: string[] = []
    const stageDiffs = fieldDiffs.filter(d => d.field === stage)
    const station = result.scores.find(s => s.station === id)

    // 映射: values that could not be computed, and fields whose mapping nobody verified.
    if (stage === 'total') {
      // Items that are assessed but could not be scored because a value is missing (an item that is not assessed is not a data gap).
      const gaps = (station?.items ?? []).filter(i => i.assessed && i.score.value === null && (i.score.missing ?? i.metric.missing))
      if (gaps.length) {
        const details = [...new Set(gaps.map(i => (i.score.missing ?? i.metric.missing)!.detail))]
        evidence.push({ cause: '映射', keys: gaps.map(i => i.rule), label: `${gaps.length} 个考核项缺值算不出：${details.slice(0, 2).join('；')}`, strength: 2 })
      }
      if (input.mappingOf) {
        const measures = [...new Set(nodes.filter(n => n.kind === 'measure').map(n => n.object))]
        const bad = measures.filter(m => input.mappingOf!(m) !== 'verified')
        if (bad.length) evidence.push({ cause: '映射', keys: bad, label: `${bad.length} 个度量的字段映射未验证 / 未映射`, strength: 0 })
      }
    }

    // 规则: decision keys and the rule object of the stage.
    const keys = [...new Set(nodes.flatMap(n => n.decisionKeys))].sort()
    evidence.push({ cause: '规则', keys, label: keys.length ? `该环节依赖 ${keys.length} 条代确认决策 / 引擎解读，规则对象 ${stageObject(stage)}` : `规则对象 ${stageObject(stage)}`, strength: 1 })

    // 覆盖: overrides applied to the station in this stage, tried one by one.
    const applied = new Set(nodes.flatMap(n => n.overrides))
    if (stage === 'total') for (const o of station?.appliedOverrides ?? []) applied.add(o)
    const wantedSide = (alt: CityResult): Side | undefined => engineSides(alt).get(id)
    for (const overrideId of [...applied].sort()) {
      const alt = probeOf(overrideId)
      if (alt) {
        const altSide = wantedSide(alt)
        if (agrees(altSide, row, fields, tolerance, fieldDiffs)) evidence.push({ cause: '覆盖', keys: [overrideId], label: `去掉覆盖规则 ${overrideLabel(overrideId)} 后与官方一致`, strength: 3 })
        else ruledOut.push(`${overrideLabel(overrideId)}（去掉后仍不一致）`)
      } else evidence.push({ cause: '覆盖', keys: [overrideId], label: `命中覆盖规则 ${overrideLabel(overrideId)}，无法反事实验证`, strength: 1 })
    }
    const skippedHere = (station?.skipped ?? []).map(s => s.object)
    if (skippedHere.length) evidence.push({ cause: '覆盖', keys: [...new Set(skippedHere)], label: `${new Set(skippedHere).size} 条覆盖规则没有执行（官方可能执行了）`, strength: 0 })

    evidence.push(...cascade)

    // Merge to candidates, strongest first, then upstream order.
    const candidates = evidence.sort((a, b) => b.strength - a.strength || CAUSES.indexOf(a.cause) - CAUSES.indexOf(b.cause))
    const top = candidates[0]!
    const tied = [...new Set(candidates.filter(c => c.strength === top.strength).map(c => c.cause))]
    const cause = tied.sort((a, b) => CAUSES.indexOf(a) - CAUSES.indexOf(b))[0]!
    const ambiguous = tied.length > 1 || top.strength === 0
    const primary = candidates.find(c => c.cause === cause)!
    const trace = (stage === 'total' ? side.scoreTrace : stage === 'grade' ? side.gradeTrace : side.payoutTrace) || null
    const magnitude = Math.max(...fieldDiffs.map(d => (d.field === 'grade' ? 1 : Math.abs(d.delta ?? 100))))
    return {
      station: id, name: nameOf(id), fields: fieldDiffs, stage, cause, ambiguous, candidates, ruledOut,
      decisionKeys: cause === '规则' ? primary.keys : [], trace, magnitude,
      note: `${stageDiffs.map(d => `${d.label} 引擎 ${d.engine ?? '—'} / 官方 ${d.official ?? '—'}`).join('；')}${fieldDiffs.length > stageDiffs.length ? `；另有 ${fieldDiffs.length - stageDiffs.length} 项随之不同` : ''}`,
    }
  }

  // Total-stage stations first; the others get a cascade candidate pointing at them.
  const totalFirst = both.filter(e => e.diffs.some(d => d.field === 'total'))
  const totalDiagnosed = totalFirst.map(e => diagnose(e, []))
  const rest = both.filter(e => !totalFirst.includes(e))
  const restDiagnosed = rest.map(e => {
    const cascade: Candidate[] = []
    if (totalDiagnosed.length) {
      const regionOf = (id: string): string | null => sides.get(id)?.region ?? null
      const sameRegion = totalDiagnosed.filter(d => regionOf(d.station) !== null && regionOf(d.station) === e.side.region)
      const stage = FIELDS.find(f => e.diffs.some(d => d.field === f))!
      const pool = stage === 'grade' ? sameRegion : totalDiagnosed
      if (pool.length) {
        const causes = [...new Set(pool.map(d => d.cause))].sort((a, b) => CAUSES.indexOf(a) - CAUSES.indexOf(b))
        for (const c of causes) {
          cascade.push({
            cause: c, keys: [...new Set(pool.filter(d => d.cause === c).flatMap(d => d.decisionKeys))],
            label: stage === 'grade'
              ? `同排名区域内 ${pool.map(d => d.name).slice(0, 3).join('、')} 等 ${pool.length} 个站点总分与官方不同，强排名次随之变化`
              : `${pool.length} 个站点总分 / 评级与官方不同，奖金包与分配随之变化`,
            strength: 1,
          })
        }
      }
    }
    return diagnose(e, cascade)
  })
  diffs.push(...totalDiagnosed, ...restDiagnosed)
  diffs.sort((a, b) => b.magnitude - a.magnitude || a.station.localeCompare(b.station))

  const byCause: Record<Cause, number> = { 映射: 0, 规则: 0, 覆盖: 0, 数据批次: 0 }
  const byField: Record<Field, number> = { total: 0, grade: 0, bonus: 0, penalty: 0 }
  for (const d of diffs) { byCause[d.cause]++; for (const f of d.fields) byField[f.field]++ }
  const stations = ids.filter(id => !(excluded.has(id) && !officialBy.has(id))).length
  if (excluded.size) warnings.push(`引擎按覆盖规则排除了 ${excluded.size} 个站点（测试站点），不计入站点数`)
  const rate = stations ? agreed / stations : 1
  return {
    tolerance, fields: [...fields], stations, compared, agreed, rate, passed: rate >= (input.threshold ?? 0.995),
    byCause, ambiguous: diffs.filter(d => d.ambiguous).length, byField, diffs, warnings,
  }
}

/** One-line Chinese summary of a report. */
export function summarizeReport(report: ReconcileReport): string {
  const pct = `${(report.rate * 100).toFixed(2)}%`
  const head = `一致率 ${pct}（${report.agreed} / ${report.stations} 个站点一致，容差 ${report.tolerance}）`
  if (!report.diffs.length) return `${head}，没有差异。`
  const causes = (Object.entries(report.byCause) as Array<[Cause, number]>).filter(([, n]) => n).map(([c, n]) => `${c} ${n}`).join('、')
  return `${head}；${report.diffs.length} 个站点有差异：${causes}${report.ambiguous ? `（其中 ${report.ambiguous} 个归因不唯一，列出了候选）` : ''}。${report.passed ? '达到验收线。' : '未达到 99.5% 的验收线。'}`
}
