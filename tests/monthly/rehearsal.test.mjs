// Stage I acceptance: a simulated 2026-11 is built in a temporary copy of the repository (never in the real reference/ or
// data/): 2026-10's trees copied with the period strings changed and a few edits (广州 A-level target line 100 → 98,
// 深圳 on-time 100-anchor 96.04% → 96.2%, one clause of 广州's 4.3 reworded), then `new-month.mjs` runs end to end.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { CompareService } from '../../library-host/src/compare.ts'
import { LibraryStore } from '../../library-host/src/store.ts'
import { ProposalService } from '../../library-host/src/proposals.ts'
import { adaptSample, RunStore } from '../../library-host/src/runs.ts'
import { runCity } from '../../engine/src/index.ts'
import { formatMonthReport } from '../../scripts/library/new-month-core.mjs'
import { rehearsalRepo } from './rehearsal-repo.mjs'

const run = promisify(execFile)
const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
const CITIES = ['广州', '深圳', '上海']
const id = (city, period) => `xiaoxiang_partner_station:${city}:${period}`
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const cleanEnv = () => { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; return env }

// what the rehearsal must not touch in the real repository (the real 2026-11, when its trees have arrived, included)
const REAL = ['reference/2026-11', 'data/library/2026-11', 'data/library/decisions/2026-11.json', 'tests/library/golden-2026-11.json', 'data/library/index.json']
const realState = () => REAL.map(path => existsSync(join(REPO, path)) && statSync(join(REPO, path)).isFile() ? readFileSync(join(REPO, path), 'utf8') : existsSync(join(REPO, path)))

