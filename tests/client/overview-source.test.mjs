// Overview tiles that follow the connected data source.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coverageOf, mappingTile, reconcileGate, reconcileTile } from '../../client-ui/src/client/library/overview/source.ts'

const model = { measures: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }, { id: 'c', name: '丙' }] }
const status = (over = {}) => ({
  kind: 'warehouse', label: '合成数仓', synthetic: true, note: '', error: null,
  mappings: { total: 3, measures: 2, verified: 1, file: null, measureIds: [{ id: 'a', verified: true }, { id: 'b', verified: false }, { id: 'zzz', verified: true }] },
  ...over,
})

test('样例数据或读取失败时没有覆盖信息，映射卡片退回映射模板', () => {
  assert.equal(coverageOf(model, null), null)
  assert.equal(coverageOf(model, { ...status(), kind: 'sample' }), null)
  assert.equal(coverageOf(model, status({ error: '连不上' })), null)
  assert.match(mappingTile({ measures: 3, mapped: 1, mappingKnown: true }, null).sub, /映射模板/)
  assert.equal(mappingTile({ measures: 3, mapped: 0, mappingKnown: false }, null).value, '—')
})

test('接数仓时按库的度量算覆盖，库外的映射不算', () => {
  const coverage = coverageOf(model, status())
  assert.deepEqual(coverage, { label: '合成数仓', synthetic: true, covered: 2, verified: 1, total: 3, missing: ['丙'] })
  const tile = mappingTile({ measures: 3, mapped: 0, mappingKnown: true }, coverage)
  assert.equal(tile.value, '2 / 3')
  assert.match(tile.sub, /合成数仓 · 已验证 1 个（合成数据上）/)
  assert.equal(tile.tone, 'warn')
  const full = coverageOf({ measures: model.measures.slice(0, 1) }, status({ synthetic: false, label: '经营数仓' }))
  assert.equal(mappingTile({ measures: 1, mapped: 1, mappingKnown: true }, full).tone, 'ok')
})

test('对账：样例和合成数据不算达标，门禁保持进行中', () => {
  const base = { createdAt: '2026-10-18T00:00:00Z', agreed: 60, stations: 60, rate: 1, passed: true }
  assert.equal(reconcileTile(undefined).value, '未对账')
  assert.match(reconcileTile({ ...base, source: 'warehouse', synthetic: true }).sub, /合成数据，只验证工具/)
  assert.equal(reconcileTile({ ...base, source: 'warehouse', synthetic: true }).tone, 'warn')
  assert.equal(reconcileGate({ ...base, source: 'warehouse', synthetic: true }).state, 'active')
  assert.equal(reconcileGate({ ...base, source: 'sample' }).state, 'active')
  assert.equal(reconcileGate({ ...base, source: 'warehouse' }).state, 'done')
  assert.equal(reconcileTile({ ...base, source: 'warehouse', passed: false, rate: 0.9 }).tone, 'bad')
})

test('映射验证记录：真实数据、合成数据、未通过、没有记录', async () => {
  const { verificationOf } = await import('../../client-ui/src/client/library/data/derive.ts')
  assert.deepEqual(verificationOf('verified'), { passed: true, synthetic: false, text: '已验证' })
  const synthetic = verificationOf({ state: 'verified', dataset: 'synthetic-warehouse', at: '2026-10', rows: 62, nulls: 0, matchesTruth: true })
  assert.equal(synthetic.passed, true)
  assert.equal(synthetic.synthetic, true)
  assert.equal(synthetic.text, '在合成数仓上验证（2026-10，62 行，空值 0，与真值一致）')
  assert.match(verificationOf({ state: 'failed', dataset: 'synthetic-warehouse' }).text, /^未通过：/)
  assert.equal(verificationOf(undefined), null)
})
