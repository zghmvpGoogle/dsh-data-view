// The 结果 tab (docs/board-redesign-plan.md B2, B3): the view built from real card metas (synthetic warehouse,
// 合成数据), the auto-open rules, the rerun number diff, per-conversation state and the tab address.
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { generateWarehouse } from '../../scripts/synthetic/warehouse.mjs'
import { ResultStore } from '../../library-host/src/session-results.ts'
import { metricCompute } from '../../tools/src/compute.ts'
import { stationRank } from '../../tools/src/intents.ts'
import { runAndRecord } from '../../tools/src/results-hook.ts'
import { inSession } from '../../tools/src/session-scope.ts'
import { resetWarehouseCache } from '../../tools/src/warehouse.ts'
import { barsOf, viewOf } from '../../client-ui/src/client/results/adapters.ts'
import { announce } from '../../client-ui/src/client/results/announce.ts'
import { changedPaths, changedValues, diffNumbers } from '../../client-ui/src/client/results/diff.ts'
import { parseResultsAddress, resultsAddress, noteResult, onResult } from '../../client-ui/src/client/results/live.ts'
import { autoOff, resetTabStates, setAutoOff, setTabState, tabState } from '../../client-ui/src/client/results/session-state.ts'
import { en, zh } from '../../client-ui/src/client/locales.ts'
import { REPO, tempHost } from '../host/temp-library.mjs'

describe('结果视图来自卡片 meta（合成数据）', { concurrency: 1, timeout: 240_000 }, () => {
  let dir, ds, host, svc
  const record = (tool, body, args) => inSession('panel', () => runAndRecord(tool, () => body(svc, args), args, svc, true))

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-result-panel-'))
    const dbPath = join(dir, 'warehouse.db')
    generateWarehouse(dbPath, { city: '广州', period: '2026-10', stations: 60, seed: 20261018 })
    const mappings = JSON.parse(readFileSync(join(REPO, 'fixtures/synthetic/mappings.json'), 'utf8')).mappings
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    host = tempHost()
    svc = host.svc
    svc.warehouse = { id: 'ds-synthetic', label: '合成数仓', synthetic: true, ds, mappings, mappingsPath: join(REPO, 'fixtures/synthetic/mappings.json'), buildCityInput, inputs: new Map() }
    svc.resultStore = new ResultStore(host.store)
  })
  after(async () => {
    await resetWarehouseCache()
    if (ds) await ds.close()
    if (host) host.cleanup()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  test('P1：问配送准时率，右侧是全部 60 个站的准时率表（不是总分表），数字带 trace、表头带溯源', async () => {
    const out = await record('metric_compute', metricCompute, { metric: '配送准时率', city: '广州' })
    const snap = svc.resultStore.get('panel', out.meta.resultRef)
    const view = viewOf(snap.meta, snap.tables, snap.title)
    assert.equal(view.kind, 'dsa/step')
    const table = view.views[0].component
    assert.equal(table.type, 'table')
    assert.equal(table.rows.length, 60, '卡片只预览 5 行，右侧是整张表')
    const labels = table.columns.map(c => c.label)
    assert.ok(labels.includes('配送准时率'), labels.join('、'))
    assert.ok(!labels.includes('总分'))
    const valueKey = table.columns.find(c => c.label === '配送准时率').key
    assert.ok(table.rows.every(r => typeof r[valueKey].trace === 'string'), '每个数字都能打开计算过程')
    assert.ok(table.columns.find(c => c.label === '配送准时率').lineage, '表头能打开溯源')
    assert.ok(view.stats.length > 0 && view.stats.length <= 4)
    assert.ok(view.stats.every(s => !['运行', '标签'].includes(s.label)), '运行 id 和标签不进数字条')
    assert.match(view.dataLabel, /合成/)
  })

  test('station_rank（回答卡）：结论、证据表与卡片一致，标题和范围行是业务的话', async () => {
    const out = await record('station_rank', stationRank, { city: '广州', limit: 5 })
    const snap = svc.resultStore.get('panel', out.meta.resultRef)
    const view = viewOf(snap.meta, snap.tables, snap.title)
    assert.equal(view.conclusion.text, out.meta.conclusion.text)
    assert.deepEqual(view.views[0].component, out.meta.evidence[0])
    assert.equal(view.title, '总分最低的站点')
    assert.ok(view.scope.some(s => /合成/.test(s)))
    assert.ok(view.scope.every(s => !/^run-/.test(s)), '范围行不出现运行 id')
  })
})

