/** Arrow-key movement inside a list of buttons: ↑ ↓ ← → step, Home and End jump. Text fields keep their own keys. */
import type { KeyboardEvent } from 'react'

const MOVES = new Set(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])

/**
 * Move focus to the neighbouring item of the list the event came from.
 * @param event - keydown on the list container.
 * @param selector - what counts as an item inside the container.
 */
export function arrowKeys(event: KeyboardEvent<HTMLElement>, selector = 'button:not(:disabled)'): void {
  if (!MOVES.has(event.key) || event.altKey || event.ctrlKey || event.metaKey) return
  const target = event.target as HTMLElement
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(selector)]
  const at = items.indexOf(target.closest<HTMLElement>(selector) as HTMLElement)
  if (at < 0) return
  const last = items.length - 1
  const to = event.key === 'Home' ? 0 : event.key === 'End' ? last : event.key === 'ArrowDown' || event.key === 'ArrowRight' ? Math.min(last, at + 1) : Math.max(0, at - 1)
  event.preventDefault()
  items[to]?.focus()
}
