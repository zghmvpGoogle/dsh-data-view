// F2.2 缺值与零 / F2.5 站点详情去重：算不出一律“—”带原因，零只在真的算出 0 时出现。
// 四种站点 / 考核项：未评级、免考、不参评、缺度量，加一个正常站点对照。
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  bonusCell, cellLabel, detailView, itemCell, penaltyCell, rankCell, totalCell,
} from '../../client-ui/src/client/library/results/derive.ts'
import { byLoss, lossRow } from '../../client-ui/src/client/library/results/whatif-view.ts'

const weight = { id: 'w', name: '配送准时率', kind: 'weight', weight: 10, unit: 'ratio' }
const rules = [weight]
const item = (partial = {}) => ({ score: 80, metric: 0.98, trace: 't', missing: null, exempt: false, ...partial })
const station = (partial = {}) => ({
  id: 'S', name: '站', group: { 排名区域: '东区' }, total: 80, totalTrace: null, grade: '良好', baseGrade: '良好',
  gradeTrace: null, region: '东区', rank: 2, bonus: 1200, penalty: 0, paid: true, excluded: null, payoutTrace: null,
  items: { w: item() }, notes: [], ...partial,
})

const normal = station()
const ungraded = station({ grade: null, baseGrade: null, total: null, rank: null, bonus: 0, penalty: 0, paid: false,
  items: { w: item({ score: null, metric: null, missing: '缺度量：准时订单' }) }, notes: ['配送准时率：缺度量：准时订单', '总分：配送准时率没有得分'] })
const exempt = station({ items: { w: item({ score: null, exempt: true, missing: '新站免考' }) } })
const excluded = station({ grade: null, total: null, rank: null, bonus: 0, penalty: 0, paid: false, excluded: '开站不满 30 天',
  items: { w: item({ score: null, metric: null }) }, notes: ['开站不满 30 天'] })
const missingItem = station({ items: { w: item({ score: null, metric: null, missing: '缺度量：准时订单' }) } })

describe('结果表每一格', () => {
  test('正常站点：数照写，扣罚算出 0 写 0.00 并置灰', () => {
    assert.deepEqual(totalCell(normal), { text: '80.0' })
    assert.deepEqual(rankCell(normal), { text: '2' })
    assert.deepEqual(bonusCell(normal), { text: '1,200.00' })
    assert.deepEqual(penaltyCell(normal), { text: '0.00', muted: true })
    assert.deepEqual(itemCell(normal, weight), { text: '80.0' })
    assert.deepEqual(penaltyCell(station({ penalty: 300 })), { text: '300.00' })
  })
  test('未评级：总分、排名、奖金、扣罚都是“—”，不写 0', () => {
    assert.equal(totalCell(ungraded).text, '—')
    assert.equal(rankCell(ungraded).text, '—')
    assert.deepEqual(bonusCell(ungraded), { text: '—', reason: '未评级，不算奖惩' })
    assert.deepEqual(penaltyCell(ungraded), { text: '—', reason: '未评级，不算奖惩' })
    assert.deepEqual(itemCell(ungraded, weight), { text: '—', reason: '缺度量：准时订单' })
    assert.equal(cellLabel(bonusCell(ungraded)), '算不出，未评级，不算奖惩')
  })
  test('旧运行没有 paid 字段：未评级且奖惩都是 0 时也是“—”', () => {
    const old = { ...ungraded }
    delete old.paid
    assert.equal(bonusCell(old).text, '—')
  })
  test('未评级但运行里有奖惩行（引擎给每个站都写一行，倍数为空、0 和 0）：仍是“—”', () => {
    const rowed = { ...ungraded, paid: true, bonus: 0, penalty: 0 }
    assert.deepEqual(bonusCell(rowed), { text: '—', reason: '未评级，不算奖惩' })
    assert.deepEqual(penaltyCell(rowed), { text: '—', reason: '未评级，不算奖惩' })
    assert.equal(bonusCell({ ...rowed, bonus: 50 }).text, '50.00', '未评级却有钱：照写，不藏')
    assert.deepEqual(bonusCell(station({ grade: '合格', paid: false })), { text: '—', reason: '这个站点没有奖惩记录' })
  })
  test('免考：写“免考”，是标记不是数', () => {
    assert.deepEqual(itemCell(exempt, weight), { text: '免考', mark: true, reason: '新站免考' })
  })
  test('不参评：每一格都是“—”，原因写不参评', () => {
    for (const cell of [totalCell(excluded), rankCell(excluded), bonusCell(excluded), penaltyCell(excluded), itemCell(excluded, weight)]) {
      assert.deepEqual(cell, { text: '—', reason: '不参评：开站不满 30 天' })
    }
  })
  test('缺度量的考核项：得分“—”带原因', () => {
    assert.deepEqual(itemCell(missingItem, weight), { text: '—', reason: '缺度量：准时订单' })
    assert.deepEqual(itemCell(station({ items: {} }), weight), { text: '—', reason: '这次运行没有这个考核项' })
  })
})

describe('失分分析每一行', () => {
  const scored = { score: 80, lost: 2, reason: undefined }
  const unscored = { score: null, lost: 0, reason: '没有得分' }
  test('有分：指标值、得分、失分照写', () => {
    assert.deepEqual(lossRow(scored, normal.items.w, 'ratio'), { metric: '98.00%', score: '80.0', lost: '2.0', scored: true, reason: null })
  })
  test('缺度量：得分和失分都是“—”，原因写一次', () => {
    assert.deepEqual(lossRow(unscored, missingItem.items.w, 'ratio'), { metric: '—', score: '—', lost: '—', scored: false, reason: '缺度量：准时订单' })
    assert.equal(lossRow(unscored, undefined).reason, '没有得分')
  })
  test('免考：得分写免考，失分“—”', () => {
    assert.deepEqual(lossRow(unscored, exempt.items.w, 'ratio'), { metric: '98.00%', score: '免考', lost: '—', scored: false, reason: '新站免考' })
  })
  test('没有得分的项排在最后', () => {
    assert.deepEqual(byLoss([unscored, { score: 90, lost: 1 }, scored]).map(i => i.lost), [2, 1, 0])
  })
})

describe('站点详情：每个原因只写一次', () => {
  test('没有总分：原因写在总分下面一次，说明里不再重复；改善模拟换成一句原因', () => {
    const view = detailView(ungraded, rules)
    assert.equal(view.totalReason, '配送准时率没有得分')
    assert.deepEqual(view.notes, [])
    assert.match(view.simBlocked, /没有总分/)
  })
  test('不参评：头部写不参评，说明里不重复', () => {
    const view = detailView(excluded, rules)
    assert.equal(view.totalReason, '不参评：开站不满 30 天')
    assert.deepEqual(view.notes, [])
  })
  test('无排名区域只在头部写一次', () => {
    const view = detailView(station({ region: null, group: {}, rank: 1 }), rules)
    assert.equal(view.rankLine, '无排名区域')
    assert.equal(detailView(normal, rules).rankLine, '区域排名 2 · 东区')
  })
  test('考核项之外的说明保留；有总分时可以模拟', () => {
    const view = detailView(station({ notes: ['评级由「良好」调整为「合格」'] }), rules)
    assert.deepEqual(view.notes, ['评级由「良好」调整为「合格」'])
    assert.equal(view.simBlocked, null)
  })
})
