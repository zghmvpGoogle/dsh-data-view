// metric_query: library metrics and measures over the engine run, per station or grouped by 排名区域 / 站点难度 / 全市
// (docs/review-2026-10-29.md §6.2). A station's value is the engine's own trace value. A group's value is the
// metric's formula over the group's summed measures (分子之和 ÷ 分母之和), never an average of station ratios; a
// metric built on an average measure (单均时长) or without a single formula is not grouped and says why. The result
// is a tool table `answer` cites; every column opens the library object or the grouping rule.
import type { StepMeta, TableColumn, TaggedNumber } from '@dsa/fixtures'
import type { LibraryDoc } from '@dsa/library-host/client'
import { derivedNode, inline, libraryLink, textNode } from './column-lineage.ts'
import { engineRun, groupOf, provenanceForRun, tagged, type Provenance } from './compute.ts'
import { notFound, str, type Args, type ToolOutcome } from './handlers.ts'
import { dateRangeOf, fmtValue, loadRun, pickEntry, rangeText, SAMPLE_SOURCE, stationName, type RunServices } from './run-util.ts'
import { saveToolTable } from './tool-tables.ts'
import { activeWarehouse, rangeOfInput } from './warehouse.ts'
import { nearest } from './answer/near.ts'
import { parseSort, parseWhere } from './answer/select.ts'
import type { SourceTable } from './answer/sources.ts'

const BY = { 站点: 'station', 排名区域: '排名区域', 区域: '排名区域', 站点难度: '站点难度', 难度: '站点难度', 全市: 'city', 全城: 'city' } as const
type By = typeof BY[keyof typeof BY]
const ADDITIVE = new Set(['count', 'sum'])
const PREVIEW = 30

interface Item { id: string; name: string; unit?: string; kind: 'metric' | 'measure'; object: any }
type Value = { value: number | null; missing?: { kind: string; detail: string } }

const names = (raw: unknown): string[] => (Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(/[,，、]/u) : []).map(s => s.trim()).filter(Boolean)

function itemOf(doc: LibraryDoc, name: string): Item | { error: string } {
  const norm = (s: unknown) => String(s ?? '').replace(/\s+/g, '').toLowerCase()
  const q = norm(name)
  const hit = (list: any[]) => list.find(o => [o.id, o.name, ...(o.aliases ?? [])].some(n => norm(n) === q))
  const metric = hit(doc.metrics ?? [])
  if (metric) return { id: metric.id, name: metric.name, unit: metric.unit, kind: 'metric', object: metric }
  const measure = hit(doc.measures ?? [])
  if (measure) return { id: measure.id, name: measure.name, unit: measure.unit, kind: 'measure', object: measure }
  const near = nearest(name, [...(doc.metrics ?? []), ...(doc.measures ?? [])].map((o: any) => o.name))
  return { error: `指标库里没有指标或度量「${name}」${near.length ? `，是不是「${near.join('」或「')}」？` : ''}` }
}

const OPS: Readonly<Record<string, string>> = { div: '除法', min: '取小', max: '取大' }
const refName = (doc: LibraryDoc, ref: string): string => [...(doc.metrics ?? []), ...(doc.measures ?? [])].find((o: any) => o.id === ref)?.name ?? ref
const notAdditive = (measure: any): string => `度量「${measure.name}」是${measure.aggregation === 'avg' ? '均值' : '不可相加的值'}，不能把各站相加`

type Form = { form: 'ratio' | 'linear' | 'quantity' } | { error: string }

/**
 * How a metric adds up over a group of stations. A ratio of two sums of additive quantities (constant factors
 * allowed) is its formula over the group's sums; such a sum alone is the same; a quantity built with 取小 / 取大
 * (需求单量) is the sum of the station values. Anything else (an average measure, a ratio inside the formula, a value
 * the scoring rule computes) is not grouped, and the reason says why.
 */
