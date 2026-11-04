// Temporary PostgreSQL for datasource tests.
// DSA_TEST_PG (JSON: host, port, user, password, database) wins; otherwise initdb a throwaway cluster.
// Neither available → t.skip('本机没有 PostgreSQL'), or a failure when DSA_REQUIRE_PG=1 (CI).
// Passwords are generated here and never written into the repo.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import pg from 'pg'
import { quoteIdent } from '../../datasource/src/sql.ts'

const SKIP = '本机没有 PostgreSQL'

function postgresIds() {
  const uid = spawnSync('id', ['-u', 'postgres'], { encoding: 'utf8' })
  const gid = spawnSync('id', ['-g', 'postgres'], { encoding: 'utf8' })
  if (uid.status !== 0 || gid.status !== 0) return null
  const uidN = Number(uid.stdout.trim())
  const gidN = Number(gid.stdout.trim())
  if (!Number.isInteger(uidN) || !Number.isInteger(gidN)) return null
  return { uid: uidN, gid: gidN }
}

export function findPgBin() {
  const probed = spawnSync('pg_config', ['--bindir'], { encoding: 'utf8' })
  if (probed.status === 0) {
    const dir = probed.stdout.trim()
    if (dir && existsSync(path.join(dir, 'initdb')) && existsSync(path.join(dir, 'postgres'))) return dir
  }
  const root = '/usr/lib/postgresql'
  if (!existsSync(root)) return null
  const versions = readdirSync(root).sort().reverse()
  for (const version of versions) {
    const dir = path.join(root, version, 'bin')
    if (existsSync(path.join(dir, 'initdb')) && existsSync(path.join(dir, 'postgres'))) return dir
  }
  return null
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(error => (error ? reject(error) : resolve(port)))
    })
  })
}

function runAsPostgres(bin, args, opts = {}) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  const ids = postgresIds()
  // not root (a developer's own machine): the cluster belongs to the current user
  if (uid !== 0 || (ids && uid === ids.uid)) return spawn(bin, args, opts)
  return spawn('runuser', ['-u', 'postgres', '--', bin, ...args], opts)
}

function runAsPostgresSync(bin, args, opts = {}) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  const ids = postgresIds()
  if (uid !== 0 || (ids && uid === ids.uid)) return spawnSync(bin, args, opts)
  return spawnSync('runuser', ['-u', 'postgres', '--', bin, ...args], opts)
}

function dollarQuote(value) {
  let tag = 'pw'
  while (value.includes(`$${tag}$`)) tag += 'x'
  return `$${tag}$${value}$${tag}$`
}

function readEnv() {
  const raw = process.env.DSA_TEST_PG
  if (raw == null || raw.trim() === '') return null
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('DSA_TEST_PG 不是合法的 JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('DSA_TEST_PG 必须是 JSON 对象')
  for (const key of ['host', 'user', 'database']) {
    if (typeof parsed[key] !== 'string' || parsed[key].trim() === '') throw new Error(`DSA_TEST_PG 缺少 ${key}`)
  }
  const port = parsed.port == null ? 5432 : Number(parsed.port)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('DSA_TEST_PG 的 port 必须是 1–65535 的整数')
  const password = typeof parsed.password === 'string' ? parsed.password : ''
  return {
    host: parsed.host,
    port,
    user: parsed.user,
    password,
    database: parsed.database,
  }
}

function scrub(text, secrets) {
  let out = text
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('***')
  }
  return out
}

