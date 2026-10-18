/**
 * Read-only data source: a SQLite file today, PostgreSQL (via the dsh credential service) later.
 * Queries run on a worker thread so a timeout can abandon the connection.
 * @module @dsa/datasource
 */
export { DataSourceError } from './errors.ts'
export { bindPlaceholders, checkReadOnly } from './sql.ts'
export { loadDataSourceConfig, openDataSource } from './source.ts'
export { buildCityInput, measureSql, mergeCityBuilds, windowFor } from './loader.ts'
export type { BuildOptions, BuildReport, MappingRow } from './loader.ts'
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
