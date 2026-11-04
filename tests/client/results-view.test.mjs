// Pure helpers for the 考核结果 view: sort, filter, grade distribution, heat.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  asSortKey, ATTENTION_SCORE, barPercent, barTone, columnsOf, filtersActive, filterStations, formatMetric, formatMoney, formatMoneyShort, formatPenalty, formatScore, gradeDistribution, heatLevel, poolNote,
  maxTotal, nextSort, phraseFromRun, shortRuleName, sortStations, sourceBarText, sourceKind, sourcePhrase, sourceTone, stationHasMissing, toggleGrade,
  visibleStations,
} from '../../client-ui/src/client/library/results/derive.ts'

const weight = { id: 'w', name: '配送准时率', kind: 'weight', weight: 10 }
const adjust = { id: 'a', name: '安全管理', kind: 'adjust', weight: null }
const rules = [weight, adjust]

function item(partial = {}) {
  return { score: 80, metric: 0.98, trace: 't', missing: null, exempt: false, ...partial }
}

function station(partial = {}) {
  return {
    id: 'S',
    name: '站',
    group: { 排名区域: '广州-A', 站点难度: 'A' },
    total: 80,
    totalTrace: null,
    grade: '良好',
    baseGrade: '良好',
    gradeTrace: null,
    region: '广州-A',
    rank: 1,
    bonus: 0,
    penalty: 0,
    payoutTrace: null,
    items: { w: item(), a: item({ score: 0 }) },
    notes: [],
    ...partial,
  }
}

describe('热度', () => {
  test('达到 80 分档不着色，低于按差距逐级加深，空分不着色', () => {
    assert.equal(ATTENTION_SCORE, 80)
    assert.equal(heatLevel(null), null)
    assert.equal(heatLevel(Number.NaN), null)
    assert.equal(heatLevel(ATTENTION_SCORE), null)
    assert.equal(heatLevel(100), null)
    assert.equal(heatLevel(130), null)
    assert.equal(heatLevel(79.9), 0)
    assert.equal(heatLevel(60), 0)
    assert.equal(heatLevel(59.9), 1)
    assert.equal(heatLevel(40), 1)
    assert.equal(heatLevel(39.9), 2)
    assert.equal(heatLevel(20), 2)
    assert.equal(heatLevel(19.9), 3)
    assert.equal(heatLevel(0), 3)
    assert.equal(heatLevel(-3), 3)
  })
})

describe('缺值', () => {
  test('免考和调分项缺分不算缺值，权重项缺分和没有总分算', () => {
    const ok = station({ id: 'ok', items: { w: item({ score: 80 }), a: item({ score: null, missing: '未计分' }) } })
    const exempt = station({ id: 'ex', items: { w: item({ score: null, exempt: true, missing: '新站免考' }) } })
    const gap = station({ id: 'gap', items: { w: item({ score: null, exempt: false, missing: '没有数据' }) } })
    const noTotal = station({ id: 'nt', total: null, items: { w: item({ score: null, exempt: true }) } })
    assert.equal(stationHasMissing(ok, rules), false)
    assert.equal(stationHasMissing(exempt, rules), false)
    assert.equal(stationHasMissing(gap, rules), true)
    assert.equal(stationHasMissing(noTotal, rules), true)
    const shown = filterStations([ok, exempt, gap, noTotal], rules, { query: '', grade: 'all', groupKey: '', groupValue: '', missingOnly: true })
    assert.deepEqual(shown.map(row => row.id), ['gap', 'nt'])
  })
})

