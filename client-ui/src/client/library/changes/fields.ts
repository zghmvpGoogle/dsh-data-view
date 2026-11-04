/**
 * Chinese labels for change-log fields, actors and dates.
 * The log model already stores clipped strings; this only changes how they read.
 */
import { formatNumber, round } from '@dsa/fixtures'
import type { ChangesTab } from '../../store.ts'
import { formatTime, termOf } from '../../parts/terms.ts'
import { PAYOUT_NAMES, UNIT_NAMES } from '../data/names.ts'

/** A field path turned into a readable label. `id` is set only when the path could not be fully translated. */
export interface FieldLabel {
  label: string
  id?: string
}

/** An object id turned into a readable name. `id` is the raw target when it should stay as an identifier. */
export interface ObjectLabel {
  name: string
  id?: string
}

const EXACT: Readonly<Record<string, string>> = {
  confidence: '置信度',
  'meta.confidence': '置信度',
  formula: '公式',
  'formula.ast': '公式',
  'formula.display': '公式',
  formulaDecided: '公式口径',
  anchors: '锚点',
  'params.anchors': '锚点',
  direction: '方向',
  weight: '权重',
  'machine.weight': '权重',
  resolution: '决策',
  '*': '整份方案',
  'change.text': '变更说明',
  'change.negative': '负向规则',
  'change.decided': '已决口径',
  'change.applicable': '是否适用',
  'change.note': '备注',
  'change.reweight': '重新计权',
  'change.substituteValue': '替代值',
  'change.cities': '适用城市',
  'meta.status': '确认状态',
  status: '状态',
  state: '状态',
  definition: '定义',
  unit: '单位',
  dependencies: '依赖',
  params: '参数',
  filter: '过滤条件',
  name: '名称',
  aliases: '别名',
  period: '期间',
  tier: '档位',
  condition: '条件',
  when: '触发条件',
  effect: '效果',
  bands: '分档',
  weightScale: '权重刻度',
  lineFallback: '分数线回退',
  'params.atWorstMode': '极差处理',
  'params.pool': '奖金包',
  'params.scopeNote': '范围说明',
  'params.itemClamp': '单项上下限',
  'params.continuousImprovement': '连续改善',
  'params.linesAreExamples': '分数线是否示例',
  'params.zeroLine': '零分线',
  'params.fullLine': '满分线',
  'params.precondition': '前提',
  'groupAttributes[name=排名区域].rule': '分组属性（排名区域）· 规则',
  'groupAttributes[name=站点类型].values': '分组属性（站点类型）· 取值',
}

const WORD: Readonly<Record<string, string>> = {
  confidence: '置信度',
  formula: '公式',
  formulaDecided: '公式口径',
  anchors: '锚点',
  direction: '方向',
  weight: '权重',
  resolution: '决策',
  status: '状态',
  state: '状态',
  definition: '定义',
  unit: '单位',
  dependencies: '依赖',
  params: '参数',
  filter: '过滤条件',
  name: '名称',
  aliases: '别名',
  period: '期间',
  tier: '档位',
  condition: '条件',
  when: '触发条件',
  effect: '效果',
  bands: '分档',
  weightScale: '权重刻度',
  lineFallback: '分数线回退',
  template: '模板',
  text: '说明',
  negative: '负向规则',
  decided: '已决口径',
  applicable: '是否适用',
  note: '备注',
  reweight: '重新计权',
  substituteValue: '替代值',
  cities: '适用城市',
  itemClamp: '单项上下限',
  continuousImprovement: '连续改善',
  linesAreExamples: '分数线是否示例',
  zeroLine: '零分线',
  fullLine: '满分线',
  precondition: '前提',
  pool: '奖金包',
  scopeNote: '范围说明',
  atWorstMode: '极差处理',
  display: '公式',
  ast: '公式',
  rule: '规则',
  values: '取值',
  value: '取值',
  score: '得分',
  grade: '评级',
  category: '类别',
  priority: '优先级',
  layer: '作用层',
  targets: '作用对象',
  target: '目标',
  validity: '有效期',
  source: '原文',
  aggregation: '汇总',
  entity: '实体',
  mapping: '映射',
  meta: '元信息',
  change: '变更',
  machine: '计分设置',
  groupAttributes: '分组属性',
  excludes: '排除',
  otherItems: '其他项',
  id: '标识',
  kind: '类型',
  op: '运算',
  args: '参数',
  ref: '引用',
  cap: '上限',
  scale: '比例',
  threshold: '阈值',
  perDay: '每日扣分',
  monthlyCap: '月上限',
  perEvent: '每次扣分',
  gate: '起算',
  step: '步长',
  perStep: '每步加分',
  above: '高于',
  atMost: '不超过',
  min: '下限',
  max: '上限',
  downgrade: '降级',
  weightSum: '权重合计',
  adjustCap: '调分上限',
  totalFormula: '总分公式',
}

