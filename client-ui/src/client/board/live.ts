/** The result the right-hand preview is showing. Numbers come from a stored run. */
export interface BoardTarget {
  readonly runId: string
  readonly title: string
  readonly versionId?: string
}

type Listener = (target: BoardTarget) => void

let current: BoardTarget | null = null
const listeners = new Set<Listener>()

/** The preview most recently published, if any. */
export function currentBoard(): BoardTarget | null {
  return current
}

/**
 * Point the right-hand preview at a run. Open panels update immediately.
 * @param target - the run to show.
 */
export function publishBoard(target: BoardTarget): void {
  current = target
  for (const listener of listeners) listener(target)
}

/**
 * Follow preview updates.
 * @param listener - called with the new target.
 * @returns a disposer.
 */
export function subscribeBoard(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