describe('筛选', () => {
  const rows = [
    station({ id: 'G01', name: '天河一站', grade: '优秀', group: { 排名区域: '广州-A', 站点难度: 'A' }, total: 90 }),
    station({ id: 'G02', name: '海珠二站', grade: '良好', group: { 排名区域: '广州-B', 站点难度: 'B' }, total: 70 }),
    station({ id: 'G03', name: '新站', grade: null, group: { 排名区域: '广州-A', 站点难度: 'A' }, total: null }),
  ]

  test('站点名或 ID，不区分大小写', () => {
    const byName = filterStations(rows, rules, { query: '天河', grade: 'all', groupKey: '', groupValue: '', missingOnly: false })
    assert.deepEqual(byName.map(row => row.id), ['G01'])
    const byId = filterStations(rows, rules, { query: 'g02', grade: 'all', groupKey: '', groupValue: '', missingOnly: false })
    assert.deepEqual(byId.map(row => row.id), ['G02'])
  })

  test('评级和未评级', () => {
    const excellent = filterStations(rows, rules, { query: '', grade: '优秀', groupKey: '', groupValue: '', missingOnly: false })
    assert.deepEqual(excellent.map(row => row.id), ['G01'])
    const none = filterStations(rows, rules, { query: '', grade: '未评级', groupKey: '', groupValue: '', missingOnly: false })
    assert.deepEqual(none.map(row => row.id), ['G03'])
  })

  test('分组要选了值才过滤', () => {
    const open = filterStations(rows, rules, { query: '', grade: 'all', groupKey: '排名区域', groupValue: '', missingOnly: false })
    assert.equal(open.length, 3)
    const region = filterStations(rows, rules, { query: '', grade: 'all', groupKey: '排名区域', groupValue: '广州-A', missingOnly: false })
    assert.deepEqual(region.map(row => row.id), ['G01', 'G03'])
    assert.equal(filtersActive({ query: ' ', grade: 'all', groupKey: '排名区域', groupValue: '', missingOnly: false }), false)
    assert.equal(filtersActive({ query: '', grade: '优秀', groupKey: '', groupValue: '', missingOnly: false }), true)
  })

  test('再次点同一评级会清除', () => {
    assert.equal(toggleGrade('优秀', '优秀'), 'all')
    assert.equal(toggleGrade('all', '良好'), '良好')
    assert.equal(toggleGrade('良好', 'all'), 'all')
  })
})

describe('排序', () => {
  test('总分默认降序，空值在两种方向都排在最后，同分按站点 id', () => {
    const rows = [
      station({ id: 'b', name: '乙', total: null, grade: null }),
      station({ id: 'a', name: '甲', total: 10, grade: '合格' }),
      station({ id: 'c', name: '丙', total: 30, grade: '优秀' }),
      station({ id: 'd', name: '丁', total: 10, grade: '良好' }),
    ]
    assert.deepEqual(sortStations(rows, 'total', 'desc').map(row => row.id), ['c', 'a', 'd', 'b'])
    assert.deepEqual(sortStations(rows, 'total', 'asc').map(row => row.id), ['a', 'd', 'c', 'b'])
    assert.deepEqual(sortStations(rows, asSortKey('nope'), 'desc').map(row => row.id), ['c', 'a', 'd', 'b'])
  })

  test('评级升序从优秀到极差，未评级最后', () => {
    const rows = [
      station({ id: 'w', grade: '极差' }),
      station({ id: 'e', grade: '优秀' }),
      station({ id: 'n', grade: null }),
      station({ id: 'g', grade: '良好' }),
      station({ id: 'q', grade: '合格' }),
    ]
    assert.deepEqual(sortStations(rows, 'grade', 'asc').map(row => row.id), ['e', 'g', 'q', 'w', 'n'])
    assert.deepEqual(sortStations(rows, 'grade', 'desc').map(row => row.id), ['w', 'q', 'g', 'e', 'n'])
  })

  test('权重项得分：免考和缺分排在最后', () => {
    const rows = [
      station({ id: 'x', items: { w: item({ score: null, exempt: true }) } }),
      station({ id: 'y', items: { w: item({ score: 40 }) } }),
      station({ id: 'z', items: { w: item({ score: 90 }) } }),
    ]
    assert.deepEqual(sortStations(rows, 'rule:w', 'desc').map(row => row.id), ['z', 'y', 'x'])
    assert.deepEqual(sortStations(rows, 'rule:w', 'asc').map(row => row.id), ['y', 'z', 'x'])
  })

  test('第一次点击的方向，再点一次翻转', () => {
    assert.deepEqual(nextSort({ key: 'total', dir: 'desc' }, 'name'), { key: 'name', dir: 'asc' })
    assert.deepEqual(nextSort({ key: 'total', dir: 'desc' }, 'bonus'), { key: 'bonus', dir: 'desc' })
    assert.deepEqual(nextSort({ key: 'total', dir: 'desc' }, 'total'), { key: 'total', dir: 'asc' })
    assert.deepEqual(nextSort({ key: 'rank', dir: 'asc' }, 'rank'), { key: 'rank', dir: 'desc' })
  })

  test('筛选后再排序', () => {
    const rows = [
      station({ id: 'G02', name: '海珠二站', total: 70, grade: '良好' }),
      station({ id: 'G01', name: '天河一站', total: 90, grade: '优秀' }),
    ]
    const shown = visibleStations(rows, rules, { query: '站', grade: 'all', groupKey: '', groupValue: '', missingOnly: false }, 'total', 'desc')
    assert.deepEqual(shown.map(row => row.id), ['G01', 'G02'])
  })
})

