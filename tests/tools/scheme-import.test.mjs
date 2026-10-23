// scheme_import: the import pipeline (scripts/library/import-city-core.mjs), the CLI and the tool wrapper.
// Everything that writes runs on a temporary copy of the repository; the real data/library is only ever dry-run.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, test } from 'node:test'
import { promisify } from 'node:util'
import { copyWorkingRepo, formatReport, importCity, indexEntry, parseTap, removeCoverageEntry, REPO } from '../../scripts/library/import-city-core.mjs'
import { schemeImport } from '../../tools/src/scheme-import.ts'

const run = promisify(execFile)
/** Child node processes must not report into this test run. */
const childEnv = () => { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; return env }
const CITY = '上海'
const APPROVE = () => ({ outcome: 'allowed-once', via: 'test', at: '2026-10-17T00:00:00.000Z' })

/** Hash of every file below a directory, by relative path. */
function snapshot(root, files = {}) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) snapshot(full, files)
    else files[relative(REPO, full)] = createHash('sha1').update(readFileSync(full)).digest('hex')
  }
  return files
}
const realState = () => ({ ...snapshot(join(REPO, 'data/library')), 'known-issues': readFileSync(join(REPO, 'tests/library/known-issues.mjs'), 'utf8') })

/**
 * A temporary copy of the repository to import into, in which CITY (and one more city, so the coverage list is not
 * empty after the import) are "not yet imported": the library directory and the index entry are gone and the
 * coverage entry is back in the copy's known-issues.mjs. All 10 cities exist in the real repository, so this is
 * how the import path (migrate, apply decisions, test, register, drop the coverage entry) is still exercised.
 */