const GENERIC = new Set(['元信息', '参数', '计分设置', '变更'])

const ENUMS: Readonly<Record<string, string>> = {
  draft: '草稿',
  current: '当前',
  archived: '历史',
  pending: '待确认',
  confirmed: '已确认',
  true: '是',
  false: '否',
  additional: '额外处理',
  proportional: '按比例',
  higher: '越高越好',
  lower: '越低越好',
  none: '无方向',
  assistant: '助手',
  user: '用户',
  import: '系统',
  system: '系统',
  order_per_rider: '单/人',
}

const OBJECTS: Readonly<Record<string, string>> = {
  aggregation_total: '总分',
  station: '站点',
  city: '城市',
  rider: '骑手',
  ...PAYOUT_NAMES,
}

/**
 * Chinese name of a stored field path (`meta.confidence` → 置信度).
 * @param path - dotted field path, possibly with `[name=…]` qualifiers.
 * @returns the label, and the raw path when a segment could not be translated.
 */
export function fieldLabel(path: string): FieldLabel {
  const raw = path.trim()
  if (!raw) return { label: '字段' }
  const exact = EXACT[raw]
  if (exact) return { label: exact }
  if (raw === '*') return { label: '整份方案' }

  const parts: string[] = []
  let unknown = false
  for (const segment of raw.split('.')) {
    if (!segment) continue
    const head = /^([A-Za-z_*]+)/.exec(segment)?.[1] ?? ''
    const word = head ? WORD[head] : undefined
    if (head && !word && head !== '*') unknown = true
    if (word) parts.push(word)
    for (const match of segment.matchAll(/\[([^\]]*)\]/g)) {
      const qualifier = match[1] ?? ''
      const named = /^name=(.+)$/.exec(qualifier)
      if (named?.[1]) {
        const prev = parts.pop() ?? '分组'
        parts.push(`${prev}（${named[1]}）`)
      } else if (/^\d+$/.test(qualifier)) {
        parts.push(`第 ${Number(qualifier) + 1} 项`)
      } else if (qualifier && /[\u4e00-\u9fff]/.test(qualifier)) {
        parts.push(qualifier)
      } else if (qualifier) {
        unknown = true
      }
    }
  }
  while (parts.length > 1 && GENERIC.has(parts[0] ?? '')) parts.shift()
  const label = parts.filter(Boolean).join(' · ')
  if (!label || (unknown && !/[\u4e00-\u9fff]/.test(label))) return { label: '字段', id: raw }
  return unknown ? { label, id: raw } : { label }
}

/**
 * Who made a change-log row.
 * @param origin - `assistant` | `user` | `import` | anything else the log stored.
 * @returns 助手代确认, 用户, or 系统. Unknown origins stay 系统 so an English key is not shown.
 */
export function actorLabel(origin: string): '助手代确认' | '用户' | '系统' {
  if (origin === 'assistant' || origin === '代确认') return '助手代确认'
  if (origin === 'user' || origin === '用户') return '用户'
  return '系统'
}

/**
 * A change-log stamp as local `YYYY-MM-DD HH:mm`.
 * Derived stamps drop the `Z` (`2026-10-17 14:44`) but are still UTC wall-clock minutes.
 * @param stamp - ISO-8601, or the derived `YYYY-MM-DD HH:mm` stamp.
 * @returns `formatTime` output.
 */
export function logInstant(stamp: string): string {
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(stamp)) return formatTime(`${stamp.replace(' ', 'T')}:00Z`)
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(stamp) && !/[zZ+]/.test(stamp)) return formatTime(`${stamp.replace(' ', 'T')}Z`)
  return formatTime(stamp)
}

