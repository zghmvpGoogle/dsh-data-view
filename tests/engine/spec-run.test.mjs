// Synthetic specs only. Node executor for dsa-assessment/1 (docs/assessment-spec.md sections 5, 6, 11).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { runSpec } from '../../engine/src/spec/run.ts'

function meta(source = ['b1'], decisions) {
  return {
    source,
    confidence: 1,
    status: 'confirmed',
    ...(decisions ? { decisions } : {}),
  }
}

function build({ range, entity, measures, params, facts, scales, nodes }) {
  return {
    format: 'dsa-assessment/1',
    scheme: {
      versionId: 'spec-v',
      label: 't',
      title: 't',
      city: '测试',
      period: '2026-11',
      range: range ?? { from: '2026-11-01', to: '2026-11-30' },
      scope: { entity: '站', values: [] },
      source: { tree: 't', sha256: '0' },
    },
    outline: { items: [], exceptions: [], total: { method: '合计', source: ['b1'] } },
    sourceBlocks: [],
    entity: { id: '站', name: '站', attributes: [], meta: meta(), ...entity },
    inputs: {
      measures: (measures ?? []).map((m) => ({ name: m.id, unit: '', definition: '', meta: meta(), ...m })),
      params: (params ?? []).map((p) => ({ name: p.id, meta: meta(), ...p })),
      facts: (facts ?? []).map((f) => ({ meta: meta(), ...f })),
    },
    scales: scales ?? [],
    nodes: (nodes ?? []).map((n) => ({ name: n.id, over: 'entity', meta: meta(), ...n })),
    roles: { total: '总', items: [] },
    validationIssues: [],
    testCases: [],
    notInvolved: [],
    changeLog: [],
  }
}

function run(spec, input = {}) {
  return runSpec(build(spec), { versionId: 'run-1', objects: [], ...input })
}

function obj(id, extra = {}) {
  return { id, attributes: {}, measures: {}, ...extra }
}

function at(result, id) {
  const found = result.traces.find((row) => row.id === id)
  assert.ok(found, `没有计算过程 ${id}`)
  return found
}

function cents(yuan) {
  return Math.round(yuan * 100 + 1e-6)
}

describe('依赖顺序和环', () => {
  test('按依赖先算完全部对象，再算下一个节点', () => {
    const result = run({
      nodes: [
        { id: '总分', expr: '基础 * 系数' },
        { id: '系数', over: 'all', expr: '2' },
        { id: '基础', expr: '3' },
      ],
    }, {
      versionId: 'run-9',
      objects: [obj('s1'), obj('s2')],
    })
    assert.equal(result.versionId, 'run-9')
    assert.deepEqual(result.traces.map((row) => row.id), ['s1/基础', 's2/基础', '*/系数', 's1/总分', 's2/总分'])
    assert.equal(result.values.s1.基础, 3)
    assert.equal(result.values.s2.基础, 3)
    assert.equal(result.all.系数, 2)
    assert.equal(result.values.s1.系数, undefined)
    assert.equal(result.values.s1.总分, 6)
    assert.equal(result.values.s2.总分, 6)
    assert.equal(result.excluded.length, 0)
  })

  test('环抛出中文并列出环上的节点', () => {
    const cycle = (nodes) => run({ nodes }, { objects: [obj('s1')] })
    assert.throws(() => cycle([
      { id: '甲', expr: '乙' },
      { id: '乙', expr: '甲' },
    ]), (err) => {
      assert.equal(err.message, '节点存在循环依赖：甲 → 乙 → 甲')
      return true
    })
    assert.throws(() => cycle([{ id: '甲', expr: '甲 + 1' }]), /节点存在循环依赖：甲 → 甲/)
    assert.throws(() => cycle([
      { id: '甲', expr: '乙' },
      { id: '乙', expr: '丙' },
      { id: '丙', expr: '甲' },
    ]), /节点存在循环依赖：甲 → 乙 → 丙 → 甲/)
    assert.throws(() => cycle([{ id: '甲', expr: '1 +' }]), /节点「甲」的表达式不能解析/)
  })

  test('prev(自身) 不是对本期节点的依赖', () => {
    const result = run({
      nodes: [
        { id: '得分', expr: 'prev(得分) + 增量' },
        { id: '增量', expr: '1' },
      ],
    }, {
      objects: [obj('s1', { previous: { nodes: { 得分: 80 } } })],
    })
    assert.equal(result.values.s1.增量, 1)
    assert.equal(result.values.s1.得分, 81)
  })

  test('引用算不出的节点时沿用原来的原因，不做四舍五入', () => {
    const result = run({
      measures: [{ id: '甲', grain: 'month' }],
      nodes: [
        { id: '乙', expr: '甲 + 1' },
        { id: '商', expr: '1 / 3' },
        { id: '稳', expr: 'if(false, sum_days(不存在), 1)' },
      ],
    }, { objects: [obj('s1')] })
    assert.deepEqual(at(result, 's1/乙').missing, { kind: 'missing-measure', detail: '缺度量 甲' })
    assert.equal(result.values.s1.商, 1 / 3)
    assert.equal(result.values.s1.稳, 1)
  })
})

