// Intent tools of the answer reply mode (docs/review-2026-10-29.md §6.3): the frequent questions have a fixed answer
// structure, so the tool computes, picks the rows and builds the card itself through `answer`; the model only chooses
// the city and the conditions and writes 1–3 sentences after the card. station_rank (worst / best stations),
// grade_distribution (grades overall and per region) and, in this mode, station_diagnose and score_simulate.
// The tables they save are tool tables like any other, so a follow-up `answer` can still cite them.
import { formatDelta, formatMoney, formatRatio, formatScore } from '@dsa/fixtures'
import type { TableColumn } from '@dsa/fixtures'
import { columnRef, derivedNode, inline, libraryLink, textNode } from './column-lineage.ts'
import { groupOf, scoreCompute, tagged, provenanceForRun } from './compute.ts'
import { stationDiagnose } from './diagnose.ts'
import { notFound, str, type Args, type ToolOutcome } from './handlers.ts'
import { metricQuery } from './metric-query.ts'
import { loadRun, type RunServices } from './run-util.ts'
import { scoreSimulate } from './simulate.ts'
import { saveToolTable, toolTable } from './tool-tables.ts'
import { answer } from './answer/reply.ts'
import { parseWhere } from './answer/select.ts'
import { sourceOf } from './answer/sources.ts'

const TOTAL = new Set(['总分', '总得分', '得分', '考核总分', ''])
const WORST = /^(?:worst|最差|最低|差|低|后)$/iu
const BEST = /^(?:best|最好|最高|好|高|前)$/iu
const MAX_LIMIT = 60
const STATION_COLUMNS = ['站点', '排名区域', '站点难度', '总分', '评级', '第一失分项', '第一失分', '第二失分项', '第二失分']

/** Columns the user asked for beyond the default ones (an array, or names separated by comma / 顿号). */
function more(v: unknown): string[] {
  const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,，、]/u) : []
  return [...new Set(items.map(x => String(x ?? '').trim()).filter(x => x && !STATION_COLUMNS.includes(x)))]
}

/** `a 且 b` with either side optional. */
const both = (a: string, b: string): string => [a, b].filter(Boolean).join(' 且 ')

/** A failed intent: the error under the intent's own name. */
function failed(tool: string, out: ToolOutcome): ToolOutcome {
  return notFound(tool, String(out.value.error ?? `${tool} 失败`).replace(/^answer 没有生成卡片，请按下面逐条改正后重新调用：/u, `${tool} 没有生成卡片：`))
}

/** The card of an intent, with the tables a follow-up answer may cite. */
/** The whole board beside the kept stations, when a where kept fewer. */
const allStations = (b: Board): Record<string, string> => (b.allTableId !== b.tableId ? { allStationsTableId: b.allTableId } : {})

function card(out: ToolOutcome, extra: Record<string, unknown>): ToolOutcome {
  return { value: { ...out.value, ...extra }, meta: out.meta }
}

interface Board {
  /** The stations the where keeps (every station without a where): what a follow-up answer cites. */
  tableId: string
  /** Every station of the run. */
  allTableId: string
  runId: string
  rows: Record<string, any>[]
  ladder: string[]
  /** The rows the where keeps. */
  kept: Record<string, any>[]
}

/**
 * Every station of one engine run with its region, difficulty, total, grade and two largest losses (score_compute
 * rule 总分 plus the station groups), filtered by `where`.
 */
async function board(svc: RunServices, args: Args, tool: string): Promise<Board | { error: string }> {
  if (str(args.from) || str(args.to)) return { error: '评级和总分只有整月结果；按日期区间看指标用 metric_query（from / to）' }
  const whole = await scoreCompute(svc, { rule: '总分', ...(args.city ? { city: args.city } : {}), ...(args.versionId ? { versionId: args.versionId } : {}) })
  if (whole.value.found === false) return { error: String(whole.value.error) }
  const base = toolTable(String(whole.value.tableId))
  const loaded = loadRun(svc, String(whole.value.runId))
  if (!base || !loaded) return { error: '总分结果不存在或已被清理，请重试' }
  const { run, doc } = loaded
  const idOf = new Map(Object.entries(run.stationNames).map(([id, name]) => [name, id]))
  const [name, ...rest] = base.columns
  const extra = stationExtras(loaded)
  const columns: TableColumn[] = [
    name!,
    { key: 'id', label: '站点ID', lineage: inline(textNode('站点ID', '站点编号，取自本次运行的输入。')) },
    { key: 'region', label: '排名区域', lineage: inline(textNode('排名区域', '站点资料里的排名区域，取自本次运行的输入。')) },
    { key: 'difficulty', label: '站点难度', lineage: inline(textNode('站点难度', '站点资料里的站点难度等级，取自本次运行的输入。')) },
    ...rest,
    ...extra.columns,
  ]
  const rows = base.rows.map(row => {
    const id = idOf.get(String(row.name)) ?? String(row.name)
    return { ...row, id, region: groupOf(run, id, '排名区域'), difficulty: groupOf(run, id, '站点难度'), ...extra.of(id) }
  })
  const tableId = saveToolTable(tool, run.id, columns, rows)
  const source = sourceOf(svc, tableId)
  if (!source.ok) return { error: source.error }
  const where = parseWhere(source.value, args.where)
  if (!where.ok) return { error: `where：${where.error}；可用的列还有 ${EXTRA_HINT}` }
  const kept = rows.filter(row => where.value(row))
  if (!kept.length) return { error: `按条件「${str(args.where)}」没有站点；条件可用的列：${STATION_COLUMNS.join('、')}、${EXTRA_HINT}` }
  const ladder: string[] = ((doc as any).gradeRules?.[0]?.grades ?? []).map((g: any) => String(g.name))
  // a table of the kept stations only: an answer citing the card's tableId must not count the other stations
  const keptId = str(args.where) ? saveToolTable(tool, run.id, columns, kept) : tableId
  return { tableId: keptId, allTableId: tableId, runId: run.id, rows, ladder, kept }
}

