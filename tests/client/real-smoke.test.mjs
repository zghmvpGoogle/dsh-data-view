// F5.1 真实数据冒烟的判定（client-ui/scripts/real-smoke-lib.mjs）：只测解析和判定，页面在本机真实库上跑。
// 例子里的数是虚构的。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { englishErrors, judgeStage, numberProblem, tableCells, verdict } from '../../client-ui/scripts/real-smoke-lib.mjs'

test('数字按 4.11：千分位、负号、百分数位数；编号日期不当数字', () => {
  for (const ok of ['1,234.50', '85.3', '96.25%', '0.045%', '−0.85', '+1.2', '12.35 万', '—', '2026-10', 'G001', 'run-0123456789ab', '12 分钟', '0.00']) {
    assert.equal(numberProblem(ok), null, ok)
  }
  assert.equal(numberProblem('1234.50'), 'no-grouping')
  assert.equal(numberProblem('-0.85'), 'ascii-minus')
  assert.equal(numberProblem('96.2%'), 'percent-decimals')
  assert.equal(numberProblem('0.931245'), 'too-many-decimals')
  assert.equal(numberProblem('12,34'), 'bad-grouping')
})

test('英文报错只认错误形状，不误伤正文英文', () => {
  assert.deepEqual(englishErrors('考核结果\nTypeError: Cannot read properties of undefined'), ['TypeError: Cannot read properties of undefined'])
  assert.deepEqual(englishErrors('connect ECONNREFUSED 127.0.0.1:5432'), ['connect ECONNREFUSED 127.0.0.1:5432'])
  assert.deepEqual(englishErrors('数据来源 主数据库 · PostgreSQL 16 · SQL 查询'), [])
})

test('一个阶段：取数时间、不完整提示、计算过程、页面错误', () => {
  const good = judgeStage({ name: '考核结果', text: '数据取于 09:30\n结果不完整', cells: ['85.3'], pageErrors: [], expect: { fetched: true, partial: true } })
  assert.deepEqual(good, { stage: '考核结果', passed: true, findings: [] })
  const bad = judgeStage({ name: '考核结果', text: '结果不完整', cells: ['1234', '-1.0', '1234'], pageErrors: ['x'], expect: { fetched: true, partial: false } })
  assert.deepEqual(bad.findings.map(f => `${f.rule}×${f.count}`).sort(), ['no-fetched-time×1', 'number:ascii-minus×1', 'number:no-grouping×2', 'pageerror×1', 'unexpected-partial-notice×1'])
  assert.equal(judgeStage({ name: '站点详情', text: '', cells: [], pageErrors: [], traceOpened: false, expect: { trace: true } }).findings[0].rule, 'trace-not-opened')
})

test('结论只写阶段和规则名，不带页面内容', () => {
  const result = verdict([
    { name: '总览', text: '广州 2026-10', cells: [], pageErrors: [] },
    { name: '考核结果', text: '某站 1234', cells: ['1234'], pageErrors: [] },
  ])
  assert.equal(result.passed, false)
  assert.deepEqual(result.reasons, ['考核结果: number:no-grouping ×1'])
  assert.deepEqual(result.stages, [{ stage: '总览', passed: true }, { stage: '考核结果', passed: false }])
  assert.equal(JSON.stringify(result).includes('某站'), false)
})

test('对话页的表格行（制表符分隔）也按 4.11 判，负号用 ASCII “-” 要报出来', () => {
  // 合成数据
  const text = '结论一句话\n站点\t总分\t距安全线\n甲站\t70.6 分\t-4.4\n乙站\t85.1 分\t+10.1\n'
  assert.deepEqual(tableCells(text), ['站点', '总分', '距安全线', '甲站', '70.6 分', '-4.4', '乙站', '85.1 分', '+10.1'])
  assert.deepEqual(judgeStage({ name: '对话/x', text, cells: tableCells(text) }).findings, [{ rule: 'number:ascii-minus', count: 1 }])
})
