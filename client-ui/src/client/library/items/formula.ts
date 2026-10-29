/**
 * Pure presentation of an item's formula lineage: token pieces, mapping summary,
 * fallback when lineage is missing, and the old `measures` view landing on the
 * 考核项 subpage. The component in `ItemFormula.tsx` only renders this.
 */
import type { FormulaToken, LineageRef } from '../../remote.ts'

/** '' on the item list; 'measures' is 度量与映射 inside 考核项. */
export type ItemsSub = '' | 'measures'

export type MeasureFilterPlace = 'all' | 'unmapped' | 'mapped'

/** Views after `measures` has been folded into 考核项. */
export type LibraryPlaceView = 'overview' | 'items' | 'review' | 'rules' | 'changes' | 'cases'

export interface LibraryPlace {
  view: LibraryPlaceView
  itemsSub: ItemsSub
  measureFilter: MeasureFilterPlace
}

const VIEWS = new Set<string>(['overview', 'items', 'review', 'rules', 'changes', 'cases'])

/**
 * Where a stored or linked place opens.
 * `view: 'measures'` is the old 度量与映射 page (nav, `focus`/`setView`, a restored
 * snapshot). It opens 考核项 → 度量与映射. `measureFilter` is kept.
 * Clicking 考核项 in the nav calls `setView('items')`, which closes the subpage;
 * this function does not — a restored `items` + `measures` pair stays there.
 * @param input - a workbench snapshot, a blocker `go`, or null.
 * @returns the place to open.
 */
export function libraryPlace(input: {
  view?: string | null
  itemsSub?: string | null
  measureFilter?: string | null
} | null | undefined): LibraryPlace {
  const measureFilter: MeasureFilterPlace = input?.measureFilter === 'unmapped' || input?.measureFilter === 'mapped'
    ? input.measureFilter
    : 'all'
  if (input?.view === 'measures') return { view: 'items', itemsSub: 'measures', measureFilter }
  const raw = input?.view ?? ''
  const view: LibraryPlaceView = VIEWS.has(raw) ? raw as LibraryPlaceView : 'overview'
  const itemsSub: ItemsSub = view === 'items' && input?.itemsSub === 'measures' ? 'measures' : ''
  return { view, itemsSub, measureFilter }
}

/** One piece of a formula line. `ref` is a lineage id the reader can open. */
export interface FormulaPiece {
  text: string
  ref?: string
}

/** Shown when a requested lineage errors or comes back null. */
export const FORMULA_UNAVAILABLE = '公式溯源暂时不可用'

export const METRIC_FORMULA_LABEL = '指标公式'
export const SCORING_FORMULA_LABEL = '计分公式'
export const USED_LABEL = '用到的指标'

const KIND_LABEL: Record<string, string> = {
  metric: '指标',
  measure: '度量',
  scoringRule: '考核项计分',
  aggregation: '总分',
  gradeRule: '评级',
  payoutRule: '奖惩',
  override: '覆盖规则',
  target: '目标值',
  param: '参数',
  station: '站点',
}

/** Chinese kind, or the raw kind when it is not one of the library kinds. */
export function kindLabelOf(kind: string): string {
  return KIND_LABEL[kind] ?? kind
}

/**
 * Split formula tokens into text and openable refs.
 * Joining `text` is the formula line. A token without `ref` omits the key.
 * @param tokens - `LineageNode.formula`, or null while absent.
 * @returns the pieces, in order.
 */
export function formulaPieces(tokens: readonly FormulaToken[] | null | undefined): FormulaPiece[] {
  if (!tokens) return []
  return tokens.map(token => (token.ref === undefined ? { text: token.text } : { text: token.text, ref: token.ref }))
}

/** The formula as one line, for the accessible name and tests. */
export function formulaLine(pieces: readonly { text: string }[]): string {
  return pieces.map(piece => piece.text).join('')
}

/** What a mapping summary says. `已映射` is mapped (verified or not); the text carries the check. */
export type MappingStatus = '已映射' | '未映射' | '未验证'

export interface MappingSummary {
  status: MappingStatus
  /** `表.字段 · 已验证`, `表.字段 · 未验证`, or `未映射`. */
  text: string
}

/** The fields a mapping summary reads. A full `LineageSource` is assignable. */
export interface MappingSource {
  table?: string | undefined
  columns?: readonly string[] | undefined
  state?: string | undefined
  synthetic?: boolean | undefined
}

