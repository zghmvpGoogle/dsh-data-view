// 合成数据。计算说明的绑定取数：月 / 日 / 统计区间 / 上一期 / 参数 / 事实 / 多城市，以及核对。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { buildSpecInput, checkBindings, openDataSource } from '../../datasource/src/index.ts'
import { runSpec } from '../../engine/src/spec/run.ts'

function meta() {
  return { source: ['b1'], confidence: 1, status: 'confirmed' }
}

function specOf({ attributes = [], measures = [], params = [], facts = [], nodes = [], cities = ['甲城', '乙城'] } = {}) {
  return {
    format: 'dsa-assessment/1',
    scheme: {
      versionId: 'v-synth',
      label: '合成',
      title: '合成',
      city: '甲城',
      period: '2026-11',
      range: { from: '2026-11-01', to: '2026-11-30' },
      scope: { entity: '站', values: cities },
      source: { tree: 't', sha256: '0' },
    },
    outline: { items: [], exceptions: [], total: { method: '合计', source: ['b1'] } },
    sourceBlocks: [],
    entity: {
      id: '站',
      name: '站',
      attributes: attributes.map(attr => ({ meta: meta(), ...attr })),
      meta: meta(),
    },
    inputs: {
      measures: measures.map(measure => ({ name: measure.id, unit: '', definition: '', meta: meta(), ...measure })),
      params: params.map(param => ({ name: param.id, meta: meta(), ...param })),
      facts: facts.map(fact => ({ meta: meta(), ...fact })),
    },
    scales: [],
    nodes: nodes.map(node => ({ name: node.id, over: 'entity', meta: meta(), ...node })),
    roles: { total: '合计', items: [] },
    validationIssues: [],
    testCases: [],
    notInvolved: [],
    changeLog: [],
  }
}

function mentions(list, id) {
  return list.filter(line => line.includes(id))
}

const MAPPINGS = [
  { kind: 'entity', target: 'station', sql: 'select id as key, name as name, diff, tier from station where city = {city}' },
  {
    kind: 'measure',
    target: 'orders',
    table: 'fact_orders',
    value: 'sum(v)',
    keyColumn: 'station_id',
    dateColumn: 'dt',
    // 映射自己的统计窗口必须被忽略：若生效，2026-11 只剩 11-01，甲一站会是 10 而不是 30
    window: { cutoffDay: 1, firstPeriod: '2026-11' },
  },
  { kind: 'measure', target: 'riders', table: 'fact_riders', value: 'sum(v)', keyColumn: 'station_id', dateColumn: 'dt' },
  { kind: 'measure', target: 'hours', table: 'fact_hours', value: 'sum(v)', keyColumn: 'station_id', dateColumn: 'dt' },
  { kind: 'measure', target: 'win', table: 'fact_win', value: 'sum(v)', keyColumn: 'station_id', dateColumn: 'dt' },
  { kind: 'measure', target: 'prev_orders', table: 'month_orders', value: 'orders', keyColumn: 'station_id', monthColumn: 'ym' },
  { kind: 'param', target: 'line', rule: '线', name: '门槛', table: 'issued', value: 'line', keyColumn: 'station_id', monthColumn: 'ym' },
  { kind: 'param', target: 'pool', rule: '全体', name: '奖金池', sql: "select 'all' as key, pool as value from city_pool where ym = {period}" },
  { kind: 'day', target: 'weather', sql: 'select station_id as key, dt as date, code as value from weather' },
  { kind: 'fact', target: 'note', table: 'note', value: 'label', keyColumn: 'station_id', monthColumn: 'ym' },
  { kind: 'fact', target: 'bulletin', sql: "select 'all' as key, msg as value from bulletin where ym = {period}" },
]

function bindingsOf() {
  return {
    format: 'dsa-bindings/1',
    period: '2026-11',
    city: '甲城',
    source: 'synth',
    entity: 'station',
    attributes: {
      城市: { column: 'city' },
      难度: { column: 'diff', values: { high: '高', low: '低' } },
    },
    inputs: {
      月订单: { field: 'orders' },
      月订单别名: { field: 'orders' },
      日骑手: { field: 'riders' },
      日时长: { field: 'hours' },
      窗口单: { field: 'win' },
      上期单: { field: 'prev_orders' },
      未接字段: { field: null, note: '库里没有这一列' },
      门槛: { field: '线.门槛' },
      奖金池: { field: '全体.奖金池' },
      天气: { field: 'weather', values: { SUN: '晴', RAIN: '雨' } },
      档位: { column: 'tier', values: { Y: '有', N: '无' } },
      备注: { field: 'note' },
      通告: { field: 'bulletin' },
    },
  }
}

