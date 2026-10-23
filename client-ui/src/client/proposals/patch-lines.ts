/** Patch ops and dry-run field changes as “对象 · 字段 · 原值 → 新值”, never JSON. */
import { describeValue, fieldLabel, objectLabel } from '../library/changes/fields.ts'
import type { PatchDiffRow } from './patch-diff.ts'

/** One readable change. */
export interface ChangeLine {
  key: string
  objectName: string
  objectId: string
  /** Show the raw id beside a generic name (对象 / 目标值). */
  showId: boolean
  field: string
  before: string
  after: string
  /** The raw field path (`formula.ast`), so the card can tell readable fields from structural ones. */
  path?: string | undefined
  /** City of a multi-city dry run, and the object name without it, so the card can merge cities. */
  city?: string | undefined
  baseName?: string | undefined
}

type NameOf = (id: string) => string

const asName = (nameOf: NameOf) => (id: string): string | undefined => {
  const named = nameOf(id)
  return named && named !== id ? named : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAst(value: unknown): boolean {
  return isRecord(value) && typeof value.op === 'string' && Array.isArray(value.args)
}

function isCopyRef(value: unknown): boolean {
  if (!isRecord(value)) return false
  const keys = Object.keys(value)
  return keys.length <= 2 && typeof value.target === 'string' && typeof value.path === 'string'
}

interface Leaf { path: string; value: unknown }

function leaves(value: unknown, prefix: string): Leaf[] {
  if (!isRecord(value) || isAst(value) || isCopyRef(value)) return [{ path: prefix, value }]
  const entries = Object.entries(value).filter(([key]) => key !== 'meta')
  if (entries.length === 0 || entries.length > 8) return [{ path: prefix, value }]
  return entries.flatMap(([key, item]) => leaves(item, prefix ? `${prefix}.${key}` : key))
}

function align(base: string, before: unknown, after: unknown): { path: string; before: unknown; after: unknown }[] {
  const left = before === undefined ? [] : leaves(before, base)
  const right = after === undefined ? [] : leaves(after, base)
  if (left.length <= 1 && right.length <= 1) return [{ path: base, before, after }]
  const paths: string[] = []
  for (const leaf of [...left, ...right]) if (!paths.includes(leaf.path)) paths.push(leaf.path)
  const shown = paths.slice(0, 8)
  return shown.map(path => ({
    path,
    before: left.find(leaf => leaf.path === path)?.value,
    after: right.find(leaf => leaf.path === path)?.value,
  }))
}

function line(partial: Omit<ChangeLine, 'key' | 'showId'> & { key: string }): ChangeLine {
  return { ...partial, showId: partial.objectName === '对象' || partial.objectName === '目标值' }
}

/**
 * Readable rows for a patch diff.
 * @param diff - {@link patchDiff} output.
 * @param nameOf - object id → Chinese name.
 * @returns one row per field, objects expanded one level when the value is a record.
 */
export function changeLines(diff: readonly PatchDiffRow[], nameOf: NameOf = id => id): ChangeLine[] {
  const rows: ChangeLine[] = []
  let n = 0
  for (const row of diff) {
    if (row.op === 'addObject') {
      const raw = row.after
      const id = isRecord(raw) && raw.id !== undefined ? String(raw.id) : row.slot.replace(/^新增\s*/, '')
      const embedded = isRecord(raw) && typeof raw.name === 'string' ? raw.name : ''
      const named = /[\u4e00-\u9fff]/.test(embedded) ? embedded : objectLabel(id, asName(nameOf)).name
      rows.push(line({
        key: `add-${n++}`,
        objectName: named,
        objectId: id,
        field: '新建',
        before: '—',
        after: /[\u4e00-\u9fff]/.test(embedded) ? embedded : describeValue(raw, nameOf),
      }))
      continue
    }
    const dot = row.slot.indexOf('.')
    const objectId = dot < 0 ? row.slot : row.slot.slice(0, dot)
    const fieldPath = dot < 0 ? row.slot : row.slot.slice(dot + 1)
    const obj = objectLabel(objectId, asName(nameOf))
    if (row.op === 'copy') {
      const source = describeValue(row.after ?? row.before, nameOf)
      rows.push(line({
        key: `copy-${n++}`,
        objectName: obj.name,
        objectId: obj.id ?? objectId,
        field: fieldLabel(fieldPath).label,
        path: fieldPath,
        before: row.change === 'removed' ? describeValue(row.before, nameOf) : '—',
        after: row.change === 'removed' ? '—' : source,
      }))
      continue
    }
    for (const leaf of align(fieldPath, row.before, row.after)) {
      const before = row.change === 'added' || leaf.before === undefined ? '—' : describeValue(leaf.before, nameOf)
      const after = row.change === 'removed' || leaf.after === undefined ? '—' : describeValue(leaf.after, nameOf)
      rows.push(line({
        key: `op-${n++}`,
        objectName: obj.name,
        objectId: obj.id ?? objectId,
        field: fieldLabel(leaf.path || fieldPath).label,
        path: leaf.path || fieldPath,
        before,
        after,
      }))
    }
  }
  return rows
}

/** One city's dry-run field changes, same shape as {@link changeLines}. */
export function linesFromCities(
  cities: readonly { city: string; objects: readonly { id: string; name: string; fields: readonly { field: string; before: unknown; after: unknown }[] }[] }[],
  nameOf: NameOf = id => id,
): ChangeLine[] {
  const multi = cities.length > 1
  const rows: ChangeLine[] = []
  let n = 0
  for (const city of cities) {
    for (const obj of city.objects) {
      const named = objectLabel(obj.id, id => {
        if (obj.name && obj.name !== id && /[\u4e00-\u9fff]/.test(obj.name)) return obj.name
        return asName(nameOf)(id)
      })
      const objectName = multi ? `${city.city} · ${named.name}` : named.name
      for (const field of obj.fields) {
        rows.push(line({
          key: `city-${n++}`,
          objectName,
          objectId: obj.id,
          field: fieldLabel(field.field).label,
          path: field.field,
          ...(multi ? { city: city.city, baseName: named.name } : {}),
          before: describeValue(field.before, nameOf),
          after: describeValue(field.after, nameOf),
        }))
      }
    }
  }
  return rows
}