async function startCluster() {
  const bin = findPgBin()
  if (!bin) return null
  const root = typeof process.getuid === 'function' && process.getuid() === 0
  if (root && !postgresIds()) throw new Error('找到 PostgreSQL 二进制，但没有 postgres 用户，无法 initdb')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsa-pg-'))
  const data = path.join(dir, 'data')
  const sock = path.join(dir, 'sock')
  const logPath = path.join(dir, 'server.log')
  chmodSync(dir, 0o755)
  mkdirSync(sock, { mode: 0o700 })
  // initdb refuses to run as root; the data dir and socket dir must be writable by postgres.
  if (root) spawnSync('chown', ['-R', 'postgres:postgres', dir])
  chmodSync(dir, 0o700)
  chmodSync(sock, 0o700)

  const initdb = path.join(bin, 'initdb')
  const postgres = path.join(bin, 'postgres')
  const pgCtl = path.join(bin, 'pg_ctl')
  const psql = path.join(bin, 'psql')
  const pgIsReady = path.join(bin, 'pg_isready')
  const locales = ['C.UTF-8', 'C']
  let init = null
  for (const locale of locales) {
    init = runAsPostgresSync(initdb, [
      '-D', data,
      '--username=postgres',
      '--auth-local=trust',
      '--auth-host=scram-sha-256',
      '--encoding=UTF8',
      `--locale=${locale}`,
      '--no-instructions',
    ], { encoding: 'utf8' })
    if (init.status === 0) break
    rmSync(data, { recursive: true, force: true })
  }
  if (!init || init.status !== 0) {
    const detail = `${init?.stderr ?? ''}\n${init?.stdout ?? ''}`.trim()
    rmSync(dir, { recursive: true, force: true })
    throw new Error(`initdb 失败：${detail}`)
  }

  const port = await freePort()
  const logFd = openSync(logPath, 'a')
  const proc = runAsPostgres(postgres, [
    '-D', data,
    '-p', String(port),
    '-k', sock,
    '-c', 'listen_addresses=127.0.0.1',
    '-c', `unix_socket_directories=${sock}`,
    '-c', 'fsync=off',
    '-c', 'synchronous_commit=off',
    '-c', 'full_page_writes=off',
    '-c', 'logging_collector=off',
  ], { stdio: ['ignore', logFd, logFd] })

  let stopped = false
  const stopSync = () => {
    if (stopped) return
    stopped = true
    runAsPostgresSync(pgCtl, ['-D', data, 'stop', '-m', 'immediate', '-w'], { timeout: 8_000 })
    if (proc.exitCode == null && !proc.killed) {
      try { proc.kill('SIGKILL') } catch { /* already gone */ }
    }
    rmSync(dir, { recursive: true, force: true })
  }
  process.on('exit', stopSync)

  const ready = await waitReady(pgIsReady, port, proc, logPath)
  if (!ready.ok) {
    process.off('exit', stopSync)
    stopSync()
    throw new Error(`PostgreSQL 临时集群没有起来：${ready.detail}`)
  }

  const readerPassword = randomBytes(18).toString('hex')
  const adminPassword = randomBytes(18).toString('hex')
  const database = 'dsa_test'
  const readerUser = 'dsa_reader'
  const setup = `
    CREATE ROLE ${quoteIdent(readerUser)} LOGIN PASSWORD ${dollarQuote(readerPassword)} NOSUPERUSER NOCREATEDB NOCREATEROLE;
    ALTER ROLE postgres PASSWORD ${dollarQuote(adminPassword)};
    CREATE DATABASE ${quoteIdent(database)} OWNER postgres;
  `
  const created = runAsPostgresSync(psql, ['-h', sock, '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    encoding: 'utf8',
    input: setup,
  })
  if (created.status !== 0) {
    process.off('exit', stopSync)
    stopSync()
    throw new Error(`创建测试角色失败：${scrub(`${created.stderr ?? ''}\n${created.stdout ?? ''}`, [readerPassword, adminPassword])}`)
  }
  const grants = `
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    GRANT USAGE ON SCHEMA public TO ${quoteIdent(readerUser)};
    GRANT CONNECT ON DATABASE ${quoteIdent(database)} TO ${quoteIdent(readerUser)};
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${quoteIdent(readerUser)};
  `
  const granted = runAsPostgresSync(psql, ['-h', sock, '-p', String(port), '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    encoding: 'utf8',
    input: grants,
  })
  if (granted.status !== 0) {
    process.off('exit', stopSync)
    stopSync()
    throw new Error(`授权失败：${scrub(`${granted.stderr ?? ''}\n${granted.stdout ?? ''}`, [readerPassword, adminPassword])}`)
  }

  const reader = { host: '127.0.0.1', port, user: readerUser, password: readerPassword, database }
  const admin = { host: '127.0.0.1', port, user: 'postgres', password: adminPassword, database }
  const pool = new pg.Pool({ ...admin, max: 2, ssl: false, connectionTimeoutMillis: 5_000 })
  try {
    await pool.query('select 1 as n')
  } catch (error) {
    await pool.end().catch(() => undefined)
    process.off('exit', stopSync)
    stopSync()
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`临时集群 TCP 登录失败：${scrub(detail, [readerPassword, adminPassword])}`)
  }

  return {
    reader,
    admin,
    temporary: true,
    async exec(sql, params) {
      return pool.query(sql, params)
    },
    async stop() {
      await pool.end().catch(() => undefined)
      process.off('exit', stopSync)
      stopSync()
    },
  }
}

