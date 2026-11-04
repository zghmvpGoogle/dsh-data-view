/**
 * 计算过程 on a global page (docs/foundation-plan.md F0.2): the 数据分析 and 指标库 pages have no conversation
 * on screen and so no right column. `openTrace` tries the right column first; when no session surface is
 * mounted it opens the page's own drawer through this store. The 看板 page always uses the drawer.
 */
import type { TraceTarget } from '../contract.ts'

/** Where a trace opened. */
export type TraceRoute = 'sidebar' | 'page'

/** The trace the page drawer shows, with the element to return focus to on close. */
export interface PageTraceState {
  readonly target: TraceTarget
  readonly returnFocus: { focus: () => void } | null
}

let current: PageTraceState | null = null
const listeners = new Set<() => void>()
const emit = () => { for (const listener of listeners) listener() }

/**
 * Open a trace in the right column, falling back to the page drawer when no conversation is on screen.
 * @param target - the trace to show.
 * @param sidebar - opens the target in the right column; throws when no session surface is mounted.
 * @returns where the trace opened.
 */
export function routeTrace(target: TraceTarget, sidebar: (target: TraceTarget) => void): TraceRoute {
  try {
    sidebar(target)
    return 'sidebar'
  } catch {
    openPageTrace(target)
    return 'page'
  }
}

/**
 * Show a trace in the page drawer; focus returns to the element that had it when the drawer closes.
 * @param target - the trace to show.
 */
export function openPageTrace(target: TraceTarget): void {
  // a drawer already open keeps its original return target, so stepping through traces still returns to the number
  const active = (globalThis as { document?: { activeElement?: unknown } }).document?.activeElement
  const focusable = active && typeof (active as { focus?: unknown }).focus === 'function' ? active as { focus: () => void } : null
  current = { target, returnFocus: current?.returnFocus ?? focusable }
  emit()
}

/** Close the page drawer and return focus to the number that opened it. */
export function closePageTrace(): void {
  if (current === null) return
  const back = current.returnFocus
  current = null
  emit()
  back?.focus()
}

/** The trace the page drawer shows, or null. */
export function pageTrace(): PageTraceState | null {
  return current
}

/**
 * Listen for drawer changes (for `useSyncExternalStore`).
 * @param listener - called after each change.
 * @returns the unsubscribe function.
 */
export function subscribePageTrace(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
