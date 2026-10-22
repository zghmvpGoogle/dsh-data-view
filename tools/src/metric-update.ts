// metric_update: aliases, notes and displayName only, written to the annotation file. Never touches library.json.
// 口径 fields are refused here as well as by @dsa/guards. Pure aside from the annotation store, so tests call it directly.
import type { AnnotationStore } from '@dsa/library-host/src/annotations.ts'
import type { LibraryStore } from '@dsa/library-host/store'
import type { AnnotationField, LibraryIndexEntry } from '@dsa/library-host/client'
import { city, nameOf, norm, notFound, step, str, type Args, type ToolOutcome } from './handlers.ts'

/** Shown on the card and in the model payload: this tool does not change the library or any calculation. */
export const ANNOTATION_NOTE = '只改注释，不改库，不影响计算'

const FIELD_LABEL: Record<AnnotationField, string> = { aliases: '别名', notes: '备注', displayName: '展示名' }

/** Names the guard already treats as non-口径, mapped to the three fields this tool stores. */
const FIELDS: Record<string, AnnotationField> = {
  aliases: 'aliases', alias: 'aliases', 别名: 'aliases',
  notes: 'notes', note: 'notes', remark: 'notes', comment: 'notes', comments: 'notes', 备注: 'notes', 注释: 'notes',
  displayname: 'displayName', 展示名: 'displayName', 显示名: 'displayName',
}

export interface UpdateActor { by: string; sessionId?: string }

/**
 * Who is writing. The dsh principal when the call context has one (`ctx.invocation`); otherwise `owner`.
 * `sessionId` is the agent id when the tool runs inside a conversation.
 */
export function actorFrom(
  ctx: { invocation?: { peer?: { principal?: { kind?: string } | undefined } | undefined } | undefined } | undefined,
  exec?: { agent?: { id?: unknown } },
): UpdateActor {
  const kind = ctx?.invocation?.peer?.principal?.kind
  const by = typeof kind === 'string' && kind.trim() ? kind.trim() : 'owner'
  const id = exec?.agent?.id
  const sessionId = id === undefined || id === null || String(id) === '' ? undefined : String(id)
  return sessionId ? { by, sessionId } : { by }
}

const fail = (message: string): ToolOutcome => notFound('metric_update', message, { updated: false })

function canonicalField(field: string): AnnotationField | null {
  const trimmed = field.trim()
  return FIELDS[trimmed] ?? FIELDS[trimmed.toLowerCase()] ?? null
}

const scopeRefusal = (field: string): string => [
  `metric_update 不能修改“${field}”。它只写别名（aliases）、备注（notes）和展示名（displayName），写进注释文件，不改库，不影响计算。`,
  '公式、定义、过滤条件、范围、目标、锚点、权重、方向等口径字段要走提案：先用 decision_get 查决策和影响对象，再用 decision_propose 提交修改，用户确认后由 decision_apply 应用。',
].join('\n')

type AliasOp = { mode: 'replace'; aliases: string[] } | { mode: 'patch'; add: string[]; remove: string[] }

function cleanAliasToken(token: string): string | null {
  const text = token.trim()
  return text ? text : null
}

/** `+别名` appends, `-别名` removes, a list or JSON array with neither replaces the annotation aliases. */
function parseAliases(value: unknown): AliasOp | { error: string } {
  if (Array.isArray(value)) {
    const aliases: string[] = []
    for (const item of value) {
      if (typeof item !== 'string') return { error: '别名必须是字符串' }
      const alias = cleanAliasToken(item)
      if (alias) aliases.push(alias)
    }
    return { mode: 'replace', aliases }
  }
  if (typeof value !== 'string') return { error: 'aliases 的 value 必须是字符串或 JSON 数组' }
  const text = value.trim()
  if (!text) return { error: 'aliases 的 value 是空的' }
  if (text.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(text)
      if (Array.isArray(parsed)) return parseAliases(parsed)
    } catch { /* a bracket that is not JSON is not an alias list */ }
  }
  const tokens = text.split(/[,，、;；]+/).map(part => part.trim()).filter(Boolean)
  if (!tokens.length) return { error: 'aliases 的 value 是空的' }
  if (!tokens.some(token => /^[+＋\-－−]/.test(token))) return { mode: 'replace', aliases: tokens }
  const add: string[] = []
  const remove: string[] = []
  for (const token of tokens) {
    const op = token[0]
    const body = cleanAliasToken(token.slice(1))
    if (!body) return { error: `别名操作“${token}”缺少名称` }
    if (op === '+' || op === '＋') add.push(body)
    else if (op === '-' || op === '－' || op === '−') remove.push(body)
    else add.push(token)
  }
  return { mode: 'patch', add, remove }
}