describe('参数、事实、属性', () => {
  test('对象参数优先于全体参数，全体参数优先于方案值，映射按属性取值', () => {
    const result = run({
      entity: {
        attributes: [
          { id: '难度', default: '"B"' },
          { id: '坏默认', default: '不存在的名字' },
        ],
      },
      params: [
        { id: '方案', origin: 'scheme', value: 10 },
        { id: '下发', origin: 'issued' },
        { id: '待定', origin: 'pending' },
        { id: '另发', origin: 'issued' },
        { id: '难度线', origin: 'scheme', value: { by: '难度', map: { A: 100, B: 80 } } },
      ],
      facts: [{ id: '名单', grain: 'month', type: 'boolean', origin: 'data' }],
      nodes: [
        { id: '合计', expr: '方案 + 下发 + 难度线' },
        { id: '待定值', expr: '待定' },
        { id: '另发值', expr: '另发' },
        { id: '兜底', expr: 'coalesce(待定, 0)' },
        { id: '名单值', expr: '名单' },
      ],
    }, {
      params: { 方案: 1, 下发: 3 },
      facts: { 名单: false },
      objects: [
        obj('a', { attributes: { 难度: 'A', 坏默认: '已给' }, params: { 方案: 2, 下发: 5, 待定: 7 }, facts: { 名单: true } }),
        obj('b', { attributes: { 难度: 'B' } }),
        obj('c', { attributes: { 难度: 'C' } }),
        obj('d'),
      ],
    })
    assert.equal(result.values.a.合计, 107)
    assert.equal(result.values.b.合计, 84)
    assert.equal(result.values.a.待定值, 7)
    assert.deepEqual(at(result, 'b/待定值').missing, { kind: 'pending-param', detail: '参数 待定 待通知' })
    assert.equal(result.values.b.兜底, 0)
    assert.equal(at(result, 'b/兜底').missing, null)
    assert.deepEqual(at(result, 'a/另发值').missing, { kind: 'missing-param', detail: '缺参数 另发' })
    assert.deepEqual(at(result, 'c/合计').missing, { kind: 'missing-param', detail: '参数 难度线 的映射里没有「C」' })
    assert.equal(result.values.d.合计, 84)
    assert.equal(result.values.a.名单值, true)
    assert.equal(result.values.b.名单值, false)
    const line = at(result, 'b/合计').inputs.find((item) => item.name === '难度线')
    assert.deepEqual(line, { name: '难度线', value: 80, from: 'param/难度线' })
  })

  test('缺事实，以及属性没给时才求默认值', () => {
    const result = run({
      entity: { attributes: [{ id: '难度', default: '"B"' }] },
      facts: [{ id: '标记', grain: 'all', type: 'text', origin: 'manual' }],
      nodes: [
        { id: '难度值', expr: '难度' },
        { id: '标记值', expr: '标记' },
      ],
    }, {
      facts: { 标记: '全体' },
      objects: [
        obj('a', { attributes: { 难度: 'A' }, facts: { 标记: '本站' } }),
        obj('b'),
      ],
    })
    assert.equal(result.values.a.难度值, 'A')
    assert.equal(result.values.b.难度值, 'B')
    assert.deepEqual(at(result, 'b/难度值').inputs, [{ name: '难度', value: 'B', from: 'attr/难度' }])
    assert.equal(result.values.a.标记值, '本站')
    assert.equal(result.values.b.标记值, '全体')
    const lone = run({
      facts: [{ id: '标记', grain: 'month', type: 'text', origin: 'data' }],
      nodes: [{ id: '标记值', expr: '标记' }],
    }, { objects: [obj('a')] })
    assert.deepEqual(at(lone, 'a/标记值').missing, { kind: 'missing-fact', detail: '缺事实 标记' })
  })

  test('期间起止和天数', () => {
    const result = run({
      nodes: [
        { id: '起', expr: 'period.start' },
        { id: '止', expr: 'period.end' },
        { id: '天', expr: 'period.days' },
      ],
    }, { objects: [obj('a')] })
    assert.equal(result.values.a.起, '2026-11-01')
    assert.equal(result.values.a.止, '2026-11-30')
    assert.equal(result.values.a.天, 30)
  })
})

