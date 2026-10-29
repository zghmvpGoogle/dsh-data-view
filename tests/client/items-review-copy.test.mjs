// Readable copy for 考核项 and 审核队列 (docs/ui-guidelines.md, task P3).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  anchorTick, categoryBadge, changeSummary, clockMinute, confidenceText, confirmBadge, fieldLabel, isLowConfidence, scoringSentence, sideText,
} from '../../client-ui/src/client/library/items/labels.ts'
import { decisionMetaLine, issueState, objectKind, readablePieces, readablePlain, refChips, reviewProgressLine, reviewGroups, whoConfirmed } from '../../client-ui/src/client/library/review/humanize.ts'

test('计分曲线用一句话说清方向和锚点', () => {
  assert.equal(
    scoringSentence('越低越好', [
      { label: 'X', score: 100 },
      { label: 'X×1.05', score: 80 },
      { label: 'X×1.15', score: 0 },
    ]),
    '越低越好：≤ X 得 100 分，X×1.05 得 80 分，≥ X×1.15 得 0 分',
  )
  assert.equal(
    scoringSentence('越高越好', [
      { label: '88%', score: 0 },
      { label: '94%', score: 80 },
      { label: '96.04%', score: 100 },
    ]),
    '越高越好：≤ 88% 得 0 分，94% 得 80 分，≥ 96.04% 得 100 分',
  )
  assert.equal(scoringSentence('越低越好', [{ label: '0.95%', score: 100 }, { label: '1.8%', score: 0 }]), '越低越好：≤ 0.95% 得 100 分，≥ 1.8% 得 0 分')
  assert.equal(scoringSentence('', []), '')
  assert.equal(anchorTick('X', 100), 'X → 100 分')
})

test('变更字段说人话，决策 key 从理由里拆出', () => {
  assert.equal(fieldLabel('meta.confidence'), '置信度')
  assert.equal(fieldLabel('formula.ast'), '公式')
  assert.equal(fieldLabel('formula.display'), '公式')
  assert.equal(fieldLabel('params.anchors'), '锚点')
  assert.equal(fieldLabel('direction'), '方向')
  assert.equal(fieldLabel('not.a.field'), '')
  assert.deepEqual(changeSummary('meta.confidence', '按代确认决策重新评估'), {
    text: '置信度按代确认决策重新评估',
    decisionKey: null,
  })
  assert.deepEqual(changeSummary('name', '代确认疑点 #4（behavior-rate-naming）'), {
    text: '名称 · 代确认疑点 #4',
    decisionKey: 'behavior-rate-naming',
  })
  assert.equal(clockMinute('2026-10-17T14:44:33.511Z'), '2026-10-17 14:44')
  assert.equal(clockMinute('2026-10-18T00:04:13.627Z'), '2026-10-18 00:04')
})

test('抽取置信度和标题标签', () => {
  assert.equal(confidenceText(0.9), '抽取置信度 0.90（门槛 0.70）')
  assert.equal(isLowConfidence(0.69), true)
  assert.equal(isLowConfidence(0.7), false)
  assert.equal(categoryBadge({ category: 'weight', categoryName: '权重项', weight: 10 }).text, '权重·10')
  assert.equal(categoryBadge({ category: 'adjust', categoryName: '调分项', weight: null }).text, '调分项')
  assert.equal(categoryBadge({ category: 'grade', categoryName: '调级项', weight: null }).text, '调级项')
  assert.equal(confirmBadge({ provisional: true, confirmed: true }).text, '代确认')
  assert.equal(confirmBadge({ provisional: false, confirmed: true }).text, '已确认')
  assert.equal(confirmBadge({ provisional: false, confirmed: false }).text, '待确认')
  for (const item of [
    { category: 'weight', categoryName: '权重项', weight: 10 },
    { category: 'weight', categoryName: '权重项', weight: 100 },
    { category: 'adjust', categoryName: '调分项', weight: null },
    { category: 'grade', categoryName: '调级项', weight: null },
  ]) {
    assert.ok(Array.from(categoryBadge(item).text).length <= 6, categoryBadge(item).text)
  }
  assert.equal(sideText({ weight: 10, range: null, category: 'weight' }).text, '10')
  assert.equal(sideText({ weight: null, range: [-5, 5], category: 'adjust' }).title, '分值 -5 ~ 5')
})

