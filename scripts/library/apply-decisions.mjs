#!/usr/bin/env node
// 把一个月份的口径决策表应用到某个城市的指标库：解决对应的疑点，按决策修改对象，
// 并按用户授权确认整个库。可以重复运行：改了决策表再运行一次，库会随之更新，
// 只有真正变化的值才写进变更日志。逻辑在 apply-decisions-core.mjs，这里只管读写文件和打印。
//
// 用法
//   node scripts/library/apply-decisions.mjs <城市> [--period <期间>] [--dry-run]
//
// 读取 data/library/decisions/<period>.json，修改 data/library/<period>/<城市>/library.json。
// 匹配不到、匹配到多条疑点，或决策要改的对象不存在时，会在终端列出并以退出码 1 结束
// （--dry-run 时不写文件）。字段与补丁写法见 apply-decisions-core.mjs。
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { latestPeriod, ROOT } from '../../tests/library/scheme.mjs'
import { syncIndexState } from './lifecycle.mjs'
import { applyDecisions } from './apply-decisions-core.mjs'

const args = process.argv.slice(2)
const city = args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--period')
const period = args.includes('--period') ? args[args.indexOf('--period') + 1] : latestPeriod()
const dryRun = args.includes('--dry-run')
if (!city) {
  console.error('用法：node scripts/library/apply-decisions.mjs <城市> [--period 2026-10] [--dry-run]')
  process.exit(2)
}

const libPath = join(ROOT, 'data/library', period, city, 'library.json')
const table = JSON.parse(readFileSync(join(ROOT, 'data/library/decisions', `${period}.json`), 'utf8'))
const lib = JSON.parse(readFileSync(libPath, 'utf8'))

const { ok, report, open, applied, newChanges } = applyDecisions({ lib, table, period })

console.log(`${city}：应用 ${applied} 条决策；仍未解决的疑点 ${open.length} 条；新增变更记录 ${newChanges} 条`)
if (report.parameters.length) console.log(`方案参数（${report.parameters.length}）：${report.parameters.map(p => `${p.key}=${p.value}${p.before !== null && p.before !== p.value ? `（原为 ${p.before}）` : ''}`).join('、')}`)
for (const [title, list] of [['匹配不到疑点', report.unmatched], ['匹配到多条疑点', report.ambiguous], ['缺对象或原文', report.missing], ['未解决的疑点', open.map(i => `#${i.id} ${i.kind} @${i.location}`)]]) {
  if (list.length) console.log(`\n${title}（${list.length}）\n${list.map(x => `  - ${x}`).join('\n')}`)
}

if (report.needsReview.length) console.log(`\n需重审的决策（${report.needsReview.length}），未应用，对应疑点保持 open：\n${report.needsReview.map(x => `  - ${x}`).join('\n')}`)

if (!dryRun) {
  writeFileSync(libPath, `${JSON.stringify(lib, null, 2)}\n`)
  // 库成为 current 时同步 index.json，并归档同一城市更早月份的库
  const archived = syncIndexState({ libraryRoot: join(ROOT, 'data/library'), dir: `${period}/${city}` })
  if (archived.length) console.log(`\n已归档：${archived.join('、')}`)
}
if (!ok) process.exit(1)