describe('纳入', () => {
  test('条件为假或算不出都排除，被排除的对象不进组', () => {
    const result = run({
      entity: {
        include: '试点 = "是"',
        excludeReason: '不在试点',
        attributes: [{ id: '试点' }],
      },
      nodes: [
        { id: '日', over: 'day', expr: '1' },
        { id: '分', expr: '1' },
        { id: '人数', expr: 'group_count()' },
      ],
    }, {
      objects: [
        obj('a', { attributes: { 试点: '是' }, days: [{ date: '2026-11-02', measures: {} }, { date: '2026-11-01', measures: {} }] }),
        obj('b', { attributes: { 试点: '否' }, days: [{ date: '2026-11-01', measures: {} }] }),
        obj('c'),
        obj('d', { attributes: { 试点: '是' } }),
      ],
    })
    assert.deepEqual(result.excluded, [
      { id: 'b', reason: '不在试点' },
      { id: 'c', reason: '纳入条件算不出：缺属性 试点' },
    ])
    assert.equal(result.values.a.分, 1)
    assert.equal(result.values.a.人数, 2)
    assert.equal(result.values.d.人数, 2)
    assert.equal(result.values.a['日@2026-11-01'], 1)
    assert.equal(result.values.b.分, null)
    assert.equal(result.values.b['日@2026-11-01'], null)
    assert.deepEqual(at(result, 'b/分').missing, { kind: 'excluded', detail: '不在试点' })
    assert.deepEqual(at(result, 'b/分').inputs, [])
    assert.equal(at(result, 'b/日@2026-11-01').date, '2026-11-01')
    assert.deepEqual(at(result, 'c/分').missing, { kind: 'excluded', detail: '纳入条件算不出：缺属性 试点' })
    assert.deepEqual(result.traces.filter((row) => row.node === '日').map((row) => row.id), ['a/日@2026-11-01', 'a/日@2026-11-02', 'b/日@2026-11-01'])
  })

  test('纳入条件不是布尔值也排除', () => {
    const result = run({
      entity: { include: '1', excludeReason: '不会用到' },
      nodes: [{ id: '分', expr: '1' }],
    }, { objects: [obj('a')] })
    assert.deepEqual(result.excluded, [{ id: 'a', reason: '纳入条件不是布尔值' }])
  })
})

describe('逐日', () => {
  test('五个函数、当天的值和日期', () => {
    const result = run({
      measures: [{ id: '单量', grain: 'day' }],
      nodes: [
        { id: '直接', expr: '日分' },
        { id: '合计', expr: 'sum_days(日分)' },
        { id: '天数', expr: 'count_days()' },
        { id: '超标天', expr: 'count_days(日分 > 2)' },
        { id: '均', expr: 'avg_days(日分)' },
        { id: '高天均', expr: 'avg_days(日分, 单量 > 2)' },
        { id: '低', expr: 'min_days(日分)' },
        { id: '高', expr: 'max_days(日分)' },
        { id: '无和', expr: 'sum_days(日分, 单量 > 10)' },
        { id: '无均', expr: 'avg_days(日分, 单量 > 10)' },
        { id: '日分', over: 'day', expr: '单量 * 2' },
        { id: '日累', over: 'day', expr: '日分 + 1' },
        { id: '间隔', over: 'day', expr: 'days_between(date, period.end)' },
      ],
    }, {
      objects: [obj('a', {
        days: [
          { date: '2026-11-03', measures: { 单量: 3 } },
          { date: '2026-11-01', measures: { 单量: 1 } },
          { date: '2026-11-02', measures: { 单量: 2 } },
        ],
      })],
    })
    assert.equal(result.values.a['日分@2026-11-01'], 2)
    assert.equal(result.values.a['日分@2026-11-02'], 4)
    assert.equal(result.values.a['日分@2026-11-03'], 6)
    assert.equal(result.values.a['日累@2026-11-01'], 3)
    assert.equal(result.values.a['间隔@2026-11-01'], 29)
    assert.equal(result.values.a['间隔@2026-11-30'], undefined)
    assert.equal(result.values.a.合计, 12)
    assert.equal(result.values.a.天数, 3)
    assert.equal(result.values.a.超标天, 2)
    assert.equal(result.values.a.均, 4)
    assert.equal(result.values.a.高天均, 6)
    assert.equal(result.values.a.低, 2)
    assert.equal(result.values.a.高, 6)
    assert.equal(result.values.a.无和, 0)
    assert.deepEqual(at(result, 'a/无均').missing, { kind: 'error', detail: '没有满足条件的天' })
    assert.deepEqual(at(result, 'a/无和').inputs, [{ name: 'sum_days#1', value: 0, from: 'days:0' }])
    assert.deepEqual(at(result, 'a/合计').inputs, [{ name: 'sum_days#1', value: 12, from: 'days:3' }])
    assert.deepEqual(at(result, 'a/日累@2026-11-02').inputs, [{ name: '日分', value: 4, from: 'a/日分@2026-11-02' }])
    assert.deepEqual(at(result, 'a/直接').missing, { kind: 'error', detail: '「日分」是逐日节点' })
    assert.deepEqual(
      result.traces.filter((row) => row.node === '日分').map((row) => row.id),
      ['a/日分@2026-11-01', 'a/日分@2026-11-02', 'a/日分@2026-11-03'],
    )
  })

  test('参加的某天算不出则沿用该原因，known 可以把它留在外面', () => {
    const result = run({
      measures: [{ id: '单量', grain: 'day' }],
      nodes: [
        { id: '和', expr: 'sum_days(单量)' },
        { id: '已知和', expr: 'sum_days(单量, known(单量))' },
        { id: '低', expr: 'min_days(单量, known(单量))' },
        { id: '高', expr: 'max_days(单量, 单量 > 0)' },
      ],
    }, {
      objects: [obj('a', {
        days: [
          { date: '2026-11-01', measures: { 单量: 1 } },
          { date: '2026-11-02', measures: { 单量: null } },
          { date: '2026-11-03', measures: { 单量: 3 } },
        ],
      })],
    })
    assert.deepEqual(at(result, 'a/和').missing, { kind: 'missing-measure', detail: '缺度量 单量' })
    assert.equal(result.values.a.已知和, 4)
    assert.equal(result.values.a.低, 1)
    assert.deepEqual(at(result, 'a/高').missing, { kind: 'missing-measure', detail: '缺度量 单量' })
  })

  test('逐日函数只能写在对象节点里', () => {
    const spec = {
      measures: [{ id: '单量', grain: 'day' }],
      nodes: [{ id: '日', over: 'day', expr: 'sum_days(单量)' }],
    }
    assert.throws(() => run(spec, { objects: [obj('a', { days: [{ date: '2026-11-01', measures: { 单量: 1 } }] })] }), /函数 sum_days 只能在对象节点里用/)
    assert.throws(() => run({ nodes: [{ id: '包', over: 'all', expr: 'group_sum(1)' }] }), /函数 group_sum 只能在对象节点里用/)
    assert.throws(() => run({ nodes: [{ id: '上', over: 'all', expr: 'prev(得分)' }] }), /函数 prev 只能在对象节点里用/)
  })
})