/**
 * Mapping line for a measure.
 * Null source is 未映射. Undefined means the node is not a leaf (or not loaded): no line.
 * A mapped row writes `表.字段` and whether it was verified. Synthetic verification is marked.
 * @param source - the leaf mapping, null when unmapped, undefined when not a leaf.
 * @returns the summary, or null when there is nothing to say.
 */
export function mappingSummary(source: MappingSource | null | undefined): MappingSummary | null {
  if (source === undefined) return null
  if (source === null) return { status: '未映射', text: '未映射' }
  const table = source.table?.trim() ?? ''
  const fields = (source.columns ?? []).map(field => field.trim()).filter(field => field !== '')
  const field = fields.join('、')
  const place = table && field ? `${table}.${field}` : table || field || '已映射'
  const verified = source.state === '已验证'
  const mark = source.synthetic ? '（合成数据）' : ''
  return verified
    ? { status: '已映射', text: `${place} · 已验证${mark}` }
    : { status: '未验证', text: `${place} · 未验证${mark}` }
}

/**
 * Mapping line for one input row. Only measures carry it; other kinds open their own bubble.
 * @param kind - lineage kind of the input.
 * @param source - the input's own lineage source once loaded.
 * @returns the summary, or null.
 */
export function rowMapping(kind: string, source: MappingSource | null | undefined): MappingSummary | null {
  if (kind !== 'measure') return null
  return mappingSummary(source)
}

/** One object the formulas use, in the order the reader meets it. */
export interface UsedInput {
  id: string
  name: string
  kind: string
  kindLabel: string
}

/** A lineage node reduced to what the formula block reads. A full `LineageNode` is assignable. */
export interface FormulaNode {
  formula?: FormulaToken[] | undefined
  inputs?: readonly LineageRef[] | undefined
}

export interface ItemFormulaModel {
  /** A requested lineage errored or returned null. */
  unavailable: boolean
  /** `公式溯源暂时不可用`, or empty when lineage is fine or still loading. */
  note: string
  metricPieces: FormulaPiece[]
  scoringPieces: FormulaPiece[]
  /** Display formula to show in place of a missing metric formula. Empty when the metric formula is present or still loading. */
  fallbackText: string
  inputs: UsedInput[]
}

function collect(nodes: readonly (FormulaNode | null | undefined)[]): UsedInput[] {
  const out: UsedInput[] = []
  const seen = new Set<string>()
  for (const node of nodes) {
    for (const input of node?.inputs ?? []) {
      if (!input.id || seen.has(input.id)) continue
      seen.add(input.id)
      out.push({ id: input.id, name: input.name, kind: input.kind, kindLabel: kindLabelOf(input.kind) })
    }
  }
  return out
}

/**
 * What the 用到的指标 block shows once each requested lineage has settled.
 * `undefined` without an error is still loading: no fallback, no note.
 * Null or an error is missing. The metric formula is requested only when `metricId` is set;
 * the scoring formula (`item.id`) is always requested.
 * @param input - the two nodes and the display formula to fall back to.
 * @returns pieces, the input list, and the fallback.
 */
export function itemFormulaModel(input: {
  metricId: string | null
  metric: FormulaNode | null | undefined
  metricError: boolean
  scoring: FormulaNode | null | undefined
  scoringError: boolean
  formulaDisplay: string
}): ItemFormulaModel {
  const metricAsked = Boolean(input.metricId)
  const metricMissing = metricAsked && (input.metricError || input.metric === null)
  const scoringMissing = input.scoringError || input.scoring === null
  const unavailable = metricMissing || scoringMissing
  const metricPieces = metricMissing || !input.metric?.formula ? [] : formulaPieces(input.metric.formula)
  const scoringPieces = scoringMissing || !input.scoring?.formula ? [] : formulaPieces(input.scoring.formula)
  const showFallback = metricAsked ? metricMissing : scoringMissing
  return {
    unavailable,
    note: unavailable ? FORMULA_UNAVAILABLE : '',
    metricPieces,
    scoringPieces,
    fallbackText: showFallback ? input.formulaDisplay : '',
    inputs: collect([
      metricMissing ? undefined : input.metric,
      scoringMissing ? undefined : input.scoring,
    ]),
  }
}
