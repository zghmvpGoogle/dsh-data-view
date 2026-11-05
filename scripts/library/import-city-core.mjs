// 导入一个城市的指标库：迁移 → 应用决策表 → 跑该城市的库测试 → 出审核报告 → 通过后入库。
// 命令行（import-city.mjs）和 scheme_import 工具（tools/src/scheme-import.ts）共用本模块，所以两条路径对同一个
// 城市得到同一份报告、同一个库。
//
// 所有流水线步骤都在仓库的临时副本里进行（tests/、engine/、scripts/、reference/、data/library），真正的
// data/library 只有在同时满足三个条件时才会被写入：不是 dryRun、该城市的库测试 0 失败、审批通过（approve）。
// 写入内容：data/library/<period>/<城市>/（library.json 和 source/tree.slim.json）、index.json 的登记条目
// （有未解决疑点为 draft，否则 current）、tests/library/known-issues.mjs 里该城市的 coverage 条目（删除）。
import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { archiveSuperseded, chooseBase, superseded } from './lifecycle.mjs'

const run = promisify(execFile)

/** 仓库根目录：本文件在 scripts/library/ 下。 */
export const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')

/** 置信度低于它的对象列入审核报告（抽取指南：被 open warning 疑点引用的上限 0.85）。 */
export const LOW_CONFIDENCE = 0.85

