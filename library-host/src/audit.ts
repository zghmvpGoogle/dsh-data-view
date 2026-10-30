// Audit log of the runtime state (docs/review-2026-10-29.md §6.6): who confirmed, published, saved or applied what,
// and when. One SQLite file, <state dir>/dsa.db, with numbered schema migrations; records are only appended.
// node:sqlite is loaded on the first write or read, so a host that never changes anything never opens the file.
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import type { AuditEntry } from './types.ts'

export type { AuditEntry } from './types.ts'

type Db = {
  exec(sql: string): void
  prepare(sql: string): { run(...args: unknown[]): unknown; all(...args: unknown[]): Record<string, unknown>[]; get(...args: unknown[]): Record<string, unknown> | undefined }
  close(): void
}

/** Schema migrations, applied in order; the database records the last one it ran in schema_version. */
export const AUDIT_MIGRATIONS: readonly string[] = [
  `CREATE TABLE audit (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     at TEXT NOT NULL,
     actor TEXT NOT NULL,
     action TEXT NOT NULL,
     target TEXT NOT NULL,
     detail TEXT NOT NULL DEFAULT '{}'
   );
   CREATE INDEX audit_target ON audit(target, seq);`,
]

const require = createRequire(import.meta.url)

export class AuditLog {
  readonly file: string
  private db: Db | null = null
  private readonly clock: () => Date

  constructor(file: string, now?: () => Date) {
    this.file = file
    this.clock = now ?? (() => new Date())
  }

  private open(): Db {
    if (this.db) return this.db
    mkdirSync(dirname(this.file), { recursive: true })
    const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (file: string) => Db }
    const db = new DatabaseSync(this.file)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000; CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)')
    const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get()
    let version = Number(row?.v ?? 0)
    for (; version < AUDIT_MIGRATIONS.length; version++) {
      db.exec('BEGIN')
      try {
        db.exec(AUDIT_MIGRATIONS[version]!)
        db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(version + 1)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    this.db = db
    return db
  }

  /** The schema version the file is at (opens and migrates it). */
  version(): number {
    return Number(this.open().prepare('SELECT MAX(version) AS v FROM schema_version').get()?.v ?? 0)
  }

  /** Append one record. */
  record(actor: string, action: string, target: string, detail: Record<string, unknown> = {}): AuditEntry {
    const json = JSON.stringify(detail)
    const at = this.clock().toISOString()
    const db = this.open()
    db.prepare('INSERT INTO audit (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)').run(at, actor || 'owner', action, target, json)
    const seq = Number(db.prepare('SELECT last_insert_rowid() AS seq').get()?.seq ?? 0)
    return { seq, at, actor: actor || 'owner', action, target, detail: json }
  }

  /** Records newest first; with `target` only that target's (exact, or a prefix ending in `*`). */
  list(filter: { target?: string; action?: string; limit?: number } = {}): AuditEntry[] {
    const where: string[] = []
    const args: unknown[] = []
    if (filter.target) {
      if (filter.target.endsWith('*')) { where.push('target LIKE ?'); args.push(`${filter.target.slice(0, -1).replace(/[%_]/g, '')}%`) } else { where.push('target = ?'); args.push(filter.target) }
    }
    if (filter.action) { where.push('action = ?'); args.push(filter.action) }
    const limit = Math.max(1, Math.min(1000, Math.floor(filter.limit ?? 100)))
    const rows = this.open().prepare(`SELECT * FROM audit${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT ${limit}`).all(...args)
    return rows.map(r => ({
      seq: Number(r.seq), at: String(r.at), actor: String(r.actor), action: String(r.action), target: String(r.target),
      detail: String(r.detail),
    }))
  }

  close(): void {
    this.db?.close()
    this.db = null
  }
}
