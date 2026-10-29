// The conversation a tool call runs in. Tool tables and sql results are kept per conversation: every conversation of
// a month cites the same run id, so without this a reply could cite (or be pointed at) another conversation's table,
// say the diagnosis of another station, and copy its numbers under its own title.
import { AsyncLocalStorage } from 'node:async_hooks'

const scope = new AsyncLocalStorage<string>()

/** Run `fn` (and everything it awaits) as part of conversation `session`. */
export function inSession<T>(session: string, fn: () => T): T {
  return scope.run(session, fn)
}

/** The conversation of the running tool call; '' outside one. */
export function currentSession(): string {
  return scope.getStore() ?? ''
}
