// F2.4 来源标注收敛：同一个来源在考核结果、右侧结果、看板、追溯、版本影响、总览上得到相同的标签和横幅文字；
// 旧会话里没有 provenance 字段的卡片照旧能显示。合成数据的例子只是标签文字，不是真实结果。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  mergeProvenance, provenanceFrom, provenanceOfMeta, provenanceOfRun, provenanceOfStatus, provenanceTone, provenanceView, unrealText,
} from '../../client-ui/src/client/parts/provenance.ts'
import { sourceBanner } from '../../client-ui/src/client/library/overview/source.ts'
import { summaryWithoutSource } from '../../client-ui/src/client/parts/readable.ts'

const now = new Date('2026-11-04T10:00:00')
const run = { source: 'warehouse', label: '合成数仓 · 广州 · 60 个站点', synthetic: true, fetchedAt: '2026-11-04T09:30:00', partial: null, settlement: null }
const meta = { provenance: { kind: 'synthetic', label: '合成数仓', fetchedAt: '2026-11-04T09:30:00', baseline: 'trial' } }
const status = { kind: 'warehouse', label: '合成数仓', synthetic: true }

test('同一来源在各面上标签、横幅、取数时间相同', () => {
  const views = [provenanceOfRun(run), provenanceOfMeta(meta), mergeProvenance([provenanceOfMeta(meta), provenanceOfRun(run)])]
    .map(p => provenanceView(p, now))
  for (const view of views) {
    assert.equal(view.kind, 'synthetic')
    assert.equal(view.tag, '合成数据')
    assert.equal(view.phrase, '合成数仓（不是真实经营数据）')
    assert.equal(view.fetched, '数据取于 09:30')
  }
  assert.equal(provenanceView(provenanceOfStatus(status), now).phrase, '合成数仓（不是真实经营数据）')
  assert.equal(unrealText(provenanceOfRun(run)), '合成数据，不是真实结果')
  assert.equal(sourceBanner({ ...status, error: null }).text, unrealText(provenanceOfRun(run)))
})

test('样例胜过合成，真实数仓没有横幅、色调中性', () => {
  assert.equal(mergeProvenance([provenanceOfStatus({ kind: 'sample', label: '', synthetic: false }), provenanceOfRun(run)]).kind, 'sample')
  const real = provenanceOfRun({ source: 'warehouse', label: '主数据库 · 广州', synthetic: false })
  assert.equal(real.kind, 'warehouse')
  assert.equal(unrealText(real), null)
  assert.equal(provenanceTone(real), 'neutral')
  assert.equal(provenanceTone(provenanceOfRun(run)), 'warn')
  assert.equal(sourceBanner({ kind: 'warehouse', synthetic: false, error: null }), null)
  assert.equal(provenanceView(real, now).phrase, '主数据库')
})

test('旧卡片只有 dataSource 文字时照旧读出来源', () => {
  assert.equal(provenanceOfMeta({ dataSource: '样例数据（engine/fixtures/sample-city.json，20 个站点）' }).kind, 'sample')
  assert.equal(provenanceOfMeta({ dataSource: '合成数仓' }).kind, 'synthetic')
  assert.equal(provenanceOfMeta({ dataSource: '经营数仓' }).kind, 'warehouse')
  assert.equal(provenanceFrom({ label: '' }).kind, 'custom')
  assert.equal(provenanceOfMeta({}), null)
})

test('摘要里重复来源的片段去掉', () => {
  assert.equal(summaryWithoutSource('广州 · 合成数仓 · 60 个站点', '合成数仓'), '广州 · 60 个站点')
  assert.equal(summaryWithoutSource('广州 · 样例数据', '样例数据'), '广州')
})