describe('月汇总和窗口', () => {
  test('窗口只影响月值，逐日函数仍看对象的全部天', () => {
    const measures = [
      { id: '和', grain: 'day', monthly: 'sum' },
      { id: '均', grain: 'day', monthly: 'avg' },
      { id: '末', grain: 'day', monthly: 'last' },
      { id: '无', grain: 'day', monthly: 'none' },
      { id: '给', grain: 'day', monthly: 'sum' },
      { id: '坏', grain: 'day' },
      { id: '窗', grain: 'day', monthly: 'sum', window: { from: 'period.day(2)', to: 'period.day(3)' } },
      { id: '月量', grain: 'month' },
    ]
    const days = [
      { date: '2026-11-01', measures: { 和: 2, 均: 2, 末: 2, 无: 2, 坏: null, 窗: 9 } },
      { date: '2026-11-02', measures: { 和: 4, 均: 4, 末: 4, 无: 4, 坏: 4, 窗: 4 } },
      { date: '2026-11-03', measures: { 和: 6, 均: 6, 末: 6, 无: 6, 坏: 6, 窗: 6 } },
      { date: '2026-11-04', measures: { 和: 8, 均: 8, 末: 8, 无: 8, 坏: 8, 窗: 100 } },
    ]
    const result = run({
      measures,
      nodes: [
        { id: '和值', expr: '和' },
        { id: '均值', expr: '均' },
        { id: '末值', expr: '末' },
        { id: '无值', expr: '无' },
        { id: '给值', expr: '给' },
        { id: '坏值', expr: '坏' },
        { id: '月值', expr: '月量' },
        { id: '月窗', expr: '窗' },
        { id: '逐日', expr: 'sum_days(窗)' },
      ],
    }, { objects: [obj('a', { measures: { 给: 42, 月量: 3 }, days })] })
    assert.equal(result.values.a.和值, 20)
    assert.equal(result.values.a.均值, 5)
    assert.equal(result.values.a.末值, 8)
    assert.deepEqual(at(result, 'a/无值').missing, { kind: 'missing-measure', detail: '缺度量 无' })
    assert.equal(result.values.a.给值, 42)
    assert.equal(result.values.a.月值, 3)
    assert.deepEqual(at(result, 'a/坏值').missing, { kind: 'missing-measure', detail: '缺度量 坏' })
    assert.equal(result.values.a.月窗, 10)
    assert.equal(result.values.a.逐日, 119)
  })

  test('窗口界限 period.start / period.end / period.day / prev_month.day，界外的空值不影响', () => {
    const result = run({
      measures: [
        { id: '跨', grain: 'day', monthly: 'sum', window: { from: 'prev_month.day(31)', to: 'period.start' } },
        { id: '全', grain: 'day', monthly: 'sum', window: { from: 'period.start', to: 'period.end' } },
      ],
      nodes: [
        { id: '跨值', expr: '跨' },
        { id: '全值', expr: '全' },
      ],
    }, {
      objects: [obj('a', {
        days: [
          { date: '2026-10-31', measures: { 跨: 5, 全: null } },
          { date: '2026-11-01', measures: { 跨: 7, 全: 7 } },
          { date: '2026-11-02', measures: { 跨: null, 全: 100 } },
        ],
      })],
    })
    assert.equal(result.values.a.跨值, 12)
    assert.equal(result.values.a.全值, 107)
  })

  test('窗口日期在当月不存在就抛错', () => {
    assert.throws(() => run({
      measures: [{ id: '窗', grain: 'day', window: { from: 'period.day(31)', to: 'period.end' } }],
      nodes: [{ id: '值', expr: '窗' }],
    }, { objects: [obj('a', { days: [{ date: '2026-11-01', measures: { 窗: 1 } }] })] }), /窗口界限「period\.day\(31\)」在这个月不存在/)
  })
})

