// The 数据源 page's list: exactly one primary, passwords only in the credential store, the startup source read-only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DataSourceRegistry, ENV_SOURCE_ID, listFilePath, memorySecrets } from '../../tools/src/datasources.ts'
import { activeWarehouse } from '../../tools/src/warehouse.ts'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
const ENV = { label: '合成数仓（启动参数）', driver: 'sqlite', path: '/tmp/w.db', mappings: 'fixtures/synthetic/mappings.json' }
const probe = {
  test: async () => ({ ok: true, message: '连接成功', elapsedMs: 1, dialect: 'postgres' }),
  tables: async () => [],
}

function fresh(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsa-sources-'))
  const file = join(dir, 'datasources.json')
  const secrets = 'secrets' in opts ? opts.secrets : memorySecrets()
  let env = opts.env ?? null
  const reg = new DataSourceRegistry({ file, repoRoot: REPO, secrets, env: () => env, probe })
  return { reg, file, secrets, setEnv: next => { env = next }, done: () => rmSync(dir, { recursive: true, force: true }) }
}

// an explicit mapping file, so tests that use the real repository as root never create one there
const pg = (label, extra = {}) => ({ label, host: '10.0.0.5', database: 'ops', user: 'reader', password: 'p@ss-1', mappings: 'data/library/mappings.json', ...extra })
const primaries = list => list.sources.filter(s => s.primary).map(s => s.id)

test('no sources and no startup source: nothing is primary', async () => {
  const { reg, done } = fresh()
  const list = await reg.list()
  assert.deepEqual(list.sources, [])
  assert.equal(list.primary, null)
  assert.equal(reg.primary(), null)
  done()
})

test('the first connection becomes primary; the password goes to the credential store, not the list file', async () => {
  const { reg, file, secrets, done } = fresh()
  const saved = await reg.save(pg('运营库'))
  assert.equal(saved.primary, true)
  assert.equal(saved.password, true)
  assert.equal(saved.port, 5432)
  assert.equal(saved.schema, 'public')
  assert.equal(saved.mappings, 'data/library/mappings.json')
  const raw = readFileSync(file, 'utf8')
  assert.ok(!raw.includes('p@ss-1'), 'list file must not hold the password')
  assert.equal(await secrets.get(saved.id), 'p@ss-1')
  assert.equal(reg.primary().source.id, saved.id)
  done()
})

