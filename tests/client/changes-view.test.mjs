// Readable labels for 变更 / 提案 / 版本对比 (docs/ui-guidelines.md §4–5).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { formatTime } from '../../client-ui/src/client/parts/terms.ts'
import {
  actorLabel, cleanReason, dayTitle, defaultChangesTab, describeValue, fieldLabel, groupByDay, groupLogRuns, isPendingStatus, logInstant, logRunTitle, objectLabel, showObjectId, signedNumber, visibleChangesTab,
} from '../../client-ui/src/client/library/changes/fields.ts'
import { patchDiff } from '../../client-ui/src/client/proposals/patch-diff.ts'
import { changeLines } from '../../client-ui/src/client/proposals/patch-lines.ts'
import { failedExplanation, statusBadge, statusDetail, statusLabel } from '../../client-ui/src/client/proposals/status.ts'

test('字段路径译成中文，不把英文 key 当正文', () => {
  assert.equal(fieldLabel('confidence').label, '置信度')
  assert.equal(fieldLabel('meta.confidence').label, '置信度')
  assert.equal(fieldLabel('formula').label, '公式')
  assert.equal(fieldLabel('formula.ast').label, '公式')
  assert.equal(fieldLabel('anchors').label, '锚点')
  assert.equal(fieldLabel('direction').label, '方向')
  assert.equal(fieldLabel('weight').label, '权重')
  assert.equal(fieldLabel('machine.weight').label, '权重')
  assert.equal(fieldLabel('groupAttributes[name=排名区域].rule').label, '分组属性（排名区域）· 规则')
  assert.equal(fieldLabel('params.anchors[0].score').label, '锚点 · 第 1 项 · 得分')
  const unknown = fieldLabel('notARealField')
  assert.equal(unknown.label, '字段')
  assert.equal(unknown.id, 'notARealField')
  assert.equal(fieldLabel('meta.confidence').id, undefined)
})

test('变更日志的人、对象和日期', () => {
  assert.equal(actorLabel('assistant'), '助手代确认')
  assert.equal(actorLabel('user'), '用户')
  assert.equal(actorLabel('import'), '系统')
  assert.equal(actorLabel('pipeline'), '系统')
  assert.equal(objectLabel('validationIssues[12]').name, '疑点 12')
  assert.equal(objectLabel('xiaoxiang_partner_station:广州:2026-10').name, '广州方案')
  assert.equal(objectLabel('aggregation_total').name, '总分')
  assert.equal(objectLabel('station').name, '站点')
  assert.equal(objectLabel('*').name, '全部对象')
  assert.equal(showObjectId(objectLabel('target_main_effort')), true)
  assert.equal(objectLabel('配送准时率').name, '配送准时率')
  assert.equal(objectLabel('score_x', () => '配送准时率').name, '配送准时率')
  assert.equal(cleanReason('代确认疑点 #1（duration-2.1km-direction）'), '代确认疑点 #1')
  assert.match(cleanReason('按 4.3 执行（代确认口径）'), /代确认口径/)

  const iso = '2026-10-17T14:44:33.586Z'
  const shown = formatTime(iso)
  const month = Number(shown.slice(5, 7))
  const day = Number(shown.slice(8, 10))
  assert.equal(dayTitle(iso), `${month} 月 ${day} 日`)
  assert.equal(dayTitle('2026-10-17 14:44'), dayTitle('2026-10-17T14:44:00Z'))
  assert.equal(logInstant('2026-10-17 14:44'), formatTime('2026-10-17T14:44:00Z'))
  const groups = groupByDay([
    { time: '2026-10-17T22:00:00Z', id: 2 },
    { time: '2026-10-17T14:44:00Z', id: 1 },
    { time: '2025-01-02T00:30:00Z', id: 0 },
  ])
  assert.equal(groups.length >= 2, true)
  assert.match(groups[0].title, /月/)
  assert.equal(groups.at(-1).title.includes('2025') || groups.at(-1).title.includes('2026'), true)
})

