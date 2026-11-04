// reconcile: official file parsing, comparison, attribution, and the tool on a synthetic official file.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, test } from 'node:test'
import { parseOfficial, reconcile, runCity } from '../../engine/src/index.ts'
import { reconcileTool, resolveOfficialPath } from '../../tools/src/reconcile.ts'
import { answer } from '../../tools/src/answer/reply.ts'
import { toolTable } from '../../tools/src/tool-tables.ts'
import { ReconcileStore } from '../../library-host/src/reconciliations.ts'
import { GZ, REPO, tempHost } from '../host/temp-library.mjs'
import { MISSING, OVERRIDE, OVERRIDE_STATION, RULE, syntheticOfficial } from './synthetic.mjs'

function setup() {
  const t = tempHost()
  const svc = { ...t.svc, reconcileStore: new ReconcileStore(t.store, join(t.dir, 'data/runs')) }
  const doc = t.store.doc(GZ)
  const entry = t.store.resolveVersion(GZ)
  return { ...t, svc, doc, entry }
}

describe('parseOfficial', () => {
  test('reads Chinese and English columns, BOM, quotes and blanks', () => {
    const csv = '﻿"站点编号","总得分","月度评级","奖金(元)","罚款"\r\nA1,"85.5",良好,"1,200.50",\r\nA2,,Worst,,300\r\n'
    const f = parseOfficial(csv)
    assert.deepEqual(f.fields, ['total', 'grade', 'bonus', 'penalty'])
    assert.deepEqual(f.rows, [
      { station: 'A1', total: 85.5, grade: '良好', bonus: 1200.5, penalty: 0 },
      { station: 'A2', total: null, grade: '极差', bonus: 0, penalty: 300 },
    ])
    const j = parseOfficial(JSON.stringify({ stations: [{ station_id: 'A1', total_score: 80, grade: 'excellent', penalty: -50 }] }))
    assert.deepEqual(j.rows, [{ station: 'A1', total: 80, grade: '优秀', penalty: 50 }])
    assert.deepEqual(j.fields, ['total', 'grade', 'penalty'])
  })
  test('refuses a file without station column, bad numbers and duplicate stations', () => {
    assert.throws(() => parseOfficial('总分,评级\n80,良好'), /站点列/)
    assert.throws(() => parseOfficial('站点ID,总分\nA1,八十'), /A1.*总分.*不是数字/)
    assert.throws(() => parseOfficial('站点ID,总分\nA1,80\nA1,81'), /出现了不止一次/)
    assert.throws(() => parseOfficial('站点ID\nA1'), /可比对的结果列/)
    assert.throws(() => parseOfficial('  '), /空的/)
  })
})


const fileOf = (dir, name, text) => { const f = join(dir, name); writeFileSync(f, text); return f }

