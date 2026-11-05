// The pieces of the monthly flow on their own: which decisions need re-review, how a decision table is carried over,
// archiving, the apply core skipping marked decisions, the period-agnostic helpers, and the host's read-only guards for
// archived versions.
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { applyDecisions } from '../../scripts/library/apply-decisions-core.mjs'
import { archiveSuperseded, chooseBase, superseded, syncIndexState } from '../../scripts/library/lifecycle.mjs'
import { carryDecisionTable, decisionChanges } from '../../scripts/library/new-month-core.mjs'
import { latestPeriod, periods, goldenPath } from '../library/scheme.mjs'
import { allLibraries } from '../library/library.mjs'
import { ReviewStore } from '../../library-host/src/reviews.ts'
import { tempLibrary } from '../host/temp-library.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const masked = text => (text ?? '').replace(/\s+/g, '')

describe('跨月：哪些决策要重审', () => {
  const prevLib = {
    scheme: { versionId: 'xiaoxiang_partner_station:广州:2026-10' },
    entities: [], measures: [], metrics: [], targets: [], overrides: [], gradeRules: [], payoutRules: [],
    scoringRules: [
      { id: 'rule_a', meta: { source: ['b1r1c1', 'b2_1'] } },
      { id: 'rule_b', meta: { source: ['b3'] } },
    ],
    sourceBlocks: [
      { id: 'b1r1c1', text: '100' }, { id: 'b2_1', text: '站点得分不超过一百二十分且不低于零分' }, { id: 'b3', text: '达成目标值时站点得分为一百分' },
    ],
    validationIssues: [
      { id: 1, location: '4.1', original: '甲条款原文很长很长很长', refs: [] },
      { id: 2, location: '4.2', original: '乙条款原文很长很长很长', refs: [] },
      { id: 3, location: '4.3', original: '丙条款原文很长很长很长', refs: [] },
    ],
  }
  const table = {
    decisions: [
      { key: 'orig-changed', match: { location: '4.1', originalIncludes: '甲条款' } },
      { key: 'patched-cell-changed', match: { location: '4.2', originalIncludes: '乙条款' }, patches: [{ op: 'set', target: 'rule_a', path: 'weight', value: 1 }] },
      { key: 'patched-quote-changed', match: { location: '4.2', originalIncludes: '乙条款' }, patches: [{ op: 'copy', target: 'rule_b', path: 'x', from: { target: 'rule_a', path: 'y' } }] },
      { key: 'untouched', match: { location: '4.3', originalIncludes: '丙条款' } },
      { key: 'other-city', match: { location: '4.3', originalIncludes: '丙条款' }, appliesTo: ['深圳'] },
      { key: 'not-applicable', match: { location: '4.3', originalIncludes: '丙条款' }, notApplicable: { 广州: '没有这条' } },
      { key: 'no-issue', match: { location: '9.9', originalIncludes: '没有' } },
    ],
  }
  const unit = (address, text) => ({ address, section: '', text, key: masked(text) })
  const call = (diff, prevText, nextText) => decisionChanges({ prevLib, table, diff, prevText, nextText, masked })

  test('疑点原文不见了、所改对象引用的原文变了才标记；其余沿用', () => {
    const prevText = masked('甲条款原文很长很长很长乙条款原文很长很长很长丙条款原文很长很长很长站点得分不超过一百二十分且不低于零分达成目标值时站点得分为一百分')
    const nextText = masked('甲条款原文改了很长很长乙条款原文很长很长很长丙条款原文很长很长很长站点得分不超过一百二十分且不低于零分达成目标值时站点得分为九十分')
    const diff = { removed: [unit('b1r1c1', '100'), unit('b3', '达成目标值时站点得分为一百分')], added: [unit('b1r1c1', '98'), unit('b3', '达成目标值时站点得分为九十分')] }
    const changes = call(diff, prevText, nextText)
    assert.equal(changes.get('orig-changed').length, 1)
    assert.equal(changes.get('orig-changed')[0].what, '疑点原文')
    assert.equal(changes.get('patched-cell-changed').length, 1, '补丁改的对象引用的表格数 100 → 98')
    assert.equal(changes.get('patched-cell-changed')[0].what, '对象原文')
    assert.equal(changes.get('patched-cell-changed')[0].after, '98')
    assert.equal(changes.get('patched-quote-changed').length, 2, 'copy 的来源对象和目标对象都看：一条数、一句话')
    assert.deepEqual(changes.get('untouched'), [])
    assert.ok(!changes.has('other-city') && !changes.has('not-applicable') && !changes.has('no-issue'), '不适用的城市、对不上疑点的决策不参与')
  })

  test('什么都没变：全部沿用', () => {
    const text = masked('甲条款原文很长很长很长乙条款原文很长很长很长丙条款原文很长很长很长站点得分不超过一百二十分且不低于零分达成目标值时站点得分为一百分')
    const changes = call({ removed: [], added: [] }, text, text)
    assert.deepEqual([...changes.values()].flat(), [])
  })

  test('复制决策表：标记变化的，清掉旧标记，其余原样', () => {
    const prevTable = { period: '2026-10', decisions: [{ key: 'a', x: 1, review: '需重审', reviewCities: ['深圳'] }, { key: 'b', x: 2 }, { key: 'c', x: 3 }], interpretations: [{ key: 'i' }] }
    const changes = new Map([['广州', new Map([['a', []], ['b', [{ city: '广州', what: '疑点原文', object: '#1', before: 'x', after: 'y' }]]])], ['深圳', new Map([['a', []]])]])
    const { table, summary } = carryDecisionTable({ prevTable, period: '2026-11', from: '2026-10', changes, now: 'T' })
    assert.equal(table.period, '2026-11')
    assert.deepEqual(table.carriedFrom, { period: '2026-10', at: 'T' })
    assert.deepEqual(table.decisions[0], { key: 'a', x: 1 }, '上月的旧标记不带过来')
    assert.equal(table.decisions[1].review, '需重审')
    assert.deepEqual(table.decisions[1].reviewCities, ['广州'])
    assert.deepEqual(table.decisions[2], { key: 'c', x: 3 })
    assert.deepEqual(summary, { carried: ['a'], needsReview: ['b'], inactive: ['c'] })
    assert.deepEqual(table.interpretations, prevTable.interpretations)
    assert.equal(prevTable.decisions[0].review, '需重审', '上月的表没被改')
  })
})

