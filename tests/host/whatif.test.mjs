// dsaLibrary.diagnose / simulate on the sample city. The Remote methods delegate to WhatIfService;
// an empty request, an unknown measure, or an unknown item throws a Chinese message that refusing() returns.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { WhatIfService } from '../../library-host/src/whatif.ts'
import { GZ, tempHost } from './temp-library.mjs'

describe('失分分析与改善模拟', { timeout: 180_000 }, () => {
  test('diagnose 的不变量 gap 为 0，来源字段与 results 相同，运行不存在返回 null', async () => {
    const t = tempHost()
    try {
      const api = new WhatIfService(t.runStore, t.service)
      assert.equal(await api.diagnose('run-000000000000', 'G01'), null)
      assert.equal(await api.diagnose('not-a-run', 'G01'), null)
      assert.equal(await api.diagnose('../../etc/passwd', 'G01'), null)
      const run = await t.runStore.compute(GZ)
      const table = t.runStore.results(run.id)
      assert.ok(table)
      const scored = table.stations.filter(station => station.total !== null)
      assert.ok(scored.length > 0)
      for (const station of scored) {
        const diagnosis = await api.diagnose(run.id, station.id)
        assert.equal(diagnosis.gap, 0, `${station.id} ${diagnosis.gapReason ?? ''}`)
        assert.equal(diagnosis.gapReason, undefined, station.id)
        assert.equal(diagnosis.station, station.id)
        assert.equal(diagnosis.name, station.name)
        assert.equal(diagnosis.source, table.source)
        assert.equal(diagnosis.label, table.label)
        assert.equal(diagnosis.synthetic, table.synthetic)
        assert.equal(diagnosis.dataLabel, '样例数据')
        assert.equal(diagnosis.runId, run.id)
        for (let i = 1; i < diagnosis.items.length; i++) {
          assert.ok(diagnosis.items[i - 1].lost >= diagnosis.items[i].lost, station.id)
        }
      }
      const missing = table.stations.find(station => station.total === null)
      if (missing) {
        const diagnosis = await api.diagnose(run.id, missing.id)
        assert.equal(diagnosis.gap, null)
        assert.match(diagnosis.gapReason, /总分缺失|不参评/)
      }
      await assert.rejects(() => api.diagnose(run.id, 'NO-SUCH'), /没有站点/)
    } finally { t.cleanup() }
  })

  test('simulate 空请求被拒；nextGrade 往返后场景运行能用 results 打开', async () => {
    const t = tempHost()
    try {
      const api = new WhatIfService(t.runStore, t.service)
      const run = await t.runStore.compute(GZ)
      const before = t.runStore.list().length
      await assert.rejects(() => api.simulate(run.id, 'G01', {}), /需要 changes/)
      await assert.rejects(() => api.simulate(run.id, 'G01', { changes: [] }), /需要 changes/)
      await assert.rejects(() => api.simulate(run.id, 'G01', { nextGrade: '  ' }), /需要 changes/)
      await assert.rejects(() => api.simulate(run.id, 'G01', { changes: [{ measure: 'not_a_measure', value: 1 }] }), /度量/)
      await assert.rejects(() => api.simulate(run.id, 'G01', { nextGrade: '没有这项' }), /考核项|规则/)
      assert.equal(t.runStore.list().length, before, '被拒的请求不写新运行')

      const lift = await api.simulate(run.id, 'G07', { nextGrade: '复合严重超时率' })
      assert.equal(lift.nextGrade?.reachable, true, lift.nextGrade?.note)
      assert.equal(lift.baselineRunId, run.id)
      assert.match(lift.scenarioRunId, /^run-[0-9a-f]{12}$/)
      assert.notEqual(lift.scenarioRunId, run.id)
      assert.equal(lift.runId, lift.scenarioRunId)
      assert.equal(lift.station.grade.after, lift.nextGrade.gradeAfter)
      assert.equal(lift.label, t.runStore.results(run.id).label)
      assert.equal(lift.source, 'sample')
      assert.equal(lift.synthetic, false)
      assert.equal(lift.dataLabel, '样例数据')
      assert.ok(lift.changed.length >= 1)
      assert.ok(lift.changed.every(row => row.name), '受影响站点带站点名')
      assert.ok(lift.changed.some(row => row.station === 'G07'))
      const opened = t.runStore.results(lift.scenarioRunId)
      assert.ok(opened, '场景运行能用 results 打开')
      assert.equal(opened.stations.find(station => station.id === 'G07')?.grade, lift.nextGrade.gradeAfter)
      assert.equal(opened.runId, lift.scenarioRunId)
      const scenario = t.runStore.get(lift.scenarioRunId)
      assert.equal(scenario.source, 'sample', '场景沿用基线的数据来源，不是自定义输入')
      assert.equal(scenario.scenarioOf, run.id)
      assert.match(scenario.label, /^模拟场景（基于 run-[0-9a-f]{12}，样例数据）/)
    } finally { t.cleanup() }
  })
})
