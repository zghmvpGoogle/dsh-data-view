// Guard 4: metric_compute on a metric whose measures have no verified mapping is labelled 假设 automatically.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { apply as applyGuards, isVerified, labelAssumed, metricMappingFinding } from '../../guards/src/index.ts'
import { metricCompute } from '../../fixtures/src/payloads.ts'
import { fakeContext } from './fake-context.mjs'
import { gz, mappingRows, store } from './helpers.mjs'

const versions = [gz()]
// The measures the on-time rate depends on in the committed library: read from it, because a decision proposal may change the formula.
const MEASURES = versions[0].doc.metrics.find(m => m.id === 'delivery_on_time_rate').dependencies
const sample = () => JSON.parse(JSON.stringify({ model: metricCompute().value, meta: metricCompute().meta }))

describe('metric_compute 加“假设”标签', () => {
  test('度量没有映射或映射没验证：列出每个度量和原因', () => {
    const finding = metricMappingFinding(versions, mappingRows({ unverified: ['pushed_delivery_orders'] }), '配送准时率')
    assert.equal(finding.metric.id, 'delivery_on_time_rate')
    assert.deepEqual(finding.measures.map(m => [m.id, m.reason]).sort(), MEASURES.map(id => [id, id === 'pushed_delivery_orders' ? 'unverified' : 'unmapped']).sort())
  })

  test('真实 mappings.json 还没有 verification 字段：全部按未验证处理', () => {
    const rows = store.mappings()
    assert.equal(rows.some(isVerified), false)
    const finding = metricMappingFinding(versions, rows, '配送准时率')
    assert.deepEqual(finding.measures.map(m => m.id).sort(), [...MEASURES].sort())
  })

  test('labelAssumed：模型文字和卡片 meta 都带标签，计算的数字改标 assumed 且保留 trace', () => {
    const finding = metricMappingFinding(versions, mappingRows(), '配送准时率')
    const before = sample()
    const labelled = labelAssumed(before, finding)
    assert.equal(labelled.model.label, 'assumed')
    assert.equal(labelled.model.labelBefore, 'computed')
    assert.match(labelled.model.assumption, /^假设：/)
    assert.match(labelled.model.assumption, /推配送订单/)
    assert.equal(labelled.meta.status, 'assumption')
    assert.match(labelled.meta.summary, /^假设 · /)
    assert.equal(labelled.meta.facts[0].label, '标签')
    assert.match(labelled.meta.facts[0].value, /^假设：/)
    const cityRate = labelled.meta.facts.find(f => f.label === '城市准时率').value
    assert.equal(cityRate.tag, 'assumed')
    assert.equal(cityRate.trace, before.meta.facts.find(f => f.label === '城市准时率').value.trace)
    assert.equal(before.model.label, 'computed', 'the input is not mutated')
  })

  test('接线：tools/post-execute 把结果换成带标签的值', async () => {
    const host = fakeContext()
    applyGuards(host.ctx)
    const decision = await host.postExecute({ name: 'metric_compute', arguments: { metric: '配送准时率', groupBy: '站点', from: '2026-10-01', to: '2026-10-12' } }, { isError: false, value: sample() })
    assert.equal(decision.kind, 'accept')
    assert.equal(decision.value.model.label, 'assumed')
    assert.match(decision.value.meta.facts[0].value, /假设/)
  })

  test('指标库里没有的指标也按假设处理', () => {
    const finding = metricMappingFinding(versions, [], '不存在的指标')
    assert.equal(finding.unknown, true)
    assert.match(labelAssumed(sample(), finding).model.assumption, /不在指标库里/)
  })
})

describe('metric_compute 放行', () => {
  test('所有依赖的度量都有验证过的映射：不加标签', async () => {
    assert.equal(metricMappingFinding(versions, mappingRows({ verified: MEASURES }), '配送准时率'), null)
    const libraryStore = { index: () => store.index(), doc: id => store.doc(id), resolveVersion: r => store.resolveVersion(r), mappings: () => mappingRows({ verified: MEASURES }) }
    const host = fakeContext({ libraryStore })
    applyGuards(host.ctx)
    const decision = await host.postExecute({ name: 'metric_compute', arguments: { metric: '配送准时率' } }, { isError: false, value: sample() })
    assert.deepEqual(decision, { kind: 'accept' })
  })

  test('读主数据库的映射，不读指标库自带的 mappings.json', async () => {
    // the library's own file has no verified rows; the primary source's mappings verify every measure
    const libraryStore = { index: () => store.index(), doc: id => store.doc(id), resolveVersion: r => store.resolveVersion(r), mappings: () => [] }
    const host = fakeContext({ libraryStore, mappings: async () => mappingRows({ verified: MEASURES }) })
    applyGuards(host.ctx)
    assert.deepEqual(await host.postExecute({ name: 'metric_compute', arguments: { metric: '配送准时率' } }, { isError: false, value: sample() }), { kind: 'accept' })
    const unverified = fakeContext({ mappings: async () => [] })
    applyGuards(unverified.ctx)
    const decision = await unverified.postExecute({ name: 'metric_compute', arguments: { metric: '配送准时率' } }, { isError: false, value: sample() })
    assert.equal(decision.value.model.label, 'assumed')
  })

  test('verification 的几种写法', () => {
    assert.equal(isVerified({ verification: { state: 'verified' } }), true)
    assert.equal(isVerified({ verification: 'verified' }), true)
    assert.equal(isVerified({ verification: { verified: true } }), true)
    assert.equal(isVerified({ verification: { state: 'rejected' } }), false)
    assert.equal(isVerified({ state: 'confirmed' }), false, '“已确认”不等于验证过')
    assert.equal(isVerified(undefined), false)
  })

  test('失败的结果不处理', async () => {
    const host = fakeContext()
    applyGuards(host.ctx)
    assert.deepEqual(await host.postExecute({ name: 'metric_compute', arguments: { metric: '配送准时率' } }, { isError: true }), { kind: 'accept' })
  })
})
