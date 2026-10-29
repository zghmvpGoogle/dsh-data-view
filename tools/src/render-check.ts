// `render` post-check: a conclusion that rests on objects with provisional (assistant-decided) decisions has to
// list those decision keys under its assumptions. Pure function of the library store, the render input and its
// output, so the `tools/post-execute` hook in index.ts stays a few lines and tests call this directly.
import type { LibraryStore } from '@dsa/library-host/store'
import type { LibraryIndexEntry, ObjectKind } from '@dsa/library-host/client'
import { nameOf } from './handlers.ts'

/** An object the conclusion mentions and the provisional decisions it relies on. */
export interface ReferencedObject {
  versionId: string
  city: string
  kind: ObjectKind
  id: string
  name: string
  decisionKeys: string[]
}

/** Outcome of the check. */
export interface RenderCheck {
  ok: boolean
  referenced: ReferencedObject[]
  /** Provisional decision keys of every referenced object. */
  requiredKeys: string[]
  /** Keys found in the assumptions. */
  listedKeys: string[]
  missing: string[]
  /** What to tell the model when the check fails. */
  feedback?: string
}

/** Names shorter than this are not matched as text: they would hit incidental words. */
const MIN_NAME = 3

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : [])

/** Component fields that name library objects explicitly. */
const REFERENCE_FIELDS = ['metric', 'metrics', 'rule', 'rules', 'object', 'objects', 'measure', 'measures'] as const

/** Text of the conclusion and the objects the render input points at, from the model's input and the tool's output. */
function conclusionTexts(input: unknown, output: unknown): string[] {
  const texts: string[] = []
  const components = isRecord(input) && Array.isArray(input.components) ? input.components.filter(isRecord) : []
  for (const c of components) {
    if (c.type === 'conclusion') texts.push(...strings(c.text), ...strings(c.title))
    for (const field of REFERENCE_FIELDS) texts.push(...strings(c[field]))
  }
  const meta = isRecord(output) && isRecord(output.meta) ? output.meta : undefined
  const conclusion = meta && isRecord(meta.conclusion) ? meta.conclusion : undefined
  if (conclusion) texts.push(...strings(conclusion.text))
  // The rendered evidence names what the conclusion rests on.
  for (const e of meta && Array.isArray(meta.evidence) ? meta.evidence.filter(isRecord) : []) {
    texts.push(...strings(e.title))
    if (isRecord(e.root)) texts.push(...strings(e.root.label))
  }
  return texts
}

/** Assumption texts the rendered reply carries: the output's assumptions and any `assumptions` component of the input. */
function assumptionTexts(input: unknown, output: unknown): string[] {
  const texts: string[] = []
  const meta = isRecord(output) && isRecord(output.meta) ? output.meta : undefined
  for (const a of meta && Array.isArray(meta.assumptions) ? meta.assumptions : []) texts.push(...(isRecord(a) ? strings(a.text) : strings(a)))
  const model = isRecord(output) && isRecord(output.model) ? output.model : undefined
  for (const a of model && Array.isArray(model.assumptions) ? model.assumptions : []) texts.push(...(isRecord(a) ? strings(a.text) : strings(a)))
  const components = isRecord(input) && Array.isArray(input.components) ? input.components.filter(isRecord) : []
  for (const c of components) {
    if (c.type !== 'assumptions') continue
    for (const item of Array.isArray(c.items) ? c.items : []) texts.push(...(isRecord(item) ? strings(item.text) : strings(item)))
    texts.push(...strings(c.text))
  }
  return texts
}

/** Library versions the reply is about: the scheme named in its meta, else every version. */
function versionsFor(store: LibraryStore, output: unknown): LibraryIndexEntry[] {
  const all = store.index()
  const meta = isRecord(output) && isRecord(output.meta) ? output.meta : undefined
  const scheme = meta && typeof meta.scheme === 'string' ? meta.scheme : ''
  const named = scheme ? all.filter(e => scheme.includes(e.label) || scheme === e.versionId) : []
  return named.length ? named : all
}

/** Whether `text` mentions the object by name, alias, or by its id as a whole token. */
function mentions(text: string, object: { id: string; names: string[] }): boolean {
  if (new RegExp(`(?<![\\w])${object.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`).test(text)) return true
  return object.names.some(n => n.length >= MIN_NAME && text.includes(n))
}

/**
 * Check a settled `render` call.
 * @param store - library store; decision keys come from the objects' resolved issues.
 * @param input - the model's `render` arguments.
 * @param output - the tool's value (`{ model, meta }`).
 * @returns `ok` when every provisional decision the conclusion rests on is listed under the assumptions.
 */
export function checkRenderAssumptions(store: LibraryStore, input: unknown, output: unknown): RenderCheck {
  const text = conclusionTexts(input, output).join('\n')
  const referenced: ReferencedObject[] = []
  if (text) {
    for (const entry of versionsFor(store, output)) {
      const doc = store.doc(entry.versionId)
      if (!doc) continue
      for (const { kind, object } of store.objects(doc)) {
        if (kind === 'testCase' || !object?.id) continue
        const names = [object.name, object.item, ...(object.aliases ?? [])].filter((n): n is string => typeof n === 'string')
        if (!mentions(text, { id: object.id, names })) continue
        const view = store.view(entry.versionId, doc, kind, object)
        const pending = view.provisional ? store.pendingKeys(entry.period, view.decisionKeys) : []
        if (!pending.length) continue
        referenced.push({ versionId: entry.versionId, city: entry.scope.values.join('、'), kind, id: object.id, name: nameOf(object), decisionKeys: pending })
      }
    }
  }
  const requiredKeys = [...new Set(referenced.flatMap(r => r.decisionKeys))]
  const assumptions = assumptionTexts(input, output).join('\n')
  const listedKeys = requiredKeys.filter(k => assumptions.includes(k))
  const missing = requiredKeys.filter(k => !listedKeys.includes(k))
  if (!missing.length) return { ok: true, referenced, requiredKeys, listedKeys, missing }
  const byKey = missing.map(k => {
    const names = [...new Set(referenced.filter(r => r.decisionKeys.includes(k)).map(r => r.name))]
    return `- ${k}（涉及：${names.join('、')}）`
  })
  return {
    ok: false, referenced, requiredKeys, listedKeys, missing,
    feedback: [
      '结论用到了带暂定口径的对象，但“假设与口径”里没有列出对应的代确认决策，回复被打回。',
      '这些决策是助手代为确认的，不是发布方的答复，读者需要知道结论建立在它们之上：',
      ...byKey,
      '请在 assumptions 里为每条决策写一项（写明决策 key 和它的口径，kind 用 premise，confirmed 填 false），然后重新调用 render。可以先用 decision_get 查这些决策的内容。',
    ].join('\n'),
  }
}

/**
 * The `tools/post-execute` decision for a settled call: a block with feedback for a `render` that fails the check,
 * `undefined` to accept anything else.
 */
export function renderPostDecision(
  store: LibraryStore,
  exec: { readonly name: string; readonly arguments: unknown },
  result: { readonly isError: boolean; readonly value?: unknown },
): { kind: 'block'; feedback: { type: 'text'; text: string }[] } | undefined {
  if (exec.name !== 'render' || result.isError) return undefined
  const check = checkRenderAssumptions(store, exec.arguments, result.value)
  return check.ok ? undefined : { kind: 'block', feedback: [{ type: 'text', text: check.feedback ?? '' }] }
}
