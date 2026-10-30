// mapping_propose: rank data-source columns against a library measure and draft a mapping.
// Scoring uses the measure text (name, aliases, unit, filter, source) and the catalog (table, column,
// comment, type). It does not read or write a mapping file. verification.state is always "proposed".
import type { ColumnInfo, DataSource, Scalar } from '@dsa/datasource'
import type { ColumnRef, StepMeta, TableColumn } from '@dsa/fixtures'
import type { LibraryDoc, ObjectKind } from '@dsa/library-host/client'
import type { LibraryStore } from '@dsa/library-host/store'
import { clip, norm, notFound, step, str, type Args, type ToolOutcome } from './handlers.ts'
import { derivedNode, inline, textNode } from './column-lineage.ts'
import { pickEntry } from './run-util.ts'
import { activeWarehouse, type Warehouse } from './warehouse.ts'

const SAMPLE_ROWS = 20
const MAX_MEASURES = 80
const NEXT = '下一步按 /mapping-verify 核对口径条件、抽样核对，再用 mapping_save 试算并保存。候选和草案都是假设，待验证，不能当成已确认。'
const LABEL = '假设，待验证'

export interface MappingHost {
  store: LibraryStore
  proposalService?: { repoRoot: string }
  /** Injected warehouse. `null` forces the "no source" error; omit to read DSA_DATASOURCE. */
  warehouse?: Warehouse | null
}

interface MeasureProfile {
  id: string
  name: string
  aliases: string[]
  unit: string
  aggregation: string
  filter: string
  definition: string
  decisionKeys: string[]
}

export interface CatalogColumn {
  table: string
  name: string
  type: string | null
  comment: string
  numeric: boolean
  grain: 'daily' | 'monthly' | 'none'
  keyColumn: string | null
  dateColumn: string | null
  monthColumn: string | null
  /** The table holds no station id: `keyColumn` is joined to `dimColumn` of `table`, whose `key` is the station id. */
  join?: KeyJoin
}

export interface KeyJoin { table: string; dimColumn: string; key: string }

export interface Candidate {
  table: string
  column: string
  columns: string[]
  score: number
  reasons: string[]
  value: string
  keyColumn: string
  grain: 'daily' | 'monthly' | 'none'
  dateColumn?: string
  monthColumn?: string
  join?: KeyJoin
  /** Name and n-gram points only: a column with none is not a candidate, whatever its type and grain. */
  evidence?: number
}

interface NameHit { score: number; reason: string }

