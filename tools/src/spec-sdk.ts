// Load the datasource SDK at call time. A static import would pull the SQLite worker into the tools bundle.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { DataSource, MappingRow, SpecInputReport } from '@dsa/datasource'

export interface SpecSdk {
  checkBindings(spec: unknown, bindings: unknown, mappings: MappingRow[]): { errors: string[]; warnings: string[] }
  buildSpecInput(opts: {
    ds: DataSource
    mappings: MappingRow[]
    spec: unknown
    bindings: unknown
    period: string
    dataPeriod?: string
  }): Promise<{ input: SpecRunShape; report: SpecInputReport; rangeOverride?: { from: string; to: string } }>
  measureSql(row: MappingRow, opts?: { daily?: boolean }): string
  mappingReadFlags(row: MappingRow): { daily: boolean; ranged: boolean }
}

export interface SpecRunShape {
  objects: Array<{
    id: string
    name?: string
    attributes?: Record<string, string | number | null>
  }>
}

let cached: SpecSdk | null = null

function candidates(repoRoot: string): string[] {
  const here = dirname(fileURLToPath(import.meta.url))
  return [
    join(here, '../../datasource/src/index.ts'),
    join(repoRoot, 'datasource/src/index.ts'),
    join(here, '../../datasource/lib/index.js'),
    join(repoRoot, 'datasource/lib/index.js'),
  ]
}

/** The datasource entry that exports checkBindings, buildSpecInput, measureSql and mappingReadFlags. */
export async function loadSpecSdk(repoRoot: string): Promise<SpecSdk> {
  if (cached) return cached
  const errors: string[] = []
  for (const file of candidates(repoRoot)) {
    if (!existsSync(file)) continue
    try {
      const mod = await import(pathToFileURL(file).href) as SpecSdk
      if (typeof mod.checkBindings !== 'function' || typeof mod.buildSpecInput !== 'function' || typeof mod.measureSql !== 'function' || typeof mod.mappingReadFlags !== 'function') {
        throw new Error('datasource 没有导出 checkBindings、buildSpecInput、measureSql、mappingReadFlags')
      }
      cached = mod
      return mod
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error))
    }
  }
  throw new Error(`找不到 datasource${errors.length ? `（${errors.join('；')}）` : ''}`)
}
