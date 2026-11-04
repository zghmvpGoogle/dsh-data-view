// Saved boards (docs/board-redesign-plan.md §3.3, §5.1): groups of widgets, each the recipe of a conversation result,
// never its numbers. Opening a board computes every widget again on the board's version. Kept in the state directory
// (boards/index.json, format dsa-boards/2). A file of the first version (dsa-boards/1: city, month and title only,
// opened as the city's 考核结果) is migrated on first read, after a copy is kept as boards/index.v1.json.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import type { LibraryStore } from './store.ts'
import type { BoardFile, BoardPatch, BoardRecord, BoardWidget, Recipe, ResultSnapshot } from './types.ts'

const FORMAT = 'dsa-boards/2'
const REL = 'boards/index.json'
const V1_BACKUP = 'boards/index.v1.json'
/** Boards kept at most; one more is refused with a message to delete old ones, never dropped silently. */
export const MAX_BOARDS = 200
/** Widgets per board at most. */
export const MAX_WIDGETS = 12

export interface BoardOptions {
  /** Clock for createdAt / updatedAt; omitted is the system clock. */
  now?: () => Date
}

interface V1Board { id: string; title: string; versionId: string; city: string; period: string; createdAt: string; sessionId?: string }

const hex = (n: number) => randomBytes(n).toString('hex')

/** One file of saved boards. */
export class BoardStore {
  private readonly clock: () => Date
  readonly store: LibraryStore

  constructor(store: LibraryStore, options: BoardOptions = {}) {
    this.store = store
    this.clock = options.now ?? (() => new Date())
  }

  /** Every saved board, most recently changed first. An unreadable file is an empty list. */
  list(): BoardRecord[] {
    return [...this.read().boards].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
  }

  /** One board, or null. */
  get(id: string): BoardRecord | null {
    return this.read().boards.find(board => board.id === id) ?? null
  }

  /**
   * Save a conversation result as a widget, into a new board or appended to an existing one.
   * @param snapshot - the result (its recipe is copied; its numbers are not).
   * @param input - the widget title, the board to add to (or the new board's title), and whether it follows the newest month.
   * @throws when the result cannot be computed again, the board is unknown or full, or there are too many boards.
   */
  saveResult(snapshot: ResultSnapshot, input: { title: string; boardId?: string; boardTitle?: string; follow?: 'fixed' | 'latest' }): BoardRecord {
    if (!snapshot.recipe) throw new Error('这个结果不能存为看板：它的数字不是工具算出来的，打开时无法重算')
    const title = input.title.trim() || snapshot.title
    const now = this.clock().toISOString()
    const widget: BoardWidget = {
      id: `wg_${hex(4)}`,
      title,
      recipe: snapshot.recipe,
      view: { mode: 'v0', size: 'half' },
      origin: { sessionId: snapshot.sessionId, ref: snapshot.ref },
    }
    const file = this.read()
    if (input.boardId) {
      const board = file.boards.find(b => b.id === input.boardId)
      if (!board) throw new Error('没有这块看板，可能已经删除')
      if (board.widgets.length >= MAX_WIDGETS) throw new Error(`一块看板最多 ${MAX_WIDGETS} 个组件，请先移除不用的`)
      board.widgets = [...board.widgets, widget]
      board.updatedAt = now
      this.write(file)
      return board
    }
    if (file.boards.length >= MAX_BOARDS) throw new Error(`已经有 ${MAX_BOARDS} 块看板，请先删除不用的`)
    const versionId = snapshot.recipe.versionId ?? snapshot.versionId ?? ''
    const entry = versionId ? this.store.entry(versionId) : null
    const board: BoardRecord = {
      id: `bd_${hex(6)}`,
      title: (input.boardTitle ?? '').trim() || title,
      scope: { versionId, city: entry ? entry.scope.values.join('、') : '', period: entry?.period ?? '', follow: input.follow ?? 'fixed' },
      widgets: [{ ...widget, view: { mode: 'v0', size: 'full' } }],
      createdAt: now,
      updatedAt: now,
    }
    file.boards = [board, ...file.boards]
    this.write(file)
    return board
  }

  /**
   * Change a board.
   * @throws when the board is unknown, the title is emptied, or the version is unknown.
   */
  update(id: string, patch: BoardPatch): BoardRecord {
    const file = this.read()
    const board = file.boards.find(b => b.id === id)
    if (!board) throw new Error('没有这块看板，可能已经删除')
    if (patch.title !== undefined) {
      const title = patch.title.trim()
      if (!title) throw new Error('看板需要一个标题')
      board.title = title
    }
    if (patch.note !== undefined) {
      const note = patch.note.trim()
      if (note) board.note = note
      else delete board.note
    }
    if (patch.scope) {
      if (patch.scope.versionId !== undefined) {
        const entry = this.store.entry(patch.scope.versionId)
        if (!entry) throw new Error(`没有指标库版本 ${patch.scope.versionId}`)
        board.scope = { ...board.scope, versionId: entry.versionId, city: entry.scope.values.join('、'), period: entry.period }
      }
      if (patch.scope.follow) board.scope = { ...board.scope, follow: patch.scope.follow }
    }
    if (patch.order) {
      const byId = new Map(board.widgets.map(w => [w.id, w]))
      board.widgets = [...new Set(patch.order)].map(wid => byId.get(wid)).filter((w): w is BoardWidget => w !== undefined)
    }
    for (const [wid, change] of Object.entries(patch.widgets ?? {})) {
      const widget = board.widgets.find(w => w.id === wid)
      if (!widget) continue
      if (change.title !== undefined && change.title.trim()) widget.title = change.title.trim()
      if (change.mode !== undefined) widget.view = { ...widget.view, mode: change.mode }
      if (change.size !== undefined) widget.view = { ...widget.view, size: change.size }
    }
    board.updatedAt = this.clock().toISOString()
    this.write(file)
    return board
  }

