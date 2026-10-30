// A number quoted from the scheme: a field of a library object (`{ lib: "grade_monthly", path: "lines[0].targetLine" }`),
// read from the library, never written by the model. An unknown object lists close names; a wrong path lists the
// object's numbers with their paths, so the model picks one instead of guessing.
import type { LibraryDoc } from '@dsa/library-host/client'
import { nearest } from './near.ts'
import type { Got } from './sources.ts'

type Rec = Record<string, unknown>
const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

export interface LibObject { id: string; name: string; object: Rec }

const LISTS = ['measures', 'metrics', 'targets', 'scoringRules', 'gradeRules', 'payoutRules', 'overrides', 'entities'] as const

function objectsOf(doc: LibraryDoc): LibObject[] {
  const out: LibObject[] = []
  const add = (o: unknown) => {
    if (!isRecord(o) || typeof o.id !== 'string') return
    const name = [o.name, o.item].find((n): n is string => typeof n === 'string' && n !== '') ?? o.id
    out.push({ id: o.id, name, object: o })
  }
  const d = doc as unknown as Rec
  for (const list of LISTS) for (const o of Array.isArray(d[list]) ? d[list] as unknown[] : []) add(o)
  add(d.aggregation)
  return out
}

/** A library object by id, name or item name. */
export function libObject(doc: LibraryDoc, ref: unknown): Got<LibObject> {
  const want = typeof ref === 'string' ? ref.trim() : ''
  const all = objectsOf(doc)
  const hit = all.find(o => o.id === want) ?? all.find(o => o.name === want)
  if (hit) return { ok: true, value: hit }
  const near = nearest(want, [...all.map(o => o.id), ...all.map(o => o.name)])
  return { ok: false, error: `指标库里没有对象「${want}」${near.length ? `，是不是「${near.join('」或「')}」？` : ''}` }
}

/** `a.b[0].c` or `anchors[name=x].score` inside an object (`meta` is not part of the scheme). */
function at(object: unknown, path: string): unknown {
  let node: unknown = object
  for (const part of path.split('.').filter(Boolean)) {
    const m = /^([^[\]]+)((?:\[[^\]]+\])*)$/.exec(part)
    if (!m || !isRecord(node) || m[1] === 'meta') return undefined
    node = node[m[1]!]
    for (const sel of m[2]!.match(/\[[^\]]+\]/g) ?? []) {
      const inner = sel.slice(1, -1)
      if (/^\d+$/.test(inner)) { node = Array.isArray(node) ? node[Number(inner)] : undefined; continue }
      const eq = /^([^=]+)=(.+)$/.exec(inner)
      if (!eq || !Array.isArray(node)) return undefined
      const [, key, value] = eq as unknown as [string, string, string]
      node = node.find(item => isRecord(item) && (String(item[key]) === value || (isRecord(item.group) && String(item.group[key]) === value)))
    }
  }
  return node
}

/** Every number of the object with its path, the group or name of its array item noted. */
export function numberPaths(object: Rec, limit = 30): string[] {
  const out: string[] = []
  const walk = (node: unknown, path: string, note: string) => {
    if (out.length >= limit) return
    if (typeof node === 'number' && Number.isFinite(node)) { out.push(`${path} = ${node}${note ? `（${note}）` : ''}`); return }
    if (Array.isArray(node)) {
      node.forEach((item, i) => {
        const label = isRecord(item)
          ? (isRecord(item.group) ? Object.entries(item.group).map(([k, v]) => `${k} ${String(v)}`).join('、') : [item.name, item.id, item.label].find(x => typeof x === 'string') as string | undefined) ?? ''
          : ''
        walk(item, `${path}[${i}]`, label || note)
      })
      return
    }
    if (isRecord(node)) for (const [key, value] of Object.entries(node)) if (key !== 'meta') walk(value, path ? `${path}.${key}` : key, note)
  }
  walk(object, '', '')
  return out
}

/** The number at `path` of a library object. */
export function libNumber(doc: LibraryDoc, ref: unknown, path: unknown): Got<{ object: LibObject; value: number; path: string }> {
  const found = libObject(doc, ref)
  if (!found.ok) return found
  const p = typeof path === 'string' ? path.trim() : ''
  const value = p ? at(found.value.object, p) : undefined
  if (typeof value === 'number' && Number.isFinite(value)) return { ok: true, value: { object: found.value, value, path: p } }
  const paths = numberPaths(found.value.object)
  return { ok: false, error: `${found.value.id}（${found.value.name}）${p ? `的「${p}」不是一个数` : '缺少 path'}。${paths.length ? `这个对象里的数：${paths.join('；')}` : '这个对象里没有数'}` }
}

/**
 * Where the library holds this number: `{lib: id, path}` of up to `limit` fields equal to it (a percent written
 * as 10% also matches 0.1), so a refused figure the scheme states can be quoted at once.
 */
export function libSlotsFor(doc: LibraryDoc, text: string, limit = 3): string[] {
  const m = /^(-?\d+(?:\.\d+)?)(%?)$/.exec(text.trim())
  if (!m) return []
  const n = Number(m[1])
  const wanted = m[2] ? [n / 100, n] : [n]
  const out: string[] = []
  for (const o of objectsOf(doc)) {
    for (const line of numberPaths(o.object, 200)) {
      const hit = /^(.+) = (-?[\d.e+-]+)(?:（|$)/.exec(line)
      if (!hit || !wanted.some(w => Math.abs(Number(hit[2]) - w) < 1e-9)) continue
      out.push(`{lib: "${o.id}", path: "${hit[1]}"}（${o.name}）`)
      if (out.length >= limit) return out
    }
  }
  return out
}
