// Synthetic specs only, except the last test which reads the Guangzhou assessment file.
// runTestCases (docs/assessment-spec.md sections 6 and 8).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { runTestCases } from '../../engine/src/spec/run.ts'

function meta() {
  return { source: ['b1'], confidence: 1, status: 'confirmed' }
}

function build({ range, entity, measures, params, facts, scales, nodes, testCases }) {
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
    testCases: (testCases ?? []).map((tc) => ({ meta: meta(), ...tc })),
    notInvolved: [],
    changeLog: [],
  }
}

function run(spec) {
  return runTestCases(build(spec))
}

function cents(yuan) {
  return Math.round(yuan * 100 + 1e-6)
}

describe('只求被测节点', () => {
  test('用 inputs 里的值，不算别的节点，也不用方案参数和属性默认值', () => {
    const rows = run({
      entity: { attributes: [{ id: '难度', default: '"B"' }] },
      params: [{ id: '线', origin: 'scheme', value: 10 }],
      nodes: [
        { id: '得分', expr: '基础 * 2 + 线' },
        { id: '基础', expr: '1 +' },
        { id: '难度值', expr: '难度' },
        { id: '天数', expr: 'period.days' },
      ],
      testCases: [
        { id: 'given', node: '得分', inputs: { 基础: 3, 线: 4 }, expected: 10 },
        { id: 'scheme', node: '得分', inputs: { 基础: 3 }, expected: 10 },
        { id: 'attr', node: '难度值', inputs: {}, expected: 'B' },
        { id: 'attr-given', node: '难度值', inputs: { 难度: 'A' }, expected: 'A' },
        { id: 'period', node: '天数', inputs: {}, expected: 30 },
        { id: 'period-given', node: '天数', inputs: { 'period.days': 28 }, expected: 28 },
      ],
    })
    assert.equal(rows[0].ok, true)
    assert.equal(rows[0].got, 10)
    assert.equal(rows[0].missing, null)
    assert.equal(rows[0].message, '')
    assert.equal(rows[1].ok, false)
    assert.equal(rows[1].message, '用例缺少输入 线')
    assert.equal(rows[1].got, null)
    assert.deepEqual(rows[1].missing, { kind: 'error', detail: '用例缺少输入 线' })
    assert.equal(rows[2].message, '用例缺少输入 难度')
    assert.equal(rows[3].ok, true)
    assert.equal(rows[3].got, 'A')
    assert.equal(rows[4].message, '用例缺少输入 period.days')
    assert.equal(rows[5].ok, true)
    assert.equal(rows[5].got, 28)
  })

  test('没读到的名字不必提供；读到了就整条不通过，known 和 coalesce 也不例外', () => {
    const rows = run({
      nodes: [
        { id: '短路', expr: 'if(false, 甲, 1)' },
        { id: '并且', expr: 'false and 甲' },
        { id: '或者', expr: 'true or 甲' },
        { id: '要甲', expr: 'if(true, 甲, 1)' },
        { id: '加法', expr: '甲 + 乙' },
        { id: '是否已知', expr: 'known(甲)' },
        { id: '兜底', expr: 'coalesce(甲, 1)' },
      ],
      testCases: [
        { id: 'if', node: '短路', inputs: {}, expected: 1 },
        { id: 'and', node: '并且', inputs: {}, expected: false },
        { id: 'or', node: '或者', inputs: {}, expected: true },
        { id: 'need', node: '要甲', inputs: {}, expected: 1 },
        { id: 'add', node: '加法', inputs: { 乙: 1 }, expected: 2 },
        { id: 'known', node: '是否已知', inputs: {}, expected: false },
        { id: 'coalesce', node: '兜底', inputs: {}, expected: 1 },
      ],
    })
    assert.equal(rows[0].ok, true)
    assert.equal(rows[1].ok, true)
    assert.equal(rows[2].ok, true)
    for (const row of rows.slice(3)) {
      assert.equal(row.ok, false, row.id)
      assert.equal(row.message, '用例缺少输入 甲')
    }
  })
})

