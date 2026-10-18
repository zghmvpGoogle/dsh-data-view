#!/usr/bin/env node
// 回测：用某个月份的指标库在给定站点数据上跑引擎，与官方结算结果逐站对账，打印报告。
//
// 用法
//   node scripts/reconcile/backtest.mjs <期间> <城市> --official <官方结果文件> [--input <站点数据.json>]
//        [--tolerance 0.01] [--top 20] [--root <库根目录>] [--runs <运行存储目录>] [--no-save] [--json]
//
// - 期间、城市取 data/library/index.json 里登记的版本（任何月份，如 2026-09、2026-10；该月没有库会列出已有的期间）。
// - 官方结果：CSV 或 JSON，格式见 data/official/README.md。
// - 站点数据：{ "stations": [...], "facts": {...} }（引擎输入，见 engine/src/types.ts 的 CityInput）；
//   不给时用样例城市（报告会标明“样例数据”，只能用来验证工具，不能当验收）。
// - 默认把运行和对账结果存进 data/runs/（总览的“历史对账”显示最近一次）；--no-save 不存。
// - 退出码：一致率达到 99.5% 为 0，否则 1；参数或文件有问题为 2。
import { readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as engine from '../../engine/src/index.ts'
import { LibraryStore } from '../../library-host/src/store.ts'
import { RunStore } from '../../library-host/src/runs.ts'
import { ReconcileStore } from '../../library-host/src/reconciliations.ts'
import { reconcileText } from '../../tools/src/reconcile.ts'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
const argv = process.argv.slice(2)
const flag = name => argv.includes(`--${name}`)
const option = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
const optionNames = new Set(['official', 'input', 'tolerance', 'top', 'root', 'runs'])
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && optionNames.has(argv[i - 1].slice(2))))
const [period, city] = positional
const fail = message => { console.error(message); process.exit(2) }

if (!period || !city || !option('official')) fail('用法：node scripts/reconcile/backtest.mjs <期间> <城市> --official <官方结果文件> [--input <站点数据.json>] [--tolerance 0.01] [--top 20] [--no-save] [--json]')

const root = resolve(option('root') ?? join(REPO, 'data/library'))
const store = new LibraryStore(root)
const all = store.index()
const entry = all.find(e => e.period === period && e.scope.values.includes(city))
if (!entry) {
  const periods = [...new Set(all.map(e => e.period))].sort()
  fail(`指标库里没有 ${period} 的 ${city}。已有的期间：${periods.join('、') || '（无）'}；${period} 的城市：${all.filter(e => e.period === period).map(e => e.scope.values.join('、')).join('、') || '（无）'}`)
}

let officialText
try { officialText = readFileSync(resolve(option('official')), 'utf8') } catch (error) { fail(`官方结果文件读不了：${error.message}`) }
let official
try { official = engine.parseOfficial(officialText) } catch (error) { fail(`官方结果文件有问题：${error.message}`) }

const sample = () => JSON.parse(readFileSync(join(REPO, 'engine/fixtures/sample-city.json'), 'utf8'))
let input
if (option('input')) {
  try { input = JSON.parse(readFileSync(resolve(option('input')), 'utf8')) } catch (error) { fail(`站点数据读不了：${error.message}`) }
}
const tolerance = option('tolerance') === undefined ? 0.01 : Number(option('tolerance'))
if (!Number.isFinite(tolerance) || tolerance < 0) fail('--tolerance 需要是不小于 0 的数')

const runsDir = resolve(option('runs') ?? join(REPO, 'data/runs'))
const runStore = new RunStore(store, { pipeline: async () => engine, sample, dir: flag('no-save') ? join(runsDir, '.tmp-backtest') : runsDir })
let summary
try { summary = await runStore.compute(entry.versionId, input) } catch (error) { fail(`引擎没有跑成：${error.message}`) }
const run = runStore.get(summary.id)

const { report, record } = reconcileText({
  entry, doc: store.doc(entry.versionId), run, official, officialFile: relative(REPO, resolve(option('official'))), officialText,
  mappings: store.mappings(), pipeline: engine, tolerance,
})
if (!flag('no-save')) new ReconcileStore(store, runsDir).save(record)

if (flag('json')) {
  console.log(JSON.stringify(record, null, 2))
  process.exit(report.passed ? 0 : 1)
}

const top = Number(option('top') ?? 20)
const fmt = v => (v === null || v === undefined ? '—' : typeof v === 'number' ? String(Math.round(v * 100) / 100) : String(v))
const lines = []
lines.push(`回测 ${period} ${city}：${entry.label}`)
lines.push(`数据：${run.source === 'sample' ? '样例城市（构造值，不是真实数据，只能验证工具）' : `自定义数据 ${option('input')}`}；${run.stations} 个站点`)
lines.push(`官方结果：${record.officialFile}（${official.rows.length} 个站点，比对 ${official.fields.map(f => engine.FIELD_LABEL[f]).join('、')}）`)
lines.push('')
lines.push(engine.summarizeReport(report))
lines.push('')
lines.push(`差异按环节：${Object.entries(report.byField).filter(([, n]) => n).map(([f, n]) => `${engine.FIELD_LABEL[f]} ${n}`).join('、') || '无'}`)
if (report.diffs.length) {
  lines.push('')
  lines.push(`差异最大的 ${Math.min(top, report.diffs.length)} 个站点：`)
  for (const d of report.diffs.slice(0, top)) {
    const what = d.fields.length ? d.fields.map(f => `${f.label} 引擎 ${fmt(f.engine)} / 官方 ${fmt(f.official)}${f.delta === null ? '' : `（${f.delta > 0 ? '+' : ''}${f.delta}）`}`).join('；') : d.note
    lines.push(`  ${d.station} ${d.name}  [${d.cause}${d.ambiguous ? '，不唯一' : ''}]  ${what}`)
    for (const c of d.candidates.filter(c => c.strength > 0).slice(0, 3)) lines.push(`      · ${c.cause}：${c.label}${c.keys.length ? `（${c.keys.slice(0, 6).join('、')}${c.keys.length > 6 ? ` 等 ${c.keys.length} 项` : ''}）` : ''}`)
    if (d.ruledOut.length) lines.push(`      · 已排除：${d.ruledOut.join('；')}`)
    if (d.trace) lines.push(`      · 计算过程：${summary.id} ${d.trace}`)
  }
}
if (report.warnings.length) { lines.push(''); for (const w of report.warnings) lines.push(`注意：${w}`) }
lines.push('')
lines.push(flag('no-save') ? '（--no-save：没有保存）' : `已保存对账结果 ${record.id}（data/runs/）。`)
console.log(lines.join('\n'))
process.exit(report.passed ? 0 : 1)
