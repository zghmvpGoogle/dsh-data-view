#!/usr/bin/env node
// 指标库迁移脚本：把一个已有城市的指标库（默认广州）迁移成另一个城市的草稿。
//
// 用法
//   node scripts/library/transfer.mjs <目标城市> [--base 广州] [--period 2026-10] [--base-period <期间>]
//        [--dry-run] [--force] [--strict] [--out <目录>] [--report <json 文件>]
//
// 读取
//   data/library/<base-period>/<base>/library.json   结构参照（对象粒度、命名、模板）；--base-period 默认等于 --period，
//                                                    新月份导入时用同一城市的上月库（--base <同城> --base-period <上月>）
//   reference/<period>/<目标城市>.json               目标城市的方案解析树（唯一事实来源）
// 写出（--dry-run 时只在终端输出）
//   data/library/<period>/<目标城市>/library.json    指标库草稿
//   data/library/<period>/<目标城市>/source/tree.slim.json   解析树的逐字节副本
//   （目录 source/ 里已有 <城市>_*.pdf 时，scheme.source.file / pdf 写它的相对路径，否则为 null）
// 已有的 library.json 不会被覆盖（会丢掉人工修改），除非加 --force。--strict：清单里有“需要人工处理”项时退出码为 1。
//
// 做什么（对应 docs/library-extraction-guide.md）
//   1. 重新定位每个原文引用：按 base 引用的文字在目标树里重新找地址（relocate.mjs，城市名遮盖、
//      忽略空白），写入新地址、目标树中的原文摘录和目标城市的节号。找不到的不猜，列入清单。
//   2. 对象的 meta.source、疑点 source、用例 source 一律换成新地址。
//   3. 重置：scheme 身份字段；所有 meta.status = pending；疑点全部 open 且不带 resolution；
//      changeLog 只留一条 import 记录；去掉分析师写入的字段（scopeNote、weightScale、
//      overrides 的 when/effect 等：base 的 changeLog 里 origin=analyst 且 before=null 的新增字段）。
//      分析师改过的已有字段无法还原，列入清单。
//   4. formula.display 由 formula.ast 生成（formula-display.mjs）。
//   5. 月度评级与奖惩的 machine 按目标原文重建，计权单量按原文写（配送完成单量 →
//      completed_delivery_orders），不沿用 base 的值。
//   6. 数值从目标原文重新读取（schemeFacts + 目标树里被重新定位的单元格）：主考核表的权重、分值区间、
//      0/80/100 档，等级线，基础奖励、倍数、强排扣罚，奖金包城市范围。和 base 不同的地方单独列出。
//   7. 置信度：以 base 值为先验（同一模板的措辞，清晰程度相同）；被 open 疑点引用的对象设上限
//      （error 0.7、warning 0.85）；引用的原文改了数字而脚本没有自动重读的，每处扣 0.05（最多 0.15）。
//   8. 疑点：逐条核对 original 是否仍在目标原文里，改写其中的城市名，全部 open 且不带 resolution，重新
//      从 1 编号；奖金包范围与适用区域不一致、等级线有空白时自动新增疑点；整节不存在的疑点删除。
//   9. 内置自检（和 tests/library 同一批规则）：引用能定位且逐字、没有 `_n` 后缀的引用等于整格原文、
//      对象都有引用、没有目标原文里不存在的城市名、展示式写全度量、用例能执行。自检不过的进“需要人工处理”。
//  10. 合并单元格整格引用（第 3 轮）：base 引用的是整个单元，而目标树把它并进了更长的单元时，引用目标的整个单元；
//      只有 base 本来就只引一部分时才用 `_n` 后缀（relocate.mjs 的 widen / registerPieces）。
//  11. 按目标原文改写的疑点叙述（第 3 轮）：等级线范围（5.5 的数值）、奖金包与奖惩总金额公式里的“其他项”、
//      新城名单与适用区域的交集、目标没有 5.6 时的极差豁免措辞；并自动新增：适用区域有“不包含…”时的范围疑点、
//      等级线间距明显不同的疑点。奖惩总金额公式从目标原文生成，不沿用 base。
//
// 做不到的（一律进“需要人工处理”清单，脚本不替人判断）
//   - 目标树里找不到的引用；引用的单元被拆开、合并或改了数字（脚本会定位并标注，但措辞、数值要人核）。
//   - 自由文本（定义、filter、condition、疑点叙述）里和城市、数值有关的措辞；脚本只替换
//     能在原文里唯一找到的句子（公式、疑点 original），疑点叙述中的城市名只做机械替换并提示核对。
//   - base 里没有的新条款；目标城市原文删掉的条款（例外：整节都不存在、且引用一处也找不到的覆盖规则与疑点，
//     例如宁波没有 5.6 补充规则，脚本会删除“极差占比豁免”并在清单里说明）。
//   - 疑点是否仍然成立。脚本逐条核对 original 是否还在目标原文里，但最终由人判断。
//   - 置信度的最终评估、test case 的期望值（规则参数变化时需要人重算，脚本只报告执行失败的用例）。
//
// 终端输出
//   “需要人工处理”（todo）：必须有人读目标原文后处理。
//   “已自动处理，请抽查”（check）：脚本做了改写，但依据是文字匹配，抽查即可。

if (process.argv.includes('--write')) {
  // tests/library/scheme.mjs treats --write as "rewrite golden-<period>.json" when imported.
  console.error('不支持 --write 参数。')
  process.exit(2)
}

import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve as resolvePath } from 'node:path'
import { formulaDisplay } from './formula-display.mjs'
import { Relocator, registerPieces } from './relocate.mjs'

const { buildGolden, latestPeriod, loadTree, norm, parseValue, resolve, ROOT, schemeFacts, units } = await import('../../tests/library/scheme.mjs')
const { astRefs, EVALUATED, exprText, sameScore, score } = await import('../../tests/library/library.mjs')

// ---------------------------------------------------------------- arguments

function usage(message) {
  if (message) console.error(message)
  console.error('用法：node scripts/library/transfer.mjs <目标城市> [--base 广州] [--period 2026-10] [--base-period <期间>] [--dry-run] [--force] [--strict] [--out <目录>] [--report <json>]')
  process.exit(2)
}

function parseArgs(argv) {
  const opts = { city: null, base: '广州', period: null, basePeriod: null, dryRun: false, force: false, strict: false, out: null, report: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => argv[++i] ?? usage(`${arg} 缺少参数值`)
    if (arg === '--base') opts.base = value()
    else if (arg === '--period') opts.period = value()
    else if (arg === '--base-period') opts.basePeriod = value()
    else if (arg === '--out') opts.out = value()
    else if (arg === '--report') opts.report = value()
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--force') opts.force = true
    else if (arg === '--strict') opts.strict = true
    else if (arg.startsWith('--')) usage(`未知参数 ${arg}`)
    else if (!opts.city) opts.city = arg
    else usage(`多余的参数 ${arg}`)
  }
  if (!opts.city) usage()
  opts.period ??= latestPeriod()
  return opts
}

const opts = parseArgs(process.argv.slice(2))
const { city, base, period } = opts
const basePeriod = opts.basePeriod ?? period

// ---------------------------------------------------------------- constants