function dataSpec() {
  return specOf({
    attributes: [
      { id: '城市' },
      { id: '难度', type: 'text', values: ['高', '低'] },
    ],
    measures: [
      { id: '月订单', grain: 'month' },
      { id: '月订单别名', grain: 'month' },
      { id: '日骑手', grain: 'day' },
      { id: '日时长', grain: 'day', monthly: 'avg' },
      { id: '窗口单', grain: 'day', monthly: 'sum', window: { from: 'period.day(1)', to: 'period.day(8)' } },
      { id: '上期单', grain: 'month', previous: true },
      { id: '未接字段', grain: 'month' },
    ],
    params: [
      { id: '门槛', origin: 'issued', per: 'entity' },
      { id: '奖金池', origin: 'issued', per: 'all' },
      { id: '常量', origin: 'scheme', value: 1 },
    ],
    facts: [
      { id: '天气', grain: 'day', type: 'text', values: ['晴', '雨'], origin: 'data' },
      { id: '档位', grain: 'month', type: 'text', values: ['有', '无'], origin: 'data' },
      { id: '备注', grain: 'month', type: 'text', origin: 'data' },
      { id: '通告', grain: 'all', type: 'text', origin: 'data' },
    ],
    nodes: [
      { id: '合计', expr: '月订单 + 门槛 + 常量' },
      { id: '时长', expr: '日时长' },
    ],
  })
}