test('核对进度和决策元信息', () => {
  assert.equal(reviewProgressLine('○', '已抽取', 0, 4), '核对进度：○ 已抽取 · 0/4 项已勾选')
  assert.equal(reviewProgressLine('◐', '已核对原文', 4, 4), '核对进度：◐ 已核对原文 · 4/4 项已勾选')
  assert.equal(decisionMetaLine('助手代为确认', '2026-10-17 14:44', 0.9), '助手代为确认 · 2026-10-17 14:44 · 决策置信度 0.9')
  assert.equal(decisionMetaLine('助手代为确认', '2026-10-17 14:44', undefined), '助手代为确认 · 2026-10-17 14:44')
  assert.equal(whoConfirmed('assistant'), '助手代为确认')
  assert.equal(whoConfirmed('script'), '已确认')
})

test('审核队列：待审、自动通过、已确认三种状态，按状态分组', () => {
  const pending = { id: 1, decided: { provisional: true, review: { state: 'pending', confidence: 0.75 } } }
  const auto = { id: 2, decided: { provisional: false, review: { state: 'auto', confidence: 0.85 } } }
  const confirmed = { id: 3, decided: { provisional: false, review: { state: 'confirmed', confidence: 0.7, by: 'owner', at: '2026-10-26T05:00:00Z' } } }
  const open = { id: 4, decided: null }
  const legacy = { id: 5, decided: { provisional: true } }
  assert.equal(issueState(pending).text, '待审')
  assert.equal(issueState(pending).tone, 'warn')
  assert.match(issueState(pending).title, /0\.75.*低于 0\.8/)
  assert.equal(issueState(auto).text, '自动通过')
  assert.equal(issueState(confirmed).text, '已确认')
  assert.equal(issueState(open).text, '待确认')
  assert.equal(issueState(legacy).text, '待审', 'a library read without review state keeps provisional decisions pending')
  const groups = reviewGroups([pending, auto, confirmed, open, legacy])
  assert.deepEqual(groups.pending.map(i => i.id), [1, 4, 5])
  assert.deepEqual(groups.auto.map(i => i.id), [2])
  assert.deepEqual(groups.confirmed.map(i => i.id), [3])
})

test('涉及对象按 id 去重，同名不同 id 加类型', () => {
  const kinds = {
    rules: new Set(['score_delivery_duration_2_1km']),
    metrics: new Set(['delivery_duration_2_1km', 'ground_promotion_orders']),
    measures: new Set(['new_customer_orders']),
    overrides: new Set(),
    grades: new Set(),
    payouts: new Set(),
  }
  const kindOf = id => objectKind(id, kinds)
  assert.deepEqual(refChips([
    { id: 'delivery_duration_2_1km', name: '2.1km以内单均配送时长' },
    { id: 'score_delivery_duration_2_1km', name: '2.1km以内单均配送时长' },
    { id: 'delivery_duration_2_1km', name: '2.1km以内单均配送时长' },
  ], kindOf).map(row => row.label), [
    '2.1km以内单均配送时长（指标）',
    '2.1km以内单均配送时长（计分规则）',
  ])
  assert.deepEqual(refChips([
    { id: 'ground_promotion_orders', name: '蓄客新客下单量' },
    { id: 'new_customer_orders', name: '蓄客新客下单量' },
  ], kindOf).map(row => row.label), [
    '蓄客新客下单量（指标）',
    '蓄客新客下单量（度量）',
  ])
  assert.deepEqual(refChips([{ id: 'only', name: '配送准时率' }], kindOf).map(row => row.label), ['配送准时率'])
})

test('抽取草稿里的英文说人话', () => {
  const draft = '指标 direction 与计分 direction 都写成 lower，锚点按时长从小到大对应 100、80、0 分。'
  assert.equal(readablePlain(draft), '指标方向与计分方向都写成越低越好，锚点按时长从小到大对应 100、80、0 分。')
  assert.equal(readablePlain('计分模板用 ratio_to_target，target 为灯塔下发的 A，scale 与 cap 都是 100。'), '计分模板用达成率比例，目标为灯塔下发的 A，得分系数与上限都是 100。')
  const nameOf = id => id === 'override_special_day' ? '特殊日考核' : id
  assert.equal(readablePlain('确认前 override_special_day 的负向公式不得执行', nameOf), '确认前特殊日考核的负向公式不得执行')
  const pieces = readablePieces('未知 unknown_object_id 先放下')
  assert.equal(pieces.some(part => part.kind === 'id' && part.value === 'unknown_object_id'), true)
  assert.equal(readablePlain(draft).includes('direction'), false)
  assert.equal(readablePlain(draft).includes('lower'), false)
})
