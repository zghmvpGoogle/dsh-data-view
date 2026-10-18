#!/usr/bin/env node
// 导入一个城市的指标库，一条命令：迁移 → 应用决策表 → 跑该城市的库测试 → 审核报告 → 入库。
//
// 用法
//   node scripts/library/import-city.mjs <城市> [--dry-run] [--replace] [--period 2026-10] [--base <城市>] [--base-period <期间>] [--json] [--repo <目录>]
//
//   --dry-run   只出审核报告，不写入任何文件
//   --replace   该城市已有指标库时重新导入并替换（流程不变：临时副本、测试、通过才写入；index.json 条目替换不重复）
//   --json      输出 JSON 报告（给脚本用）
//   --repo      数据仓库根目录，默认本脚本所在仓库（测试里指向临时副本）
//
// 参照库（--base、--base-period）不给时自动选：同一城市更早月份的库（有的话），否则同月份的广州。
// 新库成为 current 时，同一城市更早月份的库归档（state: archived）。
//
// 所有步骤在仓库的临时副本里进行；只有“不是 --dry-run、该城市的库测试 0 失败”时才写入
// data/library/<period>/<城市>/、登记 index.json（有未解决疑点为 draft，否则 current），并删除
// tests/library/known-issues.mjs 里该城市的 coverage 条目。命令行运行本身就是批准；通过 scheme_import 工具导入则要经过 dsh 审批。
// 导入后补城市特有的决策写进 data/library/decisions/<period>.json，再运行 apply-decisions.mjs，不要手改库。
import { formatReport, importCity } from './import-city-core.mjs'

const args = process.argv.slice(2)
const value = flag => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
const flagValues = new Set(['--period', '--base', '--base-period', '--repo'])
const city = args.find((a, i) => !a.startsWith('--') && !flagValues.has(args[i - 1]))
if (!city) {
  console.error('用法：node scripts/library/import-city.mjs <城市> [--dry-run] [--replace] [--period 2026-10] [--base <城市>] [--base-period <期间>] [--json] [--repo <目录>]')
  process.exit(2)
}

const report = await importCity({
  city, dryRun: args.includes('--dry-run'), replace: args.includes('--replace'),
  ...(value('--period') ? { period: value('--period') } : {}),
  ...(value('--base') ? { base: value('--base') } : {}),
  ...(value('--base-period') ? { basePeriod: value('--base-period') } : {}),
  ...(value('--repo') ? { repoRoot: value('--repo') } : {}),
  approve: () => ({ outcome: 'allowed-once', via: 'cli', at: new Date().toISOString() }),
})
console.log(args.includes('--json') ? JSON.stringify(report, null, 2) : formatReport(report))
process.exit(['dry-run', 'written'].includes(report.status) ? 0 : 1)
