/**
 * Per-conversation view state of the 结果 tab: which result it shows, whether it is pinned, whether the user closed
 * it, and the global "do not open automatically" switch. Kept in localStorage as a convenience only: every read and
 * write is guarded, and a missing or unreadable value is the default.
 */

export interface ResultTabState {
  /** Ref of the result shown; empty shows the newest. */
  readonly active: string
  readonly pinned: boolean
  readonly dismissed: boolean
}

const KEY = 'dsa.results.v1'
const AUTO_KEY = 'dsa.results.autoOff'
const DEFAULT: ResultTabState = { active: '', pinned: false, dismissed: false }
const memory = new Map<string, ResultTabState>()
let autoOffMemory: boolean | null = null

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null }
}

function readAll(): Record<string, ResultTabState> {
  try {
    const raw = storage()?.getItem(KEY)
    const parsed = raw ? JSON.parse(raw) as unknown : null
    return parsed && typeof parsed === 'object' ? parsed as Record<string, ResultTabState> : {}
  } catch { return {} }
}

/** The tab state of a conversation. */
export function tabState(sessionId: string): ResultTabState {
  const held = memory.get(sessionId)
  if (held) return held
  const stored = readAll()[sessionId]
  const state = stored && typeof stored === 'object'
    ? { active: typeof stored.active === 'string' ? stored.active : '', pinned: stored.pinned === true, dismissed: stored.dismissed === true }
    : DEFAULT
  memory.set(sessionId, state)
  return state
}

/** Change the tab state of a conversation; at most 200 conversations are kept in storage. */
export function setTabState(sessionId: string, patch: Partial<ResultTabState>): ResultTabState {
  const next = { ...tabState(sessionId), ...patch }
  memory.set(sessionId, next)
  try {
    const all = readAll()
    delete all[sessionId]
    all[sessionId] = next
    const keys = Object.keys(all)
    for (const key of keys.slice(0, Math.max(0, keys.length - 200))) delete all[key]
    storage()?.setItem(KEY, JSON.stringify(all))
  } catch { /* the in-memory state still holds for this page */ }
  return next
}

/** Whether automatic opening is off. */
export function autoOff(): boolean {
  if (autoOffMemory !== null) return autoOffMemory
  try { autoOffMemory = storage()?.getItem(AUTO_KEY) === '1' } catch { autoOffMemory = false }
  return autoOffMemory
}

/** Turn automatic opening off or on. */
export function setAutoOff(off: boolean): void {
  autoOffMemory = off
  try { storage()?.setItem(AUTO_KEY, off ? '1' : '0') } catch { /* memory only */ }
}

/** Forget the in-memory copies (tests). */
export function resetTabStates(): void {
  memory.clear()
  autoOffMemory = null
}
