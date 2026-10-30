// 新月份流程：解析树 → golden → 同城上月对比 → 复制决策表并标“需重审” → 逐城市导入 → 报告。
// 命令行（new-month.mjs）和测试（tests/monthly/rehearsal.test.mjs）共用本模块。
//
// 谁变了算“需重审”：对决策表里每条决策、每个它适用的城市，在上月的库里找到它匹配的疑点，满足任一条就标记——
//   1. 疑点的 original 原文在本月方案里找不到了（措辞或数字变了）；
//   2. 决策补丁改的对象（patches 的 target、copy 的 from.target）引用的原文，在本月方案里变了。
// 年月、城市名在比较时遮盖。没变的决策原样沿用；引擎口径（interpretations）整体沿用。
import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { copyWorkingRepo, importCity, REPO } from './import-city-core.mjs'
import { cityOf } from './lifecycle.mjs'
import { clauseReview } from '../../engine/src/executors.ts'

const run = promisify(execFile)
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
const norm = text => (text ?? '').replace(/\s+/g, '')
const clip = (text, n = 120) => { const s = String(text ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n)}…` : s }

/** 字符二元组的 Dice 相似度，用来给变化的原文配对。 */
function similarity(a, b) {
  const grams = text => { const m = new Map(); for (let i = 0; i < text.length - 1; i++) m.set(text.slice(i, i + 2), (m.get(text.slice(i, i + 2)) ?? 0) + 1); return m }
  const ga = grams(a), gb = grams(b)
  let common = 0
  for (const [g, n] of ga) common += Math.min(n, gb.get(g) ?? 0)
  const total = Math.max(a.length - 1, 0) + Math.max(b.length - 1, 0)
  return total ? (2 * common) / total : 0
}

/** 新旧文字里最像的一对：旧文字 `text` 对应的被删单元和新增单元。 */
function pairChange(text, removed, added) {
  const best = (list, target) => list.map(u => ({ u, score: similarity(u.key, target) })).sort((a, b) => b.score - a.score)[0]
  const before = best(removed, norm(text))
  if (!before || before.score < 0.3) return null
  const after = best(added.filter(u => u.section === before.u.section).concat(added), before.u.key)
  return { before: before.u, after: after && after.score >= 0.3 ? after.u : null }
}

const KINDS = ['entities', 'measures', 'metrics', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules']

/**
 * 一个城市上月→本月，每条决策是否要重审。
 * @returns {Map<string, object[]>} 决策 key → 差异说明（空数组表示沿用）。上月库里没有匹配的疑点或决策不适用于该城市的不在其中。
 */
export function decisionChanges({ prevLib, table, diff, prevText, nextText, masked }) {
  const out = new Map()
  const city = prevLib.scheme.versionId.split(':')[1]
  const removedAddresses = new Set(diff.removed.map(u => u.address))
  const objects = new Map([...KINDS.flatMap(kind => prevLib[kind]), ...(prevLib.aggregation ? [prevLib.aggregation] : [])].map(o => [o.id, o]))
  const blocks = new Map(prevLib.sourceBlocks.map(b => [b.id, b]))
  const gone = text => { const key = masked(text); return key.length > 0 && prevText.includes(key) && !nextText.includes(key) }

  for (const decision of table.decisions) {
    if (decision.notApplicable?.[city] || (decision.appliesTo && !decision.appliesTo.includes(city))) continue
    const issue = prevLib.validationIssues.find(i => norm(i.location) === norm(decision.match.location) && norm(i.original).includes(norm(decision.match.originalIncludes)))
    if (!issue) continue
    const changes = []
    if (gone(issue.original)) {
      const pair = pairChange(masked(issue.original), diff.removed, diff.added)
      changes.push({ city, what: '疑点原文', object: `#${issue.id}`, before: clip(issue.original), after: pair?.after ? clip(pair.after.text) : '（本月方案里没有对应的原文）' })
    }
    const targets = [...new Set((decision.patches ?? []).flatMap(p => [p.target, p.from?.target]).filter(Boolean))]
    for (const id of targets) {
      for (const sourceId of objects.get(id)?.meta?.source ?? []) {
        const block = blocks.get(sourceId)
        if (!block) continue
        const key = masked(block.text)
        const address = sourceId.replace(/_\d+$/, '')
        // 短文字、纯数字的引用（表格里的一个数）在别处可能同样出现：按地址上的单元是否被改判断
        const short = key.length < 8 || /^[-\d.,%‰*X×]+$/.test(key)
        const changed = short ? removedAddresses.has(address) : gone(block.text)
        if (!changed) continue
        const unit = diff.removed.find(u => u.address === address) ?? pairChange(key, diff.removed, diff.added)?.before
        // 表格里的数改了，单元还在原地址：直接取同地址的新增单元；其余按相似度配对
        const now = diff.added.find(u => u.address === address) ?? (unit ? pairChange(unit.key, [unit], diff.added)?.after : null)
        changes.push({ city, what: '对象原文', object: id, source: sourceId, before: clip(unit?.text ?? block.text), after: now ? clip(now.text) : '（本月方案里没有对应的原文）' })
      }
    }
    out.set(decision.key, changes)
  }
  return out
}

