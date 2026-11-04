// Presentation of 度量与映射 and 规则 (docs/ui-guidelines.md, plan §10 P4).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  MEASURE_HINT, citedLabel, coverageByMeasure, creditLine, datasetLabel, filterText, mappingSource, matchesChip,
  measureCounts, measureState, measureStatus, quotedFields, resultText, schemeText, sqlText, stateBadge,
  verificationFacts, verificationHint,
} from '../../client-ui/src/client/library/measures/present.ts'
import { actOn, confNeedsReview, confText, impactClip, looksLikeId } from '../../client-ui/src/client/library/rules/present.ts'

test('度量状态：已验证 / 合成数据已验证 / 已映射未验证 / 未映射', () => {
  const verified = { verification: { passed: true, synthetic: false } }
  const synthetic = { verification: { passed: true, synthetic: true } }
  const failed = { verification: { passed: false, synthetic: false } }
  assert.equal(measureState(verified, true), 'verified')
  assert.equal(measureState(synthetic, true), 'synthetic')
  assert.equal(measureState({ verification: null }, true), 'unverified')
  assert.equal(measureState(failed, true), 'failed')
  assert.equal(measureState(null, true), 'unmapped')
  assert.equal(measureState(null, false), 'unknown')
  assert.deepEqual(stateBadge('verified'), { tone: 'ok', text: '已验证' })
  assert.deepEqual(stateBadge('synthetic'), { tone: 'neutral', text: '合成数据已验证' })
  assert.notEqual(stateBadge('synthetic').tone, 'ok')
  assert.deepEqual(stateBadge('unverified'), { tone: 'warn', text: '已映射未验证' })
  assert.deepEqual(stateBadge('unmapped'), { tone: 'warn', text: '未映射' })
  assert.deepEqual(stateBadge('failed'), { tone: 'error', text: '验证未通过' })
  for (const state of ['verified', 'unverified', 'failed', 'unmapped', 'unknown']) {
    assert.ok(stateBadge(state).text.length <= 6, state)
  }
})

test('合成数据已验证：视图模型、映射行、数据源都能给出，且不计入未验证', () => {
  const raw = { state: 'verified', dataset: 'synthetic-warehouse', rows: 60, nulls: 0, matchesTruth: true }
  assert.deepEqual(verificationHint(null, raw, null), { passed: true, synthetic: true })
  assert.deepEqual(verificationHint({ passed: true, synthetic: true }, undefined, null), { passed: true, synthetic: true })
  assert.deepEqual(verificationHint(null, undefined, { verified: true, synthetic: true }), { passed: true, synthetic: true })
  assert.deepEqual(verificationHint({ passed: true, synthetic: false }, 'verified', null), { passed: true, synthetic: false })
  const base = { mapping: null, known: false, rawVerification: undefined, rawMapped: false, source: null }
  assert.equal(measureStatus({ ...base, mapping: { verification: { passed: true, synthetic: true } }, known: true }), 'synthetic')
  assert.equal(measureStatus({ ...base, mapping: { verification: null }, known: true, rawVerification: raw, rawMapped: true }), 'synthetic')
  assert.equal(measureStatus({ ...base, mapping: { verification: null }, known: true, source: { verified: true, synthetic: true } }), 'synthetic')
  assert.equal(measureStatus({ ...base, source: { verified: true, synthetic: true } }), 'synthetic')
  assert.equal(measureStatus({ ...base, source: { verified: true, synthetic: false } }), 'verified')
  assert.equal(measureStatus({ ...base, mapping: { verification: null }, known: true }), 'unverified')
  assert.equal(measureStatus(base), 'unknown')
  const coverage = coverageByMeasure({
    kind: 'warehouse', synthetic: true, error: null,
    mappings: { measureIds: [{ id: 'pushed_delivery_orders', verified: true }, { id: 'late_orders', verified: false }] },
  })
  assert.equal(coverage.get('pushed_delivery_orders')?.synthetic, true)
  assert.equal(measureStatus({ ...base, source: coverage.get('pushed_delivery_orders') ?? null }), 'synthetic')
  assert.equal(measureStatus({ ...base, known: true, source: coverage.get('late_orders') ?? null }), 'unverified')
  assert.equal(coverageByMeasure({ kind: 'sample', synthetic: false, error: null, mappings: { measureIds: [] } }).size, 0)
  const counts = measureCounts(['verified', 'synthetic', 'unverified', 'failed', 'unmapped'])
  assert.deepEqual(counts, { all: 5, unmapped: 1, mapped: 4, unverified: 2 })
  assert.equal(matchesChip('synthetic', 'unverified'), false)
  assert.equal(matchesChip('synthetic', 'mapped'), true)
  assert.equal(matchesChip('unverified', 'unverified'), true)
})

