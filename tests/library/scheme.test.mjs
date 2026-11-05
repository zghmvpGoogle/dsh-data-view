// The scheme trees themselves: the golden facts are current, every city parses,
// and each scheme is consistent with itself.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { known } from './known-issues.mjs'
import { buildGolden, goldenPath, periods } from './scheme.mjs'

for (const period of periods()) {
  test(`golden-${period}.json 与方案原文同步（否则运行 npm run golden -- --period ${period}）`, () => {
    assert.deepEqual(JSON.parse(readFileSync(goldenPath(period), 'utf8')), buildGolden(period))
  })
}

for (const [period, city, facts] of periods().flatMap(p => Object.entries(buildGolden(p).cities).map(([c, f]) => [p, c, f]))) {
  describe(`方案 ${city} ${period}`, () => {
    test('适用区域能解析出城市', () => {
      assert.ok(facts.applicable.cities.length > 0, '没有找到“本方案适用于：…”')
    })

    test('主考核表每项都有类别，权重项合计 100', () => {
      // 项数随月份变（2026-10 是 17 项，2026-11 加了调分项）：只要求每项能归到权重项、调分项、调级项
      assert.ok(facts.mainTable.items.length > 0, '没有读出主考核表')
      assert.deepEqual(facts.mainTable.items.filter(item => !['权重项', '调分项', '调级项'].includes(item.category)).map(item => item.item), [])
      const weights = facts.mainTable.items.filter(item => item.category === '权重项').map(item => Number(item.score))
      assert.equal(weights.reduce((sum, w) => sum + w, 0), 100)
    })

    test('等级线表存在，填了值的行目标线高于安全线', () => {
      const filled = facts.gradeLines.lines.filter(line => line.target !== null || line.safety !== null)
      assert.ok(filled.length > 0, '没有找到等级线表')
      const bad = filled.filter(line => !(typeof line.target === 'number' && typeof line.safety === 'number' && line.target > line.safety))
      assert.deepEqual(bad, [])
    })

    test('奖金包范围与适用区域一致', { todo: known('scheme', city, 'bonus-pool-scope') }, () => {
      assert.deepEqual([...facts.bonusPool.cities].sort(), [...facts.applicable.cities].sort())
    })

    test('奖惩参数齐全', () => {
      assert.ok(facts.payout.basePerOrder > 0, '基础奖励标准')
      assert.ok(facts.payout.multiples?.length === 3, '奖励倍数')
      assert.ok(facts.payout.penalty, '强排扣罚')
    })
  })
}
