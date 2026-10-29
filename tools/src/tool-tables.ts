// Tool preview tables kept for render, with their column lineage. A render column can take a whole column from one
// (`from: "tb_…:列名"`), and a column whose cells carry the traces a tool table carries (a model copying 失分 from
// station_diagnose with the item's trace) inherits that tool column's lineage. Held in memory like sql results, and
// seen only by the conversation whose tool call made them.
import { createHash } from 'node:crypto'
import type { CellValue, ColumnLineage, TableColumn, TaggedNumber } from '@dsa/fixtures'
import { currentSession } from './session-scope.ts'

// An intent tool saves three or four tables per call (station_rank, station_diagnose, score_simulate), and all
// conversations of the host share the cap.
const TABLES = 256

export interface ToolTable {
  id: string
  tool: string
  runId: string
  columns: TableColumn[]
  rows: Record<string, CellValue | number>[]
  /** Conversation whose tool call made the table ('' outside one). */
  session: string
}

const tables = new Map<string, ToolTable>()
let counter = 0

const isTagged = (cell: CellValue | number | undefined): cell is TaggedNumber => typeof cell === 'object' && cell !== null && typeof (cell as { v?: unknown }).v === 'number'

/** Keep a tool's table (all its rows, not only the preview); returns its `tb_<12 hex>` id. */
export function saveToolTable(tool: string, runId: string, columns: readonly TableColumn[], rows: readonly Record<string, CellValue | number>[]): string {
  counter += 1
  const id = `tb_${createHash('sha256').update(`${tool}\0${runId}\0${counter}\0${Date.now()}`).digest('hex').slice(0, 12)}`
  tables.set(id, { id, tool, runId, columns: [...columns], rows: [...rows], session: currentSession() })
  while (tables.size > TABLES) {
    const oldest = tables.keys().next().value
    if (oldest === undefined) break
    tables.delete(oldest)
  }
  return id
}

// A table made outside the host (a script or a test calling the tool directly) belongs to no conversation and is seen
// by all; inside the host every tool call runs in a conversation (index.ts).
const ours = (table: ToolTable): boolean => table.session === '' || table.session === currentSession()

/** A table of this conversation; another conversation's table is not found. */
export function toolTable(id: string): ToolTable | null {
  const table = tables.get(id)
  return table && ours(table) ? table : null
}

/** Every table of this conversation, newest first. */
export function sessionToolTables(): ToolTable[] {
  return [...tables.values()].reverse().filter(ours)
}

/** This conversation's tables tools saved for these runs, newest first. */
export function toolTablesFor(runIds: Iterable<string>): ToolTable[] {
  const wanted = new Set(runIds)
  return [...tables.values()].reverse().filter(table => wanted.has(table.runId) && ours(table))
}

/** A number written as text, with an optional unit: 84.8、93.5%、12,389.51 元、93.3 分. */
const NUMERIC_TEXT = /^([+\-−]?\d[\d,]*(?:\.\d+)?)\s*(%|％|分|元|单|个|站|天|次|人|pp)?$/u

/** The number a text holds, or null when it is not just a number (and a unit). A percent is a fraction. */
export function numberOfText(text: string): number | null {
  const match = NUMERIC_TEXT.exec(text.trim())
  if (!match) return null
  const n = Number((match[1] as string).replaceAll(',', '').replace('−', '-'))
  if (!Number.isFinite(n)) return null
  return match[2] === '%' || match[2] === '％' ? n / 100 : n
}

/** A number copied from a query or tool row, as it is shown: integers plain, else at most four decimals. */
export const shownNumber = (v: number): string => (Number.isInteger(v) ? String(v) : String(Math.round(v * 10000) / 10000))

/** A cell's number: a tagged number, or a number the tool wrote plain or as text. */
export function cellValue(cell: CellValue | number | undefined): number | null {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null
  if (isTagged(cell)) return cell.v
  if (typeof cell === 'string') return numberOfText(cell)
  return null
}

