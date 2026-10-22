// Aliases, notes and display names for library objects. Kept in data/library/annotations/<period>/<city>.json,
// never in library.json: libraries change only through decisions. Reads go through LibraryStore so a file change
// (mtime, or the store watcher invalidating the cache) is visible on the next read. Writes are atomic.
// Free of dsh dependencies; the caller says who is acting.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { LibraryStore } from './store.ts'
import type { AnnotationChange, AnnotationField, AnnotationFile, ObjectAnnotation } from './types.ts'

/** `annotations/<period>/<city>.json`, named after the library's directory. */
export const annotationRel = (dir: string): string => `annotations/${dir}.json`

export const ANNOTATION_FORMAT = 'dsa-library-annotations/1' as const

const norm = (s: unknown): string => String(s ?? '').replace(/\s+/g, '').toLowerCase()
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export interface AnnotationOptions {
  /** Clock for the `at` stamp; omitted is the system clock. */
  now?: () => Date
}

/** What a caller asks to store. `aliases` is the new annotation list (not merged with the library). Empty text clears notes or displayName. */
export interface AnnotationWrite {
  field: AnnotationField
  /** Next annotation aliases, or the next note / display name (`null` clears). */
  value: string[] | string | null
  reason: string
  sessionId?: string
}

export function emptyAnnotations(versionId: string): AnnotationFile {
  return { format: ANNOTATION_FORMAT, versionId, objects: {} }
}

function cleanAliases(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const alias = item.trim()
    const key = norm(alias)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(alias)
  }
  return out
}

/** One object's annotation, dropping blank and non-string fields. History is kept as stored. */
export function sanitizeAnnotationObject(raw: unknown): ObjectAnnotation {
  const rec = isRecord(raw) ? raw : {}
  const aliases = cleanAliases(rec.aliases)
  const notes = typeof rec.notes === 'string' && rec.notes.trim() ? rec.notes.trim() : ''
  const displayName = typeof rec.displayName === 'string' && rec.displayName.trim() ? rec.displayName.trim() : ''
  const history = Array.isArray(rec.history) ? rec.history.filter(isRecord).map(entry => entry as unknown as AnnotationChange) : []
  return {
    ...(aliases.length ? { aliases } : {}),
    ...(notes ? { notes } : {}),
    ...(displayName ? { displayName } : {}),
    history,
  }
}

/** A file on disk, or an empty one when the file is missing or unreadable. `versionId` is the library's, not the file's. */
export function sanitizeAnnotationFile(versionId: string, raw: unknown): AnnotationFile {
  const objects: Record<string, ObjectAnnotation> = {}
  const rec = isRecord(raw) && isRecord(raw.objects) ? raw.objects : {}
  for (const [id, value] of Object.entries(rec)) objects[id] = sanitizeAnnotationObject(value)
  return { format: ANNOTATION_FORMAT, versionId, objects }
}

export class AnnotationStore {
  private readonly clock: () => Date
  readonly store: LibraryStore

  constructor(store: LibraryStore, options: AnnotationOptions = {}) {
    this.store = store
    this.clock = options.now ?? (() => new Date())
  }

  /**
   * The annotation file of a version. An empty file when nobody has annotated anything.
   * Unknown versions give null. A change on disk is visible on the next call (the store reloads by mtime, and
   * `LibraryStore.watch` drops the cache).
   */
  read(versionId: string): AnnotationFile | null {
    const file = this.store.annotations(versionId)
    return file ? structuredClone(file) : null
  }

