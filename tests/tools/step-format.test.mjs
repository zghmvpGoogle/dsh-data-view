// F3.2 步骤卡跟上 F2.1：metric_compute、score_compute、diagnose 的步骤卡数字都按 ui-guidelines 4.11 写
// （千分位从 1,000 起、负号“−”、比率是百分数）。样例城市，数字是构造值。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { metricCompute, scoreCompute } from '../../tools/src/compute.ts'
import { tempHost } from '../host/temp-library.mjs'

/** Every TaggedNumber (an object with a numeric `v` and a `text`) anywhere in a card meta. */
function taggedTexts(node, out = []) {
  if (Array.isArray(node)) { for (const item of node) taggedTexts(item, out); return out }
  if (!node || typeof node !== 'object') return out
  if (typeof node.v === 'number' && typeof node.text === 'string') out.push({ v: node.v, text: node.text })
  for (const value of Object.values(node)) taggedTexts(value, out)
  return out
}

const NUMBER = /^[+−]?\d{1,3}(?:,\d{3})*(?:\.\d+)?%?(?:\s+[^\d,.].*|（.*）)?$/u

function assertFormatted(texts) {
  assert.ok(texts.length > 0)
  for (const { v, text } of texts) {
    if (text === '—') continue
    assert.match(text, NUMBER, `${v} 写成了「${text}」`)
    assert.doesNotMatch(text, /(^|[^\w])-\d/, `负号要用“−”：${text}`)
    if (v < 0) assert.match(text, /^−/, `负数 ${v} 写成了「${text}」`)
  }
}

test('metric_compute 的步骤卡：比率写百分数，数字按格式表', async () => {
  const t = tempHost()
  try {
    const { meta } = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
    const texts = taggedTexts(meta)
    assertFormatted(texts)
    assert.ok(texts.some(x => /%$/.test(x.text)), '准时率是比率，写成百分数')
  } finally { t.cleanup() }
})

test('score_compute 的步骤卡：分数一位小数', async () => {
  const t = tempHost()
  try {
    const metric = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
    const { meta } = await scoreCompute(t.svc, { resultId: metric.value.resultId })
    const texts = taggedTexts(meta)
    assertFormatted(texts)
    assert.ok(texts.filter(x => /分$/.test(x.text) || /^\d+\.\d$/.test(x.text)).length > 0)
  } finally { t.cleanup() }
})