function formOf(doc: LibraryDoc, metric: any, seen: readonly string[] = []): Form {
  const ast = metric.formula?.ast
  if (!ast) return { error: `「${metric.name}」没有单一公式（由计分规则或规则表计算），不能按组重算` }
  if (seen.includes(metric.id)) return { error: '指标公式循环引用' }
  const ref = (id: string): string | null => {
    const measure = (doc.measures ?? []).find((m: any) => m.id === id)
    if (measure) return ADDITIVE.has(measure.aggregation) ? null : notAdditive(measure)
    const inner = (doc.metrics ?? []).find((m: any) => m.id === id)
    if (!inner) return `没有对象 ${id}`
    const form = formOf(doc, inner, [...seen, metric.id])
    return 'error' in form ? form.error : form.form === 'ratio' ? `「${inner.name}」是比率，不能把各站相加` : null
  }
  /** null when the node is a sum of additive quantities with constant factors. */
  const linear = (node: any): string | null => {
    if (node.ref !== undefined) return ref(node.ref)
    if (node.const !== undefined) return '公式里有单独的常数项，按组相加会改变它'
    if (node.op === 'add' || node.op === 'sub') return (node.args ?? []).map(linear).find((e: string | null) => e) ?? null
    if (node.op === 'mul') {
      const varying = (node.args ?? []).filter((a: any) => a.const === undefined)
      return varying.length === 1 ? linear(varying[0]) : '公式里有两个量相乘，不能按组相加'
    }
    return `公式含${OPS[node.op] ?? node.op}，不能按组相加`
  }
  /** null when the node has no division and every reference adds up. */
  const quantity = (node: any): string | null => {
    if (node.ref !== undefined) return ref(node.ref)
    if (node.const !== undefined) return null
    if (node.op === 'div') return '公式含除法'
    return (node.args ?? []).map(quantity).find((e: string | null) => e) ?? null
  }
  if (ast.op === 'div' && ast.args?.length === 2) {
    const why = linear(ast.args[0]) ?? linear(ast.args[1])
    return why ? { error: `「${metric.name}」不是两个可相加量之比（${why}），不能按组重算` } : { form: 'ratio' }
  }
  if (!linear(ast)) return { form: 'linear' }
  const why = quantity(ast)
  return why ? { error: `「${metric.name}」不能按组相加（${why}）` } : { form: 'quantity' }
}

/**
 * The measures behind `items` whose mapping counts a statistics window other than the calendar month (4.17 薪资工单:
 * first month 1–28): that is the scheme's number, not the month's. A question that names the month wants the whole
 * month, so the note says how to get it (h16 took the 1–28 count for 10 月).
 */
async function windowNotes(svc: RunServices, items: Item[], station: string | undefined, traces: Record<string, any>, period: string): Promise<string[]> {
  const wh = (await activeWarehouse(svc)).warehouse
  if (!wh || !/^\d{4}-\d{2}$/.test(period)) return []
  const measureIds = new Set<string>()
  for (const item of items) {
    if (item.kind === 'measure') { measureIds.add(item.id); continue }
    for (const input of (station ? traces[`${station}/metric/${item.id}`]?.inputs : null) ?? []) {
      const m = /\/measure\/(.+)$/.exec(String(input.from ?? ''))
      if (m) measureIds.add(m[1]!)
    }
  }
  const [y, mo] = period.split('-').map(Number) as [number, number]
  const month = { from: `${period}-01`, to: `${period}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`, period }
  const notes: string[] = []
  for (const row of wh.mappings) {
    const cut = (row.window as { cutoffDay?: unknown; firstPeriod?: unknown } | undefined)
    if (row.kind !== 'measure' || !cut || typeof cut.cutoffDay !== 'number' || !measureIds.has(row.target) || row.period === 'previous') continue
    // as datasource windowFor: ends on cutoffDay, starts the day after last month's cutoffDay (the 1st in firstPeriod)
    const day = (d: Date) => d.toISOString().slice(0, 10)
    const w = {
      from: typeof cut.firstPeriod === 'string' && period <= cut.firstPeriod ? month.from : day(new Date(Date.UTC(y, mo - 2, cut.cutoffDay + 1))),
      to: day(new Date(Date.UTC(y, mo - 1, cut.cutoffDay))),
    }
    const raw = row.table && row.dateColumn ? `用 sql_query 对 ${row.table} 按 ${row.dateColumn} 在 ${month.from} 至 ${month.to} 取 ${row.value}` : '用 sql_query 按原始表取整月'
    notes.push(`度量 ${row.target} 按方案统计窗口 ${w.from} 至 ${w.to} 取数（考核口径），不是 ${month.from} 至 ${month.to} 整月；from / to 写整月也仍按这个窗口。用户问的是自然月（如“10月”加总）时，${raw}，主答案给整月数，考核窗口只作说明`)
  }
  return notes
}