const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`

const NUMERIC = /int|real|num|dec|float|double|bool|bit/i
const KEY_NAMES = ['站点ID', '站点编码', '站点编号', 'station_id', 'station_code', 'shop_id', '门店ID']
const DATE_NAMES = ['日期', 'biz_date', 'stat_date', 'dt', 'date']
const MONTH_NAMES = ['月份', '统计月', 'period', 'month']

function isNumeric(type: string | null): boolean {
  return type != null && NUMERIC.test(type)
}

function pickNamed(columns: readonly { name: string }[], wanted: readonly string[]): string | null {
  const byLower = new Map(columns.map(column => [column.name.toLowerCase(), column.name]))
  for (const name of wanted) {
    const hit = byLower.get(name.toLowerCase())
    if (hit) return hit
  }
  return null
}

function pickKey(columns: readonly { name: string }[]): string | null {
  return pickNamed(columns, KEY_NAMES)
    ?? columns.find(column => /站点/.test(column.name) && /id|编码|编号/i.test(column.name))?.name
    ?? columns.find(column => /station/i.test(column.name) && /id|code/i.test(column.name))?.name
    ?? null
}

/** Normalize a measure or column label for comparison. Not an answer key: synonyms and fillers only. */
export function normalizeLabel(raw: string): string {
  let text = raw.trim().toLowerCase()
  text = text.replace(/2\.1\s*(?:km|公里|千米)/g, '二点一公里')
  text = text.replace(/2\.1/g, '二点一')
  text = text.replace(/km/g, '公里')
  text = text.replace(/及以上/g, '以上')
  text = text.replace(/\s+/g, '')
  text = text.replace(/[，,。；;、：:（）()【】[\]"'“”《》<>·.\-—_/\\]/g, '')
  text = text.replace(/的/g, '')
  text = text.replace(/^整月/, '')
  text = text.replace(/订单/g, '单')
  text = text.replace(/单单/g, '单')
  return text
}

/** Column stem: drop pair/target suffixes and a trailing 量 / 距离米 so 单量 lines up with 订单. */
export function columnStem(name: string): string {
  const stripped = name.replace(/_(分子|分母)$/g, '').replace(/目标$/g, '')
  return normalizeLabel(stripped).replace(/距离米$/g, '距离').replace(/量$/g, '')
}

export function measureStem(name: string): string {
  return normalizeLabel(name).replace(/距离米$/g, '距离').replace(/量$/g, '')
}

function ngrams(text: string, n: number): Set<string> {
  const out = new Set<string>()
  if (!text) return out
  if (text.length < n) {
    out.add(text)
    return out
  }
  for (let i = 0; i <= text.length - n; i++) out.add(text.slice(i, i + n))
  return out
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (!left.size || !right.size) return 0
  let inter = 0
  for (const token of left) if (right.has(token)) inter++
  return inter / (left.size + right.size - inter)
}

function longestCommonSubstring(left: string, right: string): string {
  if (!left || !right) return ''
  let best = ''
  let prev = new Array<number>(right.length + 1).fill(0)
  for (let i = 1; i <= left.length; i++) {
    const cur = new Array<number>(right.length + 1).fill(0)
    for (let j = 1; j <= right.length; j++) {
      if (left[i - 1] !== right[j - 1]) continue
      const len = (prev[j - 1] ?? 0) + 1
      cur[j] = len
      if (len > best.length) best = left.slice(i - len, i)
    }
    prev = cur
  }
  return best
}

function better(hit: NameHit, score: number, reason: string): NameHit {
  return score > hit.score ? { score, reason } : hit
}

function nameScore(measure: MeasureProfile, field: string): NameHit {
  let best: NameHit = { score: 0, reason: '' }
  const fieldNorm = normalizeLabel(field)
  const fieldStem = columnStem(field)
  const labels = [measure.name, ...measure.aliases]
  for (const label of labels) {
    const via = label === measure.name ? '度量名' : '别名'
    const normalized = normalizeLabel(label)
    const stem = measureStem(label)
    if (normalized && normalized === fieldNorm) {
      best = better(best, 1200, `列名与${via}「${label}」一致`)
      continue
    }
    if (stem.length >= 2 && stem === fieldStem) {
      best = better(best, 1000, `规范化后与${via}「${label}」一致（${stem}）`)
      continue
    }
    if (fieldStem.length >= 2 && stem.includes(fieldStem)) {
      best = better(best, 520 + fieldStem.length * 8, `列名「${field}」包含于${via}「${label}」`)
      continue
    }
    if (stem.length >= 2 && fieldStem.includes(stem)) {
      best = better(best, 420 + stem.length * 6, `${via}「${label}」包含于列名「${field}」`)
      continue
    }
    const shared = longestCommonSubstring(stem, fieldStem)
    if (shared.length >= 3) best = better(best, shared.length * 10, `与${via}「${label}」的公共片段「${shared}」`)
  }
  return best
}

function ngramScore(measure: MeasureProfile, field: string): number {
  const right2 = ngrams(normalizeLabel(field), 2)
  const right3 = ngrams(normalizeLabel(field), 3)
  let best = 0
  for (const label of [measure.name, ...measure.aliases]) {
    const left = normalizeLabel(label)
    const score = jaccard(ngrams(left, 2), right2) * 80 + jaccard(ngrams(left, 3), right3) * 40
    if (score > best) best = score
  }
  return Math.round(best)
}

type GrainPrefer = 'daily' | 'monthly' | 'either'

/** Daily flow (orders, passes, distance, duration) versus a monthly snapshot (headcount, efficiency). */
export function preferGrain(measure: MeasureProfile): GrainPrefer {
  const name = measure.name
  if (/目标/.test(name)) return 'monthly'
  if (/人效|拉新|需求人数|骑手数|排班人数|排班骑手/.test(name) && !/出勤|完成单|完单|工单|次数/.test(name)) return 'monthly'
  if (/单量|订单|次数|距离|时长|工单|出勤|完单|单均|取消/.test(name)) return 'daily'
  if (measure.aggregation === 'count') return 'daily'
  if (measure.aggregation === 'avg' && /时长|率/.test(name)) return 'daily'
  return 'either'
}

function grainAdjust(prefer: GrainPrefer, grain: CatalogColumn['grain']): { delta: number; reason: string } {
  if (grain === 'none') return { delta: -80, reason: '表没有日期或月份列，不适合按期间汇总' }
  const which = grain === 'daily' ? '按日表' : '按月表'
  if (prefer === 'either') return { delta: 0, reason: which }
  if (prefer === grain) {
    return { delta: 36, reason: grain === 'daily' ? '按日表，与发生量类度量一致' : '按月表，与人数/时点类度量一致' }
  }
  return { delta: -28, reason: grain === 'daily' ? '按日表，但度量更像月度时点' : '按月表，但度量更像按日发生量' }
}

function isRate(measure: MeasureProfile): boolean {
  return /率$|占比/.test(measure.name) || measure.unit === 'ratio' || measure.unit === 'percent'
}

function wantsRatio(measure: MeasureProfile): boolean {
  return measure.aggregation === 'avg' || /均|时长/.test(measure.name)
}

function isValueColumn(column: CatalogColumn): boolean {
  if (!column.numeric) return false
  if (column.name === column.keyColumn || column.name === column.dateColumn || column.name === column.monthColumn) return false
  // keys and codes (station_sk, city_id, grade_cd) identify rows, they are not amounts
  if (/(^|_)(sk|id|key|cd|code)$/i.test(column.name)) return false
  return !/^(城市ID|城市名称|站点名称|站点难度|新老城|站点类型|排名区域|开站时间|停用时间|评级)$/.test(column.name)
}

function timeOf(column: CatalogColumn, prefer: GrainPrefer): { dateColumn?: string; monthColumn?: string } {
  if (column.dateColumn && column.monthColumn) {
    return prefer === 'monthly' ? { monthColumn: column.monthColumn } : { dateColumn: column.dateColumn }
  }
  if (column.dateColumn) return { dateColumn: column.dateColumn }
  if (column.monthColumn) return { monthColumn: column.monthColumn }
  return {}
}

function valueExpr(columns: readonly string[], ratio: boolean): string {
  const first = columns[0]
  if (!first) return 'sum(0)'
  if (ratio && columns.length >= 2 && columns[1]) {
    return `sum(${quoteIdent(first)}) / nullif(sum(${quoteIdent(columns[1])}), 0)`
  }
  return `sum(${quoteIdent(first)})`
}

function tableBonus(table: string, measure: MeasureProfile): { delta: number; reason: string } {
  const bare = normalizeLabel(table.replace(/^(?:report_|base_)/, ''))
  let best = ''
  for (const label of [measure.name, ...measure.aliases]) {
    const shared = longestCommonSubstring(bare, normalizeLabel(label))
    if (shared.length > best.length) best = shared
  }
  if (best.length < 2) return { delta: 0, reason: '' }
  return { delta: Math.min(48, best.length * 8), reason: `表名与「${best}」重合` }
}

function definitionBonus(measure: MeasureProfile, column: CatalogColumn): { delta: number; reason: string } {
  const stem = columnStem(column.name)
  if (stem.length < 4) return { delta: 0, reason: '' }
  const text = normalizeLabel(measure.definition)
  if (!text.includes(stem) && !text.includes(normalizeLabel(column.name))) return { delta: 0, reason: '' }
  return { delta: 28, reason: '定义或原文提到该列名' }
}

function unitBonus(measure: MeasureProfile, columnName: string): { delta: number; reason: string } {
  if (measure.unit === 'meter' && /米|公里/.test(columnName)) return { delta: 24, reason: '列名带长度单位，与单位米一致' }
  if (measure.unit === 'minute' && /时长|分钟/.test(columnName)) return { delta: 16, reason: '列名带时长，与单位分钟一致' }
  if (measure.unit === 'person' && /人|骑手/.test(columnName)) return { delta: 12, reason: '列名带人，与单位人一致' }
  if (measure.unit === 'order' && /单/.test(columnName)) return { delta: 8, reason: '列名带单，与单位单一致' }
  return { delta: 0, reason: '' }
}

function finishCandidate(
  measure: MeasureProfile,
  column: CatalogColumn,
  columns: string[],
  ratio: boolean,
  base: NameHit,
  extra: string[],
): Candidate {
  const prefer = preferGrain(measure)
  const grain = grainAdjust(prefer, column.grain)
  const table = tableBonus(column.table, measure)
  const defined = definitionBonus(measure, column)
  const unit = unitBonus(measure, column.name)
  const grams = ngramScore(measure, `${column.name} ${column.comment}`)
  let score = base.score + grams + grain.delta + table.delta + defined.delta + unit.delta + (column.numeric ? 18 : 0)
  if (/率$/.test(column.name) && !isRate(measure)) score -= 320
  if (column.name.includes('目标') && !/目标/.test(measure.name) && !measure.aliases.some(alias => alias.includes('目标'))) score -= 420
  if (column.name.endsWith('_分母') && !ratio) score -= 180
  const reasons = [
    base.reason,
    ...extra,
    grams >= 24 ? `二字/三字片段重合 ${grams}` : '',
    column.numeric ? `数值类型 ${column.type ?? ''} 加分` : '',
    grain.reason,
    table.reason,
    defined.reason,
    unit.reason,
    column.comment ? '使用了列注释' : '',
  ].filter(reason => reason.length > 0)
  const time = timeOf(column, prefer)
  const candidate: Candidate = {
    table: column.table,
    column: columns[0] ?? column.name,
    columns: [...columns],
    score: Math.round(score),
    reasons,
    value: valueExpr(columns, ratio),
    keyColumn: column.keyColumn ?? '',
    grain: time.dateColumn ? 'daily' : time.monthColumn ? 'monthly' : column.grain,
    ...time,
    ...(column.join ? { join: column.join } : {}),
    evidence: base.score + grams,
  }
  return candidate
}

/**
 * Rank catalog columns for one measure. At most `limit` candidates.
 * A 分子/分母 pair on an average measure becomes one candidate (the numerator is the value column).
 */
export function rankCandidates(measure: MeasureProfile, columns: readonly CatalogColumn[], limit = 3): Candidate[] {
  const ratioWanted = wantsRatio(measure)
  const consumed = new Set<string>()
  const ranked: Candidate[] = []
  const keyOf = (column: CatalogColumn): string => `${column.table}\0${column.name}`

  if (ratioWanted) {
    for (const column of columns) {
      if (!column.name.endsWith('_分子') || !isValueColumn(column)) continue
      const denName = column.name.replace(/_分子$/, '_分母')
      const den = columns.find(item => item.table === column.table && item.name === denName)
      if (!den) continue
      consumed.add(keyOf(column))
      consumed.add(keyOf(den))
      const named = nameScore(measure, column.name)
      ranked.push(finishCandidate(measure, column, [column.name, den.name], true, named, ['平均类度量，同表有分子/分母，取值用 sum(分子)/sum(分母)']))
    }
  }

  for (const column of columns) {
    if (consumed.has(keyOf(column)) || !isValueColumn(column)) continue
    let named = nameScore(measure, column.name)
    if (column.comment) {
      const viaComment = nameScore(measure, column.comment)
      const weighted = Math.round(viaComment.score * 0.9)
      if (weighted > named.score) named = { score: weighted, reason: viaComment.reason ? `列注释：${viaComment.reason}` : '列注释与度量文字重合' }
    }
    ranked.push(finishCandidate(measure, column, [column.name], false, named, []))
  }

  return ranked
    .filter(item => item.score > 0 && (item.evidence ?? 0) > 0 && item.keyColumn)
    .sort((a, b) => b.score - a.score || b.column.length - a.column.length || a.table.localeCompare(b.table, 'zh') || a.column.localeCompare(b.column, 'zh'))
    .slice(0, limit)
}

interface ParsedCondition { raw: string; polarity: 'exclude' | 'include' | 'note'; subject: string }

function cleanSubject(text: string): string {
  return text.replace(/[（(].*$/, '').replace(/代确认.*$/, '').replace(/见疑点.*$/, '').replace(/以及$/, '').trim()
}

/** Split filter text into 剔除/含 clauses. Clauses that do not match a flag column stay open. */
export function parseConditions(filter: string): ParsedCondition[] {
  const out: ParsedCondition[] = []
  const clauses = filter.split(/[；;。\n]/).map(clause => clause.trim()).filter(clause => clause.length >= 2)
  for (const clause of clauses) {
    const excluded = /(?:剔除|排除|不含|不包括)([^]*)/.exec(clause)
    if (excluded?.[1]) {
      const parts = excluded[1].split(/[、,，]/).map(cleanSubject).filter(part => part.length >= 2)
      if (parts.length) {
        for (const subject of parts) out.push({ raw: `剔除${subject}`, polarity: 'exclude', subject })
        continue
      }
    }
    const included = /^(?:含|包括|仅限|只计)([^（(]{2,24})/.exec(clause)
    if (included?.[1]) {
      const subject = cleanSubject(included[1])
      if (subject.length >= 2) {
        out.push({ raw: clause, polarity: 'include', subject })
        continue
      }
    }
    out.push({ raw: clause, polarity: 'note', subject: '' })
  }
  return out
}

function isFlag(column: CatalogColumn): boolean {
  return /标记|是否|标志|flag|状态/.test(`${column.name} ${column.comment}`) || /bool/i.test(column.type ?? '')
}

function flagSql(column: CatalogColumn, polarity: 'exclude' | 'include'): string {
  const quoted = quoteIdent(column.name)
  if (column.numeric || /int|bool|bit/i.test(column.type ?? '')) {
    return polarity === 'exclude' ? `coalesce(${quoted}, 0) = 0` : `coalesce(${quoted}, 0) <> 0`
  }
  return polarity === 'exclude' ? `(${quoted} is null or ${quoted} in ('否', '0', 'N', 'n'))` : `${quoted} in ('是', '1', 'Y', 'y')`
}

function matchFlag(subject: string, columns: readonly CatalogColumn[], table: string): CatalogColumn | null {
  const flags = columns.filter(isFlag)
  let best: { column: CatalogColumn; score: number } | null = null
  const wanted = normalizeLabel(subject)
  if (wanted.length < 2) return null
  for (const column of flags) {
    const name = normalizeLabel(`${column.name} ${column.comment}`)
    let score = 0
    if (name.includes(wanted) || wanted.includes(normalizeLabel(column.name))) score += 80 + wanted.length
    const shared = longestCommonSubstring(wanted, name)
    if (shared.length >= 2) score += shared.length * 8
    if (column.table === table) score += 20
    if (!best || score > best.score) best = { column, score }
  }
  return best && best.score >= 40 ? best.column : null
}

function applyConditions(filter: string, columns: readonly CatalogColumn[], table: string): { filter?: string; openConditions: string[] } {
  const open: string[] = []
  const sql: string[] = []
  const seen = new Set<string>()
  for (const condition of parseConditions(filter)) {
    if (condition.polarity === 'note' || !condition.subject) {
      if (!seen.has(condition.raw)) {
        seen.add(condition.raw)
        open.push(`${condition.raw}：目录里对不上标记列，请分析师确认`)
      }
      continue
    }
    const flag = matchFlag(condition.subject, columns, table)
    if (!flag) {
      const text = `${condition.raw}：目录里没有对应的标记列，请分析师确认`
      if (!seen.has(text)) {
        seen.add(text)
        open.push(text)
      }
      continue
    }
    if (flag.table !== table) {
      const text = `${condition.raw}：可能对应 ${flag.table}.${flag.name}，草案是单表映射，请确认是否要关联`
      if (!seen.has(text)) {
        seen.add(text)
        open.push(text)
      }
      continue
    }
    sql.push(flagSql(flag, condition.polarity === 'include' ? 'include' : 'exclude'))
  }
  const joined = sql.join(' and ')
  return joined ? { filter: joined, openConditions: open } : { openConditions: open }
}

function relatedNotes(doc: LibraryDoc, table: Record<string, unknown> | null, measure: MeasureProfile): string[] {
  const ids = new Set<string>([measure.id])
  for (const metric of doc.metrics ?? []) {
    const deps: unknown[] = Array.isArray(metric?.dependencies) ? metric.dependencies : []
    if (deps.includes(measure.id)) ids.add(String(metric.id))
  }
  for (const rule of doc.scoringRules ?? []) {
    if (ids.has(String(rule?.metric ?? ''))) ids.add(String(rule.id))
  }
  if (!table) return []
  const items = [...(Array.isArray(table.decisions) ? table.decisions : []), ...(Array.isArray(table.interpretations) ? table.interpretations : [])]
  const notes: string[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const record = item as { key?: unknown; decision?: unknown; patches?: unknown }
    const key = typeof record.key === 'string' ? record.key : ''
    const decision = typeof record.decision === 'string' ? record.decision : ''
    const patches = Array.isArray(record.patches) ? record.patches : []
    const targets = patches.map(patch => (patch && typeof patch === 'object' ? String((patch as { target?: unknown }).target ?? '') : ''))
    const mentionsName = measure.name.length >= 4 && decision.includes(measure.name)
    const mentionsId = targets.some(target => ids.has(target))
    if (!key || (!mentionsName && !mentionsId)) continue
    notes.push(`代确认决策 ${key}：${clip(decision, 80)}`)
    if (notes.length >= 3) break
  }
  return notes
}

function commentsFromDdl(ddl: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const line of ddl.split('\n')) {
    const dashed = /"([^"]+)".*?--\s*(.+)$/.exec(line)
    const blocked = /"([^"]+)"[^/]*\/\*\s*([^*]+)\*\//.exec(line)
    const name = dashed?.[1] ?? blocked?.[1]
    const comment = (dashed?.[2] ?? blocked?.[2] ?? '').trim().replace(/,?\s*$/, '')
    if (name && comment) map.set(name, comment)
  }
  return map
}

async function loadComments(ds: DataSource): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>()
  try {
    const listed = await ds.query('select name, sql as ddl from sqlite_master where type = \'table\'', {}, { maxRows: 500 })
    if (listed.rows.length) {
      for (const row of listed.rows) {
        const name = row.name == null ? '' : String(row.name)
        if (!name) continue
        out.set(name, commentsFromDdl(row.ddl == null ? '' : String(row.ddl)))
      }
      return out
    }
  } catch { /* not sqlite, or the gate refused the catalog table */ }
  try {
    const listed = await ds.query(
      'select c.relname as t, a.attname as name, col_description(a.attrelid, a.attnum) as comment from pg_attribute a join pg_class c on c.oid = a.attrelid where a.attnum > 0 and not a.attisdropped and col_description(a.attrelid, a.attnum) is not null',
      {},
      { maxRows: 5000 },
    )
    for (const row of listed.rows) {
      const table = row.t == null ? '' : String(row.t)
      const name = row.name == null ? '' : String(row.name)
      const comment = row.comment == null ? '' : String(row.comment)
      if (!table || !name || !comment) continue
      const bucket = out.get(table) ?? new Map<string, string>()
      bucket.set(name, comment)
      out.set(table, bucket)
    }
  } catch { /* comments stay empty */ }
  return out
}

export async function loadCatalog(ds: DataSource): Promise<CatalogColumn[]> {
  const comments = await loadComments(ds)
  const tables = await ds.tables()
  const columns: CatalogColumn[] = []
  for (const table of tables) {
    let described: ColumnInfo[]
    try {
      described = await ds.describe(table.name)
    } catch {
      continue
    }
    const commentOf = comments.get(table.name) ?? new Map<string, string>()
    const keyColumn = pickKey(described)
    const dateColumn = pickNamed(described, DATE_NAMES)
    const monthColumn = pickNamed(described, MONTH_NAMES)
    const grain: CatalogColumn['grain'] = dateColumn ? 'daily' : monthColumn ? 'monthly' : 'none'
    for (const column of described) {
      columns.push({
        table: table.name,
        name: column.name,
        type: column.type,
        comment: commentOf.get(column.name) ?? '',
        numeric: isNumeric(column.type),
        grain,
        keyColumn,
        dateColumn,
        monthColumn,
      })
    }
  }
  return columns
}

const DATE_VALUE = /^\d{4}-\d{2}-\d{2}/
const MONTH_VALUE = /^\d{4}-\d{2}$/
// columns that may hold a key of another table (surrogate keys, ids, codes)
const KEY_LIKE = /((^|_)(sk|id|key|cd|code)|id|编码|编号|ID)$/i

async function values(ds: DataSource, table: string, column: string, limit: number): Promise<string[]> {
  try {
    const result = await ds.query(`select distinct ${quoteIdent(column)} as v from ${quoteIdent(table)} where ${quoteIdent(column)} is not null limit ${limit}`, {}, { maxRows: limit })
    return result.rows.map(row => String(row.v))
  } catch { return [] }
}

/**
 * Find the time and station-key columns of each table by their values when the names do not tell: a column of
 * YYYY-MM-DD values is the date column, YYYY-MM the month column; a column whose values are mostly station ids of
 * the station list is the key. A table with no such column but a key-like column whose values are all found in a
 * column of another table that does hold station ids (a station dimension keyed by a surrogate key) is joined to it.
 * Without station ids (no station list mapping yet) only the time columns are looked for.
 */
export async function resolveCatalog(ds: DataSource, catalog: CatalogColumn[], stationKeys: ReadonlySet<string>): Promise<{ catalog: CatalogColumn[]; notes: string[] }> {
  const tables = [...new Set(catalog.map(column => column.table))]
  const byTable = new Map(tables.map(table => [table, catalog.filter(column => column.table === table)]))
  const time = new Map<string, { dateColumn: string | null; monthColumn: string | null }>()
  const direct = new Map<string, string | null>()
  const sampled = new Map<string, string[]>()
  const sample = async (table: string, column: string): Promise<string[]> => {
    const id = `${table}\0${column}`
    if (!sampled.has(id)) sampled.set(id, await values(ds, table, column, 500))
    return sampled.get(id)!
  }
  const uniques = new Map<string, boolean>()
  const unique = async (table: string, column: string): Promise<boolean> => {
    const id = `${table}\0${column}`
    if (!uniques.has(id)) {
      try {
        const row = (await ds.query(`select count(*) as n, count(distinct ${quoteIdent(column)}) as d from ${quoteIdent(table)}`, {}, { maxRows: 1 })).rows[0]
        uniques.set(id, Number(row?.n ?? 0) > 0 && Number(row?.n) === Number(row?.d))
      } catch { uniques.set(id, false) }
    }
    return uniques.get(id)!
  }
  const notes: string[] = []
  for (const table of tables) {
    const columns = byTable.get(table)!
    let { dateColumn, monthColumn } = columns[0]!
    if (!dateColumn && !monthColumn) {
      for (const column of columns.filter(c => !c.numeric)) {
        const seen = (await sample(table, column.name)).slice(0, 20)
        if (!seen.length) continue
        if (!dateColumn && seen.every(v => DATE_VALUE.test(v))) dateColumn = column.name
        else if (!monthColumn && seen.every(v => MONTH_VALUE.test(v))) monthColumn = column.name
      }
      if (dateColumn || monthColumn) notes.push(`${table}：按取值认出${dateColumn ? `日期列 ${dateColumn}` : `月份列 ${monthColumn}`}`)
    }
    time.set(table, { dateColumn, monthColumn })
    let key = columns[0]!.keyColumn
    if (stationKeys.size) {
      const overlap = async (name: string) => { const seen = await sample(table, name); return seen.length ? seen.filter(v => stationKeys.has(v)).length / seen.length : 0 }
      if (key && (await overlap(key)) < 0.5) key = null
      if (!key) {
        let best = 0
        for (const column of columns) {
          if (column.name === dateColumn || column.name === monthColumn) continue
          const share = await overlap(column.name)
          if (share >= 0.5 && share > best) { best = share; key = column.name }
        }
        if (key && key !== columns[0]!.keyColumn) notes.push(`${table}：按取值认出站点列 ${key}`)
      }
    }
    direct.set(table, key)
  }
  const joins = new Map<string, { keyColumn: string; join: KeyJoin }>()
  if (stationKeys.size) {
    const dims = tables.filter(table => direct.get(table))
    for (const table of tables.filter(t => !direct.get(t))) {
      const { dateColumn, monthColumn } = time.get(table)!
      let found: { keyColumn: string; join: KeyJoin; exact: boolean } | null = null
      for (const column of byTable.get(table)!.filter(c => KEY_LIKE.test(c.name) && c.name !== dateColumn && c.name !== monthColumn)) {
        const seen = await sample(table, column.name)
        if (!seen.length) continue
        for (const dim of dims.filter(d => d !== table)) {
          const station = direct.get(dim)!
          for (const other of byTable.get(dim)!.filter(c => c.name !== station && KEY_LIKE.test(c.name))) {
            // a lookup: the dimension column is unique (one station per value) and holds nearly every value of the table
            if (!(await unique(dim, other.name))) continue
            const there = new Set(await sample(dim, other.name))
            if (seen.filter(v => there.has(v)).length < 0.95 * seen.length) continue
            const exact = other.name === column.name
            // a handful of small integers fits any surrogate key: without the same name, ask for enough values
            if (!exact && seen.length < 20) continue
            if (!found || (exact && !found.exact)) found = { keyColumn: column.name, join: { table: dim, dimColumn: other.name, key: station }, exact }
          }
        }
      }
      if (found) {
        joins.set(table, { keyColumn: found.keyColumn, join: found.join })
        notes.push(`${table}：没有站点ID，${found.keyColumn} 关联 ${found.join.table}.${found.join.dimColumn} 取 ${found.join.key}`)
      }
    }
  }
  const out = catalog.map(column => {
    const t = time.get(column.table)!
    const joined = joins.get(column.table)
    const keyColumn = joined?.keyColumn ?? direct.get(column.table) ?? null
    const grain: CatalogColumn['grain'] = t.dateColumn ? 'daily' : t.monthColumn ? 'monthly' : 'none'
    return { ...column, ...t, keyColumn, grain, ...(joined ? { join: joined.join } : {}) }
  })
  return { catalog: out, notes }
}

function monthOf(period: string): { from: string; to: string } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(period)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  if (month < 1 || month > 12) return null
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return { from: `${period}-01`, to: `${period}-${String(days).padStart(2, '0')}` }
}

function whereSql(candidate: Candidate, filter?: string): string {
  const parts: string[] = []
  if (candidate.monthColumn) parts.push(`${quoteIdent(candidate.monthColumn)} = {period}`)
  else if (candidate.dateColumn) {
    const date = quoteIdent(candidate.dateColumn)
    parts.push(`${date} >= {from}`)
    parts.push(`${date} <= {to}`)
  }
  if (filter) parts.push(`(${filter})`)
  return parts.length ? ` where ${parts.join(' and ')}` : ''
}

/** A joined draft: the fact table as f, the station dimension as d; value columns are qualified with f. */
function joinedSql(candidate: Candidate, daily: boolean, filter?: string): string {
  const join = candidate.join!
  const f = (name: string) => `f.${quoteIdent(name)}`
  const value = candidate.columns.reduce((expr, name) => expr.replaceAll(quoteIdent(name), f(name)), candidate.value)
  const parts: string[] = []
  if (candidate.monthColumn) parts.push(`${f(candidate.monthColumn)} = {period}`)
  else if (candidate.dateColumn) parts.push(`${f(candidate.dateColumn)} >= {from}`, `${f(candidate.dateColumn)} <= {to}`)
  if (filter) parts.push(`(${filter})`)
  const key = `d.${quoteIdent(join.key)}`
  const date = daily && candidate.dateColumn ? f(candidate.dateColumn) : null
  return `select ${key} as key, ${date ? `${date} as date, ` : ''}${value} as value from ${quoteIdent(candidate.table)} f join ${quoteIdent(join.table)} d on d.${quoteIdent(join.dimColumn)} = ${f(candidate.keyColumn)}${parts.length ? ` where ${parts.join(' and ')}` : ''} group by ${key}${date ? `, ${date}` : ''}`
}

function draftSql(candidate: Candidate, filter?: string): string {
  if (candidate.join) return joinedSql(candidate, false, filter)
  const where = whereSql(candidate, filter)
  return `select ${quoteIdent(candidate.keyColumn)} as key, ${candidate.value} as value from ${quoteIdent(candidate.table)}${where} group by ${quoteIdent(candidate.keyColumn)}`
}

function nullSql(candidate: Candidate, filter?: string): string {
  const terms = candidate.columns.map(name => `${quoteIdent(name)} is null`).join(' or ')
  const where = whereSql(candidate, filter)
  return `select count(*) as n, sum(case when ${terms} then 1 else 0 end) as nulls from ${quoteIdent(candidate.table)}${where}`
}

function num(value: Scalar | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number(value ?? 0) || 0
}

function failureMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) return String((error as { message: unknown }).message)
  return error instanceof Error ? error.message : String(error)
}

async function probe(ds: DataSource, sql: string, nullQuery: string, params: Record<string, Scalar>): Promise<{ rows: number; nulls: number; sample: Record<string, Scalar>[] } | { error: string }> {
  try {
    const result = await ds.query(sql, params, { maxRows: 2000 })
    let nulls = 0
    try {
      const counted = await ds.query(nullQuery, params, { maxRows: 1 })
      nulls = num(counted.rows[0]?.nulls)
    } catch {
      nulls = result.rows.filter(row => row.value == null).length
    }
    return { rows: result.rows.length, nulls, sample: result.rows.slice(0, SAMPLE_ROWS).map(row => ({ ...row })) }
  } catch (error) {
    return { error: failureMessage(error) }
  }
}

function measureArgs(args: Args): string[] {
  const raw = args.measures ?? args.measure
  if (typeof raw === 'string' && raw.trim()) return raw.split(/[,，]/).map(item => item.trim()).filter(Boolean)
  if (!Array.isArray(raw)) return []
  const names: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) names.push(item.trim())
    else if (item && typeof item === 'object' && 'name' in item && typeof (item as { name: unknown }).name === 'string') names.push((item as { name: string }).name.trim())
    else if (item && typeof item === 'object' && 'id' in item && typeof (item as { id: unknown }).id === 'string') names.push((item as { id: string }).id.trim())
  }
  return names.filter(Boolean)
}

function locateMeasure(doc: LibraryDoc, query: string): { measure: any } | { error: string } {
  const folded = norm(query)
  if (!folded) return { error: '度量名为空' }
  const list: any[] = doc.measures ?? []
  const exact = list.filter(measure => [measure?.id, measure?.name, ...(measure?.aliases ?? [])].some(item => norm(item) === folded))
  if (exact.length === 1) return { measure: exact[0] }
  if (exact.length > 1) return { error: `多个度量都叫「${query}」：${exact.map(measure => String(measure.id)).join('、')}。请用 id 区分。` }
  const partial = list.filter(measure => norm(measure?.name).includes(folded) || (measure?.aliases ?? []).some((alias: string) => norm(alias).includes(folded)) || norm(measure?.id).includes(folded))
  if (partial.length === 1) return { measure: partial[0] }
  if (partial.length > 1) return { error: `「${query}」匹配到多个度量：${partial.map(measure => String(measure.id)).join('、')}。请用 id 区分。` }
  return { error: `找不到度量：${query}` }
}

function profileOf(measure: any, definition: string, decisionKeys: string[]): MeasureProfile {
  return {
    id: String(measure.id),
    name: String(measure.name ?? measure.id),
    aliases: Array.isArray(measure.aliases) ? measure.aliases.map((alias: unknown) => String(alias)) : [],
    unit: typeof measure.unit === 'string' ? measure.unit : '',
    aggregation: typeof measure.aggregation === 'string' ? measure.aggregation : '',
    filter: typeof measure.filter === 'string' ? measure.filter : '',
    definition,
    decisionKeys,
  }
}

/** A clickable note under the match-score formula. The point rules are rankCandidates / finishCandidate. */
function scorePart(name: string, description: string): ColumnRef {
  return { node: textNode(name, description) }
}

/** Preview columns. The score is the tool's ranking sum, not a library object. */
function mappingColumns(): TableColumn[] {
  return [
    { key: 'measure', label: '度量', lineage: inline(textNode('度量', '要拟字段映射的度量名称，来自指标库。每一行一个度量。')) },
    { key: 'table', label: '表', lineage: inline(textNode('表', '第一候选所在的数据表；没有候选时为空。')) },
    { key: 'column', label: '取值列', lineage: inline(textNode('取值列', '第一候选的取值列。平均类或名称含均、时长，且同表有分子和分母时，取值列是分子列。没有候选时为空。')) },
    {
      key: 'score', label: '分数', align: 'end',
      lineage: inline(derivedNode(
        '分数',
        '分数 = {名称重合} + {片段重合} + {粒度} + {表名} + {定义} + {单位} + {数值列} − {扣分}',
        {
          名称重合: scorePart('名称重合', '列名与度量名或别名取最高一档：去标点后完全一致 1200；去掉末尾“量”等后一致 1000；列名包含在度量名里 520 加列名长度×8；度量名包含在列名里 420 加长度×6；公共片段至少 3 字则按字数×10。列注释按上述的九成取整，更高才用。'),
          片段重合: scorePart('片段重合', '度量名或别名与列名（含注释）的二字、三字重合比例：二字×80 加三字×40，取最高后四舍五入。'),
          粒度: scorePart('粒度', '度量偏好：名称含目标，或人数、时点类（人效、拉新、需求人数、骑手数、排班，且不是出勤、完单、工单、次数）按月；单量、订单、次数、距离、时长、工单、出勤、完单、单均、取消，或计数，或平均且名称含时长、率，按日；其余不限。表没有日期或月份列扣 80；不限则不加不减；与偏好一致加 36，不一致扣 28。'),
          表名: scorePart('表名', '表名去掉报表或基础表前缀并规范化后，与度量名或别名的最长公共片段至少 2 字，则按字数×8，最多 48。'),
          定义: scorePart('定义', '列名去掉分子、分母、目标和末尾的量之后至少 4 字，且出现在度量定义或原文里，加 28。'),
          单位: scorePart('单位', '单位是米且列名含米或公里加 24；分钟且列名含时长或分钟加 16；人且列名含人或骑手加 12；单且列名含单加 8。'),
          数值列: scorePart('数值列', '数值类型加 18，否则不加。'),
          扣分: scorePart('扣分', '列名以“率”结尾而度量不是率（名称以率结尾或含占比，或单位是比率），扣 320。列名含“目标”而度量名和别名都不含“目标”，扣 420。列名以分母标记结尾且不是分子分母一对，扣 180。没有这些情况则不扣。'),
        },
        { description: '取匹配分大于 0、且能对上站点列的第一名，各项相加后取整。没找到候选时为空。' },
      )),
    },
    { key: 'reason', label: '理由', lineage: inline(textNode('理由', '第一候选理由里的第一条，多半是列名与度量名怎么对上；没有候选时是未找到的原因。')) },
  ]
}

function draftNote(measure: MeasureProfile, candidate: Candidate, synthetic: boolean): string {
  const grain = candidate.dateColumn ? '按日汇总' : candidate.monthColumn ? '按月汇总' : '没有日期列'
  const source = synthetic ? '合成数据，只用于测试和演示。' : ''
  return `${LABEL}。${measure.name}（${measure.id}）草案取 ${candidate.table}.${candidate.column}，${grain}。${source}未写入映射文件。${NEXT}`
}

/**
 * Propose field mappings. Without a connected source, returns `fallback` (the sample proposal) when given, else an error.
 * @param svc - Library host (store + optional injected warehouse).
 * @param args - `measures` (names or ids), optional `city` / `versionId` / `period`.
 */
export async function mappingPropose(svc: MappingHost, args: Args, fallback?: (args: Args) => ToolOutcome): Promise<ToolOutcome> {
  const queries = measureArgs(args)
  if (!queries.length) return notFound('mapping_propose', '缺少 measures：要映射的度量名称或 id')
  if (queries.length > MAX_MEASURES) return notFound('mapping_propose', `一次最多映射 ${MAX_MEASURES} 个度量，收到 ${queries.length} 个`)

  const looked = await activeWarehouse(svc)
  if (looked.error) return notFound('mapping_propose', looked.error)
  if (!looked.warehouse) {
    // Same as the other data tools: the registered tool falls back to the labelled sample; a bare call refuses.
    if (fallback) return fallback(args)
    return notFound('mapping_propose', '没有配置数据源（未设置 DSA_DATASOURCE）。请先连接只读数据源后再提出字段映射。')
  }
  const wh = looked.warehouse

  const entry = pickEntry(svc.store, args)
  if (!entry) return notFound('mapping_propose', '没有匹配的指标库版本（检查 city 或 versionId）')
  const doc = svc.store.doc(entry.versionId)
  if (!doc) return notFound('mapping_propose', `指标库 ${entry.versionId} 没有文档`)
  const period = str(args.period) || entry.period
  const month = monthOf(period)
  if (!month) return notFound('mapping_propose', `期间格式应为 YYYY-MM，例如 2026-10；收到“${period}”`)

  let catalog: CatalogColumn[]
  try {
    catalog = await loadCatalog(wh.ds)
  } catch (error) {
    return notFound('mapping_propose', failureMessage(error))
  }
  if (!catalog.length) return notFound('mapping_propose', `数据源「${wh.label}」没有可读的表`)
  // the station list (when its mapping exists) tells which column holds station ids, by value
  const stationKeys = new Set<string>()
  const entity = wh.mappings.find(row => row.kind === 'entity' && row.target === 'station' && typeof row.sql === 'string')
  if (entity) {
    for (const city of entry.scope.values.length ? entry.scope.values : [str(args.city)]) {
      try {
        for (const row of (await wh.ds.query(entity.sql!, { city, from: month.from, to: month.to, period }, { maxRows: 5000 })).rows) if (row.key != null) stationKeys.add(String(row.key))
      } catch { /* a broken station list leaves keys to the column names */ }
    }
  }
  const resolved = await resolveCatalog(wh.ds, catalog, stationKeys)
  catalog = resolved.catalog

  const decisions = svc.store.decisions(entry.period)
  const params: Record<string, Scalar> = { from: month.from, to: month.to, period }
  const proposals: Record<string, unknown>[] = []
  const decisionKeys = new Set<string>()

  for (const query of queries) {
    const located = locateMeasure(doc, query)
    if ('error' in located) {
      proposals.push({ measure: query, found: false, error: located.error })
      continue
    }
    const kind: ObjectKind = 'measure'
    const view = svc.store.view(entry.versionId, doc, kind, located.measure)
    const sources = (view?.sources ?? []).map(source => source.text).filter(Boolean)
    for (const key of view?.decisionKeys ?? []) decisionKeys.add(key)
    const definition = [typeof located.measure.filter === 'string' ? located.measure.filter : '', ...sources].filter(Boolean).join('\n')
    const measure = profileOf(located.measure, definition, view?.decisionKeys ?? [])
    const candidates = rankCandidates(measure, catalog, 3)
    const top = candidates[0]
    if (!top) {
      proposals.push({ measure: measure.name, id: measure.id, found: false, error: `度量「${measure.name}」在数据源目录里没有打分大于 0 的数值列`, candidates: [] })
      continue
    }
    const recognized = applyConditions(measure.filter, catalog, top.table)
    const openConditions = [...recognized.openConditions, ...relatedNotes(doc, decisions, measure)].slice(0, 12)
    let filter = recognized.filter
    let sql = draftSql(top, filter)
    let probed = await probe(wh.ds, sql, nullSql(top, filter), params)
    if ('error' in probed && filter) {
      openConditions.unshift(`识别到的过滤条件执行失败（${probed.error}），已从草案 SQL 去掉，请分析师确认`)
      filter = undefined
      sql = draftSql(top, undefined)
      probed = await probe(wh.ds, sql, nullSql(top, undefined), params)
    }
    const rows = 'error' in probed ? 0 : probed.rows
    const nulls = 'error' in probed ? null : probed.nulls
    const sample = 'error' in probed ? [] : probed.sample
    const draft: Record<string, unknown> = {
      kind: 'measure',
      target: measure.id,
      table: top.table,
      ...(top.join
        ? { sql, ...(top.dateColumn ? { dailySql: joinedSql(top, true, filter) } : {}) }
        : { value: top.value, keyColumn: top.keyColumn }),
      openConditions,
      note: draftNote(measure, top, wh.synthetic),
      state: 'proposed',
      verification: {
        state: 'proposed',
        label: LABEL,
        rows,
        nulls,
        sample,
        sql,
      },
    }
    if (!top.join) {
      if (top.dateColumn) draft.dateColumn = top.dateColumn
      if (top.monthColumn) draft.monthColumn = top.monthColumn
      if (filter) draft.filter = filter
    }
    proposals.push({
      measure: measure.name,
      id: measure.id,
      found: true,
      candidates: candidates.map((candidate, index) => ({
        rank: index + 1,
        table: candidate.table,
        column: candidate.column,
        columns: candidate.columns,
        score: candidate.score,
        reasons: candidate.reasons,
        grain: candidate.grain,
        value: candidate.value,
      })),
      draft,
      sql,
      rows,
      nulls,
      sample,
      ...('error' in probed ? { error: probed.error } : {}),
      provisional: true,
      decisionKeys: measure.decisionKeys,
    })
  }

  if (proposals.every(item => item.found === false)) {
    const reason = proposals.map(item => String(item.error ?? item.measure)).join('；')
    return notFound('mapping_propose', reason, { measures: queries })
  }

  const found = proposals.filter(item => item.found === true)
  const summary = `${found.length} 个度量的字段映射（${LABEL}）`
  const facts: StepMeta['facts'] = [
    { label: '标签', value: LABEL },
    { label: '数据来源', value: wh.label },
    { label: '合成数据', value: wh.synthetic ? '是（只用于测试和演示）' : '否' },
    { label: '期间', value: period },
    { label: '写入', value: '未写映射文件' },
    { label: '下一步', value: '按 /mapping-verify 验证' },
  ]
  const previewRows = proposals.slice(0, 40).map(item => ({
    measure: String(item.measure),
    table: item.found === true ? String((item.candidates as { table: string }[])[0]?.table ?? '') : '—',
    column: item.found === true ? String((item.candidates as { column: string }[])[0]?.column ?? '') : '—',
    score: item.found === true ? String((item.candidates as { score: number }[])[0]?.score ?? '') : '—',
    reason: item.found === true ? String((item.candidates as { reasons: string[] }[])[0]?.reasons[0] ?? '') : String(item.error ?? '未找到'),
  }))
  const sqlText = found.map(item => `-- ${String(item.id)}\n${String(item.sql)}`).join('\n\n')
  const meta: StepMeta = {
    ...step('mapping_propose', summary, 'assumption', facts, {
      columns: mappingColumns(),
      rows: previewRows,
      totalRows: proposals.length,
    }),
    dataSource: wh.label,
    ...(sqlText ? { code: { language: 'sql', text: sqlText.length > 4000 ? `${sqlText.slice(0, 4000)}\n-- …` : sqlText } } : {}),
  }
  return {
    value: {
      label: LABEL,
      dataSource: wh.label,
      synthetic: wh.synthetic,
      versionId: entry.versionId,
      city: entry.scope.values.join('、'),
      period,
      wroteMappings: false,
      next: NEXT,
      measures: queries,
      proposals,
      provisional: true,
      decisionKeys: [...decisionKeys],
    },
    meta,
  }
}