describe('组内', () => {
  const groupSpec = {
    entity: { attributes: [{ id: '区域' }] },
    measures: [
      { id: '量', grain: 'month' },
      { id: '原始分', grain: 'month' },
    ],
    facts: [{ id: '入围', grain: 'month', type: 'boolean', origin: 'data' }],
    nodes: [
      { id: '组和', expr: 'group_sum(加倍, 区域)' },
      { id: '加倍', expr: '量 * 2' },
      { id: '得分', expr: '原始分' },
      { id: '总量', expr: 'group_sum(量)' },
      { id: '区量', expr: 'group_sum(量, 区域, 入围)' },
      { id: '人数', expr: 'group_count()' },
      { id: '入围数', expr: 'group_count(入围, 区域)' },
      { id: '按区', expr: 'group_count(true, 区域)' },
      { id: '均分', expr: 'group_avg(得分, 区域)' },
      { id: '最低', expr: 'group_min(得分, 区域)' },
      { id: '最高', expr: 'group_max(得分, 区域)' },
      { id: '达标量', expr: 'group_sum(量, 区域, 得分 >= 20)' },
      { id: '空和', expr: 'group_sum(量, 区域, false)' },
      { id: '空均', expr: 'group_avg(得分, 区域, false)' },
      { id: '空数', expr: 'group_count(false)' },
    ],
  }
  const objects = [
    obj('a', { attributes: { 区域: '华南' }, measures: { 量: 5, 原始分: 10 }, facts: { 入围: true } }),
    obj('b', { attributes: { 区域: '华南' }, measures: { 量: 7, 原始分: 20 }, facts: { 入围: true } }),
    obj('c', { attributes: { 区域: '华南' }, measures: { 量: 9, 原始分: 30 }, facts: { 入围: false } }),
    obj('d', { attributes: { 区域: '华北' }, measures: { 量: 4, 原始分: 8 }, facts: { 入围: true } }),
  ]

  test('五个组内函数，by 和 where 都按成员自己的值', () => {
    const result = run(groupSpec, { objects })
    assert.equal(result.values.a.加倍, 10)
    assert.equal(result.values.b.加倍, 14)
    assert.equal(result.values.c.加倍, 18)
    assert.equal(result.values.d.加倍, 8)
    for (const id of ['a', 'b', 'c']) assert.equal(result.values[id].组和, 42)
    assert.equal(result.values.d.组和, 8)
    for (const id of ['a', 'b', 'c', 'd']) assert.equal(result.values[id].总量, 25)
    for (const id of ['a', 'b', 'c']) assert.equal(result.values[id].区量, 12)
    assert.equal(result.values.d.区量, 4)
    for (const id of ['a', 'b', 'c', 'd']) assert.equal(result.values[id].人数, 4)
    for (const id of ['a', 'b', 'c']) assert.equal(result.values[id].入围数, 2)
    assert.equal(result.values.d.入围数, 1)
    for (const id of ['a', 'b', 'c']) assert.equal(result.values[id].按区, 3)
    assert.equal(result.values.d.按区, 1)
    for (const id of ['a', 'b', 'c']) {
      assert.equal(result.values[id].均分, 20)
      assert.equal(result.values[id].最低, 10)
      assert.equal(result.values[id].最高, 30)
      assert.equal(result.values[id].达标量, 16)
      assert.equal(result.values[id].空和, 0)
      assert.equal(result.values[id].空数, 0)
    }
    assert.equal(result.values.d.均分, 8)
    assert.equal(result.values.d.最低, 8)
    assert.equal(result.values.d.最高, 8)
    assert.equal(result.values.d.达标量, 0)
    assert.deepEqual(at(result, 'a/空均').missing, { kind: 'error', detail: '没有满足条件的对象' })
    assert.deepEqual(at(result, 'a/组和').inputs.at(-1), { name: 'group_sum#1', value: 42, from: 'group:区域=华南:3' })
    assert.equal(at(result, 'a/组和').inputs[0].name, '加倍')
    assert.equal(at(result, 'a/组和').inputs[0].from, 'a/加倍')
  })

  test('成员的值算不出则整组算不出，known 可以剔除', () => {
    const result = run({
      entity: { attributes: [{ id: '区域' }, { id: '编号' }] },
      measures: [{ id: '量', grain: 'month' }, { id: '甲', grain: 'month' }, { id: '乙', grain: 'month' }],
      nodes: [
        { id: '和', expr: 'group_sum(量, 区域)' },
        { id: '已知和', expr: 'group_sum(量, 区域, known(量))' },
        { id: '先错', expr: 'group_sum(if(编号 = "a", 不存在a, 不存在b), 区域)' },
      ],
    }, {
      objects: [
        obj('a', { attributes: { 区域: '华南', 编号: 'a' }, measures: { 量: 5, 甲: 1 } }),
        obj('b', { attributes: { 区域: '华南', 编号: 'b' }, measures: { 量: null, 乙: 1 } }),
        obj('c', { attributes: { 区域: '华南', 编号: 'c' }, measures: { 量: 7 } }),
        obj('d', { attributes: { 区域: '华北', 编号: 'd' }, measures: { 量: 4 } }),
      ],
    })
    assert.deepEqual(at(result, 'a/和').missing, { kind: 'missing-measure', detail: '缺度量 量' })
    assert.deepEqual(at(result, 'c/和').missing, { kind: 'missing-measure', detail: '缺度量 量' })
    assert.equal(result.values.d.和, 4)
    assert.equal(result.values.a.已知和, 12)
    assert.equal(result.values.b.已知和, 12)
    assert.equal(result.values.c.已知和, 12)
    assert.deepEqual(at(result, 'a/先错').missing, { kind: 'error', detail: '取不到「不存在a」' })
    assert.deepEqual(at(result, 'b/先错').missing, { kind: 'error', detail: '取不到「不存在a」' })
  })
})