describe('2026-11 演练', () => {
  const realBefore = realState()
  let t, dir, report
  const lib = (city, period) => readJson(join(dir, 'data/library', period, city, 'library.json'))
  const index = () => readJson(join(dir, 'data/library/index.json'))
  const stateOf = (city, period) => index().find(e => e.dir === `${period}/${city}`)?.state

  before(async () => {
    t = rehearsalRepo(CITIES)
    dir = t.dir
    const { stdout } = await run(process.execPath, ['scripts/library/new-month.mjs', '2026-11', '--json'], { cwd: dir, env: cleanEnv(), maxBuffer: 64 * 1024 * 1024 })
    report = JSON.parse(stdout)
  })
  after(() => t?.cleanup())

  test('真实仓库没有被动过', () => {
    assert.deepEqual(realState(), realBefore)
  })

  test('golden-2026-11.json 已生成，且读到了改过的数', () => {
    const golden = readJson(join(dir, 'tests/library/golden-2026-11.json'))
    assert.equal(golden.period, '2026-11')
    assert.deepEqual(Object.keys(golden.cities).sort(), [...CITIES].sort())
    assert.equal(golden.cities.广州.gradeLines.lines.find(l => l.grade === 'A').target, 98)
    assert.equal(golden.cities.深圳.mainTable.items.find(i => i.item === '配送准时率').t100, 0.962)
    assert.equal(golden.cities.深圳.mainTable.items.find(i => i.item === '配送准时率').t0, 0.88)
  })

  test('逐城市对比正好找到改过的地方', () => {
    const by = Object.fromEntries(report.cities.map(c => [c.city, c.diff]))
    const text = list => list.map(u => `${u.address} ${u.text}`)
    assert.deepEqual([by.上海.removed, by.上海.added], [0, 0], '没改的城市没有差异（年月不算）')
    assert.deepEqual(by.深圳.units.removed.map(u => u.text), ['96.04%'])
    assert.deepEqual(by.深圳.units.added.map(u => u.text), ['96.2%'])
    assert.deepEqual(by.广州.units.removed.map(u => u.address).sort(), ['b141r1c1', 'b43'])
    assert.deepEqual(by.广州.units.added.map(u => u.address).sort(), ['b141r1c1', 'b43'])
    assert.ok(text(by.广州.units.added).some(x => x.includes('b141r1c1 98')))
    assert.ok(text(by.广州.units.added).some(x => x.includes('0 分档=目标值*1.2')))
  })

  test('决策表：只有被改动条款影响的那条标“需重审”，其余沿用，引擎口径沿用', () => {
    const prev = readJson(join(dir, 'data/library/decisions/2026-10.json'))
    const next = readJson(join(dir, 'data/library/decisions/2026-11.json'))
    assert.equal(next.period, '2026-11')
    assert.equal(next.carriedFrom.period, '2026-10')
    assert.equal(next.decisions.length, prev.decisions.length)
    const flagged = next.decisions.filter(d => d.review)
    assert.deepEqual(flagged.map(d => d.key), ['duration-2.1km-direction'])
    assert.equal(flagged[0].review, '需重审')
    assert.deepEqual(flagged[0].reviewCities, ['广州'])
    assert.match(flagged[0].reviewDiff[0].before, /目标值\*1\.15/)
    assert.match(flagged[0].reviewDiff[0].after, /目标值\*1\.2/)
    for (const d of next.decisions.filter(d => !d.review)) {
      const { review: _r, reviewCities: _c, reviewDiff: _d, ...rest } = d
      assert.deepEqual(rest, prev.decisions.find(p => p.key === d.key), `${d.key} 原样沿用`)
    }
    assert.deepEqual(next.interpretations, prev.interpretations)
    assert.equal(report.decisions.needsReview.length, 1)
    assert.equal(report.decisions.carried.length + report.decisions.inactive.length, prev.decisions.length - 1)
  })

  test('逐城市导入：测试 0 失败', () => {
    for (const c of report.cities) {
      assert.equal(c.import.status, 'written', `${c.city}：${(c.import.reasons ?? []).join('；')}`)
      assert.equal(c.import.tests.fail, 0, c.city)
      assert.ok(c.import.tests.tests > 50, c.city)
      assert.equal(c.import.base, c.city, '参照的是同一城市的上月库')
      assert.equal(c.import.basePeriod, '2026-10')
    }
  })

  test('阈值变化写进了新库，用例跟着规则走', () => {
    const rule = lib('深圳', '2026-11').scoringRules.find(r => r.item === '配送准时率')
    assert.deepEqual(rule.params.anchors.map(a => a.value), [0.88, 0.94, 0.962])
    const cases = lib('深圳', '2026-11').testCases.filter(c => c.rule === rule.id)
    assert.ok(cases.some(c => c.input.X === 0.962 && c.expected === 100), '锚点用例跟着新的 100 分锚点走')
    assert.ok(cases.some(c => /上月输入/.test(c.note ?? '')), '重算过的用例注明了上月的输入和期望')
    assert.equal(lib('深圳', '2026-10').scoringRules.find(r => r.item === '配送准时率').params.anchors[2].value, 0.9604, '上月库没动')
    assert.equal(lib('广州', '2026-11').gradeRules.find(r => r.id === 'grade_monthly').lines.find(l => l.group['站点难度'] === 'A').targetLine, 98)
  })

  test('有需重审决策的库是 draft，疑点保持 open，对象不整体确认', () => {
    assert.equal(stateOf('广州', '2026-11'), 'draft')
    const gz = lib('广州', '2026-11')
    assert.equal(gz.scheme.state, 'draft')
    const open = gz.validationIssues.filter(i => i.status !== 'resolved')
    assert.equal(open.length, 1)
    assert.match(open[0].original, /目标值\*1\.2/, '疑点原文已改成本月的写法')
    const entry = report.cities.find(c => c.city === '广州')
    assert.deepEqual(entry.needsReview, ['duration-2.1km-direction'])
    assert.equal(entry.awaitingReview.length, 1)
    assert.equal(entry.newIssues.length, 0)
  })

  test('本月成为 current 的城市，上月库归档；draft 的城市上月库仍是 current', () => {
    for (const city of ['深圳', '上海']) {
      assert.equal(stateOf(city, '2026-11'), 'current')
      assert.equal(stateOf(city, '2026-10'), 'archived')
      const old = lib(city, '2026-10')
      assert.equal(old.scheme.state, 'archived')
      const last = old.changeLog.at(-1)
      assert.deepEqual([last.field, last.before, last.after, last.origin], ['state', 'current', 'archived', 'system'])
      assert.match(last.reason, /2026-11/)
      assert.equal(index().find(e => e.dir === `2026-10/${city}`).logSeq, last.seq)
    }
    assert.equal(stateOf('广州', '2026-10'), 'current')
    assert.equal(stateOf('东莞', '2026-10'), 'current', '没参与演练的城市不受影响')
  })

  test('归档版本仍能计算和对比：新旧口径在同一批数据上的影响', async () => {
    const store = new LibraryStore(join(dir, 'data/library'))
    const service = new ProposalService(store, { repoRoot: dir })
    const runs = new RunStore(store, { pipeline: () => service.pipeline(), sample: () => service.sample(), engineVersion: () => service.engineVersion(), dir: join(dir, 'data/runs') })
    const compare = new CompareService(store, runs)

    const sz = await compare.compare(id('深圳', '2026-10'), id('深圳', '2026-11'))
    assert.equal(sz.sameCity, true)
    assert.equal(sz.from.state, 'archived')
    assert.deepEqual(sz.diff.counts, { added: 0, removed: 0, changed: 2, unchanged: 170 })
    assert.deepEqual(sz.diff.objects.map(o => o.id).sort(), ['score_delivery_on_time_rate', 'target_ontime_t100'])
    assert.deepEqual(sz.diff.objects.find(o => o.id === 'score_delivery_on_time_rate').fields.map(f => [f.path, f.from, f.to]), [['params.anchors[2].value', 0.9604, 0.962]])
    const s = sz.impact.summary
    assert.equal(s.stations, 20)
    assert.equal(s.totalChanged, 12, '准时率在 94%~96.2% 之间的站点总分变了')
    assert.equal(s.gradeChanged, 0)
    assert.equal(s.payoutChanged, 0)
    assert.ok(s.maxTotalDelta > 0.2 && s.maxTotalDelta < 0.3, String(s.maxTotalDelta))
    assert.ok(sz.impact.stations.filter(x => x.totalDelta).every(x => x.totalDelta < 0), '锚点抬高，分数只会降')
    assert.equal(s.poolBefore, s.poolAfter)
    const g12 = sz.impact.stations.find(x => x.station === 'G12')
    assert.ok(Math.abs(g12.before.total - 95.20424836601309) < 1e-9 && g12.totalDelta < -0.2)

    const gz = await compare.compare(id('广州', '2026-10'), id('广州', '2026-11'))
    assert.deepEqual(gz.diff.objects.map(o => [o.id, o.fields.map(f => [f.path, f.from, f.to])]), [['grade_monthly', [['lines[站点难度:A].targetLine', 100, 98]]]])
    assert.equal(gz.impact.summary.stations, 20)

    const cities = await compare.compare(id('广州', '2026-11'), id('深圳', '2026-11'))
    assert.equal(cities.sameCity, false)
    assert.ok(cities.diff.counts.changed > 0)
    assert.equal(cities.impact.stations.length, 20)
    await assert.rejects(() => compare.compare(id('广州', '2026-10'), 'xiaoxiang_partner_station:无此城:2026-10'), /没有指标库版本/)
  })

  test('重审之后：改决策、去掉标记，应用后库成为 current，上月库归档', async () => {
    const tablePath = join(dir, 'data/library/decisions/2026-11.json')
    const table = readJson(tablePath)
    const entry = table.decisions.find(d => d.key === 'duration-2.1km-direction')
    entry.match.originalIncludes = '0 分档=目标值*1.2'
    entry.decision = entry.decision.replace('1.15', '1.2')
    for (const mark of ['review', 'reviewCities', 'reviewDiff']) delete entry[mark]
    writeFileSync(tablePath, `${JSON.stringify(table, null, 2)}\n`)
    const { stdout } = await run(process.execPath, ['scripts/library/apply-decisions.mjs', '广州', '--period', '2026-11'], { cwd: dir, env: cleanEnv() })
    assert.match(stdout, /仍未解决的疑点 0 条/)
    assert.match(stdout, /已归档：xiaoxiang_partner_station:广州:2026-10/)
    assert.equal(stateOf('广州', '2026-11'), 'current')
    assert.equal(stateOf('广州', '2026-10'), 'archived')
    assert.equal(lib('广州', '2026-11').scheme.state, 'current')
    const tests = await run(process.execPath, ['--test', '--test-reporter=tap', 'tests/library/*.test.mjs'], { cwd: dir, env: cleanEnv(), maxBuffer: 64 * 1024 * 1024 }).catch(e => e)
    assert.match(String(tests.stdout), /^# fail 0$/m, String(tests.stdout).split('\n').filter(l => /^\s*not ok/.test(l) && !/TODO/.test(l)).join('\n'))
  })
})

describe('方案参数跟着原文走：新开站免考 14 天改成 21 天', () => {
  // 深圳的两处原文（考核剔除规则、排班出勤准确率的说明）都改成 21 天；样例城市的新站 G12 按开站 18 天算
  const TO_21 = [
    { what: '考核剔除规则 14 → 21 天', block: 87, from: '14 天内不考核', to: '21 天内不考核' },
    { what: '排班出勤准确率说明 14 → 21 天', block: 93, item: 4, from: '14 天内不考核', to: '21 天内不考核' },
  ]
  let t, report
  before(async () => {
    t = rehearsalRepo(['深圳'], { edits: { 深圳: TO_21 } })
    const { stdout } = await run(process.execPath, ['scripts/library/new-month.mjs', '2026-11', '--json'], { cwd: t.dir, env: cleanEnv(), maxBuffer: 64 * 1024 * 1024 })
    report = JSON.parse(stdout)
  })
  after(() => t?.cleanup())

  test('新库的 withinDays 是 21，报告写明 14 → 21；解释这一条的决策标“需重审”', () => {
    const city = report.cities.find(c => c.city === '深圳')
    assert.equal(city.import.status, 'written', (city.import.reasons ?? []).join('；'))
    const lib = readJson(join(t.dir, 'data/library/2026-11/深圳/library.json'))
    assert.equal(lib.overrides.find(o => o.id === 'override_new_station_exam_exemption').change.withinDays, 21)
    assert.equal(readJson(join(t.dir, 'data/library/2026-10/深圳/library.json')).overrides.find(o => o.id === 'override_new_station_exam_exemption').change.withinDays, 14)
    const moved = city.import.decisions.parameters.filter(p => p.before !== p.value)
    assert.deepEqual(moved.map(p => [p.key, p.before, p.value]), [['new-station-exempt-days', 14, 21]])
    assert.match(formatMonthReport(report), /方案参数变了：new-station-exempt-days 14 → 21/)
    // b86 also holds the low-achievement clause, so the decision that interprets it is re-reviewed too
    assert.deepEqual(city.needsReview.sort(), ['low-achievement-as-met', 'new-station-reweight'])
  })

  test('同一个开站 18 天的新站：10 月照常考核，11 月免考', () => {
    const sample = readJson(join(REPO, 'engine/fixtures/sample-city.json'))
    const result = period => {
      const lib = readJson(join(t.dir, 'data/library', period, '深圳/library.json'))
      const input = adaptSample(sample, { versionId: lib.scheme.versionId, scope: lib.scheme.scope })
      input.stations.find(s => s.id === 'G12').facts.newStationDays = 18
      return runCity(lib, input).scores.find(s => s.station === 'G12')
    }
    const oct = result('2026-10')
    const nov = result('2026-11')
    assert.ok(!oct.appliedOverrides.includes('override_new_station_exam_exemption'))
    assert.ok(nov.appliedOverrides.includes('override_new_station_exam_exemption'))
    assert.notEqual(nov.total.value, oct.total.value)
  })
})

describe('new-month.mjs 的边界', () => {
  test('--dry-run：报告和正式运行一样，但仓库里什么都不写', async () => {
    const t = rehearsalRepo(['深圳'])
    try {
      const before = readFileSync(join(t.dir, 'data/library/index.json'), 'utf8')
      const { stdout } = await run(process.execPath, ['scripts/library/new-month.mjs', '2026-11', '--dry-run', '--json'], { cwd: t.dir, env: cleanEnv(), maxBuffer: 64 * 1024 * 1024 })
      const report = JSON.parse(stdout)
      assert.equal(report.dryRun, true)
      assert.equal(report.cities[0].import.status, 'written', '临时副本里走完了整个流程')
      assert.equal(report.cities[0].state, 'current')
      assert.equal(readFileSync(join(t.dir, 'data/library/index.json'), 'utf8'), before)
      assert.ok(!existsSync(join(t.dir, 'data/library/decisions/2026-11.json')))
      assert.ok(!existsSync(join(t.dir, 'data/library/2026-11')))
      assert.ok(!existsSync(join(t.dir, 'tests/library/golden-2026-11.json')))
    } finally { t.cleanup() }
  })

  test('没有解析树、决策表已存在：拒绝，并说明原因', async () => {
    const real = await run(process.execPath, ['scripts/library/new-month.mjs', '2027-01'], { cwd: REPO, env: cleanEnv() }).catch(e => e)
    assert.equal(real.code, 2)
    assert.match(real.stderr, /reference\/2027-01/)
    const t = rehearsalRepo(['深圳'])
    try {
      writeFileSync(join(t.dir, 'data/library/decisions/2026-11.json'), '{}\n')
      const again = await run(process.execPath, ['scripts/library/new-month.mjs', '2026-11'], { cwd: t.dir, env: cleanEnv() }).catch(e => e)
      assert.equal(again.code, 2)
      assert.match(again.stderr, /--force/)
    } finally { t.cleanup() }
  })
})
