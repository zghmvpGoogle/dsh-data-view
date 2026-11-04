// F1.3、F1.5、F2.3、F2.4（docs/foundation-plan.md）：取数错误的原因与下一步、起始问题按数据状态、映射进度、
// 月份提示、来源与取数时间、结果不完整提示。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyFetchError, FETCH_ACTION_LABEL } from '../../fixtures/src/fetch-errors.ts'
import { errorAction } from '../../client-ui/src/client/library/common/error-action.ts'
import { RECONCILE_PROMPT, starterPrompts } from '../../client-ui/src/client/starters/prompts.ts'
import { mappingProgress } from '../../client-ui/src/client/datasources/model.ts'
import { monthHint } from '../../client-ui/src/client/analysis/library-view.ts'
import { fetchedText, mergeProvenance, partialText, provenanceFrom, provenanceOfMeta, provenanceView } from '../../client-ui/src/client/parts/provenance.ts'

test('取数错误：每个 code 有中文原因和动作，英文原文只进技术细节', () => {
  const cases = [
    ['从数据源「主库」取数失败：缺少站点实体映射', 'no-station-mapping', 'mappings'],
    ['没有任何度量映射', 'no-mappings', 'mappings'],
    ['找不到映射文件：/x/mappings.json', 'mapping-file', 'datasources'],
    ['还没有主数据库：先在“数据源”页面接一个数据库', 'no-source', 'datasources'],
    ['数据源「主库」里没有 广州 2026-10 的站点', 'no-stations', 'mappings'],
    ['canceling statement due to statement timeout', 'timeout', 'retry'],
    ['主数据库打不开：connect ECONNREFUSED 10.0.0.1:5432', 'connect', 'datasources'],
    ['从数据源「主库」取数失败：relation "x" does not exist', 'query', 'mappings'],
    ['Cannot read properties of undefined', 'unknown', 'retry'],
  ]
  for (const [message, code, action] of cases) {
    const got = classifyFetchError(new Error(message))
    assert.equal(got.code, code, message)
    assert.equal(got.action, action, message)
    assert.equal(got.detail, message)
    assert.match(got.reason, /[一-鿿]/)
    assert.ok(!got.reason.includes(message), '原文不进正文')
  }
  assert.equal(classifyFetchError('').code, 'unknown')
  assert.deepEqual(Object.keys(FETCH_ACTION_LABEL).sort(), ['datasources', 'mappings', 'retry'])
})

test('错误动作：去数据源、去度量与映射；未知错误有重试才给重试', () => {
  const err = code => classifyFetchError(code)
  assert.equal(errorAction(err('缺少站点实体映射'), {}), 'mappings')
  assert.equal(errorAction(err('找不到映射文件'), {}), 'datasources')
  assert.equal(errorAction(err('奇怪的错误'), { retry: () => {} }), 'retry')
  assert.equal(errorAction(err('奇怪的错误'), {}), null)
})

test('起始问题：没有官方结算文件时不出对账那一条，状态未知时全出', () => {
  assert.ok(!starterPrompts({ official: false }).includes(RECONCILE_PROMPT))
  assert.equal(starterPrompts({ official: false }).length, 3)
  assert.ok(starterPrompts({ official: true }).includes(RECONCILE_PROMPT))
  assert.ok(starterPrompts(null).includes(RECONCILE_PROMPT))
})

test('数据源卡片的映射进度', () => {
  assert.deepEqual(mappingProgress({ measures: 0, verified: 0, entity: false }), { text: '站点映射未建 · 度量映射 0 个', needsWork: true })
  assert.deepEqual(mappingProgress({ measures: 37, verified: 30, entity: true }, 37), { text: '站点映射已建 · 度量映射 37/37（已验证 30 个）', needsWork: false })
  assert.equal(mappingProgress({ measures: 3, verified: 0, entity: true }, 37).needsWork, true)
  assert.equal(mappingProgress(null), null)
  // verified 数的是所有通过验证的映射行（站点、参数也算）；进度按度量 id 数，同一度量多行只算一次
  const ids = [{ id: 'a', verified: true }, { id: 'a', verified: false }, { id: 'b', verified: false }, { id: 'c', verified: true }]
  assert.equal(mappingProgress({ measures: 4, verified: 9, entity: true, measureIds: ids }).text, '站点映射已建 · 度量映射 3 个（已验证 2 个）')
  assert.equal(mappingProgress({ measures: 3, verified: 9, entity: true }).text, '站点映射已建 · 度量映射 3 个（已验证 3 个）', '旧结构：已验证不超过已映射')
})

