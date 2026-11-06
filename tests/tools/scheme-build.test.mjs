// scheme_build: draft an assessment from a scheme file, check it, and write it after approval.
// Uses a temporary repository and state directory. The Guangzhou files are copied, never written back.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { openDataSource } from '../../datasource/src/index.ts'
import { units as schemeUnits } from '../library/scheme.mjs'
import { approvalReason, schemeBuild } from '../../tools/src/scheme-build.ts'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
const CITY = '广州'
const PERIOD = '2026-10'
const hashOf = file => createHash('sha256').update(readFileSync(file)).digest('hex')

function withTemp(fn) {
  return async () => {
    const root = mkdtempSync(join(tmpdir(), 'scheme-build-repo-'))
    const state = mkdtempSync(join(tmpdir(), 'scheme-build-state-'))
    try {
      await fn(root, state)
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(state, { recursive: true, force: true })
    }
  }
}

function copyGuangzhou(root) {
  mkdirSync(join(root, 'reference', PERIOD), { recursive: true })
  cpSync(join(REPO, 'reference', PERIOD, `${CITY}.json`), join(root, 'reference', PERIOD, `${CITY}.json`))
}

function writeTree(root, period, city, tree) {
  const dir = join(root, 'reference', period)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${city}.json`), `${JSON.stringify(tree)}\n`)
}

function draftOf(state, period, city) {
  return JSON.parse(readFileSync(join(state, 'drafts', period, city, 'assessment.json'), 'utf8'))
}

function logOf(state, period, city) {
  const file = join(state, 'drafts', period, city, 'build-log.jsonl')
  return readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
}

const deny = async () => false

test('广州：start、分页读完、逐节 put、check、report，有错时 submit 不请求审批', withTemp(async (root, state) => {
  copyGuangzhou(root)
  const tree = JSON.parse(readFileSync(join(root, 'reference', PERIOD, `${CITY}.json`), 'utf8'))
  const expected = schemeUnits(tree)
  const real = JSON.parse(readFileSync(join(REPO, 'data/library', PERIOD, CITY, 'assessment.json'), 'utf8'))
  let approvals = 0
  const approve = async () => { approvals += 1; return false }

  const started = await schemeBuild(root, state, { action: 'start', city: CITY, period: PERIOD }, approve)
  assert.equal(started.value.draft, `drafts/${PERIOD}/${CITY}/assessment.json`)
  assert.equal(started.value.previous, null)
  assert.equal(started.value.sourceBlocks, expected.length)
  assert.equal(started.value.sections.sourceBlocks, expected.length)
  const blank = draftOf(state, PERIOD, CITY)
  assert.equal(blank.format, 'dsa-assessment/1')
  assert.equal(blank.scheme.versionId, `assessment:${CITY}:${PERIOD}`)
  assert.equal(blank.sourceBlocks.length, expected.length)
  assert.deepEqual(blank.sourceBlocks.map(block => block.id), expected.map(unit => unit.address))
  assert.equal(blank.nodes.length, 0)

  const seen = []
  let from = 0
  for (let page = 0; page < 6; page++) {
    const read = await schemeBuild(root, state, { action: 'read', city: CITY, period: PERIOD, from, limit: 1000 }, approve)
    assert.equal(read.value.total, expected.length)
    assert.equal(read.value.from, from)
    assert.ok(read.value.units.length <= 400)
    if (page === 0) {
      assert.equal(read.value.units.length, 400)
      assert.equal('i' in read.value.units[0], false, '不给条目序号，免得被当成地址引用')
      assert.equal(read.value.next, 400)
      assert.equal(read.value.units[0].address, 'b0')
      assert.equal(read.value.units[0].kind, 'heading')
      assert.equal(read.value.units[0].text, tree.blocks[0].text)
      assert.equal(read.value.units[0].section, tree.blocks[0].text)
    }
    seen.push(...read.value.units)
    if (read.value.next === null) break
    from = read.value.next
  }
  assert.equal(seen.length, expected.length)
  assert.deepEqual(seen.map(unit => unit.address), expected.map(unit => unit.address))
  assert.deepEqual(seen.map(unit => unit.text), expected.map(unit => unit.text))
  const past = await schemeBuild(root, state, { action: 'read', city: CITY, period: PERIOD, from: expected.length, limit: 10 }, approve)
  assert.deepEqual(past.value.units, [])
  assert.equal(past.value.total, expected.length)

  const sections = ['outline', 'scheme', 'entity', 'inputs', 'scales', 'nodes', 'roles', 'testCases', 'notInvolved', 'validationIssues', 'sourceBlocks', 'changeLog']
  for (const section of sections) {
    const put = await schemeBuild(root, state, { action: 'put', city: CITY, period: PERIOD, section, content: real[section] }, approve)
    assert.equal(put.value.saved, true, section)
    assert.equal(put.value.section, section)
    assert.equal(typeof put.value.count, 'number')
    assert.ok(Array.isArray(put.value.errors))
    assert.equal(typeof put.value.errorCount, 'number')
    assert.ok(put.value.errors.length <= 30)
    assert.ok(put.value.errorCount >= put.value.errors.length)
  }

  const checked = await schemeBuild(root, state, { action: 'check', city: CITY, period: PERIOD }, approve)
  for (const id of ['C1', 'C4', 'C5']) assert.equal(checked.value.byCheck[id], 0, id)
  assert.ok(checked.value.errorCount > 0)
  assert.equal(checked.value.errors.length, checked.value.errorCount)
  assert.equal(typeof checked.value.run.objects, 'number')
  assert.equal(typeof checked.value.run.totalOk, 'number')
  assert.equal(typeof checked.value.run.gradeOk, 'number')
  assert.ok(Array.isArray(checked.value.run.missing))
  assert.ok(checked.value.run.missing.length <= 10)
  assert.equal(typeof checked.value.cases.pass, 'number')
  assert.equal(typeof checked.value.cases.fail, 'number')
  assert.ok(Array.isArray(checked.value.cases.failures))

  const report = await schemeBuild(root, state, { action: 'report', city: CITY, period: PERIOD }, approve)
  for (const key of ['city', 'period', 'title', 'outline', 'counts', 'checks', 'run', 'pendingParams', 'lowConfidence', 'changesFromPrevious', 'ready']) {
    assert.ok(key in report.value, key)
  }
  for (const key of ['measures', 'params', 'facts', 'nodes', 'testCases', 'notInvolved', 'issues']) assert.equal(typeof report.value.counts[key], 'number', key)
  assert.equal(report.value.city, CITY)
  assert.equal(report.value.period, PERIOD)
  assert.equal(report.value.ready, false)
  assert.equal(report.value.checks.errorCount, checked.value.errorCount)
  assert.ok(Array.isArray(report.value.checks.first))
  assert.ok(report.value.checks.first.length <= 30)
  assert.equal(report.meta.kind, 'dsa/build')

  const submitted = await schemeBuild(root, state, { action: 'submit', city: CITY, period: PERIOD }, approve)
  assert.equal(submitted.value.submitted, false)
  assert.equal(submitted.value.ready, false)
  assert.ok(submitted.value.errorCount > 0)
  assert.equal(approvals, 0)
  assert.equal(existsSync(join(root, 'data/library', PERIOD, CITY, 'assessment.json')), false)

  const log = logOf(state, PERIOD, CITY)
  assert.ok(log.length >= 4)
  for (const line of log) {
    assert.match(line.at, /^\d{4}-\d{2}-\d{2}T/)
    assert.ok('action' in line && 'section' in line && 'errorCount' in line)
  }
  assert.ok(log.some(line => line.action === 'start'))
  assert.ok(log.some(line => line.action === 'read'))
  assert.ok(log.some(line => line.action === 'put' && line.section === 'nodes' && typeof line.errorCount === 'number'))
  assert.ok(log.some(line => line.action === 'submit'))
}), { timeout: 180000 })

test('小型计算说明：核对为 0 后，批准才写入，未批准不写，已存在不覆盖', withTemp(async (root, state) => {
  const period = '2000-01'
  const city = '样例'
  const text = '统计周期为2000 年1 月1 日至2000 年1 月3 日。'
  writeTree(root, period, city, {
    schemeIdentity: { title: '样例说明', city, period },
    blocks: [
      { kind: 'heading', level: 1, text: '正文' },
      { kind: 'paragraph', text },
    ],
  })
  mkdirSync(join(root, 'data/library/1999-12', city), { recursive: true })
  writeFileSync(join(root, 'data/library/1999-12', city, 'assessment.json'), '{}\n')
  const calls = []
  const approve = async request => { calls.push(request); return calls.length === 1 ? false : { outcome: 'allowed-once' } }

  const started = await schemeBuild(root, state, { action: 'start', city, period }, approve)
  assert.equal(started.value.previous, `data/library/1999-12/${city}/assessment.json`)
  assert.equal(started.value.sourceBlocks, 2)
  const blank = draftOf(state, period, city)
  assert.deepEqual(blank.scheme.range, { from: '2000-01-01', to: '2000-01-03' })
  assert.equal(blank.scheme.versionId, `assessment:${city}:${period}`)
  assert.equal(blank.scheme.source.tree, 'source/tree.json')
  assert.equal(blank.scheme.source.sha256, hashOf(join(root, 'reference', period, `${city}.json`)))
  assert.equal(blank.sourceBlocks[1].id, 'b1')
  assert.equal(blank.sourceBlocks[1].text, text)
  assert.equal(blank.sourceBlocks[1].section, '正文')
  assert.equal(blank.sourceBlocks[0].kind ?? blank.sourceBlocks[0].id, 'b0')

  const refused = await schemeBuild(root, state, { action: 'submit', city, period }, approve)
  assert.equal(refused.value.submitted, false)
  assert.equal(calls.length, 0, '有错时不请求审批')
  assert.ok(refused.value.errorCount > 0)

  const meta = { source: ['b1'], confidence: 1, status: 'confirmed' }
  const sections = {
    scheme: blank.scheme,
    outline: {
      items: [{ name: 'n', method: 'm', source: ['b1'] }], exceptions: [], total: { method: '合计', source: ['b1'] },
      changesFromPrevious: [{ kind: 'changed', what: 'x', detail: 'y', source: ['b1'] }],
    },
    entity: { id: 'object', name: 'object', attributes: [], meta },
    inputs: { measures: [], params: [{ id: 'p', name: 'p', origin: 'pending', meta: { source: ['b1'], confidence: 0.5, status: 'pending' } }], facts: [] },
    nodes: [{ id: 'n', name: 'n', over: 'entity', expr: 'coalesce(p, 1)', meta }],
    roles: { total: 'n', items: [] },
    testCases: [{ id: 'c1', node: 'n', inputs: { p: null }, expected: 1, meta }],
  }
  for (const [section, content] of Object.entries(sections)) {
    const put = await schemeBuild(root, state, { action: 'put', city, period, section, content }, approve)
    assert.equal(put.value.saved, true, `${section} ${JSON.stringify(put.value.errors)}`)
  }

  const checked = await schemeBuild(root, state, { action: 'check', city, period }, approve)
  assert.equal(checked.value.errorCount, 0, JSON.stringify(checked.value.errors, null, 2))
  for (const id of ['C1', 'C2', 'C3', 'C4', 'C5', 'C6']) assert.equal(checked.value.byCheck[id], 0, id)
  assert.equal(checked.value.run.objects, 30)
  assert.equal(checked.value.run.totalOk, 30)
  assert.equal(checked.value.run.gradeOk, 0)
  assert.deepEqual(checked.value.run.missing, [])
  assert.equal(checked.value.cases.pass, 1)
  assert.equal(checked.value.cases.fail, 0)

  const report = await schemeBuild(root, state, { action: 'report', city, period }, approve)
  assert.equal(report.value.ready, true)
  assert.equal(report.value.title, '样例说明')
  assert.deepEqual(report.value.pendingParams, ['p'])
  assert.deepEqual(report.value.lowConfidence, [{ path: 'inputs.params[0].meta', confidence: 0.5 }])
  assert.equal(report.value.changesFromPrevious.length, 1)
  assert.equal(report.value.counts.nodes, 1)
  assert.equal(report.value.counts.issues, 0)
  assert.equal(report.meta.kind, 'dsa/build')

  const assessment = join(root, 'data/library', period, city, 'assessment.json')
  const treeFile = join(root, 'data/library', period, city, 'source/tree.json')
  const declined = await schemeBuild(root, state, { action: 'submit', city, period }, approve)
  assert.equal(declined.value.submitted, false)
  assert.equal(calls.length, 1)
  assert.equal(existsSync(assessment), false)
  assert.equal(existsSync(treeFile), false)

  const written = await schemeBuild(root, state, { action: 'submit', city, period }, approve)
  assert.equal(written.value.written, `data/library/${period}/${city}/assessment.json`)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].reason, approvalReason(city, period, 1, 0, written.value.written))
  assert.equal(hashOf(assessment), hashOf(join(state, 'drafts', period, city, 'assessment.json')))
  assert.equal(hashOf(treeFile), hashOf(join(root, 'reference', period, `${city}.json`)))
  assert.equal(existsSync(join(root, 'data/library/index.json')), false)
  assert.equal(existsSync(join(root, 'data/library', period, city, 'index.json')), false)

  const before = hashOf(assessment)
  const changed = await schemeBuild(root, state, {
    action: 'put', city, period, section: 'changeLog', content: [{ id: 'log', note: 'again' }],
  }, approve)
  assert.equal(changed.value.saved, true)
  const blocked = await schemeBuild(root, state, { action: 'submit', city, period }, approve)
  assert.equal(blocked.value.found, false)
  assert.match(blocked.value.error, /拒绝覆盖/)
  assert.equal(calls.length, 2)
  assert.equal(hashOf(assessment), before)

  const replaced = await schemeBuild(root, state, { action: 'submit', city, period, overwrite: true }, approve)
  assert.equal(replaced.value.written, written.value.written)
  assert.equal(calls.length, 3)
  assert.notEqual(hashOf(assessment), before)
  assert.equal(hashOf(assessment), hashOf(join(state, 'drafts', period, city, 'assessment.json')))
}))

test('merge、delete、错误的 section、不存在的城市', withTemp(async (root, state) => {
  copyGuangzhou(root)
  const period = '2000-01'
  const city = '样例'
  writeTree(root, period, city, {
    schemeIdentity: { title: 't', city, period },
    blocks: [{ kind: 'paragraph', text: '只有一段。' }],
  })
  await schemeBuild(root, state, { action: 'start', city, period }, deny)
  const first = await schemeBuild(root, state, {
    action: 'put', city, period, section: 'nodes',
    content: [{ id: 'a', name: 'old' }, { id: 'b', name: 'b' }, { id: 'c', name: 'c' }],
  }, deny)
  assert.equal(first.value.saved, true)
  assert.equal(first.value.count, 3)
  const merged = await schemeBuild(root, state, {
    action: 'put', city, period, section: 'nodes', mode: 'merge',
    content: [{ id: 'a', name: 'new' }, { id: 'd', name: 'd' }, { id: 'b', delete: true }, { name: 'no-id' }],
  }, deny)
  assert.equal(merged.value.saved, true)
  assert.equal(merged.value.count, 4)
  assert.deepEqual(draftOf(state, period, city).nodes, [
    { id: 'a', name: 'new' },
    { id: 'c', name: 'c' },
    { id: 'd', name: 'd' },
    { name: 'no-id' },
  ])
  const missingDelete = await schemeBuild(root, state, {
    action: 'put', city, period, section: 'nodes', mode: 'merge', content: [{ id: 'missing', delete: true }],
  }, deny)
  assert.equal(missingDelete.value.count, 4)

  const kept = await schemeBuild(root, state, { action: 'start', city, period }, deny)
  assert.equal(kept.value.sections.nodes, 4)
  const restarted = await schemeBuild(root, state, { action: 'start', city, period, restart: true }, deny)
  assert.equal(restarted.value.sections.nodes, 0)
  assert.equal(draftOf(state, period, city).nodes.length, 0)
  assert.ok(logOf(state, period, city).length > 2)

  const badSection = await schemeBuild(root, state, { action: 'put', city, period, section: 'format', content: {} }, deny)
  assert.equal(badSection.value.found, false)
  assert.match(badSection.value.error, /section 只能是/)
  assert.match(badSection.value.error, /outline/)
  const badMode = await schemeBuild(root, state, { action: 'put', city, period, section: 'outline', mode: 'merge', content: { items: [] } }, deny)
  assert.equal(badMode.value.found, false)
  assert.match(badMode.value.error, /merge/)
  const badType = await schemeBuild(root, state, { action: 'put', city, period, section: 'nodes', content: { id: 'a' } }, deny)
  assert.equal(badType.value.found, false)
  assert.match(badType.value.error, /必须是数组/)
  const badObject = await schemeBuild(root, state, { action: 'put', city, period, section: 'entity', content: [] }, deny)
  assert.equal(badObject.value.found, false)
  assert.match(badObject.value.error, /必须是对象/)

  const missing = await schemeBuild(root, state, { action: 'read', city: '不存在的城市', period: PERIOD }, deny)
  assert.equal(missing.value.found, false)
  assert.match(missing.value.error, /不存在的城市/)
  assert.match(missing.value.error, new RegExp(CITY))
  const omitted = await schemeBuild(root, state, { action: 'read', city: CITY, limit: 1 }, deny)
  assert.equal(omitted.value.total > 0, true)
  assert.equal(omitted.value.units.length, 1)
  const noPeriod = await schemeBuild(root, state, { action: 'read', city: CITY, period: '1999-01' }, deny)
  assert.equal(noPeriod.value.found, false)
  assert.match(noPeriod.value.error, new RegExp(PERIOD))
}))

test('实现文件不写具体考核概念', () => {
  const source = readFileSync(new URL('../../tools/src/scheme-build.ts', import.meta.url), 'utf8')
  for (const word of ['安全线', '权重项']) assert.equal(source.includes(word), false, word)
  const cities = readdirSync(join(REPO, 'reference', PERIOD)).filter(name => name.endsWith('.json')).map(name => name.slice(0, -'.json'.length))
  for (const city of cities) assert.equal(source.includes(city), false, city)
})

test('工具描述写明动作顺序，并要求先加载技能', () => {
  const source = readFileSync(join(REPO, 'tools/src/index.ts'), 'utf8')
  const start = source.indexOf("name: 'scheme_build'")
  const end = source.indexOf("name: 'render'", start)
  const block = source.slice(start, end)
  assert.ok(start > 0 && end > start)
  for (const action of ['list', 'read', 'start', 'put', 'check', 'report', 'submit', 'fields', 'bind']) assert.match(block, new RegExp(action))
  assert.match(block, /lastAction/)
  assert.match(block, /Load the scheme-build skill first/)
  assert.match(readFileSync(join(REPO, 'tools/src/tool-gates.ts'), 'utf8'), /'scheme_build'/)
  assert.match(readFileSync(join(REPO, 'tools/src/tool-gates.ts'), 'utf8'), /'scheme-build': \['admin', 'delegate'\]/)
})

test('guide 给出每一节的格式和表达式语言，只讲格式不讲考核内容', async () => {
  const { schemeBuild } = await import('../../tools/src/scheme-build.ts')
  const deny = async () => false
  const all = await schemeBuild('/nonexistent', '/nonexistent', { action: 'guide' }, deny)
  for (const name of ['outline', 'entity', 'inputs', 'nodes', 'roles', 'testCases', 'notInvolved', 'interp(', 'group_sum(', 'fail(']) assert.ok(all.value.guide.includes(name), name)
  const one = await schemeBuild('/nonexistent', '/nonexistent', { action: 'guide', section: 'roles' }, deny)
  assert.match(one.value.guide, /^roles/)
  const bad = await schemeBuild('/nonexistent', '/nonexistent', { action: 'guide', section: '不存在' }, deny)
  assert.equal(bad.value.found, false)
  assert.doesNotMatch(all.value.guide, /安全线|目标线|权重项|调分|强排|奖金|极差|准时率|广州|东莞/)
})

test('list：两个城市，一个有草稿（跳过 read，取 check），一个没有', withTemp(async (root, state) => {
  const period = '2000-06'
  const drafted = '甲城'
  const bare = '乙城'
  const checkAt = '2000-06-02T00:00:00.000Z'
  writeTree(root, '2000-01', '丙城', {})
  writeTree(root, period, bare, {})
  writeTree(root, period, drafted, {})
  const dir = join(state, 'drafts', period, drafted)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'build-log.jsonl'), [
    JSON.stringify({ at: '2000-06-01T00:00:00.000Z', action: 'read', section: null, errorCount: null }),
    JSON.stringify({ at: checkAt, action: 'check', section: null, errorCount: 4 }),
    JSON.stringify({ at: '2000-06-03T00:00:00.000Z', action: 'read', section: null, errorCount: null }),
    '',
  ].join('\n'))
  mkdirSync(join(root, 'data', 'library', period, bare), { recursive: true })
  writeFileSync(join(root, 'data', 'library', period, bare, 'assessment.json'), '{}\n')

  const listed = await schemeBuild(root, state, { action: 'list', period }, deny)
  assert.equal(listed.value.period, period)
  const names = [drafted, bare].sort((a, b) => a.localeCompare(b, 'zh'))
  assert.deepEqual(listed.value.cities.map(row => row.city), names)
  const byCity = Object.fromEntries(listed.value.cities.map(row => [row.city, row]))
  assert.deepEqual(byCity[drafted].draft, { lastAction: 'check', errorCount: 4, at: checkAt })
  assert.equal(byCity[drafted].library, false)
  assert.equal(byCity[bare].draft, null)
  assert.equal(byCity[bare].library, true)

  const latest = await schemeBuild(root, state, { action: 'list' }, deny)
  assert.equal(latest.value.period, period)
  assert.deepEqual(latest.value.cities.map(row => row.city), names)
}))

test('show：返回草稿里一节的当前内容，数组节分页', withTemp(async (root, state) => {
  const period = '2000-01'
  const city = '样例'
  writeTree(root, period, city, { schemeIdentity: { title: 't', city, period }, blocks: [{ kind: 'paragraph', text: '只有一段。' }] })
  await schemeBuild(root, state, { action: 'start', city, period }, deny)
  const nodes = Array.from({ length: 35 }, (_, i) => ({ id: `n${i}`, name: `n${i}` }))
  await schemeBuild(root, state, { action: 'put', city, period, section: 'nodes', content: nodes }, deny)
  const first = await schemeBuild(root, state, { action: 'show', city, period, section: 'nodes' }, deny)
  assert.equal(first.value.total, 35)
  assert.equal(first.value.content.length, 30)
  assert.equal(first.value.next, 30)
  const rest = await schemeBuild(root, state, { action: 'show', city, period, section: 'nodes', from: 30 }, deny)
  assert.deepEqual(rest.value.content.map(n => n.id), ['n30', 'n31', 'n32', 'n33', 'n34'])
  assert.equal(rest.value.next, null)
  const scheme = await schemeBuild(root, state, { action: 'show', city, period, section: 'scheme' }, deny)
  assert.equal(scheme.value.content.city, city)
  const bad = await schemeBuild(root, state, { action: 'show', city, period, section: 'nope' }, deny)
  assert.notEqual(bad.status, 'ok')
}))

test('fields 和 bind：合成数据源，有错或拒绝不写，批准后 list 带绑定状态', withTemp(async (root, state) => {
  // 合成数据。对象、文本和数字都是编出来的，只用来固定字段目录和绑定写入。
  const period = '2026-11'
  const city = '甲城'
  const bindFile = join(root, 'data', 'library', period, city, 'bindings.json')
  writeTree(root, period, city, { blocks: [{ kind: 'paragraph', text: '合成。' }] })
  const none = await schemeBuild(root, state, { action: 'fields', city, period }, deny)
  assert.equal(none.value.found, false)
  assert.match(none.value.error, /没有接数据源，先在数据源页面接上/)
  const closed = await schemeBuild(root, state, { action: 'fields', city, period }, deny, async () => ({ warehouse: null }))
  assert.equal(closed.value.found, false)
  assert.match(closed.value.error, /没有接数据源，先在数据源页面接上/)

  const dbPath = join(root, 'w.db')
  const db = new DatabaseSync(dbPath)
  const stationRows = Array.from({ length: 10 }, (_, i) => `('a0${i}','名${i}','${i % 2 === 0 ? '东' : '西'}','甲城')`).join(',')
  db.exec(`
    create table station (id text, name text, grp text, city text);
    insert into station values ${stationRows}, ('b01','乙站','南','乙城');
    create table weather (station_id text, dt text, code text);
    insert into weather values
      ('a00','2026-11-01','晴'),
      ('a00','2026-11-02','雨'),
      ('a01','2026-11-03','阴');
    create table note (station_id text, ym text, label text, n integer);
    insert into note values
      ('a00','2026-11','甲',1),
      ('a01','2026-11','乙',2),
      ('a02','2026-11','甲',3);
  `)
  db.close()
  const ds = openDataSource({ id: 'ds-synth', driver: 'sqlite', path: dbPath, label: '合成数仓' })
  const mappings = [
    { kind: 'entity', target: 'station', sql: 'select id as key, name as name, grp from station where city = {city} order by id' },
    { kind: 'measure', target: 'qty', table: 'fact_qty', value: 'sum(v)', keyColumn: 'station_id', dateColumn: 'dt' },
    { kind: 'measure', target: 'sealed', table: 'fact_qty', value: 'sum(v)', keyColumn: 'station_id', monthColumn: 'ym' },
    { kind: 'measure', target: 'span_sql', sql: 'select station_id as key, sum(v) as value from fact_qty where dt >= {from} and dt <= {to} group by station_id' },
    { kind: 'measure', target: 'span_daily', sql: 'select station_id as key, sum(v) as value from fact_qty where dt >= {from} and dt <= {to} group by station_id', dailySql: 'select station_id as key, dt as date, v as value from fact_qty where dt >= {from}' },
    { kind: 'day', target: 'weather', sql: 'select station_id as key, dt as date, code as value from weather', note: '文本' },
    { kind: 'day', target: 'weather_ranged', sql: 'select station_id as key, dt as date, code as value from weather where dt >= {from} and dt <= {to}' },
    { kind: 'fact', target: 'note', table: 'note', value: 'label', keyColumn: 'station_id', monthColumn: 'ym' },
    { kind: 'fact', target: 'count_note', table: 'note', value: 'n', keyColumn: 'station_id', monthColumn: 'ym' },
    { kind: 'fact', target: 'broken', table: 'no_such', value: 'x', keyColumn: 'id', monthColumn: 'ym' },
    { kind: 'param', target: 'p', rule: '规则', name: '系数', monthColumn: 'ym' },
  ]
  const lookup = async () => ({ warehouse: { id: 'ds-synth', label: '合成数仓', synthetic: true, ds, mappings } })
  try {
    const missing = await schemeBuild(root, state, { action: 'fields', city, period }, deny, lookup)
    assert.equal(missing.value.found, false)
    assert.match(missing.value.error, /城市还没入库，先 submit/)
    const missingBind = await schemeBuild(root, state, { action: 'bind', city, period, bindings: {} }, deny, lookup)
    assert.equal(missingBind.value.found, false)
    assert.match(missingBind.value.error, /城市还没入库，先 submit/)

    const spec = {
      scheme: {
        range: { from: '2026-11-01', to: '2026-11-30' },
        scope: { values: ['甲城', '乙城'] },
      },
      entity: { attributes: [{ id: '分组' }] },
      inputs: {
        measures: [
          { id: '数量', grain: 'month' },
          { id: '封存', grain: 'month' },
          { id: '区间', grain: 'month', window: { from: 'period.start', to: 'period.end' } },
        ],
        params: [{ id: '系数', origin: 'issued', per: 'entity' }],
        facts: [
          { id: '天气', grain: 'day', type: 'text', origin: 'data' },
          { id: '备注', grain: 'month', type: 'text', origin: 'data' },
          { id: '计数', grain: 'month', type: 'number', origin: 'data' },
        ],
      },
    }
    mkdirSync(join(root, 'data', 'library', period, city), { recursive: true })
    writeFileSync(join(root, 'data', 'library', period, city, 'assessment.json'), `${JSON.stringify(spec)}\n`)

    const view = await schemeBuild(root, state, { action: 'fields', city, period }, deny, lookup)
    assert.equal(view.value.source, 'ds-synth')
    assert.match(view.value.format, /dsa-bindings\/1/)
    assert.match(view.value.format, /甲城/)
    assert.equal(view.value.entity.target, 'station')
    assert.deepEqual(view.value.entity.columns.map(column => column.name), ['key', 'name', 'grp'])
    const column = name => view.value.entity.columns.find(item => item.name === name)
    assert.equal(column('name').samples.length, 8)
    assert.equal(column('name').samples[0], '名0')
    assert.equal(column('name').samples.includes('乙站'), false)
    assert.deepEqual(column('grp').samples, ['东', '西'])
    assert.equal(column('key').samples.includes('b01'), false)
    const byField = Object.fromEntries(view.value.fields.map(row => [row.field, row]))
    const flags = (field, daily, ranged) => {
      assert.equal(byField[field].daily, daily, `${field} daily`)
      assert.equal(byField[field].ranged, ranged, `${field} ranged`)
    }
    flags('qty', true, true)
    flags('sealed', false, false)
    flags('span_sql', false, true)
    flags('span_daily', true, true)
    flags('weather', true, false)
    flags('weather_ranged', true, true)
    flags('note', false, false)
    flags('count_note', false, false)
    flags('broken', false, false)
    flags('规则.系数', false, false)
    assert.equal(byField['规则.系数'].kind, 'param')
    assert.equal(byField['规则.系数'].name, '系数')
    assert.equal(byField.weather.kind, 'day')
    assert.equal(byField.weather.note, '文本')
    assert.deepEqual([...byField.weather.samples].sort(), ['晴', '雨', '阴'].sort())
    assert.deepEqual([...byField.note.samples].sort(), ['甲', '乙'].sort())
    assert.equal('samples' in byField.count_note, false)
    assert.equal('samples' in byField.broken, false)
    assert.equal(view.value.fields.some(row => row.kind === 'entity'), false)

    const table = {
      entity: 'station',
      attributes: { 分组: { column: 'grp' } },
      inputs: {
        数量: { field: 'qty' },
        封存: { field: 'sealed' },
        区间: { field: 'span_sql' },
        系数: { field: '规则.系数' },
        天气: { field: null, note: '没有这一列' },
        备注: { field: 'note' },
        计数: { field: 'count_note' },
      },
    }
    const calls = []
    const remember = evidence => async request => {
      calls.push(request)
      return evidence
    }
    const withoutParam = { ...table.inputs }
    delete withoutParam.系数
    const bad = await schemeBuild(root, state, { action: 'bind', city, period, bindings: { ...table, inputs: withoutParam } }, remember(false), lookup)
    assert.equal(bad.value.written, false)
    assert.ok(bad.value.errors.some(line => /系数/.test(line) && /没有绑定/.test(line)))
    assert.equal(calls.length, 0)
    assert.equal(existsSync(bindFile), false)

    const wrong = await schemeBuild(root, state, { action: 'bind', city, period, bindings: { ...table, source: '别的源' } }, remember(false), lookup)
    assert.equal(wrong.value.found, false)
    assert.match(wrong.value.error, /别的源/)
    assert.match(wrong.value.error, /ds-synth/)
    assert.equal(calls.length, 0)
    assert.equal(existsSync(bindFile), false)

    const declined = await schemeBuild(root, state, { action: 'bind', city, period, bindings: table }, remember(false), lookup)
    assert.equal(declined.value.written, false)
    assert.equal(declined.value.approved, false)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].reason, `写入绑定表 data/library/${period}/${city}/bindings.json`)
    assert.equal(existsSync(bindFile), false)

    const before = await schemeBuild(root, state, { action: 'list', period }, deny)
    const beforeRow = before.value.cities.find(row => row.city === city)
    assert.equal(beforeRow.library, true)
    assert.equal(beforeRow.bindings, null)

    const written = await schemeBuild(root, state, { action: 'bind', city, period, bindings: table }, remember({ ok: true }), lookup)
    assert.equal(written.value.written, true)
    assert.deepEqual(written.value.unbound, ['天气'])
    assert.ok(written.value.warnings.some(line => line.includes('天气')))
    assert.equal(calls.at(-1).reason, `写入绑定表 data/library/${period}/${city}/bindings.json`)
    const saved = JSON.parse(readFileSync(bindFile, 'utf8'))
    assert.equal(saved.format, 'dsa-bindings/1')
    assert.equal(saved.period, period)
    assert.equal(saved.city, city)
    assert.equal(saved.source, 'ds-synth')
    assert.equal(saved.inputs.天气.field, null)

    const after = await schemeBuild(root, state, { action: 'list', period }, deny)
    const afterRow = after.value.cities.find(row => row.city === city)
    assert.equal(afterRow.bindings.unbound, 1)
    assert.equal(afterRow.bindings.at, statSync(bindFile).mtime.toISOString())
  } finally {
    await ds.close()
  }
}))
