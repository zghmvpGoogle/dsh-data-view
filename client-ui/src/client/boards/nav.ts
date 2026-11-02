/** The board 数据分析 → 看板 should open next (a 存为看板 link elsewhere asked for it); taken once by the page. */
let pending = ''
const listeners = new Set<(id: string) => void>()

/** Ask the boards page to open one board. */
export function requestBoard(id: string): void {
  pending = id
  for (const listener of listeners) listener(id)
}

/** The requested board, cleared on read. */
export function takeRequestedBoard(): string {
  const id = pending
  pending = ''
  return id
}

/** Follow requests while the page is mounted. */
export function onBoardRequest(listener: (id: string) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
