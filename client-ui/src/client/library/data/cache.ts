/**
 * A tiny keyed async cache behind `useSyncExternalStore`: one entry per
 * (call, arguments) key, loaded once, shared by every component that asks, and
 * dropped together by `reloadLibrary()`.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react'

interface Entry<T> {
  status: 'idle' | 'loading' | 'ready' | 'error'
  value?: T
  error?: Error
}

/** What a hook hands to a component. */
export interface Async<T> {
  data: T | undefined
  loading: boolean
  error: Error | undefined
  reload: () => void
}

const IDLE: Entry<never> = { status: 'idle' }
const entries = new Map<string, Entry<unknown>>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function set(key: string, entry: Entry<unknown>): void {
  entries.set(key, entry)
  emit()
}

function start<T>(key: string, load: () => Promise<T>): void {
  if (entries.has(key)) return
  set(key, { status: 'loading' })
  load().then(
    value => { if (entries.has(key)) set(key, { status: 'ready', value }) },
    (error: unknown) => { if (entries.has(key)) set(key, { status: 'error', error: error instanceof Error ? error : new Error(String(error)) }) },
  )
}

/** Drop every cached answer; mounted hooks load again. */
export function reloadLibrary(): void {
  entries.clear()
  emit()
}

/** Drop the cached answers whose key starts with `prefix`, leaving the rest (and mounted state) alone. */
export function reloadCached(prefix: string): void {
  for (const key of [...entries.keys()]) if (key.startsWith(prefix)) entries.delete(key)
  emit()
}

/**
 * Read one cached answer, loading it on first use.
 * @param key - cache key, or `null` to stay idle.
 * @param load - the Remote call.
 * @returns the loading / error / data state.
 */
export function useCached<T>(key: string | null, load: () => Promise<T>): Async<T> {
  const entry = useSyncExternalStore(
    subscribe,
    () => (key === null ? IDLE : entries.get(key) ?? IDLE) as Entry<T>,
    () => IDLE as Entry<T>,
  )
  useEffect(() => {
    if (key !== null && entry.status === 'idle') start(key, load)
  }, [key, entry, load])
  const reload = useCallback(() => { reloadLibrary() }, [])
  return {
    data: entry.value,
    loading: key !== null && (entry.status === 'idle' || entry.status === 'loading'),
    error: entry.error,
    reload,
  }
}