function libraryAliases(object: any): string[] {
  return Array.isArray(object?.aliases) ? object.aliases.filter((alias: unknown): alias is string => typeof alias === 'string') : []
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i])
}

interface Located { entry: LibraryIndexEntry; object: any; kind: string }

/** `城市/名称` or `城市:名称` when that city is in the index; otherwise the whole string is the name. */
function splitTarget(store: LibraryStore, raw: string): { city?: string; name: string } {
  for (const sep of ['/', '／', ':', '：']) {
    const idx = raw.indexOf(sep)
    if (idx <= 0) continue
    if ((sep === ':' || sep === '：') && raw.split(/[:：]/).length > 2) continue
    const cityName = raw.slice(0, idx).trim()
    const name = raw.slice(idx + sep.length).trim()
    if (!cityName || !name) continue
    if (store.index().some(entry => entry.scope.values.includes(cityName))) return { city: cityName, name }
  }
  return { name: raw }
}

function labelsOf(object: any, ann: { aliases?: readonly string[]; displayName?: string } | undefined): string[] {
  const out: string[] = []
  for (const item of [object?.id, object?.name, object?.item, ann?.displayName]) if (typeof item === 'string' && item.trim()) out.push(item)
  for (const alias of [...libraryAliases(object), ...(ann?.aliases ?? [])]) if (alias.trim()) out.push(alias)
  return out
}

function locate(store: LibraryStore, args: Args, target: string): Located | { error: string } {
  const versionId = str(args.versionId)
  const cityArg = str(args.city)
  const split = !versionId && !cityArg ? splitTarget(store, target) : { name: target }
  const cityName = cityArg || split.city
  const name = split.name
  const versions = versionId
    ? [store.resolveVersion(versionId)].filter(entry => entry !== null)
    : store.index().filter(entry => !cityName || entry.scope.values.includes(cityName))
  if (versionId && !versions.length) return { error: `没有指标库版本 ${versionId}` }
  if (!versions.length) return { error: cityName ? `没有城市“${cityName}”的指标库版本` : '没有指标库版本' }
  const q = norm(name)
  const hits: Located[] = []
  for (const entry of versions) {
    const doc = store.doc(entry.versionId)
    if (!doc) continue
    const ann = store.annotations(entry.versionId)
    for (const item of store.objects(doc)) {
      const object = item.object
      if (!object?.id) continue
      if (labelsOf(object, ann?.objects[object.id]).some(label => norm(label) === q)) hits.push({ entry, object, kind: item.kind })
    }
  }
  // An id wins. Otherwise a metric or measure wins over a rule that reuses the same item name, same as metric_get.
  // Pass the object id to annotate the rule.
  const ids = hits.filter(hit => norm(hit.object.id) === q)
  const primary = hits.filter(hit => hit.kind === 'metric' || hit.kind === 'measure')
  const chosen = ids.length ? ids : primary.length ? primary : hits
  const first = chosen[0]
  if (!first) return { error: `库中没有“${target}”` }
  if (chosen.length > 1) {
    const lines = chosen.slice(0, 8).map(hit => `${city(hit.entry)} · ${nameOf(hit.object)}（${hit.object.id}）`)
    return { error: `“${name}”对应多个对象，名称必须唯一。请用 city 或 versionId 指定方案版本，或把 target 写成“城市/名称”：\n${lines.join('\n')}${chosen.length > 8 ? `\n…另有 ${chosen.length - 8} 个` : ''}` }
  }
  return first
}

function applyAliasOp(lib: readonly string[], current: readonly string[], op: AliasOp): { aliases: string[] } | { error: string } {
  const has = (list: readonly string[], alias: string) => list.some(item => norm(item) === norm(alias))
  if (op.mode === 'patch') {
    let next = [...current]
    for (const alias of op.remove) {
      if (!has(next, alias)) {
        if (has(lib, alias)) return { error: `别名“${alias}”写在指标库里，metric_update 不能删。库只经决策改变：decision_get → decision_propose → decision_apply。` }
        return { error: `注释里没有别名“${alias}”` }
      }
      next = next.filter(item => norm(item) !== norm(alias))
    }
    for (const alias of op.add) if (!has(next, alias) && !has(lib, alias)) next.push(alias.trim())
    return { aliases: next }
  }
  const next: string[] = []
  for (const alias of op.aliases) {
    const text = alias.trim()
    if (text && !next.some(item => norm(item) === norm(text))) next.push(text)
  }
  return { aliases: next }
}

