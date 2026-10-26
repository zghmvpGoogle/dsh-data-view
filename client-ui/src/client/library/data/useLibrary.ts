/** `useLibrary`: the version list, the selected version's document, and its derived model. */
import { createContext, useContext, useEffect, useMemo } from 'react'
import { hasMappings, libraryRemote, type DecisionTable, type LibraryDoc, type LibrarySummary, type MappingEntry } from '../../remote.ts'
import { useCached } from './cache.ts'
import { deriveLibrary } from './derive.ts'
import type { LibraryModel } from './model.ts'

/** What `useLibrary` returns. */
export interface LibraryState {
  /** Every version in the index (the list call). */
  versions: LibrarySummary[]
  /** The selected version: the requested id when it exists, else the first current one, else the first. */
  version: LibrarySummary | undefined
  versionId: string
  doc: LibraryDoc | undefined
  /** Derived view models of `doc`. */
  model: LibraryModel | undefined
  /** True until the list and the selected document have arrived. */
  loading: boolean
  error: Error | undefined
  /** Drop every cached answer and fetch again. */
  reload: () => void
}

/** Pick the version to show. */
export function pickVersion(versions: LibrarySummary[], wanted: string): LibrarySummary | undefined {
  return versions.find(v => v.versionId === wanted) ?? versions.find(v => v.state === 'current') ?? versions[0]
}

/**
 * Load the library list and the selected version.
 * @param wanted - the version id kept in the workbench store ('' for the default).
 * @returns the data and its loading state.
 */
export function useLibrary(wanted: string): LibraryState {
  const list = useCached<LibrarySummary[]>('list', () => libraryRemote().list())
  const version = list.data ? pickVersion(list.data, wanted) : undefined
  const versionId = version?.versionId ?? ''
  const doc = useCached<LibraryDoc>(version ? `get:${versionId}` : null, () => libraryRemote().get(versionId))
  const mappings = useCached<MappingEntry[]>('mappings', () => libraryRemote().mappings?.() ?? Promise.resolve([]))
  const mappingMap = useMemo(() => {
    // An empty file is known (every measure is unmapped). Null, or a missing method, is not.
    if (!hasMappings() || !Array.isArray(mappings.data)) return null
    return new Map(mappings.data.filter(m => m.kind === 'measure').map(m => [m.target, m]))
  }, [mappings.data])
  const model = useMemo(
    () => doc.data ? deriveLibrary(doc.data, version, mappingMap) : undefined,
    [doc.data, version, mappingMap],
  )
  return {
    versions: list.data ?? [], version, versionId, doc: doc.data, model,
    loading: list.loading || (version !== undefined && doc.loading),
    error: list.error ?? doc.error, reload: list.reload,
  }
}

/** The selected version id, provided by the page to the hooks below. */
export const VersionContext = createContext<string>('')
/** True when the selected version is archived: its views show the content but offer no proposals or review actions. */
export const ReadOnlyContext = createContext<boolean>(false)
/** The model of the selected version, provided by the page to the views. */
export const ModelContext = createContext<LibraryModel | undefined>(undefined)

/**
 * The model of the selected version; only valid below the page's provider.
 * @returns the model.
 */
export function useModel(): LibraryModel {
  const model = useContext(ModelContext)
  if (model === undefined) throw new Error('useModel outside the library page')
  return model
}

/** Log a failed load to the console once. */
export function useLogError(error: Error | undefined): void {
  useEffect(() => { if (error) console.error('[dsa] library:', error) }, [error])
}

export type { DecisionTable }