describe('排名、累计、名次比例、分摊', () => {
  test('并列按对象编号字符串升序，名次不共享', () => {
    const result = run({
      entity: { attributes: [{ id: '区域' }] },
      measures: [{ id: '分', grain: 'month' }, { id: '量', grain: 'month' }],
      nodes: [
        { id: '降', expr: 'rank(分, "desc")' },
        { id: '升', expr: 'rank(分, "asc")' },
        { id: '区分', expr: 'rank(分, "desc", 区域)' },
        { id: '前', expr: 'cum_before(量, 分, "desc")' },
        { id: '前升', expr: 'cum_before(量, 分, "asc")' },
        { id: '比例', expr: 'share_rank(分, "desc")' },
        { id: '比例升', expr: 'share_rank(分, "asc", 区域)' },
        { id: '入围名次', expr: 'rank(分, "desc", null, 分 >= 5)' },
      ],
    }, {
      objects: [
        obj('s1', { attributes: { 区域: '华南' }, measures: { 分: 1, 量: 10 } }),
        obj('s10', { attributes: { 区域: '华南' }, measures: { 分: 5, 量: 20 } }),
        obj('s2', { attributes: { 区域: '华南' }, measures: { 分: 5, 量: 40 } }),
        obj('s3', { attributes: { 区域: '华南' }, measures: { 分: 9, 量: 80 } }),
        obj('h', { attributes: { 区域: '华北' }, measures: { 分: 100, 量: 1 } }),
      ],
    })
    // 分：h 100、s3 9、s10 与 s2 都是 5（编号 s10 < s2）、s1 1。desc 最大为 1。
    assert.deepEqual(pick(result, '降'), { h: 1, s3: 2, s10: 3, s2: 4, s1: 5 })
    assert.deepEqual(pick(result, '升'), { s1: 1, s10: 2, s2: 3, s3: 4, h: 5 })
    assert.deepEqual(pick(result, '区分'), { s3: 1, s10: 2, s2: 3, s1: 4, h: 1 })
    assert.deepEqual(pick(result, '前'), { h: 0, s3: 1, s10: 81, s2: 101, s1: 141 })
    assert.deepEqual(pick(result, '前升'), { s1: 0, s10: 10, s2: 30, s3: 70, h: 150 })
    assert.deepEqual(pick(result, '比例'), { h: 0, s3: 0.2, s10: 0.4, s2: 0.6, s1: 0.8 })
    assert.equal(result.values.s1.比例升, 0)
    assert.equal(result.values.s10.比例升, 0.25)
    assert.equal(result.values.s3.比例升, 0.75)
    assert.equal(result.values.h.比例升, 0)
    assert.deepEqual(pick(result, '入围名次'), { h: 1, s3: 2, s10: 3, s2: 4, s1: null })
    assert.deepEqual(at(result, 's1/入围名次').missing, { kind: 'error', detail: '不在范围内' })
    assert.equal(at(result, 's1/入围名次').inputs.at(-1).from, 'group:*:4')
    assert.equal(at(result, 's3/区分').inputs.at(-1).from, 'group:区域=华南:4')
  })

  test('分摊到分，平分 100 元的尾差给编号较小的对象', () => {
    const result = run({
      entity: { attributes: [{ id: '区域' }] },
      params: [{ id: '本金', origin: 'issued' }],
      facts: [{ id: '参加', grain: 'month', type: 'boolean', origin: 'data' }],
      nodes: [
        { id: '奖金', expr: 'apportion(100, 1)' },
        { id: '不一致', expr: 'apportion(本金, 1)' },
        { id: '零权', expr: 'apportion(100, 0)' },
        { id: '部分', expr: 'apportion(100, 1, 区域, 参加)' },
      ],
    }, {
      objects: [
        obj('a', { attributes: { 区域: '华南' }, params: { 本金: 100 }, facts: { 参加: true } }),
        obj('b', { attributes: { 区域: '华南' }, params: { 本金: 50 }, facts: { 参加: true } }),
        obj('c', { attributes: { 区域: '华南' }, params: { 本金: 100 }, facts: { 参加: false } }),
      ],
    })
    assert.deepEqual([cents(result.values.a.奖金), cents(result.values.b.奖金), cents(result.values.c.奖金)], [3334, 3333, 3333])
    assert.equal(cents(result.values.a.奖金) + cents(result.values.b.奖金) + cents(result.values.c.奖金), 10000)
    assert.deepEqual(at(result, 'a/不一致').missing, { kind: 'error', detail: '分摊的总额不一致' })
    assert.deepEqual(at(result, 'a/零权').missing, { kind: 'divide-by-zero', detail: '分母为 0' })
    assert.deepEqual([cents(result.values.a.部分), cents(result.values.b.部分)], [5000, 5000])
    assert.deepEqual(at(result, 'c/部分').missing, { kind: 'error', detail: '不在范围内' })
  })
})

