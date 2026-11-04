/**
 * The 结果 tab's view of one result (docs/board-redesign-plan.md §4.1–4.2), built from the same card meta the
 * conversation shows, so the tab never shows a different table from the reply. Tagged numbers and column lineage
 * are kept as they are: every number still opens its calculation and every header its lineage.
 */
import { evidenceTabLabels } from '../views/compact.ts'
import type { AssumptionItem, CellValue, DataProvenance, DsaComponent, DsaMeta, RiskItem, TableColumn, TaggedNumber, TraceRecord } from '@dsa/fixtures'
import { provenanceFrom } from '../parts/provenance.ts'

/** One key number of the stat strip. */
export interface ResultStat {
  readonly label: string
  readonly value: TaggedNumber | string
}

/** A tool table kept with the snapshot (all rows). */
export interface SnapshotTable {
  readonly id: string
  readonly columns: readonly TableColumn[]
  readonly rows: readonly Readonly<Record<string, CellValue | number>>[]
}

/** What the tab shows for one result. */
export interface ResultView {
  readonly kind: DsaMeta['kind']
  readonly title: string
  /** Scope line: version, range, data source words. */
  readonly scope: readonly string[]
  /** Data source label for the banner (合成数仓 / 样例数据 …); empty when the meta does not say. */
  readonly dataLabel: string
  /** Where the numbers came from (F2.4): the meta's own, else read from `dataLabel`; null when nothing says. */
  readonly provenance: DataProvenance | null
  readonly conclusion: { readonly text: string; readonly numbers: Readonly<Record<string, TaggedNumber>> } | null
  readonly stats: readonly ResultStat[]
  /** Views the switch offers, first is the default; each is an evidence component the card library draws. */
  readonly views: readonly ResultViewItem[]
  readonly assumptions: readonly AssumptionItem[]
  readonly risks: readonly RiskItem[]
  readonly traces: Readonly<Record<string, TraceRecord>>
  readonly runId?: string
}

/** Ranked bars of one numeric column (the panel's own view; bars start at zero). */
export interface RankedBars {
  readonly type: 'ranked'
  readonly title: string
  readonly unit: string
  readonly valueLabel: string
  readonly rows: readonly { readonly label: string; readonly value: TaggedNumber }[]
}

export interface ResultViewItem {
  readonly id: string
  /** 表 / 条形图 / 分布 / 趋势 / 分解. */
  readonly label: string
  readonly component: DsaComponent | RankedBars
}

/** Facts of a step card that belong on the scope line, not in the stat strip. */
const SCOPE_FACTS = new Set(['方案版本', '数据来源', '统计区间', '日期区间'])
/** Facts that are identifiers or tags, shown nowhere in the strip. */
const HIDDEN_FACTS = new Set(['运行', '标签', '代确认决策', '缺值', '取数缺值'])

const isTagged = (value: unknown): value is TaggedNumber => typeof value === 'object' && value !== null && typeof (value as { v?: unknown }).v === 'number' && typeof (value as { text?: unknown }).text === 'string'

const KIND_LABEL: Readonly<Record<DsaComponent['type'], string>> = {
  table: '表', distribution: '分布', trend: '趋势', bars: '对比', tree: '分解', graph: '关系', process: '过程',
}

/** A number cell's value, or null. */
function numberOf(cell: CellValue | number | undefined): number | null {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null
  if (isTagged(cell)) return cell.v
  return null
}

/** Text of a cell for a bar label. */
function textOf(cell: CellValue | number | undefined): string {
  if (typeof cell === 'string') return cell
  if (typeof cell === 'number') return String(cell)
  if (cell && typeof cell === 'object' && 'text' in cell) return cell.text
  return ''
}

/**
 * A ranked bar view of a table that has a name column and exactly one numeric column the reader would compare
 * (§4.2: 表 ↔ 条形图). Null for anything else, or for fewer than 2 or more than 40 rows.
 */
export function barsOf(table: Extract<DsaComponent, { type: 'table' }>): RankedBars | null {
  if (table.rows.length < 2 || table.rows.length > 40) return null
  const numeric = table.columns.filter(column => table.rows.every(row => numberOf(row[column.key]) !== null))
  const name = table.columns.find(column => !numeric.includes(column) && table.rows.every(row => typeof row[column.key] === 'string'))
  if (!name || numeric.length !== 1) return null
  const value = numeric[0] as TableColumn
  return {
    type: 'ranked',
    title: table.title,
    unit: value.unit ?? '',
    valueLabel: value.label,
    rows: table.rows.map(row => {
      const cell = row[value.key]
      return { label: textOf(row[name.key]), value: isTagged(cell) ? cell : { v: numberOf(cell) ?? 0, text: textOf(cell), tag: 'computed' } }
    }),
  }
}