/**
 * metric_query.
 * @param args - metrics (names, ids or aliases of metrics or measures), by (站点 | 排名区域 | 站点难度 | 全市), where
 *   (on the station rows, e.g. 站点难度 = A), sort, limit, from / to (a date range trial), city / versionId.
 */
export async function metricQuery(svc: RunServices, args: Args): Promise<ToolOutcome> {
  const entry = pickEntry(svc.store, args)
  const doc = entry ? svc.store.doc(entry.versionId) : null
  if (!entry || !doc) return notFound('metric_query', '没有可用的指标库版本')
  const wanted = names(args.metrics ?? args.metric)
  if (!wanted.length) return notFound('metric_query', '缺少 metrics：要查的指标或度量名，如 ["配送准时率", "推配送订单"]')
  const items: Item[] = []
  for (const name of wanted) {
    const got = itemOf(doc, name)
    if ('error' in got) return notFound('metric_query', got.error)
    if (!items.some(i => i.id === got.id)) items.push(got)
  }
  const byText = str(args.by) || '站点'
  const by = (BY as Record<string, By>)[byText]
  if (!by) return notFound('metric_query', `by「${byText}」不支持：写 站点、排名区域、站点难度 或 全市${/日期|天|日/.test(byText) ? '；按日期看请用 sql_query 查日表' : ''}`)
  const dates = dateRangeOf(args, entry.period)
  if ('error' in dates) return notFound('metric_query', dates.error)
  const ready = await engineRun(svc, entry, dates.range)
  if ('error' in ready) return notFound('metric_query', ready.error)
  const loaded = loadRun(svc, ready.summary.id)
  if (!loaded) return notFound('metric_query', `运行 ${ready.summary.id} 不存在或已被清理`)
  const { run } = loaded
  const p: Provenance = ready.provenance ?? provenanceForRun(run, null)
  const traces = run.result.traces as Record<string, any>
  const inputOf = new Map(((run.input?.stations ?? []) as any[]).map(s => [s.id as string, s]))
  const stations = (run.result.scores as any[]).map(s => s.station as string)

  /** A station's value of an item: the metric trace, else the measure trace or input. */
  const stationValue = (st: string, item: Item): Value => {
    if (item.kind === 'metric') {
      const trace = traces[`${st}/metric/${item.id}`]
      return trace && typeof trace.value === 'number' ? { value: trace.value } : { value: null, missing: { kind: 'missing', detail: trace?.missing?.detail ?? '缺值' } }
    }
    const trace = traces[`${st}/measure/${item.id}`]
    const v = trace ? trace.value : inputOf.get(st)?.measures?.[item.id]
    return typeof v === 'number' && Number.isFinite(v) ? { value: v } : { value: null, missing: { kind: 'missing', detail: `缺少度量「${item.name}」` } }
  }
  const traceOf = (st: string, item: Item): string | undefined => (traces[`${st}/${item.kind}/${item.id}`] ? `${st}/${item.kind}/${item.id}` : undefined)

  // station rows, filtered by where on the station level
  const label = (item: Item) => item.name
  const stationColumns: TableColumn[] = [
    { key: 'name', label: '站点', lineage: libraryLink(entry.versionId, 'station') },
    { key: 'region', label: '排名区域', lineage: inline(textNode('排名区域', '站点资料里的排名区域，取自本次运行的输入。')) },
    { key: 'difficulty', label: '站点难度', lineage: inline(textNode('站点难度', '站点资料里的站点难度等级（A–D），取自本次运行的输入。')) },
    ...items.map((item): TableColumn => ({ key: item.id, label: label(item), align: 'end', lineage: libraryLink(entry.versionId, item.id) })),
  ]
  const num = (item: Item, v: number, trace?: string): TaggedNumber => tagged(p, v, fmtValue(v, item.unit), trace, trace ? run.id : undefined)
  const stationRows = stations.map(st => ({
    st,
    row: {
      name: stationName(run, st), region: groupOf(run, st, '排名区域'), difficulty: groupOf(run, st, '站点难度'),
      ...Object.fromEntries(items.map(item => {
        const v = stationValue(st, item)
        return [item.id, v.value === null ? '—' : num(item, v.value, traceOf(st, item))]
      })),
    } as Record<string, any>,
  }))
  const asSource = (columns: TableColumn[], rows: Record<string, any>[]): SourceTable => ({
    id: 'metric_query', tool: 'metric_query', runId: run.id, columns: columns.map(c => ({ key: c.key, label: c.label })), rows,
    tag: p.label === 'measured' ? 'computed' : 'assumed', dataLabel: '', sample: p.kind === 'sample', synthetic: p.synthetic,
  })
  const where = parseWhere(asSource(stationColumns, stationRows.map(r => r.row)), args.where)
  if (!where.ok) return notFound('metric_query', `where：${where.error}`)
  const kept = stationRows.filter(r => where.value(r.row))
  if (!kept.length) return notFound('metric_query', `按条件「${String(args.where)}」没有站点`)

  let columns: TableColumn[]
  let rows: Record<string, any>[]
  const notGrouped: string[] = []
  if (by === 'station') {
    columns = stationColumns
    rows = kept.map(r => r.row)
  } else {
    const { evalAst } = await svc.proposalService.pipeline()
    const reasons = new Map<string, string>()
    const no = (detail: string): Value => ({ value: null, missing: { kind: 'not-grouped', detail } })
    /** An item over a group; a metric counts the stations that have its value. */
    const groupValue = (item: Item, group: readonly string[]): Value => {
      if (item.kind === 'measure') {
        if (!ADDITIVE.has(item.object.aggregation)) return no(notAdditive(item.object))
        const values = group.map(st => stationValue(st, item).value).filter((v): v is number => v !== null)
        return values.length ? { value: values.reduce((a, b) => a + b, 0) } : no(`本组没有站点有「${item.name}」`)
      }
      const form = formOf(doc, item.object)
      if ('error' in form) return no(form.error)
      const counted = group.filter(st => typeof traces[`${st}/metric/${item.id}`]?.value === 'number')
      if (!counted.length) return no(`本组没有站点有「${item.name}」的值`)
      if (form.form === 'quantity') return { value: counted.reduce((a, st) => a + traces[`${st}/metric/${item.id}`].value, 0) }
      // the values each station's metric was computed with (an overlay such as the must-day factor included)
      const sumOf = (ref: string): Value => {
        let total = 0
        for (const st of counted) {
          const input = (traces[`${st}/metric/${item.id}`].inputs ?? []).find((i: any) => i.from === `${st}/measure/${ref}` || i.from === `${st}/metric/${ref}`)
          if (typeof input?.value !== 'number') return no(`${stationName(run, st)} 的「${item.name}」没有记下「${refName(doc, ref)}」`)
          total += input.value
        }
        return { value: total }
      }
      return evalAst(item.object.formula.ast, sumOf) as Value
    }
    const field = by === 'city' ? null : by
    const groups = new Map<string, string[]>()
    for (const r of kept) {
      const key = field ? groupOf(run, r.st, field) : '全市'
      groups.set(key, [...(groups.get(key) ?? []), r.st])
    }
    const keys = [...groups.keys()].sort((a, b) => a.localeCompare(b, 'zh'))
    if (field) { groups.set('全市', kept.map(r => r.st)); keys.push('全市') }
    const groupLabel = field ?? '范围'
    columns = [
      { key: 'group', label: groupLabel, lineage: inline(textNode(groupLabel, field ? `站点资料里的${field}；最后一行“全市”是全部${args.where ? '符合条件的' : ''}站点。` : `全部${args.where ? '符合条件的' : ''}站点。`)) },
      { key: 'stations', label: '站数', align: 'end', lineage: inline(derivedNode('站数', '站数 = 本组的{站点}个数', { 站点: libraryLink(entry.versionId, 'station') }, { description: '每个指标只用本组有值的站点汇总。' })) },
      ...items.map((item): TableColumn => ({
        key: item.id, label: item.name, align: 'end',
        lineage: inline(derivedNode(item.name, item.kind === 'metric'
          ? `${item.name}（按组）= 用本组各站的度量之和代入{${item.name}}的公式`
          : `${item.name}（按组）= 本组各站{${item.name}}之和`, { [item.name]: libraryLink(entry.versionId, item.id) }, {
          description: item.kind === 'metric'
            ? '比率不对各站求平均：分子、分母各自对本组站点求和后再相除。没有值的站点不计入。'
            : '本组有值的站点相加。',
        })),
      })),
    ]
    rows = keys.map(key => {
      const group = groups.get(key)!
      return {
        group: key, stations: tagged(p, group.length, String(group.length)),
        ...Object.fromEntries(items.map(item => {
          const v = groupValue(item, group)
          if (v.value === null && v.missing) reasons.set(item.name, v.missing.detail)
          return [item.id, v.value === null ? '—' : num(item, v.value)]
        })),
      }
    })
    for (const [name, reason] of reasons) notGrouped.push(`${name}：${reason}`)
  }
  const sort = parseSort(asSource(columns, rows), args.sort ?? (by === 'station' && items[0] ? `${items[0].name} asc` : undefined))
  if (!sort.ok) return notFound('metric_query', `sort：${sort.error}`)
  if (sort.value && by === 'station') rows = [...rows].sort(sort.value)
  else if (sort.value) rows = [...rows.filter(r => r.group !== '全市').sort(sort.value), ...rows.filter(r => r.group === '全市')]
  if (args.limit !== undefined) {
    const n = Number(args.limit)
    if (!Number.isInteger(n) || n < 1) return notFound('metric_query', `limit 要写正整数，写的是 ${JSON.stringify(args.limit)}`)
    rows = rows.slice(0, n)
  }
  const tableId = saveToolTable('metric_query', run.id, columns, rows)
  const range = rangeOfInput(run.input)
  const windows = range ? [] : await windowNotes(svc, items, stations[0], traces, entry.period)
  const shown = (cell: any): string | number => (typeof cell === 'object' && cell !== null && 'v' in cell ? cell.text ?? cell.v : cell)
  const preview = rows.slice(0, PREVIEW).map(r => Object.fromEntries(columns.map(c => [c.label, shown(r[c.key])])))
  const meta: StepMeta = {
    kind: 'dsa/step', tool: 'metric_query', status: p.label === 'assumed' ? 'assumption' : 'ok', runId: run.id,
    dataSource: p.kind === 'sample' ? SAMPLE_SOURCE : p.sourceText,
    summary: `${items.map(i => i.name).join('、')} · 按${byText} · ${rows.length} 行${range ? ` · ${rangeText(range)}` : ''} · ${p.summarySuffix}`,
    facts: [
      { label: '标签', value: p.tagText },
      { label: '方案版本', value: entry.label },
      { label: '数据来源', value: p.sourceText },
      ...(args.where ? [{ label: '条件', value: String(args.where) }] : []),
      ...(range ? [{ label: '统计区间', value: `${rangeText(range)} · 日期区间试算，不是月度考核结果` }] : []),
      ...(ready.ignoredRange && dates.range ? [{ label: '统计区间', value: `样例城市只有 ${entry.period} 整月的汇总，没有按日期截取` }] : []),
      ...(notGrouped.length ? [{ label: '未汇总', value: notGrouped.join('；') }] : []),
      ...windows.map(w => ({ label: '统计窗口', value: w })),
      { label: '运行', value: run.id },
    ],
    preview: { columns, rows: rows.slice(0, 8), totalRows: rows.length },
    traces: {},
  }
  return {
    value: {
      tableId, runId: run.id, versionId: entry.versionId, city: run.city, by: byText,
      columns: columns.map(c => c.label), rows: preview, totalRows: rows.length, ...(rows.length > PREVIEW ? { truncated: true } : {}),
      ...(notGrouped.length ? { notGrouped } : {}),
      ...(windows.length ? { statisticsWindow: windows } : {}),
      cite: `answer 引用这张表写 "${tableId}"：表格 from: "${tableId}"，结论槽位 {cell: "${tableId}", column, row} 或 {count|sum|avg: "${tableId}", …}`,
      label: p.label, dataSource: p.dataSource, note: p.note, ...(p.kind === 'warehouse' ? { synthetic: p.synthetic } : {}),
      ...(range ? { range: { ...range, trial: '日期区间试算，不是月度考核结果' } } : {}),
    },
    meta,
  }
}