  /**
   * Record one annotation change.
   * @param who - the principal acting (`owner` when the call has none).
   * @returns the object's new annotation.
   * @throws when the version or object is unknown, the version is archived, the reason is blank, or an alias or
   *   display name collides with another object in the same version.
   */
  write(versionId: string, objectId: string, input: AnnotationWrite, who: string): ObjectAnnotation {
    const entry = this.store.entry(versionId)
    if (!entry) throw new Error(`没有指标库版本 ${versionId}`)
    if (entry.state === 'archived') throw new Error('归档版本只读，不能写注释')
    const view = this.store.object(versionId, objectId)
    if (!view) throw new Error(`没有对象 ${objectId}（${versionId}）`)
    const reason = input.reason.trim()
    if (!reason) throw new Error('必须填写 reason')
    const by = who.trim() || 'owner'
    const current = this.read(versionId)
    if (!current) throw new Error(`没有指标库版本 ${versionId}`)
    const prev = current.objects[objectId] ?? { history: [] }
    const nextValue = this.nextValue(versionId, objectId, input)
    const before = input.field === 'aliases' ? [...(prev.aliases ?? [])] : (prev[input.field] ?? null)
    const after = input.field === 'aliases' ? nextValue.aliases ?? [] : (nextValue[input.field] ?? null)
    const sessionId = input.sessionId?.trim()
    const change: AnnotationChange = {
      field: input.field, before, after, reason, by, at: this.clock().toISOString(), ...(sessionId ? { sessionId } : {}),
    }
    const saved: ObjectAnnotation = { ...nextValue, history: [...prev.history, change] }
    current.objects[objectId] = saved
    const file = join(this.store.root, annotationRel(entry.dir))
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, `${JSON.stringify({ format: ANNOTATION_FORMAT, versionId, objects: current.objects }, null, 2)}\n`)
    renameSync(tmp, file)
    // Drop the store cache so the next read cannot return the pre-write file when mtime resolution is coarse.
    this.store.invalidate()
    return saved
  }

  /** The object after this write, without history. Checks alias and display-name collisions. */
  private nextValue(versionId: string, objectId: string, input: AnnotationWrite): Omit<ObjectAnnotation, 'history'> {
    const current = this.read(versionId)
    const prev = current?.objects[objectId] ?? { history: [] }
    if (input.field === 'aliases') {
      if (!Array.isArray(input.value)) throw new Error('别名必须是字符串列表')
      const aliases = input.value.map(alias => this.cleanAlias(alias))
      const unique: string[] = []
      const seen = new Set<string>()
      for (const alias of aliases) {
        const key = norm(alias)
        if (seen.has(key)) continue
        seen.add(key)
        unique.push(alias)
      }
      const conflict = this.conflict(versionId, objectId, '别名', unique)
      if (conflict) throw new Error(conflict)
      return {
        ...(unique.length ? { aliases: unique } : {}),
        ...(prev.notes ? { notes: prev.notes } : {}),
        ...(prev.displayName ? { displayName: prev.displayName } : {}),
      }
    }
    if (typeof input.value === 'string' && input.value.trim()) {
      const text = input.value.trim()
      if (text.length > 4000) throw new Error('备注或展示名过长（最多 4000 字）')
      if (input.field === 'displayName') {
        if (text.length > 80) throw new Error(`展示名“${text.slice(0, 24)}”过长（最多 80 字）`)
        const conflict = this.conflict(versionId, objectId, '展示名', [text])
        if (conflict) throw new Error(conflict)
      }
      return {
        ...(prev.aliases?.length ? { aliases: [...prev.aliases] } : {}),
        ...(input.field === 'notes' ? { notes: text } : prev.notes ? { notes: prev.notes } : {}),
        ...(input.field === 'displayName' ? { displayName: text } : prev.displayName ? { displayName: prev.displayName } : {}),
      }
    }
    return {
      ...(prev.aliases?.length ? { aliases: [...prev.aliases] } : {}),
      ...(input.field === 'notes' ? {} : prev.notes ? { notes: prev.notes } : {}),
      ...(input.field === 'displayName' ? {} : prev.displayName ? { displayName: prev.displayName } : {}),
    }
  }

  private cleanAlias(alias: string): string {
    const text = alias.trim()
    if (!text) throw new Error('别名是空的')
    if (text.length > 80) throw new Error(`别名“${text.slice(0, 24)}”过长（最多 80 字）`)
    if (/[\u0000-\u001f]/.test(text)) throw new Error('别名不能包含控制字符')
    return text
  }

  /** A value that matches another object's id, name, item, alias or display name in this version. */
  private conflict(versionId: string, objectId: string, label: string, values: readonly string[]): string | null {
    const doc = this.store.doc(versionId)
    const entry = this.store.entry(versionId)
    if (!doc || !entry) return null
    const ann = this.store.annotations(versionId)
    const city = entry.scope.values.join('、')
    for (const value of values) {
      const q = norm(value)
      for (const { object } of this.store.objects(doc)) {
        if (!object || object.id === objectId) continue
        const other = ann?.objects[object.id]
        const labels = [object.id, object.name, object.item, other?.displayName, ...(Array.isArray(object.aliases) ? object.aliases : []), ...(other?.aliases ?? [])]
        if (labels.some(item => typeof item === 'string' && norm(item) === q)) {
          const name = object.name ?? object.item ?? object.id
          return `${label}“${value}”与${city}的对象“${name}”（${object.id}）的名称或别名冲突`
        }
      }
    }
    return null
  }
}