/**
 * Group title for a change-log day, `10 月 17 日`.
 * @param stamp - the row's time.
 * @returns the local calendar day, or the formatted instant when it has no date.
 */
export function dayTitle(stamp: string): string {
  const shown = logInstant(stamp)
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(shown)
  const month = Number(match?.[2])
  const day = Number(match?.[3])
  if (!match || !Number.isFinite(month) || !Number.isFinite(day) || month < 1 || day < 1) return shown || stamp
  return `${month} 月 ${day} 日`
}

/** One date group, preserving the incoming (newest-first) order. */
export interface DayGroup<T> {
  title: string
  items: T[]
}

/**
 * Group rows by local calendar day. A second year in the list prefixes `2025 年`.
 * @param rows - newest first.
 * @returns groups in the same order.
 */
export function groupByDay<T extends { time: string }>(rows: readonly T[]): DayGroup<T>[] {
  const years = new Set<string>()
  for (const row of rows) {
    const year = /^(\d{4})/.exec(logInstant(row.time))?.[1]
    if (year) years.add(year)
  }
  const multi = years.size > 1
  const groups: DayGroup<T>[] = []
  for (const row of rows) {
    const base = dayTitle(row.time)
    const year = /^(\d{4})/.exec(logInstant(row.time))?.[1]
    const title = multi && year ? `${year} 年 ${base}` : base
    const last = groups[groups.length - 1]
    if (last && last.title === title) last.items.push(row)
    else groups.push({ title, items: [row] })
  }
  return groups
}

/** Consecutive change-log rows that share a minute, an operator, a field and a reason. */
export interface LogRun<T> {
  items: T[]
}

/**
 * Merge consecutive rows the reader would otherwise scroll past as copies.
 * Time is compared to the minute (`logInstant`). The reason is compared after English keys are stripped.
 * A different row in between keeps the two sides apart.
 * @param rows - newest first, already filtered.
 * @returns runs in the same order. A run of one is a single row.
 */
export function groupLogRuns<T extends { time: string; origin: string; field: string; reason: string }>(rows: readonly T[]): LogRun<T>[] {
  const runs: LogRun<T>[] = []
  for (const row of rows) {
    const last = runs[runs.length - 1]
    const head = last?.items[0]
    if (
      last && head
      && logInstant(head.time) === logInstant(row.time)
      && head.origin === row.origin
      && head.field === row.field
      && cleanReason(head.reason) === cleanReason(row.reason)
    ) last.items.push(row)
    else runs.push({ items: [row] })
  }
  return runs
}

/**
 * Group title. A reason that already starts with 按 is joined to the field (`置信度按代确认决策重新评估 · 14 个对象`).
 * @param field - stored field path.
 * @param reason - stored reason, possibly with an English key in parentheses.
 * @param count - objects in the run.
 * @returns the title. The raw field path is not included.
 */
export function logRunTitle(field: string, reason: string, count: number): string {
  const label = fieldLabel(field).label
  const why = cleanReason(reason)
  const head = why.startsWith('按') ? `${label}${why}` : why ? `${label} · ${why}` : label
  return `${head} · ${count} 个对象`
}

/**
 * Readable object name. Lookup wins when it returns Chinese; otherwise a small local map.
 * @param target - object id, `validationIssues[n]`, a version id, or an already-translated name.
 * @param lookup - optional `nameOf`; return undefined when the id is unknown.
 * @returns the name, and the raw id when the name is only a category.
 */
export function objectLabel(target: string, lookup?: (id: string) => string | undefined): ObjectLabel {
  const id = target.trim()
  if (!id) return { name: '对象' }
  const issue = /^validationIssues\[(\d+)\]$/.exec(id)
  if (issue) {
    const fromLookup = lookup?.(id)
    if (fromLookup && fromLookup !== id && /[\u4e00-\u9fff]/.test(fromLookup)) return { name: fromLookup, id }
    return { name: `疑点 ${issue[1] ?? ''}`, id }
  }
  const version = /^[A-Za-z0-9_]+:([^:]+):(\d{4}-\d{2})$/.exec(id)
  if (version?.[1]) return { name: `${version[1]}方案`, id }
  const fromLookup = lookup?.(id)
  if (fromLookup && fromLookup !== id && /[\u4e00-\u9fff]/.test(fromLookup)) return { name: fromLookup, id }
  const known = OBJECTS[id]
  if (known) return { name: known, id }
  if (id === '*') return { name: '全部对象' }
  // No stable Chinese name lives in a target_ id; do not parse one out of it.
  if (id.startsWith('target_')) return { name: '目标值', id }
  if (/[\u4e00-\u9fff]/.test(id) && !/[A-Za-z]{4,}/.test(id)) return { name: id }
  return { name: '对象', id }
}

