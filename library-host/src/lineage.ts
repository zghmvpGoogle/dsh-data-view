// Column lineage for dsaLibrary.lineage: a formula with openable references, or the table and columns a
// measure, parameter or the station list is read from.
//
// Formula tokens follow scripts/library/formula-display.mjs (operators, precedence, min(a, b)); a `{ref}`
// becomes `{text: name, ref: id}` instead of a bare name. The query text follows measureSql() in
// datasource/src/loader.ts for the non-daily case. Keep that shape in sync — this package does not import
// @dsa/datasource.
import type { ProposalService } from './proposals.ts'
import type { RunStore } from './runs.ts'
import type { LibraryStore } from './store.ts'
import type { FormulaToken, LibraryDoc, LineageKind, LineageNode, LineageRef, LineageSource, ObjectKind } from './types.ts'

const KIND_LABEL: Record<LineageKind, string> = {
  metric: '指标', measure: '度量', scoringRule: '考核项计分', aggregation: '总分', gradeRule: '评级',
  payoutRule: '奖惩', override: '覆盖规则', target: '目标值', param: '参数', station: '站点',
}

const UNIT: Record<string, string> = { ratio: '%', order: '单', minute: '分钟', score: '分' }
const AGGREGATION: Record<string, string> = { count: '计数', sum: '求和', avg: '平均', mean: '平均', min: '最小', max: '最大' }
const CATEGORY: Record<string, string> = { weight: '权重项', adjust: '调分项', grade: '调级项' }
const TEMPLATE: Record<string, string> = {
  piecewise_linear: '分段线性', ratio_to_target: '达成率比例', range_to_adjust: '区间加减分', rule_table: '规则表',
  daily_breach_penalty: '按日扣分', per_event_penalty: '按次扣分', volume_incentive: '单量激励', grade_adjust: '调级',
}

/** Operators and precedence, copied from scripts/library/formula-display.mjs. */
const SYMBOL: Record<string, string> = { add: ' + ', sub: ' − ', mul: ' × ', div: ' ÷ ' }
const PRECEDENCE: Record<string, number> = { add: 1, sub: 1, mul: 2, div: 2 }

type Fact = { label: string; value: string }

/** Double-quote an identifier the way datasource quoteIdent does. */
function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

/**
 * The query measureSql(row) builds when daily is false.
 * A mapping that already has `sql` is returned as-is. Incomplete rows yield an empty string instead of throwing,
 * so a draft mapping can still be shown.
 */
function measureSql(row: Record<string, any>): string {
  if (typeof row.sql === 'string' && row.sql) return row.sql
  if (!row.table || !row.value || !row.keyColumn) return ''
  const key = quoteIdent(String(row.keyColumn))
  const table = quoteIdent(String(row.table))
  const where: string[] = []
  if (row.monthColumn) {
    where.push(`${quoteIdent(String(row.monthColumn))} = {period}`)
  } else if (row.dateColumn) {
    const date = quoteIdent(String(row.dateColumn))
    where.push(`${date} >= {from}`)
    where.push(`${date} <= {to}`)
  } else {
    return ''
  }
  if (row.filter) where.push(`(${row.filter})`)
  return `select ${key} as key, ${row.value} as value from ${table} where ${where.join(' and ')} group by ${key}`
}

/** `"..."` identifiers in appearance order, duplicates dropped. */
function quotedIdents(...texts: unknown[]): string[] {
  const out: string[] = []
  for (const text of texts) {
    if (typeof text !== 'string') continue
    for (const match of text.matchAll(/"([^"]*)"/g)) {
      const name = match[1]
      if (name && !out.includes(name)) out.push(name)
    }
  }
  return out
}

function precOf(node: any): number {
  return (node && typeof node === 'object' ? PRECEDENCE[node.op] : undefined) ?? 3
}

