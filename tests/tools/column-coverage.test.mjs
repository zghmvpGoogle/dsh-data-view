// Every whitelist tool's preview columns carry lineage. Library links open; column refs stay inside the table.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { openDataSource } from '../../datasource/src/index.ts'
import { LineageService } from '../../library-host/src/lineage.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { metricCompute, scoreCompute } from '../../tools/src/compute.ts'
import { catalogDescribe, catalogList, sqlQuery } from '../../tools/src/data-tools.ts'
import { stationDiagnose } from '../../tools/src/diagnose.ts'
import { metricSearch, schemeDiff } from '../../tools/src/handlers.ts'
import { mappingPropose } from '../../tools/src/mapping-propose.ts'
import { scoreSimulate } from '../../tools/src/simulate.ts'
import { reconcileTool } from '../../tools/src/reconcile.ts'
import { ReconcileStore } from '../../library-host/src/reconciliations.ts'
import { GZ, tempHost } from '../host/temp-library.mjs'
import { syntheticOfficial } from '../reconcile/synthetic.mjs'

function collect(lineage, keys, links, where) {
  assert.ok(lineage && typeof lineage === 'object', `${where}: missing lineage`)
  if (lineage.node) {
    walkNode(lineage.node, keys, links, where)
    return
  }
  if (typeof lineage.versionId === 'string' && typeof lineage.id === 'string') {
    links.push({ versionId: lineage.versionId, id: lineage.id, where })
    return
  }
  assert.fail(`${where}: lineage shape`)
}

function walkNode(node, keys, links, where) {
  if (node.kind === 'text') assert.ok(node.description, `${where}: text column has no description`)
  if (node.kind === 'derived') assert.ok(node.formula?.length, `${where}: derived column has no formula`)
  for (const token of node.formula ?? []) {
    if (token.ref) walkRef(token.ref, keys, links, `${where} {${token.text}}`)
  }
}

function walkRef(ref, keys, links, where) {
  if (typeof ref.column === 'string') {
    assert.ok(keys.has(ref.column), `${where}: column ref ${ref.column} is not in the table`)
    return
  }
  if (ref.node) {
    walkNode(ref.node, keys, links, where)
    return
  }
  if (typeof ref.versionId === 'string' && typeof ref.id === 'string') {
    links.push({ versionId: ref.versionId, id: ref.id, where })
    return
  }
  assert.fail(`${where}: bad ref`)
}

async function assertColumns(meta, host, label) {
  assert.equal(meta?.kind, 'dsa/step', `${label}: not a step card`)
  assert.ok(meta.preview, `${label}: preview missing`)
  const columns = meta.preview.columns
  assert.ok(columns.length > 0, `${label}: no columns`)
  await assertLineages(Object.fromEntries(columns.map(column => [column.key, column.lineage])), host, label)
}

/** Every column's lineage walks to its leaves; library links open. */
async function assertLineages(byKey, host, label) {
  const keys = new Set(Object.keys(byKey))
  const links = []
  for (const [key, lineage] of Object.entries(byKey)) {
    assert.ok(lineage, `${label}.${key}: missing lineage`)
    collect(lineage, keys, links, `${label}.${key}`)
  }
  const svc = new LineageService(host.store, host.runStore, host.service)
  const seen = new Set()
  for (const link of links) {
    const key = `${link.versionId}\0${link.id}`
    if (seen.has(key)) continue
    seen.add(key)
    const node = await svc.node(link.versionId, link.id)
    assert.ok(node, `${link.where}: ${link.id} did not open`)
  }
}

function succeeded(out, label) {
  assert.notEqual(out.value.found, false, `${label}: ${out.value.error ?? JSON.stringify(out.value)}`)
  return out
}