describe('等级', () => {
  test('四个函数，负向降级，越界停在两端', () => {
    const result = run({
      scales: [{ id: '等级', values: ['优秀', '良好', '合格', '极差'] }],
      nodes: [
        { id: '当前', expr: '"合格"' },
        { id: '升', expr: 'shift("良好", 1, 等级)' },
        { id: '降', expr: 'shift("良好", -1, 等级)' },
        { id: '再降', expr: 'shift(当前, -1, 等级)' },
        { id: '降停', expr: 'shift("极差", -3, 等级)' },
        { id: '升停', expr: 'shift("优秀", 5, 等级)' },
        { id: '序号', expr: 'index("合格", 等级)' },
        { id: '最好序号', expr: 'index("优秀", 等级)' },
        { id: '最差', expr: 'worst(等级)' },
        { id: '最好', expr: 'best(等级)' },
        { id: '没有', expr: 'shift("未知", -1, 等级)' },
      ],
    }, { objects: [obj('a')] })
    assert.equal(result.values.a.升, '优秀')
    assert.equal(result.values.a.降, '合格')
    assert.equal(result.values.a.再降, '极差')
    assert.equal(result.values.a.降停, '极差')
    assert.equal(result.values.a.升停, '优秀')
    assert.equal(result.values.a.序号, 2)
    assert.equal(result.values.a.最好序号, 0)
    assert.equal(result.values.a.最差, '极差')
    assert.equal(result.values.a.最好, '优秀')
    assert.deepEqual(at(result, 'a/没有').missing, { kind: 'error', detail: '「未知」不在等级「等级」里' })
    assert.deepEqual(at(result, 'a/降').inputs, [{ name: 'shift#1', value: '合格', from: 'scale:等级' }])
  })
})

describe('上期', () => {
  test('度量读 previous.measures，节点读 previous.nodes，没有就缺上期', () => {
    const result = run({
      measures: [{ id: '准时率', grain: 'month', previous: true }, { id: '零点', grain: 'month', previous: true }],
      nodes: [
        { id: '上期准时', expr: 'prev(准时率)' },
        { id: '上期得分', expr: 'prev(得分)' },
        { id: '上期零', expr: 'prev(零点)' },
        { id: '上期无', expr: 'prev(没有)' },
        { id: '得分', expr: '1' },
      ],
    }, {
      objects: [obj('s1', { previous: { measures: { 准时率: 0.9, 零点: 0 }, nodes: { 得分: 80 } } })],
    })
    assert.equal(result.values.s1.上期准时, 0.9)
    assert.equal(result.values.s1.上期得分, 80)
    assert.equal(result.values.s1.上期零, 0)
    assert.deepEqual(at(result, 's1/上期无').missing, { kind: 'missing-measure', detail: '缺上期 没有' })
    assert.deepEqual(at(result, 's1/上期准时').inputs, [{ name: 'prev#1', value: 0.9, from: 'prev:准时率' }])
  })
})