describe('重算后的整张表', () => {
  test('传入完整 tables 时视图用全部列，空 tables 才退回卡片预览的列', () => {
    const previewColumns = [{ key: 'name', label: '站点' }, { key: 'value', label: '配送准时率', align: 'end' }]
    const fullColumns = [
      ...previewColumns,
      { key: 'region', label: '排名区域' },
      { key: 'difficulty', label: '站点难度' },
    ]
    const value = { v: 0.9, text: '90%', tag: 'computed' }
    const meta = {
      kind: 'dsa/step',
      tool: 'metric_compute',
      summary: '配送准时率 · 60 个站点',
      status: 'ok',
      facts: [],
      traces: {},
      preview: { columns: previewColumns, rows: [{ name: '甲', value }], totalRows: 60 },
    }
    const tables = [{
      id: 'tb_full',
      columns: fullColumns,
      rows: [
        { name: '甲', region: '天河', difficulty: 'A', value },
        { name: '乙', region: '越秀', difficulty: 'B', value: { v: 0.8, text: '80%', tag: 'computed' } },
      ],
    }]
    const preview = viewOf(meta, [])
    const full = viewOf(meta, tables)
    const labels = view => view.views[0].component.columns.map(column => column.label)
    assert.equal(preview.views[0].component.type, 'table')
    assert.deepEqual(labels(preview), ['站点', '配送准时率'])
    assert.equal(preview.views[0].component.rows.length, 1)
    assert.equal(full.views[0].component.type, 'table')
    assert.deepEqual(labels(full), ['站点', '配送准时率', '排名区域', '站点难度'])
    assert.equal(full.views[0].component.rows.length, 2)
    assert.equal(full.views[0].component.rows[1].region, '越秀')
  })
})

describe('条形图视图', () => {
  const table = rows => ({ type: 'table', title: '各站准时率', resultId: '', totalRows: rows.length, columns: [{ key: 'n', label: '站点' }, { key: 'v', label: '准时率', unit: '%' }], rows })
  test('名称列 + 一列数才给条形图；行太少、太多或有两列数时不给', () => {
    const bars = barsOf(table([{ n: '甲', v: { v: 0.9, text: '90%', tag: 'computed', trace: 't1' } }, { n: '乙', v: { v: 0.8, text: '80%', tag: 'computed' } }]))
    assert.equal(bars.type, 'ranked')
    assert.equal(bars.valueLabel, '准时率')
    assert.equal(bars.rows[0].value.trace, 't1', '条上的数字仍能打开计算过程')
    assert.equal(barsOf(table([{ n: '甲', v: { v: 1, text: '1', tag: 'computed' } }])), null)
    assert.equal(barsOf(table(Array.from({ length: 41 }, (_, i) => ({ n: `站${i}`, v: { v: i, text: String(i), tag: 'computed' } })))), null)
    const two = { ...table([{ n: '甲', v: { v: 1, text: '1', tag: 'computed' }, w: { v: 2, text: '2', tag: 'computed' } }, { n: '乙', v: { v: 1, text: '1', tag: 'computed' }, w: { v: 2, text: '2', tag: 'computed' } }]), columns: [{ key: 'n', label: '站点' }, { key: 'v', label: 'a' }, { key: 'w', label: 'b' }] }
    assert.equal(barsOf(two), null)
  })
})

describe('自动打开（§4.3 每一条）', () => {
  const base = { live: true, dismissed: false, autoOff: false, expanded: false, onResults: false, pinned: false, openedThisTurn: false }
  test('历史卡片、切换对话、刷新页面：不动', () => { assert.equal(announce({ ...base, live: false }), 'none') })
  test('用户关过结果标签：只计数', () => { assert.equal(announce({ ...base, dismissed: true }), 'badge') })
  test('关了自动打开：只计数', () => { assert.equal(announce({ ...base, autoOff: true }), 'badge') })
  test('右栏开着、结果固定：只计数', () => { assert.equal(announce({ ...base, expanded: true, onResults: true, pinned: true }), 'badge') })
  test('右栏开着、正在看结果标签：切过去', () => { assert.equal(announce({ ...base, expanded: true, onResults: true }), 'switch') })
  test('右栏开着、在看别的标签：不抢', () => { assert.equal(announce({ ...base, expanded: true, onResults: false }), 'badge') })
  test('右栏收起：打开；这一回合已经打开过一次（用户又收起了）：只计数', () => {
    assert.equal(announce(base), 'open')
    assert.equal(announce({ ...base, openedThisTurn: true }), 'badge')
  })
})

