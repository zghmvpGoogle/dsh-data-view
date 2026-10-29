// Pure checks behind the guards: functions of tool arguments, library documents and mapping rows, free of dsh
// dependencies, so tests call them directly and index.ts only wires them to hooks. Messages are written for the
// model (it reads them as the tool error) and say what to do instead.
import type { LibraryStore } from '@dsa/library-host/store'
import type { LibraryDoc, LibraryIndexEntry, Proposal } from '@dsa/library-host/client'

/** Outcome of a check: `ok`, or a refusal with the message the model sees. */
export interface Verdict { ok: boolean; message?: string }

const ALLOW: Verdict = { ok: true }
const refuse = (message: string): Verdict => ({ ok: false, message })

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const norm = (s: unknown): string => String(s ?? '').replace(/\s+/g, '').toLowerCase()
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** A library version with its document. */
export interface Version { entry: LibraryIndexEntry; doc: LibraryDoc }

/** The library arrays whose objects carry a name and an id. */
const ARRAYS = ['entities', 'measures', 'metrics', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules'] as const

/** Every object of a library document. */
function objectsOf(doc: LibraryDoc): any[] {
  return [...ARRAYS.flatMap(key => (doc as any)[key] ?? []), ...(doc.aggregation ? [doc.aggregation] : [])]
}

const cityOf = (entry: LibraryIndexEntry): string => entry.scope.values.join('、')

// ---------------------------------------------------------------- metric_update: no direct edits of 口径

/** Fields that do not change what a number means: they may be edited directly (they land in the annotation file, not the library). */
export const FREE_FIELDS: readonly string[] = ['aliases', 'alias', 'note', 'notes', 'remark', 'comment', 'comments', 'tags', 'displayname', '别名', '备注', '注释', '标签', '展示名', '显示名']

/** Fields that define the 口径: formula, definition, filter, scope, targets, anchors, weights, direction and what hangs off them. */
export const SCOPE_FIELDS: readonly string[] = [
  'formula', 'definition', 'filter', 'scope', 'timescope', 'granularity', 'aggregation', 'dependencies', 'direction', 'unit',
  'target', 'targets', 'value', 'values', 'anchors', 'params', 'weight', 'scorerange', 'template', 'tier', 'valuekind', 'group',
  'condition', 'change', 'priority', 'layer', 'lines', 'grades', 'rankmethod', 'machine', 'metric', 'entity', 'mapping',
  '公式', '定义', '口径', '过滤条件', '过滤', '范围', '适用范围', '时间范围', '粒度', '聚合', '依赖', '方向', '单位',
  '目标', '目标值', '阈值', '锚点', '权重', '分值', '分值区间', '模板', '参数', '条件',
]

/** The first segment of a field path, lower-cased: `formula.ast` → `formula`, `anchors[0].score` → `anchors`. */
const rootField = (field: string): string => field.trim().split(/[.[\s]/)[0]!.toLowerCase()

/**
 * `metric_update` may edit only fields that do not define the 口径 (aliases, notes, displayName). Everything else
 * goes through a decision proposal, which the user confirms and which is applied with tests and a rollback.
 */
export function checkMetricUpdate(args: Readonly<Record<string, unknown>>): Verdict {
  const field = text(args.field)
  const target = text(args.target)
  if (!field) return ALLOW
  const root = rootField(field)
  if (FREE_FIELDS.includes(root)) return ALLOW
  const known = SCOPE_FIELDS.includes(root)
  return refuse([
    known
      ? `metric_update 不能直接修改口径字段“${field}”${target ? `（${target}）` : ''}：公式、定义、过滤条件、范围、目标、锚点、权重、方向这类字段决定数字的含义，改动要有依据、能回滚、由用户确认。`
      : `metric_update 只能修改别名、备注和展示名这类不影响口径的字段，“${field}”不在其中，按口径字段处理。`,
    '请改走提案流程：先用 decision_get 查这个指标对应的决策和影响对象，再用 decision_propose 提交修改提案（写明用户的反馈和修改操作），用户在卡片上确认后由 decision_apply 应用。',
    '如果只是补充别名、备注或展示名，把 field 改成 aliases、notes 或 displayName 再调用。',
  ].join('\n'))
}

// ---------------------------------------------------------------- score_compute: no locked rules

/** A rule (or override) that must not be executed until an open issue is answered. */
export interface LockedRule { id: string; name: string; kind: 'scoringRule' | 'override'; versionId: string; city: string; reason: string; issueId?: number }

/** Suggestions that lock what an issue refers to (extraction guide: “确认前不得使用”). */
const LOCKING = /确认前(?:不得|不能|不可|禁止)(?:使用|执行|计算)/

/** The rules and overrides locked in a library: referenced by an open error issue whose suggestion locks them, or `meta.locked`. */
export function lockedRules({ entry, doc }: Version): LockedRule[] {
  const out = new Map<string, LockedRule>()
  const add = (object: any, kind: LockedRule['kind'], reason: string, issueId?: number) => {
    if (!out.has(object.id)) out.set(object.id, { id: object.id, name: object.item ?? object.name ?? object.id, kind, versionId: entry.versionId, city: cityOf(entry), reason, ...(issueId !== undefined ? { issueId } : {}) })
  }
  const rules = doc.scoringRules ?? [], overrides = doc.overrides ?? []
  for (const issue of doc.validationIssues ?? []) {
    if (issue.status === 'resolved' || issue.severity !== 'error' || !LOCKING.test(String(issue.suggestion ?? ''))) continue
    const reason = `疑点 #${issue.id}（${issue.location}）未解决，建议写明确认前不得使用`
    for (const ref of issue.refs ?? []) {
      const rule = rules.find((r: any) => r.id === ref), override = overrides.find((o: any) => o.id === ref)
      if (rule) add(rule, 'scoringRule', reason, issue.id)
      if (override) add(override, 'override', reason, issue.id)
    }
  }
  for (const rule of rules) if ((rule as any).meta?.locked === true) add(rule, 'scoringRule', '对象标记 meta.locked')
  for (const override of overrides) if ((override as any).meta?.locked === true) add(override, 'override', '对象标记 meta.locked')
  return [...out.values()]
}

/** What a `score_compute` call is about: rule ids or names, and/or a metric whose rules are meant. */
export interface ScoreTarget { rules?: string[]; metric?: string }

/** Rule ids a target names in one library: by id or item name, plus every rule of a named metric. */
function targetRules(doc: LibraryDoc, target: ScoreTarget): any[] {
  const wanted = (target.rules ?? []).map(norm)
  const metric = target.metric ? norm(target.metric) : ''
  const metrics = (doc.metrics ?? []).filter((m: any) => metric && [m.id, m.name, ...(m.aliases ?? [])].some(n => norm(n) === metric)).map((m: any) => m.id)
  return (doc.scoringRules ?? []).filter((r: any) => wanted.includes(norm(r.id)) || wanted.includes(norm(r.item)) || metrics.includes(r.metric) || (metric && norm(r.item) === metric))
}

/**
 * `score_compute` is refused when a rule it would execute is locked, or an override that targets that rule is.
 * A call that names no rule or metric cannot be matched to a rule, so it passes (the engine decides what runs).
 */
export function checkScoreCompute(versions: readonly Version[], target: ScoreTarget): Verdict & { locked: LockedRule[] } {
  const locked: LockedRule[] = []
  for (const version of versions) {
    const all = lockedRules(version)
    if (!all.length) continue
    const rules = targetRules(version.doc, target)
    for (const rule of rules) {
      const direct = all.find(l => l.id === rule.id)
      if (direct) { locked.push(direct); continue }
      const override = all.find(l => l.kind === 'override' && ((version.doc.overrides ?? []).find((o: any) => o.id === l.id)?.targets ?? []).includes(rule.id))
      if (override) locked.push({ ...override, reason: `${override.reason}；它覆盖规则 ${rule.id}` })
    }
  }
  if (!locked.length) return { ...ALLOW, locked }
  const lines = locked.map(l => `- ${l.city} · ${l.name}（${l.id}）：${l.reason}`)
  return {
    ...refuse([
      'score_compute 被拒绝：要执行的规则处于锁定状态，在对应疑点得到答复之前不得使用：',
      ...lines,
      '不要换个说法绕过。可以先用 decision_get 查这条疑点（例如 #编号），向用户说明要算哪些规则、锁定的原因，再决定：用户同意代确认的话，走 decision_propose 提案；否则只计算不受影响的规则。',
    ].join('\n')),
    locked,
  }
}

// ---------------------------------------------------------------- metric_compute: unverified mappings → 假设

/** A measure the metric depends on and why it is not verified. */
export interface UnverifiedMeasure { id: string; name: string; reason: 'unmapped' | 'unverified' }

/** What a metric_compute call rests on that nobody has verified. */
export interface MappingFinding { metric: { id: string; name: string } | null; requested: string; measures: UnverifiedMeasure[]; unknown: boolean }

/**
 * Whether a mapping row has been verified. Stage E writes `verification` onto the row; a verified row has
 * `state: "verified"` (a bare `"verified"` string or `verified: true` also count).
 */
export function isVerified(row: Record<string, any> | undefined): boolean {
  const v = row?.verification
  if (v === 'verified') return true
  return isRecord(v) && (v.state === 'verified' || v.verified === true)
}

/** Ids a formula tree refers to. */
function astRefs(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) node.forEach(n => astRefs(n, out))
  else if (isRecord(node)) {
    if (typeof node.ref === 'string') out.add(node.ref)
    for (const value of Object.values(node)) astRefs(value, out)
  }
  return out
}

/**
 * The measures a metric is built from (through nested metrics) whose field mapping is missing or not verified.
 * @returns null when the metric rests only on verified mappings.
 */
export function metricMappingFinding(versions: readonly Version[], mappings: readonly Record<string, any>[], requested: string): MappingFinding | null {
  const q = norm(requested)
  const bad = new Map<string, UnverifiedMeasure>()
  let metric: MappingFinding['metric'] = null
  for (const { doc } of versions) {
    const found = (doc.metrics ?? []).find((m: any) => [m.id, m.name, ...(m.aliases ?? [])].some(n => norm(n) === q))
    if (!found) continue
    metric ??= { id: found.id, name: found.name }
    const seen = new Set<string>()
    const visit = (m: any) => {
      if (seen.has(m.id)) return
      seen.add(m.id)
      for (const dep of new Set<string>([...(m.dependencies ?? []), ...astRefs(m.formula?.ast)])) {
        const measure = (doc.measures ?? []).find((x: any) => x.id === dep)
        const nested = (doc.metrics ?? []).find((x: any) => x.id === dep)
        if (nested) visit(nested)
        else if (measure) {
          const rows = mappings.filter(r => r.kind === 'measure' && r.target === measure.id)
          if (!rows.some(isVerified)) bad.set(measure.id, { id: measure.id, name: measure.name ?? measure.id, reason: rows.length ? 'unverified' : 'unmapped' })
        }
      }
    }
    visit(found)
  }
  if (!metric) return { metric: null, requested, measures: [], unknown: true }
  return bad.size ? { metric, requested, measures: [...bad.values()], unknown: false } : null
}

/** The reason lines of a finding, as shown in the label. */
export function findingReasons(finding: MappingFinding): string[] {
  if (finding.unknown) return [`指标“${finding.requested}”不在指标库里，口径无法核对`]
  return finding.measures.map(m => `度量“${m.name}”${m.reason === 'unmapped' ? '还没有字段映射' : '的字段映射还没有通过试算验证（主数据库映射文件的 verification）'}`)
}

/** Replace the tag of every computed number below `node` with `assumed`; traces are kept. */
function retag(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(retag)
  if (!isRecord(node)) return node
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node)) out[key] = retag(value)
  if (typeof out.v === 'number' && out.tag === 'computed') out.tag = 'assumed'
  return out
}

