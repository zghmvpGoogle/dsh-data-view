/**
 * Decision titles and object names for cards that only carry a period, a version id, or a version label.
 * Same cache keys as the library page (`list`, `decisions:<period>`, `get:<versionId>`).
 */
import { useMemo } from 'react'
import { useCached } from '../library/data/cache.ts'
import { decisionsByKey, useDecisions, type DecisionEntry } from '../library/data/hooks.ts'
import { libraryRemote, type LibraryDoc, type LibrarySummary } from '../remote.ts'
import { matchVersion, nameMap, periodIn, periodOfVersion } from './readable.ts'

/**
 * Decision table of a period, keyed for `DecisionLabel`.
 * @param period - `2026-10`, or null to stay idle.
 * @returns the map; empty while loading or when the period has no table.
 */
export function useDecisionLookup(period: string | null): Map<string, DecisionEntry> {
  const table = useDecisions(period)
  return useMemo(() => decisionsByKey(table.data), [table.data])
}

function useVersionList(active: boolean): LibrarySummary[] | undefined {
  const list = useCached<LibrarySummary[]>(active ? 'list' : null, () => libraryRemote().list())
  return list.data
}

/**
 * Chinese version name for a version id.
 * @param versionId - library version id, or null to stay idle.
 * @returns the catalogue label, or null while loading or when unknown.
 */
export function useVersionLabel(versionId: string | null): string | null {
  const versions = useVersionList(versionId !== null && versionId !== '')
  if (!versionId || !versions) return null
  return versions.find(item => item.versionId === versionId)?.label ?? null
}

/**
 * Period, decision titles and object names for a scheme label or version id already on the card.
 * @param hint - version label, version id, or null.
 * @returns empty maps until the catalogue answers.
 */
export function useSchemeContext(hint: string | null): {
  period: string | null
  names: Map<string, string>
  versionLabel: string | null
  decisions: Map<string, DecisionEntry>
} {
  const active = hint !== null && hint !== ''
  const versions = useVersionList(active)
  const versionId = matchVersion(versions, hint)
  const entry = versionId ? versions?.find(item => item.versionId === versionId) : undefined
  const period = periodIn(hint ?? '') ?? entry?.period ?? (versionId ? periodOfVersion(versionId) : null)
  const decisions = useDecisionLookup(period)
  const doc = useCached<LibraryDoc>(versionId ? `get:${versionId}` : null, () => libraryRemote().get(versionId as string))
  const names = useMemo(() => nameMap(doc.data as { [key: string]: unknown } | null | undefined), [doc.data])
  return { period, names, versionLabel: entry?.label ?? null, decisions }
}