describe('重算前后的数字差异', () => {
  const n = (v, trace) => ({ v, text: String(v), tag: 'computed', ...(trace ? { trace } : {}) })
  test('按位置比较带标签的数字；trace 和运行 id 不算；只有一边有的位置算变化', () => {
    const before = { runId: 'run-a', evidence: [{ rows: [{ a: n(1, 'x'), b: n(2) }] }], traces: { t: { v: 1 } } }
    const same = { runId: 'run-b', evidence: [{ rows: [{ a: n(1, 'y'), b: n(2) }] }], traces: {} }
    assert.equal(diffNumbers(before, same), 0)
    const changed = { runId: 'run-b', evidence: [{ rows: [{ a: n(1), b: n(3) }, { a: n(5), b: n(6) }] }] }
    assert.deepEqual(changedPaths(before, changed).sort(), ['evidence[0].rows[0].b', 'evidence[0].rows[1].a', 'evidence[0].rows[1].b'])
  })

  test('变化的数字按对象找到：表格单元格能直接查自己，并知道上次的值', () => {
    const before = { evidence: [{ rows: [{ a: n(1), b: n(2) }] }] }
    const after = { evidence: [{ rows: [{ a: n(1), b: n(3) }, { a: n(5), b: n(6) }] }] }
    const marks = changedValues(before, after)
    const rows = after.evidence[0].rows
    assert.equal(marks.has(rows[0].a), false)
    assert.equal(marks.get(rows[0].b), 2)
    assert.equal(marks.has(rows[1].a), true)
    assert.equal(marks.get(rows[1].a), undefined, '新出现的位置没有上次的值')
    assert.equal(marks.size, 3)
  })

  test('对账结果也显示重算提示（之前对账分支直接返回卡片，按原条件重算后什么都不说）', () => {
    const src = readFileSync(join(REPO, 'client-ui/src/client/results/ResultBody.tsx'), 'utf8')
    const branch = src.slice(src.indexOf("meta.kind === 'dsa/reconcile'"), src.indexOf('<ReconcileCard'))
    assert.match(branch, /note \? <p className=\{css\.note\} role="status">/)
  })

  test('卡片里的数字读变化标记：有 data-changed 和“上次是”提示', () => {
    const src = readFileSync(join(REPO, 'client-ui/src/client/parts/TaggedValue.tsx'), 'utf8')
    assert.match(src, /useContext\(ChangedNumbers\)/)
    assert.match(src, /data-changed=/)
    assert.equal(zh['tag.changedFrom'], '上次是 {v}')
    assert.ok(en['tag.changedFrom'] && en['result.trial'] && zh['result.trialNote'])
  })
})

describe('每个对话的标签状态与地址', () => {
  test('localStorage 不可用时用内存里的默认值；按对话分开', () => {
    resetTabStates()
    const saved = globalThis.localStorage
    try {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked') } })
      assert.deepEqual(tabState('a'), { active: '', pinned: false, dismissed: false })
      setTabState('a', { pinned: true, active: 'rs_1' })
      assert.equal(tabState('a').pinned, true)
      assert.equal(tabState('b').pinned, false)
      setAutoOff(true)
      assert.equal(autoOff(), true)
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: saved, writable: true })
      resetTabStates()
    }
  })

  test('localStorage 可用时写进去，换页面（清内存）后读回来', () => {
    resetTabStates()
    const store = new Map()
    const saved = globalThis.localStorage
    globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)) } }
    try {
      setTabState('s', { dismissed: true })
      resetTabStates()
      assert.equal(tabState('s').dismissed, true)
    } finally {
      globalThis.localStorage = saved
      resetTabStates()
    }
  })

  test('地址里带对话 id，能还原；别的地址不认', () => {
    assert.equal(parseResultsAddress(resultsAddress('ses_01/x')), null, '带斜杠的 id 不当成对话')
    assert.equal(parseResultsAddress(resultsAddress('ses_01AB')), 'ses_01AB')
    assert.equal(parseResultsAddress('dsh-resource://dsa-trace/run-1/x'), null)
  })

  test('新结果只通知同一个对话的标签', () => {
    const got = []
    const off = onResult('a', ref => { got.push(ref) })
    noteResult('b', 'rs_b')
    noteResult('a', 'rs_a')
    off()
    noteResult('a', 'rs_after')
    assert.deepEqual(got, ['rs_a'])
  })
})

describe('文案', () => {
  test('结果标签和看板页的组件里不写死中文句子（文案在 locales.ts，中英都有）', () => {
    const files = ['results', 'boards'].flatMap(sub => readdirSync(join(REPO, 'client-ui/src/client', sub)).filter(f => f.endsWith('.tsx')).map(f => join(REPO, 'client-ui/src/client', sub, f)))
    for (const name of files) {
      const code = readFileSync(name, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
        .replace(/'合成数据'|'样例数据'/g, '')
      assert.deepEqual(code.match(/[\u4e00-\u9fff]+/g) ?? [], [], name)
    }
    for (const key of Object.keys(zh).filter(k => /^(result|board|boards|widget)\./.test(k))) assert.ok(key in en, key)
  })
})