describe('绑定取数（合成数据）', () => {
  let dir
  let ds
  let spec
  let bindings
  let built
  let logged

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-spec-input-'))
    const db = new DatabaseSync(join(dir, 'w.db'))
    db.exec(`
      create table station (id text, name text, city text, diff text, tier text);
      insert into station values
        ('a1', '甲一站', '甲城', 'high', 'Y'),
        ('a2', '甲二站', '甲城', 'low', 'N'),
        ('a3', '甲三站', '甲城', 'mid', 'Z'),
        ('b1', '乙一站', '乙城', 'high', 'Y'),
        ('c1', '丙一站', '丙城', 'high', 'Y');

      create table fact_orders (station_id text, dt text, v integer);
      insert into fact_orders values
        ('a1', '2026-10-31', 1000),
        ('a1', '2026-11-01', 10),
        ('a1', '2026-11-15', 20),
        ('a2', '2026-11-02', -5),
        ('b1', '2026-11-03', 7),
        ('c1', '2026-11-01', 100);

      create table fact_riders (station_id text, dt text, v integer);
      insert into fact_riders values
        ('a1', '2026-10-31', 1000),
        ('a1', '2026-11-01', 2),
        ('a1', '2026-11-02', 3),
        ('a1', '2026-11-08', 0),
        ('a2', '2026-11-02', -3),
        ('b1', '2026-11-03', 4),
        ('c1', '2026-11-01', 100);

      create table fact_hours (station_id text, dt text, v real);
      insert into fact_hours values
        ('a3', '2026-11-01', 6),
        ('a3', '2026-11-03', 12);

      create table fact_win (station_id text, dt text, v integer);
      insert into fact_win values
        ('a1', '2026-10-31', 1000),
        ('a1', '2026-11-01', 1),
        ('a1', '2026-11-08', 2),
        ('a1', '2026-11-09', 50),
        ('b1', '2026-11-09', 9),
        ('c1', '2026-11-01', 1);

      create table month_orders (station_id text, ym text, orders integer);
      insert into month_orders values
        ('a1', '2026-11', 30),
        ('a1', '2026-10', 11),
        ('a2', '2026-11', -4),
        ('a2', '2026-10', 6),
        ('b1', '2026-11', null),
        ('b1', '2026-10', 8);

      create table issued (station_id text, ym text, line real);
      insert into issued values
        ('a1', '2026-11', 2),
        ('a2', '2026-11', 5),
        ('b1', '2026-11', 3),
        ('a1', '2026-10', 9);

      create table city_pool (ym text, pool real);
      insert into city_pool values ('2026-11', 1000), ('2026-10', 800);

      create table weather (station_id text, dt text, code text);
      insert into weather values
        ('a1', '2026-10-31', 'RAIN'),
        ('a1', '2026-11-01', 'SUN'),
        ('a1', '2026-11-02', 'FOG'),
        ('a1', '2026-11-09', 'SUN'),
        ('b1', '2026-11-01', 'RAIN'),
        ('b1', '2026-11-02', '晴');

      create table note (station_id text, ym text, label text);
      insert into note values
        ('a1', '2026-11', '甲注'),
        ('b1', '2026-11', '乙注'),
        ('a1', '2026-10', '旧注');

      create table bulletin (ym text, msg text);
      insert into bulletin values ('2026-11', '通告甲'), ('2026-10', '旧通告');
    `)
    db.close()
    ds = openDataSource({ id: 'spec-input', driver: 'sqlite', path: join(dir, 'w.db'), label: '合成' })
    spec = dataSpec()
    bindings = bindingsOf()
    const checked = checkBindings(spec, bindings, MAPPINGS)
    assert.deepEqual(checked.errors, [], checked.errors.join('\n'))
    assert.deepEqual(checked.warnings.map(line => line.includes('未接字段')), [true])
    const mark = ds.log().length
    built = await buildSpecInput({ ds, mappings: MAPPINGS, spec, bindings, period: '2026-11', versionId: 'run-b6b' })
    logged = ds.log().slice(mark)
  })

  after(async () => {
    if (ds) await ds.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  const obj = (id) => {
    const found = built.input.objects.find(row => row.id === id)
    assert.ok(found, id)
    return found
  }
  const hit = (id) => {
    const found = built.report.hits.find(row => row.id === id)
    assert.ok(found, `没有命中行 ${id}`)
    return found
  }
  const gaps = (id) => built.report.missing.filter(row => row.id === id)

  test('月度量忽略映射窗口，同一 SQL 只查一次，丙城不进来', () => {
    const a1 = obj('a1')
    const b1 = obj('b1')
    assert.equal(built.input.versionId, 'run-b6b')
    assert.deepEqual(built.input.objects.map(row => row.id), ['a1', 'a2', 'a3', 'b1'])
    assert.equal(a1.name, '甲一站')
    assert.equal(a1.measures.月订单, 30, '10 月 31 日的 1000 和映射截止日都不参与')
    assert.equal(a1.measures.月订单别名, 30)
    assert.equal(b1.measures.月订单, 7)
    assert.equal(obj('a2').measures.月订单, undefined)
    assert.equal(logged.filter(entry => entry.sql.includes('fact_orders')).length, 1)
    assert.deepEqual(logged.filter(entry => entry.sql.includes('from station')).map(entry => entry.params.city).sort(), ['乙城', '甲城'])
    assert.equal(built.report.queries, logged.length)
    assert.equal(built.report.queries, 15, logged.map(entry => entry.sql).join('\n'))
    assert.equal(built.report.objects, 4)
    assert.equal(typeof built.report.elapsedMs, 'number')
    assert.ok(built.report.elapsedMs >= 0)
    assert.deepEqual(hit('月订单'), { id: '月订单', objects: 2, days: 0 })
    assert.deepEqual(hit('月订单别名'), { id: '月订单别名', objects: 2, days: 0 })
  })

  test('日度量写出逐日和月合计，0 保留，负数不写', () => {
    const a1 = obj('a1')
    const day = (date) => a1.days.find(row => row.date === date)
    assert.equal(a1.measures.日骑手, 5)
    assert.equal(obj('b1').measures.日骑手, 4)
    assert.equal(day('2026-11-01').measures.日骑手, 2)
    assert.equal(day('2026-11-02').measures.日骑手, 3)
    assert.equal(day('2026-11-08').measures.日骑手, 0)
    assert.equal(obj('a2').days, undefined)
    assert.equal(obj('a2').measures.日骑手, undefined)
    assert.deepEqual(gaps('日骑手'), [
      { id: '日骑手', object: 'a2', reason: 'negative', value: -3 },
      { id: '日骑手', object: 'a2', date: '2026-11-02', reason: 'negative', value: -3 },
      { id: '日骑手', object: 'a3', reason: 'missing' },
    ])
    assert.deepEqual(hit('日骑手'), { id: '日骑手', objects: 2, days: 4 })
    assert.equal(a1.days.some(row => row.date === '2026-10-31'), false)
  })

  test('monthly avg 只给逐日，月值留给执行器', () => {
    const a3 = obj('a3')
    assert.equal(a3.measures.日时长, undefined)
    assert.deepEqual(a3.days.map(row => [row.date, row.measures.日时长]), [
      ['2026-11-01', 6],
      ['2026-11-03', 12],
    ])
    assert.deepEqual(hit('日时长'), { id: '日时长', objects: 1, days: 2 })
    assert.deepEqual(gaps('日时长').map(row => row.object), ['a1', 'a2', 'b1'])
  })

  test('window 只读区间内的天', () => {
    const a1 = obj('a1')
    const nov1 = a1.days.find(row => row.date === '2026-11-01')
    const nov8 = a1.days.find(row => row.date === '2026-11-08')
    const nov9 = a1.days.find(row => row.date === '2026-11-09')
    assert.equal(nov1.measures.窗口单, 1)
    assert.equal(nov8.measures.窗口单, 2)
    assert.equal(nov9.measures.窗口单, undefined, '11 月 9 日在 period.day(8) 之外')
    assert.equal(a1.measures.窗口单, 3)
    assert.equal(obj('b1').measures.窗口单, undefined)
    assert.equal(obj('b1').days.some(row => row.date === '2026-11-09'), false)
    assert.deepEqual(gaps('窗口单'), [
      { id: '窗口单', object: 'a2', reason: 'missing' },
      { id: '窗口单', object: 'a3', reason: 'missing' },
      { id: '窗口单', object: 'b1', reason: 'missing' },
    ])
    assert.deepEqual(hit('窗口单'), { id: '窗口单', objects: 1, days: 2 })
  })

  test('previous 读上一期，当期负数和空值不写', () => {
    assert.equal(obj('a1').previous.measures.上期单, 11)
    assert.equal(obj('a1').measures.上期单, 30)
    assert.equal(obj('a2').measures.上期单, undefined)
    assert.equal(obj('a2').previous.measures.上期单, 6)
    assert.equal(obj('b1').measures.上期单, undefined)
    assert.equal(obj('b1').previous.measures.上期单, 8)
    assert.equal(obj('a3').previous, undefined)
    assert.deepEqual(gaps('上期单'), [
      { id: '上期单', object: 'a2', reason: 'negative', value: -4 },
      { id: '上期单', object: 'a3', reason: 'missing' },
      { id: '上期单', object: 'a3', period: 'previous', reason: 'missing' },
      { id: '上期单', object: 'b1', reason: 'missing' },
    ])
    assert.deepEqual(hit('上期单'), { id: '上期单', objects: 1, days: 0 })
  })

  test('按对象参数进对象，per all 参数进 input', () => {
    assert.equal(obj('a1').params.门槛, 2)
    assert.equal(obj('a2').params.门槛, 5)
    assert.equal(obj('b1').params.门槛, 3)
    assert.equal(obj('a3').params, undefined)
    assert.equal(obj('a1').params.奖金池, undefined)
    assert.equal(obj('a1').params.常量, undefined)
    assert.deepEqual(built.input.params, { 奖金池: 1000 })
    assert.deepEqual(hit('门槛'), { id: '门槛', objects: 3, days: 0 })
    assert.deepEqual(hit('奖金池'), { id: '奖金池', objects: 1, days: 0 })
    assert.deepEqual(gaps('门槛'), [{ id: '门槛', object: 'a3', reason: 'missing' }])
  })

  test('按日文本事实对照，没写进对照表的原样用，对不上的记缺失', () => {
    const a1 = obj('a1')
    const b1 = obj('b1')
    assert.equal(a1.days.find(row => row.date === '2026-11-01').facts.天气, '晴')
    assert.equal(a1.days.find(row => row.date === '2026-11-09').facts.天气, '晴')
    assert.equal(a1.days.find(row => row.date === '2026-11-02').facts, undefined)
    assert.equal(b1.days.find(row => row.date === '2026-11-01').facts.天气, '雨')
    assert.equal(b1.days.find(row => row.date === '2026-11-02').facts.天气, '晴')
    assert.equal(a1.days.some(row => row.date === '2026-10-31'), false)
    assert.deepEqual(hit('天气'), { id: '天气', objects: 2, days: 4 })
    assert.ok(built.report.unmatchedValues.some(row => row.id === '天气' && row.object === 'a1' && row.date === '2026-11-02' && row.raw === 'FOG' && row.value === 'FOG'))
    assert.equal(built.report.unmatchedValues.some(row => row.date === '2026-10-31'), false)
    assert.ok(gaps('天气').some(row => row.object === 'a1' && row.date === '2026-11-02' && row.reason === 'unmatched' && row.value === 'FOG'))
    assert.ok(gaps('天气').some(row => row.object === 'a2' && row.reason === 'missing' && !row.date))
  })

  test('按月事实可读对象列，也可读 fact 行；全体事实进 input', () => {
    assert.equal(obj('a1').facts.档位, '有')
    assert.equal(obj('a2').facts.档位, '无')
    assert.equal(obj('b1').facts.档位, '有')
    assert.equal(obj('a3').facts, undefined)
    assert.equal(obj('a1').facts.备注, '甲注')
    assert.equal(obj('b1').facts.备注, '乙注')
    assert.equal(obj('a2').facts.备注, undefined)
    assert.equal(obj('a1').facts.通告, undefined)
    assert.deepEqual(built.input.facts, { 通告: '通告甲' })
    assert.deepEqual(hit('档位'), { id: '档位', objects: 3, days: 0 })
    assert.deepEqual(hit('备注'), { id: '备注', objects: 2, days: 0 })
    assert.deepEqual(hit('通告'), { id: '通告', objects: 1, days: 0 })
    assert.ok(built.report.unmatchedValues.some(row => row.id === '档位' && row.object === 'a3' && row.raw === 'Z' && row.value === 'Z'))
  })

  test('多城市合并，column city 取查询时的城市名', () => {
    assert.equal(obj('a1').attributes.城市, '甲城')
    assert.equal(obj('a2').attributes.城市, '甲城')
    assert.equal(obj('a3').attributes.城市, '甲城')
    assert.equal(obj('b1').attributes.城市, '乙城')
    assert.equal(obj('a1').attributes.难度, '高')
    assert.equal(obj('a2').attributes.难度, '低')
    assert.equal(obj('b1').attributes.难度, '高')
    assert.equal(obj('a3').attributes.难度, undefined)
    assert.deepEqual(hit('城市'), { id: '城市', objects: 4, days: 0 })
    assert.deepEqual(hit('难度'), { id: '难度', objects: 3, days: 0 })
    assert.ok(built.report.unmatchedValues.some(row => row.id === '难度' && row.object === 'a3' && row.raw === 'mid' && row.value === 'mid'))
  })

  test('缺失、负数和未绑定进报告，不补 0', () => {
    assert.deepEqual(gaps('月订单'), [
      { id: '月订单', object: 'a2', reason: 'negative', value: -5 },
      { id: '月订单', object: 'a3', reason: 'missing' },
    ])
    assert.deepEqual(built.report.unbound, [{ id: '未接字段', note: '库里没有这一列' }])
    assert.equal(built.report.hits.some(row => row.id === '未接字段'), false)
    assert.equal(obj('a1').measures.未接字段, undefined)
    assert.equal(JSON.stringify(built.input).includes('未接字段'), false)
    for (const row of built.input.objects) {
      for (const value of Object.values(row.measures)) assert.ok(value >= 0)
    }
  })

  test('取数结果交给 runSpec，月值和 avg 都由执行器算对', () => {
    const result = runSpec(spec, built.input)
    assert.equal(result.values.a1.合计, 33) // 30 + 2 + 1
    assert.equal(result.values.b1.合计, 11) // 7 + 3 + 1
    assert.equal(result.values.a3.时长, 9)
    assert.equal(result.values.a1.时长, null)
    const missing = result.traces.find(row => row.id === 'a1/时长')
    assert.equal(missing.missing.kind, 'missing-measure')
    const dropped = result.traces.find(row => row.id === 'a2/合计')
    assert.equal(dropped.missing.kind, 'missing-measure')
  })

  test('核对有错误时不查询', async () => {
    const broken = { ...bindings, inputs: { ...bindings.inputs } }
    delete broken.inputs.月订单
    const mark = ds.log().length
    await assert.rejects(
      () => buildSpecInput({ ds, mappings: MAPPINGS, spec, bindings: broken, period: '2026-11' }),
      (error) => {
        assert.match(error.message, /输入 月订单 没有绑定，写 field 或 field: null/)
        return true
      },
    )
    assert.equal(ds.log().length, mark)
  })
})

