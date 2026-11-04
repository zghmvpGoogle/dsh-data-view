// F2.1（docs/foundation-plan.md，docs/ui-guidelines.md 4.11）：数字格式表逐行的用例；扫描测试保证 format.ts 之外
// 不再自己写 toFixed / toLocaleString / Intl.NumberFormat。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import {
  formatCount, formatDelta, formatMinutes, formatMoney, formatMoneyShort, formatNumber, formatPlain, formatRatio, formatScore, formatValue,
  inferUnit, MISSING, parseFormatted,
} from '../../fixtures/src/format.ts'

test('分数 1 位小数', () => {
  assert.equal(formatScore(85.25), '85.3')
  assert.equal(formatScore(100), '100.0')
  assert.equal(formatScore(null), MISSING)
})

test('金额 2 位小数、1,000 起千分位；指标卡 1 万起写万', () => {
  assert.equal(formatMoney(1234.5), '1,234.50')
  assert.equal(formatMoney(999.999), '1,000.00')
  assert.equal(formatMoney(12.3), '12.30')
  assert.equal(formatMoneyShort(123456), '12.35 万')
  assert.equal(formatMoneyShort(9999), '9,999.00')
  assert.equal(formatMoney(-1234.5), '−1,234.50')
})

test('比率：百分数 2 位小数，小于 0.1% 时 3 位', () => {
  assert.equal(formatRatio(0.9625), '96.25%')
  assert.equal(formatRatio(0.00045), '0.045%')
  assert.equal(formatRatio(0), '0.00%')
  assert.equal(formatRatio(1), '100.00%')
})

test('计数整数、1,000 起千分位；时长 2 位 + 分钟', () => {
  assert.equal(formatCount(12480), '12,480')
  assert.equal(formatCount(999), '999')
  assert.equal(formatMinutes(31.254), '31.25 分钟')
  assert.equal(formatMinutes(31.254, true), '31.25')
})

test('差值带符号、负号用 −，比率的差用百分点', () => {
  assert.equal(formatDelta(1.2, 'score'), '+1.2 分')
  assert.equal(formatDelta(-0.85, 'plain'), '−0.85')
  assert.equal(formatDelta(0.0035, 'ratio'), '+0.35 个百分点')
  assert.equal(formatDelta(-1234.5, 'money'), '−1,234.50 元')
  assert.equal(formatDelta(0, 'count'), '0')
})

test('算不出一律 —；单位在表头时单元格只写数', () => {
  for (const v of [null, undefined, Number.NaN, Infinity]) assert.equal(formatValue(v, 'ratio'), MISSING)
  assert.equal(formatValue(1234.5, 'yuan'), '1,234.50 元')
  assert.equal(formatValue(1234.5, 'yuan', { bare: true }), '1,234.50')
  assert.equal(formatValue(85.25, 'point'), '85.3 分')
  assert.equal(formatValue(1204, 'order', { count: '单' }), '1,204 单')
  assert.equal(formatValue(0.1234567, null), '0.1235')
  assert.equal(formatPlain(2026), '2,026', '年份不要当数字写：调用方不要把编号、年份交给 format')
})

test('没有单位的列按取值和表头推断', () => {
  assert.equal(inferUnit([1, 2, 3], '订单数'), 'count')
  assert.equal(inferUnit([0.12, 0.5], '超时占比'), 'ratio')
  assert.equal(inferUnit([0.12, 1.5], '超时占比'), 'plain')
  assert.equal(inferUnit([1.5, 2], '时长'), 'plain')
  assert.equal(inferUnit([], 'x'), 'plain')
})

test('写出的数能原样读回（评测和回复核对用）', () => {
  for (const [text, v] of [['1,234.50', 1234.5], ['96.25%', 0.9625], ['−0.85', -0.85], ['12.35 万', 123500], ['12,480 单', 12480]]) {
    assert.ok(Math.abs(parseFormatted(text) - v) < 1e-9, text)
  }
  assert.equal(parseFormatted('—'), null)
  assert.equal(formatNumber(1.005, 2), '1.01', '十进制四舍五入')
})

// 扫描：tools/src、client-ui/src 里 format.ts 之外不许出现这些写法。放行表每条写理由。
const ALLOW = new Map([
  ['tools/src/column-formula.ts', '数一个值的小数位（placesOfValue），不是显示'],
  ['client-ui/src/client/library/data/names.ts', '数值取整（trim）后参与比较，不是显示'],
  ['client-ui/src/client/library/data/derive-tests.ts', '用例对比前把浮点误差抹平，不是显示'],
])
const REPO = join(import.meta.dirname, '../..')
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(full)
  }
  return out
}

test('format.ts 之外不自己格式化数字', () => {
  const bad = []
  for (const root of ['tools/src', 'client-ui/src']) {
    for (const file of walk(join(REPO, root))) {
      const rel = relative(REPO, file)
      if (ALLOW.has(rel)) continue
      const text = readFileSync(file, 'utf8')
      if (/\.toFixed\(|\.toLocaleString\(|Intl\.NumberFormat/.test(text)) bad.push(rel)
    }
  }
  assert.deepEqual(bad, [])
})