test('默认打开第一个有内容的标签', () => {
  assert.equal(defaultChangesTab({ pendingProposals: 2, log: 10, deviations: 1 }), 'proposals')
  assert.equal(defaultChangesTab({ pendingProposals: 0, log: 10, deviations: 1 }), 'log')
  assert.equal(defaultChangesTab({ pendingProposals: 0, log: 0, deviations: 3 }), 'deviations')
  assert.equal(defaultChangesTab({ pendingProposals: 0, log: 0, deviations: 0 }), 'compare')
  assert.equal(isPendingStatus('pending'), true)
  assert.equal(isPendingStatus('needs-patch'), true)
  assert.equal(isPendingStatus('applied'), false)
  assert.equal(visibleChangesTab('deviations', 'log', false), 'log')
  assert.equal(visibleChangesTab('proposals', 'log', false), 'proposals')
  assert.equal(visibleChangesTab('deviations', 'log', true), 'deviations')
})

test('前后值不直接输出 JSON', () => {
  assert.equal(describeValue('higher'), '越高越好')
  assert.equal(describeValue(true), '是')
  assert.equal(describeValue('draft'), '草稿')
  assert.equal(describeValue(['行为类客诉率', '旧名']), '行为类客诉率、旧名')
  const text = describeValue({ excludes: ['异常订单', '大网订单'], otherItems: 0 })
  assert.doesNotMatch(text, /[{}"]/)
  assert.match(text, /异常订单/)
  assert.match(text, /其他项/)
  const formula = describeValue({ op: 'div', args: [{ ref: 'pushed_delivery_orders' }, { const: 2 }] }, id => id === 'pushed_delivery_orders' ? '推配送订单' : id)
  assert.equal(formula.includes('{'), false)
  assert.match(formula, /推配送订单/)
  assert.equal(signedNumber(1.2), '+1.20')
  assert.equal(signedNumber(-0.4), '-0.40')
  assert.equal(signedNumber(0), '0.00')
  assert.equal(signedNumber(null), '—')
})

test('修改操作是对象、字段、原值到新值', () => {
  const diff = patchDiff([], [
    { op: 'set', target: 'behavior_complaint_rate', path: 'name', value: '骑手行为异常率' },
    { op: 'set', target: 'behavior_complaint_rate', path: 'aliases', value: ['行为类客诉率'] },
    { op: 'copy', target: 'effective_capacity_rate', path: 'formula.ast', from: { target: 'schedule_capacity_rate', path: 'formula.ast' } },
  ])
  const lines = changeLines(diff, id => id === 'behavior_complaint_rate' ? '行为类客诉率' : id)
  assert.equal(lines[0].objectName, '行为类客诉率')
  assert.equal(lines[0].field, '名称')
  assert.equal(lines[0].before, '—')
  assert.equal(lines[0].after, '骑手行为异常率')
  assert.equal(lines[1].field, '别名')
  assert.equal(lines[1].after, '行为类客诉率')
  assert.equal(lines[2].field, '公式')
  assert.equal(lines[2].before, '—')
  assert.match(lines[2].after, /复制/)
  for (const row of lines) {
    assert.equal(row.before.includes('{'), false, row.before)
    assert.equal(row.after.includes('{'), false, row.after)
    assert.equal(row.field.includes('{'), false, row.field)
  }
})

test('应用失败和缺修改操作不与已回滚、待确认混用', () => {
  assert.equal(statusLabel('pending'), '待确认')
  assert.equal(statusLabel('needs-patch'), '缺修改操作')
  assert.equal(statusBadge('needs-patch').tone, 'warn')
  assert.equal(statusDetail('needs-patch'), '这条提案还没有可执行的修改操作，补上后才能确认')
  assert.equal(statusLabel('applied'), '已应用')
  assert.equal(statusLabel('rejected'), '已驳回')
  assert.equal(statusLabel('failed'), '应用失败')
  assert.equal(statusBadge('failed').label, '应用失败')
  assert.equal(statusBadge('failed').tone, 'error')
  assert.equal(statusDetail('failed'), '应用时测试未通过，已自动撤销，库未改变')
  assert.equal(failedExplanation('npm test 未通过：2 项失败', undefined), '应用时测试未通过，已自动撤销，库未改变')
  assert.equal(failedExplanation('库校验（tests/library/*.test.mjs）未通过：2 项失败', undefined), '应用时测试未通过，已自动撤销，库未改变')
  assert.equal(failedExplanation(undefined, 'not ok'), '应用时测试未通过，已自动撤销，库未改变')
  assert.equal(failedExplanation('决策表里这条决策在提案之后又改过了，没有做任何修改', undefined), '决策表里这条决策在提案之后又改过了，没有做任何修改')
  assert.equal(statusBadge('applied', true).label, '已回滚')
  assert.notEqual(statusLabel('failed'), '已回滚')
  assert.notEqual(statusLabel('needs-patch'), '待确认')
  for (const word of ['待确认', '缺修改操作', '已应用', '已驳回', '已回滚', '应用失败']) assert.ok(word.length <= 6, word)
  const card = readFileSync('client-ui/src/client/proposals/ProposalCard.tsx', 'utf8')
  assert.match(card, /statusDetail\('needs-patch'\)/)
  assert.match(card, /failedExplanation\(/)
})

test('同一分钟的连续同类变更合并，目标对象不从 id 推名称', () => {
  const rows = [
    { time: '2026-10-17T14:44:10Z', origin: 'assistant', field: 'meta.confidence', reason: '按代确认决策重新评估', id: 1 },
    { time: '2026-10-17T14:44:50Z', origin: 'assistant', field: 'meta.confidence', reason: '按代确认决策重新评估', id: 2 },
    { time: '2026-10-17T14:44:50Z', origin: 'assistant', field: 'meta.confidence', reason: '其他原因', id: 3 },
    { time: '2026-10-17T14:44:55Z', origin: 'assistant', field: 'meta.confidence', reason: '按代确认决策重新评估', id: 8 },
    { time: '2026-10-17T14:45:01Z', origin: 'assistant', field: 'meta.confidence', reason: '按代确认决策重新评估', id: 4 },
    { time: '2026-10-17T14:45:01Z', origin: 'user', field: 'meta.confidence', reason: '按代确认决策重新评估', id: 5 },
    { time: '2026-10-17T14:45:20Z', origin: 'assistant', field: 'resolution', reason: '按代确认决策重新评估', id: 6 },
    { time: '2026-10-17T14:45:30Z', origin: 'assistant', field: 'meta.confidence', reason: '按代确认决策重新评估', id: 7 },
  ]
  const runs = groupLogRuns(rows)
  assert.equal(runs.length, 7)
  assert.deepEqual(runs[0].items.map(row => row.id), [1, 2])
  assert.deepEqual(runs[2].items.map(row => row.id), [8])
  assert.equal(logRunTitle('meta.confidence', '按代确认决策重新评估', 14), '置信度按代确认决策重新评估 · 14 个对象')
  assert.equal(logRunTitle('formula.display', '公式树变化后重新生成展示式', 2), '公式 · 公式树变化后重新生成展示式 · 2 个对象')
  assert.equal(logRunTitle('definition', '代确认疑点 #36（improvement-sign）', 4), '定义 · 代确认疑点 #36 · 4 个对象')
  const target = objectLabel('target_helmet_rate_improvement5')
  assert.equal(target.name, '目标值')
  assert.equal(target.id, 'target_helmet_rate_improvement5')
  assert.equal(showObjectId(target), true)
  assert.doesNotMatch(target.name, /helmet|improvement/i)
})

test('版本对比不再提示去看引擎影响', () => {
  const source = readFileSync('client-ui/src/client/library/compare/CompareView.tsx', 'utf8')
  assert.doesNotMatch(source, /可以看引擎影响/)
  assert.doesNotMatch(source, /引擎影响 \$\{/)
  const fn = source.slice(source.indexOf('export function CompareView'))
  assert.doesNotMatch(fn, /Impact/)
  assert.match(fn, /Differences/)
})

test('这几个视图的字号只用 token，不写死颜色', () => {
  const files = [
    'client-ui/src/client/library/changes/changes.module.css',
    'client-ui/src/client/library/cases/cases.module.css',
    'client-ui/src/client/library/compare/compare.module.css',
    'client-ui/src/client/proposals/ProposalCard.module.css',
  ]
  for (const file of files) {
    const css = readFileSync(file, 'utf8')
    assert.doesNotMatch(css, /font-size:\s*\d/, file)
    assert.doesNotMatch(css, /line-height:\s*\d/, file)
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, file)
  }
})