/**
 * Label a settled metric_compute value (`{ model, meta }`) as an assumption: the model text gets `label: "assumed"`
 * and the reasons, the card meta gets a fact, the `assumption` status and `assumed` tags on its numbers.
 */
export function labelAssumed(value: unknown, finding: MappingFinding): unknown {
  if (!isRecord(value)) return value
  const reasons = findingReasons(finding)
  const label = `假设：${reasons.join('；')}。结果只能作为假设使用，在结论的“假设与口径”里写明，并建议先走映射验证。`
  const model = isRecord(value.model) ? value.model : {}
  const meta = isRecord(value.meta) ? (retag(value.meta) as Record<string, unknown>) : undefined
  const facts = meta && Array.isArray(meta.facts) ? meta.facts : []
  return {
    ...value,
    model: { ...model, ...(model.label !== undefined ? { labelBefore: model.label } : {}), label: 'assumed', assumption: label, unverifiedMeasures: finding.measures },
    ...(meta ? {
      meta: {
        ...meta, status: 'assumption',
        ...(typeof meta.summary === 'string' ? { summary: `假设 · ${meta.summary}` } : {}),
        facts: [{ label: '标签', value: label }, ...facts],
        assumed: { reasons, measures: finding.measures },
      },
    } : {}),
  }
}