/** True when the raw id should sit beside a generic name. */
export function showObjectId(label: ObjectLabel): boolean {
  return label.id !== undefined && (label.name === '对象' || label.name === '目标值')
}

/**
 * Drop parenthetical English keys from a reason (`疑点 #1（duration-x）` → `疑点 #1`).
 * Parentheses without ASCII letters (条款号、中文) are kept.
 * @param reason - the log reason, already clipped by the model.
 * @returns the reason without internal keys.
 */
export function cleanReason(reason: string): string {
  return reason.replace(/[（(](?=[^)）]*[A-Za-z])[^)）]*[）)]/g, '').replace(/\s{2,}/g, ' ').trim()
}

const nameOfDefault = (id: string): string => id

function cap(text: string, max = 400): string {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  return `${chars.slice(0, max).join('')}…`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAst(value: unknown): value is { op: string; args: unknown[] } {
  return isRecord(value) && typeof value.op === 'string' && Array.isArray(value.args)
}

function formulaText(node: unknown, nameOf: (id: string) => string, parentPrec = 0): string {
  if (node == null) return ''
  if (typeof node === 'number' || typeof node === 'string') return String(node)
  if (!isRecord(node)) return ''
  if (node.ref !== undefined) {
    const id = String(node.ref)
    const named = nameOf(id)
    return named && named !== id ? named : '度量'
  }
  if (typeof node.const === 'number' || typeof node.const === 'string') return String(node.const)
  if (node.param !== undefined) return String(node.param)
  if (node.op === 'min' && Array.isArray(node.args)) return `min(${node.args.map(arg => formulaText(arg, nameOf)).join(', ')})`
  const prec = node.op === 'add' || node.op === 'sub' ? 1 : node.op === 'mul' || node.op === 'div' ? 2 : 3
  const sym = node.op === 'add' ? ' + ' : node.op === 'sub' ? ' − ' : node.op === 'mul' ? ' × ' : node.op === 'div' ? ' ÷ ' : null
  if (!sym || !Array.isArray(node.args)) return '公式'
  const text = node.args.map((arg, index) => formulaText(arg, nameOf, index === 0 ? prec : prec + 0.5)).join(sym)
  return prec < parentPrec ? `(${text})` : text
}

function describe(value: unknown, nameOf: (id: string) => string, depth: number): string {
  if (value == null || value === '') return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '—'
    if (Number.isInteger(value)) return String(value)
    return String(Math.round(value * 10000) / 10000)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '' || trimmed === '—' || trimmed === 'null') return '—'
    const enumerated = ENUMS[trimmed]
    if (enumerated) return enumerated
    const termed = termOf(trimmed)
    if (termed !== trimmed) return termed
    const unit = UNIT_NAMES[trimmed]
    if (unit) return unit
    const payout = PAYOUT_NAMES[trimmed]
    if (payout) return payout
    const named = nameOf(trimmed)
    if (named && named !== trimmed && /[\u4e00-\u9fff]/.test(named)) return named
    if (depth < 2 && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
      try {
        return describe(JSON.parse(trimmed) as unknown, nameOf, depth + 1)
      } catch {
        if (/"op"|"args"/.test(trimmed)) return '公式已更新'
        const cleaned = trimmed.replace(/[{}\[\]"]/g, ' ').replace(/\s+/g, ' ').trim()
        return cleaned || '内容较长'
      }
    }
    return trimmed
  }
  if (depth > 3) return '内容较长'
  if (Array.isArray(value)) {
    if (value.length === 0) return '—'
    const parts = value.slice(0, 6).map(item => describe(item, nameOf, depth + 1))
    return parts.join('、') + (value.length > 6 ? ` 等 ${value.length} 项` : '')
  }
  if (!isRecord(value)) return '—'
  if (isAst(value)) return formulaText(value, nameOf) || '公式'
  if (typeof value.decision === 'string' && value.decision.trim()) return value.decision.trim()
  if (typeof value.name === 'string' && /[\u4e00-\u9fff]/.test(value.name) && Object.keys(value).length > 3) return value.name
  if (typeof value.target === 'string' && typeof value.path === 'string' && Object.keys(value).length <= 2) {
    const obj = objectLabel(value.target, id => {
      const named = nameOf(id)
      return named === id ? undefined : named
    })
    const field = fieldLabel(value.path).label
    if (obj.name === '对象' || obj.name === '目标值') return `从另一处复制${field}`
    return `与${obj.name}的${field}相同`
  }
  if (typeof value.grade === 'string' && ('above' in value || 'atMost' in value)) {
    return `${value.grade} ${describe(value.above, nameOf, depth + 1)}–${describe(value.atMost, nameOf, depth + 1)}`
  }
  const entries = Object.entries(value).filter(([key]) => !['meta', 'by', 'authorizedBy', 'at', 'provisional', 'decisionKey'].includes(key))
  if (entries.length === 0) return '—'
  const bits = entries.slice(0, 6).map(([key, item]) => {
    const label = fieldLabel(key).label
    const shown = describe(item, nameOf, depth + 1)
    return label === '字段' ? shown : `${label} ${shown}`
  })
  return bits.join('；') + (entries.length > 6 ? ' 等' : '')
}

/**
 * One value as business text. Objects become “字段 值” phrases, not JSON.
 * @param value - a log string, a patch value, or a diff leaf.
 * @param nameOf - object id → Chinese name; unknown ids should be returned unchanged.
 * @returns a string safe to put in the page body.
 */
export function describeValue(value: unknown, nameOf: (id: string) => string = nameOfDefault): string {
  return cap(describe(value, nameOf, 0))
}

/**
 * First tab that has something to show.
 * Order: pending proposals, change log, deviations, version compare.
 * @param input.pendingProposals - proposals still waiting (待确认, including those missing a patch).
 * @param input.log - change-log rows.
 * @param input.deviations - registered weight deviations.
 * @returns the tab to open when the user has not chosen one.
 */
export function defaultChangesTab(input: { pendingProposals: number; log: number; deviations: number }): ChangesTab {
  if (input.pendingProposals > 0) return 'proposals'
  if (input.log > 0) return 'log'
  if (input.deviations > 0) return 'deviations'
  return 'compare'
}

/**
 * Which tab to render before the user (or another view) has committed a choice.
 * The store's initial value is `deviations`; that is not a choice.
 * @param storeTab - the workbench tab.
 * @param preferred - {@link defaultChangesTab}.
 * @param committed - true after the user picks a tab, or after the initial choice was written back.
 * @returns the tab to show.
 */
export function visibleChangesTab(storeTab: ChangesTab, preferred: ChangesTab, committed: boolean): ChangesTab {
  if (!committed && storeTab === 'deviations') return preferred
  return storeTab
}

/**
 * A proposal the analyst still has to answer.
 * @param status - proposal status.
 * @returns true for 待确认 and 缺修改操作.
 */
export function isPendingStatus(status: string): boolean {
  return status === 'pending' || status === 'needs-patch'
}

/**
 * Signed fixed-point text. Zero and missing values have no sign.
 * @param n - the delta.
 * @param digits - fraction digits.
 * @returns `+1.20`, `-0.40`, `0.00`, or —.
 */
export function signedNumber(n: number | null, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return '—'
  if (round(n, digits) === 0) return formatNumber(0, digits)
  // ui-guidelines 4.11 差值: signed, “−” for negative
  return `${n > 0 ? '+' : ''}${formatNumber(n, digits)}`
}

/**
 * Colour class for a delta. Zero is neutral.
 * @param n - the delta.
 * @returns `up`, `down`, or undefined.
 */
export function deltaTone(n: number | null): 'up' | 'down' | undefined {
  if (n == null || !Number.isFinite(n) || n === 0) return undefined
  return n > 0 ? 'up' : 'down'
}

/**
 * Fixed-point text for a table cell.
 * @param n - the number.
 * @param digits - fraction digits.
 * @returns the text, or — when missing.
 */
export function fixedNumber(n: number | null, digits = 2): string {
  return formatNumber(n, digits)
}