/** 复制上月决策表为本月：变化的决策标 review，其余沿用。 */
export function carryDecisionTable({ prevTable, period, from, changes, now }) {
  const table = structuredClone(prevTable)
  table.period = period
  table.carriedFrom = { period: from, at: now }
  const summary = { carried: [], needsReview: [], inactive: [] }
  for (const decision of table.decisions) {
    delete decision.review; delete decision.reviewCities; delete decision.reviewDiff
    const perCity = [...changes.entries()].map(([city, map]) => [city, map.get(decision.key)])
    const changed = perCity.filter(([, list]) => list?.length)
    if (changed.length) {
      decision.review = '需重审'
      decision.reviewCities = changed.map(([city]) => city)
      decision.reviewDiff = changed.flatMap(([, list]) => list)
      summary.needsReview.push(decision.key)
    } else if (perCity.some(([, list]) => list)) summary.carried.push(decision.key)
    else summary.inactive.push(decision.key)
  }
  return { table, summary }
}

const importedCities = (index, period) => index.filter(e => e.period === period).map(e => cityOf(e.dir))

/**
 * 新月份完整流程。
 * @param {object} options
 * @param {string} options.period - 新期间，reference/<period>/ 必须已有各城市的方案解析树。
 * @param {string} [options.from] - 上月期间，默认 index.json 里早于 period 的最新期间。
 * @param {string[]} [options.cities] - 只处理这些城市，默认 reference/<period>/ 下全部。
 * @param {boolean} [options.dryRun] - 全部在仓库的临时副本里进行，真实仓库不变。
 * @param {boolean} [options.force] - 决策表或库已存在时重来（覆盖决策表，--replace 重新导入）。
 * @param {string} [options.repoRoot] - 仓库根目录，测试里传临时副本。
 */
