#!/usr/bin/env node
// 新月份方案到达后的完整流程：解析树 → golden → 同城上月对比 → 复制决策表并标“需重审” → 逐城市导入 → 报告。
//
// 用法
//   node scripts/library/new-month.mjs <期间> [--from <上月期间>] [--cities 广州,深圳] [--dry-run] [--force] [--json]
//
//   前提      新月份各城市的方案解析树已放进 reference/<期间>/<城市>.json
//   --from    上月期间，默认 index.json 里早于它的最新期间
//   --cities  只处理这些城市（默认 reference/<期间>/ 下全部）
//   --dry-run 全部在仓库的临时副本里进行，真实仓库不变，只出报告
//   --force   data/library/decisions/<期间>.json 或库已存在时重来
//
// 做什么
//   1. 生成 tests/library/golden-<期间>.json；
//   2. 每个城市：上月与本月的方案对比（tests/library/scheme-diff.mjs --from-period/--to-period）；
//   3. 复制上月决策表到 decisions/<期间>.json：决策匹配的疑点原文、或补丁所改对象的原文变了的，标 review: "需重审"
//      并附差异片段；没变的沿用；引擎口径（interpretations）沿用；
//   4. 逐城市导入（参照同一城市的上月库；没有上月库时参照本月广州），有需重审决策的库为 draft；
//      本月库成为 current 时，上月库归档（state: archived）；
//   5. 打印报告：每个城市的测试、沿用/需重审的决策、新出现的疑点、方案差异。
// 重审完成后：改决策表（或走提案）去掉 review，再 `node scripts/library/apply-decisions.mjs <城市> --period <期间>`，
// 库变为 current 时上月自动归档。
import { formatMonthReport, newMonth } from './new-month-core.mjs'

const args = process.argv.slice(2)
const value = flag => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
const flagValues = new Set(['--from', '--cities'])
const period = args.find((a, i) => !a.startsWith('--') && !flagValues.has(args[i - 1]))
if (!period) {
  console.error('用法：node scripts/library/new-month.mjs <期间> [--from <上月期间>] [--cities 广州,深圳] [--dry-run] [--force] [--json]')
  process.exit(2)
}
try {
  const report = await newMonth({
    period, from: value('--from'), cities: value('--cities')?.split(',').filter(Boolean),
    dryRun: args.includes('--dry-run'), force: args.includes('--force'),
    log: message => console.error(`… ${message}`),
  })
  console.log(args.includes('--json') ? JSON.stringify(report, null, 2) : formatMonthReport(report))
  process.exit(report.cities.every(c => c.import?.status === 'written') ? 0 : 1)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(2)
}