// ---------------------------------------------------------------- file tools: data is read through the dsa tools

/** dsh's own file and shell tools. */
const FILE_TOOLS = new Set(['bash', 'glob', 'grep', 'read', 'read_file'])

/** Where the workbench keeps what its tools read: library, official results, runs, scheme trees, fixtures, warehouses. */
const DATA_PATH = /(?:^|[\s/'"`=(])(?:data|reference|fixtures)(?:\/|(?=[\s'"`;|&)]|$))|mappings\.json|library\.json|warehouse\.db|\.dsh\/sessions/

/** The workbench's own code (tools, engine, host, guards, skills, the host copy under packages/dsa): not data. */
const SOURCE_PATH = /packages\/dsa(?:\/|\b)|(?:^|[\s/'"`=(])(?:tools|engine|library-host|guards|client-ui|datasource)\/src(?:\/|\b)|skills\/assets/

/** Files a skill has the model edit: the decision table of a period, and the mapping file. */
const EDITED_FILE = /(?:^|\/)data\/library\/(?:decisions\/[^/]+\.json|mappings\.json)$/

/** Commands a skill names (scripts of the data repository, the test suite); `cd <dir>` may precede them. */
const SKILL_COMMAND = /^(?:node\s+scripts\/|node\s+--test\b|npm\s+(?:test|run\s+golden)\b)/

function skillCommandOnly(command: string): boolean {
  const parts = command.split(/&&|\|\||;|\|/).map(part => part.trim()).filter(Boolean)
  return parts.length > 0 && parts.some(part => SKILL_COMMAND.test(part)) && parts.every(part => /^cd\s/.test(part) || SKILL_COMMAND.test(part))
}

const EXPLORE_MESSAGE = [
  '这一步要的数据和文件由 dsa 工具读取，不要用 bash、glob、grep、read 直接读 data/、reference/、fixtures/、映射或数仓文件：',
  '库对象和口径用 metric_search / metric_get / metric_lineage / decision_get；数仓用 data_profile / catalog_list / catalog_describe / sql_query；',
  '方案导入用 scheme_import；官方结果和对账用 reconcile；字段映射用 mapping_propose；方案差异用 scheme_diff。',
  '工具已经告诉你的事（例如城市已导入、没有官方结果）直接告诉用户，不要再去文件里确认。技能写明的命令（node scripts/…、npm test）可以照常运行。',
].join('\n')

const SOURCE_MESSAGE = [
  '不要读工作台自己的代码（dsa 工具、引擎、技能的源码）来找答案：工具能做什么看工具说明，结果看工具返回。',
  '全部站点的总分和评级用 score_compute（rule: "总分"），一个站点为什么丢分用 station_diagnose，指标口径用 metric_get / metric_lineage。',
  '工具确实做不到的，直接告诉用户做不到，不要翻代码。',
].join('\n')

/**
 * A dsh file or shell tool call that reads the workbench's data directly (library, official results, scheme trees,
 * fixtures, mappings, warehouse, session logs) is refused with the dsa tools to use instead. A command a skill
 * names (node scripts/…, npm test, node --test) passes, as does reading one file a skill has the model edit (a
 * decision table, mappings.json), and anything that does not touch those paths.
 */
export function checkFileExploration(tool: string, args: Readonly<Record<string, unknown>>): Verdict {
  if (!FILE_TOOLS.has(tool)) return ALLOW
  const command = typeof args.command === 'string' ? args.command : ''
  if (tool === 'bash' && command && skillCommandOnly(command)) return ALLOW
  // the files skills have the model edit (a decision table, a mapping's verification record) are read one by one
  if ((tool === 'read' || tool === 'read_file') && Object.values(args).some(v => typeof v === 'string' && EDITED_FILE.test(v.trim()))) return ALLOW
  const given = Object.values(args).filter((v): v is string => typeof v === 'string').join('\n')
  if (SOURCE_PATH.test(given)) return refuse(SOURCE_MESSAGE)
  return DATA_PATH.test(given) ? refuse(EXPLORE_MESSAGE) : ALLOW
}

// ---------------------------------------------------------------- reply prose: tables go into render

/** A Markdown table's separator row: `|---|:---:|`, with at least two cells. */
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/
const TABLE_ROW = /^\s*\|?[^|\n]*\|[^\n]*$/

/** The header rows of the Markdown tables in a text (a row with `|` right above a separator row). */
export function proseTables(text: string): string[] {
  const lines = text.split('\n')
  const out: string[] = []
  for (let i = 1; i < lines.length; i += 1) {
    const header = lines[i - 1] as string
    if (TABLE_SEPARATOR.test(lines[i] as string) && TABLE_ROW.test(header)) out.push(header.trim())
  }
  return out
}

/**
 * A reply whose closing text carries a Markdown table: its headers cannot be clicked and its numbers were never
 * checked, so the model is sent back once to put the table into the reply card (or drop it).
 * @param mode - the reply tool (@dsa/tools replyMode): render (v1) or answer (v2).
 */
export function checkProseTables(text: string, mode: 'render' | 'answer' = 'render'): Verdict {
  const tables = proseTables(text)
  if (!tables.length) return ALLOW
  return refuse([
    `回复正文里有 ${tables.length} 张 Markdown 表格（表头：${tables.map(t => t.replace(/\s*\|\s*/g, '｜').replace(/^｜|｜$/g, '')).join('；')}）。`,
    mode === 'answer'
      ? '正文里的表格表头点不开、数字也没核对过。请把要保留的表格放进 answer 的 tables（写来源结果 from 和列名，不写单元格），'
      : '正文里的表格表头点不开、数字也没核对过。请把要保留的表格放进 render 的 table 组件（列按规则写 from / formula，数字写成单元格），',
    '不需要的直接删掉；然后正文只写 1–3 句结论，不再写 Markdown 表格。',
  ].join(''))
}

// ---------------------------------------------------------------- render: every number has a trace id or a tag

/** The provenance tags a number can carry (design doc §10.3). */
export const NUMBER_TAGS: readonly string[] = ['computed', 'quoted', 'temporary', 'sampled', 'inferred', 'assumed']

const hasProvenance = (v: Record<string, unknown>): boolean => (typeof v.tag === 'string' && NUMBER_TAGS.includes(v.tag)) || (typeof v.trace === 'string' && v.trace !== '')

/**
 * Digits that are not data: dates, periods, section numbers, ids, #issue numbers, and station names such as 花都048站
 * (three digits between a Chinese place name and 站; a count is written with a space, `57 站`, or as a placeholder).
 */
const NOT_DATA = [
  /(?<=[\u4e00-\u9fff])\d{3}站/g, /\d{4}-\d{1,2}(?:-\d{1,2})?/g, /\d{1,2}-\d{1,2}/g, /\d+(?:\.\d+)*\s*[月日号年周]/g, /#\d+/g, /[A-Za-z_]+\d*[A-Za-z_\d]*/g,
  /(?:第|附则|疑点|章节|小节|见|按|参见|依据)\s*\d+(?:\.\d+)*/g, /\d+\.\d+(?=\s*(?:的|条|节|中))/g,
]

/** Numbers written straight into prose (outside `{placeholders}`), which therefore carry neither a tag nor a trace. */
export function bareNumbers(prose: string): string[] {
  let rest = prose.replace(/\{[^}]*\}/g, ' ')
  for (const pattern of NOT_DATA) rest = rest.replace(pattern, ' ')
  return rest.match(/\d+(?:[.,]\d+)*%?/g) ?? []
}

/** Where a number without provenance sits, for the message. */
interface Problem { where: string; what: string }

/** Walk an evidence component and collect the numbers that have neither a tag nor a trace. */
function walkEvidence(node: unknown, path: string, out: Problem[]): void {
  if (Array.isArray(node)) { node.forEach((item, i) => walkEvidence(item, `${path}[${i}]`, out)); return }
  if (!isRecord(node)) return
  if (typeof node.v === 'number' && !hasProvenance(node)) out.push({ where: path, what: `数字 ${text(node.text) || node.v} 既没有 tag 也没有 trace` })
  if (Array.isArray(node.rows) && Array.isArray(node.columns)) {
    // a column that says from (a query or tool result) or formula has its numbers checked by render itself
    const sourced = new Set(node.columns.flatMap(c => (isRecord(c) && (text(c.from) || text(c.formula))
      ? [c.key, c.label, c.name, c.title].filter((k): k is string => typeof k === 'string' && k !== '').slice(0, 1)
      : [])))
    node.rows.forEach((row, r) => {
      if (isRecord(row)) for (const [key, cell] of Object.entries(row)) if (typeof cell === 'number' && !sourced.has(key)) out.push({ where: `${path}.rows[${r}].${key}`, what: `表格单元格是裸数字 ${cell}，需要写成带 tag 或 trace 的数字` })
    })
  }
  if (Array.isArray(node.series)) {
    node.series.forEach((s, i) => { if (isRecord(s) && Array.isArray(s.values) && !hasProvenance(s)) out.push({ where: `${path}.series[${i}]`, what: `序列“${text(s.name) || i}”没有 tag 也没有 trace` }) })
  }
  if (Array.isArray(node.buckets) && !hasProvenance(node)) out.push({ where: path, what: `分布“${text(node.title) || '（无标题）'}”没有 tag 也没有 trace` })
  for (const [key, value] of Object.entries(node)) if (isRecord(value) || Array.isArray(value)) walkEvidence(value, `${path}.${key}`, out)
}

/** Result of the render number check. */
export interface RenderNumbers extends Verdict { problems: Problem[] }

/**
 * A `render` whose numbers have neither a trace id nor a tag is bounced. Checked on the tool's output (what gets
 * shown): the conclusion's `numbers`, placeholders without a number, digits written straight into the conclusion
 * text, and every number in the evidence components. Falls back to the model's input conclusion when the output
 * has none. This composes with the assumptions check of @dsa/tools (provisional decisions listed), which looks at
 * a different thing.
 */
export function checkRenderNumbers(input: unknown, output: unknown): RenderNumbers {
  const problems: Problem[] = []
  const meta = isRecord(output) && isRecord(output.meta) ? output.meta : undefined
  const components = isRecord(input) && Array.isArray(input.components) ? input.components.filter(isRecord) : []
  const conclusion = (meta && isRecord(meta.conclusion) ? meta.conclusion : components.find(c => c.type === 'conclusion')) as Record<string, unknown> | undefined
  if (conclusion) {
    const prose = text(conclusion.text)
    const numbers = isRecord(conclusion.numbers) ? conclusion.numbers : {}
    for (const key of new Set([...prose.matchAll(/\{([^}]+)\}/g)].map(m => m[1]!))) {
      if (!(key in numbers)) problems.push({ where: `conclusion.text {${key}}`, what: `占位符 {${key}} 没有对应的数字` })
    }
    for (const [key, n] of Object.entries(numbers)) {
      if (!isRecord(n) || (typeof n.v === 'number' && !hasProvenance(n))) problems.push({ where: `conclusion.numbers.${key}`, what: '数字既没有 tag 也没有 trace' })
    }
    // library names render found in its own output text (2.1km以内单均配送时长): their digits are not data
    const names = meta && isRecord(meta.conclusion) && Array.isArray(meta.conclusion.names) ? meta.conclusion.names.filter((n): n is string => typeof n === 'string' && n !== '') : []
    const unnamed = names.reduce((rest, name) => rest.split(name).join(' '), prose)
    for (const n of bareNumbers(unnamed)) problems.push({ where: 'conclusion.text', what: `正文里直接写了数字 ${n}，要写成 {占位符} 并在 numbers 里给出带 tag 或 trace 的数字` })
  }
  if (meta) walkEvidence(meta.evidence, 'evidence', problems)
  if (!problems.length) return { ...ALLOW, problems }
  const shown = problems.slice(0, 12)
  return {
    ...refuse([
      'render 被打回：回复里有数字既没有 trace id 也没有来源标签，读者无法知道它从哪来。',
      ...shown.map(p => `- ${p.where}：${p.what}`),
      ...(problems.length > shown.length ? [`- …另有 ${problems.length - shown.length} 处`] : []),
      '每个数字都必须来自 metric_compute、score_compute 或 sql_query 的结果（带 trace），或者明确标注 tag：quoted（引自原文或用户）、temporary（自由查询）、sampled（抽样估算）、inferred（推断）、assumed（假设）。方案里的分数线、阈值（如 80 分、94%）也写成占位符，tag 用 quoted。补全后重新调用 render；不要把没有来源的数字写进正文，也不要改写成汉字数字绕过检查。',
    ].join('\n')),
    problems,
  }
}

// ---------------------------------------------------------------- proposals that deviate from the scheme text

/** Value at a path such as `formula.ast` or `anchors[name=x].score` inside an object; undefined when absent. */
function valueAt(object: unknown, path: string): unknown {
  let node: unknown = object
  for (const part of path.split('.')) {
    const m = /^([^[\]]+)(?:\[([^=\]]+)=([^\]]+)\])?$/.exec(part)
    if (!m || !isRecord(node)) return undefined
    node = node[m[1]!]
    if (m[2]) node = Array.isArray(node) ? node.find(item => isRecord(item) && String(item[m[2]!]) === m[3]) : undefined
  }
  return node
}

