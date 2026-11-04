/** Cached data-source status and the assessment run for the selected version. */
import { useMemo } from 'react'
import { libraryRemote, type DataSourceStatus, type RunResults } from '../../remote.ts'
import { useCached, type Async } from '../data/cache.ts'

/**
 * Where compute() will read. A new mount and a nonce bump both refetch.
 * @param nonce - incremented by 重新计算 / 重试.
 */
export function useDataSource(nonce: number): Async<DataSourceStatus> {
  const mounted = useMemo(() => Date.now(), [])
  return useCached(`datasource:${mounted}:${nonce}`, () => libraryRemote().dataSource())
}

/**
 * Compute the selected version on the current data source, then load its table.
 * The same input returns the same run id, so a repeat call is cheap. Entering
 * the view or switching version starts a new key; 重新计算 bumps `nonce`.
 * @param versionId - library version; empty stays idle.
 * @param nonce - retry generation.
 * @param refresh - read the source again instead of reusing the last fetch (重新计算).
 */
export function useAssessment(versionId: string, nonce: number, refresh = false): Async<RunResults> {
  const mounted = useMemo(() => Date.now(), [])
  return useCached(versionId ? `assessment:${versionId}:${mounted}:${nonce}` : null, async () => {
    // refresh (重新计算): the warehouse is read again; entering the view reuses a fetch of the last 10 minutes
    const summary = await libraryRemote().compute(versionId, undefined, refresh ? { refresh: true } : undefined)
    const view = await libraryRemote().results(summary.id)
    if (!view) throw new Error(`没有找到运行 ${summary.id} 的考核结果`)
    return view
  })
}