  /** Delete a board; false when it did not exist. */
  remove(id: string): boolean {
    const file = this.read()
    const left = file.boards.filter(b => b.id !== id)
    if (left.length === file.boards.length) return false
    file.boards = left
    this.write(file)
    return true
  }

  /**
   * The version a board computes on now: its own, or with `follow: latest` the newest current version of its city.
   * Null when that version is gone.
   */
  versionOf(board: BoardRecord): string | null {
    if (board.scope.follow === 'latest' && board.scope.city) {
      const newest = this.store.index()
        .filter(e => e.scope.values.join('、') === board.scope.city && e.state !== 'archived')
        .sort((a, b) => b.period.localeCompare(a.period) || (a.state === 'current' ? -1 : 1))[0]
      if (newest) return newest.versionId
    }
    return this.store.entry(board.scope.versionId) ? board.scope.versionId : null
  }

  /**
   * What a widget runs on: a recipe without a version (a free query) needs none and runs on the primary source
   * whatever the board's month; otherwise `versionId` if given, else the board's version (null when gone).
   * @returns the version override for the rerun, or why the widget cannot run.
   */
  runTarget(board: BoardRecord, widget: BoardWidget, versionId?: string): { override: { versionId?: string } } | { reason: string } {
    if (!widget.recipe.versionId) return { override: {} }
    const target = versionId || this.versionOf(board)
    if (!target) return { reason: '看板的指标库版本已经不在了，换一个月份再试' }
    return { override: target !== widget.recipe.versionId ? { versionId: target } : {} }
  }

  /** Record when a widget last computed (no numbers). */
  noteRun(boardId: string, widgetId: string, run: { at: string; runId?: string; versionId?: string }): void {
    const file = this.read()
    const widget = file.boards.find(b => b.id === boardId)?.widgets.find(w => w.id === widgetId)
    if (!widget) return
    widget.lastRun = { at: run.at, ...(run.runId ? { runId: run.runId } : {}), ...(run.versionId ? { versionId: run.versionId } : {}) }
    this.write(file)
  }

  private write(file: BoardFile): void {
    this.store.writeState(REL, `${JSON.stringify(file, null, 2)}\n`)
  }

  private read(): BoardFile {
    let parsed: { format?: string; boards?: unknown[] } | null
    try {
      parsed = JSON.parse(readFileSync(this.store.statePath(REL), 'utf8')) as { format?: string; boards?: unknown[] }
    } catch {
      return { format: FORMAT, boards: [] }
    }
    if (!parsed || !Array.isArray(parsed.boards)) return { format: FORMAT, boards: [] }
    if (parsed.format === FORMAT) {
      return { format: FORMAT, boards: (parsed.boards as BoardRecord[]).filter(b => b && typeof b.id === 'string' && Array.isArray(b.widgets)) }
    }
    return this.migrate(parsed.boards as V1Board[])
  }

  /** dsa-boards/1 → 2: each board becomes one widget showing the city's totals, as the first version opened it. */
  private migrate(old: V1Board[]): BoardFile {
    if (!existsSync(this.store.statePath(V1_BACKUP))) {
      this.store.writeState(V1_BACKUP, `${JSON.stringify({ format: 'dsa-boards/1', boards: old }, null, 2)}\n`)
    }
    const boards = old.filter(b => b && typeof b.id === 'string' && typeof b.versionId === 'string').map((b): BoardRecord => {
      const recipe: Recipe = { tool: 'score_compute', args: { rule: '总分', versionId: b.versionId }, versionId: b.versionId, baseline: { kind: 'trial' } }
      return {
        id: b.id,
        title: b.title,
        scope: { versionId: b.versionId, city: b.city, period: b.period, follow: 'fixed' },
        widgets: [{ id: `wg_${hex(4)}`, title: b.title, recipe, view: { mode: 'v0', size: 'full' }, ...(b.sessionId ? { origin: { sessionId: b.sessionId, ref: '' } } : {}) }],
        createdAt: b.createdAt,
        updatedAt: b.createdAt,
      }
    })
    const file: BoardFile = { format: FORMAT, boards }
    this.write(file)
    return file
  }
}
