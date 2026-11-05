// Shape check of a spec section (part of C4): required fields, allowed values and unknown keys, so the model
// learns the format from the errors. Format only (docs/assessment-spec.md sections 2–9); no assessment content.

import type { SpecCheckError } from './types.ts'

type Field = { req?: boolean; type: 'string' | 'number' | 'boolean' | 'array' | 'object' | 'any'; oneOf?: readonly string[] }
type Shape = Record<string, Field>

const META: Field = { req: true, type: 'object' }
const S = (req = false, oneOf?: readonly string[]): Field => ({ req, type: 'string', ...(oneOf ? { oneOf } : {}) })

const SHAPES: Record<string, Shape> = {
  outlineItem: { name: S(true), label: S(), weight: { type: 'number' }, scoreRange: { type: 'array' }, method: S(true), source: { req: true, type: 'array' } },
  entity: { id: S(true), name: S(true), attributes: { req: true, type: 'array' }, include: S(), excludeReason: S(), meta: META },
  attribute: { id: S(true), type: S(false, ['text', 'number', 'date']), values: { type: 'array' }, default: S(), meta: META },
  measure: {
    id: S(true), name: S(true), unit: S(true), definition: S(true), grain: S(true, ['month', 'day']),
    monthly: S(false, ['sum', 'avg', 'last', 'none']), window: { type: 'object' }, previous: { type: 'boolean' }, meta: META,
  },
  param: { id: S(true), name: S(true), origin: S(true, ['scheme', 'issued', 'pending']), value: { type: 'any' }, per: S(false, ['entity', 'all']), issuer: S(), note: S(), meta: META },
  fact: { id: S(true), name: S(), grain: S(true, ['month', 'day', 'all']), type: S(true, ['text', 'number', 'boolean', 'date']), values: { type: 'array' }, origin: S(true, ['data', 'manual']), meta: META },
  scale: { id: S(true), values: { req: true, type: 'array' }, meta: { type: 'object' } },
  node: { id: S(true), name: S(true), over: S(true, ['entity', 'day', 'all']), expr: S(true), unit: S(), label: S(), meta: META },
  roles: { total: S(true), grade: S(), scale: S(), money: { type: 'array' }, items: { req: true, type: 'array' }, lines: { type: 'array' }, groupBy: S(), basis: S() },
  roleItem: { score: S(true), weight: S(), metric: S(), label: S(true), max: { type: 'number' } },
  testCase: { id: S(true), node: S(true), inputs: { type: 'object' }, entities: { type: 'array' }, entity: S(), expected: { req: true, type: 'any' }, tolerance: { type: 'number' }, note: S(), meta: META },
  notInvolved: { source: S(true), reason: S(true) },
  issue: { id: { req: true, type: 'any' }, kind: S(), severity: S(false, ['error', 'warning']), location: S(), problem: S(true), refs: { type: 'array' }, status: S(), resolution: { type: 'any' }, original: { type: 'any' }, draft: { type: 'any' }, suggestion: { type: 'any' }, source: { type: 'any' } },
  meta: { source: { req: true, type: 'array' }, confidence: { req: true, type: 'number' }, status: S(true, ['pending', 'confirmed']), decisions: { type: 'array' } },
}

const typeOf = (v: unknown): string => Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v
const TYPE_ZH: Record<string, string> = { string: '文字', number: '数字', boolean: 'true/false', array: '数组', object: '对象' }

function shapeErrors(value: unknown, shapeName: string, path: string, out: SpecCheckError[]): void {
  const shape = SHAPES[shapeName]!
  const allowed = Object.keys(shape).join('、')
  if (typeOf(value) !== 'object') {
    out.push({ check: 'C4', path, message: `这里应是一个对象，实际是${TYPE_ZH[typeOf(value)] ?? typeOf(value)}`, hint: `写成对象，字段：${allowed}（用 guide 看这一节的格式）` })
    return
  }
  const row = value as Record<string, unknown>
  for (const key of Object.keys(row)) {
    if (!(key in shape)) out.push({ check: 'C4', path: `${path}.${key}`, message: `不认识的字段「${key}」`, hint: `这里只能有：${allowed}` })
  }
  for (const [key, field] of Object.entries(shape)) {
    const v = row[key]
    if (v === undefined || v === null || v === '') {
      if (field.req && !(key === 'expected' && key in row)) out.push({ check: 'C4', path: `${path}.${key}`, message: `缺少「${key}」`, hint: `补上 ${key}（用 guide 看这一节的格式）` })
      continue
    }
    if (field.type !== 'any' && typeOf(v) !== field.type) {
      out.push({ check: 'C4', path: `${path}.${key}`, message: `「${key}」应是${TYPE_ZH[field.type]}，实际是${TYPE_ZH[typeOf(v)] ?? typeOf(v)}`, hint: key === 'source' ? '原文地址写成数组，如 ["b22r4c4"]' : `改成${TYPE_ZH[field.type]}` })
      continue
    }
    if (field.oneOf && !field.oneOf.includes(v as string)) out.push({ check: 'C4', path: `${path}.${key}`, message: `「${key}」不能是「${String(v)}」`, hint: `只能是：${field.oneOf.join('、')}` })
  }
  if (shapeName !== 'meta' && 'meta' in shape && typeOf(row.meta) === 'object') shapeErrors(row.meta, 'meta', `${path}.meta`, out)
}

