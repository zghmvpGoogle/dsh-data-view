// F2.3 验收（docs/foundation-plan.md）：合成数仓去掉 3 个度量映射，考核结果、右侧结果、看板组件、对话步骤卡和回复卡
// 都出现同一句“结果不完整”提示、数字相同；映射补全、重新取数后提示消失。数仓是合成数据，数字不是真实考核结果。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { scoreCompute } from '../../tools/src/compute.ts'
import { libraryDataService } from '../../tools/src/data-tools.ts'
import { runAndRecord, withProvenance } from '../../tools/src/results-hook.ts'
import { resetWarehouseCache } from '../../tools/src/warehouse.ts'
import { provenanceOfRun, provenanceView } from '../../client-ui/src/client/parts/provenance.ts'
import { viewOf } from '../../client-ui/src/client/results/adapters.ts'
import { replyOrigin, stepOrigin } from '../../client-ui/src/client/views/card-origin.ts'
import { GZ, REPO, tempHost } from '../host/temp-library.mjs'

/** Measures dropped from the synthetic mappings: the three the 安全 adjust item reads. */
const DROPPED = ['helmet_qualified_riders', 'red_light_passes', 'wrong_way_distance']
const labels = { needsConfirm: '待确认', temp: '临时口径' }

describe('结果不完整提示：各面同一句（合成数据）', { concurrency: 1, timeout: 240_000 }, () => {
  let dir, ds, host, svc, full
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-partial-'))
    const dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { city: '广州', period: '2026-10', stations: 20, seed: 20261104 })
    full = JSON.parse(readFileSync(join(REPO, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    host = tempHost()
    svc = host.svc
    const mappings = full.filter(row => !(row.kind === 'measure' && DROPPED.includes(row.target)))
    assert.equal(full.length - mappings.length, DROPPED.length)
    svc.warehouse = { id: 'ds-synthetic', label: '合成数仓', synthetic: true, ds, mappings, mappingsPath: join(REPO, 'fixtures/synthetic/mappings.json'), buildCityInput, inputs: new Map() }
    svc.runStore.setDataService(libraryDataService(svc))
  })
  after(async () => {
    await resetWarehouseCache()
    if (ds) await ds.close()
    if (host) host.cleanup()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  /** The 结果不完整 line of every surface for one stored run, keyed by surface. */
  async function lines(runId) {
    const results = svc.runStore.results(runId)
    const args = { city: '广州', rule: '总分' }
    const step = await runAndRecord('score_compute', () => scoreCompute(svc, args), args, svc, false)
    assert.equal(step.meta.kind, 'dsa/step')
    assert.equal(step.meta.runId, runId, '步骤卡用的是同一次运行')
    const reply = withProvenance(svc, { kind: 'dsa/render', scheme: '', batch: '', conclusion: { text: '', numbers: {} }, evidence: [], assumptions: [], risks: [], traces: {}, runId }, svc.runStore.get(runId))
    const panel = viewOf(step.meta, [], '总分')
    return {
      partial: results.partial,
      surfaces: {
        考核结果: provenanceView(provenanceOfRun(results)).partial,
        右侧结果: provenanceView(panel.provenance).partial,
        看板组件: provenanceView(viewOf(reply, [], '回复').provenance).partial,
        对话步骤卡: stepOrigin(step.meta, labels).partial,
        回复卡: replyOrigin(reply).partial,
      },
    }
  }

  test('缺 3 个度量映射：每个面都写同一句，度量数等于去掉的映射数', async () => {
    const run = await svc.runStore.compute(GZ, undefined, { refresh: true })
    assert.deepEqual([...run.unmapped ?? []].sort(), [...DROPPED].sort())
    const { partial, surfaces } = await lines(run.id)
    assert.equal(partial.unmapped, 3)
    // 三个度量都只进安全调分项：它对每个站都算不出，总分也跟着空，所以调分项也要算进“考核项算不出”
    assert.equal(partial.items, 1)
    assert.ok(svc.runStore.results(run.id).stations.every(station => station.total === null))
    const line = '还有 3 个度量没有映射，1 个考核项算不出，结果不完整'
    for (const [surface, text] of Object.entries(surfaces)) assert.equal(text, line, surface)
  })

  test('映射补全、重新取数后，每个面都不再提示', async () => {
    svc.warehouse.mappings = full
    svc.warehouse.inputs.clear()
    const run = await svc.runStore.compute(GZ, undefined, { refresh: true })
    assert.equal(run.unmapped, undefined)
    const { partial, surfaces } = await lines(run.id)
    assert.equal(partial, null)
    for (const [surface, text] of Object.entries(surfaces)) assert.equal(text, null, surface)
  })
})
