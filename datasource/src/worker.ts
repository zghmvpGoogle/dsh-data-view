import { parentPort, workerData } from 'node:worker_threads'
import { DataSourceError } from './errors.ts'
import { executeStatement, openReadOnly } from './sqlite.ts'
import type { Scalar } from './types.ts'

/**
 * One read-only connection. The parent terminates this thread on timeout and starts another.
 * The handler stays synchronous so SQLite is never used from two turns at once.
 */
const port = parentPort
if (!port) throw new Error('datasource worker requires parentPort')

const path = typeof workerData === 'object' && workerData !== null && 'path' in workerData ? String(workerData.path) : ''
if (!path) throw new Error('datasource worker requires a database path')

const db = openReadOnly(path)

port.on('message', (msg: { id: number; sql: string; values: Scalar[]; maxRows: number }) => {
  try {
    const result = executeStatement(db, msg.sql, msg.values ?? [], msg.maxRows)
    port.postMessage({ id: msg.id, ok: true, ...result })
  } catch (error) {
    const wrapped = error instanceof DataSourceError ? error : new DataSourceError('driver', error instanceof Error ? error.message : String(error))
    port.postMessage({ id: msg.id, ok: false, message: wrapped.message, code: wrapped.code })
  }
})