/** What a header may add to a column label without naming another number (差距 for 差, 失分值 for 失分). */
const FILLER = /^(?:距|值|额|数值|的)?$/u

/**
 * `tb_…:列名` → the table and the column (matched by label, then key).
 * @returns null when the text is not of that form; `{ error }` when the id or the column is unknown.
 */
export function toolColumnRef(text: string): { table: ToolTable; column: TableColumn } | { error: string } | null {
  const match = /^(tb_[0-9a-f]{12})[:：](.+)$/.exec(text.trim())
  if (!match) return null
  const [, id, name] = match as unknown as [string, string, string]
  const table = toolTable(id)
  if (!table && tables.has(id)) return { error: `工具结果 ${id} 是别的对话里工具返回的，不是这次对话的；请在本对话里调用对应工具，引用它返回的 tableId` }
  if (!table) return { error: `工具结果 ${id} 不存在或已过期，请重新调用对应工具并引用新的 tableId` }
  const wanted = name.trim()
  // A header written a little differently is that column when only one fits: a shortened label (区域中位数差 for
  // 与区域中位数差), else the longest label inside the header when what is left is only a filler (与区域中位数差距).
  // Other leftovers change the meaning: 失分项 is not 失分, 区域中位数差 is not 区域中位数.
  const shortened = wanted.length >= 2 ? table.columns.filter(c => c.label.includes(wanted)) : []
  const inside = table.columns.filter(c => c.label.length >= 2 && wanted.includes(c.label) && FILLER.test(wanted.replace(c.label, '')))
  const longest = Math.max(0, ...inside.map(c => c.label.length))
  const near = shortened.length ? shortened : inside.filter(c => c.label.length === longest)
  const column = table.columns.find(c => c.label === wanted) ?? table.columns.find(c => c.key === wanted) ?? (near.length === 1 ? near[0] : undefined)
  if (!column) return { error: `工具结果 ${id} 没有列「${wanted}」，可用的列：${table.columns.map(c => c.label).join('、')}` }
  return { table, column }
}

const SCENE = /^(?:现行|当前|本期|本月|原|改动前|改前)$/u
const plainLabel = (label: string): string => label.replace(/\s*[（(][^（）()]*[）)]\s*$/u, '').trim()

/**
 * A header that may stand for this tool column: the same label, a shortened one (失分 for 现行失分), or the label with
 * only a scenario word (现行) or a filler (值) added. 现行得分 is not 失分: the trace of a score also gives its loss,
 * so a header naming the other number would point its lineage at the wrong column.
 */
function namesColumn(header: string, label: string): boolean {
  const head = plainLabel(header)
  const column = plainLabel(label)
  if (head === column) return true
  if (head.length >= 2 && column.includes(head)) return true
  if (column.length < 2 || !head.includes(column)) return false
  const rest = head.replace(column, '')
  return FILLER.test(rest) || SCENE.test(rest)
}

/**
 * The tool column whose cells carry the same traces and values as `cells`, among the tables of `runId`, and whose
 * label the header names; every given cell must be found.
 */
export function matchTracedColumn(runId: string, label: string, cells: readonly TaggedNumber[], near: (cell: TaggedNumber, value: number) => boolean): { table: ToolTable; column: TableColumn; lineage: ColumnLineage } | null {
  if (!cells.length || cells.some(cell => !cell.trace)) return null
  const candidates: { table: ToolTable; column: TableColumn; lineage: ColumnLineage }[] = []
  for (const table of [...tables.values()].reverse()) {
    if (table.runId !== runId || !ours(table)) continue
    for (const column of table.columns) {
      if (!column.lineage) continue
      const ok = cells.every(cell => table.rows.some(row => {
        const saved = row[column.key]
        return isTagged(saved) && saved.trace === cell.trace && near(cell, saved.v)
      }))
      if (ok) candidates.push({ table, column, lineage: column.lineage })
    }
  }
  return candidates.find(c => c.column.label === label) ?? candidates.find(c => namesColumn(label, c.column.label)) ?? null
}
