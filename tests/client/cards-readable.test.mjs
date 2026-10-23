// Presentation text for conversation cards and the trace sidebar (docs/ui-guidelines.md).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assumptionBody, assumptionKeys, assumptionUrgent, clipChars, fallbackVersionName, formatTemplate,
  humanizeClauses, mappedName, nameOfId, parseDecisionKeys, parseOverrides, periodIn, periodOfVersion, scoreHeadline,
  segmentReadable, showDryRun, splitRunIds, summaryWithoutSource, testBadge,
} from '../../client-ui/src/client/parts/readable.ts'

const SAMPLE = '样例数据（engine/fixtures/sample-city.json，20 个站点，按所选城市的库计算）'

test('计分结论把参与、中位数和低于 80 分合成一句', () => {
  const facts = [
    { label: '参与计分', value: '19 / 20 个站点' },
    { label: '中位数', value: '89.8 分' },
    { label: '低于 80 分', value: '4 个' },
  ]
  assert.equal(scoreHeadline(facts), '19 / 20 个站点计分，中位数 89.8 分，4 个低于 80 分')
})

test('模板名改中文，锚点去掉多余小数并带单位', () => {
  const view = formatTemplate('piecewise_linear · 88.00%→0 · 94.00%→80 · 96.04%→100')
  assert.equal(view.name, '分段线性')
  assert.equal(view.anchors, '88% → 0 分 · 94% → 80 分 · 96.04% → 100 分')
  assert.equal(formatTemplate('ratio_to_target').name, '达成率比例')
})

test('原文用例徽章不超过 6 个字', () => {
  assert.deepEqual(testBadge('7 / 7 通过'), { tone: 'ok', label: '通过 7/7', title: '7 / 7 通过' })
  assert.equal(testBadge('5 / 7 通过，未通过：a').label, '未过 5/7')
  assert.equal(testBadge('10 / 10 通过').label, '通过')
  assert.equal(Array.from(testBadge('7 / 7 通过').label).length <= 6, true)
  assert.equal(Array.from(testBadge('10 / 10 通过').label).length <= 6, true)
  assert.equal(testBadge('0 条，无法执行').tone, 'warn')
})

test('工具行去掉与标签重复的样例数据', () => {
  assert.equal(
    summaryWithoutSource('配送准时率 · 19 个站点计分 · 样例数据', SAMPLE),
    '配送准时率 · 19 个站点计分',
  )
  assert.equal(summaryWithoutSource('配送准时率 · 19 个站点计分 · 合成数仓', '合成数仓 · 广州'), '配送准时率 · 19 个站点计分')
  assert.equal(summaryWithoutSource('piecewise_linear · 23 个站点低于 80 分', undefined), '分段线性 · 23 个站点低于 80 分')
})

test('代确认口径拆出 key，未确认且影响结论才标红', () => {
  const text = '代确认口径 bad-weather-blend：恶劣天气按融合分计，不是方案发布方的答复'
  assert.deepEqual(assumptionKeys(text, []), ['bad-weather-blend'])
  assert.equal(assumptionBody(text, ['bad-weather-blend']), '恶劣天气按融合分计，不是方案发布方的答复')
  assert.equal(assumptionUrgent({ kind: 'premise', text, confirmed: false }, false, ['bad-weather-blend']), true)
  assert.equal(assumptionUrgent({ kind: 'scope', text: '时间口径取 10 月', confirmed: false }, false, []), false)
  assert.equal(assumptionUrgent({ kind: 'mapping', text: '字段还没确认', confirmed: false }, false, []), true)
  assert.equal(assumptionUrgent({ kind: 'premise', text, confirmed: true }, false, ['bad-weather-blend']), false)
  assert.deepEqual(parseDecisionKeys('bad-weather-blend、bad-weather-national'), ['bad-weather-blend', 'bad-weather-national'])
})

test('风险里的路径和规则 id 不留在正文', () => {
  const path = segmentReadable(`样例数据（engine/fixtures/sample-city.json，20 个站点，按所选城市的库计算）`)
  assert.equal(path[0]?.text, '样例数据（20 个站点，按所选城市的库计算）')
  assert.equal(path[1]?.kind, 'id')
  assert.equal(path[1]?.value, 'engine/fixtures/sample-city.json')
  assert.equal(path[1]?.label, '样例城市')

  const names = new Map([['override_must_day', '必达日系数'], ['grade_monthly', '月度评级']])
  const clauses = humanizeClauses('override_must_day：本月没有必达日；G20/grade_monthly：没有难度线', names)
  assert.equal(clauses?.[0]?.name, '必达日系数')
  assert.equal(clauses?.[0]?.id, 'override_must_day')
  assert.equal(clauses?.[1]?.name, '月度评级')
  assert.equal(clauses?.[1]?.id, 'G20/grade_monthly')
  assert.equal(nameOfId('override_unknown', new Map()), '覆盖规则')
  const embedded = humanizeClauses('override_must_day：本月必达日为“暂无”，不执行；考核项按表格为四项；override_new_city_effective_capacity：新城条款不适用', new Map([['override_must_day', '必达日系数'], ['override_new_city_effective_capacity', '新开城保留有效运力考核']]))
  assert.equal(embedded?.length, 2)
  assert.equal(embedded?.[0]?.detail, '本月必达日为“暂无”，不执行；考核项按表格为四项')
  assert.equal(embedded?.[1]?.name, '新开城保留有效运力考核')
  assert.equal(humanizeClauses('周期只覆盖 12/31 天，得分会变化', names), null)
  assert.equal(mappedName('override_must_day', names), '必达日系数')
  assert.equal(mappedName('override_unknown', names), '')
  assert.equal(showDryRun('dryRun：只出了审核报告，没有写入'), '预演：只出了审核报告，没有写入')
})

test('覆盖规则拆条，方案文件路径和运行 id 分开', () => {
  const overrides = parseOverrides('恶劣天气得分融合（3 个站点）、新开站免考（1 个站点）')
  assert.equal(overrides.empty, false)
  assert.equal(overrides.items[0]?.name, '恶劣天气得分融合')
  assert.equal(overrides.items[0]?.detail, '3 个站点')
  assert.equal(parseOverrides('未命中（无新开站，非必达日）').empty, true)
  const long = '参照广州库，重新定位一百二十处原文引用，待人工处理八项以后再入库'
  assert.equal(clipChars(long, 30).endsWith('…'), true)
  assert.equal(Array.from(clipChars(long, 30)).length, 31)
})

test('页脚运行 id 和方案版本名', () => {
  const batch = splitRunIds('样例数据 · run-935d2383747b')
  assert.equal(batch.text, '样例数据')
  assert.deepEqual(batch.ids, ['run-935d2383747b'])
  assert.equal(periodOfVersion('xiaoxiang_partner_station:广州:2026-10'), '2026-10')
  assert.equal(periodIn('广州合作商站点考核 2026-10'), '2026-10')
  assert.equal(fallbackVersionName('xiaoxiang_partner_station:广州:2026-10'), '广州 2026-10')
  assert.equal(fallbackVersionName('xiaoxiang_partner_station:广州:2026-10').includes('xiaoxiang'), false)
})