/** Numbers (as strings) and long strings found in a value. */
function leaves(value: unknown, out = { numbers: new Set<number>(), strings: new Set<string>() }) {
  if (typeof value === 'number') out.numbers.add(value)
  else if (typeof value === 'string') { if (norm(value).length >= 4) out.strings.add(norm(value)) }
  else if (Array.isArray(value)) value.forEach(v => leaves(v, out))
  else if (isRecord(value)) Object.values(value).forEach(v => leaves(v, out))
  return out
}

/** Whether a number is written in the source: as it is, or as a percentage of it. */
function inSource(n: number, numbersInSource: ReadonlySet<number>): boolean {
  return numbersInSource.has(n) || numbersInSource.has(Math.round(n * 1e6 * 100) / 1e6) || numbersInSource.has(Math.round((n / 100) * 1e9) / 1e9)
}

const numbersIn = (s: string): Set<number> => new Set((s.match(/\d+(?:\.\d+)?/g) ?? []).map(Number))

const samePatch = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/**
 * How a proposal departs from the scheme text, one line each. A decision may only read the text, so a patch
 * deviates when it (a) changes or drops a number or sentence of an object that its own source text carries, (b)
 * introduces a number that no source text of that object carries, or (c) adds an object whose source text cannot
 * be found. Such a proposal still goes through approval like every other, but the approver is shown these lines
 * and `ProposalService.apply` refuses unless they were.
 * @param proposal - the proposal; only patches that differ from the decision's current ones are examined.
 * @param store - the library store; the libraries of the proposal's period are read.
 * @returns empty when the proposal stays within the scheme text.
 */
