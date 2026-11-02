// A reply card opens the right-hand preview even when its numbers are a free query, not an engine run.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { previewFromMeta } from '../../client-ui/src/client/board/from-meta.ts'

test('a render table without a run id still becomes the preview', () => {
  const target = previewFromMeta('render', {
    kind: 'dsa/render',
    scheme: '广州 2026-10',
    batch: '数仓',
    conclusion: { text: '准时率 {率}', numbers: { 率: { v: 0.9668, text: '96.68%', tag: 'temporary' } } },
    evidence: [{
      type: 'table',
      title: '各站达成',
      resultId: 'sql_1',
      columns: [{ key: '站点', label: '站点' }, { key: '率', label: '准时率' }],
      rows: [{ 站点: '淘金站', 率: { v: 0.95, text: '95%', tag: 'temporary' } }],
      totalRows: 1,
    }],
    assumptions: [],
    risks: [],
    traces: {},
    traceIds: [],
  })
  assert.equal(target.title, '各站达成')
  assert.equal(target.runId, undefined)
  assert.equal(target.preview.conclusion, '准时率 96.68%')
  assert.deepEqual(target.preview.rows, [{ 站点: '淘金站', 率: '95%' }])
})

test('a metric compute with a run id opens that run', () => {
  const target = previewFromMeta('metric_compute', {
    kind: 'dsa/step',
    tool: 'metric_compute',
    summary: '配送准时率',
    status: 'ok',
    facts: [],
    traces: {},
    runId: 'run-abc',
  })
  assert.equal(target.runId, 'run-abc')
  assert.equal(target.title, '配送准时率')
})