/** The columns of the station board after 第二失分 that a where, an answer or `columns` may use. */
const EXTRA_HINT = '目标线、安全线、距安全线、权重项失分、调节项合计、降级前评级、调级、覆盖改判、奖金、扣罚、各项「<考核项>失分」（权重项）、「<考核项>调分」（调节项）、配送刷单量 / 虚假补时单量等调级项的原值和「<项>调级」'

/**
 * The board's columns beyond the total: the grade lines of the station's difficulty and its distance to the safety
 * line, the losses of the weighted items and the sum of the adjustment items (总分 = 权重项 + 调节项), the grade before
 * downgrades and the steps, bonus and penalty, and one column per scoring item. Values come from the run.
 */
function stationExtras(loaded: NonNullable<ReturnType<typeof loadRun>>): { columns: TableColumn[]; of: (id: string) => Record<string, unknown> } {
  const { run, doc, entry } = loaded
  const p = provenanceForRun(run, null)
  const rules: any[] = (doc as any).scoringRules ?? []
  const weighted = rules.filter(r => (run.result.scores as any[]).some(s => s.items.some((i: any) => i.rule === r.id && i.category === 'weight')))
  const adjusting = rules.filter(r => (run.result.scores as any[]).some(s => s.items.some((i: any) => i.rule === r.id && i.category === 'adjust')))
  const stepping = rules.filter(r => (run.result.scores as any[]).some(s => s.items.some((i: any) => i.rule === r.id && i.category === 'grade')))
  const gradeId: string = (doc as any).gradeRules?.[0]?.id ?? 'grade'
  const payId = (key: string): string => ((doc as any).payoutRules ?? []).find((r: any) => r.id?.includes(key))?.id ?? key
  const score = new Map((run.result.scores as any[]).map(s => [s.station as string, s]))
  const grade = new Map((run.result.grades as any[]).map(g => [g.station as string, g]))
  const pay = new Map<string, any>(((run.result as any).payout?.stations ?? []).map((x: any) => [x.station as string, x]))
  const link = (id: string) => libraryLink(entry.versionId, id)
  const num = (v: unknown, text: (n: number) => string, trace?: string) => (typeof v === 'number' && Number.isFinite(v) ? tagged(p, v, text(v), trace, run.id) : '—')
  const pts = (n: number) => `${formatScore(n)} 分`
  const money = (n: number) => `${formatMoney(n)} 元`
  const ladder: string[] = ((doc as any).gradeRules?.[0]?.grades ?? []).map((x: any) => String(x.name))
  const stepped = (base: string, steps: number): string => ladder[Math.min(ladder.length - 1, Math.max(0, ladder.indexOf(base) - steps))] ?? base
  const lostOf = (i: any): number | null => (i?.assessed && typeof i.score?.value === 'number' && typeof i.effectiveWeight === 'number' ? i.effectiveWeight * (100 - i.score.value) / 100 : null)
  const columns: TableColumn[] = [
    { key: 'targetLine', label: '目标线', align: 'end', lineage: link(gradeId) },
    { key: 'safetyLine', label: '安全线', align: 'end', lineage: link(gradeId) },
    { key: 'gap', label: '距安全线', align: 'end', lineage: inline(derivedNode('距安全线', '距安全线 = {总分} − 本站站点难度的{安全线}；小于 0 即低于安全线', { 总分: columnRef('total'), 安全线: columnRef('safetyLine') }, { unit: '分' })) },
    { key: 'weightLost', label: '权重项失分', align: 'end', lineage: inline(derivedNode('权重项失分', '权重项失分 = Σ 有效权重 × (100 − 得分) ÷ 100，对本站全部权重项', {}, { unit: '分' })) },
    { key: 'adjustSum', label: '调节项合计', align: 'end', lineage: inline(derivedNode('调节项合计', '调节项合计 = Σ 本站各调节项的调分（负数为扣分）；总分 = 权重项得分 + 调节项合计', {}, { unit: '分' })) },
    { key: 'baseGrade', label: '降级前评级', lineage: link(gradeId) },
    { key: 'steps', label: '调级', align: 'end', lineage: inline(textNode('调级', '调级项（刷单、虚假补时等）把评级移了几级：负数为降级，-2 是连降两级，0 为没有调级。')) },
    { key: 'overridden', label: '覆盖改判', lineage: inline(textNode('覆盖改判', '“是”表示最终评级不等于降级前评级按调级移动的结果，是评级覆盖规则（连续降级、极差占比豁免、审批评级）改的；详情用 station_diagnose。')) },
    { key: 'bonus', label: '奖金', align: 'end', lineage: link(payId('allocation')) },
    { key: 'penalty', label: '扣罚', align: 'end', lineage: link(payId('penalty')) },
    ...weighted.map(r => ({ key: `lost:${r.id}`, label: `${r.item}失分`, align: 'end' as const, lineage: inline(derivedNode(`${r.item}失分`, `${r.item}失分 = 有效权重 × (100 − {得分}) ÷ 100`, { 得分: link(r.id) }, { unit: '分' })) })),
    ...adjusting.map(r => ({ key: `adj:${r.id}`, label: `${r.item}调分`, align: 'end' as const, lineage: link(r.id) })),
    ...stepping.flatMap(r => [
      { key: `val:${r.id}`, label: String(r.item), align: 'end' as const, lineage: link(String(r.metric ?? r.id)) },
      { key: `step:${r.id}`, label: `${r.item}调级`, align: 'end' as const, lineage: link(r.id) },
    ]),
  ]
  const of = (id: string): Record<string, unknown> => {
    const s = score.get(id), g = grade.get(id), x = pay.get(id)
    const items: any[] = s?.items ?? []
    const total = typeof s?.total?.value === 'number' ? s.total.value as number : null
    const losses = items.filter(i => i.category === 'weight').map(lostOf).filter((v): v is number => v !== null)
    const adjusts = items.filter(i => i.category === 'adjust' && typeof i.score?.value === 'number').map(i => i.score.value as number)
    const safety = g?.line?.safetyLine
    const row: Record<string, unknown> = {
      targetLine: num(g?.line?.targetLine, String, g?.trace), safetyLine: num(safety, String, g?.trace),
      gap: total !== null && typeof safety === 'number' ? num(total - safety, n => formatDelta(n, 'score').replace(/ 分$/u, ''), s?.total?.trace) : '—',
      weightLost: losses.length ? num(losses.reduce((a, b) => a + b, 0), pts, s?.total?.trace) : '—',
      adjustSum: adjusts.length ? num(adjusts.reduce((a, b) => a + b, 0), pts, s?.total?.trace) : '—',
      baseGrade: g?.baseGrade ?? '—', steps: typeof g?.steps === 'number' ? num(g.steps, String, g.trace) : '—',
      overridden: g?.baseGrade ? (g.grade === stepped(g.baseGrade, g.steps ?? 0) ? '否' : '是') : '—',
      bonus: num(x?.bonus, money, x?.trace), penalty: num(x?.penalty, money, x?.trace),
    }
    for (const r of weighted) { const i = items.find(i => i.rule === r.id); row[`lost:${r.id}`] = num(lostOf(i), pts, i?.score?.trace) }
    for (const r of adjusting) { const i = items.find(i => i.rule === r.id); row[`adj:${r.id}`] = num(i?.score?.value, pts, i?.score?.trace) }
    for (const r of stepping) {
      const i = items.find(i => i.rule === r.id)
      row[`val:${r.id}`] = num(i?.metric?.value, n => String(Math.round(n * 100) / 100), i?.metric?.trace)
      row[`step:${r.id}`] = num(i?.score?.value, String, i?.score?.trace)
    }
    return row
  }
  return { columns, of }
}