describe('评级分布', () => {
  test('固定顺序，未知评级插在未评级前，合计等于站点数', () => {
    const rows = [
      station({ id: '1', grade: '优秀' }),
      station({ id: '2', grade: '优秀' }),
      station({ id: '3', grade: '良好' }),
      station({ id: '4', grade: '极差' }),
      station({ id: '5', grade: null }),
      station({ id: '6', grade: '待定' }),
    ]
    const slices = gradeDistribution(rows)
    assert.deepEqual(slices.map(slice => [slice.grade, slice.count]), [
      ['优秀', 2], ['良好', 1], ['合格', 0], ['极差', 1], ['待定', 1], ['未评级', 1],
    ])
    assert.equal(slices.reduce((sum, slice) => sum + slice.count, 0), rows.length)
  })
})

describe('列和文案', () => {
  test('表头只用权重项，简称可区分，悬停带全名和权重', () => {
    const columns = columnsOf([
      { id: 'near', name: '2.1km以内单均配送时长', kind: 'weight', weight: 10 },
      { id: 'far', name: '全距离段单均配送时长', kind: 'adjust', weight: null },
      { id: 'ontime', name: '配送准时率', kind: 'weight', weight: 10 },
      { id: 'dup', name: '配送准时率', kind: 'weight', weight: 5 },
    ])
    const labels = columns.map(column => column.label)
    assert.equal(labels.includes('区域排名'), true)
    assert.equal(labels.includes('全距时长'), false)
    assert.equal(labels.includes('2.1km时长'), true)
    assert.equal(labels.includes('准时率'), true)
    assert.equal(labels.filter(label => label === '准时率').length, 1)
    const near = columns.find(column => column.key === 'rule:near')
    assert.equal(near.title, '2.1km以内单均配送时长 · 权重 10')
  })

  test('广州权重项简称', () => {
    assert.equal(shortRuleName('复合严重超时率'), '严重超时率')
    assert.equal(shortRuleName('排班产能满足率'), '产能满足率')
    assert.equal(shortRuleName('配送主做功客诉率(进线口径)'), '主做功客诉率')
    assert.equal(shortRuleName('虚假点送达'), '虚假点送达')
  })

  test('数据来源文案和色调', () => {
    assert.equal(sourcePhrase({ kind: 'sample', label: '样例数据', synthetic: false }), '样例数据（构造值，只用于演示）')
    assert.equal(sourcePhrase({ kind: 'warehouse', label: '合成数仓', synthetic: true }), '合成数仓（不是真实经营数据）')
    assert.equal(sourcePhrase({ kind: 'warehouse', label: '生产库', synthetic: false }), '生产库')
    assert.equal(sourceTone({ kind: 'sample', synthetic: false }), 'warn')
    assert.equal(sourceTone({ kind: 'warehouse', synthetic: true }), 'warn')
    assert.equal(sourceTone({ kind: 'warehouse', synthetic: false }), 'neutral')
    assert.equal(barTone({ sourceError: '连不上' }), 'error')
    assert.equal(barTone({ status: { kind: 'warehouse', synthetic: false } }), 'neutral')
    assert.equal(
      sourceBarText({ phrase: '合成数仓（不是真实经营数据）', city: '广州', period: '2026-10', stations: 60, runId: 'run-abc' }),
      '数据来源 合成数仓（不是真实经营数据） · 广州 2026-10 · 60 个站点 · 运行 run-abc',
    )
    assert.equal(
      sourceBarText({ phrase: '合成数仓（不是真实经营数据）', city: '广州', period: '2026-10', stations: 60 }),
      '数据来源 合成数仓（不是真实经营数据） · 广州 2026-10 · 60 个站点',
    )
    assert.equal(phraseFromRun({ source: 'sample', synthetic: false, label: '样例数据 · 广州 · 20 个站点' }), '样例数据（构造值，只用于演示）')
    assert.equal(sourceBarText({ phrase: '样例数据（构造值，只用于演示）', computing: true }), '数据来源 样例数据（构造值，只用于演示） · 正在计算')
    assert.equal(sourceKind({ status: { kind: 'sample', synthetic: false } }), 'sample')
    assert.equal(sourceKind({ status: { kind: 'warehouse', synthetic: true } }), 'synthetic')
    assert.equal(sourceKind({ status: { kind: 'warehouse', synthetic: false } }), 'warehouse')
    assert.equal(sourceKind({ run: { source: 'custom', synthetic: false } }), 'custom')
    assert.equal(sourceKind({ status: { kind: 'sample', synthetic: false }, run: { source: 'warehouse', synthetic: true } }), 'sample')
  })

  test('分数一位小数，金额千分位，总分刻度取最大值', () => {
    assert.equal(formatScore(12.34), '12.3')
    assert.equal(formatScore(10), '10.0')
    assert.equal(formatScore(null), '—')
    assert.equal(formatMoney(12345), '12,345.00')
    assert.equal(formatMoney(1000.5), '1,000.50')
    assert.equal(formatMoney(null), '—')
    assert.equal(formatMoney(0), '0.00')
    assert.equal(formatPenalty(0), '—')
    assert.equal(formatPenalty(null), '—')
    assert.equal(formatPenalty(0.004), '—')
    assert.equal(formatPenalty(1234.5), '1,234.50')
    const rows = [station({ total: 40 }), station({ total: null }), station({ total: 80 })]
    assert.equal(maxTotal(rows), 80)
    assert.equal(barPercent(40, 80), 50)
    assert.equal(barPercent(null, 80), 0)
    assert.equal(barPercent(10, 0), 0)
  })
})