test('筛选计数：未验证是已映射但没核对过的，合成数据已验证不计入', () => {
  const counts = measureCounts(['verified', 'synthetic', 'unverified', 'failed', 'unmapped', 'unknown'])
  assert.deepEqual(counts, { all: 6, unmapped: 2, mapped: 4, unverified: 2 })
  assert.equal(matchesChip('unverified', 'unverified'), true)
  assert.equal(matchesChip('failed', 'unverified'), true)
  assert.equal(matchesChip('synthetic', 'unverified'), false)
  assert.equal(matchesChip('unmapped', 'unverified'), false)
  assert.equal(matchesChip('verified', 'mapped'), true)
  assert.equal(matchesChip('synthetic', 'mapped'), true)
  assert.equal(matchesChip('unknown', 'unmapped'), true)
  assert.equal(matchesChip('verified', 'all'), true)
})

test('映射来源正文只写字段，表名作为标识单独给出，标题保留完整表达式', () => {
  const source = mappingSource('report_灯塔_订单_站点', 'sum("推配单量")')
  assert.equal(source.text, '推配单量')
  assert.equal(source.table, 'report_灯塔_订单_站点')
  assert.equal(source.title, 'report_灯塔_订单_站点 · sum("推配单量")')
  const ratio = mappingSource('report_配送时长考核', 'sum("分子") / nullif(sum("分母"), 0)')
  assert.equal(ratio.text, '分子、分母')
  assert.deepEqual(quotedFields('sum("推配单量") + sum("推配单量")'), ['推配单量'])
  assert.equal(mappingSource('', '').text, '未映射')
  assert.deepEqual(citedLabel(['准时率', '超时率']), { text: '2 个指标', title: '准时率、超时率' })
  assert.equal(citedLabel([]).text, '无')
})

test('方案口径不用英文汇总名，过滤条件为空时有一句说明', () => {
  assert.equal(schemeText('count', 'order'), '计数，单位为单')
  assert.equal(schemeText('avg', 'minute'), '平均，单位为分钟')
  assert.equal(schemeText('sum', 'person'), '合计，单位为人')
  assert.equal(schemeText('sum', 'order_per_rider'), '合计，单位为单/人')
  assert.equal(schemeText('sum', '分钟'), '合计，单位为分钟')
  assert.equal(filterText(''), '没有过滤条件')
  assert.equal(filterText('无'), '没有过滤条件')
  assert.equal(filterText('剔除自提单。'), '剔除自提单。')
})