/** Grade counts of the kept rows: 评级, 站数, 占比; every grade of the ladder, then 无评级 when some have none. */
function gradeCounts(svc: RunServices, b: Board, tool: string): string {
  const loaded = loadRun(svc, b.runId)!
  const p = provenanceForRun(loaded.run, null)
  const count = (g: string) => b.kept.filter(row => (row.grade === '—' ? '无评级' : row.grade) === g).length
  const grades = [...b.ladder, ...(b.kept.some(row => row.grade === '—') ? ['无评级'] : [])]
  const columns: TableColumn[] = [
    { key: 'grade', label: '评级', lineage: inline(textNode('评级', '月度评级的各级，最后的“无评级”是没有总分或不参评的站点。')) },
    { key: 'count', label: '站数', align: 'end', lineage: inline(derivedNode('站数', '站数 = 范围内{评级}为这一级的站点个数', { 评级: columnRef('grade') })) },
    { key: 'share', label: '占比', align: 'end', lineage: inline(derivedNode('占比', '占比 = {站数} ÷ 范围内站点数', { 站数: columnRef('count') })) },
  ]
  return saveToolTable(tool, b.runId, columns, grades.map(g => ({
    grade: g, count: tagged(p, count(g), String(count(g))), share: tagged(p, count(g) / b.kept.length, formatRatio(count(g) / b.kept.length)),
  })))
}

