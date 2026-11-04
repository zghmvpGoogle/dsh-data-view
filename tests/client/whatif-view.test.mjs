// Pure helpers for 失分分析 / 改善模拟: bar width, median tone, the next-grade sentence, the 10-row cap.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  adjustHeading, byLoss, deltaTone, formatAdjustValue, formatMeasure, formatSignedMoney, formatSignedScore, gradeChangeMark, isDisplayedZero,
  lossBarPercent, maxLoss, medianDelta, medianLine, nextGradeLine, overrideLabel, restLabel, restZeroLabel, SAMPLE_UNREAL, splitAdjusts,
  splitAffected, SYNTHETIC_UNREAL, unrealNote,
} from '../../client-ui/src/client/library/results/whatif-view.ts'

describe('失分条', () => {
  test('宽度按最大正失分，负失分和零是空条', () => {
    const items = [{ lost: 4 }, { lost: 10 }, { lost: -2 }, { lost: 0 }]
    assert.equal(maxLoss(items), 10)
    assert.equal(lossBarPercent(10, 10), 100)
    assert.equal(lossBarPercent(4, 10), 40)
    assert.equal(lossBarPercent(0, 10), 0)
    assert.equal(lossBarPercent(-3, 10), 0)
    assert.equal(lossBarPercent(5, 0), 0)
    assert.equal(lossBarPercent(Number.NaN, 10), 0)
    assert.deepEqual(byLoss(items).map(item => item.lost), [10, 4, 0, -2])
  })
})

describe('与区域中位数', () => {
  test('高于中位数为正，低于为负，接近 0 持平', () => {
    assert.equal(medianDelta(80, 70), 10)
    assert.equal(medianDelta(null, 70), null)
    assert.equal(medianDelta(80, null), null)
    assert.equal(deltaTone(10), 'up')
    assert.equal(deltaTone(-0.2), 'down')
    assert.equal(deltaTone(0.04), 'flat')
    assert.equal(deltaTone(null), 'none')
    assert.equal(formatSignedScore(1.2), '+1.2')
    assert.equal(formatSignedScore(-3), '−3.0')
    assert.equal(formatSignedScore(0), '持平')
    assert.equal(formatSignedMoney(1200), '+1,200.00')
    assert.equal(formatSignedMoney(-2.5), '−2.50')
    assert.equal(formatSignedMoney(0), '0')
  })
})

describe('数据来源标注', () => {
  test('样例和合成标明不是真实结果，实测不标', () => {
    assert.equal(unrealNote('sample', false), SAMPLE_UNREAL)
    assert.equal(unrealNote('warehouse', true), SYNTHETIC_UNREAL)
    assert.equal(unrealNote('custom', false, '样例数据 · 广州'), SAMPLE_UNREAL)
    assert.equal(unrealNote('warehouse', false, '合成数仓 · 广州'), SYNTHETIC_UNREAL)
    assert.equal(unrealNote('warehouse', false, '生产数仓'), null)
    assert.match(SAMPLE_UNREAL, /样例数据/)
    assert.match(SAMPLE_UNREAL, /不是真实结果/)
    assert.match(SYNTHETIC_UNREAL, /合成数据/)
    assert.match(SYNTHETIC_UNREAL, /不是真实结果/)
  })
})

describe('距下一级文案', () => {
  test('可达时拼出改度量的句子，达不到时用原因', () => {
    const line = nextGradeLine({
      reachable: true,
      measureName: '严重超时8-30分钟',
      from: 12,
      to: 3,
      gradeAfter: '良好',
      note: '忽略',
      totalBefore: 61.2,
      totalAfter: 78.4,
      bonusBefore: 0,
      bonusAfter: 1200,
    })
    assert.equal(line, '把严重超时8-30分钟从 12 改到 3 可升到良好，总分 61.2 → 78.4，奖金 0.00 → 1,200.00')
    assert.equal(nextGradeLine({
      reachable: true, measureName: null, from: null, to: 1.5, gradeAfter: null, note: '',
      totalBefore: null, totalAfter: 80, bonusBefore: 0, bonusAfter: 0,
    }).startsWith('把该度量从 — 改到'), true)
    assert.equal(nextGradeLine({
      reachable: false, measureName: null, from: null, to: null, gradeAfter: null, note: '已是最高级（优秀），没有下一级',
      totalBefore: 90, totalAfter: 90, bonusBefore: 1, bonusAfter: 1,
    }), '已是最高级（优秀），没有下一级')
    assert.equal(formatMeasure(1.25), '1.25')
    assert.equal(overrideLabel('override_x', '新站免考'), '新站免考')
    assert.equal(overrideLabel('override_x', 'override_x'), 'override_x')
    assert.equal(overrideLabel('override_x', '  '), 'override_x')
  })
})

