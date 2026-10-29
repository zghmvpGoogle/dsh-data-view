/** Minimal `pg` types so this package typechecks without `@types/pg`. */
declare module 'pg' {
  export interface QueryField {
    name: string
    dataTypeID: number
  }

  export interface QueryResult {
    rows: Record<string, unknown>[]
    fields: QueryField[]
    rowCount: number | null
  }

  export interface PoolClient {
    query(sql: string, values?: readonly unknown[]): Promise<QueryResult>
    release(err?: Error): void
  }

  export class TypeOverrides {
    setTypeParser(oid: number, parseFn: (value: string) => unknown): void
  }

  export interface PoolConfig {
    host?: string
    port?: number
    database?: string
    user?: string
    password?: string
    max?: number
    ssl?: false | { rejectUnauthorized: boolean }
    types?: TypeOverrides
    application_name?: string
    connectionTimeoutMillis?: number
    onConnect?: (client: PoolClient) => Promise<void> | void
  }

  export class Pool {
    constructor(config?: PoolConfig)
    connect(): Promise<PoolClient>
    end(): Promise<void>
    on(event: 'error', listener: (err: Error) => void): void
  }

  export interface PgNamed {
    Pool: typeof Pool
    TypeOverrides: typeof TypeOverrides
  }

  const pg: PgNamed
  export default pg
}