/**
 * station_rank: the worst (or best) stations by total, with grade and two largest losses, the grade counts of the
 * range and the items the listed stations lose most on; or by one metric through metric_query, in its direction.
 * @param args - order (worst | best), by (总分 or a metric), limit (default 5), where (排名区域 / 站点难度 / 评级 …), city.
 */
export async function stationRank(svc: RunServices, args: Args): Promise<ToolOutcome> {
  const orderText = str(args.order) || 'worst'
  const worst = WORST.test(orderText)
  if (!worst && !BEST.test(orderText)) return notFound('station_rank', `order「${orderText}」不认识：写 worst（最差）或 best（最好）`)
  const limit = args.limit === undefined ? 5 : Number(args.limit)
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return notFound('station_rank', `limit 要写 1–${MAX_LIMIT} 的整数，写的是 ${JSON.stringify(args.limit)}`)
  const by = str(args.by)
  return TOTAL.has(by) ? rankByTotal(svc, args, worst, limit) : rankByMetric(svc, args, by, worst, limit)
}

async function rankByTotal(svc: RunServices, args: Args, worst: boolean, limit: number): Promise<ToolOutcome> {
  const b = await board(svc, args, 'station_rank')
  if ('error' in b) return notFound('station_rank', b.error)
  const where = str(args.where)
  const sort = worst ? '总分 asc' : '总分 desc'
  const listed = [...b.kept].filter(row => row.total !== '—').sort((x, y) => (worst ? x.total.v - y.total.v : y.total.v - x.total.v)).slice(0, limit)
  if (!listed.length) return notFound('station_rank', '范围内的站点都没有总分')
  const gradeTableId = gradeCounts(svc, b, 'station_rank')
  // the items the listed stations lose most on: how many of them have it among their two largest losses
  const loaded = loadRun(svc, b.runId)!
  const p = provenanceForRun(loaded.run, null)
  const items = new Map<string, { stations: number; lost: number }>()
  for (const row of listed) {
    for (const [item, lost] of [[row.top1, row.lost1], [row.top2, row.lost2]] as const) {
      if (typeof item !== 'string' || item === '—' || typeof lost !== 'object') continue
      const got = items.get(item) ?? { stations: 0, lost: 0 }
      items.set(item, { stations: got.stations + 1, lost: got.lost + lost.v })
    }
  }
  const lossTableId = saveToolTable('station_rank', b.runId, [
    { key: 'item', label: '考核项', lineage: inline(textNode('考核项', '名单里的站点前两大失分项中出现的考核项。')) },
    { key: 'stations', label: '站数', align: 'end', lineage: inline(derivedNode('站数', '站数 = 名单里把{考核项}列为前两大失分项的站点个数', { 考核项: columnRef('item') })) },
    { key: 'lost', label: '失分合计', align: 'end', lineage: inline(derivedNode('失分合计', '失分合计 = 这些站点在{考核项}上的失分之和', { 考核项: columnRef('item') }, { unit: '分' })) },
  ], [...items].sort((x, y) => y[1].stations - x[1].stations || y[1].lost - x[1].lost).map(([item, v]) => ({
    item, stations: tagged(p, v.stations, String(v.stations)), lost: tagged(p, v.lost, `${formatScore(v.lost)} 分`),
  })))
  const end = worst ? (b.ladder.at(-1) ?? '极差') : (b.ladder[0] ?? '优秀')
  const first = listed[0]!
  const at = (column: string) => ({ cell: b.tableId, column, sort, rank: 1, ...(where ? { where } : {}) })
  const hasTop2 = typeof first.top2 === 'string' && first.top2 !== '—'
  const endCount = b.kept.filter(row => row.grade === end).length
  const scope = where ? '符合条件的站点里' : '全部站点里'
  const out = await answer(svc, {
    conclusion: `总分${worst ? '最低' : '最高'}的是 {站}（{分}，{级}）${worst ? `，失分最多的是 {项1}（失分 {失1}）${hasTop2 ? '和 {项2}（失分 {失2}）' : ''}` : ''}；${scope}${endCount ? `有 {端数} 个评为${end}` : `没有评为${end}的站点`}。`,
    slots: {
      站: at('站点'), 分: at('总分'), 级: at('评级'),
      ...(worst ? { 项1: at('第一失分项'), 失1: at('第一失分'), ...(hasTop2 ? { 项2: at('第二失分项'), 失2: at('第二失分') } : {}) } : {}),
      ...(endCount ? { 端数: { count: b.tableId, where: both(where, `评级 = ${end}`) } } : {}),
    },
    tables: [
      { title: `总分${worst ? '最低' : '最高'}的站点${where ? `（${where}）` : ''}`, from: b.tableId, columns: [...STATION_COLUMNS, ...more(args.columns)], rows: { ...(where ? { where } : {}), sort, limit } },
      { title: `评级分布（${where ? '符合条件的站点' : '全部站点'}）`, from: gradeTableId, columns: ['评级', '站数', '占比'] },
      ...(worst && items.size ? [{ title: '名单站点的主要失分项', from: lossTableId, columns: ['考核项', '站数', '失分合计'] }] : []),
    ],
  })
  if (out.value.found === false) return failed('station_rank', out)
  return card(out, { tableId: b.tableId, ...allStations(b), gradeTableId, lossTableId, stations: b.kept.length, listed: listed.length })
}

