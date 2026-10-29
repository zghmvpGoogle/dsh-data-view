// Overview tiles, header copy, and release-step wording.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { deriveBlockers } from '../../client-ui/src/client/library/overview/blockers.ts'
import {
  caseCard, confirmCard, coverageOf, extractedWhen, extractorText, historyGate, issueCard, mappingTile, periodParts, readableGateDetail,
  reconcileGate, reconcileTile, reviewCard, schemeStatus, sourceBanner, sourceFileText,
} from '../../client-ui/src/client/library/overview/source.ts'

function chars(text) {
  return Array.from(text).length
}

function assertNote(tile) {
  assert.ok(chars(tile.sub) <= 20, `${tile.label}: ${tile.sub}`)
  assert.doesNotMatch(`${tile.label} ${tile.value} ${tile.sub}`, /data\/|apply-decisions|\.mjs|dsa-subagent|求值器/)
}

const model = { measures: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }, { id: 'c', name: '丙' }] }
const status = (over = {}) => ({
  kind: 'warehouse', label: '合成数仓', synthetic: true, note: '', error: null,
  mappings: { total: 3, measures: 2, verified: 1, file: null, measureIds: [{ id: 'a', verified: true }, { id: 'b', verified: false }, { id: 'zzz', verified: true }] },
  ...over,
})

test('样例数据或读取失败时没有覆盖信息，映射卡片说明未接数据源', () => {
  assert.equal(coverageOf(model, null), null)
  assert.equal(coverageOf(model, { ...status(), kind: 'sample' }), null)
  assert.equal(coverageOf(model, status({ error: '连不上' })), null)
  const template = mappingTile({ measures: 3, mapped: 1, mappingKnown: true }, null)
  assert.equal(template.sub, '还没接上数据源')
  assert.equal(template.value, '1 / 3')
  assertNote(template)
  const unknown = mappingTile({ measures: 3, mapped: 0, mappingKnown: false }, null)
  assert.equal(unknown.value, '—')
  assert.equal(unknown.sub, '还没有字段映射')
  assertNote(unknown)
})

test('接数仓时按库的度量算覆盖，库外的映射不算', () => {
  const coverage = coverageOf(model, status())
  assert.deepEqual(coverage, { label: '合成数仓', synthetic: true, covered: 2, verified: 1, total: 3, missing: ['丙'] })
  const tile = mappingTile({ measures: 3, mapped: 0, mappingKnown: true }, coverage)
  assert.equal(tile.value, '2 / 3')
  assert.equal(tile.sub, '缺 1 个（合成）')
  assert.equal(tile.tone, 'warn')
  assertNote(tile)
  const full = coverageOf({ measures: model.measures.slice(0, 1) }, status({ synthetic: false, label: '经营数仓' }))
  const fullTile = mappingTile({ measures: 1, mapped: 1, mappingKnown: true }, full)
  assert.equal(fullTile.tone, 'ok')
  assert.equal(fullTile.sub, '都已核对')
  const syntheticFull = coverageOf({ measures: model.measures.slice(0, 1) }, status())
  assert.equal(mappingTile({ measures: 1, mapped: 1, mappingKnown: true }, syntheticFull).sub, '已验证 1（合成）')
})

test('对账：样例和合成数据不算达标，门禁保持进行中', () => {
  const base = { createdAt: '2026-10-18T00:00:00Z', agreed: 60, stations: 60, rate: 1, passed: true }
  const none = reconcileTile(undefined)
  assert.equal(none.value, '—')
  assert.equal(none.sub, '还没有对账')
  assertNote(none)
  const synthetic = reconcileTile({ ...base, source: 'warehouse', synthetic: true })
  assert.equal(synthetic.value, '100.00%')
  assert.match(synthetic.sub, /合成数据，只验工具/)
  assert.equal(synthetic.tone, 'warn')
  assertNote(synthetic)
  assert.equal(reconcileGate({ ...base, source: 'warehouse', synthetic: true }).state, 'active')
  assert.match(reconcileGate({ ...base, source: 'warehouse', synthetic: true }).detail, /合成数据，只验工具/)
  assert.equal(reconcileGate({ ...base, source: 'sample' }).state, 'active')
  assert.equal(reconcileGate({ ...base, source: 'warehouse' }).state, 'done')
  assert.equal(reconcileTile({ ...base, source: 'warehouse', passed: false, rate: 0.9 }).tone, 'bad')
  assert.equal(reconcileTile({ ...base, source: 'warehouse', passed: false, rate: 0.9 }).sub, '还没达到标准')
  // The library stepper keeps the same pass / in-progress judgment, without the rate.
  assert.equal(historyGate(undefined).state, 'todo')
  assert.equal(historyGate(undefined).detail, '')
  assert.equal(historyGate({ ...base, source: 'warehouse', synthetic: true }).state, 'active')
  assert.equal(historyGate({ ...base, source: 'sample' }).state, 'active')
  assert.equal(historyGate({ ...base, source: 'warehouse' }).state, 'done')
  assert.equal(historyGate({ ...base, source: 'warehouse', passed: false, rate: 0.9 }).state, 'active')
  assert.equal(historyGate({ ...base, source: 'warehouse' }).detail, '')
  assert.doesNotMatch(historyGate({ ...base, source: 'warehouse', synthetic: true }).detail, /%|一致/)
})

