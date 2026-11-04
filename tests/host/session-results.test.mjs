// Result snapshots of conversations and the rerun registry (docs/board-redesign-plan.md §3.1, §5.1).
import assert from 'node:assert/strict'
import { existsSync, readdirSync, writeFileSync, mkdirSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { RerunRegistry, ResultStore, sessionFile } from '../../library-host/src/session-results.ts'
import { tempLibrary } from './temp-library.mjs'

const meta = rows => ({ kind: 'dsa/step', tool: 'metric_compute', summary: '配送准时率 · 60 个站点', status: 'ok', facts: [], traces: {}, preview: { columns: [], rows, totalRows: rows.length } })
const input = (sessionId, extra = {}) => ({ sessionId, tool: 'metric_compute', title: '配送准时率', meta: meta([{ a: 1 }]), ...extra })

describe('ResultStore', () => {
  test('按对话分开；列表不带 meta，标出能否重算；按 ref 取回原样的 meta', () => {
    const t = tempLibrary()
    try {
      const results = new ResultStore(t.store)
      const a = results.record(input('s-a', { recipe: { tool: 'metric_compute', args: { metric: 'm' }, baseline: { kind: 'trial' } } }))
      const b = results.record(input('s-b'))
      assert.match(a.ref, /^rs_[0-9a-f]{12}$/)
      assert.notEqual(a.ref, b.ref)
      const listA = results.list('s-a')
      assert.equal(listA.length, 1)
      assert.equal('meta' in listA[0], false)
      assert.equal(listA[0].rerunnable, true)
      assert.equal(results.list('s-b')[0].rerunnable, false)
      assert.deepEqual(results.get('s-a', a.ref).meta, a.meta)
      assert.equal(results.get('s-b', a.ref), null, '另一个对话的结果取不到')
      assert.equal(results.get('s-a', 'rs_000000000000'), null)
    } finally { t.cleanup() }
  })

  test('每个对话最多留 30 份，删最旧的', () => {
    const t = tempLibrary()
    try {
      const results = new ResultStore(t.store)
      const refs = Array.from({ length: 33 }, (_, i) => results.record(input('s', { title: `第 ${i} 个` })).ref)
      const list = results.list('s')
      assert.equal(list.length, 30)
      assert.equal(list[0].title, '第 3 个')
      assert.equal(results.get('s', refs[0]), null)
      assert.notEqual(results.get('s', refs[32]), null)
    } finally { t.cleanup() }
  })

  test('meta 太大时每张表只留前 500 行并标 truncated', () => {
    const t = tempLibrary()
    try {
      const results = new ResultStore(t.store, { maxChars: 2000 })
      const big = results.record({ ...input('s'), meta: meta(Array.from({ length: 800 }, (_, i) => ({ 站点: `站${i}`, 值: i }))) })
      assert.equal(big.truncated, true)
      assert.equal(big.meta.preview.rows.length, 500)
      assert.equal(big.meta.preview.totalRows, 800, '总行数照旧')
      const small = results.record(input('s'))
      assert.equal(small.truncated, undefined)
    } finally { t.cleanup() }
  })

  test('文件损坏、格式不对或对话 id 不符时当作空列表；奇怪的对话 id 写成哈希文件名', () => {
    const t = tempLibrary()
    try {
      const results = new ResultStore(t.store)
      const file = join(t.store.stateDir, sessionFile('s'))
      mkdirSync(join(t.store.stateDir, 'session-results'), { recursive: true })
      writeFileSync(file, '{not json')
      assert.deepEqual(results.list('s'), [])
      writeFileSync(file, JSON.stringify({ format: 'dsa-results/1', sessionId: 'other', results: [{ ref: 'rs_x' }] }))
      assert.deepEqual(results.list('s'), [])
      assert.match(sessionFile('../../etc/passwd'), /^session-results\/h-[0-9a-f]{24}\.json$/)
      assert.equal(sessionFile('ses_01ABC'), 'session-results/ses_01ABC.json')
      assert.throws(() => results.record(input('')), /对话 id/)
    } finally { t.cleanup() }
  })

  test('对话文件超过上限时删最久没写的，不删刚写的', () => {
    const t = tempLibrary()
    try {
      const results = new ResultStore(t.store, { sessions: 3 })
      for (const [i, s] of ['s1', 's2', 's3'].entries()) {
        results.record(input(s))
        const f = join(t.store.stateDir, sessionFile(s))
        utimesSync(f, new Date(1_700_000_000_000 + i * 1000), new Date(1_700_000_000_000 + i * 1000))
      }
      results.record(input('s4'))
      const left = readdirSync(join(t.store.stateDir, 'session-results')).sort()
      assert.deepEqual(left, ['s2.json', 's3.json', 's4.json'])
      assert.equal(existsSync(join(t.store.stateDir, sessionFile('s1'))), false)
    } finally { t.cleanup() }
  })
})

describe('RerunRegistry', () => {
  const recipe = tool => ({ tool, args: {}, baseline: { kind: 'trial' } })

  test('没有 runner、runner 报错或没给结果时返回中文原因，不抛错', async () => {
    const reg = new RerunRegistry({ now: () => new Date('2026-11-02T08:00:00Z') })
    assert.deepEqual(await reg.run(recipe('sql_query')), { ok: false, reason: '这类结果暂时不能重算', at: '2026-11-02T08:00:00.000Z' })
    reg.register('metric_compute', async () => { throw new Error('库中没有指标“x”') })
    assert.equal((await reg.run(recipe('metric_compute'))).reason, '库中没有指标“x”')
    reg.register('score_compute', async () => ({ reason: '2026-11 广州方案里没有「配送准时率」', versionId: 'v2' }))
    const missing = await reg.run(recipe('score_compute'), { versionId: 'v2' })
    assert.equal(missing.ok, false)
    assert.equal(missing.versionId, 'v2')
    reg.register('answer', async () => ({ meta: { kind: 'dsa/render' }, runId: 'run-1', versionId: 'v1' }))
    const ok = await reg.run(recipe('answer'))
    assert.deepEqual({ ok: ok.ok, runId: ok.runId, versionId: ok.versionId, kind: ok.meta.kind }, { ok: true, runId: 'run-1', versionId: 'v1', kind: 'dsa/render' })
  })

  test('runner 返回 600 行的表时只留前 500 行，并标 truncated', async () => {
    const reg = new RerunRegistry({ now: () => new Date('2026-11-03T00:00:00Z') })
    const columns = [{ key: 'name', label: '站点' }, { key: 'value', label: '值' }]
    const big = Array.from({ length: 600 }, (_, i) => ({ name: `站${i}`, value: i }))
    reg.register('metric_compute', async () => ({
      meta: { kind: 'dsa/step' },
      tables: [
        { id: 'tb_big', columns, rows: big },
        { id: 'tb_small', columns, rows: big.slice(0, 3) },
      ],
    }))
    const out = await reg.run(recipe('metric_compute'))
    assert.equal(out.ok, true)
    assert.equal(out.truncated, true)
    assert.equal(out.tables.length, 2)
    assert.equal(out.tables[0].id, 'tb_big')
    assert.deepEqual(out.tables[0].columns, columns)
    assert.equal(out.tables[0].rows.length, 500)
    assert.deepEqual(out.tables[0].rows[0], { name: '站0', value: 0 })
    assert.deepEqual(out.tables[0].rows[499], { name: '站499', value: 499 })
    assert.equal(out.tables[1].id, 'tb_small')
    assert.equal(out.tables[1].rows.length, 3)
    assert.deepEqual(out.tables[1].rows, big.slice(0, 3))
    assert.equal(out.at, '2026-11-03T00:00:00.000Z')
  })

  test('同时最多跑 2 个，其余排队；注销后不再可用', async () => {
    const reg = new RerunRegistry()
    let running = 0, peak = 0
    const dispose = reg.register('metric_compute', async () => {
      running += 1
      peak = Math.max(peak, running)
      await new Promise(resolve => setTimeout(resolve, 20))
      running -= 1
      return { meta: { kind: 'dsa/step' } }
    })
    const outs = await Promise.all(Array.from({ length: 6 }, () => reg.run(recipe('metric_compute'))))
    assert.equal(outs.every(o => o.ok), true)
    assert.equal(peak, 2)
    dispose()
    assert.equal(reg.has('metric_compute'), false)
  })
})