async function rankByMetric(svc: RunServices, args: Args, by: string, worst: boolean, limit: number): Promise<ToolOutcome> {
  const query = await metricQuery(svc, { metrics: [by], ...(args.where ? { where: args.where } : {}), ...(args.city ? { city: args.city } : {}), ...(args.versionId ? { versionId: args.versionId } : {}), ...(args.from ? { from: args.from } : {}), ...(args.to ? { to: args.to } : {}) })
  if (query.value.found === false) return notFound('station_rank', String(query.value.error))
  const tableId = String(query.value.tableId)
  const table = toolTable(tableId)!
  const loaded = loadRun(svc, String(query.value.runId))!
  const column = table.columns[3]!
  const metric = [...((loaded.doc as any).metrics ?? []), ...((loaded.doc as any).measures ?? [])].find((m: any) => m.id === column.key)
  const direction = metric?.direction
  if (direction !== 'higher' && direction !== 'lower') return notFound('station_rank', `「${column.label}」在指标库里没有好坏方向，按高低排请用 metric_query（sort: "${column.label} asc" 或 desc）`)
  const ascending = (direction === 'higher') === worst
  const sort = `${column.label} ${ascending ? 'asc' : 'desc'}`
  const valued = table.rows.filter(row => typeof row[column.key] === 'object')
  if (!valued.length) return notFound('station_rank', `范围内的站点都没有「${column.label}」的值`)
  const word = worst ? '最差' : '最好'
  const out = await answer(svc, {
    conclusion: `${column.label}${word}的是 {站}（{值}），范围内各站的中位数是 {中位}。`,
    slots: {
      站: { cell: tableId, column: '站点', sort, rank: 1 },
      值: { cell: tableId, column: column.label, sort, rank: 1 },
      中位: { median: tableId, column: column.label },
    },
    tables: [{ title: `${column.label}${word}的站点${args.where ? `（${str(args.where)}）` : ''}`, from: tableId, columns: ['站点', '排名区域', '站点难度', column.label], rows: { sort, limit } }],
  })
  if (out.value.found === false) return failed('station_rank', out)
  return card(out, { tableId, stations: table.rows.length, listed: Math.min(limit, valued.length) })
}

/**
 * grade_distribution: the grade counts of the range and a cross table of grades by 排名区域 (or 站点难度) with a 全市
 * row; with `rule`, also that item's score bands per region (score_compute bandTableId).
 */
