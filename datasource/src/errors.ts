export type DataSourceErrorCode = 'readonly' | 'timeout' | 'syntax' | 'unknown-table' | 'missing-param' | 'driver' | 'closed'

/** Failure of a read-only data source call. `code` is stable; `message` is Chinese. */
export class DataSourceError extends Error {
  code: DataSourceErrorCode
  constructor(code: DataSourceErrorCode, message: string) {
    super(message)
    this.name = 'DataSourceError'
    this.code = code
  }
}

export function asErrorCode(code: unknown): DataSourceErrorCode {
  if (code === 'readonly' || code === 'timeout' || code === 'syntax' || code === 'unknown-table' || code === 'missing-param' || code === 'driver' || code === 'closed') return code
  return 'driver'
}
