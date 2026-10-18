// Reviewer's view of a city library carried over from a base city: what changed in the
// library against what changed in the scheme text, plus a sample to read by hand.
// Usage: node tests/library/review.mjs <city> [--base 广州] [--period 2026-10] [--base-period <p>] [--sample 12] [--seed 1]
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { metaObjects } from './library.mjs'
import { schemeDiff } from './scheme-diff.mjs'
import { latestPeriod, loadTree, norm, resolve, ROOT } from './scheme.mjs'

const args = process.argv.slice(2)
const city = args[0]
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1] }
const base = opt('base', '广州')
const period = opt('period', latestPeriod())
const basePeriod = opt('base-period', period)
const sampleSize = Number(opt('sample', 12))
let seed = Number(opt('seed', 1))
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647

const load = (c, p) => JSON.parse(readFileSync(join(ROOT, 'data/library', p, c, 'library.json'), 'utf8'))
const lib = load(city, period), ref = load(base, basePeriod)
const tree = loadTree(city, period)

// Fields that legitimately differ between any two carried-over libraries.
const VOLATILE = new Set(['meta', 'source', 'sourceBlocks', 'refs', 'status', 'resolution'])
const strip = value => JSON.stringify(value, (key, v) => VOLATILE.has(key) ? undefined : v)

console.log(`# ${city}（对照 ${base}）\n`)

console.log('## 对象增删')
for (const kind of ['entities', 'measures', 'metrics', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules', 'testCases']) {
  const a = new Set(ref[kind].map(o => o.id)), b = new Set(lib[kind].map(o => o.id))
  const removed = [...a].filter(id => !b.has(id)), added = [...b].filter(id => !a.has(id))
  if (removed.length || added.length) console.log(`- ${kind}：删除 ${removed.join('、') || '—'}；新增 ${added.join('、') || '—'}`)
}

console.log('\n## 与参照库取值不同的对象（应能在原文差异里找到原因）')
for (const kind of ['entities', 'measures', 'metrics', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules']) {
  const refById = new Map(ref[kind].map(o => [o.id, o]))
  for (const o of lib[kind]) {
    const r = refById.get(o.id)
    if (!r) continue
    const keys = [...new Set([...Object.keys(o), ...Object.keys(r)])].filter(k => !VOLATILE.has(k) && strip(o[k]) !== strip(r[k]))
    if (keys.length) console.log(`- ${kind}.${o.id}：${keys.map(k => `${k}: ${strip(r[k])?.slice(0, 80)} → ${strip(o[k])?.slice(0, 80)}`).join('；')}`)
  }
}

console.log('\n## 原文差异是否被库引用')
const cited = new Set(lib.sourceBlocks.map(b => b.id.replace(/_\d+$/, '')))
const { added } = schemeDiff(city, base, basePeriod, period)
for (const unit of added) {
  console.log(`- ${cited.has(unit.address) ? '已引用' : '未引用'} ${unit.address}  ${norm(unit.text).slice(0, 90)}`)
}

console.log('\n## 审核状态')
const objs = metaObjects(lib).map(({ object }) => object)
const statuses = objs.reduce((m, o) => ({ ...m, [o.meta.status]: (m[o.meta.status] ?? 0) + 1 }), {})
const conf = objs.map(o => o.meta.confidence)
const same = objs.filter(o => { const r = metaObjects(ref).find(x => x.object.id === o.id); return r && r.object.meta.confidence === o.meta.confidence }).length
console.log(`- 对象 ${objs.length}，状态 ${JSON.stringify(statuses)}；置信度 ${Math.min(...conf)}–${Math.max(...conf)}，与参照库相同的 ${same} 个`)
console.log(`- 疑点 ${lib.validationIssues.length}（参照库 ${ref.validationIssues.length}），状态 ${JSON.stringify(lib.validationIssues.reduce((m, i) => ({ ...m, [i.status]: (m[i.status] ?? 0) + 1 }), {}))}`)
for (const i of lib.validationIssues.filter(i => !ref.validationIssues.some(r => r.problem === i.problem))) console.log(`  - 新疑点 #${i.id} ${i.kind}：${i.problem.slice(0, 100)}`)
console.log(`- 用例 ${lib.testCases.length}，变更日志 ${lib.changeLog.length} 条`)

console.log(`\n## 抽查样本（${sampleSize} 个，逐个读原文）`)
const pool = objs.filter(o => (o.meta.source ?? []).length)
for (let n = 0; n < sampleSize && pool.length; n++) {
  const o = pool.splice(Math.floor(random() * pool.length), 1)[0]
  const brief = JSON.stringify(o, (k, v) => VOLATILE.has(k) ? undefined : v).slice(0, 260)
  console.log(`\n### ${o.id}（置信度 ${o.meta.confidence}）\n${brief}`)
  for (const id of o.meta.source) console.log(`  > ${id}: ${norm(resolve(tree, id) ?? '（无法定位）').slice(0, 160)}`)
}
