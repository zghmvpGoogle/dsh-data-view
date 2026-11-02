/**
 * When a new result opens the 结果 tab (docs/board-redesign-plan.md §4.3). A pure function so every rule has a test.
 * Only a result made while this page watched the call (`live`) can open anything: history cards, a switch of
 * conversation and a reload never do.
 */

export type Announce = 'open' | 'switch' | 'badge' | 'none'

export interface AnnounceState {
  /** The call ran while this page was showing the conversation (the card went through a running phase here). */
  readonly live: boolean
  /** The user closed the 结果 tab in this conversation. */
  readonly dismissed: boolean
  /** The user turned automatic opening off. */
  readonly autoOff: boolean
  /** The right column is expanded. */
  readonly expanded: boolean
  /** The active tab of the right column is the 结果 tab. */
  readonly onResults: boolean
  /** The 结果 tab is pinned to the result it shows. */
  readonly pinned: boolean
  /** The tab already opened once for this turn (several results in one turn open only the last, once). */
  readonly openedThisTurn: boolean
}

/**
 * Decide what a new result does.
 * @returns open: expand the column on this result; switch: show it in the open tab; badge: only count it; none.
 */
export function announce(state: AnnounceState): Announce {
  if (!state.live) return 'none'
  if (state.dismissed || state.autoOff) return 'badge'
  if (state.expanded) {
    if (!state.onResults || state.pinned) return 'badge'
    return 'switch'
  }
  return state.openedThisTurn ? 'badge' : 'open'
}
