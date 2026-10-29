// Load a synthetic SQLite warehouse into PostgreSQL. Output is labelled 合成数据.
// Connection comes from libpq env vars: PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE.
import { DatabaseSync } from 'node:sqlite'
import { existsSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import pg from 'pg'
import { quoteIdent } from '../../datasource/src/sql.ts'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const BATCH_PARAMS = 60_000

function usage() {
  return '用法: node scripts/synthetic/to-postgres.mjs <warehouse.db> [--schema public] [--grant <角色>]\n连接用 PGHOST、PGPORT、PGUSER、PGPASSWORD、PGDATABASE。导入结果是合成数据。'
}

function parseArgs(argv) {
  const positional = []
  const opts = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      opts.help = 'true'
      continue
    }
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    if (eq !== -1) {
      opts[arg.slice(2, eq)] = arg.slice(eq + 1)
      continue
    }
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next == null || next.startsWith('--')) opts[key] = 'true'
    else {
      opts[key] = next
      i += 1
    }
  }
  return { positional, opts }
}

function declaredKind(type) {
  const text = String(type ?? '').toUpperCase()
  if (text.includes('INT')) return 'int'
  if (text.includes('REAL') || text.includes('FLOA') || text.includes('DOUB')) return 'real'
  return 'text'
}

function isIsoDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function columnIsDate(db, table, column) {
  const quotedTable = quoteIdent(table)
  const quotedColumn = quoteIdent(column)
  const nonempty = db.prepare(`select 1 as n from ${quotedTable} where ${quotedColumn} is not null limit 1`).get()
  if (!nonempty) return false
  const badShape = db.prepare(
    `select 1 as n from ${quotedTable} where ${quotedColumn} is not null and ${quotedColumn} not glob '????-??-??' limit 1`,
  ).get()
  if (badShape) return false
  const distinct = db.prepare(`select distinct ${quotedColumn} as v from ${quotedTable} where ${quotedColumn} is not null`).all()
  return distinct.length > 0 && distinct.every(row => isIsoDate(row.v))
}

function pgType(kind, date) {
  if (kind === 'int') return 'bigint'
  if (kind === 'real') return 'double precision'
  if (date) return 'date'
  return 'text'
}

function cellValue(value) {
  if (value == null) return null
  if (typeof value === 'bigint') return value.toString()
  return value
}

function connectionFromEnv() {
  const host = process.env.PGHOST
  const user = process.env.PGUSER
  const database = process.env.PGDATABASE
  const missing = []
  if (!host) missing.push('PGHOST')
  if (!user) missing.push('PGUSER')
  if (!database) missing.push('PGDATABASE')
  if (missing.length) throw new Error(`缺少连接环境变量：${missing.join('、')}（可选 PGPORT、PGPASSWORD）`)
  const port = process.env.PGPORT == null || process.env.PGPORT === '' ? 5432 : Number(process.env.PGPORT)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('PGPORT 必须是 1–65535 的整数')
  return {
    host,
    port,
    user,
    database,
    password: process.env.PGPASSWORD,
    ssl: false,
    max: 1,
  }
}

async function insertBatches(client, qualified, columns, rows) {
  if (rows.length === 0) return
  const width = columns.length
  const batchSize = Math.max(1, Math.floor(BATCH_PARAMS / width))
  const colList = columns.map(column => quoteIdent(column.name)).join(', ')
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize)
    const values = []
    const tuples = batch.map((row, rowIndex) => {
      const slots = columns.map((column, colIndex) => {
        values.push(cellValue(row[column.name]))
        return `$${rowIndex * width + colIndex + 1}`
      })
      return `(${slots.join(', ')})`
    })
    await client.query(`insert into ${qualified} (${colList}) values ${tuples.join(', ')}`, values)
  }
}

/**
 * Drop and recreate every SQLite user table in PostgreSQL.
 * INTEGER → bigint, REAL → double precision, other declared types → text.
 * A text column whose non-null values are all YYYY-MM-DD becomes date.
 * @returns {Promise<{ schema: string, tables: Record<string, number> }>}
 */
export async function importSqliteToPostgres(dbPath, options = {}) {
  const file = resolve(dbPath)
  if (!existsSync(file)) throw new Error(`找不到 SQLite 文件：${file}`)
  const schema = options.schema?.trim() ? options.schema.trim() : 'public'
  const grant = options.grant?.trim() ? options.grant.trim() : ''
  const config = options.connection ?? connectionFromEnv()
  const sqlite = new DatabaseSync(file, { readOnly: true })
  const pool = new pg.Pool(config)
  let client
  try {
    client = await pool.connect()
    const tables = sqlite.prepare(
      "select name from sqlite_master where type = 'table' and name not like 'sqlite\\_%' escape '\\' order by name",
    ).all().map(row => String(row.name))
    await client.query('begin')
    await client.query(`create schema if not exists ${quoteIdent(schema)}`)
    const counts = {}
    for (const name of tables) {
      const info = sqlite.prepare('select name, type, "notnull" as nn from pragma_table_info(?)').all(name)
      if (info.length === 0) continue
      const columns = info.map(column => {
        const kind = declaredKind(column.type)
        const date = kind === 'text' && columnIsDate(sqlite, name, String(column.name))
        return {
          name: String(column.name),
          pg: pgType(kind, date),
          notNull: Number(column.nn) === 1,
        }
      })
      const qualified = `${quoteIdent(schema)}.${quoteIdent(name)}`
      const defs = columns.map(column => `${quoteIdent(column.name)} ${column.pg}${column.notNull ? ' not null' : ''}`).join(', ')
      await client.query(`drop table if exists ${qualified} cascade`)
      await client.query(`create table ${qualified} (${defs})`)
      const selected = columns.map(column => quoteIdent(column.name)).join(', ')
      const rows = sqlite.prepare(`select ${selected} from ${quoteIdent(name)}`).all()
      await insertBatches(client, qualified, columns, rows)
      const counted = await client.query(`select count(*)::bigint as n from ${qualified}`)
      counts[name] = Number(counted.rows[0].n)
    }
    if (grant) {
      const role = quoteIdent(grant)
      await client.query(`grant usage on schema ${quoteIdent(schema)} to ${role}`)
      await client.query(`grant select on all tables in schema ${quoteIdent(schema)} to ${role}`)
    }
    await client.query('commit')
    return { schema, tables: counts }
  } catch (error) {
    if (client) await client.query('rollback').catch(() => undefined)
    throw error
  } finally {
    sqlite.close()
    client?.release()
    await pool.end()
  }
}

function printReport(tables) {
  const lines = ['合成数据']
  for (const [name, count] of Object.entries(tables)) lines.push(`${name}\t${count}`)
  console.log(lines.join('\n'))
}

async function main(argv) {
  const { positional, opts } = parseArgs(argv)
  if (opts.help) {
    console.log(usage())
    return
  }
  const dbPath = positional[0]
  if (!dbPath || positional.length > 1) {
    console.error(usage())
    process.exit(1)
  }
  if (opts.schema === 'true' || opts.grant === 'true') {
    console.error(usage())
    process.exit(1)
  }
  const { tables } = await importSqliteToPostgres(dbPath, { schema: opts.schema, grant: opts.grant })
  printReport(tables)
}

function invokedDirectly() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href
  } catch {
    return false
  }
}

if (invokedDirectly()) {
  main(process.argv.slice(2)).catch(error => {
    const message = error instanceof Error ? error.message : String(error)
    console.error(message)
    process.exit(1)
  })
}