describe('preview column lineage', () => {
  test('sample-city tools: every preview column has lineage, and library links open', async () => {
    const t = tempHost()
    try {
      const metric = succeeded(await metricCompute(t.svc, { metric: '配送准时率', city: '广州' }), 'metric_compute')
      await assertColumns(metric.meta, t, 'metric_compute')

      const score = succeeded(await scoreCompute(t.svc, { rule: '配送准时率', city: '广州' }), 'score_compute')
      await assertColumns(score.meta, t, 'score_compute')
      const whole = succeeded(await scoreCompute(t.svc, { rule: '总分', city: '广州' }), 'score_compute 总分')
      await assertColumns(whole.meta, t, 'score_compute 总分')

      const diagnosis = succeeded(await stationDiagnose(t.svc, { station: '天河一站', city: '广州' }), 'station_diagnose')
      await assertColumns(diagnosis.meta, t, 'station_diagnose')

      const sim = succeeded(await scoreSimulate(t.svc, {
        station: 'G01', city: '广州', changes: [{ measure: 'late_delivery_orders', delta: -50 }],
      }), 'score_simulate')
      await assertColumns(sim.meta, t, 'score_simulate')

      const search = succeeded(metricSearch(t.store, { query: '配送准时率', city: '广州' }), 'metric_search')
      await assertColumns(search.meta, t, 'metric_search')

      const diff = succeeded(schemeDiff(t.store, { from: '广州', to: '深圳' }), 'scheme_diff')
      await assertColumns(diff.meta, t, 'scheme_diff')
    } finally { t.cleanup() }
  })

  test('catalog and mapping_propose previews have lineage', { timeout: 180_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsa-col-lin-'))
    const t = tempHost()
    let ds
    try {
      const dbPath = join(dir, 'warehouse.db')
      generateWarehouse(dbPath, { city: '广州', period: '2026-10', stations: 8, seed: 11 })
      ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
      const wh = {
        id: 'ds-synthetic', label: '合成数仓', synthetic: true, ds, mappings: [], mappingsPath: '',
        buildCityInput: async () => { throw new Error('unused') }, inputs: new Map(),
      }
      t.svc.warehouse = wh

      const listed = succeeded(await catalogList(wh), 'catalog_list')
      await assertColumns(listed.meta, t, 'catalog_list')
      const table = listed.value.tables[0]?.name
      assert.ok(table, 'catalog has a table')
      const described = succeeded(await catalogDescribe(wh, { table }), 'catalog_describe')
      await assertColumns(described.meta, t, 'catalog_describe')

      const queried = succeeded(await sqlQuery(wh, {
        sql: 'select s.站点名称, sum(o.超时单量) * 1.0 / sum(o.配送完成单量) as 超时率, count(*) as 天数 from report_灯塔_订单_站点 o join base_站点 s on s.站点ID = o.站点ID group by s.站点名称',
      }), 'sql_query')
      await assertColumns(queried.meta, t, 'sql_query')
      const late = queried.meta.preview.columns.find(column => column.label === '超时率').lineage.node
      assert.deepEqual(late.formula.filter(token => token.ref).map(token => [token.text, token.ref.node.source.table]), [['超时单量', 'report_灯塔_订单_站点'], ['配送完成单量', 'report_灯塔_订单_站点']])
      const complex = succeeded(await sqlQuery(wh, { sql: 'with d as (select 站点ID, 超时单量 from report_灯塔_订单_站点) select 站点ID, sum(超时单量) as 超时 from d group by 站点ID' }), 'sql_query (CTE)')
      await assertColumns(complex.meta, t, 'sql_query (CTE)')
      assert.equal(complex.meta.preview.columns[1].lineage.node.complex, true)

      const proposed = succeeded(await mappingPropose(t.svc, { measures: ['推配送订单'], city: '广州', period: '2026-10' }), 'mapping_propose')
      await assertColumns(proposed.meta, t, 'mapping_propose')
    } finally {
      if (ds) await ds.close()
      t.cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('reconcile columns have lineage', async () => {
    const t = tempHost()
    const dir = mkdtempSync(join(tmpdir(), 'dsa-col-rec-'))
    try {
      const svc = { ...t.svc, reconcileStore: new ReconcileStore(t.store, join(t.dir, 'data/runs')) }
      const run = await t.runStore.compute(GZ)
      const { csv } = syntheticOfficial(t.store.doc(GZ), t.runStore.get(run.id).input)
      const file = join(dir, 'official.csv')
      writeFileSync(file, csv)
      const out = succeeded(await reconcileTool(svc, { city: '广州', file, runId: run.id }), 'reconcile')
      assert.equal(out.meta.kind, 'dsa/reconcile')
      const columns = out.meta.columns
      assert.deepEqual(Object.keys(columns).sort(), ['basis', 'cause', 'delta', 'engine', 'field', 'official', 'station'])
      await assertLineages(columns, t, 'reconcile')
      assert.equal(columns.official.node.kind, 'official')
    } finally { rmSync(dir, { recursive: true, force: true }); t.cleanup() }
  })
})