function viewsOf(components: readonly DsaComponent[]): ResultViewItem[] {
  const drawn = components.filter(component => component.type !== 'graph' && component.type !== 'process')
  // several components: each tab says what it is (its title, the shared prefix left out); one: its kind
  const titles = evidenceTabLabels(drawn.map(component => ('title' in component ? component.title : '')))
  const several = drawn.length > 1
  const out: ResultViewItem[] = []
  drawn.forEach((component, index) => {
    const name = several ? (titles[index] || KIND_LABEL[component.type]) : KIND_LABEL[component.type]
    out.push({ id: `v${index}`, label: name, component })
    if (component.type === 'table') {
      const bars = barsOf(component)
      if (bars) out.push({ id: `v${index}b`, label: several ? `${name}（条形图）` : '条形图', component: bars })
    }
  })
  return out
}

/** A snapshot table as a table component: the whole table, not the card's preview. */
function tableComponent(title: string, table: SnapshotTable): Extract<DsaComponent, { type: 'table' }> {
  return {
    type: 'table',
    title,
    resultId: table.id,
    columns: table.columns,
    rows: table.rows.map(row => {
      const out: Record<string, CellValue> = {}
      for (const [key, cell] of Object.entries(row)) out[key] = typeof cell === 'number' ? String(cell) : cell
      return out
    }),
    totalRows: table.rows.length,
  }
}

function firstTitle(components: readonly DsaComponent[]): string {
  for (const component of components) if ('title' in component && component.title) return component.title
  return ''
}

function stepTitle(summary: string): string {
  return summary.split(' · ').filter(part => !/^run-|^res_|^sc_/u.test(part)).slice(0, 2).join(' · ') || summary
}

/**
 * Build the tab's view of a result.
 * @param meta - the card meta (snapshot or rerun).
 * @param tables - the tool tables the call registered (all rows), when the snapshot kept them.
 * @param title - the snapshot's title; the meta's own wording is used when absent.
 * @returns the view, or null for a meta the tab does not show.
 */
export function viewOf(meta: DsaMeta, tables: readonly SnapshotTable[] = [], title = ''): ResultView | null {
  if (meta.kind === 'dsa/render') {
    const batch = meta.batch.split(' · ').filter(part => !/^run-/u.test(part))
    return {
      kind: meta.kind,
      title: title || firstTitle(meta.evidence) || '回答',
      scope: [meta.scheme, ...batch].filter(Boolean),
      dataLabel: batch[0] ?? '',
      provenance: meta.provenance ?? (batch[0] ? provenanceFrom({ label: batch[0] }) : null),
      conclusion: { text: meta.conclusion.text, numbers: meta.conclusion.numbers },
      stats: [],
      views: viewsOf(meta.evidence),
      assumptions: meta.assumptions,
      risks: meta.risks,
      traces: meta.traces,
      ...(meta.runId ? { runId: meta.runId } : {}),
    }
  }
  if (meta.kind === 'dsa/step') {
    const scope: string[] = []
    const stats: ResultStat[] = []
    for (const fact of meta.facts) {
      if (SCOPE_FACTS.has(fact.label)) scope.push(typeof fact.value === 'string' ? fact.value : (fact.value.text ?? String(fact.value.v)))
      else if (!HIDDEN_FACTS.has(fact.label) && stats.length < 4 && (isTagged(fact.value) || fact.value.length <= 24)) stats.push({ label: fact.label, value: fact.value })
    }
    const name = title || stepTitle(meta.summary)
    const first = tables[0]
    const table = first
      ? tableComponent(name, first)
      : meta.preview ? { type: 'table' as const, title: name, resultId: '', columns: meta.preview.columns, rows: meta.preview.rows, totalRows: meta.preview.totalRows } : null
    return {
      kind: meta.kind,
      title: name,
      scope,
      dataLabel: meta.dataSource ?? '',
      provenance: meta.provenance ?? (meta.dataSource ? provenanceFrom({ label: meta.dataSource }) : null),
      conclusion: null,
      stats,
      views: table ? viewsOf([table]) : [],
      assumptions: [],
      risks: [],
      traces: meta.traces,
      ...(meta.runId ? { runId: meta.runId } : {}),
    }
  }
  if (meta.kind === 'dsa/reconcile') {
    return {
      kind: meta.kind,
      title: title || '对账结果',
      scope: [meta.version, meta.period].filter(Boolean),
      dataLabel: meta.sample ? '样例数据' : '',
      provenance: meta.sample ? provenanceFrom({ source: 'sample' }) : meta.synthetic ? provenanceFrom({ source: 'warehouse', label: '合成数仓', synthetic: true }) : null,
      conclusion: null,
      stats: [],
      views: [],
      assumptions: [],
      risks: [],
      traces: meta.traces,
      runId: meta.runId,
    }
  }
  return null
}

/** Whether the table view holds more rows than the card showed (the tab's reason to exist for a step). */
export function fullerThanCard(meta: DsaMeta, tables: readonly SnapshotTable[]): boolean {
  return meta.kind === 'dsa/step' && Boolean(meta.preview) && (tables[0]?.rows.length ?? 0) > (meta.preview?.rows.length ?? 0)
}
