// Card tables: one cited result (optionally joined with a second on a shared text column), its columns by name, and
// columns the model declares as formulas over them. Every cell is copied or computed here; a renamed header shows
// where it comes from under the header, so a header can no longer pass one column off as another.
import type { CellValue, ColumnLineage, ColumnRef, DsaComponent, NumberTag, TableColumn, TaggedNumber } from '@dsa/fixtures'
import { evaluateRow, formulaDisplay, parseFormula, type FormulaAst } from '../column-formula.ts'
import { modelNode, textNode, inline } from '../column-lineage.ts'
import { joinStyles, parseFormat, styleOf, written, type Style } from './format.ts'
import { nearest } from './near.ts'
import { selectRows } from './select.ts'
import { weakest } from './slots.ts'
import { cardCell, columnOf, numberOf, textOf, type Got, type SourceCell, type SourceColumn, type SourceTable } from './sources.ts'

type Spec = Record<string, unknown>
type Row = Record<string, SourceCell>
const isRecord = (v: unknown): v is Spec => typeof v === 'object' && v !== null && !Array.isArray(v)
const REF = /^((?:tb|sql)_[0-9a-f]{12})[:：](.+)$/

interface Joined { base: Row; other: Row | null }

interface Picked { source: SourceTable; column: SourceColumn; cell: (row: Joined) => SourceCell }

/** What a table cites, for the card: the results, the traces of the cells it shows. */
export interface TableBuild { component: DsaComponent; sources: SourceTable[]; cells: TaggedNumber[]; dropped: string[] }

/** The join column of both sides: the base's when a name is the join column of both. */
interface JoinOn { base: SourceColumn; other: SourceColumn }

function pickColumn(name: string, base: SourceTable, other: SourceTable | null, on: JoinOn | null, from?: unknown): Got<Picked> {
  const explicit = REF.exec(name)
  const tableId = explicit ? explicit[1]! : typeof from === 'string' && from.trim() ? from.trim() : ''
  const label = explicit ? explicit[2]! : name
  const side = tableId ? (tableId === base.id ? base : other && tableId === other.id ? other : null) : null
  if (tableId && !side) return { ok: false, error: `列「${name}」引用的 ${tableId} 不是这张表的 from${other ? ' 或 join.with' : ''}` }
  const at = (source: SourceTable, column: SourceColumn): Picked => ({ source, column, cell: r => (source === base ? r.base : r.other)?.[column.key] ?? null })
  if (side) {
    const got = columnOf(side, label)
    return got.ok ? { ok: true, value: at(side, got.value) } : got
  }
  // a name one side has as written wins over a close name on the other
  const strictBase = columnOf(base, label, false)
  const strictOther = other ? columnOf(other, label, false) : null
  const strict = strictBase.ok || strictOther?.ok
  const inBase = strict ? strictBase : columnOf(base, label)
  const inOther = other ? (strict ? strictOther : columnOf(other, label)) : null
  if (inBase.ok && inOther?.ok && other) {
    if (on && inBase.value === on.base && inOther.value === on.other) return { ok: true, value: at(base, inBase.value) }
    // the join column is the same in both; any other shared name must say which result it is
    return { ok: false, error: `列「${label}」两个结果都有：写成 "${base.id}:${label}" 或 "${other.id}:${label}"` }
  }
  if (inBase.ok) return { ok: true, value: at(base, inBase.value) }
  if (inOther?.ok && other) return { ok: true, value: at(other, inOther.value) }
  return inBase
}

const lineageOrText = (column: SourceColumn, source: SourceTable): ColumnLineage => column.lineage ?? inline(textNode(column.label, `取自 ${source.id} 的「${column.label}」列。`))

const ADDITIVE = (node: FormulaAst): boolean => 'const' in node || 'ref' in node || ('op' in node && ['add', 'sub', 'neg', 'min', 'max', 'abs'].includes(node.op) && node.args.every(ADDITIVE))

/**
 * Build one table component.
 * @param source - looks up a cited result.
 * @param where - location for errors, e.g. tables[0].
 */