describe('应用决策表时跳过“需重审”的决策', () => {
  const real = readJson(join(REPO, 'data/library/decisions/2026-10.json'))
  const fresh = () => {
    const lib = readJson(join(REPO, 'data/library/2026-10/广州/library.json'))
    // The state before decisions: issues open, objects pending.
    for (const issue of lib.validationIssues) { issue.status = 'open'; delete issue.resolution }
    for (const kind of ['entities', 'measures', 'metrics', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules']) for (const o of lib[kind]) o.meta.status = 'pending'
    lib.aggregation.meta.status = 'pending'
    lib.scheme.state = 'draft'
    return lib
  }

  test('标了需重审的决策不应用，疑点保持 open，库保持 draft，对象不整体确认', () => {
    const table = structuredClone(real)
    table.decisions.find(d => d.key === 'duration-2.1km-direction').review = '需重审'
    const lib = fresh()
    const result = applyDecisions({ lib, table, period: '2026-10' })
    assert.deepEqual(result.report.needsReview, ['duration-2.1km-direction'])
    assert.equal(result.open.length, 1)
    assert.equal(lib.scheme.state, 'draft')
    assert.ok(lib.scoringRules.some(r => r.meta.status === 'pending'))
    assert.equal(result.applied, table.decisions.length - 1 - result.report.notApplicable.length)
  })

  test('reviewCities 只让列出的城市跳过', () => {
    const table = structuredClone(real)
    Object.assign(table.decisions.find(d => d.key === 'duration-2.1km-direction'), { review: '需重审', reviewCities: ['深圳'] })
    const lib = fresh()
    const result = applyDecisions({ lib, table, period: '2026-10' })
    assert.deepEqual(result.report.needsReview, [])
    assert.equal(lib.scheme.state, 'current')
  })

  test('决策对不上疑点时也不整体确认', () => {
    const table = structuredClone(real)
    table.decisions.find(d => d.key === 'duration-2.1km-direction').match.originalIncludes = '这句话不存在'
    const lib = fresh()
    const result = applyDecisions({ lib, table, period: '2026-10' })
    assert.deepEqual(result.report.unmatched, ['duration-2.1km-direction'])
    assert.ok(lib.scoringRules.every(r => r.meta.status === 'pending'))
  })
})

describe('方案参数：每次应用都从本城市原文重新读', () => {
  const real = readJson(join(REPO, 'data/library/decisions/2026-10.json'))
  const gz = () => readJson(join(REPO, 'data/library/2026-10/广州/library.json'))
  const exemption = lib => lib.overrides.find(o => o.id === 'override_new_station_exam_exemption')
  const blocksOf = (lib, id) => lib.sourceBlocks.filter(b => exemption(lib).meta.source.includes(b.id) && b.id === id)

  test('原文改成 21 天，应用后 withinDays 是 21，变更日志写明取自哪些原文块', () => {
    const lib = gz()
    for (const block of lib.sourceBlocks.filter(b => exemption(lib).meta.source.includes(b.id))) block.text = block.text.replace('14 天内不考核', '21 天内不考核')
    const result = applyDecisions({ lib, table: structuredClone(real), period: '2026-10', now: '2026-11-01T00:00:00.000Z' })
    assert.equal(result.ok, true, JSON.stringify(result.report.missing))
    assert.equal(exemption(lib).change.withinDays, 21)
    const entry = result.report.parameters.find(p => p.key === 'new-station-exempt-days')
    assert.deepEqual([entry.before, entry.value], [14, 21])
    const log = lib.changeLog.filter(c => c.time === '2026-11-01T00:00:00.000Z')
    assert.deepEqual(log.map(c => [c.target, c.field, c.before, c.after]), [['override_new_station_exam_exemption', 'change.withinDays', 14, 21]])
    assert.match(log[0].reason, /方案参数 new-station-exempt-days：取自原文 b86、b92i4/)
  })

  test('读不到数、几处不一致时应用失败；库里没有这条规则的城市跳过', () => {
    const unreadable = gz()
    for (const block of unreadable.sourceBlocks.filter(b => exemption(unreadable).meta.source.includes(b.id))) block.text = block.text.replace('14 天内不考核', '两周内不考核')
    const a = applyDecisions({ lib: unreadable, table: structuredClone(real), period: '2026-10' })
    assert.equal(a.ok, false)
    assert.ok(a.report.missing.some(m => /^new-station-exempt-days：override_new_station_exam_exemption 引用的原文（b86、b92i4）里读不到/.test(m)), JSON.stringify(a.report.missing))

    const split = gz()
    blocksOf(split, 'b86')[0].text = blocksOf(split, 'b86')[0].text.replace('14 天内不考核', '21 天内不考核')
    const b = applyDecisions({ lib: split, table: structuredClone(real), period: '2026-10' })
    assert.equal(b.ok, false)
    assert.ok(b.report.missing.some(m => m === 'new-station-exempt-days：原文里几处的数不一致（b86=21、b92i4=14）'), JSON.stringify(b.report.missing))
    assert.equal(exemption(split).change.withinDays, 14, '读不准就不改')

    const none = gz()
    none.overrides = none.overrides.filter(o => o.id !== 'override_new_station_exam_exemption')
    const c = applyDecisions({ lib: none, table: structuredClone(real), period: '2026-10' })
    assert.ok(!c.report.parameters.some(p => p.target === 'override_new_station_exam_exemption'))
    // the decision patches on the missing object still fail; the parameters of that object are skipped
    assert.ok(!c.report.missing.some(m => /^new-station-(exempt-days|first-day-orders)：/.test(m)), JSON.stringify(c.report.missing))
  })
})

describe('归档', () => {
  const setup = states => {
    const dir = mkdtempSync(join(tmpdir(), 'dsa-archive-'))
    const root = join(dir, 'library')
    const index = []
    for (const [period, state] of states) {
      mkdirSync(join(root, period, '广州'), { recursive: true })
      const lib = { scheme: { versionId: `v:广州:${period}`, state }, changeLog: [{ seq: 3 }] }
      writeFileSync(join(root, period, '广州', 'library.json'), `${JSON.stringify(lib)}\n`)
      index.push({ versionId: lib.scheme.versionId, period, dir: `${period}/广州`, scope: { values: ['广州'] }, state, logSeq: 3 })
    }
    writeFileSync(join(root, 'index.json'), `${JSON.stringify(index)}\n`)
    return { dir, root, lib: (period) => readJson(join(root, period, '广州', 'library.json')), index: () => readJson(join(root, 'index.json')) }
  }

  test('新版本是 current：更早的版本归档，库和 index 都改，变更日志记一条', () => {
    const t = setup([['2026-09', 'archived'], ['2026-10', 'current'], ['2026-11', 'current']])
    try {
      assert.deepEqual(superseded(t.index(), '2026-11/广州').map(e => e.period), ['2026-10'])
      const { archived } = archiveSuperseded({ libraryRoot: t.root, dir: '2026-11/广州', now: 'T' })
      assert.deepEqual(archived, ['v:广州:2026-10'])
      assert.deepEqual(t.index().map(e => e.state), ['archived', 'archived', 'current'])
      assert.equal(t.lib('2026-10').scheme.state, 'archived')
      assert.deepEqual(t.lib('2026-10').changeLog.at(-1), { seq: 4, time: 'T', target: 'v:广州:2026-10', field: 'state', before: 'current', after: 'archived', reason: '2026-11 的库 v:广州:2026-11 成为 current，上月版本归档', origin: 'system' })
      assert.equal(t.index()[1].logSeq, 4)
      assert.deepEqual(archiveSuperseded({ libraryRoot: t.root, dir: '2026-11/广州' }).archived, [], '再来一次什么都不做')
      assert.equal(t.lib('2026-11').changeLog.length, 1, '新版本不动')
    } finally { rmSync(t.dir, { recursive: true, force: true }) }
  })

  test('新版本是 draft：上月版本不动；之后库变成 current 再同步 index 时才归档', () => {
    const t = setup([['2026-10', 'current'], ['2026-11', 'draft']])
    try {
      assert.deepEqual(archiveSuperseded({ libraryRoot: t.root, dir: '2026-11/广州' }).archived, [])
      assert.deepEqual(t.index().map(e => e.state), ['current', 'draft'])
      const lib = t.lib('2026-11')
      lib.scheme.state = 'current'
      writeFileSync(join(t.root, '2026-11/广州/library.json'), JSON.stringify(lib))
      assert.deepEqual(syncIndexState({ libraryRoot: t.root, dir: '2026-11/广州', now: 'T' }), ['v:广州:2026-10'])
      assert.deepEqual(t.index().map(e => e.state), ['archived', 'current'])
    } finally { rmSync(t.dir, { recursive: true, force: true }) }
  })

  test('参照库：同一城市最近的更早月份，没有就取同月份的广州', () => {
    const t = setup([['2026-09', 'archived'], ['2026-10', 'current']])
    try {
      assert.deepEqual(chooseBase({ libraryRoot: t.root, city: '广州', period: '2026-11' }), { base: '广州', basePeriod: '2026-10' })
      assert.deepEqual(chooseBase({ libraryRoot: t.root, city: '广州', period: '2026-10' }), { base: '广州', basePeriod: '2026-09' })
      assert.deepEqual(chooseBase({ libraryRoot: t.root, city: '宁波', period: '2026-11' }), { base: '广州', basePeriod: '2026-11' })
    } finally { rmSync(t.dir, { recursive: true, force: true }) }
  })
})

describe('不绑定期间', () => {
  test('golden 与库测试按 reference/ 下的期间来', () => {
    assert.ok(periods().includes('2026-10'))
    // the default period is the newest one with a library; a month whose trees arrived without a library is skipped
    assert.equal(latestPeriod(), periods().filter(p => allLibraries().some(lib => lib.period === p)).at(-1))
    assert.match(goldenPath('2026-11'), /golden-2026-11\.json$/)
    assert.ok(allLibraries().every(lib => lib.label === `${lib.city} ${lib.period}`))
    assert.ok(allLibraries().length >= 10)
  })
})

describe('归档版本只读（Host）', () => {
  const archiveAll = t => {
    const index = readJson(join(t.root, 'index.json'))
    writeFileSync(join(t.root, 'index.json'), JSON.stringify(index.map(e => ({ ...e, state: 'archived' }))))
    t.store.invalidate()
  }

  test('提案：期间的库都归档时拒绝', async () => {
    const t = tempLibrary()
    try {
      archiveAll(t)
      const key = readJson(join(t.root, 'decisions/2026-10.json')).decisions[0].key
      await assert.rejects(() => t.service.propose({ key, period: '2026-10', decision: '换个说法', rationale: '测试', feedback: '测试', patches: [] }), /归档/)
    } finally { t.cleanup() }
  })

  test('提案：期间里还有未归档的库时，应用只动未归档的', async () => {
    const t = tempLibrary()
    try {
      const index = readJson(join(t.root, 'index.json'))
      index.find(e => e.dir === '2026-10/上海').state = 'archived'
      writeFileSync(join(t.root, 'index.json'), JSON.stringify(index))
      t.store.invalidate()
      const before = readFileSync(join(t.root, '2026-10/上海/library.json'), 'utf8')
      const key = readJson(join(t.root, 'decisions/2026-10.json')).decisions.find(d => !d.patches?.length && !d.appliesTo && !d.notApplicable).key
      const proposal = await t.service.propose({ key, period: '2026-10', decision: `${readJson(join(t.root, 'decisions/2026-10.json')).decisions.find(d => d.key === key).decision}（补充说明）`, rationale: '测试', feedback: '测试', patches: [] })
      assert.ok(!proposal.impact.cities.some(c => c.city === '上海'), '归档的上海不在影响里')
      assert.equal(readFileSync(join(t.root, '2026-10/上海/library.json'), 'utf8'), before)
    } finally { t.cleanup() }
  })

  test('核对：归档版本拒绝记录', () => {
    const t = tempLibrary()
    try {
      archiveAll(t)
      const reviews = new ReviewStore(t.store)
      assert.throws(() => reviews.record('xiaoxiang_partner_station:广州:2026-10', 'grade_monthly', { checklist: { 引用原文逐字一致: true } }, 'owner'), /归档版本只读/)
    } finally { t.cleanup() }
  })
})
