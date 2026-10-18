// Reconciliation store: results of comparing an engine run with the official settlement, persisted to
// data/runs/reconcile-<id>.json (gitignored with the runs) so the overview can show the latest agreement rate.
// The id (reconcile-<12 hex>, made by the reconcile tool) is a hash of the run, the official file content and the tolerance: reconciling the same thing again
// replaces the record (and its date). Free of dsh dependencies.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LibraryStore } from './store.ts'
import type { ReconciliationRecord, ReconciliationSummary } from './types.ts'

const ID = /^reconcile-[0-9a-f]{12}$/

export class ReconcileStore {
  private readonly cache = new Map<string, { mtime: number; record: ReconciliationRecord }>()
  /** The library store resolves version ids for `list`; scripts without one list by exact version id. */
  readonly store: LibraryStore | null
  readonly dir: string

  constructor(store: LibraryStore | null, dir: string) {
    this.store = store
    this.dir = dir
  }

  private path(id: string): string { return join(this.dir, `${id}.json`) }

  private summary(record: ReconciliationRecord): ReconciliationSummary {
    const { report: _report, ...summary } = record
    return summary
  }

  /** Write a record (atomically) and return its summary. */
  save(record: ReconciliationRecord): ReconciliationSummary {
    if (!ID.test(record.id)) throw new Error(`对账记录 id 不合法：${record.id}`)
    mkdirSync(this.dir, { recursive: true })
    const tmp = `${this.path(record.id)}.tmp`
    writeFileSync(tmp, JSON.stringify(record))
    renameSync(tmp, this.path(record.id))
    return this.summary(record)
  }

  /** A stored record, or null. */
  get(id: string): ReconciliationRecord | null {
    if (!ID.test(id)) return null
    const file = this.path(id)
    let mtime: number
    try { mtime = statSync(file).mtimeMs } catch { this.cache.delete(id); return null }
    const hit = this.cache.get(id)
    if (hit?.mtime === mtime) return hit.record
    try {
      const record = JSON.parse(readFileSync(file, 'utf8')) as ReconciliationRecord
      this.cache.set(id, { mtime, record })
      return record
    } catch { return null }
  }

  /** Stored reconciliations, newest first; with a version id (or city / period it resolves from) only that version's. */
  list(versionId?: string): ReconciliationSummary[] {
    if (!existsSync(this.dir)) return []
    const wanted = versionId ? (this.store?.resolveVersion(versionId)?.versionId ?? versionId) : null
    return readdirSync(this.dir).filter(f => /^reconcile-[0-9a-f]{12}\.json$/.test(f))
      .flatMap(f => { const r = this.get(f.slice(0, -5)); return r && (!wanted || r.versionId === wanted) ? [this.summary(r)] : [] })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
  }
}