describe('改善前后对比', () => {
  test('评级上升是 ↑，下降是 ↓，不变是持平', () => {
    assert.deepEqual(gradeChangeMark('合格', '良好'), { text: '↑', tone: 'up' })
    assert.deepEqual(gradeChangeMark('良好', '合格'), { text: '↓', tone: 'down' })
    assert.deepEqual(gradeChangeMark('良好', '良好'), { text: '持平', tone: 'flat' })
    assert.deepEqual(gradeChangeMark(null, '合格'), { text: '↑', tone: 'up' })
    assert.deepEqual(gradeChangeMark('优秀', null), { text: '↓', tone: 'down' })
    assert.deepEqual(gradeChangeMark(null, null), { text: '持平', tone: 'flat' })
  })

  test('总分和奖金变化沿用带符号格式', () => {
    assert.equal(formatSignedScore(0.6), '+0.6')
    assert.equal(formatSignedMoney(4119.09), '+4,119.09')
    assert.equal(formatSignedScore(-1), '−1.0')
  })
})

describe('调分小节', () => {
  test('标题带符号，0 分项收进其余 N 项', () => {
    assert.equal(adjustHeading(0.2), '+0.2')
    assert.equal(adjustHeading(-1.25), '−1.3')
    assert.equal(adjustHeading(0), '0.0')
    assert.equal(adjustHeading(null), '—')
    assert.equal(formatAdjustValue(5), '5.0')
    assert.equal(formatAdjustValue(-5), '−5.0')
    assert.equal(formatAdjustValue(null), '—')
    assert.equal(isDisplayedZero(0), true)
    assert.equal(isDisplayedZero(0.04), true)
    assert.equal(isDisplayedZero(-0.2), false)
    assert.equal(isDisplayedZero(null), false)
    const split = splitAdjusts([
      { item: '安全管理', score: 5 },
      { item: '全距离段单均配送时长', score: -5 },
      { item: '甲', score: 0 },
      { item: '乙', score: 0.01 },
      { item: '丙', score: null },
    ])
    assert.deepEqual(split.shown.map(item => item.item), ['安全管理', '全距离段单均配送时长', '丙'])
    assert.equal(split.zeroCount, 2)
    assert.equal(restZeroLabel(2), '其余 2 项为 0')
    assert.equal(restZeroLabel(0), null)
  })
})

describe('失分卡片的中位数', () => {
  test('有差值时写区域中位数，缺数据写原因', () => {
    assert.deepEqual(medianLine(49.8, 82.9, '广州-A'), { text: '区域中位数 −33.1', tone: 'down', signed: '−33.1' })
    assert.equal(medianLine(80, 80, '广州-A').signed, '持平')
    assert.equal(medianLine(null, 80, '广州-A').text, '无同区域中位数')
    assert.equal(medianLine(80, 80, null).text, '无排名区域')
  })
})

describe('受影响站点', () => {
  test('最多 10 行，其余写另有 N 个站点', () => {
    const rows = Array.from({ length: 12 }, (_, i) => i)
    const split = splitAffected(rows)
    assert.equal(split.shown.length, 10)
    assert.equal(split.rest, 2)
    assert.equal(restLabel(2), '另有 2 个站点')
    assert.equal(restLabel(0), null)
    assert.equal(splitAffected([1, 2, 3]).rest, 0)
  })
})