export async function gradeDistribution(svc: RunServices, args: Args): Promise<ToolOutcome> {
  const byText = str(args.by) || '排名区域'
  const field = byText === '区域' ? '排名区域' : byText === '难度' ? '站点难度' : byText
  if (field !== '排名区域' && field !== '站点难度') return notFound('grade_distribution', `by「${byText}」不支持：写 排名区域 或 站点难度`)
  const b = await board(svc, args, 'grade_distribution')
  if ('error' in b) return notFound('grade_distribution', b.error)
  const where = str(args.where)
  const gradeTableId = gradeCounts(svc, b, 'grade_distribution')
  const loaded = loadRun(svc, b.runId)!
  const p = provenanceForRun(loaded.run, null)
  const key = field === '排名区域' ? 'region' : 'difficulty'
  const grades = [...b.ladder, ...(b.kept.some(row => row.grade === '—') ? ['无评级'] : [])]
  const groups = [...new Set(b.kept.map(row => String(row[key])))].sort((x, y) => x.localeCompare(y, 'zh'))
  const countRow = (label: string, rows: Record<string, any>[]) => ({
    group: label, stations: tagged(p, rows.length, String(rows.length)),
    ...Object.fromEntries(grades.map((g, i) => {
      const n = rows.filter(row => (row.grade === '—' ? '无评级' : row.grade) === g).length
      return [`g${i}`, tagged(p, n, String(n))]
    })),
  })
  const crossTableId = saveToolTable('grade_distribution', b.runId, [
    { key: 'group', label: field, lineage: inline(textNode(field, `站点资料里的${field}；最后一行“全市”是${where ? '全部符合条件的' : '全部'}站点。`)) },
    { key: 'stations', label: '站数', align: 'end', lineage: inline(derivedNode('站数', `站数 = 本行${field}的站点个数`, {})) },
    ...grades.map((g, i): TableColumn => ({ key: `g${i}`, label: g, align: 'end', lineage: inline(derivedNode(g, `${g} = 本行${field}里评级为${g}的站点个数`, {})) })),
  ], [...groups.map(g => countRow(g, b.kept.filter(row => String(row[key]) === g))), countRow('全市', b.kept)])
  const present = grades.filter(g => b.kept.some(row => (row.grade === '—' ? '无评级' : row.grade) === g))
  const slotOf = (g: string) => `n${grades.indexOf(g)}`
  let bandTableId: string | undefined
  if (str(args.rule)) {
    const rule = await scoreCompute(svc, { rule: args.rule, ...(args.city ? { city: args.city } : {}), ...(args.versionId ? { versionId: args.versionId } : {}) })
    if (rule.value.found === false) return notFound('grade_distribution', `rule：${String(rule.value.error)}`)
    // the bands by the same field as the cross table
    const id = field === '站点难度' ? rule.value.difficultyBandTableId : rule.value.bandTableId
    bandTableId = typeof id === 'string' ? id : undefined
  }
  const bands = bandTableId ? toolTable(bandTableId) : null
  const gradeTables = [
    { title: `评级分布（${where ? '符合条件的站点' : '全部站点'}）`, from: gradeTableId, columns: ['评级', '站数', '占比'] },
    { title: `各${field}评级分布`, from: crossTableId, columns: [field, '站数', ...grades] },
  ]
  // asked about one item: the item's score bands are the answer (真实库冒烟：配送准时率的得分分布答成了评级分布);
  // the bands come from score_compute over all stations, so where does not narrow them
  const bandLabels = bands ? bands.columns.slice(2).map(c => c.label) : []
  const out = await answer(svc, bands ? {
    conclusion: `${str(args.rule)} 得分（全市 {站数} 个站点）：${bandLabels.map((label, i) => `${label} {b${i}} 个`).join('，')}；各${field}的分档见第一张表。`,
    slots: {
      站数: { cell: bandTableId!, column: '站数', row: '全市' },
      ...Object.fromEntries(bandLabels.map((label, i) => [`b${i}`, { cell: bandTableId!, column: label, row: '全市' }])),
    },
    tables: [{ title: `${str(args.rule)} 得分分档（各${field}）`, from: bandTableId!, columns: bands.columns.map(c => c.label) }, ...gradeTables],
  } : {
    conclusion: `${where ? '符合条件的 ' : ''}{总数} 个站点中，${present.map(g => `${g === '无评级' ? '没有评级的' : g} {${slotOf(g)}} 个`).join('，')}。`,
    slots: {
      总数: { count: b.tableId, ...(where ? { where } : {}) },
      ...Object.fromEntries(present.map(g => [slotOf(g), { cell: gradeTableId, column: '站数', row: g }])),
    },
    tables: gradeTables,
  })
  if (out.value.found === false) return failed('grade_distribution', out)
  return card(out, { tableId: b.tableId, ...allStations(b), gradeTableId, crossTableId, ...(bandTableId ? { bandTableId } : {}), stations: b.kept.length })
}

