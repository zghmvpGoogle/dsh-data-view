// 合成数据。assessment_run 按计算说明和绑定表在当前数据源上算结果，并分页、存档。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { openDataSource } from '../../datasource/src/index.ts'
import { assessmentRun } from '../../tools/src/assessment-run.ts'
import { sourceNote } from '../../tools/src/warehouse.ts'

function meta() {
  return { source: ['b1'], confidence: 1, status: 'confirmed' }
}

function writeJson(file, value) {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

test('assessment_run：合成数据源算出列、行、分布，分页，没绑定表就报错', async () => {
  const root = mkdtempSync(join(tmpdir(), 'assessment-run-repo-'))
  const state = mkdtempSync(join(tmpdir(), 'assessment-run-state-'))
  const period = '2026-11'
  const city = '甲城'
  const dbPath = join(root, 'w.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    create table station (id text, name text, grp text, city text);
    insert into station values
      ('s1','一','东','甲城'),
      ('s2','二','西','甲城'),
      ('s3','三','东','甲城'),
      ('s4','四','西','甲城'),
      ('s5','五','东','甲城');
    create table fact_qty (station_id text, dt text, v integer);
    insert into fact_qty values
      ('s1','2026-10-31',1000),
      ('s1','2026-11-01',12),
      ('s2','2026-11-02',3),
      ('s3','2026-11-03',20),
      ('s4','2026-11-04',8);
  `)
  db.close()
  const ds = openDataSource({ id: 'ds-synth', driver: 'sqlite', path: dbPath, label: '合成数仓' })
  const mappings = [
    { kind: 'entity', target: 'station', sql: 'select id as key, name as name, grp from station where city = {city}' },
    { kind: 'measure', target: 'qty', table: 'fact_qty', value: 'sum(v)', keyColumn: 'station_id', dateColumn: 'dt' },
  ]
  const lookup = async () => ({ warehouse: { id: 'ds-synth', label: '合成数仓', synthetic: true, ds, mappings } })
  const spec = {
    format: 'dsa-assessment/1',
    scheme: {
      versionId: 'v-synth',
      label: '合成',
      title: '合成',
      city,
      period,
      range: { from: '2026-11-01', to: '2026-11-30' },
      scope: { entity: '对象', values: [city] },
      source: { tree: 't', sha256: '0' },
    },
    entity: { id: '对象', name: '对象', attributes: [{ id: '分组', type: 'text', meta: meta() }], meta: meta() },
    inputs: {
      measures: [{ id: '数量', name: '数量', unit: '', definition: '', grain: 'month', meta: meta() }],
      params: [],
      facts: [],
    },
    nodes: [
      { id: 't', name: '合计', over: 'entity', expr: '数量', meta: meta() },
      { id: 'g', name: '等级', over: 'entity', expr: 'if(数量 >= 10, "高", "低")', meta: meta() },
      { id: 'm', name: '金额', over: 'entity', expr: '数量', meta: meta() },
    ],
    roles: { total: 't', grade: 'g', money: [{ node: 'm', label: '钱' }], items: [], groupBy: '分组' },
  }
  const bindings = {
    format: 'dsa-bindings/1',
    period,
    city,
    source: 'ds-synth',
    entity: 'station',
    attributes: { 分组: { column: 'grp' } },
    inputs: { 数量: { field: 'qty' } },
  }
  try {
    writeJson(join(root, 'data', 'library', '2026-10', city, 'assessment.json'), { scheme: { scope: { values: [city] } } })
    const unbound = await assessmentRun(root, state, { city, period: '2026-10' }, lookup)
    assert.equal(unbound.value.found, false)
    assert.match(unbound.value.error, /还没绑定数据，先用 scheme_build 的 fields、bind/)

    writeJson(join(root, 'data', 'library', period, city, 'assessment.json'), spec)
    writeJson(join(root, 'data', 'library', period, city, 'bindings.json'), bindings)
    const closed = await assessmentRun(root, state, { city, period }, async () => ({ warehouse: null }))
    assert.equal(closed.value.found, false)
    assert.match(closed.value.error, /没有接数据源，先在数据源页面接上/)

    const ran = await assessmentRun(root, state, { city }, lookup)
    assert.equal(ran.value.period, period, '省略期间时用最新一份已入库的计算说明')
    assert.equal(ran.value.note, sourceNote('合成数仓', true))
    assert.equal(ran.meta.status, 'assumption')
    assert.deepEqual(ran.value.columns, ['合计', '等级', '金额'])
    assert.equal(ran.value.total, 5)
    assert.equal(ran.value.from, 0)
    assert.equal(ran.value.limit, 30)
    assert.equal(ran.value.next, null)
    assert.deepEqual(ran.value.rows.map(row => row.id), ['s1', 's2', 's3', 's4', 's5'])
    const s1 = ran.value.rows[0]
    assert.equal(s1.name, '一')
    assert.equal(s1.分组, '东')
    assert.equal(s1.values.合计, 12)
    assert.equal(s1.values.等级, '高')
    assert.equal(s1.values.金额, 12)
    const s2 = ran.value.rows[1]
    assert.equal(s2.分组, '西')
    assert.equal(s2.values.等级, '低')
    const s5 = ran.value.rows[4]
    assert.deepEqual(s5.values.合计, { error: '缺度量 数量' })
    assert.deepEqual(ran.value.distribution, { 高: 2, 低: 2 })
    assert.equal(ran.value.data.objects, 5)
    assert.deepEqual(ran.value.data.unbound, [])
    assert.deepEqual(ran.value.data.missing, [{ id: '数量', objects: 1 }])
    assert.equal(ran.value.data.unmatchedValues.length, 0)
    assert.equal(typeof ran.value.data.queries, 'number')
    assert.ok(ran.value.data.queries >= 1)
    assert.equal(typeof ran.value.data.elapsedMs, 'number')
    assert.deepEqual(ran.value.failed, { objects: 1, reasons: [{ reason: '缺度量 数量', objects: 1 }] })
    assert.match(ran.value.saved, /^spec-runs\/2026-11\/甲城\//)
    const savedPath = join(state, ran.value.saved)
    assert.equal(existsSync(savedPath), true)
    const archived = JSON.parse(readFileSync(savedPath, 'utf8'))
    assert.deepEqual(Object.keys(archived).sort(), ['report', 'result'])
    assert.equal(Object.hasOwn(archived, 'input'), false)
    assert.equal(archived.result.values.s1.t, 12)
    assert.equal(archived.report.objects, 5)

    const page = await assessmentRun(root, state, { city, period, limit: 2, from: 2 }, lookup)
    assert.deepEqual(page.value.rows.map(row => row.id), ['s3', 's4'])
    assert.equal(page.value.total, 5)
    assert.equal(page.value.from, 2)
    assert.equal(page.value.limit, 2)
    assert.equal(page.value.next, 4)
    assert.equal(page.value.rows[0].values.等级, '高')
    assert.equal(page.value.rows[1].values.等级, '低')
    assert.equal(existsSync(join(state, page.value.saved)), true)
  } finally {
    await ds.close()
    rmSync(root, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})
