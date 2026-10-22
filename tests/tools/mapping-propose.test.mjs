// mapping_propose against a synthetic warehouse. The verified mapping file is the test oracle only:
// the warehouse injected here has an empty mapping list, and the tool source must not name that file.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { mappingPropose } from '../../tools/src/mapping-propose.ts'
import { REPO, tempHost } from '../host/temp-library.mjs'

const PERIOD = '2026-10'
const CITY = '广州'
const LABEL = '合成数仓'
const MAPPINGS = join(REPO, 'fixtures/synthetic/mappings.json')

function quoted(expr) {
  return [...String(expr ?? '').matchAll(/"([^"]+)"/g)].map(match => match[1])
}

describe('mapping_propose', { concurrency: 1, timeout: 180_000 }, () => {
  let dir
  let ds
  let host
  let mappingsBefore

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-map-propose-'))
    const dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { city: CITY, period: PERIOD, stations: 20, seed: 20261018 })
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: LABEL })
    // Empty on purpose: scoring must not use a verified mapping as the answer.
    const wh = {
      id: 'ds-synthetic', label: LABEL, synthetic: true, ds, mappings: [], mappingsPath: '',
      buildCityInput: async () => { throw new Error('mapping_propose 不应按映射取数') },
      inputs: new Map(),
    }
    host = tempHost()
    host.svc.warehouse = wh
    mappingsBefore = readFileSync(MAPPINGS, 'utf8')
  })

  after(async () => {
    if (ds) await ds.close()
    if (host) host.cleanup()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  test('实现不引用已验证映射文件', () => {
    const src = readFileSync(join(REPO, 'tools/src/mapping-propose.ts'), 'utf8')
    assert.equal(src.includes('mappings.json'), false)
    assert.equal(src.includes('fixtures/synthetic'), false)
  })

  test('第一候选命中已验证映射 ≥ 80%（合成数据），草案可执行且标 proposed', async () => {
    const verified = JSON.parse(mappingsBefore).mappings.filter(row => row.kind === 'measure' && row.verification?.state === 'verified')
    assert.ok(verified.length >= 30, verified.length)
    const { value, meta } = await mappingPropose(host.svc, { measures: verified.map(row => row.target), city: CITY, period: PERIOD })
    assert.equal(meta.kind, 'dsa/step')
    assert.equal(meta.tool, 'mapping_propose')
    assert.equal(meta.status, 'assumption')
    assert.equal(value.label, '假设，待验证')
    assert.equal(value.synthetic, true)
    assert.equal(value.wroteMappings, false)
    assert.match(String(value.next), /\/mapping-verify/)
    assert.equal(value.provisional, true)

    const byId = new Map((value.proposals ?? []).map(item => [item.id, item]))
    const misses = []
    let hits = 0
    for (const row of verified) {
      const proposal = byId.get(row.target)
      const expected = quoted(row.value)[0]
      const top = proposal?.candidates?.[0]
      const ok = proposal?.found === true && top?.table === row.table && top?.column === expected
      if (ok) hits++
      else misses.push(`${row.target} 期望 ${row.table}.${expected} 实际 ${top ? `${top.table}.${top.column}` : proposal?.error ?? '无提案'}`)
      if (proposal?.found === true) {
        assert.equal(proposal.draft.kind, 'measure')
        assert.equal(proposal.draft.target, row.target)
        assert.equal(proposal.draft.verification.state, 'proposed')
        assert.equal(proposal.draft.state, 'proposed')
        assert.ok(Array.isArray(proposal.draft.openConditions))
        assert.ok(proposal.rows > 0, `${row.target} 草案行数 ${proposal.rows} ${proposal.error ?? ''}`)
        assert.ok(proposal.candidates.length <= 3)
      }
    }
    const rate = hits / verified.length
    console.log(`mapping_propose 命中率 ${(rate * 100).toFixed(1)}%（${hits}/${verified.length}）合成数据`)
    if (misses.length) console.log(`未命中：\n${misses.map(line => `  ${line}`).join('\n')}`)
    assert.ok(rate >= 0.8, `命中率 ${(rate * 100).toFixed(1)}% 低于 80%`)

    const sample = byId.get('pushed_delivery_orders')
    const again = await ds.query(sample.sql, { from: '2026-10-01', to: '2026-10-31', period: PERIOD }, { maxRows: 500 })
    assert.ok(again.rows.length > 0)
    assert.equal(again.rows.length, sample.rows)
    assert.ok(sample.sample.length > 0 && sample.sample.length <= 20)
    assert.equal(readFileSync(MAPPINGS, 'utf8'), mappingsBefore)
  })

  test('不认识的度量返回 not found，不抛错', async () => {
    const outcome = await mappingPropose(host.svc, { measures: ['不存在的度量_xyz'], city: CITY, period: PERIOD })
    assert.equal(outcome.value.found, false)
    assert.match(String(outcome.value.error), /找不到度量/)
    assert.equal(outcome.meta.kind, 'dsa/step')
    assert.equal(outcome.meta.status, 'warning')
  })

  test('没有数据源时：不给回落返回错误，给了回落就用回落（样例）', async () => {
    const outcome = await mappingPropose(
      { store: host.svc.store, proposalService: host.svc.proposalService, warehouse: null },
      { measures: ['推配送订单'], city: CITY },
    )
    assert.equal(outcome.value.found, false)
    assert.match(String(outcome.value.error), /数据源/)
    assert.equal(outcome.value.proposals, undefined)
    const text = JSON.stringify(outcome.value)
    assert.doesNotMatch(text, /准时送达订单数/)
    assert.doesNotMatch(text, /dispatch_type/)
    const sample = { value: { sample: true }, meta: null }
    const fell = await mappingPropose(
      { store: host.svc.store, proposalService: host.svc.proposalService, warehouse: null },
      { measures: ['推配送订单'], city: CITY },
      () => sample,
    )
    assert.equal(fell, sample)
  })
})