describe('reconcile tool on the sample city of 广州', () => {
  test('the engine\'s own result as official file reconciles at 100%, no differences', async () => {
    const t = setup()
    const dir = mkdtempSync(join(tmpdir(), 'dsa-official-'))
    try {
      const run = await t.runStore.compute(GZ)
      const { csv } = syntheticOfficial(t.doc, t.runStore.get(run.id).input, { perturb: false })
      const out = await reconcileTool(t.svc, { city: '广州', file: fileOf(dir, 'official.csv', csv), runId: run.id })
      assert.equal(out.value.found, undefined, JSON.stringify(out.value))
      assert.deepEqual([out.value.stations, out.value.agreed, out.value.rate, out.value.passed, out.value.differences], [20, 20, 1, true, 0])
      assert.equal(out.meta.kind, 'dsa/reconcile')
      assert.equal(out.meta.sample, true)
      assert.ok(out.value.warnings.some(w => /样例城市/.test(w)), 'the sample data is flagged')
      assert.match(out.value.summary, /一致率 100\.00%.*没有差异/)
    } finally { rmSync(dir, { recursive: true, force: true }); t.cleanup() }
  })

  test('known perturbations are attributed: 3 totals by a rule tweak -> 规则, a missing station -> 数据批次, a grade by an override -> 覆盖', async () => {
    const t = setup()
    const dir = mkdtempSync(join(tmpdir(), 'dsa-official-'))
    try {
      const run = await t.runStore.compute(GZ)
      const { csv, expected } = syntheticOfficial(t.doc, t.runStore.get(run.id).input)
      const out = await reconcileTool(t.svc, { city: '广州', file: fileOf(dir, 'official.csv', csv), runId: run.id })
      const v = out.value
      assert.deepEqual([v.stations, v.agreed, v.differences], [20, 15, 5])
      assert.equal(v.passed, false)
      assert.ok(Math.abs(v.rate - 0.75) < 1e-12)
      assert.deepEqual(v.byCause, { 映射: 0, 规则: 3, 覆盖: 1, 数据批次: 1 })
      assert.equal(v.ambiguous, 0)
      const by = Object.fromEntries(v.topDifferences.map(d => [d.station, d]))
      assert.deepEqual(Object.keys(by).sort(), [...expected.rule, ...expected.missing, ...expected.override].sort())

      // the tweaked rule: the station's total differs, the cause is the rule, and the rule's decision keys are candidates
      const ruleKeys = new Set(run.id && t.runStore.get(run.id).result.traces[`${expected.rule[0]}/score/${expected.ruleId}`].decisionKeys)
      assert.ok(ruleKeys.size > 0)
      for (const id of expected.rule) {
        const d = by[id]
        assert.deepEqual([d.stage, d.cause, d.ambiguous], ['total', '规则', false], id)
        assert.deepEqual(d.fields.map(f => f.field), ['total'])
        const rule = d.candidates.find(c => c.cause === '规则')
        for (const key of ruleKeys) assert.ok(rule.keys.includes(key), `${id}: decision key ${key} is listed`)
        assert.ok(d.trace.endsWith('/total/aggregation_total'))
      }
      // the missing station
      assert.deepEqual([by[expected.missing[0]].cause, by[expected.missing[0]].stage], ['数据批次', null])
      assert.match(by[expected.missing[0]].candidates[0].label, /官方结果里没有/)
      // the override: confirmed by the counterfactual re-run, the others ruled in/out reported
      const o = by[expected.override[0]]
      assert.deepEqual([o.stage, o.cause, o.ambiguous], ['grade', '覆盖', false])
      assert.equal(o.candidates[0].strength, 3)
      assert.deepEqual(o.candidates[0].keys, [expected.overrideId])
      assert.deepEqual(o.fields.map(f => f.field), ['grade', 'bonus', 'penalty'])
      assert.equal(o.trace, `${expected.override[0]}/grade/grade_monthly`)

      // stored, listed per version, newest first, with the date
      const stored = t.svc.reconcileStore.list(GZ)
      assert.equal(stored.length, 1)
      assert.deepEqual([stored[0].id, stored[0].rate, stored[0].differences, stored[0].runId, stored[0].source], [v.reconciliationId, 0.75, 5, run.id, 'sample'])
      assert.match(stored[0].createdAt, /^\d{4}-\d\d-\d\dT/)
      assert.deepEqual(t.svc.reconcileStore.list('xiaoxiang_partner_station:深圳:2026-10'), [])
      assert.equal(t.svc.reconcileStore.get(v.reconciliationId).report.diffs.length, 5)
      // the card rows carry the trace to open
      assert.equal(out.meta.rows.length, 5)
      assert.equal(out.meta.rows.filter(r => r.trace).length, 5, 'the engine has every station, so every row opens a trace')
    } finally { rmSync(dir, { recursive: true, force: true }); t.cleanup() }
  })

  test('fields / causes narrow the listed differences; the rate and counts stay over all stations', async () => {
    const t = setup()
    const dir = mkdtempSync(join(tmpdir(), 'dsa-official-'))
    try {
      const run = await t.runStore.compute(GZ)
      const { csv } = syntheticOfficial(t.doc, t.runStore.get(run.id).input)
      const file = fileOf(dir, 'official.csv', csv)
      const all = await reconcileTool(t.svc, { city: '广州', file, runId: run.id })
      assert.equal(all.meta.filter, undefined, 'without a filter nothing is narrowed')
      assert.equal(all.value.matchedDifferences, undefined)

      const totals = await reconcileTool(t.svc, { city: '广州', file, runId: run.id, fields: ['总分'] })
      assert.equal(totals.value.found, undefined, JSON.stringify(totals.value.error ?? ''))
      assert.ok(totals.meta.rows.length > 0, 'the rule tweaks differ in 总分')
      assert.ok(totals.meta.rows.every(r => r.field === '总分'), JSON.stringify(totals.meta.rows.map(r => r.field)))
      // the card's 差 column is rounded like the engine and official values (−6.8464 showed four decimals)
      assert.ok(totals.meta.rows.every(r => /^(—|[+-]?\d+(\.\d{1,2})?)$/.test(r.delta)), JSON.stringify(totals.meta.rows.map(r => r.delta)))
      assert.ok(totals.value.topDifferences.every(d => d.stage === 'total'))
      // the reply says why: one line per cause of the listed differences, with its stations and bases
      const causes = [...new Set(totals.value.topDifferences.map(d => d.cause))]
      assert.equal(totals.value.reasons.length, causes.length)
      for (const line of totals.value.reasons) assert.match(line, /^(映射|规则|覆盖|数据批次) \d+ 站（[^）]+）：.+/)
      assert.ok(totals.value.topDifferences.every(d => typeof d.basis === 'string' && d.basis))
      assert.deepEqual(totals.meta.filter, { fields: ['总分'], matched: totals.meta.rows.length })
      assert.equal(totals.value.matchedDifferences, totals.meta.rows.length)
      // every listed difference is a tool table an answer can cite (the card shows the first 20)
      assert.equal(toolTable(all.value.tableId).rows.length, all.value.differences)
      const table = toolTable(totals.value.tableId)
      assert.equal(table.rows.length, totals.value.matchedDifferences)
      assert.ok(table.rows.every(r => r.field === '总分' && typeof r.engine.v === 'number' && r.engine.trace))
      // each difference says why, not only its cause category
      assert.ok(table.rows.every(r => typeof r.basis === 'string' && r.basis !== '—' && r.basis.length > 4), JSON.stringify(table.rows.map(r => r.basis)))
      assert.ok(table.rows.filter(r => r.cause === '规则').every(r => /规则对象/.test(r.basis)), JSON.stringify(table.rows.map(r => [r.cause, r.basis])))
      const cited = await answer(t.svc, {
        conclusion: '{n} 个站点总分和官方不一致，差得最多的是 {站}。',
        slots: { n: { count: totals.value.tableId }, 站: { cell: totals.value.tableId, column: '站点', sort: '差异 desc', rank: 1 } },
      })
      assert.equal(cited.value.error, undefined, JSON.stringify(cited.value))
      assert.equal(cited.meta.conclusion.numbers.n.v, totals.value.matchedDifferences)
      // stationsTableId: every station side by side, with its region and difficulty, citable by region
      const side = toolTable(all.value.stationsTableId)
      const run0 = t.runStore.get(run.id)
      const ids = new Set([...run0.result.scores.map(x => x.station), ...csv.trim().split('\n').slice(1).map(l => l.split(',')[0])])
      assert.equal(side.rows.length, ids.size)
      const g0 = run0.result.grades.find(g => g.line)
      const row0 = side.rows.find(r => r.station === g0.station)
      assert.equal(row0.engineGrade, g0.grade)
      assert.equal(row0.safetyLine, g0.line.safetyLine)
      assert.match(row0.engineTotal.text, /^\d+\.\d{2}$/, 'a score is shown to 2 decimals, not 75.50345106771836')
      assert.equal(row0.region, run0.input.stations.find(x => x.id === g0.station).group.排名区域)
      const region = row0.region
      const byRegion = await answer(t.svc, {
        conclusion: '{区} 有 {n} 个站，评级不一致的 {m} 个。',
        slots: { 区: { cell: all.value.stationsTableId, column: '排名区域', row: { 站点ID: g0.station } }, n: { count: all.value.stationsTableId, where: `排名区域 = ${region}` }, m: { count: all.value.stationsTableId, where: `排名区域 = ${region} 且 评级是否一致 = 不一致` } },
      })
      assert.equal(byRegion.value.error, undefined, JSON.stringify(byRegion.value))
      assert.equal(byRegion.meta.conclusion.numbers.n.v, side.rows.filter(r => r.region === region).length)
      // the rate and the counts are still over all stations
      assert.deepEqual(
        [totals.value.rate, totals.value.differences, totals.meta.totalDiffs, totals.value.byCause],
        [all.value.rate, all.value.differences, all.meta.totalDiffs, all.value.byCause],
      )

      const rules = await reconcileTool(t.svc, { city: '广州', file, runId: run.id, causes: '规则' })
      assert.ok(rules.meta.rows.length > 0)
      assert.ok(rules.meta.rows.every(r => r.cause === '规则'))
      assert.ok(rules.value.topDifferences.every(d => d.cause === '规则'))
      assert.equal(rules.meta.filter.matched, rules.meta.rows.length)
      assert.equal(rules.value.rate, all.value.rate)

      const both = await reconcileTool(t.svc, { city: '广州', file, runId: run.id, fields: '总分、评级', causes: ['规则'] })
      assert.ok(both.meta.rows.length > 0)
      assert.ok(both.meta.rows.every(r => r.cause === '规则' && ['总分', '评级'].includes(r.field)))
      assert.deepEqual(
        both.value.topDifferences.map(d => d.station).sort(),
        totals.value.topDifferences.map(d => d.station).filter(s => rules.value.topDifferences.some(r => r.station === s)).sort(),
      )
      assert.deepEqual(both.meta.filter, { fields: ['总分', '评级'], causes: ['规则'], matched: both.meta.rows.length })

      // an item or a cause nobody knows is refused with the usable values
      const badField = await reconcileTool(t.svc, { city: '广州', file, runId: run.id, fields: ['利润'] })
      assert.equal(badField.value.found, false)
      assert.match(badField.value.error, /利润/)
      for (const field of ['总分', '评级', '奖金', '扣罚', '站点名单']) assert.match(badField.value.error, new RegExp(field))
      assert.deepEqual(badField.value.availableFields, ['总分', '评级', '奖金', '扣罚', '站点名单'])
      const badCause = await reconcileTool(t.svc, { city: '广州', file, runId: run.id, causes: ['口径'] })
      assert.equal(badCause.value.found, false)
      assert.match(badCause.value.error, /口径/)
      for (const cause of ['映射', '规则', '覆盖', '数据批次']) assert.match(badCause.value.error, new RegExp(cause))
    } finally { rmSync(dir, { recursive: true, force: true }); t.cleanup() }
  })

  test('a synthetic official side labels the result 合成数据', async () => {
    const t = setup()
    try {
      const out = await reconcileTool(t.svc, { city: '广州', synthetic: true })
      assert.equal(out.value.found, undefined, JSON.stringify(out.value.error ?? ''))
      assert.equal(out.meta.synthetic, true)
      assert.equal(out.value.dataLabel, '合成数据')
      // the engine side on a synthetic warehouse: not the sample city, still labelled
      const warehouse = await t.runStore.compute(GZ, { ...structuredClone(t.runStore.get(out.value.runId).input), facts: { source: '合成数仓', note: '合成数据对账演示' } })
      const engineSide = await reconcileTool(t.svc, { city: '广州', synthetic: true, runId: warehouse.id })
      assert.equal(engineSide.value.found, undefined, JSON.stringify(engineSide.value.error ?? ''))
      assert.equal(engineSide.meta.sample, false)
      assert.equal(engineSide.meta.synthetic, true, 'the engine side is a synthetic warehouse')
      assert.equal(engineSide.value.dataLabel, '合成数据')
    } finally { t.cleanup() }
  })

  test('without a stored input an override stays a general candidate (no counterfactual), so it can tie with the rule', async () => {
    const t = setup()
    try {
      const run = await t.runStore.compute(GZ)
      const record = t.runStore.get(run.id)
      const { rows } = syntheticOfficial(t.doc, record.input)
      const { parseOfficial } = await import('../../engine/src/index.ts')
      const official = parseOfficial(`站点ID,总分,评级,奖金,扣罚\n${rows.map(r => [r.station, r.total ?? '', r.grade ?? '', r.bonus, r.penalty].join(',')).join('\n')}`)
      const report = reconcile({ result: record.result, official })
      const o = report.diffs.find(d => d.station === OVERRIDE_STATION)
      assert.equal(o.ambiguous, true, 'rule cascade (1) ties with the untested override (1): ambiguous, both listed')
      assert.equal(o.cause, '规则', 'the most upstream of the tied causes')
      assert.ok(o.candidates.some(c => c.cause === '覆盖' && c.keys.includes(OVERRIDE) && c.strength === 1))
    } finally { t.cleanup() }
  })

  test('a value the engine could not compute is attributed to 映射; extra official stations and tolerance edges', async () => {
    const t = setup()
    const dir = mkdtempSync(join(tmpdir(), 'dsa-official-'))
    try {
      const run = await t.runStore.compute(GZ)
      const { rows } = syntheticOfficial(t.doc, t.runStore.get(run.id).input, { perturb: false })
      const g20 = rows.find(r => r.station === 'G20')
      assert.equal(g20.total, null)
      const edited = rows.map(r => r.station === 'G20' ? { ...r, total: 75, grade: '合格' } : r.station === 'G01' ? { ...r, total: r.total + 0.01 } : r.station === 'G02' ? { ...r, total: r.total + 0.02 } : r)
      const text = ['站点ID,总分,评级,奖金,扣罚', ...edited.map(r => [r.station, r.total ?? '', r.grade ?? '', r.bonus, r.penalty].join(',')), 'G99,70,合格,0,0'].join('\n')
      const out = await reconcileTool(t.svc, { city: '广州', file: fileOf(dir, 'o.csv', text), runId: run.id })
      const by = Object.fromEntries(out.value.topDifferences.map(d => [d.station, d]))
      assert.deepEqual(Object.keys(by).sort(), ['G02', 'G20', 'G99'], 'G01 is off by exactly 0.01: within tolerance')
      assert.deepEqual([by.G20.cause, by.G20.candidates[0].strength], ['映射', 2])
      assert.match(by.G20.candidates[0].label, /缺值/)
      assert.deepEqual([by.G99.cause, by.G99.stage], ['数据批次', null])
      assert.match(by.G99.candidates[0].label, /引擎输入里没有/)
      assert.equal(out.value.stations, 21)
      const loose = await reconcileTool(t.svc, { city: '广州', file: fileOf(dir, 'o.csv', text), runId: run.id, tolerance: 0.05 })
      assert.equal(loose.value.differences, 2, 'a wider tolerance accepts G02')
    } finally { rmSync(dir, { recursive: true, force: true }); t.cleanup() }
  })

  test('refusals: no official file, a file outside data/official, a malformed file, an unknown run', async () => {
    const t = setup()
    const dir = mkdtempSync(join(tmpdir(), 'dsa-official-'))
    try {
      const none = await reconcileTool(t.svc, { city: '广州' })
      assert.equal(none.value.found, false)
      assert.match(none.value.error, /没有官方结果.*data\/official\/2026-10\/广州\.csv.*不要用样例数据凑/)
      assert.match(none.value.error, /synthetic: true/, 'on sample data the refusal names the synthetic settlement')
      assert.match((await reconcileTool(t.svc, { city: '广州', file: '/etc/passwd' })).value.error, /只能放在 data\/official/)
      // a relative escape that lands on /etc/passwd from wherever the repository is checked out (even under /tmp)
      assert.match((await reconcileTool(t.svc, { city: '广州', file: relative(REPO, '/etc/passwd') })).value.error, /只能放在 data\/official/)
      assert.match((await reconcileTool(t.svc, { city: '广州', file: fileOf(dir, 'bad.csv', '总分\n80') })).value.error, /站点列/)
      assert.match((await reconcileTool(t.svc, { city: '广州', file: join(dir, 'missing.csv') })).value.error, /找不到官方结果文件/)
      assert.match((await reconcileTool(t.svc, { city: '广州', file: fileOf(dir, 'ok.csv', '站点ID,总分\nG01,80'), runId: 'run-000000000000' })).value.error, /不存在/)
      assert.match((await reconcileTool(t.svc, { city: '广州', file: fileOf(dir, 'ok.csv', '站点ID,总分\nG01,80'), runId: 'nonsense' })).value.error, /不是 run-/)
      assert.throws(() => resolveOfficialPath('/repo', 'data/library/index.json'), /只能放在/)
      assert.ok(resolveOfficialPath('/repo', 'data/official/2026-10/广州.csv').endsWith('data/official/2026-10/广州.csv'))
    } finally { rmSync(dir, { recursive: true, force: true }); t.cleanup() }
  })

  test('synthetic: true on sample data makes a labelled synthetic settlement; a real data source is refused', async () => {
    const t = setup()
    try {
      const out = await reconcileTool(t.svc, { city: '广州', synthetic: true })
      assert.equal(out.value.found, undefined, JSON.stringify(out.value.error ?? ''))
      assert.match(out.value.officialFile, /合成官方结果/)
      assert.match(out.meta.officialFile, /不是真实结算/)
      assert.match(out.value.syntheticOfficial, /一致率不是验收结果/)
      assert.equal(out.value.label, 'assumed')
      assert.ok(out.value.differences > 0, 'known differences are planted')
      const run = t.runStore.get(out.value.runId)
      const real = await t.runStore.compute(GZ, { ...structuredClone(run.input), facts: { source: '生产数仓', note: '数仓取数' } })
      const refused = await reconcileTool(t.svc, { city: '广州', synthetic: true, runId: real.id })
      assert.equal(refused.value.found, false)
      assert.match(refused.value.error, /真实数据源，不能拿合成官方结果对账/)
    } finally { t.cleanup() }
  })

  test('computes the run itself when none is given, and inline text works as the official file', async () => {
    const t = setup()
    try {
      const run = await t.runStore.compute(GZ)
      const { csv } = syntheticOfficial(t.doc, t.runStore.get(run.id).input, { perturb: false })
      const out = await reconcileTool(t.svc, { city: '广州', officialText: csv })
      assert.equal(out.value.runId, run.id, 'the sample run of the same library is found, not recomputed')
      assert.equal(out.value.rate, 1)
      assert.equal(out.value.officialFile, '（对话内给出的文本）')
    } finally { t.cleanup() }
  })
})