test('a new connection without a mapping file gets its own, empty one; editing keeps it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsa-sources-root-'))
  const dir = mkdtempSync(join(tmpdir(), 'dsa-sources-'))
  try {
    const reg = new DataSourceRegistry({ file: join(dir, 'datasources.json'), repoRoot: root, secrets: memorySecrets(), env: () => null, probe })
    const saved = await reg.save(pg('运营库', { mappings: '' }))
    assert.equal(saved.mappings, `data/library/mappings/${saved.id}.json`)
    const doc = JSON.parse(readFileSync(join(root, saved.mappings), 'utf8'))
    assert.deepEqual([doc.connection, doc.mappings], [saved.id, []])
    const edited = await reg.save({ ...pg('运营库', { mappings: '' }), id: saved.id, host: '10.0.0.9' })
    assert.equal(edited.mappings, saved.mappings)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

test('exactly one primary: a second connection is not primary until set, and setting it unsets the first', async () => {
  const { reg, done } = fresh()
  const a = await reg.save(pg('运营库'))
  const b = await reg.save(pg('备库', { host: '10.0.0.6' }))
  assert.equal(b.primary, false)
  assert.deepEqual(primaries(await reg.list()), [a.id])
  const after = await reg.setPrimary(b.id)
  assert.deepEqual(primaries(after), [b.id])
  assert.equal(after.primary, b.id)
  assert.equal(reg.primary().source.id, b.id)
  done()
})

test('the primary connection cannot be removed while another exists; the last one can', async () => {
  const { reg, secrets, done } = fresh()
  const a = await reg.save(pg('运营库'))
  const b = await reg.save(pg('备库'))
  await assert.rejects(reg.remove(a.id), /是主数据库，先把别的数据源设为主数据库/)
  const list = await reg.remove(b.id)
  assert.deepEqual(list.sources.map(s => s.id), [a.id])
  assert.equal(await secrets.has(b.id), false, 'removing drops the saved password')
  const empty = await reg.remove(a.id)
  assert.equal(empty.primary, null)
  done()
})

test('editing keeps the saved password when the field is blank; clearPassword removes it', async () => {
  const { reg, secrets, done } = fresh()
  const a = await reg.save(pg('运营库'))
  const edited = await reg.save({ id: a.id, label: '运营库', host: '10.0.0.9', database: 'ops', user: 'reader', password: '' })
  assert.equal(edited.host, '10.0.0.9')
  assert.equal(await secrets.get(a.id), 'p@ss-1')
  const cleared = await reg.save({ id: a.id, label: '运营库', host: '10.0.0.9', database: 'ops', user: 'reader', clearPassword: true })
  assert.equal(cleared.password, false)
  done()
})

test('without the credential store a password cannot be saved, and the list says so', async () => {
  const { reg, done } = fresh({ secrets: null })
  assert.equal((await reg.list()).credentials, false)
  await assert.rejects(reg.save(pg('运营库')), /没有加载 dsh 凭据服务/)
  const saved = await reg.save(pg('运营库', { password: undefined }))
  assert.equal(saved.password, false)
  done()
})

test('settings are checked: port, SSL, duplicate names, mapping file inside the repository', async () => {
  const { reg, done } = fresh()
  await assert.rejects(reg.save(pg('a', { port: 70000 })), /端口/)
  await assert.rejects(reg.save(pg('a', { ssl: 'prefer' })), /SSL/)
  await assert.rejects(reg.save(pg('a', { host: ' ' })), /主机不能为空/)
  await assert.rejects(reg.save(pg('a', { mappings: '../outside.json' })), /映射文件要在数据仓库里/)
  await assert.rejects(reg.save(pg('a', { mappings: 'data/library/none.json' })), /找不到映射文件/)
  await reg.save(pg('a'))
  await assert.rejects(reg.save(pg('a')), /已有名为「a」的数据源/)
  await assert.rejects(reg.save({ ...pg('b'), id: 'pg-missing' }), /没有数据源 pg-missing/)
  done()
})

test('the startup source is listed read-only; it is primary only while no connection is added or when chosen', async () => {
  const { reg, setEnv, done } = fresh({ env: ENV })
  let list = await reg.list()
  assert.equal(list.primary, ENV_SOURCE_ID)
  assert.equal(list.sources[0].origin, 'env')
  assert.equal(reg.primary().kind, 'env')
  await assert.rejects(reg.save({ ...pg('x'), id: ENV_SOURCE_ID }), /启动参数数据源不能在页面上修改/)
  await assert.rejects(reg.remove(ENV_SOURCE_ID), /不能在页面上删除/)
  const a = await reg.save(pg('运营库'))
  list = await reg.list()
  assert.equal(list.primary, a.id, 'an added connection takes over from the implicit startup source')
  assert.deepEqual(primaries(list), [a.id])
  await reg.setPrimary(ENV_SOURCE_ID)
  const b = await reg.save(pg('备库'))
  assert.equal(b.primary, false, 'an explicitly chosen startup source stays primary')
  assert.equal(reg.primary().kind, 'env')
  setEnv(null)
  assert.throws(() => reg.primary(), /没有设置 DSA_DATASOURCE/)
  await assert.rejects(reg.setPrimary(ENV_SOURCE_ID), /没有设置 DSA_DATASOURCE/)
  done()
})

test('the list file sits under DSH_HOME unless DSA_DATASOURCES_FILE names it', () => {
  assert.equal(listFilePath({ DSH_HOME: '/h' }), '/h/dsa/datasources.json')
  assert.equal(listFilePath({ DSA_DATASOURCES_FILE: '/x/s.json', DSH_HOME: '/h' }), '/x/s.json')
})

test('tests and table listings pass the saved password to the probe, and an unsaved form may use the saved one', async () => {
  const seen = []
  const dir = mkdtempSync(join(tmpdir(), 'dsa-sources-'))
  const reg = new DataSourceRegistry({
    file: join(dir, 'l.json'), repoRoot: REPO, secrets: memorySecrets(), env: () => null,
    probe: { test: async (source, password) => { seen.push([source.host, password]); return { ok: true, message: '', elapsedMs: 0, dialect: 'postgres' } }, tables: async () => [] },
  })
  const a = await reg.save(pg('运营库'))
  await reg.test(a.id)
  await reg.test({ id: a.id, label: '运营库', host: '10.1.1.1', database: 'ops', user: 'reader' })
  await reg.test({ label: '新库', host: '10.2.2.2', database: 'ops', user: 'reader', password: 'typed' })
  assert.deepEqual(seen, [['10.0.0.5', 'p@ss-1'], ['10.1.1.1', 'p@ss-1'], ['10.2.2.2', 'typed']])
  rmSync(dir, { recursive: true, force: true })
})

test('activeWarehouse reads only the primary source: no fallback to DSA_DATASOURCE or the sample when the list decides', async () => {
  const { reg, setEnv, done } = fresh({ env: ENV })
  const env = { DSA_DATASOURCE: 'sqlite:/does/not/matter.db' }
  await reg.save(pg('运营库'))
  await reg.setPrimary(ENV_SOURCE_ID)
  setEnv(null)
  const broken = await activeWarehouse({ sourceRegistry: reg, proposalService: { repoRoot: REPO } }, env)
  assert.equal(broken.warehouse, null)
  assert.match(broken.error, /主数据库打不开：.*没有设置 DSA_DATASOURCE/)
  const empty = fresh()
  const none = await activeWarehouse({ sourceRegistry: empty.reg, proposalService: { repoRoot: REPO } }, env)
  assert.deepEqual(none, { warehouse: null })
  empty.done()
  done()
})