export function buildTable(spec: unknown, where: string, source: (id: unknown) => Got<SourceTable>): { ok: true; value: TableBuild } | { ok: false; errors: string[]; empty?: string } {
  if (!isRecord(spec)) return { ok: false, errors: [`${where}：要写成 { title, from, columns, rows }`] }
  const title = typeof spec.title === 'string' ? spec.title.trim() : ''
  if (!title) return { ok: false, errors: [`${where}：缺少 title`] }
  const based = source(spec.from)
  if (!based.ok) return { ok: false, errors: [`${where}.from：${based.error}`] }
  const base = based.value
  let other: SourceTable | null = null
  let onBase: SourceColumn | null = null, onOther: SourceColumn | null = null
  if (spec.join !== undefined) {
    const join = isRecord(spec.join) ? spec.join : {}
    // the second result is join.with; join.from is accepted for it too (the table's own from is the base)
    const got = source(join.with ?? join.from)
    if (!got.ok) return { ok: false, errors: [`${where}.join.with：${got.error}`] }
    other = got.value
    const on = isRecord(join.on) ? join.on : { left: join.on, right: join.on }
    const left = columnOf(base, on.left), right = columnOf(other, on.right)
    if (!left.ok) return { ok: false, errors: [`${where}.join.on：${left.error}`] }
    if (!right.ok) return { ok: false, errors: [`${where}.join.on：${right.error}`] }
    onBase = left.value
    onOther = right.value
  }
  const joinOn: JoinOn | null = onBase && onOther ? { base: onBase, other: onOther } : null
  if (Array.isArray(spec.rows) && spec.rows.some(r => typeof r !== 'string')) return { ok: false, errors: [`${where}.rows：不写单元格。rows 写筛选 { where, sort, limit }，或要的行的名字列表，如 ["天河一站", "番禺二站"]；值由工具从 ${base.id} 填`] }
  const extra = isRecord(spec.rows) ? Object.keys(spec.rows).filter(k => !['where', 'sort', 'limit', 'names'].includes(k)) : []
  if (extra.length) return { ok: false, errors: [`${where}.rows：只认 where、sort、limit、names，${extra.join('、')} 不认；值由工具从 ${base.id} 填`] }
  const rowsSpec = Array.isArray(spec.rows) ? { names: spec.rows } : isRecord(spec.rows) ? spec.rows : {}
  const selected = selectRows(base, rowsSpec)
  if (!selected.ok) return { ok: false, errors: [`${where}.rows：${selected.error}`] }
  // no rows: the card leaves the table out and says so, rather than refusing the whole call
  if (!selected.value.length) return { ok: false, errors: [], empty: title }
  const rows: Joined[] = selected.value.map(r => ({
    base: r,
    other: other && onBase && onOther ? other.rows.find(o => textOf(o[onOther!.key]).trim() === textOf(r[onBase!.key]).trim()) ?? null : null,
  }))

  // no columns written: the result's own columns, as the tool returned them
  const specs = Array.isArray(spec.columns) && spec.columns.length ? spec.columns : base.columns.slice(0, 8).map(c => c.label)
  if (!specs.length) return { ok: false, errors: [`${where}.columns：至少一列；列写来源列名，如 ["站点", "总分"]，或 { header, formula }`] }
  const errors: string[] = []
  // a column the result does not have and nothing is close to: left out and said, not a refusal of the card
  const dropped: string[] = []
  const columns: TableColumn[] = []
  const cellsOf: ((row: Joined, i: number, shown: Record<string, CellValue>[]) => CellValue)[] = []
  // what a formula operand can be: a column already in the table (by its header), else a source column
  const shownBy = new Map<string, { key: string; picked?: Picked; style: Style | null }>()
  const cited: TaggedNumber[] = []
  specs.forEach((raw, i) => {
    const at = `${where}.columns[${i}]`
    const key = `c${i}`
    const col = typeof raw === 'string' ? { column: raw } : isRecord(raw) ? raw : null
    if (!col) { errors.push(`${at}：写列名，或 { column, header }、{ header, formula }`); return }
    const asked = parseFormat(col.format)
    if (asked && 'error' in asked) { errors.push(`${at}：${asked.error}`); return }
    if (typeof col.formula === 'string') {
      const header = typeof col.header === 'string' ? col.header.trim() : ''
      if (!header) { errors.push(`${at}：公式列要写 header`); return }
      if (shownBy.has(header)) { errors.push(`${at}：表头「${header}」重复`); return }
      const parsed = parseFormula(col.formula)
      if (!parsed.ok) { errors.push(`${at}：公式 ${parsed.error}`); return }
      const operands = new Map<string, { picked?: Picked; key?: string; style: Style | null }>()
      for (const ref of parsed.formula.refs) {
        const earlier = shownBy.get(ref)
        if (earlier) { operands.set(ref, earlier); continue }
        const picked = pickColumn(ref, base, other, joinOn)
        if (!picked.ok) {
          const near = nearest(ref, [...shownBy.keys(), ...base.columns.map(c => c.label), ...(other?.columns.map(c => c.label) ?? [])])
          errors.push(`${at}：公式里的 {${ref}} ${picked.error.includes('两个结果都有') ? picked.error : `不是这张表的列，也不是 ${base.id} 的列${near.length ? `，是不是 {${near.join('} 或 {')}}？` : ''}`}`)
          return
        }
        operands.set(ref, { picked: picked.value, style: styleOf(rows.map(r => textOf(picked.value.cell(r)))) })
      }
      let style = asked ?? joinStyles([...operands.values()].map(o => o.style), ADDITIVE(parsed.formula.ast))
      // a ratio written without format ({刷单量} / {完成单量} = 0.0027) reads as 0.00: show it as a percent
      const ratio = !asked && 'op' in parsed.formula.ast && parsed.formula.ast.op === 'div' && ![...operands.values()].some(o => o.style?.percent)
      const valueOf = (ref: string, r: number, shown: Record<string, CellValue>[]): number | null | undefined => {
        const o = operands.get(ref)
        if (!o) return undefined
        if (o.key) return numberOf(shown[r]?.[o.key] as SourceCell)
        return numberOf(o.picked!.cell(rows[r]!))
      }
      const tagOf = (r: number, shown: Record<string, CellValue>[]): NumberTag => weakest([...operands.values()].map(o => {
        const cell = o.key ? shown[r]?.[o.key] : o.picked!.cell(rows[r]!)
        return typeof cell === 'object' && cell !== null && 'tag' in cell ? cell.tag as NumberTag : (o.picked?.source.tag ?? base.tag)
      }), base.tag)
      const refOf = (ref: string): ColumnRef | null => {
        const o = operands.get(ref)
        if (!o) return null
        if (o.key) return { column: o.key }
        return lineageOrText(o.picked!.column, o.picked!.source)
      }
      const against = [...new Set([base.id, ...[...operands.values()].flatMap(o => (o.picked ? [o.picked.source.id] : []))])]
      columns.push({
        key, label: header, align: 'end',
        lineage: inline(modelNode(header, formulaDisplay(parsed.formula, refOf), { rows: rows.length, against }, { description: '公式由模型写，数由工具按每一行的来源数逐行算出。' })),
      })
      const evaluated = (r: number, shown: Record<string, CellValue>[]) => evaluateRow(parsed.formula, r, { rows: rows.length, value: (ref, row) => valueOf(ref, row, shown) }).value
      cellsOf.push((_, r, shown) => {
        if (ratio && r === 0) {
          // earlier columns are filled for every row before this one, so the whole column can be judged here
          const all = rows.map((_, i) => evaluated(i, shown)).filter((v): v is number => v !== null)
          if (all.length && all.every(v => Math.abs(v) < 1) && all.some(v => v !== 0)) style = { decimals: 2, percent: true, unit: '' }
        }
        const v = evaluated(r, shown)
        return v === null ? '—' : { v, text: written(v, style), tag: tagOf(r, shown) }
      })
      shownBy.set(header, { key, style })
      return
    }
    const name = typeof col.column === 'string' ? col.column.trim() : ''
    if (!name) { errors.push(`${at}：写来源列名 column，或 { header, formula }`); return }
    const picked = pickColumn(name, base, other, joinOn, col.from)
    if (!picked.ok) {
      if (/没有列「/.test(picked.error) && !/是不是/.test(picked.error)) { dropped.push(`「${title}」的「${name}」`); return }
      errors.push(`${at}：${picked.error}`)
      return
    }
    const { source: src, column } = picked.value
    const header = typeof col.header === 'string' && col.header.trim() ? col.header.trim() : column.label
    if (shownBy.has(header)) { errors.push(`${at}：表头「${header}」重复`); return }
    const named = header === column.label ? undefined : [base, ...(other ? [other] : [])].find(t => t.columns.some(c => c !== column && c.label === header))
    if (named) { errors.push(`${at}：表头「${header}」是 ${named.id} 另一列的名字，不能给「${column.label}」用；要那一列就写 column: "${header}"`); return }
    const numeric = rows.some(r => numberOf(picked.value.cell(r)) !== null)
    columns.push({
      key, label: header, ...(numeric ? { align: 'end' as const } : column.align ? { align: column.align } : {}),
      ...(column.unit ? { unit: column.unit } : {}),
      lineage: lineageOrText(column, src),
      ...(header !== column.label || src !== base ? { source: `${src.id} · ${column.label}` } : {}),
    })
    cellsOf.push(row => {
      const cell = cardCell(picked.value.cell(row), src, column)
      if (typeof cell === 'object' && 'v' in cell) {
        cited.push(cell)
        return asked ? { ...cell, text: written(cell.v, asked) } : cell
      }
      return cell
    })
    shownBy.set(header, { key, picked: picked.value, style: asked ?? styleOf(rows.map(r => textOf(picked.value.cell(r)))) })
  })
  if (!errors.length && !columns.length && dropped.length) {
    errors.push(`${where}.columns：${dropped.map(d => `「${d}」`).join('')}都不是 ${base.id} 的列；可用的列：${base.columns.map(c => c.label).join('、')}`)
  }
  if (errors.length) return { ok: false, errors }
  const shown: Record<string, CellValue>[] = rows.map(() => ({}))
  // left to right: a formula column reads the columns before it
  columns.forEach((column, c) => rows.forEach((row, r) => { shown[r]![column.key] = cellsOf[c]!(row, r, shown) }))
  const label = [base, ...(other ? [other] : [])].map(s => `${s.dataLabel}${s.tool === 'sql_query' ? ' · 自由查询（临时口径，未经指标库）' : ''}`)
  const note = [typeof spec.note === 'string' ? spec.note.trim() : '', ...new Set(label)].filter(Boolean).join('；')
  return {
    ok: true,
    value: {
      component: { type: 'table', title, resultId: base.id, columns, rows: shown, totalRows: shown.length, ...(note ? { note } : {}) },
      sources: [base, ...(other ? [other] : [])],
      cells: cited,
      dropped,
    },
  }
}
