/**
 * Provisional decisions as titles. The first three show; the rest fold
 * (docs/ui-guidelines.md §4.5–4.6). A missing table falls through `DecisionLabel`
 * to `decisionText`: title, else the first 20 characters, else the key as an id.
 */
import { Collapsible, DecisionLabel } from '../library/common/ui.tsx'
import type { DecisionEntry } from '../library/data/hooks.ts'

/**
 * Render decision keys as titles.
 * @param props.keys - decision keys from the card.
 * @param props.lookup - the period's decision table; empty when it has not loaded.
 * @returns the folded list, or null when there are no keys.
 */
export function DecisionList({ keys, lookup }: {
  keys: readonly string[]
  lookup: ReadonlyMap<string, DecisionEntry>
}) {
  if (keys.length === 0) return null
  return (
    <Collapsible
      items={keys}
      render={key => {
        const entry = lookup.get(key)
        const title = entry?.title?.trim()
        const text = entry?.decision?.trim()
        return (
          <DecisionLabel
            decisionKey={key}
            {...(title ? { title } : {})}
            {...(text ? { text } : {})}
          />
        )
      }}
    />
  )
}