test('奖金包说明：全部分配、部分分配、没有可分配站点、方案没给', () => {
  assert.equal(poolNote({ pool: 100, bonus: 100, skipped: [] }), '已全部分配')
  assert.equal(poolNote({ pool: 100, bonus: 60.5, skipped: [] }), '已分配 60.50')
  assert.equal(poolNote({ pool: 100, bonus: 0, skipped: [{ object: 'payout_allocation', reason: '没有可分配的站点' }] }), '未分配：没有可分配奖金的站点')
  assert.equal(poolNote({ pool: null, bonus: 0, skipped: [] }), '方案没有给出奖金包')
})

test('指标卡金额：一万以上用“万”', () => {
  assert.equal(formatMoneyShort(187647.95), '18.76 万')
  assert.equal(formatMoneyShort(9999.5), '9,999.50')
  assert.equal(formatMoneyShort(0), '0.00')
  assert.equal(formatMoneyShort(null), '—')
})

test('指标值按单位显示：比率为百分比，时长带分钟', () => {
  assert.equal(formatMetric(0.9513, 'ratio'), '95.13%')
  assert.equal(formatMetric(0.0005, 'ratio'), '0.050%')
  assert.equal(formatMetric(16.32, 'minute'), '16.32 分钟')
  assert.equal(formatMetric(1.19), '1.19')
  assert.equal(formatMetric(null, 'ratio'), '—')
})