describe('scripts/reconcile/backtest.mjs', () => {
  const SCRIPT = join(REPO, 'scripts/reconcile/backtest.mjs')
  const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: REPO })

  /** A library root holding 广州 as a 2026-09 scheme: the pipeline takes any month the index registers. */
  function septemberRoot(dir) {
    const root = join(dir, 'library')
    mkdirSync(join(root, '2026-09'), { recursive: true })
    cpSync(join(REPO, 'data/library/2026-10/广州'), join(root, '2026-09/广州'), { recursive: true })
    const gz = JSON.parse(readFileSync(join(REPO, 'data/library/index.json'), 'utf8')).find(e => e.scope.values[0] === '广州')
    const entry = { ...gz, versionId: gz.versionId.replace('2026-10', '2026-09'), period: '2026-09', dir: '2026-09/广州', label: gz.label.replace('2026-10', '2026-09') }
    writeFileSync(join(root, 'index.json'), JSON.stringify([entry]))
    return root
  }

  test('prints the report, saves the reconciliation, exits 1 below the line and 0 at 100%', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsa-backtest-'))
    try {
      const t = tempHost()
      try {
        const run0 = await t.runStore.compute(GZ)
        const input = t.runStore.get(run0.id).input, doc = t.store.doc(GZ)
        writeFileSync(join(dir, 'syn.csv'), syntheticOfficial(doc, input).csv)
        writeFileSync(join(dir, 'own.csv'), syntheticOfficial(doc, input, { perturb: false }).csv)
      } finally { t.cleanup() }
      const runs = join(dir, 'runs')
      const bad = run(['2026-10', '广州', '--official', join(dir, 'syn.csv'), '--runs', runs])
      assert.equal(bad.status, 1, bad.stderr)
      assert.match(bad.stdout, /一致率 75\.00%（15 \/ 20/)
      assert.match(bad.stdout, /G06 .*\[覆盖\]/)
      assert.match(bad.stdout, /G15 .*\[数据批次\]/)
      assert.match(bad.stdout, /G17 .*\[规则\]/)
      assert.match(bad.stdout, /样例城市（构造值/)
      assert.equal(readdirSync(runs).filter(f => /^reconcile-[0-9a-f]{12}\.json$/.test(f)).length, 1)
      assert.equal(readdirSync(runs).filter(f => /^run-[0-9a-f]{12}\.json$/.test(f)).length, 1)
      const good = run(['2026-10', '广州', '--official', join(dir, 'own.csv'), '--runs', runs, '--json'])
      assert.equal(good.status, 0, good.stderr)
      const record = JSON.parse(good.stdout)
      assert.deepEqual([record.rate, record.differences, record.passed, record.period], [1, 0, true, '2026-10'])
      assert.equal(new ReconcileStore(null, runs).list().length, 2)
      const nosave = run(['2026-10', '广州', '--official', join(dir, 'own.csv'), '--runs', join(dir, 'runs2'), '--no-save'])
      assert.equal(nosave.status, 0)
      assert.equal(existsSync(join(dir, 'runs2/reconcile-' + record.id.slice(10) + '.json')), false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('is period-agnostic: a 2026-09 library in the index is backtested the same way; an unknown period lists what exists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsa-backtest-'))
    try {
      const root = septemberRoot(dir)
      const doc = JSON.parse(readFileSync(join(root, '2026-09/广州/library.json'), 'utf8'))
      const sample = JSON.parse(readFileSync(join(REPO, 'engine/fixtures/sample-city.json'), 'utf8'))
      const station = sample.stations[0]
      // an explicit --input in the engine's input format, one station
      writeFileSync(join(dir, 'stations.json'), JSON.stringify({ stations: [station] }))
      const base = runCity(structuredClone(doc), { versionId: 'x', stations: [station] })
      const total = base.scores[0].total.value
      writeFileSync(join(dir, 'official.json'), JSON.stringify([{ station_id: station.id, total_score: Math.round(total * 100) / 100, grade: base.grades[0].grade }]))
      const ok = run(['2026-09', '广州', '--official', join(dir, 'official.json'), '--input', join(dir, 'stations.json'), '--root', root, '--runs', join(dir, 'runs')])
      assert.equal(ok.status, 0, ok.stdout + ok.stderr)
      assert.match(ok.stdout, /回测 2026-09 广州/)
      assert.match(ok.stdout, /一致率 100\.00%（1 \/ 1/)
      assert.match(ok.stdout, /自定义数据/)
      const none = run(['2026-08', '广州', '--official', join(dir, 'official.json'), '--root', root])
      assert.equal(none.status, 2)
      assert.match(none.stderr, /没有 2026-08.*已有的期间：2026-09/)
      assert.equal(run(['2026-09', '广州']).status, 2)
      assert.match(run(['2026-09', '广州', '--official', join(dir, 'nope.csv'), '--root', root]).stderr, /官方结果文件读不了/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