describe('比较', () => {
  test('数字按绝对差，其他值严格相等，expected null 要有缺值原因', () => {
    const rows = run({
      nodes: [
        { id: '商', expr: '1 / 3' },
        { id: '一', expr: '1' },
        { id: '除零', expr: '1 / 0' },
        { id: '失败', expr: 'fail("缺少逐日数据")' },
        { id: '空', expr: 'null' },
        { id: '字', expr: '"A"' },
        { id: '大', expr: '分 > 1' },
        { id: '等级字', expr: 'if(分 >= 100, "优秀", "合格")' },
      ],
      testCases: [
        { id: 'exact', node: '商', inputs: {}, expected: 1 / 3 },
        { id: 'loose', node: '商', inputs: {}, expected: 0.333, tolerance: 0.001 },
        { id: 'tight', node: '商', inputs: {}, expected: 0.333, tolerance: 1e-9 },
        { id: 'zero-tol', node: '一', inputs: {}, expected: 1, tolerance: 0 },
        { id: 'over', node: '一', inputs: {}, expected: 1.2, tolerance: 0.1 },
        { id: 'under', node: '一', inputs: {}, expected: 1.05, tolerance: 0.1 },
        { id: 'div0', node: '除零', inputs: {}, expected: null },
        { id: 'fail', node: '失败', inputs: {}, expected: null },
        { id: 'null-lit', node: '空', inputs: {}, expected: null },
        { id: 'got-value', node: '一', inputs: {}, expected: null },
        { id: 'text', node: '字', inputs: {}, expected: 'A' },
        { id: 'text-miss', node: '字', inputs: {}, expected: 'B' },
        { id: 'bool', node: '大', inputs: { 分: 3 }, expected: true },
        { id: 'bool-no', node: '大', inputs: { 分: 1 }, expected: false },
        { id: 'num-text', node: '一', inputs: {}, expected: '1' },
        { id: 'grade', node: '等级字', inputs: { 分: 100 }, expected: '优秀' },
        { id: 'grade-no', node: '等级字', inputs: { 分: 99 }, expected: '优秀' },
      ],
    })
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]))
    assert.equal(byId.exact.ok, true)
    assert.equal(byId.loose.ok, true)
    assert.equal(byId.tight.ok, false)
    assert.equal(byId.tight.message, `期望 0.333，得到 ${1 / 3}`)
    assert.equal(byId['zero-tol'].ok, true)
    assert.equal(byId.over.ok, false)
    assert.equal(byId.under.ok, true)
    assert.equal(byId.div0.ok, true)
    assert.deepEqual(byId.div0.missing, { kind: 'divide-by-zero', detail: '分母为 0' })
    assert.equal(byId.fail.ok, true)
    assert.deepEqual(byId.fail.missing, { kind: 'error', detail: '缺少逐日数据' })
    assert.equal(byId['null-lit'].ok, false)
    assert.equal(byId['null-lit'].message, '期望算不出，但没有缺值原因')
    assert.equal(byId['got-value'].ok, false)
    assert.equal(byId['got-value'].message, '期望算不出，得到 1')
    assert.equal(byId.text.ok, true)
    assert.equal(byId['text-miss'].message, '期望 "B"，得到 "A"')
    assert.equal(byId.bool.ok, true)
    assert.equal(byId['bool-no'].ok, true)
    assert.equal(byId['num-text'].ok, false)
    assert.equal(byId['num-text'].message, '期望 "1"，得到 1')
    assert.equal(byId.grade.ok, true)
    assert.equal(byId.grade.got, '优秀')
    assert.equal(byId['grade-no'].message, '期望 "优秀"，得到 "合格"')
  })
})

describe('一条失败不打断其他用例', () => {
  test('节点不存在、解析失败、逐日节点、执行器抛错，后面的用例照样算', () => {
    const rows = run({
      nodes: [
        { id: '坏', expr: '1 +' },
        { id: '日', over: 'day', expr: '甲' },
        { id: '好', expr: '甲 + 1' },
        { id: '全体', over: 'all', expr: 'group_sum(1)' },
      ],
      testCases: [
        { id: 'missing-node', node: '没有', expected: 1 },
        { id: 'bad-expr', node: '坏', expected: 1 },
        { id: 'day', node: '日', inputs: { 甲: 1 }, expected: 1 },
        { id: 'ok', node: '好', inputs: { 甲: 2 }, expected: 3 },
        { id: 'throws', node: '全体', expected: 1 },
      ],
    })
    assert.deepEqual(rows.map((row) => row.id), ['missing-node', 'bad-expr', 'day', 'ok', 'throws'])
    assert.equal(rows[0].message, '节点「没有」不存在')
    assert.match(rows[1].message, /^节点「坏」的表达式不能解析：/)
    assert.equal(rows[2].message, '节点「日」按日计算，本版不支持逐日用例')
    assert.equal(rows[3].ok, true)
    assert.equal(rows[3].got, 3)
    assert.match(rows[4].message, /函数 group_sum 只能在对象节点里用/)
    for (const row of [rows[0], rows[1], rows[2], rows[4]]) assert.equal(row.ok, false)
  })
})