/** AST → formula tokens. Concatenating `text` equals formulaDisplay(ast, nameOf). */
function formulaTokens(ast: any, nameOf: (id: string) => string): FormulaToken[] {
  const show = (node: any): FormulaToken[] => {
    if (node == null || typeof node !== 'object') throw new Error(`公式节点的运算符未知：${JSON.stringify(node)}`)
    if (node.ref !== undefined) return [{ text: nameOf(String(node.ref)), ref: String(node.ref) }]
    if (node.const !== undefined) return [{ text: String(node.const) }]
    if (node.op === 'min') {
      const args: any[] = node.args ?? []
      const parts: FormulaToken[] = [{ text: 'min(' }]
      args.forEach((arg, i) => {
        if (i > 0) parts.push({ text: ', ' })
        parts.push(...show(arg))
      })
      parts.push({ text: ')' })
      return parts
    }
    const symbol = SYMBOL[node.op]
    if (!symbol) throw new Error(`公式节点的运算符未知：${JSON.stringify(node.op)}`)
    const args: any[] = node.args ?? []
    const parts: FormulaToken[] = []
    args.forEach((arg, i) => {
      if (i > 0) parts.push({ text: symbol })
      const inner = show(arg)
      // Left operand: brackets only when it binds weaker. Right operands of a non-associative
      // operator (− ÷), and a ÷ under ×, also need brackets at equal precedence.
      const weaker = precOf(arg) < precOf(node)
      const equalOnRight = i > 0 && precOf(arg) === precOf(node) && (node.op === 'sub' || node.op === 'div' || (node.op === 'mul' && arg?.op === 'div'))
      if (weaker || equalOnRight) parts.push({ text: '(' }, ...inner, { text: ')' })
      else parts.push(...inner)
    })
    return parts
  }
  return show(ast)
}

/** `{param: 'X'}` names in a scoring-rule params tree, first occurrence wins. */
function paramNames(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) paramNames(item, out)
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record.param === 'string' && record.param && !out.includes(record.param)) out.push(record.param)
    for (const child of Object.values(record)) paramNames(child, out)
  }
  return out
}

function parseParamId(id: string): { ruleId: string; name: string } | null {
  if (!id.startsWith('param:')) return null
  const rest = id.slice('param:'.length)
  const split = rest.indexOf(':')
  if (split <= 0 || split >= rest.length - 1) return null
  return { ruleId: rest.slice(0, split), name: rest.slice(split + 1) }
}

/** Drop whitespace and parenthetical units (`配送准时率（%）` → `配送准时率`). */
function normalizeLabel(label: string): string {
  return label.replace(/[\s\u3000]+/g, '').replace(/[（(][^）)]*[）)]/g, '')
}

/**
 * Map a table header to a lineage id.
 * Whitespace and units in parentheses are stripped, then the label is matched in order: station, total,
 * grade, scoring-rule item + 得分, metric name/aliases, measure name/aliases, scoring-rule item.
 * @returns the id, or null when nothing matches.
 */
/**
 * The payout rule a station's bonus or penalty comes from: the per-station total (or the first allocation) for the
 * bonus, the first penalty rule for the penalty.
 */
export function payoutFor(doc: LibraryDoc, which: 'bonus' | 'penalty'): string | null {
  const rules: any[] = Array.isArray(doc.payoutRules) ? doc.payoutRules : []
  const found = which === 'bonus'
    ? rules.find(r => /station_total$/.test(String(r?.id))) ?? rules.find(r => r?.kind === 'bonus_allocation')
    : rules.find(r => r?.kind === 'penalty')
  return found?.id ? String(found.id) : null
}

export function resolveColumn(doc: LibraryDoc, label: string): string | null {
  const text = normalizeLabel(label)
  if (!text) return null
  if (text === '站点' || text === '站点名称' || text === '站点名') return 'station'
  if ((text === '总分' || text === '总得分') && doc.aggregation?.id) return String(doc.aggregation.id)
  const grade = doc.gradeRules?.[0]
  if ((text === '评级' || text === '等级') && grade?.id) return String(grade.id)
  if (text === '奖金' || text === '奖金净额') return payoutFor(doc, 'bonus')
  if (text === '扣罚' || text === '罚款') return payoutFor(doc, 'penalty')
  // A bare name is the value column (metric, then measure); `…得分` or an item name only the rule has is the score column.
  const rule = (match: (item: string) => boolean): string | null => {
    for (const r of doc.scoringRules ?? []) {
      const item = typeof r?.item === 'string' ? normalizeLabel(r.item) : ''
      if (item && r.id && match(item)) return String(r.id)
    }
    return null
  }
  return rule(item => text === `${item}得分`) ?? matchNamed(doc.metrics, text) ?? matchNamed(doc.measures, text) ?? rule(item => text === item)
}