export async function newMonth({ period, from, cities, dryRun = false, force = false, repoRoot = REPO, clock = () => new Date(), log = () => {} }) {
  const report = { period, from: null, dryRun, cities: [], golden: null, decisions: null, notes: [] }
  if (!/^\d{4}-\d{2}$/.test(period ?? '')) throw new Error('期间写法应为 YYYY-MM')
  const treeDir = join(repoRoot, 'reference', period)
  if (!existsSync(treeDir)) throw new Error(`找不到方案解析树目录 reference/${period}/`)
  const index = readJson(join(repoRoot, 'data/library/index.json'))
  from ??= [...new Set(index.map(e => e.period))].filter(p => p < period).sort().at(-1)
  if (!from) throw new Error(`index.json 里没有早于 ${period} 的期间，没有可迁移的上月库`)
  report.from = from
  const prevTablePath = join(repoRoot, 'data/library/decisions', `${from}.json`)
  if (!existsSync(prevTablePath)) throw new Error(`找不到上月决策表 data/library/decisions/${from}.json`)
  const tablePath = join(repoRoot, 'data/library/decisions', `${period}.json`)
  if (existsSync(tablePath) && !force) throw new Error(`data/library/decisions/${period}.json 已存在：新月份流程会复制上月决策表，覆盖前请加 --force`)

  let root = repoRoot
  let temp = null
  if (dryRun) {
    temp = mkdtempSync(join(tmpdir(), 'dsa-new-month-'))
    copyWorkingRepo(repoRoot, temp)
    for (const extra of ['library-host', 'tools', 'guards', 'skills']) if (existsSync(join(repoRoot, extra))) cpSync(join(repoRoot, extra), join(temp, extra), { recursive: true, filter: s => !/node_modules/.test(s) })
    root = temp
    report.notes.push('dry-run：全部在临时副本里进行，真实仓库没有改动')
  }
  try {
    const treeCities = (await import(pathToFileURL(join(root, 'tests/library/scheme.mjs')).href)).treeCities(period)
    const wanted = cities?.length ? cities : treeCities
    const unknown = wanted.filter(c => !treeCities.includes(c))
    if (unknown.length) throw new Error(`reference/${period}/ 下没有这些城市的方案：${unknown.join('、')}`)

    // 1. golden
    await run(process.execPath, ['tests/library/scheme.mjs', '--write', '--period', period], { cwd: root, maxBuffer: 64 * 1024 * 1024 })
    report.golden = `tests/library/golden-${period}.json`
    log(`golden 已生成：${report.golden}`)

    // 2. 同城上月 → 本月的方案对比
    const scheme = await import(pathToFileURL(join(root, 'tests/library/scheme.mjs')).href)
    const diffMod = await import(pathToFileURL(join(root, 'tests/library/scheme-diff.mjs')).href)
    const changes = new Map()
    const perCity = new Map()
    const prevTable = readJson(join(root, 'data/library/decisions', `${from}.json`))
    for (const city of wanted) {
      const entry = { city, period, hasPrev: existsSync(join(root, 'data/library', from, city, 'library.json')) }
      perCity.set(city, entry)
      if (!entry.hasPrev) { entry.diff = null; continue }
      const diff = diffMod.schemeDiff(city, city, from, period)
      entry.diff = { removed: diff.removed.length, added: diff.added.length, sections: [...new Set([...diff.removed, ...diff.added].map(u => u.section))].length, units: { removed: diff.removed.map(u => ({ address: u.address, section: u.section, text: clip(u.text, 160) })), added: diff.added.map(u => ({ address: u.address, section: u.section, text: clip(u.text, 160) })) } }
      // 3. 哪些决策要重审
      const prevLib = readJson(join(root, 'data/library', from, city, 'library.json'))
      const text = tree => diffMod.sectioned(tree).map(u => u.key).join('')
      changes.set(city, decisionChanges({ prevLib, table: prevTable, diff, prevText: text(scheme.loadTree(city, from)), nextText: text(scheme.loadTree(city, period)), masked: diffMod.masked }))
    }

    // 3. 决策表
    const { table, summary } = carryDecisionTable({ prevTable, period, from, changes, now: clock().toISOString() })
    mkdirSync(join(root, 'data/library/decisions'), { recursive: true })
    writeJson(join(root, 'data/library/decisions', `${period}.json`), table)
    report.decisions = { ...summary, interpretations: table.interpretations?.length ?? 0, review: table.decisions.filter(d => d.review).map(d => ({ key: d.key, cities: d.reviewCities, diff: d.reviewDiff })) }
    log(`决策表已复制：沿用 ${summary.carried.length} 条，需重审 ${summary.needsReview.length} 条`)

    // 4. 导入：有上月库的城市先导入（参照上月同城），其余参照本月广州
    const order = [...wanted].sort((a, b) => Number(perCity.get(b).hasPrev) - Number(perCity.get(a).hasPrev))
    for (const city of order) {
      const entry = perCity.get(city)
      const existing = importedCities(readJson(join(root, 'data/library/index.json')), period).includes(city)
      const result = await importCity({ city, period, dryRun: false, replace: existing && force, repoRoot: root, clock, approve: () => ({ outcome: 'allowed-once', via: 'new-month', at: clock().toISOString() }) })
      entry.import = result
      if (result.status === 'written') {
        const lib = readJson(join(root, 'data/library', period, city, 'library.json'))
        const pendingKeys = new Set(result.needsReview ?? [])
        // 等重审的疑点：需重审决策匹配的疑点；其余没解决的是本月新出现的
        const waiting = new Set(table.decisions.filter(d => pendingKeys.has(d.key)).flatMap(d => lib.validationIssues
          .filter(i => i.status !== 'resolved' && norm(i.location) === norm(d.match.location)).map(i => i.id)))
        const open = lib.validationIssues.filter(i => i.status !== 'resolved')
        entry.newIssues = open.filter(i => !waiting.has(i.id)).map(i => ({ id: i.id, kind: i.kind, location: i.location, problem: clip(i.problem, 160) }))
        entry.awaitingReview = open.filter(i => waiting.has(i.id)).map(i => ({ id: i.id, kind: i.kind, location: i.location }))
        entry.needsReview = [...pendingKeys]
        // 执行器所依据的原文变了（数字不算）：引擎代码要有人复核，复核后 node scripts/engine/clause-fingerprints.mjs --write
        entry.clauseReview = clauseReview(lib)
        entry.state = result.state
      }
      log(`${city}：${result.status}`)
    }
    report.cities = wanted.map(c => perCity.get(c))
    const missing = treeCities.filter(c => !wanted.includes(c))
    if (missing.length) report.notes.push(`未处理（reference/${period}/ 有方案，没有库）：${missing.join('、')}；全部导入前 coverage 测试会报这些城市`)
    report.index = readJson(join(root, 'data/library/index.json')).filter(e => e.period === period || e.period === from).map(e => ({ versionId: e.versionId, state: e.state }))
    return report
  } finally {
    if (temp) { report.workDir = undefined; rmSync(temp, { recursive: true, force: true }) }
  }
}

