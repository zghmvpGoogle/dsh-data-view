// Plain loading and query logic for data/library, free of dsh dependencies so tests and tools can use it directly.
import { existsSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { annotationRel, sanitizeAnnotationFile } from './annotations.ts'
import { resolveColumn } from './lineage.ts'
import type {
  AnnotationFile, DecisionTable, LibraryDoc, LibraryIndexEntry, LibraryObjectView, LibrarySummary, ObjectKind, SourceBlock, SourceView,
} from './types.ts'

/** Top-level library arrays and the object kind each one holds. */
export const ARRAY_KINDS = {
  entities: 'entity', measures: 'measure', metrics: 'metric', targets: 'target', scoringRules: 'scoringRule',
  gradeRules: 'gradeRule', payoutRules: 'payoutRule', overrides: 'override', testCases: 'testCase',
} as const satisfies Record<string, ObjectKind>

/** Find the library root: explicit path, DSA_LIBRARY_ROOT, then data/library above this module or the working directory. */
export function resolveLibraryRoot(explicit?: string, from: string = import.meta.dirname): string {
  const given = explicit || process.env.DSA_LIBRARY_ROOT
  if (given) return resolvePath(given)
  for (const start of [from, process.cwd()]) {
    for (let dir = resolvePath(start); ; dir = dirname(dir)) {
      if (existsSync(join(dir, 'data/library/index.json'))) return join(dir, 'data/library')
      if (dirname(dir) === dir) break
    }
  }
  return resolvePath(from, '../../data/library')
}

interface Cached<T> { mtime: number; value: T }

/** Scheme tree block as stored in source/tree.slim.json. */
interface TreeBlock { kind: string; text?: string; level?: number; cells?: { r: number; c: number; text: string }[]; items?: { text: string }[] }

const ADDRESS = /^b(\d+)(?:r(\d+)c(\d+)|i(\d+))?(?:_\d+)?$/

export class LibraryStore {
  readonly root: string
  private cache = new Map<string, Cached<unknown>>()
  private watcher: FSWatcher | undefined

  constructor(root: string = resolveLibraryRoot()) {
    this.root = resolvePath(root)
  }

  /** Drop every cached file. */
  invalidate(): void {
    this.cache.clear()
  }

  /** Watch the root recursively and invalidate on change; returns a disposer. */
  watch(onChange?: (file: string | null) => void): () => void {
    this.watcher?.close()
    try {
      this.watcher = watch(this.root, { recursive: true }, (_event, file) => {
        this.invalidate()
        onChange?.(file ? String(file) : null)
      })
      this.watcher.on('error', () => {})
    } catch { /* root missing: reads still validate by mtime */ }
    return () => { this.watcher?.close(); this.watcher = undefined }
  }

  /** Read a JSON file below the root, cached until its mtime changes; null when absent. */
  private json<T>(rel: string): T | null {
    const file = join(this.root, rel)
    let mtime: number
    try { mtime = statSync(file).mtimeMs } catch { this.cache.delete(rel); return null }
    const hit = this.cache.get(rel)
    if (hit && hit.mtime === mtime) return hit.value as T
    const value = JSON.parse(readFileSync(file, 'utf8')) as T
    this.cache.set(rel, { mtime, value })
    return value
  }

  index(): LibraryIndexEntry[] {
    return this.json<LibraryIndexEntry[]>('index.json') ?? []
  }

  entry(versionId: string): LibraryIndexEntry | null {
    return this.index().find(e => e.versionId === versionId) ?? null
  }

  /** Resolve a reference to an index entry: versionId, label, `city:period`, a city, or a period. Ambiguous or unknown gives null. */
  resolveVersion(ref: string, period?: string): LibraryIndexEntry | null {
    const entries = this.index()
    const exact = entries.find(e => e.versionId === ref || e.label === ref)
    if (exact) return exact
    const pick = (list: LibraryIndexEntry[]) => {
      const scoped = period ? list.filter(e => e.period === period) : list
      if (scoped.length <= 1) return scoped[0] ?? null
      const current = scoped.filter(e => e.state === 'current').sort((a, b) => b.period.localeCompare(a.period))
      return current[0] ?? null
    }
    const [city, per] = ref.split(':')
    const byCity = entries.filter(e => e.scope.values.includes(city!) && (per === undefined || e.period === per))
    if (byCity.length) return pick(byCity)
    const byPeriod = entries.filter(e => e.period === ref)
    return byPeriod.length === 1 ? byPeriod[0]! : null
  }

  /** The library document of a version, or null. */
  doc(versionId: string): LibraryDoc | null {
    const entry = this.entry(versionId)
    return entry ? this.json<LibraryDoc>(`${entry.dir}/library.json`) : null
  }

  list(): LibrarySummary[] {
    return this.index().flatMap(entry => {
      const doc = this.doc(entry.versionId)
      if (!doc) return []
      const issues = doc.validationIssues ?? []
      const objects = Object.keys(ARRAY_KINDS).reduce((n, key) => n + ((doc as any)[key]?.length ?? 0), doc.aggregation ? 1 : 0)
      return [{
        ...entry,
        provisional: doc.scheme?.confirmation?.provisional === true,
        counts: {
          objects, issues: issues.length,
          openIssues: issues.filter(i => i.status !== 'resolved').length,
          provisionalIssues: issues.filter(i => i.resolution?.provisional === true).length,
        },
      }]
    })
  }

  get(versionId: string): LibraryDoc | null {
    return this.doc(versionId)
  }

  issues(versionId: string): any[] {
    return this.doc(versionId)?.validationIssues ?? []
  }

  decisions(period: string): DecisionTable | null {
    if (!/^[\w.-]+$/.test(period)) return null
    return this.json<DecisionTable>(`decisions/${period}.json`)
  }

  /** Rows of mappings.json. */
  mappings(): Record<string, any>[] {
    return this.json<{ mappings?: Record<string, any>[] }>('mappings.json')?.mappings ?? []
  }

  /** Every object of a library with its kind. */
  objects(doc: LibraryDoc): { kind: ObjectKind; object: any }[] {
    const out: { kind: ObjectKind; object: any }[] = []
    for (const [key, kind] of Object.entries(ARRAY_KINDS)) for (const object of (doc as any)[key] ?? []) out.push({ kind, object })
    if (doc.aggregation) out.push({ kind: 'aggregation', object: doc.aggregation })
    return out
  }

  /** An object by id with its sources, referencing issues, decision keys and change history. */
  object(versionId: string, id: string): LibraryObjectView | null {
    const doc = this.doc(versionId)
    if (!doc) return null
    const found = this.objects(doc).find(o => o.object?.id === id)
    return found ? this.view(versionId, doc, found.kind, found.object) : null
  }

  /** The lineage id a table header names in `doc` (see lineage.ts resolveColumn), or null. Tools reach it through the store. */
  resolveColumn(doc: LibraryDoc, label: string): string | null {
    return resolveColumn(doc, label)
  }

  /** Build the view for an object already located in `doc`. */
  view(versionId: string, doc: LibraryDoc, kind: ObjectKind, object: any): LibraryObjectView {
    const tree = () => this.tree(versionId)
    const sources = (object.meta?.source ?? []).flatMap((a: string) => {
      const block = this.sourceBlock(doc, a, tree)
      return block ? [block] : []
    })
    const issues = (doc.validationIssues ?? []).filter(i => Array.isArray(i.refs) && i.refs.includes(object.id))
    const resolved = issues.filter(i => i.resolution)
    const decisionKeys = [...new Set<string>(resolved.map(i => i.resolution.decisionKey).filter(Boolean))]
    const changes = (doc.changeLog ?? []).filter(c => c.target === object.id).sort((a, b) => b.seq - a.seq)
    return {
      kind, object, sources, issues, decisionKeys,
      provisional: resolved.some(i => i.resolution.provisional === true),
      changes,
    }
  }

  private tree(versionId: string): { blocks: TreeBlock[] } | null {
    const entry = this.entry(versionId)
    const doc = entry && this.doc(versionId)
    const rel = doc?.scheme?.source?.tree
    return entry && typeof rel === 'string' ? this.json(`${entry.dir}/${rel}`) : null
  }

  /** A registered source block, else one synthesized from the scheme tree (fragment `_n` addresses resolve to their unit). */
  private sourceBlock(doc: LibraryDoc, address: string, tree: () => { blocks: TreeBlock[] } | null): SourceBlock | null {
    const blocks = doc.sourceBlocks ?? []
    const hit = blocks.find(b => b.id === address) ?? blocks.find(b => b.id === address.replace(/_\d+$/, ''))
    if (hit) return hit
    const t = tree()
    const text = t ? resolveAddress(t, address) : undefined
    const m = ADDRESS.exec(address)
    if (text === undefined || !m) return null
    const block = Number(m[1])
    const sibling = blocks.find(b => b.block === block)
    const cell = m[2] !== undefined ? { r: Number(m[2]), c: Number(m[3]) } : null
    return { id: address.replace(/_\d+$/, ''), block, cell, section: sibling?.section ?? sectionOf(t!, block), text }
  }

  /**
   * Annotations of a version (aliases, notes, display names). Empty when the file is missing; null when the version
   * is unknown. Cached until the file's mtime changes; `watch` drops the cache, so an external edit is visible on the
   * next read.
   */
  annotations(versionId: string): AnnotationFile | null {
    const entry = this.entry(versionId)
    if (!entry) return null
    let raw: unknown = null
    try { raw = this.json<unknown>(annotationRel(entry.dir)) } catch { raw = null }
    return sanitizeAnnotationFile(entry.versionId, raw)
  }

  /** Original scheme text at an address with neighbouring blocks of the same section. */
  source(versionId: string, address: string): SourceView | null {
    const doc = this.doc(versionId)
    if (!doc) return null
    const block = this.sourceBlock(doc, address, () => this.tree(versionId))
    if (!block) return null
    const row = block.cell?.r
    const context = (doc.sourceBlocks ?? []).filter(b => b.id !== block.id && b.section === block.section
      && (b.block === block.block ? row !== undefined && b.cell?.r === row : Math.abs(b.block - block.block) <= 1))
    return { address, section: block.section || null, text: block.text, context }
  }
}

/** Resolve a source address against a scheme tree: `b31` block, `b22r4c4` cell, `b34i2` list item; `_n` names a fragment of that unit. */
export function resolveAddress(tree: { blocks: TreeBlock[] }, address: string): string | undefined {
  const m = ADDRESS.exec(address)
  const block = m ? tree.blocks[Number(m[1])] : undefined
  if (!m || !block) return undefined
  if (m[2] !== undefined) return block.cells?.find(c => c.r === Number(m[2]) && c.c === Number(m[3]))?.text
  if (m[4] !== undefined) return block.items?.[Number(m[4])]?.text
  if (block.kind === 'list') return block.items?.map(i => i.text).join('\n')
  if (block.kind === 'table') return block.cells?.map(c => c.text).join('\n')
  return block.text
}

/** Section number of the nearest heading before a block. */
function sectionOf(tree: { blocks: TreeBlock[] }, block: number): string {
  for (let i = block; i >= 0; i--) {
    const b = tree.blocks[i]
    if (b?.kind === 'heading') return /^\s*(\d+(?:\.\d+)*|附则\s*\d)/.exec(b.text ?? '')?.[1]?.replace(/\s+/g, '') ?? ''
  }
  return ''
}
