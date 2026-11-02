/**
 * New results of a conversation, as cards settle on this page. The 结果 tab of that conversation listens and
 * refetches its list. Keyed by conversation: one conversation's result never reaches another's tab.
 */

type Listener = (ref: string) => void

const listeners = new Map<string, Set<Listener>>()

/**
 * Tell the conversation's tab a result was made.
 * @param sessionId - the conversation.
 * @param ref - the result's `resultRef`.
 */
export function noteResult(sessionId: string, ref: string): void {
  for (const listener of listeners.get(sessionId) ?? []) listener(ref)
}

/**
 * Follow new results of one conversation.
 * @returns a disposer.
 */
export function onResult(sessionId: string, listener: Listener): () => void {
  const set = listeners.get(sessionId) ?? new Set<Listener>()
  set.add(listener)
  listeners.set(sessionId, set)
  return () => {
    set.delete(listener)
    if (set.size === 0) listeners.delete(sessionId)
  }
}

const RESOURCE = 'dsh-resource://dsa-results/'

/** Address of a conversation's 结果 tab: dsh restores a resource tab from its address after a reload. */
export function resultsAddress(sessionId: string): string {
  return `${RESOURCE}${encodeURIComponent(sessionId)}`
}

/** The conversation an address names, or null. */
export function parseResultsAddress(address: string): string | null {
  if (!address.startsWith(RESOURCE)) return null
  try {
    const id = decodeURIComponent(address.slice(RESOURCE.length))
    return id && !id.includes('/') ? id : null
  } catch { return null }
}