function matchNamed(list: any[] | undefined, text: string): string | null {
  for (const object of list ?? []) {
    if (!object?.id) continue
    const names = [object.name, ...(Array.isArray(object.aliases) ? object.aliases : [])]
    if (names.some(name => typeof name === 'string' && normalizeLabel(name) === text)) return String(object.id)
  }
  return null
}

function fact(label: string, value: unknown): Fact | null {
  if (value === null || value === undefined) return null
  const text = typeof value === 'string' ? value : String(value)
  if (!text) return null
  return { label, value: text }
}

function facts(...items: (Fact | null)[]): Fact[] {
  return items.filter((item): item is Fact => item !== null)
}

function quoteOf(text: unknown): string | undefined {
  if (typeof text !== 'string' || !text) return undefined
  return text.length > 60 ? `${text.slice(0, 60)}…` : text
}

function unitOf(kind: LineageKind, object: any): string | undefined {
  if (kind === 'scoringRule' || kind === 'aggregation') return '分'
  const raw = object?.unit
  if (typeof raw !== 'string' || !raw) return undefined
  return UNIT[raw] ?? raw
}

function directionFact(direction: unknown): Fact | null {
  if (direction === 'higher') return { label: '方向', value: '越高越好' }
  if (direction === 'lower') return { label: '方向', value: '越低越好' }
  return null
}

function templateName(template: unknown): string {
  if (typeof template !== 'string' || !template) return String(template ?? '')
  return TEMPLATE[template] ?? template
}

/** Drop a leading `总得分 =` / `总分 =` (optional space around =). */
function stripTotalPrefix(text: string): string {
  return text.replace(/^(?:总得分|总分)\s*=\s*/, '')
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return String(value)
  if (typeof value === 'object') {
    const node = value as Record<string, any>
    if (typeof node.param === 'string') return node.param
    if (node.const !== undefined) return String(node.const)
    if ((node.op === 'mul' || node.op === 'add') && Array.isArray(node.args)) {
      return node.args.map(formatValue).join(node.op === 'mul' ? '*' : '+')
    }
    try { return JSON.stringify(value) } catch { return '' }
  }
  return String(value)
}

function groupText(group: unknown): string {
  if (!group || typeof group !== 'object') return ''
  return Object.entries(group as Record<string, unknown>).map(([key, value]) => `${key} ${value}`).join('、')
}

function targetDescription(object: any): string {
  const group = groupText(object?.group)
  const value = formatValue(object?.value)
  return [group, value].filter(Boolean).join('：')
}

function mappingState(row: Record<string, any>): string {
  if (row.verification?.state === 'verified') return '已验证'
  if (row.state === 'confirmed') return '已映射'
  return '草稿'
}

function verificationOf(row: Record<string, any>): LineageSource['verification'] | undefined {
  const verification = row.verification
  if (!verification || verification.state !== 'verified') return undefined
  return {
    ...(typeof verification.dataset === 'string' ? { dataset: verification.dataset } : {}),
    ...(typeof verification.at === 'string' ? { at: verification.at } : {}),
    ...(typeof verification.rows === 'number' ? { rows: verification.rows } : {}),
    ...(typeof verification.nulls === 'number' ? { nulls: verification.nulls } : {}),
    ...(typeof verification.matchesTruth === 'boolean' ? { matchesTruth: verification.matchesTruth } : {}),
  }
}