describe('checkBindings（合成规格）', () => {
  const mappings = [
    { kind: 'entity', target: 'station', sql: 'select id as key from station where city = {city}' },
    { kind: 'measure', target: 'm_month', table: 't', value: 'sum(v)', keyColumn: 'id', monthColumn: 'ym' },
    { kind: 'measure', target: 'm_day', table: 't', value: 'sum(v)', keyColumn: 'id', dateColumn: 'dt' },
    { kind: 'measure', target: 'm_sql', sql: 'select id as key, v as value from t where ym = {period}' },
    {
      kind: 'measure',
      target: 'm_span',
      sql: 'select id as key, sum(v) as value from t where dt >= {from} and dt <= {to} group by id',
      dailySql: 'select id as key, dt as date, v as value from t where dt >= {from} and dt <= {to}',
    },
    { kind: 'param', target: 'p_line', rule: '线', name: '门槛', table: 't', value: 'v', keyColumn: 'id', monthColumn: 'ym' },
    { kind: 'param', target: 'p_pool', rule: '全体', name: '奖金池', sql: 'select 1 as key, 1 as value' },
    { kind: 'fact', target: 'f_month', table: 't', value: 'v', keyColumn: 'id', monthColumn: 'ym' },
    { kind: 'day', target: 'f_day', sql: 'select id as key, dt as date, v as value from t' },
  ]

  const spec = specOf({
    attributes: [
      { id: '未绑属性' },
      { id: '对照属性', type: 'text', values: ['甲'] },
      { id: '难度', type: 'text', values: ['高', '低'] },
      { id: '无列', type: 'text', default: '"普通"' },
    ],
    measures: [
      { id: '没绑定', grain: 'month' },
      { id: '字段没有', grain: 'month' },
      { id: '种类错', grain: 'month' },
      { id: '按日月列', grain: 'day' },
      { id: '按日整段', grain: 'day' },
      { id: '窗口月列', grain: 'month', window: { from: 'period.day(1)', to: 'period.day(8)' } },
      { id: '窗口整段', grain: 'month', window: { from: 'period.start', to: 'period.end' } },
      { id: '月对', grain: 'month' },
      { id: '日窗口对', grain: 'day', monthly: 'sum', window: { from: 'period.day(1)', to: 'period.day(8)' } },
      { id: '日整段对', grain: 'day', monthly: 'sum', window: { from: 'period.day(1)', to: 'period.day(8)' } },
    ],
    params: [
      { id: '门槛错', origin: 'issued', per: 'entity' },
      { id: '全体错', origin: 'issued', per: 'all' },
      { id: '门槛对', origin: 'issued', per: 'entity' },
      { id: '全体对', origin: 'issued', per: 'all' },
      { id: '方案', origin: 'scheme', value: 1 },
      { id: '待定', origin: 'pending' },
    ],
    facts: [
      { id: '日事实错', grain: 'day', type: 'text', origin: 'data' },
      { id: '月事实错', grain: 'month', type: 'text', origin: 'data' },
      { id: '全体事实错', grain: 'all', type: 'text', origin: 'data' },
      { id: '对照错', grain: 'day', type: 'text', values: ['晴', '雨'], origin: 'data' },
      { id: '未绑定', grain: 'month', type: 'text', origin: 'data' },
      { id: '月列对', grain: 'month', type: 'text', origin: 'data' },
      { id: '月行对', grain: 'month', type: 'text', origin: 'data' },
      { id: '手填', grain: 'month', type: 'text', origin: 'manual' },
    ],
  })

  const bindings = {
    format: 'dsa-bindings/1',
    period: '2026-11',
    city: '甲城',
    source: 'synth',
    entity: 'station',
    attributes: {
      对照属性: { column: 'x', values: { a: '乙' } },
      难度: { column: 'diff', values: { high: '高' } },
      无列: { column: null, note: '没有这一列' },
    },
    inputs: {
      字段没有: { field: 'nope' },
      种类错: { field: 'f_month' },
      按日月列: { field: 'm_month' },
      按日整段: { field: 'm_sql' },
      窗口月列: { field: 'm_month' },
      窗口整段: { field: 'm_sql' },
      月对: { field: 'm_month' },
      日窗口对: { field: 'm_day' },
      日整段对: { field: 'm_span' },
      门槛错: { field: 'm_day' },
      全体错: { field: 'm_day' },
      门槛对: { field: '线.门槛' },
      全体对: { field: '全体.奖金池' },
      日事实错: { field: 'f_month' },
      月事实错: { field: 'm_day' },
      全体事实错: { field: 'f_day' },
      对照错: { field: 'f_day', values: { SUN: '大雨' } },
      未绑定: { field: null, note: '库里没有' },
      月列对: { column: 'tier' },
      月行对: { field: 'f_month' },
    },
  }

  const { errors, warnings } = checkBindings(spec, bindings, mappings)
  const text = errors.join('\n')

  test('没出现、字段不存在、种类不配', () => {
    assert.match(text, /输入 没绑定 没有绑定，写 field 或 field: null/)
    assert.match(text, /属性 未绑属性 没有绑定，写 column/)
    assert.match(text, /输入 字段没有 的字段「nope」在映射里不存在/)
    assert.match(text, /输入 种类错 是度量，要绑 kind 为 measure 的字段，现在「f_month」是 fact/)
    assert.match(text, /输入 门槛错 是按对象下发的参数，要绑 kind 为 param 的字段（field 写 rule.name），现在「m_day」是 measure/)
    assert.match(text, /输入 全体错 是全体下发的参数，要绑 kind 为 param 的字段（field 写 rule.name），现在「m_day」是 measure/)
    assert.match(text, /输入 日事实错 是按日事实，要绑 kind 为 day 的字段，现在「f_month」是 fact/)
    assert.match(text, /输入 月事实错 是按月事实，要绑 kind 为 fact 的字段，或写对象列 column，现在「m_day」是 measure/)
    assert.match(text, /输入 全体事实错 是全体事实，要绑 kind 为 fact 的字段，现在「f_day」是 day/)
  })

  test('按日读和统计区间只能整月读', () => {
    assert.match(text, /按日月列 要按日读，字段 m_month 只能整月读/)
    assert.match(text, /按日整段 要按日读，字段 m_sql 只能整月读/)
    assert.match(text, /输入 窗口月列 有统计区间，字段 m_month 只能整月读（monthColumn，或 sql 里没有 \{from\}、\{to\}）/)
    assert.match(text, /输入 窗口整段 有统计区间，字段 m_sql 只能整月读（monthColumn，或 sql 里没有 \{from\}、\{to\}）/)
  })

  test('对照值不在取值里、field null 和 column null 是警告', () => {
    assert.ok(warnings.some(line => line.includes('输入 对照错 的对照值「大雨」不在计算说明的取值里') && line.includes('SUN') && line.includes('记为缺失')))
    assert.ok(warnings.some(line => line.includes('输入 对照属性 的对照值「乙」不在计算说明的取值里')))
    assert.ok(warnings.some(line => line.includes('输入 未绑定 没有对应字段（field: null）：库里没有')))
    assert.ok(warnings.some(line => line.includes('属性 无列 没有对应列（column: null）') && line.includes('没有这一列')))
    assert.deepEqual(mentions(errors, '无列'), [])
  })

  test('对得上的绑定、方案参数和手填事实不报错', () => {
    for (const id of ['月对', '日窗口对', '日整段对', '门槛对', '全体对', '方案', '待定', '月列对', '月行对', '手填', '难度']) {
      assert.deepEqual(mentions(errors, id), [], `${id}\n${text}`)
      assert.deepEqual(mentions(warnings, id), [], `${id}\n${warnings.join('\n')}`)
    }
    assert.deepEqual(mentions(errors, '对照错'), [])
    assert.deepEqual(mentions(errors, '未绑定'), [])
    assert.deepEqual(mentions(warnings, '未绑属性'), [])
  })

  test('format 和实体 target 对不上', () => {
    const badFormat = checkBindings(spec, { ...bindings, format: 'nope' }, mappings)
    assert.match(badFormat.errors.join('\n'), /绑定表的 format 必须是 dsa-bindings\/1，现在是「nope」/)
    const badEntity = checkBindings(spec, { ...bindings, entity: '门店' }, mappings)
    assert.match(badEntity.errors.join('\n'), /绑定的实体「门店」在映射里没有 kind 为 entity 的行/)
    const bare = mappings.find(row => row.kind === 'entity')
    const noSql = checkBindings(spec, bindings, mappings.map(row => (row === bare ? { ...row, sql: '  ' } : row)))
    assert.match(noSql.errors.join('\n'), /实体「station」没有 sql，对象要写整段查询/)
  })

  test('参数写成 target 时指出 rule.name', () => {
    const swapped = {
      ...bindings,
      inputs: { ...bindings.inputs, 门槛对: { field: 'p_line' } },
    }
    const result = checkBindings(spec, swapped, mappings)
    assert.match(result.errors.join('\n'), /输入 门槛对 的字段「p_line」在映射里不存在。参数要写 rule.name「线.门槛」，不是 target/)
  })
})

