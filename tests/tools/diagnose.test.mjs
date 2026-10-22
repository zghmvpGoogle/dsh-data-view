// station_diagnose on the sample city: find a station by name, traces point into the stored run, labelled 样例数据.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { stationDiagnose } from '../../tools/src/diagnose.ts'
import { GZ, tempHost } from '../host/temp-library.mjs'

describe('station_diagnose', () => {
  test('finds 天河一站 by name, trace ids exist in the run, labelled 样例数据', async () => {
    const t = tempHost()
    try {
      const { value, meta } = await stationDiagnose(t.svc, { station: '天河一站', city: '广州' })
      assert.equal(value.found, undefined, JSON.stringify(value.error ?? ''))
      assert.equal(value.station, 'G01')
      assert.equal(value.name, '天河一站')
      assert.equal(value.versionId, GZ)
      assert.equal(value.dataLabel, '样例数据')
      assert.equal(value.dataSource, 'sample')
      assert.equal(value.label, 'assumed')
      assert.match(value.text, /天河一站/)
      assert.match(value.text, /样例数据/)
      assert.match(value.text, /失分最多/)
      assert.equal(value.top.length, 5)
      assert.ok(value.items.length >= 12)
      const run = t.runStore.get(value.runId)
      assert.ok(run, 'run was stored')
      for (const item of value.items) {
        assert.equal(item.runId, value.runId)
        assert.ok(run.result.traces[item.traceId], `${item.traceId} missing from the run`)
      }
      assert.ok(value.top[0].lost >= value.top[1].lost)
      assert.equal(meta.tool, 'station_diagnose')
      assert.equal(meta.runId, value.runId)
      assert.equal(meta.kind, 'dsa/step')
      assert.ok(meta.facts.some(f => f.label === '标签' && /样例数据/.test(f.value)))
      assert.ok(meta.facts.some(f => f.label === '数据来源' && /sample-city/.test(String(f.value))))
      assert.equal(meta.preview.totalRows, value.items.length)
      const cell = meta.preview.rows[0].lost
      assert.equal(cell.tag, 'assumed')
      assert.equal(cell.run, value.runId)
      assert.ok(run.result.traces[cell.trace])
      // same run reused
      const again = await stationDiagnose(t.svc, { station: 'G01', runId: value.runId })
      assert.equal(again.value.runId, value.runId)
      assert.equal(t.runStore.list().length, 1)
    } finally { t.cleanup() }
  })

  test('unknown station or missing name is not-found and does not throw', async () => {
    const t = tempHost()
    try {
      const missing = await stationDiagnose(t.svc, { city: '广州' })
      assert.equal(missing.value.found, false)
      const first = await stationDiagnose(t.svc, { station: '天河一站', city: '广州' })
      const unknown = await stationDiagnose(t.svc, { station: '没有这个站', runId: first.value.runId })
      assert.equal(unknown.value.found, false)
      assert.match(unknown.value.error, /没有站点/)
      assert.equal((await stationDiagnose(t.svc, { station: '天河一站', runId: 'run-000000000000' })).value.found, false)
    } finally { t.cleanup() }
  })
})