describe('组内、排名、分摊', () => {
  const entities = [
    { id: 's1', values: { 分: 1, 量: 10, 区域: '华南' } },
    { id: 's10', values: { 分: 5, 量: 20, 区域: '华南' } },
    { id: 's2', values: { 分: 5, 量: 40, 区域: '华南' } },
    { id: 's3', values: { 分: 9, 量: 80, 区域: '华南' } },
    { id: 'h', values: { 分: 100, 量: 1, 区域: '华北' } },
  ]

  test('每个对象用自己的 values，结果取 entity 那个对象', () => {
    const rows = run({
      entity: { attributes: [{ id: '区域', default: '"华南"' }] },
      nodes: [
        { id: '区和', expr: 'group_sum(量, 区域)' },
        { id: '入围和', expr: 'group_sum(量, 区域, 分 >= 5)' },
        { id: '人数', expr: 'group_count()' },
        { id: '名次', expr: 'rank(分, "desc")' },
        { id: '前', expr: 'cum_before(量, 分, "desc")' },
        { id: '奖金', expr: 'apportion(总额, 权重)' },
        { id: '降级', expr: 'shift(当前, -1, 等级)' },
        { id: '最差', expr: 'worst(等级)' },
      ],
      scales: [{ id: '等级', values: ['优秀', '良好', '合格', '极差'] }],
      testCases: [
        { id: 'south', node: '区和', entities, entity: 's1', expected: 150 },
        { id: 'north', node: '区和', entities, entity: 'h', expected: 1 },
        { id: 'filtered', node: '入围和', entities, entity: 's10', expected: 140 },
        { id: 'only', node: '人数', entities: [{ id: 'a', values: {} }], expected: 1 },
        { id: 'rank', node: '名次', entities, entity: 's10', expected: 3 },
        { id: 'cum', node: '前', entities, entity: 's10', expected: 81 },
        {
          id: 'pay-a',
          node: '奖金',
          entities: [
            { id: 'a', values: { 总额: 1, 权重: 1 } },
            { id: 'b', values: { 总额: 1, 权重: 1 } },
            { id: 'c', values: { 总额: 1, 权重: 1 } },
          ],
          entity: 'a',
          expected: 0.34,
        },
        {
          id: 'pay-b',
          node: '奖金',
          entities: [
            { id: 'a', values: { 总额: 1, 权重: 1 } },
            { id: 'b', values: { 总额: 1, 权重: 1 } },
            { id: 'c', values: { 总额: 1, 权重: 1 } },
          ],
          entity: 'b',
          expected: 0.33,
        },
        { id: 'shift', node: '降级', inputs: { 当前: '良好' }, expected: '合格' },
        { id: 'worst', node: '最差', inputs: {}, expected: '极差' },
      ],
    })
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]))
    assert.equal(byId.south.ok, true)
    assert.equal(byId.south.got, 150)
    assert.equal(byId.north.got, 1)
    assert.equal(byId.filtered.ok, true)
    assert.equal(byId.filtered.got, 140)
    assert.equal(byId.only.ok, true)
    assert.equal(byId.rank.ok, true)
    assert.equal(byId.rank.got, 3)
    assert.equal(byId.cum.ok, true)
    assert.equal(byId.cum.got, 81)
    assert.equal(byId['pay-a'].ok, true)
    assert.equal(cents(byId['pay-a'].got), 34)
    assert.equal(byId['pay-b'].ok, true)
    assert.equal(cents(byId['pay-b'].got), 33)
    assert.equal(byId.shift.ok, true)
    assert.equal(byId.shift.got, '合格')
    assert.equal(byId.worst.ok, true)
    assert.equal(byId.worst.got, '极差')
  })

  test('别的对象缺输入、by 没给、不在范围内、entity 没写对，都不通过', () => {
    const rows = run({
      entity: { include: 'false', attributes: [{ id: '区域' }] },
      nodes: [
        { id: '值', expr: 'if(旗, 甲, 乙)' },
        { id: '区和', expr: 'group_sum(量, 区域)' },
        { id: '人数', expr: 'group_count()' },
        { id: '入围名次', expr: 'rank(分, "desc", null, 分 >= 5)' },
        { id: '包', over: 'all', expr: '1' },
      ],
      testCases: [
        {
          id: 'other',
          node: '值',
          entities: [
            { id: 'a', values: { 旗: true, 甲: 1 } },
            { id: 'b', values: { 旗: false } },
          ],
          entity: 'a',
          expected: 1,
        },
        {
          id: 'no-by',
          node: '区和',
          entities: [{ id: 'a', values: { 量: 1 } }],
          entity: 'a',
          expected: null,
        },
        {
          id: 'no-value',
          node: '区和',
          entities: [
            { id: 'a', values: { 区域: '华南' } },
            { id: 'b', values: { 量: 2, 区域: '华南' } },
          ],
          entity: 'b',
          expected: 2,
        },
        {
          id: 'include',
          node: '人数',
          entities: [{ id: 'a', values: {} }, { id: 'b', values: {} }],
          entity: 'a',
          expected: 2,
        },
        { id: 'out-null', node: '入围名次', entities, entity: 's1', expected: null },
        { id: 'out-num', node: '入围名次', entities, entity: 's1', expected: 1 },
        { id: 'no-entity', node: '区和', entities, expected: 1 },
        { id: 'unknown', node: '区和', entities, entity: 'z', expected: 1 },
        {
          id: 'dup',
          node: '人数',
          entities: [{ id: 'a', values: {} }, { id: 'a', values: {} }],
          entity: 'a',
          expected: 1,
        },
        { id: 'all-entities', node: '包', entities, entity: 's1', expected: 1 },
      ],
    })
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]))
    assert.equal(byId.other.ok, false)
    assert.equal(byId.other.message, '用例缺少输入 乙')
    assert.equal(byId['no-by'].ok, false)
    assert.equal(byId['no-by'].message, '用例缺少输入 区域')
    assert.equal(byId['no-value'].message, '用例缺少输入 量')
    assert.equal(byId.include.ok, true)
    assert.equal(byId.include.got, 2)
    assert.equal(byId['out-null'].ok, true)
    assert.deepEqual(byId['out-null'].missing, { kind: 'error', detail: '不在范围内' })
    assert.equal(byId['out-num'].ok, false)
    assert.equal(byId['out-num'].message, '算不出：不在范围内')
    assert.equal(byId['no-entity'].message, '用例有多个对象，但没有指定 entity')
    assert.equal(byId.unknown.message, '用例里没有对象「z」')
    assert.equal(byId.dup.message, '用例对象「a」重复')
    assert.equal(byId['all-entities'].message, '节点「包」是全体一个值，不用 entities')
  })
})

describe('全体节点', () => {
  test('over all 用 inputs 相加', () => {
    const [row] = run({
      nodes: [{ id: '和', over: 'all', expr: '甲 + 乙' }],
      testCases: [{ id: 'sum', node: '和', inputs: { 甲: 2, 乙: 3 }, expected: 5 }],
    })
    assert.equal(row.ok, true)
    assert.equal(row.got, 5)
  })
})

test('广州 10 月计算说明的 108 个用例全部通过', () => {
  const spec = JSON.parse(readFileSync(new URL('../../data/library/2026-10/广州/assessment.json', import.meta.url), 'utf8'))
  const results = runTestCases(spec)
  assert.equal(results.length, 108)
  const failed = results.filter((row) => !row.ok)
  for (const row of failed) console.log(`${row.id} ${row.node}: ${row.message}`)
  assert.equal(
    failed.length,
    0,
    failed.map((row) => `${row.id} ${row.node}: ${row.message}（得到 ${JSON.stringify(row.got)}，期望 ${JSON.stringify(row.expected)}）`).join('\n'),
  )
})
