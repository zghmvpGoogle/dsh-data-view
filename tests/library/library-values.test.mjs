// L1 value transcription: the numbers in the library are the numbers in the scheme.
// Every expectation comes from the scheme tree (scheme.mjs), not from another library.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { known } from './known-issues.mjs'
import { allLibraries, exprText } from './library.mjs'
import { norm, numbersIn, resolve, units } from './scheme.mjs'

const CATEGORY = { 权重项: 'weight', 调分项: 'adjust', 调级项: 'grade' }
const MEASURE = { 配送完成单量: 'completed_delivery_orders' }
const sameNumber = (a, b) => Math.abs(a - b) < 1e-9

/** The 分值 cell a rule should have: `10`, `[-5,5]`, or `-`. */
function scoreText(rule) {
  if (rule.category === 'weight') return String(rule.weight)
  if (rule.category === 'adjust') return `[${rule.scoreRange.join(',')}]`
  return '-'
}

/** Pair a rule's anchors with the table's 0 / 80 / 100 columns: lowest score ↔ t0, highest ↔ t100. */
function anchorColumns(anchors) {
  const sorted = [...anchors].sort((a, b) => a.score - b.score)
  const pairs = [['t0', sorted[0]], ['t100', sorted.at(-1)]]
  if (sorted.length === 3) pairs.push(['t80', sorted[1]])
  return pairs
}