const OTHER = '东莞'
function tempRepo(without = [CITY, OTHER]) {
  const dir = mkdtempSync(join(tmpdir(), 'dsa-import-test-'))
  copyWorkingRepo(REPO, dir)
  const indexPath = join(dir, 'data/library/index.json')
  const index = JSON.parse(readFileSync(indexPath, 'utf8'))
  for (const city of without) rmSync(join(dir, 'data/library/2026-10', city), { recursive: true, force: true })
  writeFileSync(indexPath, `${JSON.stringify(index.filter(e => !without.some(city => e.dir === `2026-10/${city}`)), null, 2)}\n`)
  const knownPath = join(dir, 'tests/library/known-issues.mjs')
  const known = readFileSync(knownPath, 'utf8')
  assert.match(known, /const NOT_IMPORTED = \[\]/, 'the real repository has no city left to import')
  writeFileSync(knownPath, known.replace('const NOT_IMPORTED = []', `const NOT_IMPORTED = [${without.map(city => `'${city}'`).join(', ')}]`))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

describe('dry run on a repository where 上海 is not yet imported', () => {
  const t = tempRepo()
  test.after(() => t.cleanup())
  const state = () => ({ ...snapshot(join(t.dir, 'data/library')), 'known-issues': readFileSync(join(t.dir, 'tests/library/known-issues.mjs'), 'utf8') })
  const before = state()
  let report
  test('上海：迁移 → 应用决策 → 库测试 → 审核报告，不写任何文件', async () => {
    report = await importCity({ city: CITY, dryRun: true, repoRoot: t.dir })
    assert.equal(report.status, 'dry-run')
    assert.equal(report.dryRun, true)
    assert.equal(report.existing, false)
    assert.deepEqual(state(), before, 'data/library and known-issues.mjs are untouched')
  })

  test('测试数：该城市的库测试全部通过，没有失败', () => {
    assert.ok(report.tests.tests >= 30, `ran ${report.tests.tests}`)
    assert.equal(report.tests.fail, 0, report.tests.failures.join('；'))
    assert.equal(report.tests.pass + report.tests.todo + report.tests.skipped, report.tests.tests)
  })

  test('决策：39 条全部匹配（含 test-sites-excluded），没有匹配不到、多条、缺对象的', () => {
    assert.equal(report.decisions.applied, 39)
    assert.deepEqual([report.decisions.unmatched, report.decisions.ambiguous, report.decisions.missing], [[], [], []])
    assert.ok(report.decisions.newChanges > 0)
  })

  test('库与状态：173 个对象（含范围覆盖规则）；没有未解决疑点所以是 current；索引条目与库一致', () => {
    assert.equal(report.library.objects, 173)
    assert.deepEqual(report.openIssues, [])
    assert.equal(report.state, 'current')
    assert.equal(report.label, '上海合作商站点考核 2026-10')
    assert.equal(report.knownIssuesEntryRemoved, true)
  })

  test('差异表：与广州的逐处差异按小节列出，含适用区域和等级线', () => {
    assert.equal(report.diff.base, '广州')
    assert.ok(report.diff.removed > 0 && report.diff.added > 0)
    const sections = report.diff.rows.map(r => r.section).join('|')
    assert.match(sections, /适用区域/)
    assert.match(sections, /目标线和安全线/)
    const row = report.diff.rows.find(r => /目标线和安全线/.test(r.section))
    assert.ok(row.base.some(x => /100/.test(x)) && row.city.some(x => /95/.test(x)))
  })

  test('低置信度对象和迁移待办也在报告里', () => {
    assert.ok(report.lowConfidence.length > 0)
    assert.ok(report.lowConfidence.every(o => o.confidence < 0.85))
    assert.deepEqual(report.lowConfidence.map(o => o.confidence), [...report.lowConfidence.map(o => o.confidence)].sort((a, b) => a - b))
    assert.equal(report.transfer.todo.length, 1)
    assert.match(report.transfer.todo[0], /b141r1c1/)
  })

  test('终端报告含各部分', () => {
    const text = formatReport(report)
    for (const part of ['dry-run（未写入）', '测试：', '决策：应用 39 条', '低置信度对象', '与 广州 的差异', '迁移时需要人工处理']) assert.ok(text.includes(part), part)
  })
})

describe('写入：只在不是 dryRun、测试 0 失败、审批通过时', () => {
  test('三个条件都满足：写库、登记 index、删 coverage 条目；真实仓库不动', async () => {
    const before = realState()
    const t = tempRepo()
    try {
      let asked = null
      const report = await importCity({ city: CITY, dryRun: false, repoRoot: t.dir, approve: r => { asked = r; return APPROVE() }, clock: () => new Date('2026-10-18T08:00:00Z') })
      assert.equal(report.status, 'written', report.reasons.join('；'))
      assert.equal(asked.tests.fail, 0, 'approval is asked after the audit, with the report in hand')
      assert.ok(existsSync(join(t.dir, 'data/library/2026-10/上海/library.json')))
      const tree = readFileSync(join(t.dir, 'data/library/2026-10/上海/source/tree.slim.json'))
      assert.deepEqual(tree, readFileSync(join(REPO, 'reference/2026-10/上海.json')), 'tree copy is byte for byte the reference')
      const index = JSON.parse(readFileSync(join(t.dir, 'data/library/index.json'), 'utf8'))
      const entry = index.find(e => e.dir === '2026-10/上海')
      assert.deepEqual([entry.versionId, entry.state, entry.importedAt], ['xiaoxiang_partner_station:上海:2026-10', 'current', '2026-10-18T08:00:00.000Z'])
      assert.deepEqual(index.slice(0, 2).map(e => e.dir), ['2026-10/广州', '2026-10/深圳'], 'existing entries are kept')
      assert.deepEqual(Object.keys(entry), Object.keys(index[0]), 'same fields as the other entries')
      const known = readFileSync(join(t.dir, 'tests/library/known-issues.mjs'), 'utf8')
      assert.ok(!known.includes("'上海'") && known.includes("'东莞'"))
      // the imported library passes the whole suite for that city, including “已导入” and “已登记”
      const { stdout } = await run(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=上海', 'tests/library/*.test.mjs'], { cwd: t.dir, env: childEnv() })
      assert.equal(parseTap(stdout).fail, 0)
      assert.ok(parseTap(stdout).tests >= 30)
      // a second import is refused: it would throw away the decision traces and the change log
      const again = await importCity({ city: CITY, dryRun: false, repoRoot: t.dir, approve: APPROVE })
      assert.equal(again.status, 'error')
      assert.match(again.reasons[0], /已有指标库/)
    } finally { t.cleanup() }
    assert.deepEqual(realState(), before, 'the real repository was not touched')
  })

  test('未解决疑点还在：登记为 draft', async () => {
    const t = tempRepo()
    try {
      // an extra decision-free issue: drop one decision so its issue stays open
      const tablePath = join(t.dir, 'data/library/decisions/2026-10.json')
      const table = JSON.parse(readFileSync(tablePath, 'utf8'))
      // (the last decisions of the table are city-specific ones that do not apply to 上海, so take the last that does)
      const last = table.decisions.findLastIndex(d => !d.appliesTo && !d.notApplicable)
      const [dropped] = table.decisions.splice(last, 1)
      writeFileSync(tablePath, JSON.stringify(table, null, 2))
      const report = await importCity({ city: CITY, dryRun: false, repoRoot: t.dir, approve: APPROVE })
      assert.equal(report.status, 'written', report.reasons.join('；'))
      assert.equal(report.state, 'draft')
      assert.ok(report.openIssues.length >= 1, `dropped ${dropped.key}`)
      const entry = JSON.parse(readFileSync(join(t.dir, 'data/library/index.json'), 'utf8')).find(e => e.dir === '2026-10/上海')
      assert.equal(entry.state, 'draft')
      assert.equal(JSON.parse(readFileSync(join(t.dir, 'data/library/2026-10/上海/library.json'), 'utf8')).scheme.state, 'draft')
    } finally { t.cleanup() }
  })

  test('审批没通过、没有审批人、审批报错：不写', async () => {
    const t = tempRepo()
    try {
      const before = snapshot(join(t.dir, 'data/library')), known = readFileSync(join(t.dir, 'tests/library/known-issues.mjs'), 'utf8')
      for (const approve of [() => false, undefined, () => { throw new Error('no answerer') }]) {
        const report = await importCity({ city: CITY, dryRun: false, repoRoot: t.dir, ...(approve ? { approve } : {}) })
        assert.equal(report.status, 'declined')
        assert.match(report.reasons.join(' '), /没有得到审批/)
      }
      assert.deepEqual(Object.keys(snapshot(join(t.dir, 'data/library'))).length, Object.keys(before).length)
      assert.equal(readFileSync(join(t.dir, 'tests/library/known-issues.mjs'), 'utf8'), known)
      assert.ok(!existsSync(join(t.dir, 'data/library/2026-10/上海')))
    } finally { t.cleanup() }
  })

  test('测试没过：不问审批、不写', async () => {
    const t = tempRepo()
    try {
      writeFileSync(join(t.dir, 'tests/library/zz-planted.test.mjs'), "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\ntest('上海 planted failure', () => assert.fail('pinned old value'))\n")
      let asked = false
      const report = await importCity({ city: CITY, dryRun: false, repoRoot: t.dir, approve: () => { asked = true; return APPROVE() } })
      assert.equal(report.status, 'blocked')
      assert.equal(asked, false)
      assert.equal(report.tests.fail, 1)
      assert.deepEqual(report.tests.failures, ['上海 planted failure'])
      assert.match(report.reasons.join(' '), /1 个测试失败/)
      assert.ok(!existsSync(join(t.dir, 'data/library/2026-10/上海')))
    } finally { t.cleanup() }
  })

  test('dryRun 即使测试全过、有审批人也不写，也不问审批', async () => {
    const t = tempRepo()
    try {
      let asked = false
      const report = await importCity({ city: CITY, dryRun: true, repoRoot: t.dir, approve: () => { asked = true; return APPROVE() } })
      assert.equal(report.status, 'dry-run')
      assert.equal(asked, false)
      assert.ok(!existsSync(join(t.dir, 'data/library/2026-10/上海')))
    } finally { t.cleanup() }
  })
})

describe('--replace：已有指标库的城市重新导入（临时副本）', () => {
  const indexOf = dir => JSON.parse(readFileSync(join(dir, 'data/library/index.json'), 'utf8'))
  const libOf = dir => readFileSync(join(dir, 'data/library/2026-10/上海/library.json'), 'utf8')

  test('不带 replace 仍被拒绝；带 replace：同一流程，库被替换，index 条目原位替换不重复', async () => {
    const before = realState()
    const t = tempRepo([])
    try {
      const old = libOf(t.dir)
      const oldEntry = indexOf(t.dir).find(e => e.dir === '2026-10/上海')
      const refused = await importCity({ city: CITY, dryRun: false, repoRoot: t.dir, approve: APPROVE })
      assert.equal(refused.status, 'error')
      assert.match(refused.reasons[0], /--replace/)
      assert.equal(libOf(t.dir), old, 'refused: nothing written')

      let asked = null
      const report = await importCity({ city: CITY, dryRun: false, replace: true, repoRoot: t.dir, approve: r => { asked = r; return APPROVE() }, clock: () => new Date('2026-10-19T08:00:00Z') })
      assert.equal(report.status, 'written', report.reasons.join('；'))
      assert.equal(report.existing, true)
      assert.equal(asked.tests.fail, 0, 'tests ran in the temporary copy before anything was written')
      const index = indexOf(t.dir)
      assert.equal(index.length, 10)
      assert.equal(index.filter(e => e.dir === '2026-10/上海').length, 1, 'replaced, not duplicated')
      assert.deepEqual(index.map(e => e.dir), indexOf(REPO).map(e => e.dir), 'same order as before')
      const entry = index.find(e => e.dir === '2026-10/上海')
      assert.equal(entry.importedAt, '2026-10-19T08:00:00.000Z')
      assert.notEqual(entry.importedAt, oldEntry.importedAt)
      const fresh = JSON.parse(libOf(t.dir))
      assert.equal(fresh.scheme.versionId, 'xiaoxiang_partner_station:上海:2026-10')
      assert.ok(fresh.changeLog.length > 1, 'decisions were applied on the re-import')
      assert.equal(JSON.parse(old).validationIssues.length, fresh.validationIssues.length)
      assert.ok(readFileSync(join(t.dir, 'data/library/2026-10/上海/source/tree.slim.json')).equals(readFileSync(join(REPO, 'reference/2026-10/上海.json'))))
    } finally { t.cleanup() }
    assert.deepEqual(realState(), before, 'the real repository was not touched')
  })

  test('测试没过时 replace 也不写：原来的库和 index 原样保留', async () => {
    const t = tempRepo([])
    try {
      // make the temporary copy's tests fail for 上海: a decision-table entry that matches nothing
      const tablePath = join(t.dir, 'data/library/decisions/2026-10.json')
      const table = JSON.parse(readFileSync(tablePath, 'utf8'))
      table.decisions.push({ key: 'matches-nothing', match: { location: '无', originalIncludes: '无' }, decision: 'x', rationale: 'y', confidence: 0.5 })
      writeFileSync(tablePath, JSON.stringify(table, null, 2))
      const tests = join(t.dir, 'tests/library/library-values.test.mjs')
      writeFileSync(tests, `${readFileSync(tests, 'utf8')}\nimport { test as t2 } from 'node:test'\nt2('指标库 上海 · 必然失败', () => { throw new Error('boom') })\n`)
      const old = libOf(t.dir), oldIndex = readFileSync(join(t.dir, 'data/library/index.json'), 'utf8')
      const report = await importCity({ city: CITY, dryRun: false, replace: true, repoRoot: t.dir, approve: APPROVE })
      assert.equal(report.status, 'blocked')
      assert.equal(libOf(t.dir), old)
      assert.equal(readFileSync(join(t.dir, 'data/library/index.json'), 'utf8'), oldIndex)
    } finally { t.cleanup() }
  })

  test('命令行 --replace 出现在用法里并传给 importCity（--dry-run 不写）', async () => {
    const t = tempRepo([])
    try {
      const old = libOf(t.dir)
      const { stdout } = await run(process.execPath, ['scripts/library/import-city.mjs', CITY, '--replace', '--dry-run', '--json', '--repo', t.dir], { cwd: REPO, env: childEnv(), maxBuffer: 64 * 1024 * 1024 })
      const report = JSON.parse(stdout)
      assert.equal(report.replace, true)
      assert.equal(report.status, 'dry-run')
      assert.equal(libOf(t.dir), old)
    } finally { t.cleanup() }
  })
})

describe('入口检查', () => {
  test('没有方案解析树的城市、缺城市名、和基准相同、写法不对', async () => {
    assert.match((await importCity({ city: '火星' })).reasons[0], /找不到方案解析树/)
    assert.match((await importCity({ city: '' })).reasons[0], /缺少城市名/)
    assert.match((await importCity({ city: '广州' })).reasons[0], /不能和基准城市相同|已有/)
    assert.match((await importCity({ city: '../上海' })).reasons[0], /写法不对/)
    assert.match((await importCity({ city: CITY, base: '火星' })).reasons[0], /找不到基准指标库/)
  })

  test('已有的城市：预演可以（只是看看重新迁移会得到什么），真实写入被拒绝', async () => {
    const before = realState()
    const dry = await importCity({ city: '深圳', dryRun: true })
    assert.equal(dry.status, 'dry-run')
    assert.equal(dry.existing, true)
    assert.equal((await importCity({ city: '深圳', dryRun: false, approve: APPROVE })).status, 'error')
    assert.deepEqual(realState(), before)
  })
})

describe('小工具', () => {
  test('removeCoverageEntry：数组里的城市、单独写的条目、不存在的城市', () => {
    const text = "const NOT_IMPORTED = ['上海', '东莞', '中山']\n"
    assert.deepEqual(removeCoverageEntry(text, '东莞'), { text: "const NOT_IMPORTED = ['上海', '中山']\n", removed: true })
    assert.deepEqual(removeCoverageEntry("export const KNOWN = {\n  'coverage:上海': '尚未导入',\n  'x': 1,\n}\n", '上海'), { text: "export const KNOWN = {\n  'x': 1,\n}\n", removed: true })
    assert.deepEqual(removeCoverageEntry(text, '长沙'), { text, removed: false })
  })

  test('parseTap：汇总和失败名（# TODO 的不算失败）', () => {
    const tap = 'ok 1 - a\nnot ok 2 - b\nnot ok 3 - c # TODO known\n# tests 3\n# pass 1\n# fail 1\n# todo 1\n# skipped 0\n# duration_ms 12.4\n'
    assert.deepEqual(parseTap(tap), { tests: 3, pass: 1, fail: 1, todo: 1, skipped: 0, durationMs: 12, failures: ['b'] })
  })

  test('indexEntry：字段顺序与已有条目相同', () => {
    const lib = JSON.parse(readFileSync(join(REPO, 'data/library/2026-10/深圳/library.json'), 'utf8'))
    const index = JSON.parse(readFileSync(join(REPO, 'data/library/index.json'), 'utf8'))[1]
    const entry = indexEntry(lib, '2026-10', '深圳', 'current', index.importedAt)
    assert.deepEqual(entry, { ...index, logSeq: lib.changeLog.at(-1).seq })
    assert.deepEqual(Object.keys(entry), Object.keys(index))
  })
})

describe('命令行 import-city.mjs', () => {
  const cli = (...args) => run(process.execPath, ['scripts/library/import-city.mjs', ...args], { cwd: REPO, env: childEnv() }).then(r => ({ code: 0, ...r }), e => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }))

  test('--dry-run --json 输出和 importCity 一致的报告，退出码 0', async () => {
    const { code, stdout } = await cli(CITY, '--dry-run', '--json')
    assert.equal(code, 0)
    const report = JSON.parse(stdout)
    assert.equal(report.status, 'dry-run')
    assert.equal(report.decisions.applied, 39)
    assert.equal(report.tests.fail, 0)
  })

  test('一条命令导入（指向临时副本）；城市不存在时退出码 1，缺参数退出码 2', async () => {
    const t = tempRepo()
    try {
      const { code, stdout } = await cli(CITY, '--repo', t.dir)
      assert.equal(code, 0, stdout)
      assert.match(stdout, /已写入/)
      assert.ok(existsSync(join(t.dir, 'data/library/2026-10/上海/library.json')))
    } finally { t.cleanup() }
    assert.equal((await cli('火星', '--dry-run')).code, 1)
    assert.equal((await cli()).code, 2)
  })
})

describe('scheme_import 工具', () => {
  test('默认 dryRun：返回审核报告和导入卡片，不问审批', async () => {
    const before = realState()
    let asked = false
    const { value, meta } = await schemeImport(REPO, { city: CITY }, () => { asked = true; return false })
    assert.equal(asked, false)
    assert.equal(value.status, 'dry-run')
    assert.equal(value.dryRun, true)
    assert.equal(value.tests.fail, 0)
    assert.equal(value.decisions.applied, 39)
    assert.deepEqual(value.newOpenIssues, [])
    assert.ok(value.diffAgainstBase.rows.length > 0)
    // 上海 is already in the library: the dry run is a comparison, and next says so instead of inviting dryRun=false.
    assert.equal(value.existing, true)
    assert.match(value.next, /已经导入/)
    assert.match(value.next, /decision_propose/)
    assert.doesNotMatch(value.next, /dryRun=false/)
    assert.equal(meta.kind, 'dsa/import')
    assert.equal(meta.file, 'reference/2026-10/上海.json')
    assert.equal(meta.version, '上海合作商站点考核 2026-10')
    assert.equal(meta.counts.items, 17)
    assert.equal(meta.counts.weight, 9)
    assert.equal(meta.steps.length, 5)
    assert.deepEqual(meta.steps.map(s => s.state), ['warning', 'done', 'done', 'done', 'pending'])
    assert.equal(meta.items.length, 17)
    assert.equal(meta.checks[0].state, 'pass')
    assert.deepEqual(realState(), before)
  })

  test('dryRun=false 经审批写入（临时副本）；审批人拿到的是测试已通过的报告', async () => {
    const t = tempRepo()
    try {
      let seen = null
      const { value, meta } = await schemeImport(t.dir, { city: CITY, dryRun: false }, report => { seen = report; return APPROVE() })
      assert.equal(seen.tests.fail, 0)
      assert.equal(value.status, 'written')
      assert.equal(value.written.library, 'data/library/2026-10/上海/library.json')
      assert.equal(meta.steps.at(-1).state, 'done')
      assert.ok(existsSync(join(t.dir, 'data/library/2026-10/上海/library.json')))
    } finally { t.cleanup() }
  })

  test('审批被拒：不写；缺城市名与未知城市给出说明', async () => {
    const t = tempRepo()
    try {
      const { value, meta } = await schemeImport(t.dir, { city: CITY, dryRun: false }, () => false)
      assert.equal(value.status, 'declined')
      assert.equal(meta.steps.at(-1).state, 'blocked')
      assert.ok(!existsSync(join(t.dir, 'data/library/2026-10/上海')))
    } finally { t.cleanup() }
    assert.equal((await schemeImport(REPO, {}, () => false)).value.found, false)
    const unknown = await schemeImport(REPO, { city: '火星' }, () => false)
    assert.equal(unknown.value.found, false)
    assert.match(unknown.value.error, /找不到方案解析树/)
  })
})
