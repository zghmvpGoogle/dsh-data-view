// Saved result boards: what a conversation showed on the right, without the numbers.
// Opening one recomputes from the current data source. Kept in the state directory.
import { readFileSync } from 'node:fs'
import type { LibraryStore } from './store.ts'
import type { BoardFile, BoardRecord } from './types.ts'

const FORMAT = 'dsa-boards/1'
const REL = 'boards/index.json'

export interface BoardOptions {
  /** Clock for the createdAt stamp; omitted is the system clock. */
  now?: () => Date
}

/** One file of saved boards, newest first. */
export class BoardStore {
  private readonly clock: () => Date
  readonly store: LibraryStore

  constructor(store: LibraryStore, options: BoardOptions = {}) {
    this.store = store
    this.clock = options.now ?? (() => new Date())
  }

  /** Every saved board, newest first. An unreadable file is an empty list. */
  list(): BoardRecord[] {
    const file = this.read()
    return [...file.boards].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }

  /**
   * Remember one board. The numbers are not stored: a later open runs compute again.
   * @param input - version and the title shown on the right.
   * @returns the stored record.
   * @throws when the version is unknown or the title is empty.
   */
  save(input: { versionId: string; title: string; sessionId?: string }): BoardRecord {
    const entry = this.store.entry(input.versionId)
    if (!entry) throw new Error(`没有指标库版本 ${input.versionId}`)
    const title = input.title.trim()
    if (!title) throw new Error('看板需要一个标题')
    const record: BoardRecord = {
      id: `bd-${this.clock().getTime().toString(36)}`,
      title,
      versionId: entry.versionId,
      city: entry.scope.values.join('、'),
      period: entry.period,
      createdAt: this.clock().toISOString(),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    }
    const file = this.read()
    file.boards = [record, ...file.boards.filter(board => board.id !== record.id)].slice(0, 50)
    this.store.writeState(REL, `${JSON.stringify(file, null, 2)}\n`)
    return record
  }

  private read(): BoardFile {
    try {
      const parsed = JSON.parse(readFileSync(this.store.statePath(REL), 'utf8')) as BoardFile
      if (!parsed || !Array.isArray(parsed.boards)) return { format: FORMAT, boards: [] }
      return { format: FORMAT, boards: parsed.boards.filter(board => board && typeof board.id === 'string') }
    } catch {
      return { format: FORMAT, boards: [] }
    }
  }
}
