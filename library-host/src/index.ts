/** Host service exposing the metric library (data/library) to the Web UI and to tools. */
import z from '@deepseek-ai/schemastery'
import { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService, Remote } from '@deepseek-ai/dsh-typert-protocol'
import { LibraryStore, resolveLibraryRoot } from './store.ts'
import type { DecisionTable, LibraryDoc, LibraryObjectView, LibrarySummary, SourceView, Wire } from './types.ts'

export type * from './types.ts'
export { LibraryStore, resolveLibraryRoot } from './store.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Metric library of performance-assessment schemes. */
    dsaLibrary: DsaLibraryService
  }
}

/** Configuration for the library host. */
export interface Config {
  /** Library root directory (holds index.json); omission uses DSA_LIBRARY_ROOT, then data/library above the package or the working directory. */
  libraryRoot?: string
  /** Reload when files under the root change; omission is true. */
  watch?: boolean
}

export class DsaLibraryService extends TypertRemoteService {
  static Config: z<Config> = z.object({
    libraryRoot: z.string().default('').description('Library root directory, e.g. /path/to/repo/data/library; empty uses DSA_LIBRARY_ROOT or data/library above the working directory'),
    watch: z.boolean().default(true),
  })

  /** Shared loader and query store; tools read the library through it. */
  readonly store: LibraryStore

  constructor(ctx: Context, config: Config) {
    super(ctx, 'dsaLibrary')
    this.store = new LibraryStore(resolveLibraryRoot(config.libraryRoot))
    ctx.logger.info(`dsa-library-host: library root ${this.store.root}`)
    if (config.watch !== false) ctx.effect(() => this.store.watch())
  }

  /** @returns Every library version with provisional flag and counts. */
  @Remote('list')
  async list(): Promise<Wire<LibrarySummary>[]> {
    return this.store.list()
  }

  /**
   * @param versionId - library version id from list().
   * @returns The library document; unknown versions fail.
   */
  @Remote('get')
  async get(versionId: string): Promise<Wire<LibraryDoc>> {
    const doc = this.store.get(versionId)
    if (!doc) throw new Error(`dsa-library-host: unknown library version "${versionId}"`)
    return doc
  }

  /**
   * @param versionId - library version id.
   * @param id - object id in any library array.
   * @returns The object with sources, issues, decision keys and change history, or null.
   */
  @Remote('object')
  async object(versionId: string, id: string): Promise<Wire<LibraryObjectView> | null> {
    return this.store.object(versionId, id)
  }

  /**
   * @param versionId - library version id.
   * @returns The library's validation issues with their resolutions.
   */
  @Remote('issues')
  async issues(versionId: string): Promise<Wire<any[]>> {
    return this.store.issues(versionId)
  }

  /**
   * @param period - decision table period, e.g. 2026-10.
   * @returns The decision table, or null.
   */
  @Remote('decisions')
  async decisions(period: string): Promise<Wire<DecisionTable> | null> {
    return this.store.decisions(period)
  }

  /**
   * Extension beyond the DsaLibraryRemote contract (optional on the client).
   * @returns The field-mapping rows of data/library/mappings.json.
   */
  @Remote('mappings')
  async mappings(): Promise<Wire<Record<string, any>[]>> {
    return this.store.mappings()
  }

  /**
   * @param versionId - library version id.
   * @param address - source address such as b12, b12r3c4, b12i2, optionally with a _n suffix.
   * @returns The original scheme text with neighbouring blocks, or null.
   */
  @Remote('source')
  async source(versionId: string, address: string): Promise<Wire<SourceView> | null> {
    return this.store.source(versionId, address)
  }
}

export default DsaLibraryService