function waitReady(pgIsReady, port, proc, logPath) {
  const started = Date.now()
  return new Promise(resolve => {
    const tick = () => {
      if (proc.exitCode != null) {
        resolve({ ok: false, detail: `进程退出 ${proc.exitCode}：${tail(logPath)}` })
        return
      }
      const probe = spawnSync(pgIsReady, ['-h', '127.0.0.1', '-p', String(port)], { encoding: 'utf8' })
      if (probe.status === 0) {
        resolve({ ok: true })
        return
      }
      if (Date.now() - started > 15_000) {
        resolve({ ok: false, detail: tail(logPath) || probe.stderr || probe.stdout || '超时' })
        return
      }
      setTimeout(tick, 100)
    }
    tick()
  })
}

function tail(file) {
  try {
    const text = spawnSync('tail', ['-n', '40', file], { encoding: 'utf8' }).stdout ?? ''
    return text.trim()
  } catch {
    return ''
  }
}

// The DSA_TEST_PG account is the admin; the reader is a role made here with a generated password, as on the throwaway
// cluster, so the tests read as a non-superuser and a password never coincides with a word of a driver error
// ("password authentication failed for user …"). The account needs CREATEROLE; stop() drops the role again.
async function fromEnv(config) {
  const admin = { ...config }
  const pool = new pg.Pool({ ...admin, max: 2, ssl: false, connectionTimeoutMillis: 5_000 })
  const readerUser = `dsa_reader_${randomBytes(4).toString('hex')}`
  const readerPassword = randomBytes(18).toString('hex')
  try {
    await pool.query('select 1 as n')
    await pool.query(`CREATE ROLE ${quoteIdent(readerUser)} LOGIN PASSWORD ${dollarQuote(readerPassword)} NOSUPERUSER NOCREATEDB NOCREATEROLE`)
  } catch (error) {
    await pool.end().catch(() => undefined)
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`DSA_TEST_PG 的账号连不上或不能建只读角色（需要 CREATEROLE）：${scrub(detail, [admin.password, readerPassword])}`)
  }
  return {
    reader: { ...admin, user: readerUser, password: readerPassword },
    admin,
    temporary: false,
    async exec(sql, params) {
      return pool.query(sql, params)
    },
    async stop() {
      await pool.query(`DROP OWNED BY ${quoteIdent(readerUser)}`).catch(() => undefined)
      await pool.query(`DROP ROLE IF EXISTS ${quoteIdent(readerUser)}`).catch(() => undefined)
      await pool.end().catch(() => undefined)
    },
  }
}

/** Start a cluster, or return null when this machine has neither DSA_TEST_PG nor PostgreSQL binaries. */
export async function startTestPostgres() {
  const env = readEnv()
  if (env) return fromEnv(env)
  if (!findPgBin()) return null
  return startCluster()
}

/** Skip the current test when startTestPostgres() found nothing. Call from the test, not a hook. */
export function skipWithoutPostgres(t, ctx) {
  if (!ctx) {
    if (process.env.DSA_REQUIRE_PG === '1') throw new Error(`DSA_REQUIRE_PG=1 但${SKIP}`)
    t.skip(SKIP)
    return true
  }
  return false
}

export async function createSchema(ctx, name) {
  const schema = quoteIdent(name)
  await ctx.exec(`create schema ${schema}`)
  const role = quoteIdent(ctx.reader.user)
  await ctx.exec(`grant usage on schema ${schema} to ${role}`)
  await ctx.exec(`alter default privileges in schema ${schema} grant select on tables to ${role}`)
  return name
}

export async function dropSchema(ctx, name) {
  if (!ctx || !name) return
  await ctx.exec(`drop schema if exists ${quoteIdent(name)} cascade`)
}

export function randomSchema() {
  return `dsa_${randomBytes(4).toString('hex')}`
}

export { quoteIdent }
