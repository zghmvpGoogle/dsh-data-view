// Glossary and decision-label text for the readable UI (docs/ui-guidelines.md §4.5, §5).
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { decisionText, formatTime, termOf } from '../../client-ui/src/client/parts/terms.ts'

const TEMPLATE_ZH = {
  piecewise_linear: '分段线性',
  ratio_to_target: '达成率比例',
  range_to_adjust: '区间加减分',
  rule_table: '规则表',
  daily_breach_penalty: '按日超标扣分',
  per_event_penalty: '按次扣分',
  volume_incentive: '按量激励',
  grade_adjust: '调级',
  lines_rank: '分数线 + 强排评级',
  per_unit_pool: '按单量计奖金包',
  allocate_by_multiple: '按倍数分配',
  rank_penalty: '强排扣罚',
}

/** Template names and rule categories actually stored in the 2026-10 libraries. */
function libraryVocabulary() {
  const templates = new Set()
  const categories = new Set()
  const root = 'data/library/2026-10'
  function walk(value) {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (typeof value.template === 'string') templates.add(value.template)
    if (typeof value.category === 'string') categories.add(value.category)
    for (const child of Object.values(value)) walk(child)
  }
  for (const city of readdirSync(root)) {
    const file = join(root, city, 'library.json')
    if (!existsSync(file)) continue
    walk(JSON.parse(readFileSync(file, 'utf8')))
  }
  return { templates, categories }
}

test('规范示例和库里的模板、类别都有中文', () => {
  assert.equal(termOf('piecewise_linear'), '分段线性')
  assert.equal(termOf('grade'), '评级')
  assert.equal(termOf('payout'), '奖惩')
  assert.equal(termOf('weight'), '权重项')
  assert.equal(termOf('adjust'), '调分项')
  assert.equal(termOf('grade_adjust'), '调级')
  assert.equal(termOf('target'), '目标')
  assert.equal(termOf('score'), '得分')
  assert.equal(termOf('metric'), '指标')
  assert.equal(termOf('aggregate'), '汇总')

  const { templates, categories } = libraryVocabulary()
  assert.ok(templates.has('piecewise_linear'), '没有扫到库里的模板名')
  assert.ok(templates.has('lines_rank'))
  assert.ok(categories.has('weight') && categories.has('adjust') && categories.has('grade'))
  for (const name of templates) {
    assert.equal(termOf(name), TEMPLATE_ZH[name], `${name} 的中文与模板表不一致`)
    assert.match(termOf(name), /\p{Script=Han}/u)
  }
  for (const name of categories) {
    const zh = termOf(name)
    assert.notEqual(zh, name, `${name} 没有中文映射`)
    assert.match(zh, /\p{Script=Han}/u, name)
  }
})

test('未知术语原样返回', () => {
  assert.equal(termOf('not-a-term'), 'not-a-term')
  assert.equal(termOf('b22r2c1'), 'b22r2c1')
  assert.equal(termOf(''), '')
})

test('formatTime 到分钟且用本地时区', () => {
  assert.equal(formatTime('2026-10-17T14:44:59'), '2026-10-17 14:44')
  assert.equal(formatTime('2026-01-02T03:04:05'), '2026-01-02 03:04')
  const iso = '2026-10-17T14:44:30+08:00'
  const date = new Date(iso)
  const pad = part => String(part).padStart(2, '0')
  assert.equal(formatTime(iso), `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`)
  assert.match(formatTime(iso), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  assert.equal(formatTime('昨天'), '昨天')
  assert.equal(formatTime(''), '')
})

test('decisionText 标题优先，正文截到 20 字', () => {
  const twenty = '字'.repeat(20)
  const longer = '字'.repeat(21)
  assert.deepEqual(decisionText('雨天目标分档', longer, 'bad-weather'), { lead: '雨天目标分档', key: 'bad-weather' })
  const longTitle = `${'标'.repeat(21)}题`
  assert.equal(longTitle.length, 22)
  assert.equal(decisionText(`  ${longTitle}  `, longer, 'k').lead, longTitle)
  assert.equal(decisionText(undefined, twenty, 'k').lead, twenty)
  assert.equal(decisionText(null, longer, 'k').lead, `${twenty}…`)
  assert.equal(decisionText('   ', `  ${longer}  `, 'k').lead, `${twenty}…`)
  assert.equal(decisionText('', '短文字', 'only-key').lead, '短文字')
  assert.deepEqual(decisionText(undefined, undefined, 'only-key'), { lead: null, key: 'only-key' })
  assert.deepEqual(decisionText('  ', '  ', 'only-key'), { lead: null, key: 'only-key' })
})
