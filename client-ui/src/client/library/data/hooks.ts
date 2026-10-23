/** Per-object helpers over the cached Remote calls. All read the version the page selected. */
import { useContext, useMemo } from 'react'
import { libraryRemote, type DecisionTable, type LibraryObjectView, type Proposal, type ReconciliationSummary, type ReviewFile, type SourceView } from '../../remote.ts'
import { useCached, type Async } from './cache.ts'
import { VersionContext } from './useLibrary.ts'

/**
 * One object with its sources, issues, decision keys, provisional flag, and changes.
 * @param id - object id; `null` to stay idle.
 * @returns the view, `null` when the library has no such object.
 */
export function useLibraryObject(id: string | null): Async<LibraryObjectView | null> {
  const versionId = useContext(VersionContext)
  return useCached(id && versionId ? `object:${versionId}:${id}` : null, () => libraryRemote().object(versionId, id as string))
}

/**
 * The original scheme text at an address (b12, b12r3c4, b12i2).
 * @param address - source address; `null` to stay idle.
 * @returns the block with its neighbours, `null` when unknown.
 */
export function useSource(address: string | null): Async<SourceView | null> {
  const versionId = useContext(VersionContext)
  return useCached(address && versionId ? `source:${versionId}:${address}` : null, () => libraryRemote().source(versionId, address as string))
}

/**
 * The decision table of a period.
 * @param period - e.g. `2026-10`; `null` to stay idle.
 * @returns the table, `null` when the period has none.
 */
export function useDecisions(period: string | null): Async<DecisionTable | null> {
  return useCached(period ? `decisions:${period}` : null, () => libraryRemote().decisions(period as string))
}

/** One entry of the decision table. */
export interface DecisionEntry {
  key: string
  /** 12–20 字中文标题；界面显示它，key 只作标识（docs/ui-guidelines.md 4.5）。 */
  title?: string
  match?: { location?: string; originalIncludes?: string }
  decision: string
  rationale: string
  confidence?: number
  patches?: unknown[]
}

/**
 * Look decisions up by key.
 * @param table - the decision table.
 * @returns a map from decisionKey to entry.
 */
export function decisionsByKey(table: DecisionTable | null | undefined): Map<string, DecisionEntry> {
  // Engine interpretations are cited by key in traces too, so they are looked up the same way.
  return new Map([...(table?.decisions ?? []), ...(table?.interpretations ?? [])].map((d: DecisionEntry) => [d.key, d]))
}

/**
 * Decision-change proposals, newest first. Dropped with the rest of the cache when a proposal is applied or rejected.
 * @returns the proposals; an empty list while loading.
 */
export function useProposals(): Async<Proposal[]> {
  return useCached('proposals', () => libraryRemote().proposals())
}

/**
 * The review ladder of every object of the selected version (data/library/reviews). Dropped by `reloadCached('reviews:')`
 * after a review is recorded.
 * @returns the file; an empty one while loading or when nothing was reviewed.
 */
export function useReviews(): Async<ReviewFile> {
  const versionId = useContext(VersionContext)
  return useCached(versionId ? `reviews:${versionId}` : null, () => libraryRemote().reviews(versionId))
}

/**
 * Stored reconciliations of the selected version with the official results (data/runs/reconcile-*.json), newest first.
 * Read afresh each time the consuming view mounts, since reconciliations are made in the conversation.
 * @returns the summaries; an empty list while loading or when nothing was reconciled.
 */
export function useReconciliations(): Async<ReconciliationSummary[]> {
  const versionId = useContext(VersionContext)
  const mounted = useMemo(() => Date.now(), [])
  return useCached(versionId ? `reconciliations:${versionId}:${mounted}` : null, () => libraryRemote().reconciliations(versionId))
}
