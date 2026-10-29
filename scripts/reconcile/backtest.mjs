#!/usr/bin/env node
// 回测：用某个月份的指标库在给定站点数据上跑引擎，与官方结算结果逐站对账，打印报告。
//
// 用法
//   node scripts/reconcile/backtest.mjs <期间> <城市> --official <官方结果文件>
//        [--input <站点数据.json> | --warehouse <sqlite 文件或 DSA_DATASOURCE>]
//        [--mappings <映射文件>] [--tolerance 0.01] [--top 20]
//        [--root <库根目录>] [--runs <运行存储目录>] [--no-save] [--json]
//
// - 期间、城市取 data/library/index.json 里登记的版本（任何月份，如 2026-09、2026-10；该月没有库会列出已有的期间）。
// - 官方结果：CSV 或 JSON，格式见 data/official/README.md。
// - 站点数据：{ "stations": [...], "facts": {...} }（引擎输入，见 engine/src/types.ts 的 CityInput）；
//   不给 --input / --warehouse 时用样例城市（报告会标明“样例数据”，只能用来验证工具，不能当验收）。
// - --warehouse：用 buildCityInput 从数仓取数，与 --input 互斥。可以是 sqlite 文件，或 DSA_DATASOURCE 写法
//   （sqlite:<文件>、JSON 对象、JSON 配置文件）。--mappings 默认 fixtures/synthetic/mappings.json。
//   映射 connection 为 ds-synthetic，或映射路径含 synthetic 时，按合成数仓标明，并打印取数缺值数。
// - 默认把运行和对账结果存进 data/runs/（总览的“历史对账”显示最近一次）；--no-save 不存。
// - 退出码：一致率达到 99.5% 为 0，否则 1；参数或文件有问题为 2。
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as engine from '../../engine/src/index.ts'
import { buildCityInput, loadDataSourceConfig, mergeCityBuilds, openDataSource } from '../../datasource/src/index.ts'
import { LibraryStore } from '../../library-host/src/store.ts'
import { engineVersion, RunStore } from '../../library-host/src/runs.ts'
import { ReconcileStore } from '../../library-host/src/reconciliations.ts'
import { reconcileText } from '../../tools/src/reconcile.ts'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
const argv = process.argv.slice(2)
const flag = name => argv.includes(`--${name}`)
const option = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
const optionNames = new Set(['official', 'input', 'tolerance', 'top', 'root', 'runs', 'warehouse', 'mappings'])
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && optionNames.has(argv[i - 1].slice(2))))
const [period, city] = positional
const fail = message => { console.error(message); process.exit(2) }
const USAGE = '用法：node scripts/reconcile/backtest.mjs <期间> <城市> --official <官方结果文件> [--input <站点数据.json> | --warehouse <sqlite 或 DSA_DATASOURCE>] [--mappings <映射文件>] [--tolerance 0.01] [--top 20] [--no-save] [--json]'

if (flag('warehouse') && flag('input')) fail('--warehouse 和 --input 不能同时给')
if (!period || !city || !option('official')) fail(USAGE)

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

// sqlite file, or a DSA_DATASOURCE value (sqlite:<path>, JSON object, JSON file).
function warehouseConfig(spec) {
  const text = String(spec ?? '').trim()
  if (!text || text.startsWith('--')) fail('--warehouse 需要 sqlite 文件或 DSA_DATASOURCE 写法')
  let cfg
  if (text.startsWith('sqlite:') || text.startsWith('{') || text.endsWith('.json')) {
    const raw = text.endsWith('.json') && !text.startsWith('{') ? resolve(text) : text
    try { cfg = loadDataSourceConfig({ DSA_DATASOURCE: raw }) } catch (error) { fail(`数仓配置读不了：${error.message}`) }
  } else {
    cfg = { id: 'ds-sqlite', driver: 'sqlite', path: resolve(text), label: basename(text) }
  }
  if (!cfg?.path) fail('数仓配置缺少 sqlite 文件路径')
  if (!isAbsolute(cfg.path)) cfg = { ...cfg, path: resolve(cfg.path) }
  if (!existsSync(cfg.path)) fail(`数仓文件不存在：${cfg.path}`)
  return cfg
}

let input
let synthetic = false
let missingCount = 0
let previousMissingCount = 0
let invalidCount = 0
let usedMappings = null
if (flag('warehouse')) {
  let cfg = warehouseConfig(option('warehouse'))
  const mappingsPath = resolve(option('mappings') ?? join(REPO, 'fixtures/synthetic/mappings.json'))
  let mappingDoc
  try { mappingDoc = JSON.parse(readFileSync(mappingsPath, 'utf8')) } catch (error) { fail(`映射文件读不了：${error.message}`) }
  const mappings = Array.isArray(mappingDoc) ? mappingDoc : mappingDoc?.mappings
  if (!Array.isArray(mappings)) fail('映射文件没有 mappings 数组')
  usedMappings = mappings
  synthetic = mappingDoc?.connection === 'ds-synthetic' || mappingsPath.includes('synthetic')
  if (synthetic) cfg = { ...cfg, label: '合成数仓' }
  const doc = store.doc(entry.versionId)
  let ds
  try {
    ds = openDataSource(cfg)
    // a version over several cities reads every city in its scope
    const parts = []
    for (const name of entry.scope.values) {
      parts.push(await buildCityInput({ ds, mappings, lib: doc, city: name, period, versionId: entry.versionId, synthetic }))
    }
    const built = mergeCityBuilds(parts)
    input = built.input
    missingCount = built.report.missing.length
    previousMissingCount = built.report.previousMissing.length
    invalidCount = built.report.invalid.length
  } catch (error) {
    if (ds) await ds.close()
    fail(`数仓取数失败：${error.message}`)
  }
  if (ds) await ds.close()
} else if (option('input')) {
  try { input = JSON.parse(readFileSync(resolve(option('input')), 'utf8')) } catch (error) { fail(`站点数据读不了：${error.message}`) }
}
const tolerance = option('tolerance') === undefined ? 0.01 : Number(option('tolerance'))
if (!Number.isFinite(tolerance) || tolerance < 0) fail('--tolerance 需要是不小于 0 的数')

const runsDir = resolve(option('runs') ?? join(REPO, 'data/runs'))
const runStore = new RunStore(store, { pipeline: async () => engine, sample, engineVersion: () => engineVersion(REPO), dir: flag('no-save') ? join(runsDir, '.tmp-backtest') : runsDir })
let summary
try { summary = await runStore.compute(entry.versionId, input) } catch (error) { fail(`引擎没有跑成：${error.message}`) }
const run = runStore.get(summary.id)

const { report, record } = reconcileText({
  entry, doc: store.doc(entry.versionId), run, official, officialFile: relative(REPO, resolve(option('official'))), officialText,
  // attribution looks at the mappings the input was read with
  mappings: usedMappings ?? store.mappings(), pipeline: engine, tolerance,
  ...(synthetic ? { warnings: ['合成数仓数据（不是真实经营数据）'] } : {}),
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
const dataLabel = flag('warehouse')
  ? `${synthetic ? '合成数仓数据（不是真实经营数据）' : `数仓 ${option('warehouse')}`}；${run.stations} 个站点；取数缺值 ${missingCount}${previousMissingCount ? `；上月数据缺值 ${previousMissingCount}` : ''}${invalidCount ? `；负数等无效值 ${invalidCount}（已按缺值处理）` : ''}`
  : `${run.source === 'sample' ? '样例城市（构造值，不是真实数据，只能验证工具）' : `自定义数据 ${option('input')}`}；${run.stations} 个站点`
lines.push(`数据：${dataLabel}`)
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