export function proposalDeviations(proposal: Proposal, store: Pick<LibraryStore, 'index' | 'doc'>): string[] {
  const out = new Set<string>()
  const current = proposal.before?.patches ?? []
  const patches = (proposal.after?.patches ?? []).filter((p: unknown) => !current.some((c: unknown) => samePatch(c, p)))
  const versions = store.index().filter(e => e.period === proposal.period).flatMap(entry => { const doc = store.doc(entry.versionId); return doc ? [{ entry, doc }] : [] })
  for (const patch of patches) {
    if (!isRecord(patch)) continue
    if (patch.op === 'addObject') {
      const id = text((patch.value as any)?.id) || '（无 id）'
      const quotes = Array.isArray(patch.sourceTextIncludes) ? patch.sourceTextIncludes.map(String) : []
      const own = Array.isArray((patch.value as any)?.meta?.source) ? (patch.value as any).meta.source : []
      if (!quotes.length && !own.length) out.add(`新增对象 ${id} 没有任何原文依据`)
      for (const quote of quotes) {
        if (!versions.some(({ doc }) => (doc.sourceBlocks ?? []).some(b => norm(b.text).includes(norm(quote))))) out.add(`新增对象 ${id}：方案原文里找不到“${quote}”`)
      }
      continue
    }
    if (patch.op !== 'set' && patch.op !== 'append' && patch.op !== 'copy') continue
    const target = text(patch.target), path = text(patch.path)
    if (!target || !path) continue
    for (const { doc } of versions) {
      const object = objectsOf(doc).find(o => o.id === target)
      if (!object) continue
      const sourceText = (object.meta?.source ?? []).map((id: string) => (doc.sourceBlocks ?? []).find(b => b.id === id)?.text ?? '').join('\n')
      const sourceNumbers = numbersIn(sourceText), sourceNorm = norm(sourceText)
      const before = leaves(valueAt(object, path))
      const after = leaves(patch.op === 'copy' ? valueAt(objectsOf(doc).find(o => o.id === (patch.from as any)?.target), text((patch.from as any)?.path)) : patch.value)
      const label = `${target}.${path}`
      for (const n of before.numbers) if (inSource(n, sourceNumbers) && !after.numbers.has(n) && patch.op !== 'append') out.add(`改动 ${label}：原值 ${n} 写在方案原文里，新值不再包含它`)
      for (const s of before.strings) if (sourceNorm.includes(s) && !after.strings.has(s) && patch.op !== 'append') out.add(`改动 ${label}：原文句子“${s.slice(0, 24)}…”被改写`)
      for (const n of after.numbers) if (!before.numbers.has(n) && !inSource(n, sourceNumbers)) out.add(`改动 ${label}：新值里的 ${n} 在 ${target} 引用的方案原文里找不到`)
    }
  }
  return [...out]
}