/** station_diagnose in the answer mode: the diagnosis, then its card (losses with the regional median, grade steps). */
export async function diagnoseCard(svc: RunServices, args: Args): Promise<ToolOutcome> {
  const d = await stationDiagnose(svc, args)
  if (d.value.found === false) return d
  const v = d.value as Record<string, any>
  const steps = (v.gradeSteps ?? []) as { step: string }[]
  const last = steps.at(-1)?.step
  const losses = (v.items as any[]).filter(item => item.lost > 0)
  const tableId = String(v.tableId)
  // the station's own row: its total keeps the trace station_diagnose put on it
  const totalCell = ((d.meta as { facts?: { label: string; value: unknown }[] } | undefined)?.facts ?? []).find(f => f.label === '总分')?.value ?? '—'
  const overview = saveToolTable('station_diagnose', String(v.runId), [
    { key: 'name', label: '站点', lineage: libraryLink(String(v.versionId), 'station') },
    { key: 'total', label: '总分', align: 'end', lineage: libraryLink(String(v.versionId), 'total') },
    { key: 'grade', label: '评级', lineage: libraryLink(String(v.versionId), 'grade') },
  ], [{ name: String(v.name), total: totalCell as any, grade: v.grade ?? '无评级' }])
  const top = (rank: number, column: string) => ({ cell: tableId, column, sort: '失分 desc', rank })
  const out = await answer(svc, {
    conclusion: v.total === null
      ? '{站} {原因}。'
      : `{站} 总分 {总分}，评级 {评级}（${last === '基础评级' ? '{依据}' : '{末步}：{依据}'}）${losses.length ? `；失分最多的是 {项1}（失分 {失1}）${losses.length > 1 ? '和 {项2}（失分 {失2}）' : ''}` : ''}。`,
    slots: {
      站: { cell: overview, column: '站点', row: String(v.name) },
      ...(v.total === null
        ? { 原因: { cell: v.gradeTableId, column: '依据', row: '基础评级' } }
        : {
          总分: { cell: overview, column: '总分', row: String(v.name) }, 评级: { cell: overview, column: '评级', row: String(v.name) },
          依据: { cell: v.gradeTableId, column: '依据', row: last }, ...(last !== '基础评级' ? { 末步: { cell: v.gradeTableId, column: '步骤', row: last } } : {}),
          ...(losses.length ? { 项1: top(1, '考核项'), 失1: top(1, '失分') } : {}),
          ...(losses.length > 1 ? { 项2: top(2, '考核项'), 失2: top(2, '失分') } : {}),
        }),
    },
    tables: [
      { title: '失分最多的考核项', from: tableId, columns: ['考核项', '权重', '得分', '失分', '区域中位数', '与区域中位数差'], rows: { where: '失分 > 0', sort: '失分 desc', limit: 8 } },
      { title: '评级过程', from: v.gradeTableId, columns: ['步骤', '评级', '依据'] },
    ].filter(t => t.from !== tableId || losses.length),
  })
  if (out.value.found === false) return failed('station_diagnose', out)
  return card(out, { tableId, gradeTableId: v.gradeTableId, runId: v.runId, station: v.station, name: v.name, gradeSteps: v.gradeSteps, items: v.items })
}

