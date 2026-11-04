/**
 * Fetch errors in words and with a next step (docs/foundation-plan.md F1.3, F4.1). The host and the tools throw
 * Chinese messages; this table is the one place that reads them into a code, a reason a user can act on, and the
 * action the page offers. The original message stays available as 技术细节, never as the main line.
 */

/** Codes of fetch errors. */
export type FetchErrorCode =
  | 'no-source' | 'connect' | 'mapping-file' | 'no-station-mapping' | 'no-mappings' | 'no-stations' | 'timeout' | 'query' | 'unknown'

/** What the page offers next: open 数据源, open 度量与映射, or try again. */
export type FetchAction = 'datasources' | 'mappings' | 'retry'

/** A classified error. */
export interface FetchError {
  readonly code: FetchErrorCode
  /** One Chinese sentence: what is wrong and where to fix it. */
  readonly reason: string
  readonly action: FetchAction
  /** The original message, for 技术细节. */
  readonly detail: string
}

interface Rule { readonly code: FetchErrorCode; readonly match: RegExp; readonly reason: string; readonly action: FetchAction }

/** In order: the first match wins, so the specific codes come before the generic ones. */
export const FETCH_ERRORS: readonly Rule[] = [
  { code: 'no-station-mapping', match: /缺少站点实体映射|没有站点映射/, reason: '主数据库还没有站点映射，不知道从哪张表读站点名单。先在“度量与映射”里建站点映射。', action: 'mappings' },
  { code: 'no-mappings', match: /没有任何度量映射|没有度量映射/, reason: '主数据库还没有度量映射，算不出任何考核项。先在“度量与映射”里建映射。', action: 'mappings' },
  { code: 'mapping-file', match: /找不到映射文件|映射文件不是合法的 JSON|映射文件没有 mappings/, reason: '映射文件读不了。到“数据源”检查这个连接的映射文件。', action: 'datasources' },
  { code: 'no-source', match: /还没有主数据库|没有设置 DSA_DATASOURCE|没有数据仓库根目录/, reason: '还没有可用的主数据库。先在“数据源”里接一个数据库并设为主数据库。', action: 'datasources' },
  { code: 'no-stations', match: /里没有 .*的站点/, reason: '数据源里没有这个城市这个月的站点。检查站点映射，或换一个方案版本。', action: 'mappings' },
  { code: 'timeout', match: /超时|timed? ?out|canceling statement/i, reason: '取数超时了，数据库这会儿可能比较慢。稍后重试。', action: 'retry' },
  { code: 'connect', match: /主数据库打不开|连接失败|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET|getaddrinfo|password authentication|connect/i, reason: '连不上主数据库。到“数据源”测试连接，检查地址、账号和网络。', action: 'datasources' },
  { code: 'query', match: /取数失败|syntax error|does not exist|no such (table|column)|不存在/i, reason: '按映射取数时查询出错，多半是某条映射的表或字段不对。到“度量与映射”试算检查。', action: 'mappings' },
]

const UNKNOWN_REASON = '出错了，没能完成这次计算。可以重试；反复出现时把技术细节发给维护的人。'

/**
 * Read an error into a code, a reason and an action.
 * @param error - an Error, a message, or anything thrown.
 * @returns the classified error; unknown messages give 出错了 with 重试.
 */
export function classifyFetchError(error: unknown): FetchError {
  const detail = (error instanceof Error ? error.message : typeof error === 'string' ? error : String(error ?? '')).trim()
  const rule = FETCH_ERRORS.find(r => r.match.test(detail))
  return rule ? { code: rule.code, reason: rule.reason, action: rule.action, detail } : { code: 'unknown', reason: UNKNOWN_REASON, action: 'retry', detail }
}

/** Button text of each action. */
export const FETCH_ACTION_LABEL: Readonly<Record<FetchAction, string>> = {
  datasources: '去数据源',
  mappings: '去度量与映射',
  retry: '重试',
}
