import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { DataSourceError } from './errors.ts'
import type { DataSourceConfig } from './types.ts'

function asConfig(value: unknown, source: string): DataSourceConfig {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DataSourceError('driver', `数据源配置格式错误：${source}`)
  }
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || record.id.trim() === '') throw new DataSourceError('driver', '数据源配置缺少 id')
  if (record.driver !== 'sqlite' && record.driver !== 'postgres') throw new DataSourceError('driver', '数据源配置的 driver 必须是 sqlite 或 postgres')
  const config: DataSourceConfig = { id: record.id, driver: record.driver }
  if (record.path !== undefined) {
    if (typeof record.path !== 'string') throw new DataSourceError('driver', '数据源配置的 path 必须是字符串')
    config.path = record.path
  }
  if (record.label !== undefined) {
    if (typeof record.label !== 'string') throw new DataSourceError('driver', '数据源配置的 label 必须是字符串')
    config.label = record.label
  }
  if (record.timeoutMs !== undefined) {
    if (typeof record.timeoutMs !== 'number' || !Number.isFinite(record.timeoutMs)) throw new DataSourceError('driver', '数据源配置的 timeoutMs 必须是数字')
    config.timeoutMs = record.timeoutMs
  }
  if (record.maxRows !== undefined) {
    if (typeof record.maxRows !== 'number' || !Number.isFinite(record.maxRows)) throw new DataSourceError('driver', '数据源配置的 maxRows 必须是数字')
    config.maxRows = record.maxRows
  }
  if (record.host !== undefined) {
    if (typeof record.host !== 'string') throw new DataSourceError('driver', '数据源配置的 host 必须是字符串')
    config.host = record.host
  }
  if (record.port !== undefined) {
    if (typeof record.port !== 'number' || !Number.isFinite(record.port)) throw new DataSourceError('driver', '数据源配置的 port 必须是数字')
    config.port = record.port
  }
  if (record.database !== undefined) {
    if (typeof record.database !== 'string') throw new DataSourceError('driver', '数据源配置的 database 必须是字符串')
    config.database = record.database
  }
  if (record.user !== undefined) {
    if (typeof record.user !== 'string') throw new DataSourceError('driver', '数据源配置的 user 必须是字符串')
    config.user = record.user
  }
  if (record.password !== undefined) {
    if (typeof record.password !== 'string') throw new DataSourceError('driver', '数据源配置的 password 必须是字符串')
    config.password = record.password
  }
  if (record.schema !== undefined) {
    if (typeof record.schema !== 'string') throw new DataSourceError('driver', '数据源配置的 schema 必须是字符串')
    config.schema = record.schema
  }
  if (record.ssl !== undefined) {
    if (record.ssl !== 'disable' && record.ssl !== 'require' && record.ssl !== 'verify-full') {
      throw new DataSourceError('driver', '数据源配置的 ssl 必须是 disable、require 或 verify-full')
    }
    config.ssl = record.ssl
  }
  return config
}

function parseJson(text: string, source: string): DataSourceConfig {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new DataSourceError('driver', `数据源配置不是合法的 JSON：${source}（${detail}）`)
  }
  return asConfig(value, source)
}

/**
 * `DSA_DATASOURCE` may be a JSON object, a path to a JSON file, or `sqlite:<path>`.
 * Unset or blank returns null. A set but unreadable value raises `driver`.
 */
export function loadDataSourceConfig(env: Record<string, string | undefined> = process.env): DataSourceConfig | null {
  const raw = env.DSA_DATASOURCE
  if (raw === undefined || raw.trim() === '') return null
  const text = raw.trim()
  if (text.startsWith('sqlite:')) {
    const filePath = text.slice('sqlite:'.length)
    if (filePath === '') throw new DataSourceError('driver', 'sqlite: 简写缺少文件路径')
    return { id: 'ds-sqlite', driver: 'sqlite', path: filePath, label: basename(filePath) }
  }
  if (text.startsWith('{')) return parseJson(text, 'DSA_DATASOURCE')
  let body: string
  try {
    body = readFileSync(text, 'utf8')
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new DataSourceError('driver', `无法读取数据源配置文件：${text}（${detail}）`)
  }
  return parseJson(body, text)
}
