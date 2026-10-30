// Executors and clause fingerprints (review §6.4.2–4): every committed library's executor clauses are registered;
// a changed sentence flags the run for an engineer, a changed number does not; the engine source keeps no scheme
// number as a literal.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { runCity } from '../../engine/src/index.ts'
import { clauseFingerprint, clauseReview, clauseText, executorObjects, periodDays } from '../../engine/src/executors.ts'
import { CLAUSE_FINGERPRINTS } from '../../engine/src/clause-fingerprints.ts'
import { fingerprints, libraries, registrySource } from '../../scripts/engine/clause-fingerprints.mjs'
import { engineLiterals, numericLiterals } from '../../scripts/engine/numeric-literals.mjs'
import { gz } from './score-helpers.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './score-helpers.mjs'

const sample = JSON.parse(readFileSync(join(ROOT, 'engine/fixtures/sample-city.json'), 'utf8'))

describe('executor clauses', () => {
  test('the registry is current: every library of the index cites only clauses an executor was reviewed against', () => {
    const libs = libraries()
    for (const { city, period, lib } of libs) assert.deepEqual(clauseReview(lib), [], `${period} ${city}：node scripts/engine/clause-fingerprints.mjs`)
    assert.equal(readFileSync(join(ROOT, 'engine/src/clause-fingerprints.ts'), 'utf8'), registrySource(fingerprints(libs)), '登记表里有已不用的指纹：复核后 --write')
  })

  test('every executor of 广州 is bound, overrides and grade rules by kind', () => {
    const executors = executorObjects(gz).map(e => e.executor)
    assert.ok(executors.includes('override:special_day') && executors.includes('grade:monthly') && executors.includes('mark:violation'))
    assert.equal(executors.filter(e => e.startsWith('override:')).length, gz.overrides.length)
    for (const executor of executors) assert.ok(CLAUSE_FINGERPRINTS[executor], executor)
  })

  test('a changed sentence flags the run; a changed number does not', () => {
    assert.equal(runCity(gz, sample).clauseReview, undefined)
    const special = gz.overrides.find(o => o.kind === 'special_day')
    const numbers = structuredClone(gz)
    const block = numbers.sourceBlocks.find(b => /上限120/.test(b.text.replace(/\s/g, '')))
    block.text = block.text.replace('120', '150')
    assert.equal(clauseFingerprint(numbers, special), clauseFingerprint(gz, special), '数字由参数和决策管，不算条款变化')
    const words = structuredClone(gz)
    words.sourceBlocks.find(b => b.id === special.meta.source[0]).text += '（另：当日停运站点不参与特殊日排名）'
    const result = runCity(words, sample)
    assert.deepEqual(result.clauseReview.map(r => [r.executor, r.object]), [['override:special_day', special.id]])
    assert.match(clauseText(words, special), /停运站点/)
  })

  test('period days come from scheme.period', () => {
    assert.equal(periodDays(gz), 31)
    assert.equal(periodDays({ ...gz, scheme: { ...gz.scheme, period: '2026-11' } }), 30)
  })
})

/**
 * Literals allowed in the engine source, by file, with why each is not a scheme number. A scheme number (a day count,
 * a cap, a rate) belongs in the library: a decision-table parameter read from the source text, or a decision patch.
 */
const ALLOWED_LITERALS = {
  'aggregate.ts': { '1e6': '数值显示取 6 位小数', 2: '封顶区间 [下限, 上限] 的长度' },
  'diagnose.ts': { '1e-6': '比较容差', '1e6': '数值显示取 6 位小数', 2: '中位数' },
  'executors.ts': { 16: '指纹取 sha256 前 16 位', 2: '期间 YYYY-MM 的月份捕获组' },
  'grade.ts': { '1e-9': 'EPS', 2: '名次区段的中点', 10000: '比率显示为百分数两位小数' },
  'overrides-grade.ts': { '1e-9': 'EPS', 3: '评级梯第 4 档（极差）的下标 / 调级项得分 −3 表示降至极差', 2: '评级梯第 3 档（合格）的下标' },
  'overrides.ts': { 4: '说明文字里显示 4 位小数', 86400000: '一天的毫秒数', 10: 'ISO 日期 YYYY-MM-DD 的长度', 2: '区间文字的捕获组下标', 3: '区间文字的捕获组下标' },
  'payout.ts': { '1e-9': 'EPS', '1e-7': '分位取整的容差' },
  'reconcile.ts': { '1e-9': 'EPS', 4: '比较前取 4 位小数', 10: '10 的幂', 2: 'CSV 行号（表头占一行）/ 证据只列前两条', '0.01': '对账默认容差（产品设置，可传入）', 3: '证据强度 / 列前三个站名', '0.995': '对账通过线（产品设置，可传入）' },
  'score.ts': { 4: '评级梯缺省为四档时的步数', 2: '改善计分模板的槽位', 3: '改善计分模板的槽位', 5: '改善计分模板的槽位', 6: '改善计分模板每项 6 条规则' },
  'simulate.ts': { '1e-4': '模拟精度', 40: '二分迭代上限', '1e-6': '比较容差', 2: '二分中点 / 杠杆排序', 3: '杠杆排序 / 搜索区间放大倍数', 4: '杠杆排序 / 放大次数上限', 5: '杠杆排序', '1e-12': '单调性判定容差', '0.01': '数值微分步长', '1e-3': '数值微分最小步长', '1e-9': '取整容差', '1e6': '搜索区间上限', 12: '去重键的有效数字', '0.25': '区间采样点', '0.5': '区间采样点', '0.75': '区间采样点', 8: '取整回退次数上限', 6: '显示小数位', 10: '10 的幂' },
  'templates.ts': { '1e-6': '用例比较容差' },
}

describe('engine numeric literals (review §6.4.4)', () => {
  test('the scanner skips comments, strings, templates and regular expressions', () => {
    const found = numericLiterals("const a = 14 // 14 天\nconst b = '60 天'; const c = `${n + 7} 天`; const r = /\\d{4}/; x(31) /* 31 */").map(l => l.value)
    assert.deepEqual(found, [14, 7, 31])
  })

  test('every literal outside 0, 1 and 100 is listed with a reason; a scheme number is not', () => {
    const unlisted = engineLiterals().filter(l => !(l.text in (ALLOWED_LITERALS[l.file] ?? {})))
    assert.deepEqual(unlisted.map(l => `${l.file}:${l.line} ${l.text}  ${l.lineText}`), [], '方案里的数放进库（决策表 parameters 或决策），技术常量写进 ALLOWED_LITERALS 并说明')
    for (const scheme of ['14', '15', '21', '31', '50', '60', '80', '120', '0.5', '0.8']) {
      for (const file of ['aggregate.ts', 'grade.ts', 'overrides.ts', 'overrides-grade.ts', 'payout.ts', 'score.ts']) assert.ok(!(scheme in ALLOWED_LITERALS[file]), `执行方案规则的 ${file} 不应放行方案数 ${scheme}`)
    }
  })
})