function each(list: unknown, shapeName: string, path: string, out: SpecCheckError[]): void {
  if (list === undefined) return
  if (!Array.isArray(list)) { out.push({ check: 'C4', path, message: '这里应是数组', hint: '写成数组，每条一个对象' }); return }
  list.forEach((row, i) => shapeErrors(row, shapeName, `${path}[${i}]`, out))
}

/** Shape errors of the given sections (all when sections is null). */
export function shapeCheck(spec: Record<string, unknown>, sections: Set<string> | null): SpecCheckError[] {
  const out: SpecCheckError[] = []
  const want = (name: string) => sections === null || sections.has(name)
  const outline = spec.outline as Record<string, unknown> | undefined
  if (want('outline') && outline) each(outline.items, 'outlineItem', 'outline.items', out)
  if (want('entity') && spec.entity !== undefined) {
    shapeErrors(spec.entity, 'entity', 'entity', out)
    each((spec.entity as Record<string, unknown>)?.attributes, 'attribute', 'entity.attributes', out)
  }
  if (want('inputs') && spec.inputs !== undefined) {
    const inputs = spec.inputs as Record<string, unknown>
    for (const key of Object.keys(inputs ?? {})) if (!['measures', 'params', 'facts'].includes(key)) out.push({ check: 'C4', path: `inputs.${key}`, message: `不认识的字段「${key}」`, hint: 'inputs 只有 measures、params、facts 三个数组' })
    each(inputs?.measures, 'measure', 'inputs.measures', out)
    each(inputs?.params, 'param', 'inputs.params', out)
    each(inputs?.facts, 'fact', 'inputs.facts', out)
    ;((inputs?.params as Array<Record<string, unknown>> | undefined) ?? []).forEach((p, i) => {
      if (p?.origin === 'scheme' && p.value === undefined) out.push({ check: 'C4', path: `inputs.params[${i}].value`, message: '原文常量参数缺少 value', hint: 'origin 为 scheme 时写 value；外部下发写 issued，尚未给出写 pending' })
      if ((p?.origin === 'issued' || p?.origin === 'pending') && p.value !== undefined) out.push({ check: 'C4', path: `inputs.params[${i}].value`, message: `${p.origin === 'issued' ? '外部下发' : '待通知'}的参数不能写 value`, hint: '删掉 value：它的值由取数层按对象读入（issued）或尚未给出（pending），写 0 会被当成真实的值' })
    })
  }
  if (want('scales')) each(spec.scales, 'scale', 'scales', out)
  if (want('nodes')) each(spec.nodes, 'node', 'nodes', out)
  if (want('roles') && spec.roles !== undefined) {
    shapeErrors(spec.roles, 'roles', 'roles', out)
    each((spec.roles as Record<string, unknown>)?.items, 'roleItem', 'roles.items', out)
  }
  if (want('testCases')) {
    each(spec.testCases, 'testCase', 'testCases', out)
    ;((spec.testCases as Array<Record<string, unknown>> | undefined) ?? []).forEach((t, i) => {
      if (t && typeof t === 'object' && t.inputs === undefined && t.entities === undefined) out.push({ check: 'C4', path: `testCases[${i}]`, message: '用例没有 inputs 也没有 entities', hint: '写 inputs（被测节点直接读的名字和值），组内函数的用例写 entities' })
    })
  }
  if (want('notInvolved')) each(spec.notInvolved, 'notInvolved', 'notInvolved', out)
  if (want('validationIssues')) each(spec.validationIssues, 'issue', 'validationIssues', out)
  return out
}