test('总览卡片说明不超过 20 字，大数字不写未对账', () => {
  for (const tile of [
    confirmCard(true, 17),
    confirmCard(false, 17),
    confirmCard(false, 0),
    issueCard(0, 0),
    issueCard(4, 0),
    issueCard(12, 2),
    reviewCard(0, 17),
    reviewCard(3, 17),
    caseCard({ total: 0, executable: 0, passed: 0 }),
    caseCard({ total: 10, executable: 4, passed: 4 }),
    caseCard({ total: 10, executable: 10, passed: 8 }),
    caseCard({ total: 10, executable: 10, passed: 10 }),
  ]) assertNote(tile)
  assert.equal(confirmCard(true, 17).sub, '口径暂定，待人工核对')
  assert.equal(issueCard(3, 1).value, '3')
  assert.deepEqual([issueCard(0, 0, 7).label, issueCard(0, 0, 7).value], ['待审疑点', '7'])
  assertNote(issueCard(0, 0, 7))
  assert.notEqual(reconcileTile(undefined).value, '未对账')
})

test('页头第二行、状态标签和来源不出现内部名', () => {
  assert.deepEqual(periodParts({ from: '2026-10-01', to: '2026-10-31' }, { weight: 9, adjust: 6, grade: 2 }), [
    '考核周期 10-01 至 10-31',
    '9 个权重项',
    '6 个调分项',
    '2 个调级项',
  ])
  assert.equal(periodParts({ from: '2026-12-01', to: '2027-01-31' }, { weight: 1, adjust: 0, grade: 0 })[0], '考核周期 2026-12-01 至 2027-01-31')
  assert.equal(extractorText('dsa-subagent'), '自动抽取')
  assert.equal(extractorText('DSA-Subagent'), '自动抽取')
  assert.equal(extractorText(''), '自动抽取')
  assert.equal(extractorText('张三'), '张三')
  assert.equal(sourceFileText('data/library/foo/方案.pdf'), '方案.pdf')
  assert.equal(sourceFileText('广州_2026年10月合作商站点考核方案.pdf'), '广州_2026年10月合作商站点考核方案.pdf')
  assert.equal(sourceFileText(''), '方案原文')
  assert.equal(extractedWhen('2026-10-17'), '2026-10-17')
  assert.equal(extractedWhen(''), '时间未知')
  assert.match(extractedWhen('2026-10-17T13:44:36.742Z'), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  for (const state of ['current', 'draft', 'archived', 'other']) {
    for (const provisional of [true, false]) {
      const status = schemeStatus(state, provisional)
      assert.ok(chars(status.text) <= 6, status.text)
      assert.ok(['ok', 'warn', 'neutral'].includes(status.tone))
    }
  }
  assert.equal(schemeStatus('current', true).text, '代确认')
  assert.equal(schemeStatus('archived', true).text, '暂定只读')
  assert.equal(schemeStatus('archived', false).text, '归档只读')
})

test('来源横幅只在样例、合成或失败时出现，不含路径', () => {
  assert.equal(sourceBanner(null), null)
  assert.equal(sourceBanner({ kind: 'warehouse', synthetic: false, error: null }), null)
  assert.equal(sourceBanner({ kind: 'sample', synthetic: false, error: null }).kind, 'sample')
  assert.match(sourceBanner({ kind: 'warehouse', synthetic: true, error: null }).text, /合成数据/)
  const failed = sourceBanner({ kind: 'warehouse', synthetic: true, error: 'data/library/x.json' })
  assert.equal(failed.kind, 'custom')
  assert.doesNotMatch(failed.text, /data\/library|\.json/)
})

test('门禁说明去掉内部抽取名', () => {
  assert.equal(readableGateDetail('2026-10-17 · dsa-subagent'), '2026-10-17 · 自动抽取')
  assert.equal(readableGateDetail('未对账'), '还没有对账')
  assert.equal(readableGateDetail('已映射 5 / 8 · 已验证 0 · 合成数据上验证 5'), '已映射 5/8，合成数据上验证 5')
  assert.equal(readableGateDetail('已映射 5 / 8 · 已验证 5'), '已映射 5/8，已验证 5')
  assert.equal(readableGateDetail('已验证 0 · 映射数据未接入'), '还没接入映射')
  assert.doesNotMatch(readableGateDetail('dsa-subagent'), /subagent/i)
})

test('发布前说明不出现路径和脚本名', () => {
  const blockers = deriveBlockers({
    kpi: {
      provisional: true, resolved: 4, issuesPending: 3, tests: { total: 2, executable: 1, passed: 1 },
      lowConf: 1, minConf: 0.42, measures: 2, mapped: 1, mappingKnown: true,
    },
    issues: [],
    deviations: [{ before: '甲', after: '乙', targets: ['丙'], reason: '改 data/library/decisions/2026-10.json 后再运行 node scripts/library/apply-decisions.mjs <城市>' }],
    templates: [{ name: '分段线性', evaluator: false }, { name: 'piecewise_linear', evaluator: true }],
    decisionsFile: 'data/library/decisions/2026-10.json',
  }, null)
  const text = blockers.map(blocker => `${blocker.tag} ${blocker.title} ${blocker.detail}`).join('\n')
  assert.doesNotMatch(text, /data\/library|apply-decisions|\.mjs|scripts\//)
  const pending = blockers.find(blocker => blocker.tag === '待审')
  assert.equal(pending.title, '3 条疑点待审')
  assert.match(pending.detail, /审核队列/)
  const none = deriveBlockers({ kpi: { provisional: false, resolved: 4, issuesPending: 0, tests: { total: 0, executable: 0, passed: 0 }, lowConf: 0, minConf: 1, measures: 0, mapped: 0, mappingKnown: true }, issues: [], deviations: [], templates: [] }, null)
  assert.equal(none.find(blocker => blocker.tag === '待审'), undefined)
  const deviation = blockers.find(blocker => blocker.tag === '偏离')
  assert.match(deviation.detail, /影响丙/)
  assert.match(deviation.detail, /审核队列/)
  assert.doesNotMatch(deviation.detail, /改\s*后|理由：。/)
  for (const blocker of blockers) assert.ok(chars(blocker.tag) <= 6, blocker.tag)
})

test('合成数据不再把考核结果放进发布前事项', () => {
  const blockers = deriveBlockers({
    kpi: {
      provisional: false, resolved: 0, tests: { total: 1, executable: 1, passed: 1 },
      lowConf: 0, minConf: 1, measures: 1, mapped: 1, mappingKnown: true,
    },
    issues: [],
    deviations: [],
    templates: [],
    decisionsFile: '',
  }, { label: '合成数仓', synthetic: true, covered: 1, verified: 1, total: 1, missing: [] })
  const text = blockers.map(blocker => `${blocker.title} ${blocker.action} ${blocker.go.view}`).join('\n')
  assert.doesNotMatch(text, /考核结果|results/)
  assert.equal(blockers.some(blocker => blocker.title === '当前是合成数据'), false)
})

test('总览和页头字号只用 token，不写死颜色', () => {
  const files = [
    'client-ui/src/client/library/LibraryPage.module.css',
    'client-ui/src/client/library/overview/OverviewView.module.css',
    'client-ui/src/client/library/common/Gates.module.css',
  ]
  for (const file of files) {
    const css = readFileSync(file, 'utf8')
    assert.doesNotMatch(css, /font-size:\s*\d/, file)
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|\brgb\(|\bhsl\(/, file)
  }
})

test('映射验证记录：真实数据、合成数据、未通过、没有记录', async () => {
  const { verificationOf } = await import('../../client-ui/src/client/library/data/derive.ts')
  assert.deepEqual(verificationOf('verified'), { passed: true, synthetic: false, text: '已验证' })
  const synthetic = verificationOf({ state: 'verified', dataset: 'synthetic-warehouse', at: '2026-10', rows: 62, nulls: 0, matchesTruth: true })
  assert.equal(synthetic.passed, true)
  assert.equal(synthetic.synthetic, true)
  assert.equal(synthetic.text, '在合成数仓上验证（2026-10，62 行，空值 0，与真值一致）')
  assert.match(verificationOf({ state: 'failed', dataset: 'synthetic-warehouse' }).text, /^未通过：/)
  assert.equal(verificationOf(undefined), null)
})