test('月份提示：数据源月份晚于最新方案才出现', () => {
  assert.equal(monthHint('2026-10', ['2026-10', '2026-09'], '2026-10'), null)
  assert.equal(monthHint(null, ['2026-10'], '2026-10'), null)
  const hint = monthHint('2026-11', ['2026-10', '2026-09'], '2026-10')
  assert.match(hint, /已有 2026-11 的数据，指标库最新方案是 2026-10/)
  assert.match(hint, /显示的是 2026-10 的考核/)
})

test('取数时间到分钟；不是当天时带日期', () => {
  const now = new Date(2026, 10, 4, 15, 0)
  assert.equal(fetchedText(new Date(2026, 10, 4, 9, 5, 30).toISOString(), now), '数据取于 09:05')
  assert.equal(fetchedText(new Date(2026, 10, 3, 23, 59).toISOString(), now), '数据取于 11-03 23:59')
  assert.equal(fetchedText(undefined, now), null)
  assert.equal(fetchedText('bad', now), null)
})

test('结果不完整提示：各面同一句', () => {
  assert.equal(partialText({ unmapped: 34, measures: 37, items: 9 }), '还有 34 个度量没有映射，9 个考核项算不出，结果不完整')
  assert.equal(partialText({ unmapped: 2, measures: 37, items: 0 }), '还有 2 个度量没有映射，结果不完整')
  assert.equal(partialText({ unmapped: 0, measures: 37, items: 0 }), null)
  assert.equal(partialText(undefined), null)
})

test('来源：同一个结构在各处得到相同的标签和横幅文字；旧卡片按文字推断', () => {
  const now = new Date(2026, 10, 4, 15, 0)
  const p = { kind: 'warehouse', label: '主数据库', fetchedAt: new Date(2026, 10, 4, 14, 30).toISOString(), baseline: 'trial', partial: { unmapped: 3, measures: 37, items: 1 } }
  const view = provenanceView(p, now)
  assert.deepEqual({ ...view }, { kind: 'warehouse', tag: '数仓数据', note: '', phrase: '主数据库', fetched: '数据取于 14:30', partial: '还有 3 个度量没有映射，1 个考核项算不出，结果不完整', baseline: '试算' })
  assert.equal(provenanceView({ kind: 'sample', label: '样例数据', baseline: 'trial' }).fetched, null)
  assert.equal(provenanceView({ kind: 'synthetic', label: '合成数仓', baseline: 'settlement' }).baseline, '结算批次（已发布）')
  assert.equal(provenanceView({ kind: 'synthetic', label: '合成数仓', baseline: 'trial' }).phrase, '合成数仓（不是真实经营数据）')

  assert.equal(provenanceFrom({ label: '合成数仓 · 广州 · 60 个站点' }).kind, 'synthetic')
  assert.equal(provenanceFrom({ label: '合成数仓 · 广州 · 60 个站点' }).label, '合成数仓')
  assert.equal(provenanceFrom({ label: '样例数据 · 广州' }).kind, 'sample')
  assert.equal(provenanceFrom({ source: 'warehouse', label: '主库 · 广州', synthetic: false }).kind, 'warehouse')
  assert.equal(provenanceOfMeta({ provenance: p }), p)
  assert.equal(provenanceOfMeta({ dataSource: '合成数仓' }).kind, 'synthetic')
  assert.equal(provenanceOfMeta({}), null)
})

test('看板：多个来源合成一条横幅，样例优先，取最早的取数时间', () => {
  const merged = mergeProvenance([
    { kind: 'warehouse', label: '主库', fetchedAt: '2026-11-04T08:00:00Z', baseline: 'trial' },
    { kind: 'synthetic', label: '合成数仓', fetchedAt: '2026-11-04T07:00:00Z', baseline: 'trial', partial: { unmapped: 1, measures: 37, items: 0 } },
  ])
  assert.equal(merged.kind, 'synthetic')
  assert.equal(merged.fetchedAt, '2026-11-04T07:00:00Z')
  assert.equal(merged.partial.unmapped, 1)
  assert.equal(mergeProvenance([]), null)
})
