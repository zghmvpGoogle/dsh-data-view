// Guard 5: a render whose numbers have neither a trace id nor a tag is bounced.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { apply as applyGuards, bareNumbers, checkRenderNumbers } from '../../guards/src/index.ts'
import { renderOntimeReply } from '../../fixtures/src/payloads.ts'
import { fakeContext } from './fake-context.mjs'

const input = { components: [{ type: 'conclusion', refs: ['res_ontime_score_1012'] }] }
const fresh = () => { const out = renderOntimeReply(); return JSON.parse(JSON.stringify({ model: out.value, meta: out.meta })) }

describe('render 放行', () => {
  test('样例回复里每个数字都有 tag 或 trace', () => {
    const check = checkRenderNumbers(input, fresh())
    assert.deepEqual(check.problems, [])
    assert.equal(check.ok, true)
  })

  test('正文里的日期、章节号、编号不算数据', () => {
    assert.deepEqual(bareNumbers('10-01 至 10-12，2026-10 方案，见 4.1，疑点 #11，10 月上旬，delivery_on_time_rate_2'), [])
    assert.deepEqual(bareNumbers('共 {low} 个站点，准时率 {city}'), [])
    // A station name keeps its digits; a count of stations next to it is still data.
    assert.deepEqual(bareNumbers('最低的是花都048站，南沙012站次之'), [])
    assert.deepEqual(bareNumbers('花都048站等 57 站'), ['57'])
  })

  test('没有 meta 的输出（还没有结论）不处理', () => {
    assert.equal(checkRenderNumbers({}, {}).ok, true)
  })

  test('接线：post-execute 放行完整的回复，失败的调用不处理', async () => {
    const host = fakeContext()
    applyGuards(host.ctx)
    assert.deepEqual(await host.postExecute({ name: 'render', arguments: input }, { isError: false, value: fresh() }), { kind: 'accept' })
    assert.deepEqual(await host.postExecute({ name: 'render', arguments: input }, { isError: true }), { kind: 'accept' })
  })
})

describe('render 被打回', () => {
  test('结论里的数字既没有 tag 也没有 trace', () => {
    const out = fresh()
    delete out.meta.conclusion.numbers.low.tag
    delete out.meta.conclusion.numbers.low.trace
    const check = checkRenderNumbers(input, out)
    assert.equal(check.ok, false)
    assert.deepEqual(check.problems.map(p => p.where), ['conclusion.numbers.low'])
    assert.match(check.message, /trace id/)
    assert.match(check.message, /重新调用 render/)
  })

  test('占位符没有对应的数字', () => {
    const out = fresh()
    delete out.meta.conclusion.numbers.city
    const check = checkRenderNumbers(input, out)
    assert.equal(check.ok, false)
    assert.match(check.message, /占位符 \{city\}/)
  })

  test('正文里直接写数字', () => {
    const out = fresh()
    out.meta.conclusion.text += ' 其中 23 个站点低于 80 分。'
    const check = checkRenderNumbers(input, out)
    assert.equal(check.ok, false)
    assert.deepEqual(bareNumbers(' 其中 23 个站点低于 80 分。'), ['23', '80'])
    assert.match(check.message, /正文里直接写了数字 23/)
  })

  test('表格里的裸数字、序列和分布没有来源', () => {
    const out = fresh()
    const table = out.meta.evidence.find(e => e.type === 'table')
    table.rows[0].push = 1234
    const trend = out.meta.evidence.find(e => e.type === 'trend')
    delete trend.series[1].tag
    const dist = out.meta.evidence.find(e => e.type === 'distribution')
    delete dist.tag
    delete dist.trace
    const wheres = checkRenderNumbers(input, out).problems.map(p => p.where)
    assert.ok(wheres.some(w => w.endsWith('rows[0].push')), wheres.join(','))
    assert.ok(wheres.some(w => w.includes('series[1]')))
    assert.ok(wheres.some(w => /evidence\[\d+\]$/.test(w)))
  })

  test('写了 from 或 formula 的列由 render 自己核对，裸数字不算没有来源', () => {
    const out = fresh()
    const table = out.meta.evidence.find(e => e.type === 'table')
    table.columns = [...table.columns, { key: 'push', label: '推配单量', from: 'sql_0123456789ab:推配单量' }, { label: '差', formula: '{a} − {b}' }]
    table.rows[0].push = 1234
    table.rows[0]['差'] = 5
    table.rows[0].other = 7
    const wheres = checkRenderNumbers(input, out).problems.map(p => p.where)
    assert.ok(!wheres.some(w => w.endsWith('rows[0].push') || w.endsWith('rows[0].差')), wheres.join(','))
    assert.ok(wheres.some(w => w.endsWith('rows[0].other')), wheres.join(','))
  })

  test('树里的数字没有来源', () => {
    const out = fresh()
    const tree = out.meta.evidence.find(e => e.type === 'tree')
    delete tree.root.value.tag
    delete tree.root.value.trace
    assert.equal(checkRenderNumbers(input, out).ok, false)
  })

  test('接线：post-execute 把 render 打回并附上反馈', async () => {
    const out = fresh()
    delete out.meta.conclusion.numbers.threshold.tag
    const host = fakeContext()
    applyGuards(host.ctx)
    const decision = await host.postExecute({ name: 'render', arguments: input }, { isError: false, value: out })
    assert.equal(decision.kind, 'block')
    assert.match(decision.feedback[0].text, /conclusion\.numbers\.threshold/)
  })
})