describe('属性可以不绑、试算换月取数（合成数据）', () => {
  let dir
  let ds

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-spec-input-trial-'))
    const db = new DatabaseSync(join(dir, 'w.db'))
    db.exec(`
      create table station (id text, name text, city text);
      insert into station values ('s1', '甲一站', '甲城');

      create table fact_orders (station_id text, dt text, v integer);
      insert into fact_orders values
        ('s1', '2026-02-28', 99),
        ('s1', '2026-03-01', 4),
        ('s1', '2026-03-30', 8),
        ('s1', '2026-03-31', 7),
        ('s1', '2026-04-01', 1),
        ('s1', '2026-04-30', 2),
        ('s1', '2026-05-01', 100),
        ('s1', '2026-05-31', 5);

      create table month_orders (station_id text, ym text, orders integer);
      insert into month_orders values
        ('s1', '2026-02', 1),
        ('s1', '2026-03', 6),
        ('s1', '2026-04', 11),
        ('s1', '2026-05', 50);
    `)
    db.close()
    ds = openDataSource({ id: 'spec-trial', driver: 'sqlite', path: join(dir, 'w.db'), label: '合成' })
  })

  after(async () => {
    if (ds) await ds.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  const trialMappings = [
    { kind: 'entity', target: 'station', sql: 'select id as key, name as name from station where city = {city}' },
    { kind: 'measure', target: 'orders', table: 'fact_orders', value: 'sum(v)', keyColumn: 'station_id', dateColumn: 'dt' },
    { kind: 'measure', target: 'month_orders', table: 'month_orders', value: 'orders', keyColumn: 'station_id', monthColumn: 'ym' },
  ]

  function trialSpec() {
    const spec = specOf({
      cities: ['甲城'],
      attributes: [{ id: '档', type: 'text', default: '"普通"' }],
      measures: [
        { id: '窗口单', grain: 'day', monthly: 'sum', previous: true, window: { from: 'period.day(1)', to: 'period.day(31)' } },
        { id: '月单', grain: 'month', previous: true },
      ],
      nodes: [
        { id: '结果', expr: '档' },
        { id: '合计', expr: '窗口单' },
      ],
    })
    spec.scheme.period = '2026-05'
    spec.scheme.range = { from: '2026-05-01', to: '2026-05-31' }
    return spec
  }

  function trialBindings() {
    return {
      format: 'dsa-bindings/1',
      period: '2026-05',
      city: '甲城',
      source: 'synth',
      entity: 'station',
      attributes: { 档: { column: null, note: '没有这一列' } },
      inputs: {
        窗口单: { field: 'orders' },
        月单: { field: 'month_orders' },
      },
    }
  }

  test('column null 是警告，不写属性，执行器用默认值', async () => {
    const spec = trialSpec()
    const bindings = trialBindings()
    const checked = checkBindings(spec, bindings, trialMappings)
    assert.deepEqual(checked.errors, [])
    assert.ok(checked.warnings.some(line => line.includes('属性 档 没有对应列（column: null）') && line.includes('没有这一列')))
    const built = await buildSpecInput({ ds, mappings: trialMappings, spec, bindings, period: '2026-05', dataPeriod: '2026-04' })
    const object = built.input.objects.find(row => row.id === 's1')
    assert.ok(object)
    assert.equal(Object.hasOwn(object.attributes, '档'), false)
    assert.equal(JSON.stringify(object).includes('档'), false)
    assert.deepEqual(built.report.unbound, [{ id: '档', kind: '属性', note: '没有这一列' }])
    assert.equal(built.report.hits.some(row => row.id === '档'), false)
    const result = runSpec(spec, built.input)
    assert.equal(result.values.s1.结果, '普通')
  })

  test('dataPeriod 用目标月，window 平移并截断月末，上一期再前移一个月', async () => {
    const spec = trialSpec()
    const bindings = trialBindings()
    const mark = ds.log().length
    const built = await buildSpecInput({ ds, mappings: trialMappings, spec, bindings, period: '2026-05', dataPeriod: '2026-04' })
    const logged = ds.log().slice(mark)
    const object = built.input.objects.find(row => row.id === 's1')
    assert.equal(built.report.dataPeriod, '2026-04')
    assert.deepEqual(built.rangeOverride, { from: '2026-04-01', to: '2026-04-30' })
    assert.equal(object.measures.窗口单, 3, '4 月 1 日和 30 日，31 日截成 30 日，5 月的数不进来')
    assert.deepEqual(object.days.map(row => [row.date, row.measures.窗口单]), [
      ['2026-04-01', 1],
      ['2026-04-30', 2],
    ])
    assert.equal(object.previous.measures.窗口单, 19, '平移后再前移到 3 月，period.day(31) 仍是 31 日')
    assert.equal(object.measures.月单, 11)
    assert.equal(object.previous.measures.月单, 6)
    const entity = logged.find(entry => entry.sql.includes('from station'))
    assert.equal(entity.params.period, '2026-04')
    assert.equal(entity.params.from, '2026-04-01')
    assert.equal(entity.params.to, '2026-04-30')
    const orders = logged.filter(entry => entry.sql.includes('fact_orders'))
    const daily = orders.find(entry => entry.sql.includes('as date') && entry.params.from === '2026-04-01')
    assert.equal(daily.params.to, '2026-04-30')
    const previous = orders.find(entry => !entry.sql.includes('as date') && entry.params.from === '2026-03-01')
    assert.equal(previous.params.to, '2026-03-31')
    assert.equal(previous.params.period, '2026-03')
    const months = logged.filter(entry => entry.sql.includes('month_orders')).map(entry => entry.params.period).sort()
    assert.deepEqual(months, ['2026-03', '2026-04'])

    const sameSpec = specOf({
      cities: ['甲城'],
      attributes: [],
      measures: [
        { id: '窗口单', grain: 'day', monthly: 'sum', window: { from: 'period.day(1)', to: 'period.day(2)' } },
        { id: '月单', grain: 'month' },
      ],
    })
    sameSpec.scheme.period = '2026-05'
    sameSpec.scheme.range = { from: '2026-05-01', to: '2026-05-31' }
    const same = await buildSpecInput({
      ds,
      mappings: trialMappings,
      spec: sameSpec,
      bindings: {
        format: 'dsa-bindings/1',
        period: '2026-05',
        city: '甲城',
        source: 'synth',
        entity: 'station',
        attributes: {},
        inputs: { 窗口单: { field: 'orders' }, 月单: { field: 'month_orders' } },
      },
      period: '2026-05',
      dataPeriod: '2026-05',
    })
    assert.equal(same.report.dataPeriod, '2026-05')
    assert.equal(Object.hasOwn(same, 'rangeOverride'), false)
    assert.equal(same.input.objects[0].measures.月单, 50, 'dataPeriod 与 scheme.period 相同时仍读本月')
    assert.equal(same.input.objects[0].measures.窗口单, 100, '不平移时窗口仍落在 5 月')

    const omittedSpec = specOf({
      cities: ['甲城'],
      attributes: [],
      measures: [{ id: '月单', grain: 'month' }],
    })
    omittedSpec.scheme.period = '2026-05'
    omittedSpec.scheme.range = { from: '2026-05-01', to: '2026-05-31' }
    const omitted = await buildSpecInput({
      ds,
      mappings: trialMappings,
      spec: omittedSpec,
      bindings: {
        format: 'dsa-bindings/1',
        period: '2026-05',
        city: '甲城',
        source: 'synth',
        entity: 'station',
        attributes: {},
        inputs: { 月单: { field: 'month_orders' } },
      },
      period: '2026-05',
    })
    assert.equal(omitted.report.dataPeriod, '2026-05')
    assert.equal(Object.hasOwn(omitted, 'rangeOverride'), false)
    assert.equal(omitted.input.objects[0].measures.月单, 50, '省略 dataPeriod 时仍读 period')
  })
})