describe('计算过程', () => {
  test('对象、逐日和全体的 id，以及 inputs 的 from', () => {
    const result = run({
      entity: { attributes: [{ id: '区域' }] },
      measures: [{ id: '准时率', grain: 'month' }, { id: '单量', grain: 'day' }],
      params: [{ id: '线', origin: 'scheme', value: 1 }],
      nodes: [
        {
          id: '得分',
          name: '配送准时率得分',
          expr: 'interp(准时率, [0 -> 0, 线 -> 100])',
          meta: meta(['b22'], ['dec-1']),
        },
        { id: '名次', expr: 'rank(得分, "desc", 区域)' },
        { id: '再排', expr: 'rank(得分, "asc", 区域) + rank(单量, "desc")' },
        { id: '天数', expr: 'count_days(日分 > 0)' },
        { id: '日分', over: 'day', expr: '单量' },
        { id: '系数', over: 'all', expr: '线' },
        { id: '用', expr: '系数 + 得分' },
      ],
    }, {
      objects: [
        obj('a', { attributes: { 区域: '华南' }, measures: { 准时率: 0.5 }, days: [{ date: '2026-11-01', measures: { 单量: 1 } }, { date: '2026-11-02', measures: { 单量: 2 } }] }),
        obj('b', { attributes: { 区域: '华南' }, measures: { 准时率: 1 }, days: [{ date: '2026-11-01', measures: { 单量: 4 } }] }),
      ],
    })
    const score = at(result, 'a/得分')
    assert.equal(score.node, '得分')
    assert.equal(score.name, '配送准时率得分')
    assert.equal(score.entity, 'a')
    assert.equal(score.date, null)
    assert.equal(score.expr, 'interp(准时率, [0 -> 0, 线 -> 100])')
    assert.deepEqual(score.inputs, [
      { name: '准时率', value: 0.5, from: 'a/准时率' },
      { name: '线', value: 1, from: 'param/线' },
    ])
    assert.equal(score.value, 50)
    assert.equal(score.missing, null)
    assert.deepEqual(score.source, ['b22'])
    assert.deepEqual(score.decisions, ['dec-1'])
    assert.equal(result.values.b.得分, 100)

    const rank = at(result, 'a/名次')
    assert.equal(rank.value, 2)
    assert.deepEqual(rank.inputs, [
      { name: '得分', value: 50, from: 'a/得分' },
      { name: 'rank#1', value: 2, from: 'group:区域=华南:2' },
    ])
    assert.equal(at(result, 'b/名次').value, 1)

    const again = at(result, 'a/再排')
    assert.deepEqual(again.inputs.map((item) => item.name), ['得分', 'rank#1', '单量', 'rank#2'])
    assert.equal(again.inputs[1].from, 'group:区域=华南:2')
    // 单量 is a day measure; the entity read is the month sum 1+2.
    assert.deepEqual(again.inputs[2], { name: '单量', value: 3, from: 'a/单量' })

    const day = at(result, 'a/日分@2026-11-01')
    assert.equal(day.entity, 'a')
    assert.equal(day.date, '2026-11-01')
    assert.deepEqual(day.inputs, [{ name: '单量', value: 1, from: 'a/单量' }])
    assert.equal(at(result, 'a/天数').value, 2)
    assert.deepEqual(at(result, 'a/天数').inputs, [{ name: 'count_days#1', value: 2, from: 'days:2' }])

    const all = at(result, '*/系数')
    assert.equal(all.entity, '*')
    assert.equal(all.date, null)
    assert.deepEqual(all.inputs, [{ name: '线', value: 1, from: 'param/线' }])
    assert.equal(all.value, 1)
    assert.deepEqual(at(result, 'a/用').inputs, [
      { name: '系数', value: 1, from: '*/系数' },
      { name: '得分', value: 50, from: 'a/得分' },
    ])
    assert.equal(result.values.a.用, 51)
    assert.equal(result.values.a.系数, undefined)
  })
})

function pick(result, node) {
  const out = {}
  for (const [id, values] of Object.entries(result.values)) out[id] = values[node]
  return out
}

test('inputs 缺 facts、params 数组，spec 缺 scales 时按空处理，不抛错', async () => {
  const { runTestCases } = await import('../../engine/src/spec/run.ts')
  const spec = {
    format: 'dsa-assessment/1',
    scheme: { range: { from: '2000-01-01', to: '2000-01-31' } },
    entity: { id: 'e', name: 'e', attributes: [] },
    inputs: { measures: [{ id: 'm', name: 'm', unit: '单', definition: 'm', grain: 'month' }] },
    nodes: [{ id: 'n', name: 'n', over: 'entity', expr: 'm * 2' }],
    roles: { total: 'n', items: [] },
    testCases: [{ id: 'c', node: 'n', inputs: { m: 3 }, expected: 6 }],
  }
  const [result] = runTestCases(spec)
  assert.equal(result.ok, true, JSON.stringify(result))
})

test('用例没给原文常量参数时用它的 value，按属性映射的参数从用例里的属性取', async () => {
  const { runTestCases } = await import('../../engine/src/spec/run.ts')
  const spec = {
    format: 'dsa-assessment/1',
    scheme: { range: { from: '2000-01-01', to: '2000-01-31' } },
    entity: { id: 'e', name: 'e', attributes: [{ id: '类', type: 'text', values: ['甲', '乙'] }] },
    inputs: {
      measures: [{ id: 'm', name: 'm', unit: '单', definition: 'm', grain: 'month' }],
      params: [
        { id: 'k', name: 'k', origin: 'scheme', value: 2 },
        { id: 'q', name: 'q', origin: 'scheme', value: { by: '类', map: { 甲: 10, 乙: 20 } } },
        { id: 'w', name: 'w', origin: 'pending' },
      ],
      facts: [],
    },
    nodes: [
      { id: 'n', name: 'n', over: 'entity', expr: 'm * k' },
      { id: 'r', name: 'r', over: 'entity', expr: 'm + q' },
      { id: 'u', name: 'u', over: 'entity', expr: 'm + w' },
    ],
    roles: { total: 'n', items: [] },
    testCases: [
      { id: 'c1', node: 'n', inputs: { m: 3 }, expected: 6 },
      { id: 'c2', node: 'r', inputs: { m: 1, 类: '乙' }, expected: 21 },
      { id: 'c3', node: 'u', inputs: { m: 1 }, expected: 2 },
    ],
  }
  const results = runTestCases(spec)
  assert.equal(results[0].ok, true, JSON.stringify(results[0]))
  assert.equal(results[1].ok, true, JSON.stringify(results[1]))
  assert.equal(results[2].ok, false)
  assert.match(results[2].message, /w/)
})