/** Collections whose objects carry `meta` (same list as tests/library/library.mjs metaObjects). */
const KINDS = ['entities', 'measures', 'metrics', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules']
const CATEGORY = { 权重项: 'weight', 调分项: 'adjust', 调级项: 'grade' }
/** Which measure a scheme's "weighting unit" wording means. Unknown wording is left for a human. */
const MEASURE_BY_TEXT = { 配送完成单量: 'completed_delivery_orders' }
/** Analyst edits recorded in the base changeLog that are NOT carried over (status, resolutions, machine are reset or rebuilt). */
const RESET_BY_IMPORT = /^(meta\.status|status|resolution)$|^machine/
/** Ceiling for the confidence of an object that an open issue refers to. */
const ISSUE_CAP = { error: 0.7, warning: 0.85 }
const NON_EXACT_PENALTY = 0.05

// ---------------------------------------------------------------- report buffers

const manual = []
const todo = (group, text) => manual.push({ level: 'todo', group, text })
const check = (group, text) => manual.push({ level: 'check', group, text })

// ---------------------------------------------------------------- load

const baseDir = join(ROOT, 'data/library', basePeriod, base)
const baseLibPath = join(baseDir, 'library.json')
if (!existsSync(baseLibPath)) usage(`找不到 base 指标库：${baseLibPath}`)
const refPath = join(ROOT, 'reference', period, `${city}.json`)
if (!existsSync(refPath)) usage(`找不到目标城市的方案解析树：${refPath}`)
const outDir = opts.out ? resolvePath(opts.out) : join(ROOT, 'data/library', period, city)
const outLibPath = join(outDir, 'library.json')
if (!opts.dryRun && existsSync(outLibPath) && !opts.force) usage(`${outLibPath} 已存在。重新迁移会丢掉人工修改；确认要覆盖请加 --force，或用 --dry-run 只看清单。`)

const baseLib = JSON.parse(readFileSync(baseLibPath, 'utf8'))
const baseTreeCopy = join(baseDir, 'source/tree.slim.json')
const baseTree = JSON.parse(readFileSync(existsSync(baseTreeCopy) ? baseTreeCopy : join(ROOT, 'reference', basePeriod, `${base}.json`), 'utf8'))
const tree = loadTree(city, period)
const treeBytes = readFileSync(refPath)
const baseFacts = schemeFacts(baseTree)
const facts = schemeFacts(tree)
const lib = structuredClone(baseLib)

if (facts.applicable.cities.length === 0) todo('范围', '目标原文里没有找到“本方案适用于：…”，scheme.scope 需要人工填写')

const eachObject = (library, fn) => {
  for (const kind of KINDS) for (const object of library[kind]) fn(object, kind)
  if (library.aggregation) fn(library.aggregation, 'aggregation')
}
const objectIndex = new Map()
eachObject(lib, (object, kind) => objectIndex.set(object.id, { object, kind }))
const getObject = id => objectIndex.get(id)?.object

// ---------------------------------------------------------------- 1. analyst fields

/** Delete a key anywhere inside a value (used for scopeNote, which only an analyst writes). */
function deleteKeyDeep(value, key, found = []) {
  if (Array.isArray(value)) value.forEach(item => deleteKeyDeep(item, key, found))
  else if (value && typeof value === 'object') {
    if (key in value) { found.push(value[key]); delete value[key] }
    Object.values(value).forEach(item => deleteKeyDeep(item, key, found))
  }
  return found
}

// Fields an analyst ADDED (changeLog origin=analyst, before=null) are not carried over: they record
// decisions about the base city's open issues. Fields an analyst CHANGED cannot be undone here (the
// earlier value is only in the log), so they are listed for a human to re-check.
const stripped = []
const edited = new Map()
for (const entry of baseLib.changeLog) {
  if (entry.origin !== 'analyst' || RESET_BY_IMPORT.test(entry.field) || entry.field.startsWith('meta.')) continue
  const target = getObject(entry.target)
  const issueId = /^validationIssues\[(\d+)\]$/.exec(entry.target)?.[1]
  if (!target) {
    if (issueId) edited.set(`疑点 #${issueId} 的 ${entry.field}`, entry.reason)
    continue
  }
  const path = entry.field.split('.')
  let holder = target
  for (const part of path.slice(0, -1)) holder = holder?.[part]
  if (entry.before === null && !/[\[\]]/.test(entry.field)) {
    if (holder && path.at(-1) in holder) { delete holder[path.at(-1)]; stripped.push(`${entry.target}.${entry.field}（${entry.reason}）`) }
  } else edited.set(`${entry.target}.${entry.field}`, entry.reason)
}
const scopeNotes = deleteKeyDeep(lib, 'scopeNote')
if (scopeNotes.length) stripped.push(`scopeNote × ${scopeNotes.length}`)
for (const line of stripped) check('已去掉分析师写入的字段', line)
for (const [what, reason] of edited) todo('分析师改过的内容', `base 的 ${what} 曾由分析师修改（${String(reason).slice(0, 80)}）；迁移沿用了改后的值，需按目标原文核对`)

// ---------------------------------------------------------------- 2. relocate source quotes

const names = [...new Set([
  ...Object.values(buildGolden(period).cities).flatMap(f => [f.city, ...f.applicable.cities]),
  base, city, ...baseFacts.applicable.cities, ...facts.applicable.cities,
])].filter(Boolean)
const relocator = new Relocator(baseTree, tree, names)

const baseBlocks = new Map(baseLib.sourceBlocks.map(block => [block.id, block]))
const cited = new Set()
eachObject(baseLib, object => object.meta.source?.forEach(id => cited.add(id)))
baseLib.validationIssues.forEach(issue => issue.source?.forEach(id => cited.add(id)))
baseLib.testCases.forEach(tc => tc.source?.forEach(id => cited.add(id)))

/** baseId → {status, pieces, note} */
const results = new Map()
for (const id of cited) {
  const registered = baseBlocks.get(id)
  const text = registered?.text ?? resolve(baseTree, id)
  if (!registered) todo('原文引用', `base 库引用了未登记在 sourceBlocks 的地址 ${id}`)
  results.set(id, text === undefined ? { status: 'unresolved', pieces: [], note: `base 树里没有 ${id}` } : relocator.locate(id, text))
}

/** Cite target units directly (used by issues the script adds itself). Returns the key to pass to newIds. */
function citeTarget(key, address) {
  const text = resolve(tree, address)
  if (text === undefined) return null
  results.set(key, { status: 'exact', pieces: [{ unit: address, text, whole: true }] })
  return key
}

// Citations for issues added further below must be registered before the registry is built,
// and only when such an issue is going to be written.
const sameCities = (a, b) => [...a].sort().join() === [...b].sort().join()
const poolScopeDiffers = facts.bonusPool.cities.length > 0 && facts.applicable.cities.length > 0 && !sameCities(facts.bonusPool.cities, facts.applicable.cities)
const blankGrades = facts.gradeLines.lines.filter(line => line.target === null && line.safety === null)
const autoCites = { pool: null, gradeHeader: null, gradeRows: [], scope: null, gradeRange: [], gradeSpread: [] }
if (poolScopeDiffers && facts.bonusPool.address) autoCites.pool = citeTarget('auto:pool', facts.bonusPool.address)
if (blankGrades.length && facts.gradeLines.address) {
  autoCites.gradeHeader = citeTarget('auto:grade-header', `${facts.gradeLines.address}r0c1`)
  const block = tree.blocks[Number(facts.gradeLines.address.slice(1))]
  facts.gradeLines.lines.forEach((line, i) => {
    if (line.target !== null || line.safety !== null) return
    const cell = block.cells.find(c => c.r === i + 1 && c.c === 0)
    if (cell) autoCites.gradeRows.push(citeTarget(`auto:grade-${line.grade}`, `${facts.gradeLines.address}r${cell.r}c${cell.c}`))
  })
}

// ---- grade lines: the range quoted in the total-score issue, and lines whose gap to the target is out of line
const filledLines = facts.gradeLines.lines.filter(line => typeof line.target === 'number' && typeof line.safety === 'number')
const gradeCell = (line, column) => {
  if (!facts.gradeLines.address) return null
  const row = facts.gradeLines.lines.indexOf(line) + 1
  const address = `${facts.gradeLines.address}r${row}c${column}`
  const expected = column === 1 ? line.target : line.safety
  return parseValue(resolve(tree, address) ?? '') === expected ? address : null
}
/** Highest target line and lowest safety line of this scheme's own table (first grade wins a tie). */
const gradeExtremes = (() => {
  if (!filledLines.length) return null
  const top = filledLines.reduce((best, line) => (line.target > best.target ? line : best))
  const bottom = filledLines.reduce((best, line) => (line.safety < best.safety ? line : best))
  return { top, bottom }
})()
if (gradeExtremes) {
  for (const [line, column] of [[gradeExtremes.top, 1], [gradeExtremes.bottom, 2]]) {
    const address = gradeCell(line, column)
    if (address) autoCites.gradeRange.push(citeTarget(`auto:grade-range-${line.grade}-${column}`, address))
    else todo('疑点', `等级线表里 ${line.grade} 级的${column === 1 ? '目标线' : '安全线'}单元格没有定位到，总分计分原则疑点引用的数值需要人工核对`)
  }
}
/**
 * Grades whose target-minus-safety gap is at least twice the median gap of the other grades.
 * Needs at least three filled grades; the median keeps two odd neighbours from hiding each other.
 */
const oddGapLines = (() => {
  if (filledLines.length < 3) return []
  const median = values => { const sorted = [...values].sort((a, b) => a - b); const mid = sorted.length >> 1; return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2 }
  return filledLines.filter(line => {
    const others = filledLines.filter(other => other !== line).map(other => other.target - other.safety)
    const gap = line.target - line.safety
    return gap > 0 && gap >= 2 * median(others)
  })
})()
if (oddGapLines.length) {
  for (const line of oddGapLines) for (const column of [1, 2]) {
    const address = gradeCell(line, column)
    if (address) autoCites.gradeSpread.push(citeTarget(`auto:grade-spread-${line.grade}-${column}`, address))
  }
}

// ---- scope sentence with an exclusion clause ("本方案适用于：上海，不包含测试站点（…）")
const scopeUnit = facts.applicable.address ? units(tree).find(u => u.address === facts.applicable.address) : null
const scopeExclusion = (() => {
  const m = scopeUnit && /[,，]?(不包含|不包括|不含)([^（(，,。；;]+)(?:[（(]([^）)]*)[）)])?/.exec(norm(scopeUnit.text).replace(/^本方案适用于[:：]/, ''))
  return m ? { verb: m[1], what: m[2], note: m[3] ?? '', sentence: scopeUnit.text.trim() } : null
})()
if (scopeExclusion) autoCites.scope = citeTarget('auto:scope', scopeUnit.address)

// ---- the new-city list in 老城/新城名单, and which of this scheme's cities are on it
const newCityList = (() => {
  const unit = units(tree).find(u => /当前新城[:：]/.test(norm(u.text)))
  const m = unit && /当前新城[:：]([^；;。]+)/.exec(norm(unit.text))
  return m ? m[1].split(/[、，,]/).filter(Boolean) : []
})()
const newCitiesInScope = facts.applicable.cities.filter(name => newCityList.includes(name))

const registry = registerPieces(results, relocator)

const unresolved = new Map() // baseId → owners
const nonExact = []          // {owner, id, status, note, ids}
/** Map base source ids to target ids, noting whatever is not an exact relocation. */
function newIds(ids, owner) {
  const out = []
  for (const id of ids ?? []) {
    const result = results.get(id)
    if (!result || result.status === 'unresolved') {
      unresolved.set(id, [...(unresolved.get(id) ?? []), owner])
      continue
    }
    const mapped = registry.ids.get(id) ?? []
    for (const nid of mapped) if (!out.includes(nid)) out.push(nid)
    if (!['exact', 'fragment'].includes(result.status)) nonExact.push({ owner, id, status: result.status, note: result.note, ids: mapped })
  }
  return out
}

eachObject(lib, object => { object.meta.source = newIds(object.meta.source, object.id) })

// ---------------------------------------------------------------- 3. scheme identity

function parsePeriod() {
  const re = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*至\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/
  for (const block of tree.blocks) {
    const m = block.kind === 'paragraph' ? re.exec(block.text) : null
    if (m) {
      const iso = (y, mo, d) => `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      return { from: iso(m[1], m[2], m[3]), to: iso(m[4], m[5], m[6]) }
    }
  }
  return null
}

// The original PDF, when the library directory holds it next to the tree copy (relative path, never absolute).
const pdfDir = join(outDir, 'source')
const pdfs = existsSync(pdfDir) ? readdirSync(pdfDir).filter(name => name.startsWith(`${city}_`) && name.endsWith('.pdf')) : []
const pdfName = pdfs.length === 1 ? pdfs[0] : null

const now = new Date().toISOString()
const parsedRange = parsePeriod()
const range = parsedRange ?? baseLib.scheme.range
if (!parsedRange) todo('范围', '目标原文里没有解析出“考核周期”，scheme.range 沿用了 base 的值，请核对')
const scopeValues = facts.applicable.cities
lib.scheme = {
  id: baseLib.scheme.id,
  versionId: `${baseLib.scheme.id}:${city}:${period}`,
  label: `${scopeValues.join('、')}合作商站点考核 ${period}`,
  title: tree.schemeIdentity?.title ?? baseLib.scheme.title,
  period,
  effectiveFrom: range.from,
  state: 'draft',
  source: { file: pdfName, sha256: createHash('sha256').update(treeBytes).digest('hex'), tree: 'source/tree.slim.json', pdf: pdfName ? `source/${pdfName}` : null },
  extractedAt: now,
  extractedBy: 'dsa-subagent',
  issuer: tree.schemeIdentity?.brand ?? baseLib.scheme.issuer,
  subject: baseLib.scheme.subject,
  scope: { entity: 'city', values: scopeValues },
  range,
}
for (const override of lib.overrides) if (override.validity) override.validity = period

// ---------------------------------------------------------------- 4. numbers from the target scheme

const diffs = [] // differences between target and base values, listed for the analyst
const noteDiff = (what, before, after) => {
  if (JSON.stringify(before) !== JSON.stringify(after)) diffs.push(`${what}：base ${JSON.stringify(before)} → 目标 ${JSON.stringify(after)}`)
}

// ---- main table: category, weight, score range, 0/80/100 anchors
const rows = new Map(facts.mainTable.items.map(item => [item.item, item]))
const scoreRangeOf = text => { const m = /^\[(-?[\d.]+),(-?[\d.]+)\]$/.exec(text); return m ? [Number(m[1]), Number(m[2])] : null }
const parseExpr = text => {
  if (text === 'X') return { param: 'X' }
  const m = /^X\*(\d+(?:\.\d+)?)$/.exec(text)
  return m ? { op: 'mul', args: [{ param: 'X' }, Number(m[1])] } : null
}
const anchorColumns = anchors => {
  const sorted = [...anchors].sort((a, b) => a.score - b.score)
  const pairs = [['t0', sorted[0]], ['t100', sorted.at(-1)]]
  if (sorted.length === 3) pairs.push(['t80', sorted[1]])
  return pairs
}

const handled = new Set() // `${owner}|${baseId}`: relocated cells whose numbers the script re-read itself

for (const rule of lib.scoringRules) {
  const row = rows.get(norm(rule.item))
  if (!row) { todo('考核项', `计分规则「${rule.item}」在目标主考核表里没有对应行，需要人工决定删除或改名`); continue }
  const before = { category: rule.category, weight: rule.weight, scoreRange: rule.scoreRange }
  rule.category = CATEGORY[row.category]
  rule.weight = rule.category === 'weight' ? Number(row.score) : null
  rule.scoreRange = rule.category === 'adjust' ? scoreRangeOf(row.score) : null
  if (rule.category === 'adjust' && !rule.scoreRange) todo('考核项', `「${rule.item}」的分值区间“${row.score}”无法解析`)
  noteDiff(`「${rule.item}」类别/权重/分值区间`, before, { category: rule.category, weight: rule.weight, scoreRange: rule.scoreRange })

  if (rule.template === 'daily_breach_penalty' && typeof row.t100 === 'number') {
    noteDiff(`「${rule.item}」日阈值`, rule.params.threshold, row.t100)
    rule.params.threshold = row.t100
  }
  if (!rule.params?.anchors) {
    if (rule.template !== 'daily_breach_penalty' && ['t0', 't80', 't100'].some(column => row[column] !== null)) todo('数值', `「${rule.item}」目标主表的 0/80/100 档有值（${row.t0}/${row.t80}/${row.t100}），库里的模板（${rule.template}）没有锚点`)
    continue
  }
  const covered = new Set()
  for (const [column, anchor] of anchorColumns(rule.params.anchors)) {
    covered.add(column)
    const want = row[column]
    if (want === null) {
      if (typeof anchor.value === 'number') todo('数值', `「${rule.item}」${column} 档：库里是 ${anchor.value}，目标主表为空（“-”）`)
      continue
    }
    if (typeof want === 'number') {
      if (typeof anchor.value === 'number') { noteDiff(`「${rule.item}」${column} 锚点`, anchor.value, want); anchor.value = want }
      else todo('数值', `「${rule.item}」${column} 档：目标主表有数值 ${want}，库里锚点是参数/表达式 ${exprText(anchor.value)}`)
    } else if (exprText(anchor.value) !== want) {
      const parsed = parseExpr(want)
      if (parsed) { noteDiff(`「${rule.item}」${column} 锚点`, exprText(anchor.value), want); anchor.value = parsed } else todo('数值', `「${rule.item}」${column} 档：目标主表“${want}”，库里是 ${exprText(anchor.value)}`)
    }
  }
  for (const column of ['t0', 't80', 't100']) {
    if (!covered.has(column) && row[column] !== null) todo('数值', `「${rule.item}」目标主表的 ${column} 档有值（${row[column]}），库里的计分锚点没有这一档`)
  }
}
for (const [name, row] of rows) {
  if (!lib.scoringRules.some(rule => norm(rule.item) === name)) todo('考核项', `目标主表有「${row.item}」，库里没有对应的计分规则`)
}
const weightSum = lib.scoringRules.filter(rule => rule.category === 'weight').reduce((sum, rule) => sum + rule.weight, 0)
if (lib.aggregation) { noteDiff('权重合计', lib.aggregation.weightSum, weightSum); lib.aggregation.weightSum = weightSum }

// ---- targets that cite a cell of the main table are re-read from the relocated cell
const baseMainBlock = baseFacts.mainTable.address
for (const target of lib.targets) {
  const baseTarget = baseLib.targets.find(t => t.id === target.id)
  const cellId = baseTarget.meta.source.find(id => baseMainBlock && new RegExp(`^${baseMainBlock}r\\d+c[456]$`).test(id))
  if (!cellId || target.valueKind === 'param_view') continue
  const result = results.get(cellId)
  const address = registry.ids.get(cellId)?.[0]
  const cellText = address ? resolve(tree, address) : undefined
  if (cellText === undefined) continue // already listed as unresolved
  const value = parseValue(cellText)
  if (value === null) { todo('数值', `目标值 ${target.id}：引用的主表单元格 ${address} 现在是“${cellText.trim()}”，库里是 ${JSON.stringify(target.value)}`); continue }
  if (target.valueKind === 'constant' && typeof value === 'number') {
    noteDiff(`目标值 ${target.id}`, target.value, value)
    target.value = value
    if (result.status === 'changed') handled.add(`${target.id}|${cellId}`)
  } else if (target.valueKind === 'expression' && typeof value === 'string') {
    if (exprText(target.value) !== value) {
      const parsed = parseExpr(value)
      if (parsed) { noteDiff(`目标值 ${target.id}`, exprText(target.value), value); target.value = parsed } else todo('数值', `目标值 ${target.id}：原文“${value}”，库里是 ${exprText(target.value)}`)
    }
    if (result.status === 'changed') handled.add(`${target.id}|${cellId}`)
  } else todo('数值', `目标值 ${target.id}：原文单元格 ${address} = “${cellText.trim()}”，与库里的类型（${target.valueKind}）对不上`)
}

// ---- grade lines
const gradeRule = lib.gradeRules.find(rule => rule.id === 'grade_monthly')
if (gradeRule) {
  const groupKey = Object.keys(gradeRule.lines?.[0]?.group ?? { 站点难度: 1 })[0]
  const filled = facts.gradeLines.lines.filter(line => line.target !== null || line.safety !== null)
  const want = filled.map(line => ({ group: { [groupKey]: line.grade }, targetLine: line.target, safetyLine: line.safety }))
  const show = lines => lines.map(line => `${Object.values(line.group).join('')} ${line.targetLine}/${line.safetyLine}`).join('，')
  noteDiff('等级线（目标线/安全线）', show(gradeRule.lines), show(want))
  gradeRule.lines = want
  if (filled.some(line => typeof line.target !== 'number' || typeof line.safety !== 'number')) todo('数值', '等级线表里有只填了一半的行（目标线或安全线为空），库里按原文写了 null，请核对')
  for (const id of baseLib.gradeRules.find(rule => rule.id === 'grade_monthly').meta.source) {
    if (results.get(id)?.status === 'changed') handled.add(`grade_monthly|${id}`)
  }
}

// ---- grade/payout machine templates, rebuilt from the target scheme
const weightMeasure = MEASURE_BY_TEXT[facts.bonusPool.measure]
if (!weightMeasure || !lib.measures.some(m => m.id === weightMeasure)) todo('评级与奖惩', `目标原文奖金包的计权单量是“${facts.bonusPool.measure}”，没有对应的度量，machine.weight 需要人工填写`)
const parsedRankShare = (() => {
  const text = [...tree.blocks.flatMap(b => b.kind === 'list' ? b.items.map(i => i.text) : [b.text ?? ''])].map(norm).find(t => t.includes('强排位置区间'))
  const m = text && /强排位置区间[【\[]0[，,](\d+(?:\.\d+)?)%[】\]]/.exec(text)
  return m ? Number(m[1]) / 100 : null
})()
if (parsedRankShare === null) todo('评级与奖惩', '目标原文里没有解析出“强排位置区间【0，xx%】”，grade_monthly.machine.params.rankShare 沿用 base，请核对')
const rankShare = parsedRankShare ?? baseLib.gradeRules.find(r => r.id === 'grade_monthly')?.machine?.params?.rankShare ?? null
const multiples = facts.payout.multiples
const penalty = facts.payout.penalty
if (!multiples || !penalty) todo('评级与奖惩', '目标原文的奖励倍数或强排扣罚没有解析出来，payout_allocation / payout_penalty 需要人工填写')

// "一半或一半以上分布在前x%" in the boundary clause is where the 0.5 of rank_penalty comes from.
const boundaryText = norm(tree.blocks.flatMap(b => b.kind === 'list' ? b.items.map(i => i.text) : [b.text ?? '']).find(t => norm(t).includes('一半或一半以上分布在前')) ?? '')
const frontIfAtLeast = boundaryText ? 0.5 : (baseLib.payoutRules.find(r => r.id === 'payout_penalty')?.machine?.params?.frontIfAtLeast ?? null)
if (!boundaryText) todo('评级与奖惩', '目标原文里没有“一半或一半以上分布在前x%”的分界条款，rank_penalty 的 frontIfAtLeast 沿用 base，请核对')

/** Machine blocks follow the shape of the base library (proposal lp-53c4ecd53bad). */
const machines = {
  grade_monthly: { template: 'lines_rank', weight: weightMeasure, params: { above: '优秀', rankTop: '良好', rankRest: '合格', below: '极差', rankShare } },
  payout_bonus_pool: { template: 'per_unit_pool', weight: weightMeasure, gradeRule: 'grade_monthly', params: { perUnit: facts.payout.basePerOrder }, omits: [] },
  payout_allocation: { template: 'allocate_by_multiple', weight: weightMeasure, gradeRule: 'grade_monthly', params: { multiples: { 优秀: multiples?.[0], 良好: multiples?.[1], 合格: multiples?.[2] } } },
  payout_penalty: { template: 'rank_penalty', weight: weightMeasure, gradeRule: 'grade_monthly', params: { grade: '极差', frontShare: penalty?.frontShare, frontRate: penalty?.frontRate, backRate: penalty?.backRate, frontIfAtLeast } },
}
const poolRule = getObject('payout_bonus_pool')
const poolSentence = facts.bonusPool.address ? resolve(tree, facts.bonusPool.address) : undefined
if (poolSentence && /其他项/.test(norm(poolSentence))) machines.payout_bonus_pool.omits = ['其他项']

for (const [id, machine] of Object.entries(machines)) {
  const rule = getObject(id)
  if (!rule) { todo('评级与奖惩', `库里没有 ${id}，无法写入可执行模板`); continue }
  const baseShape = Object.keys(baseLib.gradeRules.concat(baseLib.payoutRules).find(r => r.id === id)?.machine ?? {}).sort().join()
  if (baseShape && baseShape !== Object.keys(machine).sort().join()) check('评级与奖惩', `${id}.machine 的字段与 base 不同（base：${baseShape}），请确认模板版本`)
  rule.machine = machine
}

// ---- payout parameters
if (poolRule) {
  noteDiff('基础奖励标准', baseLib.payoutRules.find(r => r.id === 'payout_bonus_pool')?.params.basePerOrder, facts.payout.basePerOrder)
  poolRule.params = { ...poolRule.params, basePerOrder: facts.payout.basePerOrder, pool: facts.bonusPool.cities.join('+') }
  if (!facts.bonusPool.cities.length) todo('评级与奖惩', '目标原文里没有解析出奖金包公式的城市范围，payout_bonus_pool.params.pool 为空')
}
const allocation = getObject('payout_allocation')
if (allocation && multiples) {
  noteDiff('奖励倍数', baseFacts.payout.multiples, multiples)
  allocation.params.multiples = { 优秀: multiples[0], 良好: multiples[1], 合格: multiples[2] }
}
const penaltyRule = getObject('payout_penalty')
if (penaltyRule && penalty) {
  noteDiff('强排扣罚', baseFacts.payout.penalty, penalty)
  Object.assign(penaltyRule.params, { frontShare: penalty.frontShare, frontRate: penalty.frontRate, backShare: penalty.backShare, backRate: penalty.backRate })
}
// Boundary rule and the special-day table repeat the same penalty in prose: read them from the cited text.
const boundary = getObject('payout_penalty_boundary')
const citedText = rule => rule.meta.source.map(id => resolve(tree, id)).filter(Boolean).map(norm).join('')
if (boundary) {
  const m = /一半或一半以上分布在前(\d+)%.*?按照([\d.]+)元\/单.*?一半以上分布在后(\d+)%.*?按照([\d.]+)元\/单/.exec(citedText(boundary))
  if (m) {
    const parsed = { frontIfAtLeast: 0.5, frontRate: Number(m[2]), backIfMoreThan: 0.5, backRate: Number(m[4]) }
    noteDiff('扣罚分界规则', boundary.params, parsed)
    Object.assign(boundary.params, parsed)
  } else todo('评级与奖惩', 'payout_penalty_boundary 的引用原文没有匹配到“一半或一半以上分布在前x%…按照x元/单”，参数沿用 base，请核对')
}
const specialPenalty = getObject('payout_special_day_penalty')
if (specialPenalty) {
  const m = /前(\d+)%的单量覆盖的站点每单扣罚([\d.]+)元，后(\d+)%的单量覆盖的站点每单扣罚([\d.]+)元/.exec(citedText(specialPenalty))
  if (m) {
    const parsed = { frontShare: Number(m[1]) / 100, frontRate: Number(m[2]), backRate: Number(m[4]) }
    noteDiff('特殊日扣罚', specialPenalty.params, parsed)
    Object.assign(specialPenalty.params, parsed)
  } else todo('评级与奖惩', 'payout_special_day_penalty 的引用原文没有匹配到“前x%…每单扣罚x元，后x%…每单扣罚x元”，参数沿用 base，请核对')
}
const specialPool = getObject('payout_special_day_pool')
if (specialPool) {
  const m = /翻n倍（如([\d.]+)\*(\d+)=([\d.]+)元\/单）【系数区间(\d+)~(\d+)/.exec(citedText(specialPool))
  if (m) {
    const parsed = { basePerOrder: facts.payout.basePerOrder, multiplierMin: Number(m[4]), multiplierMax: Number(m[5]), example: { n: Number(m[2]), perOrder: Number(m[3]) } }
    noteDiff('特殊日奖金包', specialPool.params, parsed)
    Object.assign(specialPool.params, parsed)
  } else todo('评级与奖惩', 'payout_special_day_pool 的引用原文没有匹配到“翻n倍（如0.3*3=0.9元/单）【系数区间3~5”，参数沿用 base，请核对')
}

// ---- facts that are the same in both schemes (re-read from the target and found equal)
{
  const same = []
  const mainSame = facts.mainTable.items.filter(item => JSON.stringify(baseFacts.mainTable.items.find(b => b.item === item.item)) === JSON.stringify(item)).length
  same.push(`主考核表 ${facts.mainTable.items.length} 项中 ${mainSame} 项的类别、分值、0/80/100 档与 base 完全相同`)
  if (JSON.stringify(baseFacts.payout) === JSON.stringify(facts.payout)) same.push(`基础奖励 ${facts.payout.basePerOrder} 元/单、奖励倍数 ${facts.payout.multiples?.join('/')}、强排扣罚 前${(penalty?.frontShare ?? 0) * 100}%×${penalty?.frontRate}元 / 后${(penalty?.backShare ?? 0) * 100}%×${penalty?.backRate}元`)
  if (JSON.stringify(baseFacts.sections) === JSON.stringify(facts.sections)) same.push(`章节编号一致（共 ${facts.sections.length} 个编号节）`)
  for (const line of same) check('数值与 base 相同（已从目标原文重新读取）', line)
}

// ---- facts that differ between the two schemes, for the terminal list
noteDiff('适用城市', baseFacts.applicable.cities, facts.applicable.cities)
noteDiff('奖金包公式的城市范围', baseFacts.bonusPool.cities, facts.bonusPool.cities)
noteDiff('等级线表表头', baseFacts.gradeLines.header, facts.gradeLines.header)
for (const s of facts.sections.filter(s => !baseFacts.sections.includes(s))) diffs.push(`目标原文多出章节 ${s}（base 没有）`)
for (const s of baseFacts.sections.filter(s => !facts.sections.includes(s))) diffs.push(`目标原文缺少章节 ${s}（base 有），引用它的对象/疑点需要人工处理`)

// ---- clauses the target scheme does not have
// Guide: override rules only keep clauses the target scheme has (e.g. no 5.6 補充规则 → no worst-share
// exemption). Removed only when the whole section is missing and none of the quotes was found.
const missingSections = new Set(baseFacts.sections.filter(section => !facts.sections.includes(section)))
const baseSectionOf = id => baseBlocks.get(id)?.section
const inMissingSection = ids => ids.length > 0 && ids.every(id => results.get(id)?.status === 'unresolved' && missingSections.has(baseSectionOf(id)))
const removedIds = new Set()
lib.overrides = lib.overrides.filter(override => {
  const baseOverride = baseLib.overrides.find(o => o.id === override.id)
  if (!inMissingSection(baseOverride.meta.source)) return true
  removedIds.add(override.id)
  check('目标原文没有的条款', `目标原文没有第 ${[...new Set(baseOverride.meta.source.map(baseSectionOf))].join('、')} 节：已删除覆盖规则 ${override.id}（${override.name}）；请确认没有别的对象依赖它`)
  return false
})

// ---- 老城/新城名单 (entity city): read from the target scheme
{
  const attribute = getObject('city')?.groupAttributes?.find(a => a.name === '新老城')
  if (attribute && newCityList.length) {
    noteDiff('当前新城名单', attribute.currentNewCities, newCityList)
    attribute.currentNewCities = newCityList
  }
  if (newCitiesInScope.length) check('疑点', `适用区域里有城市在当前新城名单内：${newCitiesInScope.join('、')}；新开城条款对这些城市的站点生效，需要决策处理（见 effective-capacity-new-city-stations）`)
}

// ---------------------------------------------------------------- 5. formulas

const nameOf = id => (lib.measures.find(m => m.id === id) ?? lib.metrics.find(m => m.id === id))?.name ?? id
let regenerated = 0
for (const metric of lib.metrics) {
  if (!metric.formula.ast) continue
  const before = metric.formula.display
  const absent = [...new Set(astRefs(metric.formula.ast))].map(nameOf).filter(n => !before.includes(n))
  metric.formula.display = formulaDisplay(metric.formula.ast, nameOf)
  regenerated += 1
  // The old hand-written text did not mention every measure the AST uses: say so.
  if (absent.length) check('公式', `${metric.id}：base 的展示式漏写 ${absent.join('、')}，已由 AST 重新生成：${metric.formula.display}`)
}
check('公式', `${regenerated} 个有 AST 的指标，formula.display 全部由 AST 生成；没有 AST 的指标保留 base 的文字说明`)

// Sentences copied from the scheme: write them the way the target scheme words them.
const retargeted = []
function retargetString(owner, holder, key) {
  const text = holder[key]
  if (typeof text !== 'string' || !text) return
  const found = relocator.retarget(text)
  if (found === null) { todo('原文措辞', `${owner}.${key} 的 base 措辞在目标原文里找不到（或有多种写法）：「${text.slice(0, 60)}」`); return }
  if (norm(found) !== norm(text)) { holder[key] = found; retargeted.push(`${owner}.${key}：「${text.slice(0, 50)}」→「${found.slice(0, 50)}」`) }
}
if (poolRule) retargetString('payout_bonus_pool', poolRule, 'formula')
// The station-total formula is built from this scheme's own sentence: some schemes drop the trailing "其他项"
// that base has, and base's params.otherItems must not outlive a clause the target text does not have.
const stationTotal = getObject('payout_station_total')
const stationTotalSentence = (() => {
  for (const unit of units(tree)) {
    const text = norm(unit.text)
    const at = text.indexOf('奖惩总金额=')
    if (at >= 0) return text.slice(at).replace(/[。.]+$/, '')
  }
  return null
})()
if (stationTotal && stationTotalSentence) {
  if (norm(stationTotal.formula) !== stationTotalSentence) {
    check('原文措辞', `payout_station_total.formula 改成目标原文的写法：「${stationTotal.formula}」→「${stationTotalSentence}」`)
    stationTotal.formula = stationTotalSentence
  }
  if (!stationTotalSentence.includes('其他项') && stationTotal.params && 'otherItems' in stationTotal.params) {
    delete stationTotal.params.otherItems
    check('原文措辞', 'payout_station_total：目标原文的奖惩总金额公式没有“其他项”，已去掉 params.otherItems')
  }
} else if (stationTotal) retargetString('payout_station_total', stationTotal, 'formula')
const poolHasOther = /其他项/.test(norm(poolSentence ?? ''))
const totalHasOther = /其他项/.test(stationTotalSentence ?? '')
if (gradeRule) retargetString('grade_monthly', gradeRule, 'rankMethod')
if (lib.aggregation) retargetString('aggregation_total', lib.aggregation, 'totalFormula')
for (const line of retargeted) check('原文措辞', line)

// ---------------------------------------------------------------- 6. issues

const sectionsKnown = new Set(facts.sections)
const baseNames = baseLib.scheme.scope.values
const substituteCity = text => {
  if (typeof text !== 'string' || !baseNames.some(n => text.includes(n))) return text
  if (baseNames.length !== 1) return text
  return text.split(baseNames[0]).join(scopeValues.join('、'))
}

const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Narratives that quote this scheme's numbers or clauses are written from the target scheme, not copied from base
 * (guide round 1 rule 2, round 3): grade-line range, "其他项", the new-city list, sections the target does not have.
 */
function rewriteForTarget(issue, baseIssue, owner) {
  const change = (field, out, why) => {
    if (out === issue[field]) return
    issue[field] = out
    check('疑点', `${owner}.${field}：${why}`)
  }
  const fields = ['problem', 'draft', 'suggestion']

  // Sections the target scheme lacks drop out of the location ("6 与 4.4、5.6" → "6 与 4.4").
  let location = issue.location
  for (const section of missingSections) {
    const re = new RegExp(`[、与和]\\s*${escapeRe(section)}(?!\\d)|(?<![\\d.])${escapeRe(section)}\\s*[、与和]`)
    if (re.test(location)) location = location.replace(re, '')
  }
  change('location', location, `位置去掉目标原文没有的节：「${location}」`)
  if (removedIds.has('override_worst_ratio_exemption')) {
    for (const field of fields) {
      change(field, issue[field]
        .replace('必达日和极差豁免写', '必达日写')
        .replace('极差豁免的第三项得分暂指向配送主做功客诉率的计分项，因为月度方案里只有它有客诉得分。', ''), '目标原文没有 5.6 补充规则，去掉极差豁免的叙述')
    }
  }

  // Total-score principle: the grade-line range comes from this scheme's table (as 深圳 does).
  if (/目标线在[\d.]+到[\d.]+之间/.test(issue.problem)) {
    let sentence = null
    if (gradeExtremes) {
      const { top, bottom } = gradeExtremes
      sentence = top === bottom
        ? `5.5 只填了 ${top.grade} 级的等级线（目标线${top.target}，安全线${top.safety}）`
        : `5.5 的等级线在${bottom.safety}到${top.target}之间（${top.grade} 级目标线${top.target}，${bottom.grade} 级安全线${bottom.safety}）`
    }
    if (sentence) {
      change('problem', issue.problem.replace(/目标线在[\d.]+到[\d.]+之间/, sentence), `等级线范围按本城市等级线表重写：「${sentence}」`)
      // The base cell it cited was a base number: cite this scheme's own top target and lowest safety cells instead.
      const gradeCells = new RegExp(`^${baseFacts.gradeLines.address}r\\d+c[12]$`)
      const mapped = []
      for (const id of baseIssue.source ?? []) {
        if (!gradeCells.test(id)) mapped.push(id)
        else if (!mapped.includes('auto:range')) mapped.push('auto:range')
      }
      if (!mapped.includes('auto:range')) mapped.push('auto:range')
      issue.source = mapped.flatMap(id => (id === 'auto:range' ? newIds(autoCites.gradeRange, owner) : newIds([id], owner)))
    } else todo('疑点', `${owner}：等级线表里没有填值的行，问题叙述里的“目标线在…之间”需要人工改写`)
  }

  // Bonus pool vs station total: say which of the two formulas really has an undefined "其他项".
  if (issue.problem.includes('两处都有未定义的“其他项”。')) {
    const both = poolHasOther && totalHasOther
    const text = both ? '两处都有未定义的“其他项”。'
      : poolHasOther ? '只有奖金包公式里有未定义的“其他项”，奖惩总金额公式里没有。'
        : totalHasOther ? '只有奖惩总金额公式里有未定义的“其他项”，奖金包公式里没有。' : ''
    change('problem', issue.problem.replace('两处都有未定义的“其他项”。', text), `“其他项”只在目标原文的${both ? '两条' : poolHasOther ? '奖金包' : totalHasOther ? '奖惩总金额' : '（都没有）'}公式里出现`)
    const which = both ? '其他项' : poolHasOther ? '奖金包公式里的其他项' : totalHasOther ? '奖惩总金额公式里的其他项' : null
    change('suggestion', which ? issue.suggestion.replace('并列出其他项包含什么', `并列出${which}包含什么`) : issue.suggestion.replace('，并列出其他项包含什么', ''), '建议里的“其他项”与目标公式一致')
  }

  // New-city clause: which of this scheme's cities are on the new-city list.
  const notNew = facts.applicable.cities.filter(name => !newCitiesInScope.includes(name))
  const claim = `${scopeValues.join('、')}不在新城名单里，但这句话写在本方案考核表下面。`
  if (issue.problem.includes(claim) && newCitiesInScope.length) {
    const text = `${notNew.length ? `${notNew.join('、')}不在新城名单里，` : ''}${newCitiesInScope.join('、')}在当前新城名单里，新开城条款对${newCitiesInScope.join('、')}的站点生效；这句话写在本方案考核表下面，没有写是否只适用于名单内的城市。`
    change('problem', issue.problem.replace(claim, text), `适用区域里 ${newCitiesInScope.join('、')} 在新城名单内：「${text.slice(0, 60)}」`)
  }
}

/**
 * 疑点的 original 是上月某个单元里的一句话，这个单元在本月改了：新旧单元去掉相同的开头和结尾，中间改动的部分
 * 对应起来，original 里被改动覆盖的部分换成本月的写法。只处理单处连续改动；对不上就返回 null，交给人。
 */
function carryOriginal(baseIssue) {
  const o = norm(baseIssue.original)
  if (!o) return null
  for (const id of baseIssue.source ?? []) {
    const baseText = norm(baseBlocks.get(id)?.text ?? resolve(baseTree, id) ?? '')
    const piece = results.get(id)?.pieces?.[0]
    const targetText = piece ? norm(relocator.B.byAddress.get(piece.unit)?.text ?? '') : ''
    // 引用的可能只是这个单元的一部分：取整个单元对齐
    const baseUnit = norm(resolve(baseTree, id) ?? baseText)
    const at = baseUnit.indexOf(o)
    if (at < 0 || !targetText) continue
    let p = 0
    while (p < baseUnit.length && p < targetText.length && baseUnit[p] === targetText[p]) p++
    let q = 0
    while (q < baseUnit.length - p && q < targetText.length - p && baseUnit[baseUnit.length - 1 - q] === targetText[targetText.length - 1 - q]) q++
    const delta = targetText.length - baseUnit.length
    const end = at + o.length
    const from = at <= p ? at : at >= baseUnit.length - q ? at + delta : p
    const to = end >= baseUnit.length - q ? end + delta : end <= p ? end : targetText.length - q
    if (to > from && to - from >= 6) return targetText.slice(from, to)
  }
  return null
}

const issues = []
for (const baseIssue of baseLib.validationIssues) {
  const owner = `疑点 #${baseIssue.id}`
  const original = relocator.retarget(baseIssue.original)
  if (original === null && inMissingSection(baseIssue.source ?? [])) {
    check('目标原文没有的条款', `${owner}「${baseIssue.kind}」已删除：它针对的第 ${[...new Set(baseIssue.source.map(baseSectionOf))].join('、')} 节在目标原文里不存在`)
    continue
  }
  const issue = structuredClone(baseIssue)
  issue.status = 'open'
  delete issue.resolution
  issue.source = newIds(baseIssue.source, owner)
  issue.refs = (baseIssue.refs ?? []).filter(ref => !removedIds.has(ref))

  // 跨月：疑点针对的那句话在本月改了（改了数字、措辞），按改动前后的单元对齐，把 original 改写成本月的写法。
  const carried = original === null && basePeriod !== period ? carryOriginal(baseIssue) : null
  if (carried) {
    issue.original = carried
    check('疑点', `${owner}：original 随本月原文改写：「${baseIssue.original.slice(0, 40)}」→「${carried.slice(0, 60)}」`)
  } else if (original === null) {
    todo('疑点', `${owner}「${baseIssue.kind}」：original 在目标原文里找不到（或有多种写法），疑点是否仍成立需要人工判断：「${baseIssue.original.slice(0, 60)}」`)
  } else if (norm(original) !== norm(baseIssue.original)) {
    issue.original = original
    check('疑点', `${owner}：original 改成目标原文的写法：「${original.slice(0, 60)}」`)
  }
  for (const key of ['problem', 'draft', 'suggestion', 'location']) {
    const out = substituteCity(issue[key])
    if (out !== issue[key]) { check('疑点', `${owner}.${key} 里的城市名已机械替换为“${scopeValues.join('、')}”，请核对语义：「${out.slice(0, 70)}」`); issue[key] = out }
    else if (baseNames.length !== 1 && typeof out === 'string' && baseNames.some(n => out.includes(n))) todo('疑点', `${owner}.${key} 含 base 的城市名，需人工改写：「${out.slice(0, 70)}」`)
  }
  rewriteForTarget(issue, baseIssue, owner)
  for (const section of issue.location.match(/\d+\.\d+/g) ?? []) {
    if (!sectionsKnown.has(section)) todo('疑点', `${owner} 的位置“${issue.location}”提到 ${section} 节，目标原文没有这一节`)
  }
  if (!issue.source.length) todo('疑点', `${owner} 的引用全部找不到，疑点很可能不适用于目标城市，请人工判断是否删除`)
  issues.push(issue)
}

// Issues the target scheme itself calls for (guide: bonus pool scope, blank grade lines).
if (poolScopeDiffers) {
  const missing = facts.applicable.cities.filter(c => !facts.bonusPool.cities.includes(c))
  issues.push({
    id: 0, kind: '规则冲突', severity: 'warning', location: '5.3 与 三、适用区域',
    problem: `适用区域为${facts.applicable.cities.join('、')}，奖金包公式的城市范围只有${facts.bonusPool.cities.join('、')}${missing.length ? `，没有${missing.join('、')}` : ''}。`,
    original: /当月该城市考核奖金包=[\s\S]*$/.exec(poolSentence ?? '')?.[0].trim() ?? '',
    draft: `payout_bonus_pool.params.pool 按奖金包公式原文写成 ${facts.bonusPool.cities.join('+')}，不自行合并成适用区域，也不写 scopeNote。`,
    suggestion: '向方案发布方确认奖金包、评级强排与扣罚是否覆盖全部适用区域。确认前不要把未列入公式的城市并入奖金包。',
    refs: ['payout_bonus_pool'], source: autoCites.pool ? newIds([autoCites.pool], '自动新增疑点（奖金包范围）') : [],
    status: 'open',
  })
  check('疑点', `新增疑点：奖金包范围（${facts.bonusPool.cities.join('+')}）与适用区域（${facts.applicable.cities.join('+')}）不一致`)
}
if (blankGrades.length) {
  const filled = facts.gradeLines.lines.filter(line => line.target !== null || line.safety !== null).map(line => line.grade)
  issues.push({
    id: 0, kind: '定义缺失', severity: 'warning', location: '5.5 目标线和安全线设置',
    problem: `等级线表只填了${filled.join('、') || '（无）'}级的目标线和安全线，${blankGrades.map(l => l.grade).join('、')}级的目标线、安全线为空。`,
    original: '目标线和安全线设置',
    draft: `grade_monthly.lines 只写填了值的等级（${filled.join('、')}），空白等级不编造分数线。`,
    suggestion: `补全${blankGrades.map(l => l.grade).join('、')}级的目标线和安全线，或说明这些等级本月没有站点。`,
    refs: ['grade_monthly'],
    source: newIds([autoCites.gradeHeader, ...autoCites.gradeRows].filter(Boolean), '自动新增疑点（等级线空白）'),
    status: 'open',
  })
  check('疑点', `新增疑点：等级线空白（${blankGrades.map(l => l.grade).join('、')}）`)
}
if (scopeExclusion) {
  issues.push({
    id: 0, kind: '定义缺失', severity: 'warning', location: '三、适用区域',
    problem: `适用区域写明${scopeExclusion.verb}${scopeExclusion.what}${scopeExclusion.note ? `（${scopeExclusion.note}）` : ''}，指标库按适用城市${scopeValues.join('、')}建模。${scopeExclusion.what}是否参加本方案的考核、评级、奖金包和扣罚，原文没有逐项写明。`,
    original: scopeExclusion.sentence,
    draft: `按原文字面处理：${scopeExclusion.what}不属于本方案范围，不参加考核、评级、奖金包和扣罚，单量不计入奖金包；用一条范围覆盖规则（override_test_sites_excluded）表示，引擎按站点分组排除。`,
    suggestion: `向方案发布方确认：${scopeExclusion.what}的单量是否计入城市奖金包（计入会稀释真实站点的奖金，不计入则输入数据应先剔除）；若${scopeExclusion.what}单独考核，其奖金包是否另算。`,
    refs: ['grade_monthly', 'payout_bonus_pool'],
    source: autoCites.scope ? newIds([autoCites.scope], '自动新增疑点（适用区域的排除条款）') : [],
    status: 'open',
  })
  check('疑点', `新增疑点：适用区域写明“${scopeExclusion.verb}${scopeExclusion.what}”`)
}
if (oddGapLines.length) {
  const grades = oddGapLines.map(line => line.grade)
  const others = filledLines.filter(line => !oddGapLines.includes(line))
  const show = line => `${line.grade} 级目标线${line.target}、安全线${line.safety}`
  issues.push({
    id: 0, kind: '数值异常', severity: 'warning', location: '5.5 等级线间距',
    problem: `${oddGapLines.map(show).join('；')}，目标线与安全线相差${oddGapLines.map(line => line.target - line.safety).join('、')}分；${others.map(line => line.grade).join('、')} 级只差${[...new Set(others.map(line => line.target - line.safety))].join('、')}分。${grades.join('、')} 级的安全线明显低于其他等级。`,
    original: '目标线和安全线设置',
    draft: `grade_monthly.lines 按原文写${oddGapLines.map(line => `${line.grade} 级 ${line.target}/${line.safety}`).join('、')}，不修正，也不替发布方补数值。`,
    suggestion: `向方案发布方确认${grades.join('、')} 级的安全线是否抄错：若确为${oddGapLines.map(line => line.safety).join('、')}，总分低于它才评极差，${grades.join('、')} 级站点更难落入极差；若是笔误，应由发布方给出正确的安全线。`,
    refs: ['grade_monthly'],
    source: newIds(autoCites.gradeSpread, '自动新增疑点（等级线间距）'),
    status: 'open',
  })
  check('疑点', `新增疑点：${grades.join('、')}级的目标线与安全线间距至少是其他等级的 2 倍`)
}
// 参照库是同一城市的上月库时，它已经带着这些疑点：新生成的（内容来自本月方案）替换同类型、同位置、同原文的旧疑点，不重复。
for (const issue of issues.filter(i => i.id === 0)) {
  const key = i => `${i.kind}|${norm(i.location)}|${norm(i.original)}`
  const at = issues.findIndex(i => i.id !== 0 && key(i) === key(issue))
  if (at >= 0) { issues[at] = issue; issues.splice(issues.lastIndexOf(issue), 1) }
}
issues.forEach((issue, i) => { issue.id = i + 1 })
lib.validationIssues = issues

// A scheme without 5.6 has no worst-ratio exemption: the wording of the objects and issues that were copied from base must not
// mention it (guide: override rules only keep clauses the target scheme has).
if (removedIds.has('override_worst_ratio_exemption')) {
  const walkText = (value, path, fix) => {
    if (Array.isArray(value)) value.forEach((item, i) => { if (typeof item === 'string') value[i] = fix(item, `${path}[${i}]`); else walkText(item, `${path}[${i}]`, fix) })
    else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        if (key === 'meta') continue
        if (typeof item === 'string') value[key] = fix(item, `${path}.${key}`)
        else walkText(item, `${path}.${key}`, fix)
      }
    }
  }
  const fix = (text, path) => {
    const out = text.replace('必达日与极差豁免使用的名称', '必达日使用的名称')
    if (out !== text) check('原文措辞', `${path}：目标原文没有 5.6 补充规则，去掉极差豁免的叙述：「${out.slice(0, 50)}」`)
    if (/极差豁免|极差站?占比|5\.6/.test(out)) todo('原文措辞', `${path} 仍提到极差豁免/5.6，目标原文没有这一节：「${out.slice(0, 60)}」`)
    return out
  }
  eachObject(lib, (object, kind) => walkText(object, object.id ?? kind, fix))
  walkText(lib.validationIssues, '疑点', fix)
}

// ---------------------------------------------------------------- 7. test cases

lib.testCases = lib.testCases.flatMap(tc => {
  const baseCase = baseLib.testCases.find(c => c.id === tc.id)
  const source = newIds(baseCase.source, `用例 ${tc.id}`)
  if (baseCase.source.length && !source.length) {
    check('用例', `用例 ${tc.id} 的引用全部找不到，已删除（${removedIds.size ? '对应的条款已删除' : '请确认'}）`)
    removedIds.add(`用例 ${tc.id}`)
    return []
  }
  return [{ ...tc, source }]
})
const rulesById = new Map([...lib.scoringRules, ...lib.gradeRules, ...lib.payoutRules].map(rule => [rule.id, rule]))
const baseRulesById = new Map([...baseLib.scoringRules, ...baseLib.gradeRules, ...baseLib.payoutRules].map(rule => [rule.id, rule]))
for (const tc of lib.testCases) {
  const rule = rulesById.get(tc.rule)
  if (!rule) { todo('用例', `用例 ${tc.id} 指向不存在的规则 ${tc.rule}`); continue }
  if (EVALUATED.has(rule.template)) {
    let got
    try { got = score(rule, tc.input) } catch (error) { got = `执行出错：${error.message}` }
    if (!sameScore(got, tc.expected) && basePeriod !== period) {
      // 跨月：规则的阈值随新方案变了，用例跟着走。输入恰是上月某个锚点值的，改成本月对应的锚点值；
      // 其余输入保持不变；期望值由本月规则重算，并在 note 里留下上月的输入和期望。
      const baseRule = baseRulesById.get(tc.rule)
      if (baseRule && JSON.stringify(baseRule.params) !== JSON.stringify(rule.params)) {
        const before = { input: tc.input, expected: tc.expected }
        const was = baseRule.params?.anchors ?? [], now = rule.params?.anchors ?? []
        const at = was.length === now.length ? was.findIndex(anchor => anchor.value === tc.input?.X) : -1
        const input = at >= 0 ? { ...tc.input, X: now[at].value } : tc.input
        let next
        try { next = score(rule, input) } catch { next = undefined }
        if (next !== undefined && typeof next !== 'string') {
          tc.input = input
          tc.expected = next
          tc.note = `${tc.note ? `${tc.note}；` : ''}本月方案阈值变化，用例随规则重算（上月输入 ${JSON.stringify(before.input)}，期望 ${JSON.stringify(before.expected)}）`
          check('用例', `用例 ${tc.id}：规则阈值相对 ${basePeriod} 变了，输入 ${JSON.stringify(before.input)} → ${JSON.stringify(tc.input)}，期望 ${JSON.stringify(before.expected)} → ${JSON.stringify(next)}`)
          continue
        }
      }
    }
    if (!sameScore(got, tc.expected)) todo('用例', `用例 ${tc.id}：期望 ${JSON.stringify(tc.expected)}，按目标规则算得 ${JSON.stringify(got)}，输入或期望值需要人工重算`)
  }
}

// ---------------------------------------------------------------- 8. confidence

const openIssues = lib.validationIssues
const capFor = id => {
  const severities = openIssues.filter(issue => issue.refs.includes(id)).map(issue => issue.severity)
  return severities.includes('error') ? ISSUE_CAP.error : severities.includes('warning') ? ISSUE_CAP.warning : 1
}
// A citation costs confidence only when the cited text itself changed and the script could not
// re-read the value from it; splits and re-located quotes are still verbatim text.
const penaltyFor = object => {
  const bad = nonExact.filter(n => n.owner === object.id && ['changed', 'similar'].includes(n.status) && !handled.has(`${n.owner}|${n.id}`))
  return Math.min(0.15, NON_EXACT_PENALTY * bad.length)
}
const priorConfidence = new Map()
eachObject(baseLib, object => priorConfidence.set(object.id, object.meta.confidence))
eachObject(lib, object => {
  const prior = priorConfidence.get(object.id) ?? 0.5
  object.meta.confidence = Math.round(Math.max(0.3, Math.min(prior, capFor(object.id)) - penaltyFor(object)) * 100) / 100
  object.meta.status = 'pending'
})

// ---------------------------------------------------------------- 9. source registry and change log

const sourceBlocks = registry.blocks.map(b => {
  const m = /^b(\d+)(?:r(\d+)c(\d+))?/.exec(b.id)
  return { id: b.id, block: Number(m[1]), cell: m[2] === undefined ? null : { r: Number(m[2]), c: Number(m[3]) }, section: relocator.sectionOf(b.id), text: b.text }
}).sort((a, b) => a.block - b.block || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
lib.sourceBlocks = sourceBlocks

lib.changeLog = [{
  seq: 1, time: now, target: lib.scheme.versionId, field: '*', before: null, after: 'draft',
  reason: `从方案解析树抽取，参照${basePeriod === period ? '' : `${basePeriod} `}${base}库结构迁移并逐项核对原文`, origin: 'import',
}]

// ---------------------------------------------------------------- 10. self-check (mirrors tests/library)

function selfCheck() {
  const registered = new Set(lib.sourceBlocks.map(b => b.id))
  for (const block of lib.sourceBlocks) {
    const text = resolve(tree, block.id)
    if (text === undefined) todo('自检', `sourceBlocks ${block.id} 在目标树里定位不到`)
    else if (!norm(text).includes(norm(block.text))) todo('自检', `sourceBlocks ${block.id} 的文字不是原文的逐字摘录`)
    else if (!/_\d+$/.test(block.id) && norm(text) !== norm(block.text)) todo('自检', `sourceBlocks ${block.id} 没有 _n 后缀，却只引用了该单元的一部分（应整格引用，或加 _n 后缀）`)
  }
  eachObject(lib, (object, kind) => {
    const sources = object.meta.source ?? []
    if (!sources.length) todo('自检', `${kind} ${object.id} 没有任何原文引用（base 的引用在目标原文里都找不到）`)
    for (const id of sources) if (!registered.has(id)) todo('自检', `${object.id} 引用的 ${id} 没有登记到 sourceBlocks`)
  })
  const allNames = [...new Set(Object.values(buildGolden(period).cities).flatMap(f => f.applicable.cities))]
  const schemeText = [...tree.blocks.flatMap(b => b.kind === 'table' ? b.cells.map(c => c.text) : b.kind === 'list' ? b.items.map(i => i.text) : [b.text ?? ''])].map(norm).join('\n')
  const walk = (value, path) => {
    if (typeof value === 'string') {
      for (const name of allNames) if (value.includes(name) && !schemeText.includes(name)) todo('自检', `${path} 含目标原文里没有的城市名“${name}”：「${value.slice(0, 60)}」`)
    } else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`)
  }
  walk({ ...lib, changeLog: undefined, sourceBlocks: undefined }, city)
  for (const metric of lib.metrics) {
    if (!metric.formula.ast) continue
    const absent = [...new Set(astRefs(metric.formula.ast))].map(nameOf).filter(n => !metric.formula.display.includes(n))
    if (absent.length) todo('自检', `${metric.id} 的展示式缺少 ${absent.join('、')}`)
    const deps = [...new Set(astRefs(metric.formula.ast))].sort().join()
    if (deps !== [...new Set(metric.dependencies)].sort().join()) todo('自检', `${metric.id} 的 dependencies 与公式引用不一致`)
  }
  const weights = lib.scoringRules.filter(r => r.category === 'weight').reduce((sum, r) => sum + r.weight, 0)
  if (weights !== 100) todo('自检', `权重项合计 ${weights}，不是 100`)
}
selfCheck()

// ---------------------------------------------------------------- 11. report

for (const [id, allOwners] of unresolved) {
  const owners = allOwners.filter(owner => !removedIds.has(owner))
  if (!owners.length) continue
  const baseBlock = baseBlocks.get(id)
  const text = (baseBlock?.text ?? resolve(baseTree, id) ?? '').replace(/\s+/g, ' ').slice(0, 60)
  if (missingSections.has(baseBlock?.section)) {
    check('目标原文没有的条款', `${id}「${text}」属于目标原文没有的第 ${baseBlock.section} 节：被 ${[...new Set(owners)].join('、')} 引用的这一处已去掉，这些对象的其他引用保留`)
    continue
  }
  todo('原文引用找不到', `${id}「${text}」：${results.get(id)?.note ?? ''}；被 ${[...new Set(owners)].join('、')} 引用，需读目标原文后重新抽取或删除这些引用`)
}
const grouped = new Map()
for (const n of nonExact) {
  if (handled.has(`${n.owner}|${n.id}`)) continue
  const key = `${n.id}|${n.status}`
  const entry = grouped.get(key) ?? { ...n, owners: [] }
  entry.owners.push(n.owner)
  grouped.set(key, entry)
}
const statusLabel = { renumbered: '只有序号不同', split: '被拆成多段', contained: '原文单元变长', changed: '原文内容已变', searched: '无对齐，按文字重新定位', similar: '无对齐，按相似度定位' }
for (const entry of grouped.values()) {
  const level = ['changed', 'similar'].includes(entry.status) ? todo : check
  level('引用的原文与 base 不同', `${entry.id} → ${entry.ids.join('、')}（${statusLabel[entry.status] ?? entry.status}）${entry.note ? '：' + entry.note : ''}；被 ${[...new Set(entry.owners)].join('、')} 引用${entry.status === 'changed' || entry.status === 'similar' ? '，需核对这些对象的值与措辞' : ''}`)
}
for (const n of nonExact.filter(n => handled.has(`${n.owner}|${n.id}`))) check('引用的原文与 base 不同（数值已自动重读）', `${n.id} → ${n.ids.join('、')}：${n.note ?? ''}；${n.owner}`)
for (const line of diffs) check('数值与 base 不同（已按目标原文改写）', line)

const order = ['范围', '原文引用找不到', '引用的原文与 base 不同', '分析师改过的内容', '考核项', '数值', '评级与奖惩', '疑点', '用例', '原文措辞', '自检']
const byGroup = (level) => {
  const groups = new Map()
  for (const m of manual.filter(m => m.level === level)) groups.set(m.group, [...(groups.get(m.group) ?? []), m.text])
  return [...groups].sort(([a], [b]) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99))
}
function print(title, level) {
  const groups = byGroup(level)
  const total = groups.reduce((sum, [, list]) => sum + list.length, 0)
  console.log(`\n==== ${title}（${total} 项） ====`)
  for (const [group, list] of groups) {
    console.log(`\n[${group}] ${list.length}`)
    list.forEach(text => console.log(`  - ${text}`))
  }
}

const statusCounts = {}
for (const [key, r] of results) if (!key.startsWith('auto:')) statusCounts[r.status] = (statusCounts[r.status] ?? 0) + 1
console.log(`迁移 ${base}${basePeriod === period ? '' : `（${basePeriod}）`} → ${city}（${period}）${opts.dryRun ? ' [dry-run，不写文件]' : ''}`)
console.log(`原文引用 ${cited.size} 处：${Object.entries(statusCounts).map(([k, v]) => `${k} ${v}`).join('，')}；目标库 sourceBlocks ${lib.sourceBlocks.length} 条`)
console.log(`对象 ${KINDS.reduce((n, k) => n + lib[k].length, 0) + 1} 个，疑点 ${lib.validationIssues.length} 条，用例 ${lib.testCases.length} 条`)
print('需要人工处理', 'todo')
print('已自动处理，请抽查', 'check')

if (opts.report) writeFileSync(opts.report, `${JSON.stringify({ base, basePeriod, city, period, statusCounts, manual }, null, 2)}\n`)

const todoCount = manual.filter(m => m.level === 'todo').length

if (!opts.dryRun) {
  mkdirSync(join(outDir, 'source'), { recursive: true })
  copyFileSync(refPath, join(outDir, 'source/tree.slim.json'))
  if (!readFileSync(join(outDir, 'source/tree.slim.json')).equals(treeBytes)) { console.error('tree.slim.json 与 reference 不一致'); process.exit(1) }
  writeFileSync(outLibPath, `${JSON.stringify(lib, null, 2)}\n`)
  console.log(`\n已写出 ${outLibPath}\n已写出 ${join(outDir, 'source/tree.slim.json')}`)
}
if (opts.strict && todoCount > 0) process.exit(1)