function clip(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n)}…` : text
}

/**
 * Builds one lineage node: formula tokens for a computed object, or the field mapping a leaf is read with.
 * `node` returns null when the version or the object is unknown.
 */
export class LineageService {
  private readonly store: LibraryStore
  private readonly runStore: RunStore
  private readonly proposals: ProposalService

  constructor(store: LibraryStore, runStore: RunStore, proposals: ProposalService) {
    this.store = store
    this.runStore = runStore
    this.proposals = proposals
  }

  /**
   * @param versionId - library version id.
   * @param id - library object id, `station`, or `param:<ruleId>:<name>`.
   * @returns the node, or null when the version or object is unknown.
   */
  async node(versionId: string, id: string): Promise<LineageNode | null> {
    const entry = this.store.entry(versionId)
    const doc = entry ? this.store.doc(versionId) : null
    if (!entry || !doc) return null
    if (id === 'station') return this.station(entry.versionId, entry.period, doc)
    // Aliases for tables that know the column but not the library's object id.
    if (id === 'total' && doc.aggregation?.id) return this.node(versionId, String(doc.aggregation.id))
    if (id === 'grade' && doc.gradeRules?.[0]?.id) return this.node(versionId, String(doc.gradeRules[0].id))
    if (id === 'bonus' || id === 'penalty') {
      const rule = payoutFor(doc, id)
      return rule ? this.node(versionId, rule) : null
    }
    const param = parseParamId(id)
    if (param) return this.param(entry.versionId, entry.period, doc, id, param.ruleId, param.name)
    const found = this.store.objects(doc).find(item => item.object?.id === id)
    if (!found || found.kind === 'entity' || found.kind === 'testCase') return null
    switch (found.kind) {
      case 'metric': return this.metric(entry.versionId, entry.period, doc, found.object)
      case 'measure': return this.measure(entry.versionId, entry.period, doc, found.object)
      case 'scoringRule': return this.scoring(entry.versionId, entry.period, doc, found.object)
      case 'aggregation': return this.aggregation(entry.versionId, entry.period, doc, found.object)
      case 'gradeRule': return this.grade(entry.versionId, entry.period, doc, found.object)
      case 'payoutRule': return this.payout(entry.versionId, entry.period, doc, found.object)
      case 'override': return this.override(entry.versionId, entry.period, doc, found.object)
      case 'target': return this.target(entry.versionId, entry.period, doc, found.object)
      default: return null
    }
  }

  private async metric(versionId: string, period: string, doc: LibraryDoc, object: any): Promise<LineageNode> {
    const name = this.objectName(doc, 'metric', object)
    const ast = object.formula?.ast
    const display = object.formula?.display
    let formula: FormulaToken[] | undefined
    if (ast) formula = [{ text: name }, { text: ' = ' }, ...formulaTokens(ast, id => this.nameOfId(doc, id))]
    else if (typeof display === 'string') formula = [{ text: name }, { text: ' = ' }, { text: display }]
    const seen: string[] = []
    for (const token of formula ?? []) if (token.ref && !seen.includes(token.ref)) seen.push(token.ref)
    for (const dep of object.dependencies ?? []) if (typeof dep === 'string' && !seen.includes(dep)) seen.push(dep)
    return this.finish(versionId, period, doc, {
      id: object.id, kind: 'metric', name, object, viewKind: 'metric', formula,
      description: typeof object.definition === 'string' ? object.definition : undefined,
      facts: facts(
        fact('统计口径', object.scope),
        fact('时间范围', object.timeScope),
        fact('粒度', object.granularity),
        directionFact(object.direction),
      ),
      inputs: this.refs(doc, seen),
      unit: unitOf('metric', object),
    })
  }

  private async measure(versionId: string, period: string, doc: LibraryDoc, object: any): Promise<LineageNode> {
    const row = (await this.mappings()).find(item => item?.kind === 'measure' && item.target === object.id)
    return this.finish(versionId, period, doc, {
      id: object.id, kind: 'measure', name: this.objectName(doc, 'measure', object), object, viewKind: 'measure',
      description: typeof object.filter === 'string' ? object.filter : undefined,
      facts: facts(fact('统计方式', typeof object.aggregation === 'string' ? (AGGREGATION[object.aggregation] ?? object.aggregation) : undefined)),
      inputs: [],
      source: await this.sourceOf(row, typeof row?.sql === 'string' && row.sql ? 'sql' : 'query'),
      unit: unitOf('measure', object),
    })
  }

  private async scoring(versionId: string, period: string, doc: LibraryDoc, object: any): Promise<LineageNode> {
    const item = typeof object.item === 'string' && object.item ? object.item : this.objectName(doc, 'scoringRule', object)
    const metricId = typeof object.metric === 'string' ? object.metric : ''
    const metricName = metricId ? this.nameOfId(doc, metricId) : ''
    const names = paramNames(object.params)
    const formula: FormulaToken[] = [
      { text: `${item}得分` },
      { text: ' = ' },
      { text: `${templateName(object.template)}(` },
      ...(metricId ? [{ text: metricName, ref: metricId }] : []),
      ...names.flatMap(name => [{ text: '、' }, { text: name, ref: `param:${object.id}:${name}` }]),
      { text: ')' },
    ]
    const inputs: LineageRef[] = []
    if (metricId) inputs.push(this.ref(doc, metricId) ?? { id: metricId, name: metricName || metricId, kind: 'metric' })
    for (const name of names) inputs.push({ id: `param:${object.id}:${name}`, name: `参数 ${name}`, kind: 'param' })
    for (const child of object.params?.items ?? []) {
      const id = child?.metric
      if (typeof id !== 'string' || inputs.some(input => input.id === id)) continue
      inputs.push(this.ref(doc, id) ?? { id, name: this.nameOfId(doc, id), kind: 'metric' })
    }
    const { ruleText } = await this.proposals.pipeline()
    return this.finish(versionId, period, doc, {
      id: object.id, kind: 'scoringRule', name: item, object, viewKind: 'scoringRule', formula,
      description: ruleText(object, {}),
      facts: facts(
        fact('类别', typeof object.category === 'string' ? (CATEGORY[object.category] ?? object.category) : undefined),
        typeof object.weight === 'number' ? { label: '权重', value: `${object.weight} 分` } : null,
      ),
      inputs,
      unit: '分',
    })
  }

  private async aggregation(versionId: string, period: string, doc: LibraryDoc, object: any): Promise<LineageNode> {
    const raw = typeof object.formulaDecided === 'string' && object.formulaDecided
      ? object.formulaDecided
      : typeof object.totalFormula === 'string' ? object.totalFormula : ''
    const inputs: LineageRef[] = (doc.scoringRules ?? []).flatMap(rule => {
      if (!rule?.id) return []
      const name = typeof rule.item === 'string' && rule.item ? rule.item : String(rule.name ?? rule.id)
      return [{ id: String(rule.id), name, kind: 'scoringRule' as const }]
    })
    return this.finish(versionId, period, doc, {
      id: object.id, kind: 'aggregation', name: '总分', object, viewKind: 'aggregation',
      formula: [{ text: '总分' }, { text: ' = ' }, { text: stripTotalPrefix(raw) }],
      facts: facts(fact('权重合计', object.weightSum)),
      inputs,
      unit: '分',
    })
  }

  private async grade(versionId: string, period: string, doc: LibraryDoc, object: any): Promise<LineageNode> {
    const aggId = typeof doc.aggregation?.id === 'string' ? doc.aggregation.id : ''
    const formula: FormulaToken[] = [
      { text: '评级' }, { text: ' = ' }, { text: '按 ' },
      aggId ? { text: '总分', ref: aggId } : { text: '总分' },
      { text: ' 对照分组目标线和安全线' },
    ]
    const lines: Fact[] = []
    for (const line of object.lines ?? []) {
      const label = groupText(line?.group)
      if (!label) continue
      lines.push({ label, value: `目标线 ${line.targetLine ?? '—'} · 安全线 ${line.safetyLine ?? '—'}` })
    }
    const grades = (object.grades ?? [])
      .filter((grade: any) => grade && (grade.name || grade.rule))
      .map((grade: any) => `${grade.name ?? ''}：${grade.rule ?? ''}`)
    return this.finish(versionId, period, doc, {
      id: object.id, kind: 'gradeRule', name: this.objectName(doc, 'gradeRule', object), object, viewKind: 'gradeRule',
      formula,
      description: grades.length ? grades.join('；') : undefined,
      facts: [...facts(fact('分组', object.groupBy)), ...lines],
      inputs: aggId ? [{ id: aggId, name: '总分', kind: 'aggregation' }] : [],
    })
  }

  private async payout(versionId: string, period: string, doc: LibraryDoc, object: any): Promise<LineageNode> {
    const name = typeof object.name === 'string' && object.name ? object.name : ''
    const note = typeof object.formula === 'string' ? object.formula : typeof object.description === 'string' ? object.description : ''
    return this.finish(versionId, period, doc, {
      id: object.id, kind: 'payoutRule', name: this.objectName(doc, 'payoutRule', object), object, viewKind: 'payoutRule',
      description: [name, note].filter(Boolean).join('：') || undefined,
      facts: [],
      inputs: this.refs(doc, [object.machine?.gradeRule, object.machine?.weight]),
    })
  }

  private async override(versionId: string, period: string, doc: LibraryDoc, object: any): Promise<LineageNode> {
    const condition = typeof object.condition === 'string' ? object.condition : ''
    const change = typeof object.change?.text === 'string' ? object.change.text : ''
    return this.finish(versionId, period, doc, {
      id: object.id, kind: 'override', name: this.objectName(doc, 'override', object), object, viewKind: 'override',
      description: [condition, change].filter(Boolean).join('；') || undefined,
      facts: [],
      inputs: this.refs(doc, object.targets ?? []),
    })
  }

  private async target(versionId: string, period: string, doc: LibraryDoc, object: any): Promise<LineageNode> {
    return this.finish(versionId, period, doc, {
      id: object.id, kind: 'target', name: this.objectName(doc, 'target', object), object, viewKind: 'target',
      description: targetDescription(object) || undefined,
      facts: [],
      inputs: this.refs(doc, [object.metric]),
    })
  }

  private async station(versionId: string, period: string, doc: LibraryDoc): Promise<LineageNode> {
    const rows = await this.mappings()
    const row = rows.find(item => item?.kind === 'entity' && item.target === 'station') ?? rows.find(item => item?.kind === 'entity')
    const entity = this.store.objects(doc).find(item => item.kind === 'entity' && item.object?.id === 'station')
    return this.finish(versionId, period, doc, {
      id: 'station', kind: 'station', name: '站点',
      ...(entity ? { object: entity.object, viewKind: 'entity' as const } : {}),
      facts: [],
      inputs: [],
      source: await this.sourceOf(row, 'sql'),
    })
  }

  private async param(versionId: string, period: string, doc: LibraryDoc, id: string, ruleId: string, name: string): Promise<LineageNode | null> {
    const rule = (doc.scoringRules ?? []).find(item => item?.id === ruleId)
    if (!rule) return null
    const known = paramNames(rule.params)
    const row = (await this.mappings()).find(item => item?.kind === 'param' && item.rule === ruleId && item.name === name)
    if (!known.includes(name) && !row) return null
    const targetFact = !row ? this.targetFact(doc, typeof rule.metric === 'string' ? rule.metric : undefined) : null
    return this.finish(versionId, period, doc, {
      id, kind: 'param', name: `参数 ${name}`,
      facts: facts(targetFact),
      inputs: [],
      source: await this.sourceOf(row, typeof row?.sql === 'string' && row.sql ? 'sql' : 'query'),
    })
  }

  private targetFact(doc: LibraryDoc, metricId: string | undefined): Fact | null {
    if (!metricId) return null
    const value = (doc.targets ?? [])
      .filter(item => item?.metric === metricId)
      .map(item => targetDescription(item))
      .filter(Boolean)
      .join('；')
    return value ? { label: '目标值', value } : null
  }

  private async sourceOf(row: Record<string, any> | undefined, shape: 'query' | 'sql'): Promise<LineageSource | null> {
    if (!row) return null
    const status = await this.runStore.dataSource()
    const sql = shape === 'sql'
      ? (typeof row.sql === 'string' ? row.sql : '')
      : measureSql(row)
    // In a whole query, the identifiers after from / join are tables, the rest are columns.
    const tables = shape === 'sql' && typeof row.sql === 'string' ? [...new Set([...row.sql.matchAll(/\b(?:from|join)\s+(?:"([^"]+)"|([^\s"(),]+))/gi)].map(m => (m[1] ?? m[2])!))] : []
    const columns = shape === 'sql' ? quotedIdents(row.sql).filter(name => !tables.includes(name)) : quotedIdents(row.value, row.filter)
    const source: LineageSource = {
      dataSource: status.label,
      synthetic: status.synthetic,
      sample: status.kind === 'sample',
      columns,
      sql,
      state: mappingState(row),
    }
    if (tables.length) source.table = tables.join('、')
    if (shape === 'query') {
      if (typeof row.table === 'string') source.table = row.table
      if (typeof row.value === 'string') source.expression = row.value
      if (typeof row.keyColumn === 'string') source.keyColumn = row.keyColumn
      if (typeof row.dateColumn === 'string') source.dateColumn = row.dateColumn
      if (typeof row.monthColumn === 'string') source.monthColumn = row.monthColumn
      if (typeof row.filter === 'string' && row.filter) source.filter = row.filter
    }
    if (typeof row.window?.cutoffDay === 'number') source.window = `上月 ${row.window.cutoffDay + 1} 日至本月 ${row.window.cutoffDay} 日`
    if (typeof row.period === 'string' && row.period) source.period = row.period
    if (typeof row.note === 'string' && row.note) source.note = row.note
    const verification = verificationOf(row)
    if (verification) source.verification = verification
    return source
  }

  private async mappings(): Promise<Record<string, any>[]> {
    const rows = await this.runStore.mappings()
    return Array.isArray(rows) ? rows : []
  }

  private finish(versionId: string, period: string, doc: LibraryDoc, spec: {
    id: string
    kind: LineageKind
    name: string
    object?: any
    viewKind?: ObjectKind
    // `| undefined` so callers may pass a missing optional without omitting the key (exactOptionalPropertyTypes).
    formula?: FormulaToken[] | undefined
    description?: string | undefined
    facts: Fact[]
    inputs: LineageRef[]
    source?: LineageSource | null
    unit?: string | undefined
  }): LineageNode {
    const view = spec.object && spec.viewKind ? this.store.view(versionId, doc, spec.viewKind, spec.object) : null
    const quote = quoteOf(view?.sources[0]?.text)
    const node: LineageNode = {
      versionId, id: spec.id, kind: spec.kind, kindLabel: KIND_LABEL[spec.kind], name: spec.name,
      facts: spec.facts, inputs: spec.inputs,
      provisional: view?.provisional ?? false,
      decisions: this.decisionTitles(period, view?.decisionKeys ?? []),
    }
    if (spec.unit) node.unit = spec.unit
    if (spec.formula) node.formula = spec.formula
    if (spec.description) node.description = spec.description
    // A source cell that only repeats the name (a table header of the scheme) adds nothing.
    if (quote && quote !== spec.name) node.quote = quote
    if (spec.source !== undefined) node.source = spec.source
    return node
  }

  private decisionTitles(period: string, keys: readonly string[]): string[] {
    const table = this.store.decisions(period)
    const lists = [...(table?.decisions ?? []), ...(table?.interpretations ?? [])]
    return keys.map(key => {
      const hit = lists.find(item => item?.key === key)
      return typeof hit?.title === 'string' && hit.title ? hit.title : key
    })
  }

  private refs(doc: LibraryDoc, ids: unknown[]): LineageRef[] {
    const out: LineageRef[] = []
    for (const id of ids) {
      if (typeof id !== 'string' || !id || out.some(item => item.id === id)) continue
      const ref = this.ref(doc, id)
      if (ref) out.push(ref)
    }
    return out
  }

  private ref(doc: LibraryDoc, id: string): LineageRef | null {
    const found = this.store.objects(doc).find(item => item.object?.id === id)
    if (!found || found.kind === 'entity' || found.kind === 'testCase') return null
    return { id, name: this.objectName(doc, found.kind, found.object), kind: found.kind }
  }

  private nameOfId(doc: LibraryDoc, id: string): string {
    const found = this.store.objects(doc).find(item => item.object?.id === id)
    return found ? this.objectName(doc, found.kind, found.object) : id
  }

  private objectName(doc: LibraryDoc, kind: ObjectKind, object: any): string {
    if (kind === 'aggregation') return '总分'
    if (kind === 'gradeRule') {
      if (typeof object?.name === 'string' && object.name) return object.name
      if (object?.id === 'grade_monthly') return '月度评级'
      if (object?.id === 'grade_special_day') return '特殊日评级'
      return '评级'
    }
    if (kind === 'payoutRule') {
      if (typeof object?.name === 'string' && object.name) return object.name
      if (typeof object?.formula === 'string' && object.formula) return clip(object.formula, 18)
      return String(object?.id ?? '奖惩')
    }
    if (kind === 'scoringRule') return String(object?.item ?? object?.name ?? object?.id ?? '')
    if (kind === 'target') return targetName(doc, object)
    return String(object?.name ?? object?.item ?? object?.id ?? '')
  }
}

function targetName(doc: LibraryDoc, target: any): string {
  if (typeof target?.name === 'string' && target.name) return target.name
  const metric = (doc.metrics ?? []).find(item => item?.id === target?.metric)
  const metricName = metric?.name ?? (typeof target?.metric === 'string' ? target.metric : '目标值')
  const group = target?.group && typeof target.group === 'object' ? Object.values(target.group).map(value => String(value)).join('') : ''
  const tier = typeof target?.tier === 'number' ? `${target.tier}分档` : ''
  return [metricName, group, tier].filter(Boolean).join(' ')
}