for (const { city, label, library, tree, facts } of allLibraries()) {
  const rows = new Map(facts.mainTable.items.map(item => [item.item, item]))
  const rule = id => library.payoutRules.find(r => r.id === id) ?? library.gradeRules.find(r => r.id === id)

  describe(`指标库 ${label} · 数值与方案一致`, () => {
    test('计分规则与主考核表一一对应', { todo: known(city, 'rules-match-table') }, () => {
      const names = library.scoringRules.map(r => norm(r.item))
      assert.deepEqual(names.filter(name => !rows.has(name)), [], '库里有、主表没有')
      assert.deepEqual([...rows.keys()].filter(name => !names.includes(name)), [], '主表有、库里没有')
    })

    test('类别、权重和分值区间与主考核表一致', { todo: known(city, 'weights') }, () => {
      const differ = library.scoringRules.filter(r => rows.has(norm(r.item))).flatMap(r => {
        const row = rows.get(norm(r.item))
        return CATEGORY[row.category] === r.category && row.score === scoreText(r) ? [] : [`${r.item}：库 ${r.category} ${scoreText(r)}，原文 ${row.category} ${row.score}`]
      })
      assert.deepEqual(differ, [])
    })

    test('计分锚点与主考核表的 0/80/100 档一致', { todo: known(city, 'anchors') }, () => {
      const differ = []
      for (const r of library.scoringRules) {
        const row = rows.get(norm(r.item))
        if (!row) continue
        if (r.template === 'daily_breach_penalty' && typeof row.t100 === 'number' && !sameNumber(r.params.threshold, row.t100)) {
          differ.push(`${r.item} 阈值：库 ${r.params.threshold}，原文 ${row.t100}`)
        }
        if (!r.params?.anchors) continue
        for (const [column, anchor] of anchorColumns(r.params.anchors)) {
          const want = row[column]
          if (want === null) continue
          const ok = typeof want === 'number' ? typeof anchor.value === 'number' && sameNumber(anchor.value, want) : exprText(anchor.value) === want
          if (!ok) differ.push(`${r.item} ${column}：库 ${typeof anchor.value === 'number' ? anchor.value : exprText(anchor.value)}，原文 ${want}`)
        }
      }
      assert.deepEqual(differ, [])
    })

    test('常量目标值都写在所引用的原文里', { todo: known(city, 'targets-cited') }, () => {
      const quoted = new Map(library.sourceBlocks.map(block => [block.id, block.text]))
      const missing = library.targets.filter(t => t.valueKind === 'constant').filter(t => {
        const pool = t.meta.source.flatMap(id => numbersIn(resolve(tree, id) ?? quoted.get(id)))
        return !pool.some(v => sameNumber(v, t.value))
      }).map(t => `${t.id}=${t.value}`)
      assert.deepEqual(missing, [])
    })

    test('等级线与方案一致', { todo: known(city, 'grade-lines') }, () => {
      const want = facts.gradeLines.lines.filter(line => line.target !== null || line.safety !== null).map(line => [line.grade, line.target, line.safety])
      const got = rule('grade_monthly').lines.map(line => [Object.values(line.group).join(''), line.targetLine, line.safetyLine])
      assert.deepEqual(got, want)
    })

    test('奖惩参数与方案一致', { todo: known(city, 'payout-params') }, () => {
      const p = facts.payout
      assert.equal(rule('payout_bonus_pool').params.basePerOrder, p.basePerOrder, '基础奖励标准')
      const m = rule('payout_allocation').params.multiples
      assert.deepEqual([m.优秀, m.良好, m.合格], p.multiples, '奖励倍数')
      const pen = rule('payout_penalty').params
      assert.deepEqual([pen.frontShare, pen.frontRate, pen.backRate], [p.penalty.frontShare, p.penalty.frontRate, p.penalty.backRate], '强排扣罚')
    })

    test('奖金包范围与方案一致，不一致时有分析师说明', { todo: known(city, 'bonus-pool-scope') }, () => {
      const params = rule('payout_bonus_pool').params
      const scope = params.pool ? params.pool.split('+') : library.scheme.scope.values
      const same = [...scope].sort().join() === [...facts.bonusPool.cities].sort().join()
      assert.ok(same || params.scopeNote, `库 ${scope.join('+')}，原文 ${facts.bonusPool.cities.join('+')}，且没有说明`)
    })

    test('评级与奖惩按原文写明的单量计权', { todo: known(city, 'payout-weight') }, () => {
      const want = MEASURE[facts.bonusPool.measure]
      const differ = [...library.gradeRules, ...library.payoutRules].filter(r => r.machine?.weight && r.machine.weight !== want).map(r => `${r.id}：${r.machine.weight}`)
      assert.deepEqual(differ, [], `原文为“${facts.bonusPool.measure}”（${want}）`)
    })

    test('月度评级与奖惩有可执行模板', { todo: known(city, 'payout-executable') }, () => {
      const missing = ['grade_monthly', 'payout_bonus_pool', 'payout_allocation', 'payout_penalty'].filter(id => !rule(id)?.machine)
      assert.deepEqual(missing, [])
    })

    test('“极差占比豁免”覆盖规则与方案 5.6 节对应', { todo: known(city, 'worst-share') }, () => {
      const has = library.overrides.some(o => /极差站?占比/.test(o.name + o.condition))
      assert.equal(has, facts.hasWorstShareRule)
    })

    test('方案没有 5.6 补充规则时，库里（疑点、决策、对象说明）不再提极差豁免', { todo: known(city, 'worst-share-wording') }, () => {
      if (facts.hasWorstShareRule) return
      const hits = []
      const walk = (value, path) => {
        if (typeof value === 'string') { if (/极差豁免|极差站?占比|5\.6/.test(value)) hits.push(`${path}：${value.slice(0, 50)}`) }
        else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) if (key !== 'decisionKey') walk(child, `${path}.${key}`) // a decision key is a name (delivery-complaint-rate-no-5.6), not a claim
      }
      walk({ ...library, sourceBlocks: undefined, changeLog: undefined }, city)
      assert.deepEqual(hits, [])
    })

    test('奖金包和奖惩总金额公式是本方案原文，“其他项”只在原文有的公式里', { todo: known(city, 'payout-formulas') }, () => {
      const text = units(tree).map(unit => norm(unit.text)).join('\n')
      const pool = rule('payout_bonus_pool'), total = rule('payout_station_total')
      assert.ok(text.includes(norm(pool.formula)), `奖金包公式不在原文里：${pool.formula}`)
      assert.ok(text.includes(norm(total.formula)), `奖惩总金额公式不在原文里：${total.formula}`)
      assert.equal('otherItems' in total.params, norm(total.formula).includes('其他项'), '奖惩总金额的 params.otherItems 与公式里有没有“其他项”不一致')
      const issue = library.validationIssues.find(i => i.refs.includes('payout_station_total') && i.problem.includes('其他项'))
      if (issue) {
        const both = norm(pool.formula).includes('其他项') && norm(total.formula).includes('其他项')
        assert.equal(issue.problem.includes('两处都有未定义的“其他项”'), both, `疑点 #${issue.id} 对“其他项”的说法与原文不符`)
      }
    })

    // 老城/新城名单 is read from the scheme text; the new-city clause must be true for the cities this scheme covers.
    test('新城名单与适用城市：名单内的城市有 change.cities，没有“本城市不在名单内”的错误说法', { todo: known(city, 'new-city-list') }, () => {
      const unit = units(tree).find(u => /当前新城[:：]/.test(norm(u.text)))
      const list = /当前新城[:：]([^；;。]+)/.exec(norm(unit?.text))?.[1].split(/[、，,]/) ?? []
      const inScope = library.scheme.scope.values.filter(name => list.includes(name))
      const attribute = library.entities.find(e => e.id === 'city').groupAttributes.find(a => a.name === '新老城')
      assert.deepEqual(attribute.currentNewCities, list, 'entity city 的当前新城名单与原文不一致')
      const override = library.overrides.find(o => o.id === 'override_new_city_effective_capacity')
      assert.deepEqual(override.change.cities ?? [], inScope, 'change.cities 应是适用城市与新城名单的交集')
      const strings = [override.change.text, ...library.validationIssues.filter(i => i.refs.includes(override.id)).flatMap(i => [i.problem, i.resolution?.decision, i.resolution?.rationale])].filter(Boolean)
      const wrong = []
      for (const text of strings) {
        if (inScope.length && /本城市不在新城名单/.test(text)) wrong.push(`「${text.slice(0, 60)}」说本城市不在名单内，但 ${inScope.join('、')} 在名单内`)
        for (const m of text.matchAll(/([^，。；]+?)不在新城名单里/g)) {
          const named = m[1].split('、').filter(name => list.includes(name))
          if (named.length) wrong.push(`「${m[0]}」里的 ${named.join('、')} 在名单内`)
        }
      }
      assert.deepEqual(wrong, [])
    })
  })
}