const show = (value: string | string[] | null | undefined): string => {
  if (Array.isArray(value)) return value.length ? value.join('、') : '（空）'
  return value && value.trim() ? value : '（空）'
}

/**
 * Update aliases, notes or displayName of one object. Writes the annotation file only.
 * @param actor - principal and optional session; tests pass this, the plugin uses {@link actorFrom}.
 */
export function metricUpdate(store: LibraryStore, annotations: AnnotationStore, args: Args, actor: UpdateActor): ToolOutcome {
  const fieldText = str(args.field)
  if (!fieldText) return fail('缺少 field')
  const field = canonicalField(fieldText)
  if (!field) return fail(scopeRefusal(fieldText))
  const reason = str(args.reason)
  if (!reason) return fail('必须填写 reason（为什么改）')
  const target = str(args.target)
  if (!target) return fail('缺少 target')
  if (!Object.prototype.hasOwnProperty.call(args, 'value') || args.value === undefined || args.value === null) return fail('缺少 value')
  const located = locate(store, args, target)
  if ('error' in located) return fail(located.error)
  const { entry, object } = located
  if (entry.state === 'archived') return fail('归档版本只读，不能写注释')
  const current = annotations.read(entry.versionId)?.objects[object.id]
  const annotationAliases = current?.aliases ?? []
  let nextAliases = annotationAliases
  let text: string | null = null
  if (field === 'aliases') {
    const parsed = parseAliases(args.value)
    if ('error' in parsed) return fail(parsed.error)
    const applied = applyAliasOp(libraryAliases(object), annotationAliases, parsed)
    if ('error' in applied) return fail(applied.error)
    nextAliases = applied.aliases
    if (sameList(nextAliases, annotationAliases)) {
      return unchanged(entry, object, field, '别名没有变化')
    }
  } else {
    if (typeof args.value !== 'string') return fail(`${FIELD_LABEL[field]}的 value 必须是字符串`)
    text = args.value.trim()
    const previous = field === 'notes' ? (current?.notes ?? '') : (current?.displayName ?? '')
    if (text === previous) return unchanged(entry, object, field, `${FIELD_LABEL[field]}没有变化`)
  }
  try {
    const saved = annotations.write(entry.versionId, object.id, {
      field, reason, value: field === 'aliases' ? nextAliases : text,
      ...(actor.sessionId ? { sessionId: actor.sessionId } : {}),
    }, actor.by)
    const last = saved.history.at(-1)
    const view = store.object(entry.versionId, object.id)
    return {
      value: {
        found: true, updated: true, note: ANNOTATION_NOTE,
        versionId: entry.versionId, city: city(entry), id: object.id, name: nameOf(object),
        field, before: last?.before ?? null, after: last?.after ?? null, reason, by: actor.by,
        ...(actor.sessionId ? { sessionId: actor.sessionId } : {}),
        aliases: [...libraryAliases(object), ...(saved.aliases ?? [])].filter((alias, i, list) => list.findIndex(item => norm(item) === norm(alias)) === i),
        annotationAliases: saved.aliases ?? [],
        notes: saved.notes ?? null,
        displayName: saved.displayName ?? null,
        file: `annotations/${entry.dir}.json`,
        provisional: view?.provisional ?? false,
        decisionKeys: view?.decisionKeys ?? [],
      },
      meta: step('metric_update', `${nameOf(object)} · ${FIELD_LABEL[field]} · ${ANNOTATION_NOTE}`, 'ok', [
        { label: '说明', value: ANNOTATION_NOTE },
        { label: '方案版本', value: entry.label },
        { label: '字段', value: FIELD_LABEL[field] },
        { label: '修改前', value: show(last?.before) },
        { label: '修改后', value: show(last?.after) },
        { label: '原因', value: reason },
        { label: '操作者', value: actor.by },
      ]),
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
}

function unchanged(entry: LibraryIndexEntry, object: any, field: AnnotationField, why: string): ToolOutcome {
  return {
    value: {
      found: true, updated: false, note: ANNOTATION_NOTE, message: why,
      versionId: entry.versionId, city: city(entry), id: object.id, name: nameOf(object), field,
    },
    meta: step('metric_update', `${nameOf(object)} · ${why} · ${ANNOTATION_NOTE}`, 'ok', [
      { label: '说明', value: ANNOTATION_NOTE },
      { label: '结果', value: why },
    ]),
  }
}