test('取值语句优先用 sql；验证记录带数据集、行数、空值和抽样，不露出内部数据集 id', () => {
  assert.equal(sqlText({ sql: 'select 1', value: 'sum("推配单量")' }, ''), 'select 1')
  assert.equal(sqlText({ value: 'sum("推配单量")' }, ''), 'sum("推配单量")')
  assert.equal(sqlText(undefined, 'sum("超时单量")'), 'sum("超时单量")')
  const facts = verificationFacts({
    state: 'verified',
    dataset: 'synthetic-warehouse',
    at: '2026-10',
    rows: 60,
    nulls: 0,
    matchesTruth: true,
    sample: [['G001', 10745], ['G002', null]],
  }, null)
  assert.equal(facts.dataset, '合成数仓')
  assert.equal(facts.dataset.includes('synthetic'), false)
  assert.equal(facts.rows, 60)
  assert.equal(facts.nulls, 0)
  assert.equal(facts.synthetic, true)
  assert.deepEqual(facts.sample[0], { key: 'G001', value: '10745' })
  assert.equal(facts.sample[1].value, '空')
  assert.equal(resultText(facts), '与真值一致 · 2026-10')
  assert.equal(datasetLabel('synthetic-warehouse'), '合成数仓')
  assert.equal(datasetLabel('ds-e5ad8bf575'), '数仓')
  const fromText = verificationFacts(undefined, '在合成数仓上验证（2026-10，62 行，空值 0，与真值一致）')
  assert.equal(fromText.rows, 62)
  assert.equal(fromText.nulls, 0)
  assert.equal(fromText.sample.length, 0)
  assert.equal(verificationFacts('verified', null).passed, true)
  assert.equal(verificationFacts(undefined, null), null)
  assert.match(creditLine('model', '2026-10-15T10:44:14.285Z'), /^模型提出 · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
})

test('覆盖规则作用对象把 grade 说成评级；影响超过 4 个才说等 N 项', () => {
  assert.equal(actOn('grade'), '评级')
  assert.equal(actOn('计分、grade、奖惩'), '计分、评级、奖惩')
  assert.equal(actOn('scoring'), '计分')
  assert.equal(actOn(''), '—')
  assert.deepEqual(impactClip(['a', 'b', 'c', 'd']), { shown: ['a', 'b', 'c', 'd'], rest: 0 })
  assert.deepEqual(impactClip(['a', 'b', 'c', 'd', 'e', 'f', 'g']), { shown: ['a', 'b', 'c', 'd'], rest: 3 })
  assert.equal(looksLikeId('target_ontime_t0'), true)
  assert.equal(looksLikeId('配送准时率'), false)
  assert.equal(looksLikeId('A'), false)
  assert.equal(confText(0.85), '0.85')
  assert.equal(confNeedsReview(0.69), true)
  assert.equal(confNeedsReview(0.7), false)
})

test('视图文案改短，样式不写死字号和颜色', () => {
  const measures = readFileSync('client-ui/src/client/library/measures/MeasuresView.tsx', 'utf8')
  const rules = readFileSync('client-ui/src/client/library/rules/RuleLists.tsx', 'utf8')
  const measuresCss = readFileSync('client-ui/src/client/library/measures/measures.module.css', 'utf8')
  const rulesCss = readFileSync('client-ui/src/client/library/rules/rules.module.css', 'utf8')
  assert.equal(MEASURE_HINT, '未映射在前。未经样本、画像和对账不算已验证。')
  assert.doesNotMatch(measures, /没有映射的度量排在前面/)
  assert.doesNotMatch(measures, /mappings\.json/)
  assert.doesNotMatch(measures, /dsaLibrary/)
  assert.match(measures, /未验证/)
  assert.match(measures, /aria-expanded/)
  assert.match(measures, /IdText/)
  assert.match(measures, /Badge/)
  assert.match(measures, /measureStatus/)
  assert.match(measures, /useDataSource/)
  assert.doesNotMatch(measures, /idWrap/)
  assert.match(rules, /DecisionLabel/)
  assert.match(rules, /KeyValue/)
  assert.match(rules, /代确认决策/)
  assert.match(rules, /css\.sources/)
  assert.doesNotMatch(rules, /function Decisions/)
  assert.match(rules, /termOf/)
  assert.match(rules, /等 \$\{/)
  assert.doesNotMatch(rules, /ProvisionalMark/)
  assert.match(rulesCss, /--dsa-font-section-size/)
  assert.match(rulesCss, /--dsa-space-4/)
  assert.match(rulesCss, /--dsa-space-3/)
  assert.match(rulesCss, /repeat\(auto-fill, minmax\(420px, 1fr\)\)/)
  assert.match(rulesCss, /860px/)
  for (const css of [measuresCss, rulesCss]) {
    assert.doesNotMatch(css, /font-size:\s*\d/)
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/)
  }
})
