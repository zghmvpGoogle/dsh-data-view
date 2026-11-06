/**
 * Read-only data source: a SQLite file, or PostgreSQL (password stays in memory).
 * SQLite queries run on a worker thread so a timeout can abandon the connection.
 * PostgreSQL connects on the first query and cancels with statement_timeout.
 * @module @dsa/datasource
 */
export { DataSourceError } from './errors.ts'
export { bindPlaceholders, checkReadOnly } from './sql.ts'
export { loadDataSourceConfig, openDataSource } from './source.ts'
export { buildCityInput, measureSql, mergeCityBuilds, windowFor } from './loader.ts'
export type { BuildOptions, BuildReport, MappingRow } from './loader.ts'
export { buildSpecInput, checkBindings, mappingReadFlags } from './spec-input.ts'
export type {
  SpecAttributeBinding,
  SpecBindingEntry,
  SpecBindings,
  SpecInputGap,
  SpecInputHit,
  SpecInputOptions,
  SpecInputReport,
  SpecUnmatchedValue,
} from './spec-input.ts'
export type {
  ColumnInfo,
  ColumnProfile,
  DataSource,
  DataSourceConfig,
  QueryLogEntry,
  QueryResult,
  Scalar,
  TableInfo,
} from './types.ts'
