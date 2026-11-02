export interface PreviewColumn {
  readonly key: string
  readonly label: string
}

/** A table taken from a reply card, shown before any engine run exists. */
export interface BoardPreview {
  readonly title: string
  readonly conclusion: string
  readonly columns: readonly PreviewColumn[]
  readonly rows: readonly Readonly<Record<string, string>>[]
}

/** The result the right-hand preview is showing. */
export interface BoardTarget {
  readonly title: string
  /** Engine run, when the numbers came from metric_compute or score_compute. */
  readonly runId?: string
  readonly versionId?: string
  readonly preview?: BoardPreview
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
