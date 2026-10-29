// Scheme parameters the engine reads from the library. A missing one stops the run with MissingParamError instead of
// falling back to a number written in the code: a built-in value would quietly settle a city whose scheme says
// something else. Plain numbers of the scheme text (days, rates) reach the library through the `parameters` of the
// decision table (scripts/library/apply-decisions-core.mjs), read from each city's own source blocks.

/** A parameter the engine needs is absent from the library object, or has the wrong type. */
export class MissingParamError extends Error {
  readonly object: string
  readonly path: string
  constructor(object: string, path: string, detail = '') {
    super(`指标库缺少方案参数 ${object}.${path}${detail ? `（${detail}）` : ''}：引擎不用内置默认值，需在决策表的 parameters 或库对象里补上`)
    this.name = 'MissingParamError'
    this.object = object
    this.path = path
  }
}

const at = (value: any, path: string): unknown => path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), value)

/**
 * The library object `object` (null or undefined: the rule itself is missing) at a dotted path, checked for type.
 * @throws MissingParamError when the object or the value is missing, or the value has another type.
 */
export function param(object: { id?: string } | null | undefined, id: string, path: string, type: 'number'): number
export function param(object: { id?: string } | null | undefined, id: string, path: string, type: 'string'): string
export function param<T extends object>(object: { id?: string } | null | undefined, id: string, path: string, type: 'object'): T
export function param(object: { id?: string } | null | undefined, id: string, path: string, type: 'number' | 'string' | 'object'): unknown {
  if (!object) throw new MissingParamError(id, path, '库里没有这条规则')
  const value = at(object, path)
  if (value === undefined || value === null) throw new MissingParamError(id, path)
  const ok = type === 'number' ? typeof value === 'number' && Number.isFinite(value)
    : type === 'string' ? typeof value === 'string' && value !== ''
      : typeof value === 'object'
  if (!ok) throw new MissingParamError(id, path, `需要${type === 'number' ? '数' : type === 'string' ? '文字' : '对象'}，库里是 ${JSON.stringify(value)}`)
  return value
}
