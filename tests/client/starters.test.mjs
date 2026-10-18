// Blank-session starter questions: copy contract and the fill/visibility rules.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fillStarterDraft } from '../../client-ui/src/client/starters/fill.ts'
import { STARTER_PROMPTS, starterPrompts } from '../../client-ui/src/client/starters/prompts.ts'
import { startersVisible } from '../../client-ui/src/client/starters/visible.ts'

const EXPECTED = [
  '本月考核结果里哪些站点是极差？主要扣在哪些考核项？',
  '配送准时率在各排名区域的得分分布',
  '给本月的数据做一次体检',
  '把本月结果和官方结算表对账，差异按原因分类',
]

test('常用问题数量在 3 到 4 之间、非空、互不重复', () => {
  const prompts = starterPrompts()
  assert.ok(prompts.length >= 3 && prompts.length <= 4)
  assert.equal(prompts.length, 4)
  assert.deepEqual([...prompts], EXPECTED)
  assert.equal(STARTER_PROMPTS, prompts)
  for (const prompt of prompts) {
    assert.equal(typeof prompt, 'string')
    assert.notEqual(prompt.trim(), '')
  }
  assert.equal(new Set(prompts).size, prompts.length)
})

const blank = { blank: true, pendingSubmissions: [] }
const empty = { draft: '', attachmentIds: [], occurrences: [], queue: [], phase: 'plain' }

test('没有消息且输入框为空才显示', () => {
  assert.equal(startersVisible(blank, empty), true)
  assert.equal(startersVisible({ blank: false, pendingSubmissions: [] }, empty), false)
  assert.equal(startersVisible({ blank: true, pendingSubmissions: [{}] }, empty), false)
  assert.equal(startersVisible(blank, { ...empty, draft: '已输入' }), false)
  assert.equal(startersVisible(blank, { ...empty, draft: ' ' }), false)
  assert.equal(startersVisible(blank, { ...empty, attachmentIds: ['file'] }), false)
  assert.equal(startersVisible(blank, { ...empty, occurrences: [{}] }), false)
  assert.equal(startersVisible(blank, { ...empty, queue: [{}] }), false)
  assert.equal(startersVisible(blank, { ...empty, phase: 'submitting' }), false)
})

test('点一下只填草稿并聚焦，不发送', () => {
  const calls = []
  const input = {
    setDraft(text) { calls.push(['setDraft', text]) },
    focus() { calls.push(['focus']) },
    submit() { calls.push(['submit']) },
  }
  fillStarterDraft(input, EXPECTED[2])
  assert.deepEqual(calls, [['setDraft', EXPECTED[2]], ['focus']])
})