/** 终端里的新月份报告。 */
export function formatMonthReport(report) {
  const out = []
  const line = (...parts) => out.push(parts.join(''))
  line(`新月份 ${report.period}（上月 ${report.from}）${report.dryRun ? ' [dry-run]' : ''}`)
  for (const note of report.notes) line(`  - ${note}`)
  line(`golden：${report.golden}`)
  const d = report.decisions
  line(`决策表：沿用 ${d.carried.length} 条，需重审 ${d.needsReview.length} 条，本月没有触发的 ${d.inactive.length} 条；引擎口径 ${d.interpretations} 条沿用`)
  for (const r of d.review) {
    line(`  需重审 ${r.key}（${r.cities.join('、')}）`)
    for (const x of r.diff) line(`    ${x.city} ${x.what} ${x.object}：${x.before}  →  ${x.after}`)
  }
  for (const c of report.cities) {
    const r = c.import
    line(`\n== ${c.city} ==`)
    if (!r || r.status !== 'written') { line(`  导入失败：${r?.status}；${(r?.reasons ?? []).join('；')}`); continue }
    const t = r.tests
    line(`  参照 ${r.basePeriod === r.period ? '' : `${r.basePeriod} `}${r.base}；状态 ${r.state}；测试 ${t.tests} 项，通过 ${t.pass}，失败 ${t.fail}`)
    line(`  决策：应用 ${r.decisions.applied} 条，需重审 ${c.needsReview.length} 条${c.needsReview.length ? `（${c.needsReview.join('、')}）` : ''}`)
    const moved = (r.decisions.parameters ?? []).filter(p => p.before !== null && p.before !== p.value)
    if (moved.length) line(`  方案参数变了：${moved.map(p => `${p.key} ${p.before} → ${p.value}`).join('、')}`)
    if (c.clauseReview?.length) line(`  执行器所依据的条款已变化，需工程复核（结算批次不能发布）：${c.clauseReview.map(x => `${x.object}（${x.executor}）`).join('、')}`)
    line(`  疑点：新出现 ${c.newIssues.length} 条，等重审 ${c.awaitingReview.length} 条`)
    for (const i of c.newIssues) line(`    + #${i.id} ${i.kind} @${i.location}：${i.problem}`)
    if (c.diff) {
      line(`  方案差异：上月独有 ${c.diff.removed} 处，本月独有 ${c.diff.added} 处，涉及 ${c.diff.sections} 个小节`)
      for (const u of c.diff.units.removed.slice(0, 6)) line(`    − ${u.address} ${u.text}`)
      for (const u of c.diff.units.added.slice(0, 6)) line(`    + ${u.address} ${u.text}`)
    } else line('  没有上月库，参照同月广州导入')
    if (r.archived?.length) line(`  已归档：${r.archived.join('、')}`)
  }
  line(`\n版本状态：${(report.index ?? []).map(e => `${e.versionId.split(':').slice(1).join(' ')}=${e.state}`).join('；')}`)
  return out.join('\n')
}