/** 临时副本里带上的目录和文件：流水线脚本、测试、引擎、方案解析树和指标库。 */
const COPY = ['tests', 'engine', 'scripts', 'reference', 'fixtures', 'package.json']
const KINDS = ['entities', 'measures', 'metrics', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules']

const clip = (text, n = 160) => { const s = String(text ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n)}…` : s }
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)

/** 把仓库复制到临时目录：不带 node_modules、.git，也不带提案（提案只属于真实库）。 */
export function copyWorkingRepo(repoRoot, dir) {
  const skip = src => !/(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(src)
  for (const name of COPY) if (existsSync(join(repoRoot, name))) cpSync(join(repoRoot, name), join(dir, name), { recursive: true, filter: skip })
  cpSync(join(repoRoot, 'data/library'), join(dir, 'data/library'), { recursive: true, filter: src => skip(src) && !/[\\/]data[\\/]library[\\/]proposals([\\/]|$)/.test(src) })
}

/** index.json 的登记条目，字段与已有条目一致。 */
export function indexEntry(lib, period, city, state, now) {
  const s = lib.scheme
  return {
    versionId: s.versionId, label: s.label, schemeId: s.id, subject: s.subject, scope: s.scope, period: s.period,
    range: s.range, dir: `${period}/${city}`, state, logSeq: lib.changeLog.at(-1)?.seq ?? 0, importedAt: now,
  }
}

/** index.json with `entry` registered: an existing entry for the same directory is replaced in place (never duplicated), a new one is appended. */
export function withEntry(index, entry) {
  return index.some(e => e.dir === entry.dir) ? index.map(e => (e.dir === entry.dir ? entry : e)) : [...index, entry]
}

/**
 * 从 known-issues.mjs 的文本里去掉某城市的 coverage 条目：既处理 `NOT_IMPORTED = [...]` 数组，也处理单独写的
 * `'coverage:城市': ...` 行。
 * @returns {{ text: string, removed: boolean }}
 */
export function removeCoverageEntry(text, city) {
  let removed = false
  let out = text.replace(/(const NOT_IMPORTED = \[)([^\]]*)(\])/, (all, head, body, tail) => {
    const items = body.split(',').map(s => s.trim()).filter(Boolean)
    const kept = items.filter(s => s.replace(/^['"]|['"]$/g, '') !== city)
    if (kept.length === items.length) return all
    removed = true
    return `${head}${kept.join(', ')}${tail}`
  })
  out = out.replace(new RegExp(`^[ \\t]*['"]coverage:${city}['"]:.*\\n`, 'm'), () => { removed = true; return '' })
  return { text: out, removed }
}

/** 解析 `node --test --test-reporter=tap` 的汇总。 */
export function parseTap(stdout) {
  const n = name => Number(new RegExp(`^# ${name}\\s+(\\d+)`, 'm').exec(stdout)?.[1] ?? 0)
  const failures = [...stdout.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map(m => m[1]).filter(name => !/# TODO/.test(name))
  return { tests: n('tests'), pass: n('pass'), fail: n('fail'), todo: n('todo'), skipped: n('skipped'), durationMs: Math.round(n('duration_ms')), failures: [...new Set(failures)] }
}

/** 跑某城市的库测试（工作副本里的 tests/library）。 */
async function runLibraryTests(cwd, city) {
  const args = ['--test', '--test-reporter=tap', `--test-name-pattern=${city}`, 'tests/library/*.test.mjs']
  let stdout = ''
  // Started from inside `node --test` (our own tests), the child would report into the parent run instead of printing.
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  try { ({ stdout } = await run(process.execPath, args, { cwd, env, maxBuffer: 64 * 1024 * 1024, timeout: 5 * 60_000 })) } catch (error) { stdout = String(error.stdout ?? '') }
  return parseTap(stdout)
}

/** 与基准城市的逐处差异，按小节分组（城市名已遮盖），每组最多 `perSection` 条。 */
function diffTable(schemeDiff, city, base, basePeriod, period, perSection = 3, maxSections = 30) {
  const { removed, added } = schemeDiff(city, base, basePeriod, period)
  const sections = [...new Set([...removed, ...added].map(u => u.section))]
  const text = u => clip(u.text, 120)
  return {
    base, basePeriod, removed: removed.length, added: added.length, sections: sections.length,
    rows: sections.slice(0, maxSections).map(section => ({
      section: section || '（开头）',
      base: removed.filter(u => u.section === section).slice(0, perSection).map(u => `${u.address} ${text(u)}`),
      city: added.filter(u => u.section === section).slice(0, perSection).map(u => `${u.address} ${text(u)}`),
    })),
    truncated: sections.length > maxSections,
  }
}

/** 库的规模、未解决疑点和低置信度对象。 */
function libraryFacts(lib) {
  const counts = Object.fromEntries(KINDS.map(k => [k, lib[k].length]))
  const objects = [...KINDS.flatMap(k => lib[k].map(object => ({ kind: k, object }))), ...(lib.aggregation ? [{ kind: 'aggregation', object: lib.aggregation }] : [])]
  const open = lib.validationIssues.filter(i => i.status !== 'resolved')
  const opened = new Map()
  for (const issue of open) for (const ref of issue.refs ?? []) opened.set(ref, [...(opened.get(ref) ?? []), issue.id])
  const lowConfidence = objects
    .filter(({ object }) => typeof object.meta?.confidence === 'number' && object.meta.confidence < LOW_CONFIDENCE)
    .map(({ kind, object }) => ({ id: object.id, kind, name: object.name ?? object.item ?? object.id, confidence: object.meta.confidence, issues: opened.get(object.id) ?? [] }))
    .sort((a, b) => a.confidence - b.confidence || a.id.localeCompare(b.id))
  return {
    counts, objects: objects.length, testCases: lib.testCases.length, sourceBlocks: lib.sourceBlocks.length, issues: lib.validationIssues.length,
    openIssues: open.map(i => ({ id: i.id, kind: i.kind, severity: i.severity, location: i.location, problem: clip(i.problem, 200), refs: i.refs ?? [] })),
    lowConfidence,
    unreferencedLowConfidence: lowConfidence.filter(o => o.confidence < 0.7 && !o.issues.length).map(o => o.id),
  }
}

/**
 * 导入一个城市。
 * @param {object} options
 * @param {string} options.city - 目标城市，需要有 reference/<period>/<城市>.json。
 * @param {string} [options.period] - 方案期间，默认 reference/ 下最新的期间。
 * @param {string} [options.base] - 结构参照城市。不给时自动选：同一城市更早月份的库（有的话），否则同月份的广州。
 * @param {string} [options.basePeriod] - 参照库的期间；给了 base 没给它时取 `period`。data/library/<basePeriod>/<base> 必须存在。
 * @param {boolean} [options.dryRun=true] - 只出报告，不写入。
 * @param {boolean} [options.replace=false] - 该城市已有指标库时重新导入并替换（流程不变：临时副本里迁移、应用决策表、跑测试，通过后才写入；index.json 里原条目被替换，不重复）。
 *   不带它时已有指标库的城市拒绝导入。
 * @param {(report: object) => Promise<object | false> | object | false} [options.approve] - 写入前的审批：返回假值或抛错表示不批准；
 *   返回的对象作为审批证据记入结果。不给 approve 就不写入。
 * @param {string} [options.repoRoot] - 数据仓库根目录，默认本文件所在仓库；测试里传临时副本。
 * @param {boolean} [options.keepWork=false] - 保留临时副本（调试用）。
 * @param {() => Date} [options.clock]
 * @returns {Promise<object>} 审核报告：status 为 `dry-run`、`written`、`blocked`（测试没过）、`declined`（审批没过或没有审批）或 `error`。
 */
/** 没有给 period 时用的期间：reference/ 下至少有一个城市已有库的最新期间（方案已到、一个库都没建的月份跳过）；都没建时取最新期间。 */
export function latestReferencePeriod(repoRoot = REPO) {
  const dir = join(repoRoot, 'reference')
  const all = existsSync(dir) ? readdirSync(dir).filter(name => /^\d{4}-\d{2}$/.test(name)).sort() : []
  const built = period => readdirSync(join(dir, period)).filter(f => f.endsWith('.json'))
    .some(f => existsSync(join(repoRoot, 'data/library', period, f.replace(/\.json$/, ''), 'library.json')))
  return [...all].reverse().find(built) ?? all.at(-1)
}

export async function importCity({ city, period, base, basePeriod, dryRun = true, replace = false, approve, repoRoot = REPO, keepWork = false, clock = () => new Date() }) {
  const startedAt = Date.now()
  period ??= latestReferencePeriod(repoRoot)
  if (base === undefined) ({ base, basePeriod } = chooseBase({ libraryRoot: join(repoRoot, 'data/library'), city, period }))
  else basePeriod ??= period
  const report = { city, period, base, basePeriod, dryRun, replace, status: 'error', state: null, reasons: [], existing: false }
  const fail = reason => { report.reasons.push(reason); return report }

  if (!city) return fail('缺少城市名')
  if (!/^[^/\\.\s]+$/.test(city) || !/^[\w.-]+$/.test(period) || !/^[^/\\.\s]+$/.test(base) || !/^[\w.-]+$/.test(basePeriod)) return fail('城市、期间或基准城市的写法不对')
  if (!existsSync(join(repoRoot, 'reference', period, `${city}.json`))) return fail(`找不到方案解析树 reference/${period}/${city}.json`)
  if (!existsSync(join(repoRoot, 'data/library', basePeriod, base, 'library.json'))) return fail(`找不到基准指标库 data/library/${basePeriod}/${base}/library.json`)
  if (city === base && period === basePeriod) return fail('目标城市不能和基准城市相同')
  const indexPath = join(repoRoot, 'data/library/index.json')
  const realIndex = readJson(indexPath)
  const versionDir = join(repoRoot, 'data/library', period, city)
  report.existing = existsSync(join(versionDir, 'library.json')) || realIndex.some(e => e.dir === `${period}/${city}`)
  if (report.existing && !dryRun && !replace) return fail(`${city} 在 ${period} 已有指标库。重新导入会丢掉决策痕迹和变更日志；要修正请走决策提案（decision_propose），不要覆盖；确需从方案原文重新迁移（迁移脚本或决策表变了）请加 --replace。`)

  const work = mkdtempSync(join(tmpdir(), 'dsa-import-'))
  try {
    copyWorkingRepo(repoRoot, work)
    const workCityDir = join(work, 'data/library', period, city)
    rmSync(workCityDir, { recursive: true, force: true })
    writeJson(join(work, 'data/library/index.json'), realIndex.filter(e => e.dir !== `${period}/${city}`))

    // 1. 迁移
    const transferReport = join(work, 'transfer-report.json')
    try {
      await run(process.execPath, ['scripts/library/transfer.mjs', city, '--base', base, '--period', period, '--base-period', basePeriod, '--report', transferReport], { cwd: work, maxBuffer: 64 * 1024 * 1024 })
    } catch (error) { return fail(`迁移失败：${clip(error.stderr || error.message, 400)}`) }
    const transfer = readJson(transferReport)
    report.transfer = {
      sourceRefs: transfer.statusCounts,
      todo: transfer.manual.filter(m => m.level === 'todo').map(m => `[${m.group}] ${m.text}`),
      check: transfer.manual.filter(m => m.level === 'check').length,
    }

    // 2. 应用决策表（和 apply-decisions.mjs 同一个模块，同样读写工作副本里的库）
    const libPath = join(workCityDir, 'library.json')
    const lib = readJson(libPath)
    const table = readJson(join(work, 'data/library/decisions', `${period}.json`))
    const { applyDecisions } = await import(pathToFileURL(join(repoRoot, 'scripts/library/apply-decisions-core.mjs')).href)
    const applied = applyDecisions({ lib, table, period })
    report.needsReview = applied.report.needsReview
    writeJson(libPath, lib)
    const facts = libraryFacts(lib)
    report.decisions = {
      applied: applied.applied, newChanges: applied.newChanges,
      unmatched: applied.report.unmatched, ambiguous: applied.report.ambiguous, missing: applied.report.missing,
      // scheme numbers read from this month's text; `before` is the value carried from the base library
      parameters: applied.report.parameters,
    }
    const { openIssues, lowConfidence, ...rest } = facts
    report.library = rest
    report.openIssues = openIssues
    report.lowConfidence = lowConfidence

    // 3. 登记和 known-issues（在工作副本里，让“已导入”“已登记”两项测试按真实流程检查）
    const state = openIssues.length ? 'draft' : 'current'
    report.state = state
    report.supersedes = superseded([...realIndex.filter(e => e.dir !== `${period}/${city}`), { dir: `${period}/${city}`, period, state }], `${period}/${city}`).map(e => e.versionId)
    report.label = lib.scheme.label
    report.scoringRules = lib.scoringRules.map(r => ({ name: r.item ?? r.id, category: r.category, weight: r.weight ?? undefined, template: r.template, confidence: r.meta?.confidence ?? 0, open: facts.lowConfidence.find(o => o.id === r.id)?.issues.length ? true : openIssues.some(i => (i.refs ?? []).includes(r.id)) }))
    const now = clock().toISOString()
    const entry = indexEntry(lib, period, city, state, now)
    writeJson(join(work, 'data/library/index.json'), withEntry(realIndex, entry))
    const knownPath = join(work, 'tests/library/known-issues.mjs')
    const knownBefore = readFileSync(knownPath, 'utf8')
    const known = removeCoverageEntry(knownBefore, city)
    writeFileSync(knownPath, known.text)
    report.knownIssuesEntryRemoved = known.removed

    // 4. 测试和差异
    report.tests = await runLibraryTests(work, city)
    const { schemeDiff } = await import(pathToFileURL(join(work, 'tests/library/scheme-diff.mjs')).href)
    report.diff = diffTable(schemeDiff, city, base, basePeriod, period)

    // 5. 结论
    const testsOk = report.tests.tests > 0 && report.tests.fail === 0
    if (!testsOk) report.reasons.push(report.tests.tests === 0 ? '没有跑到任何该城市的测试' : `${report.tests.fail} 个测试失败：${report.tests.failures.join('；')}`)
    if (dryRun) { report.status = 'dry-run'; report.reasons.push('dryRun：只出报告，没有写入'); return report }
    if (!testsOk) { report.status = 'blocked'; return report }

    let approval = null
    try { approval = approve ? await approve(report) : false } catch (error) { report.reasons.push(`审批失败：${error instanceof Error ? error.message : String(error)}`) }
    if (!approval) { report.status = 'declined'; report.reasons.push('没有得到审批，没有写入'); return report }
    report.approval = approval

    // 6. 写入真实库；任何一步失败就恢复
    const realKnownPath = join(repoRoot, 'tests/library/known-issues.mjs')
    const realKnownBefore = readFileSync(realKnownPath, 'utf8')
    const freshIndex = readJson(indexPath)
    // --replace: keep the old directory aside until everything is written, so a failure puts it back.
    const aside = report.existing && existsSync(versionDir) ? mkdtempSync(join(tmpdir(), 'dsa-replaced-')) : null
    if (aside) cpSync(versionDir, aside, { recursive: true })
    const restore = () => {
      rmSync(versionDir, { recursive: true, force: true })
      if (aside) cpSync(aside, versionDir, { recursive: true })
    }
    try {
      if (aside) rmSync(versionDir, { recursive: true, force: true })
      mkdirSync(versionDir, { recursive: true })
      cpSync(workCityDir, versionDir, { recursive: true })
      writeJson(indexPath, withEntry(freshIndex, entry))
      writeFileSync(realKnownPath, removeCoverageEntry(realKnownBefore, city).text)
      // 新版本是 current 时，同一城市更早月份的库归档（只改状态；失败时 archiveSuperseded 已按字节恢复）
      report.archived = archiveSuperseded({ libraryRoot: join(repoRoot, 'data/library'), dir: entry.dir, now }).archived
    } catch (error) {
      restore()
      writeJson(indexPath, freshIndex)
      writeFileSync(realKnownPath, realKnownBefore)
      return fail(`写入失败，已恢复：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      if (aside) rmSync(aside, { recursive: true, force: true })
    }
    report.status = 'written'
    report.written = { library: `data/library/${period}/${city}/library.json`, tree: `data/library/${period}/${city}/source/tree.slim.json`, index: entry, knownIssuesEntryRemoved: removeCoverageEntry(realKnownBefore, city).removed }
    return report
  } finally {
    report.durationMs = Date.now() - startedAt
    if (keepWork) report.workDir = work
    else rmSync(work, { recursive: true, force: true })
  }
}

/** 终端里的审核报告。 */
export function formatReport(report) {
  const out = []
  const line = (...parts) => out.push(parts.join(''))
  const head = { 'dry-run': 'dry-run（未写入）', written: '已写入', blocked: '未写入：测试没过', declined: '未写入：没有审批', error: '出错' }[report.status] ?? report.status
  const baseName = report.basePeriod === report.period ? report.base : `${report.basePeriod} ${report.base}`
  line(`导入 ${report.city}（${report.period}，参照 ${baseName}）：${head}`)
  if (report.needsReview?.length) line(`  需重审的决策 ${report.needsReview.length} 条（未应用，对应疑点保持 open）：${report.needsReview.join('、')}`)
  if (report.supersedes?.length) line(`  成为 current 后会归档：${report.supersedes.join('、')}`)
  if (report.archived?.length) line(`  已归档：${report.archived.join('、')}`)
  for (const r of report.reasons) line(`  - ${r}`)
  if (report.status === 'error' && !report.tests) return out.join('\n')
  if (report.existing) line(report.replace ? (report.status === 'written' ? '  注意：该城市已有指标库，已被重新迁移的结果替换' : '  注意：该城市已有指标库，本次要替换它，但没有写入（原库保持不变）') : '  注意：该城市已有指标库，本次只是重新迁移的预演（真正替换请加 --replace）')
  const t = report.tests
  line(`\n测试：${t.tests} 项，通过 ${t.pass}，失败 ${t.fail}，待办 ${t.todo}${t.failures.length ? `\n  失败：${t.failures.join('；')}` : ''}`)
  const d = report.decisions
  line(`决策：应用 ${d.applied} 条，新增变更记录 ${d.newChanges} 条；匹配不到 ${d.unmatched.length}、匹配到多条 ${d.ambiguous.length}、缺对象或原文 ${d.missing.length}`)
  for (const [title, list] of [['匹配不到疑点', d.unmatched], ['匹配到多条疑点', d.ambiguous], ['缺对象或原文', d.missing]]) if (list.length) line(`  ${title}：\n${list.map(x => `    - ${x}`).join('\n')}`)
  const lib = report.library
  line(`库：${lib.objects} 个对象，${lib.testCases} 个用例，${lib.issues} 条疑点，未解决 ${report.openIssues.length} 条 → 状态 ${report.state}`)
  if (report.openIssues.length) line(`\n新出现的未解决疑点（${report.openIssues.length}）\n${report.openIssues.map(i => `  - #${i.id} ${i.severity} ${i.kind} @${i.location}：${i.problem}`).join('\n')}`)
  const shown = report.lowConfidence.slice(0, 10)
  line(`\n低置信度对象（< ${LOW_CONFIDENCE}，${report.lowConfidence.length} 个，按置信度从低到高列前 ${shown.length} 个；< 0.7 且没有 open 疑点说明的 ${report.library.unreferencedLowConfidence.length} 个）${shown.length ? `\n${shown.map(o => `  - ${o.id} ${o.name} ${o.confidence}${o.issues.length ? `（疑点 ${o.issues.map(n => `#${n}`).join(' ')}）` : ''}`).join('\n')}` : ''}`)
  line(`\n与 ${baseName} 的差异：${baseName} 独有 ${report.diff.removed} 处，${report.city} 独有 ${report.diff.added} 处，涉及 ${report.diff.sections} 个小节`)
  for (const row of report.diff.rows) {
    line(`  [${row.section}]`)
    for (const x of row.base) line(`    − ${x}`)
    for (const x of row.city) line(`    + ${x}`)
  }
  if (report.diff.truncated) line('  …（只列前几个小节，完整清单用 node tests/library/scheme-diff.mjs）')
  if (report.transfer?.todo.length) line(`\n迁移时需要人工处理（${report.transfer.todo.length}）\n${report.transfer.todo.map(x => `  - ${x}`).join('\n')}`)
  line(`\n耗时 ${report.durationMs} ms`)
  return out.join('\n')
}