/** score_simulate in the answer mode: the scenario, then its card (measures, items with weights, this station, affected stations). */
export async function simulateCard(svc: RunServices, args: Args): Promise<ToolOutcome> {
  const s = await scoreSimulate(svc, args)
  if (s.value.found === false) return s
  const v = s.value as Record<string, any>
  if (!v.compareTableId) {
    // nextGrade without a reachable change: no scenario run, the search note is the answer
    const search = saveToolTable('score_simulate', String(v.runId), [
      { key: 'name', label: '站点', lineage: libraryLink(String(v.versionId), 'station') },
      { key: 'item', label: '考核项', lineage: inline(textNode('考核项', '升级搜索改的考核项。')) },
      { key: 'note', label: '搜索结果', lineage: inline(textNode('搜索结果', '引擎把这一项的度量改到最好之前逐步重算评级的结果。')) },
    ], [{ name: String(v.name), item: str(args.nextGrade), note: String(v.nextGrade?.note ?? '没有可行的改动') }])
    const row = String(v.name)
    const out = await answer(svc, {
      conclusion: '{站} 只靠{项}升不到下一级：{结果}。',
      slots: { 站: { cell: search, column: '站点', row }, 项: { cell: search, column: '考核项', row }, 结果: { cell: search, column: '搜索结果', row } },
      tables: [{ title: '升级搜索', from: search, columns: ['站点', '考核项', '搜索结果'] }],
    })
    return out.value.found === false ? failed('score_simulate', out) : card(out, { runId: v.runId, nextGrade: v.nextGrade })
  }
  const items = v.itemTableId ? toolTable(String(v.itemTableId)) : null
  const item = items?.rows[0]
  // a scenario run always has measure changes; the focus station's first
  const changes = (v.measureChanges ?? []) as { station: string; name: string; measureName: string }[]
  const measure = changes.find(c => c.station === v.station) ?? changes[0]!
  const at = (column: string) => ({ cell: v.measureTableId, column, row: { 站点: measure.name, 度量: measure.measureName } })
  // a station without a total (a measure of a weighted item is missing) has none before or after: say what is missing
  const compare = toolTable(String(v.compareTableId))
  const totalKey = compare?.columns.find(c => c.label === '总分')?.key
  const noTotal = !!compare && !!totalKey && compare.rows.every(r => typeof r[totalKey] !== 'object')
  let whyTable = ''
  if (noTotal) {
    const base = loadRun(svc, String(v.baselineRunId ?? v.runId))
    const sc = (base?.run.result.scores as any[] | undefined)?.find(x => x.station === v.station)
    const missing = (sc?.items as any[] | undefined)?.filter(i => i.category === 'weight' && i.assessed !== false && typeof i.score?.value !== 'number')
      .map(i => `${i.item}：${i.score?.missing?.detail ?? i.metric?.missing?.detail ?? '得分缺值'}`) ?? []
    whyTable = saveToolTable('score_simulate', String(v.runId), [
      { key: 'name', label: '站点', lineage: libraryLink(String(v.versionId), 'station') },
      { key: 'why', label: '缺总分原因', lineage: inline(textNode('缺总分原因', '本站权重项里得分缺值的项和引擎给的原因；缺一项就没有总分，也就没有评级。')) },
    ], [{ name: String(v.name), why: missing.join('；') || String(sc?.total?.missing?.detail ?? '总分缺值') }])
  }
  const out = await answer(svc, {
    conclusion: [
      '{站} 的{度量}从 {度前} 改为 {度后}',
      item ? `，{项}得分 {项前} → {项后}（权重 {权}，失分 {失前} → {失后}）` : '',
      noTotal ? '，改动前后都算不出总分和评级（{缺}），奖金、扣罚也不变' : `，总分 {总前} → {总后}，${v.grade?.before === v.grade?.after ? '评级仍是 {级前}' : '评级 {级前} → {级后}'}`,
      v.affected > 1 ? '；受影响的站点共 {影响} 个' : '',
      '。',
    ].join(''),
    slots: {
      站: at('站点'), 度量: at('度量'), 度前: at('现行值'), 度后: at('改动后值'),
      ...(item ? {
        项: { cell: v.itemTableId, column: '考核项', row: String(item.item) }, 项前: { cell: v.itemTableId, column: '现行得分', row: String(item.item) }, 项后: { cell: v.itemTableId, column: '改动后得分', row: String(item.item) },
        权: { cell: v.itemTableId, column: '权重', row: String(item.item) }, 失前: { cell: v.itemTableId, column: '现行失分', row: String(item.item) }, 失后: { cell: v.itemTableId, column: '改动后失分', row: String(item.item) },
      } : {}),
      ...(noTotal ? { 缺: { cell: whyTable, column: '缺总分原因', row: String(v.name) } } : {
        总前: { cell: v.compareTableId, column: '总分', row: '现行' }, 总后: { cell: v.compareTableId, column: '总分', row: '改动后' },
        级前: { cell: v.compareTableId, column: '评级', row: '现行' },
        ...(v.grade?.before === v.grade?.after ? {} : { 级后: { cell: v.compareTableId, column: '评级', row: '改动后' } }),
      }),
      ...(v.affected > 1 ? { 影响: { count: v.tableId } } : {}),
    },
    tables: [
      { title: '改动的度量', from: v.measureTableId, columns: ['站点', '度量', '现行值', '改动后值'] },
      ...(v.itemTableId ? [{ title: '本站考核项前后（失分 = 权重 × (100 − 得分) ÷ 100）', from: v.itemTableId, columns: ['考核项', '权重', '现行得分', '改动后得分', '现行失分', '改动后失分'] }] : []),
      { title: '本站前后对比', from: v.compareTableId, columns: ['场景', '总分', '评级', '奖金', '扣罚'] },
      ...(v.tableId && v.affected > 1 ? [{ title: '受影响的站点', from: v.tableId, columns: ['站点', '评级', '现行总分', '改动后总分', '现行奖金', '改动后奖金'], rows: { limit: 10 } }] : []),
    ],
  })
  if (out.value.found === false) return failed('score_simulate', out)
  return card(out, {
    runId: v.runId, baselineRunId: v.baselineRunId, scenarioRunId: v.scenarioRunId, compareTableId: v.compareTableId,
    ...(v.itemTableId ? { itemTableId: v.itemTableId } : {}), ...(v.measureTableId ? { measureTableId: v.measureTableId } : {}), ...(v.tableId ? { tableId: v.tableId } : {}),
    ...(v.nextGrade ? { nextGrade: v.nextGrade } : {}),
  })
}
