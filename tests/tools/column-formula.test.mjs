// Column formula parse, display and row check (tools/src/column-formula.ts).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { checkFormula, displayTolerance, evaluateRow, formulaDisplay, formulaOrder, parseFormula } from '../../tools/src/column-formula.ts'

const must = text => {
  const r = parseFormula(text)
  assert.equal(r.ok, true, r.ok ? '' : r.error)
  if (!r.ok) throw new Error(r.error)
  return r.formula
}

const bad = text => {
  const r = parseFormula(text)
  assert.equal(r.ok, false, text)
  if (r.ok) throw new Error(text)
  return r.error
}

const join = (formula, resolve = () => null) => formulaDisplay(formula, resolve).map(t => t.text).join('')

const shown = (text, resolve) => join(must(text), resolve)

/** @param {Record<string, (number | null)[]>} columns */
function colEnv(columns, rows) {
  const n = rows ?? Object.values(columns)[0]?.length ?? 0
  return {
    rows: n,
    value(ref, row) {
      if (!Object.hasOwn(columns, ref)) return undefined
      const col = columns[ref]
      if (!col || row < 0 || row >= col.length) return undefined
      return col[row]
    },
  }
}

const col = name => ({ column: name })

describe('parseFormula', () => {
  test('operators, precedence and left associativity', () => {
    assert.deepEqual(must('{a} + {b} * {c}').ast, { op: 'add', args: [{ ref: 'a' }, { op: 'mul', args: [{ ref: 'b' }, { ref: 'c' }] }] })
    assert.deepEqual(must('{a} * {b} + {c}').ast, { op: 'add', args: [{ op: 'mul', args: [{ ref: 'a' }, { ref: 'b' }] }, { ref: 'c' }] })
    assert.deepEqual(must('{a} - {b} - {c}').ast, { op: 'sub', args: [{ op: 'sub', args: [{ ref: 'a' }, { ref: 'b' }] }, { ref: 'c' }] })
    assert.deepEqual(must('{a} / {b} / {c}').ast, { op: 'div', args: [{ op: 'div', args: [{ ref: 'a' }, { ref: 'b' }] }, { ref: 'c' }] })
    assert.deepEqual(must('({a} + {b}) * {c}').ast, { op: 'mul', args: [{ op: 'add', args: [{ ref: 'a' }, { ref: 'b' }] }, { ref: 'c' }] })
    assert.deepEqual(must('1 - {超时} / {推配}').ast, { op: 'sub', args: [{ const: 1 }, { op: 'div', args: [{ ref: '超时' }, { ref: '推配' }] }] })
    assert.deepEqual(must('{a} * {b} * {c}').ast, { op: 'mul', args: [{ op: 'mul', args: [{ ref: 'a' }, { ref: 'b' }] }, { ref: 'c' }] })
  })

  test('unicode operators, fullwidth parentheses and comma', () => {
    assert.deepEqual(must('{a} − {b} × {c}').ast, must('{a} - {b} * {c}').ast)
    assert.deepEqual(must('{a} ÷ {b}').ast, must('{a} / {b}').ast)
    assert.deepEqual(must('（{a} + {b}） × {c}').ast, must('({a} + {b}) * {c}').ast)
    assert.deepEqual(must('min（{a}，{b}，{c}）').ast, { op: 'min', args: [{ ref: 'a' }, { ref: 'b' }, { ref: 'c' }] })
    assert.deepEqual(must('min ( {a} , {b} )').ast, must('min({a},{b})').ast)
  })

  test('unary minus, decimals and numbers', () => {
    assert.deepEqual(must('-{a}').ast, { op: 'neg', args: [{ ref: 'a' }] })
    assert.deepEqual(must('−{a} + -{b}').ast, { op: 'add', args: [{ op: 'neg', args: [{ ref: 'a' }] }, { op: 'neg', args: [{ ref: 'b' }] }] })
    assert.deepEqual(must('{a}*-{b}').ast, { op: 'mul', args: [{ ref: 'a' }, { op: 'neg', args: [{ ref: 'b' }] }] })
    assert.deepEqual(must('-({a} + {b})').ast, { op: 'neg', args: [{ op: 'add', args: [{ ref: 'a' }, { ref: 'b' }] }] })
    assert.deepEqual(must('-1.5').ast, { op: 'neg', args: [{ const: 1.5 }] })
    assert.deepEqual(must('.5 + 2').ast, { op: 'add', args: [{ const: 0.5 }, { const: 2 }] })
    assert.deepEqual(must('--1').ast, { op: 'neg', args: [{ op: 'neg', args: [{ const: 1 }] }] })
  })

  test('target prefix is the text left of a top-level equals, not an expression', () => {
    const named = must('与上月差 = {本月配送准时率} − {上月配送准时率}')
    assert.equal(named.target, '与上月差')
    assert.deepEqual(named.refs, ['本月配送准时率', '上月配送准时率'])
    assert.equal(must('{a} + 1').target, undefined)
    assert.equal(must('  差  = {a}').target, '差')
    assert.equal(must('差＝{a}').target, '差')
    assert.equal(shown('差＝{a}'), '差 = a')
    assert.equal(must('1+2 = {a}').target, '1+2')
    assert.equal(must('{a} = {b}').target, '{a}')
    // Equals inside braces is part of the name, not a target separator.
    const inner = must('{a=b} + {sql_1:超时单量} + {准时率@run-abc}')
    assert.equal(inner.target, undefined)
    assert.deepEqual(inner.refs, ['a=b', 'sql_1:超时单量', '准时率@run-abc'])
  })

  test('functions, aggregates, trimmed distinct refs in appearance order', () => {
    assert.deepEqual(must('abs({a} - {b})').ast, { op: 'abs', args: [{ op: 'sub', args: [{ ref: 'a' }, { ref: 'b' }] }] })
    assert.deepEqual(must('max(abs({a}), min({b}, 0))').ast, {
      op: 'max',
      args: [{ op: 'abs', args: [{ ref: 'a' }] }, { op: 'min', args: [{ ref: 'b' }, { const: 0 }] }],
    })
    assert.deepEqual(must('sum({金额})').ast, { agg: 'sum', ref: '金额' })
    assert.deepEqual(must('avg({金额})').ast, { agg: 'avg', ref: '金额' })
    assert.deepEqual(must('median({金额})').ast, { agg: 'median', ref: '金额' })
    assert.deepEqual(must('count({金额})').ast, { agg: 'count', ref: '金额' })
    assert.deepEqual(must('sum(({金额}))').ast, { agg: 'sum', ref: '金额' })
    assert.deepEqual(must('{min}').ast, { ref: 'min' })
    const refs = must('max({c}, sum({a}), {b}) + avg({b}) + { 金额 }')
    assert.deepEqual(refs.refs, ['c', 'a', 'b', '金额'])
    assert.deepEqual(must('{ a } + {a}').refs, ['a'])
  })

  test('syntax errors name the position and the nearby text', () => {
    const paren = bad('({a} + {b}')
    assert.match(paren, /第 \d+ 个字符附近：缺少右括号/)
    assert.match(paren, /附近是「/)
    assert.match(bad('{abc'), /第 1 个字符附近：缺少右花括号/)
    assert.match(bad('{}'), /花括号里缺少列名/)
    assert.match(bad(''), /第 1 个字符附近：缺少表达式/)
    assert.match(bad('差 ='), /缺少表达式/)
    assert.match(bad('= {a}'), /等号左边缺少结果名/)
    assert.match(bad('1.'), /小数点后缺少数字/)
    assert.equal(bad('@'), '第 1 个字符附近：无法识别的符号「@」')
    const at = '{a} @ {b}'.indexOf('@')
    assert.match(bad('{a} @ {b}'), new RegExp(`第 ${at + 1} 个字符附近：多余的内容「@」`))
    assert.match(bad('foo({a})'), /未知函数「foo」/)
    assert.match(bad('SUM({a})'), /未知函数「SUM」.*min、max、abs、sum、avg、median、count/)
    assert.match(bad('min {a}'), /函数「min」后面缺少括号/)
    assert.match(bad('bar'), /未知的写法「bar」/)
    assert.match(bad('sum({a} + {b})'), /sum 的参数必须正好是一个 \{列名\}/)
    assert.match(bad('sum({a}, {b})'), /sum 的参数必须正好是一个 \{列名\}/)
    assert.match(bad('avg(abs({a}))'), /avg 的参数必须正好是一个 \{列名\}/)
    assert.match(bad('abs()'), /abs 只接受一个参数/)
    assert.match(bad('abs({a}, {b})'), /abs 只接受一个参数/)
    assert.match(bad('min()'), /min 至少需要一个参数/)
    assert.match(bad('max()'), /max 至少需要一个参数/)
    assert.match(bad('count()'), /count 的参数必须正好是一个 \{列名\}/)
    assert.match(bad('{a} {b}'), /多余的内容/)
    assert.match(bad('1 +'), /缺少表达式/)
    assert.match(bad('+{a}'), /无法识别的符号「\+」/)
    assert.match(bad('()'), /括号里缺少表达式/)
    assert.doesNotThrow(() => parseFormula('(((('))
    // Position is a character index, not a byte index, after a Chinese prefix.
    const text = '与上月差 = @'
    assert.match(bad(text), new RegExp(`第 ${text.indexOf('@') + 1} 个字符附近`))
  })
})

describe('formulaDisplay', () => {
  test('canonical operators, target, and brackets only where precedence needs them', () => {
    assert.equal(shown('{a} - {b}'), 'a − b')
    assert.equal(shown('{a} * {b}'), 'a × b')
    assert.equal(shown('{a} / {b}'), 'a ÷ b')
    assert.equal(shown('{a} + {b}'), 'a + b')
    assert.equal(shown('-{a}'), '−a')
    assert.equal(shown('-1.5'), '−1.5')
    assert.equal(shown('--1'), '−−1')
    assert.equal(shown('-({a} + {b})'), '−(a + b)')
    assert.equal(shown('{a} + ({b} + {c})'), 'a + b + c')
    assert.equal(shown('{a} - ({b} + {c})'), 'a − (b + c)')
    assert.equal(shown('{a} - ({b} - {c})'), 'a − (b − c)')
    assert.equal(shown('{a} - {b} - {c}'), 'a − b − c')
    assert.equal(shown('{a} / ({b} / {c})'), 'a ÷ (b ÷ c)')
    assert.equal(shown('{a} / {b} / {c}'), 'a ÷ b ÷ c')
    assert.equal(shown('({a} - {b} - {c}) / {a}'), '(a − b − c) ÷ a')
    assert.equal(shown('{a} * ({b} / {c})'), 'a × (b ÷ c)')
    assert.equal(shown('{a} / {b} * {c}'), 'a ÷ b × c')
    assert.equal(shown('({a} + {b}) * {c}'), '(a + b) × c')
    assert.equal(shown('min({a}, {d} * 1.05)'), 'min(a, d × 1.05)')
    assert.equal(shown('abs({a} - {b})'), 'abs(a − b)')
    assert.equal(shown('sum({列}) + avg({列})'), 'sum(列) + avg(列)')
    assert.equal(shown('配送准时率 = 1 − {超时单量} ÷ {推配送订单}'), '配送准时率 = 1 − 超时单量 ÷ 推配送订单')
  })

  test('n-ary engine-shaped nodes use the same bracket rule', () => {
    const ref = id => ({ ref: id })
    const show = ast => join({ ast, refs: [] })
    assert.equal(show({ op: 'div', args: [{ op: 'sub', args: [ref('a'), ref('b'), ref('c')] }, ref('a')] }), '(a − b − c) ÷ a')
    assert.equal(show({ op: 'sub', args: [ref('a'), { op: 'add', args: [ref('b'), ref('c')] }] }), 'a − (b + c)')
    assert.equal(show({ op: 'div', args: [ref('a'), { op: 'div', args: [ref('b'), ref('c')] }] }), 'a ÷ (b ÷ c)')
    assert.equal(show({ op: 'min', args: [ref('a'), { op: 'mul', args: [ref('d'), { const: 1.05 }] }] }), 'min(a, d × 1.05)')
    assert.equal(show({ op: 'mul', args: [ref('a'), { op: 'div', args: [ref('b'), ref('c')] }] }), 'a × (b ÷ c)')
    assert.equal(show({ op: 'mul', args: [{ op: 'div', args: [ref('a'), ref('b')] }, ref('c')] }), 'a ÷ b × c')
  })

  test('resolve null is plain text and adjacent text merges; a hit stays a ref token', () => {
    const formula = must('差 = ({a} − {b}) ÷ {c}')
    assert.deepEqual(formulaDisplay(formula, () => null), [{ text: '差 = (a − b) ÷ c' }])
    assert.deepEqual(formulaDisplay(formula, name => (name === 'b' ? col('b') : null)), [
      { text: '差 = (a − ' },
      { text: 'b', ref: { column: 'b' } },
      { text: ') ÷ c' },
    ])
    assert.deepEqual(formulaDisplay(must('与上月差 = {本月} − {上月}'), col), [
      { text: '与上月差 = ' },
      { text: '本月', ref: { column: '本月' } },
      { text: ' − ' },
      { text: '上月', ref: { column: '上月' } },
    ])
    assert.deepEqual(formulaDisplay(must('min({a}, {b})'), () => null), [{ text: 'min(a, b)' }])
    assert.deepEqual(formulaDisplay(must('{a}'), () => ({ versionId: 'v1', id: 'm_a' })), [
      { text: 'a', ref: { versionId: 'v1', id: 'm_a' } },
    ])
  })
})

describe('displayTolerance', () => {
  test('ratio percent, plain percent, thousands separators, and the value itself', () => {
    assert.equal(displayTolerance(0.964, '96.40%'), 0.5 * 10 ** -4)
    assert.equal(displayTolerance(96.4, '96.4%'), 0.5 * 10 ** -1)
    assert.equal(displayTolerance(0.964, '96.40％'), 0.5 * 10 ** -4)
    assert.equal(displayTolerance(1234.5, '1,234.500'), 0.5 * 10 ** -3)
    assert.equal(displayTolerance(12.345, '1,234.50%'), 0.5 * 10 ** -4)
    assert.equal(displayTolerance(-1234.5, '-1,234.50'), 0.5 * 10 ** -2)
    assert.equal(displayTolerance(-0.015, '-1.50%'), 0.5 * 10 ** -4)
    assert.equal(displayTolerance(0.964, undefined), 0.5 * 10 ** -3)
    assert.equal(displayTolerance(96.4, undefined), 0.5 * 10 ** -1)
    assert.equal(displayTolerance(100, undefined), 0.5)
    assert.equal(displayTolerance(1 / 3, undefined), 0.5 * 10 ** -6)
    // No number in the text: fall back to the value's places. 96.40% is a ratio, so the first number wins over the parenthetical.
    assert.equal(displayTolerance(0.964, '—'), 0.5 * 10 ** -3)
    assert.equal(displayTolerance(0.964, '96.40%（0.964）'), 0.5 * 10 ** -4)
  })
})

describe('evaluateRow', () => {
  test('each operator, unary minus, functions', () => {
    const env = colEnv({ a: [2], b: [3], c: [4] }, 1)
    assert.deepEqual(evaluateRow(must('{a} + {b} * {c}'), 0, env), { value: 14 })
    assert.deepEqual(evaluateRow(must('{a} - {b} - 1'), 0, env), { value: -2 })
    assert.deepEqual(evaluateRow(must('{c} / {a}'), 0, env), { value: 2 })
    assert.deepEqual(evaluateRow(must('1 - {a} / {c}'), 0, env), { value: 0.5 })
    assert.deepEqual(evaluateRow(must('-{a}'), 0, env), { value: -2 })
    assert.deepEqual(evaluateRow(must('abs(-{a} + {b})'), 0, env), { value: 1 })
    assert.deepEqual(evaluateRow(must('min({a}, {b}, 0)'), 0, env), { value: 0 })
    assert.deepEqual(evaluateRow(must('max({a}, {b}, 10)'), 0, env), { value: 10 })
    assert.deepEqual(evaluateRow(must('差 = {a} - {b}'), 0, env), { value: -1 })
  })

  test('division by zero and null operands are null, with a reason; first missing ref wins', () => {
    assert.deepEqual(evaluateRow(must('1 / 0'), 0, colEnv({}, 1)), { value: null, missing: '除数为 0' })
    assert.deepEqual(evaluateRow(must('0 / 0'), 0, colEnv({}, 1)), { value: null, missing: '除数为 0' })
    assert.deepEqual(evaluateRow(must('{a} / {b}'), 0, colEnv({ a: [1], b: [0] })), { value: null, missing: '除数为 0' })
    assert.deepEqual(evaluateRow(must('{a} + 1'), 0, colEnv({ a: [null] })), { value: null, missing: '取不到「a」的值' })
    assert.deepEqual(evaluateRow(must('{a} / {b}'), 0, colEnv({ a: [null], b: [0] })), { value: null, missing: '取不到「a」的值' })
    assert.deepEqual(evaluateRow(must('{a} / {b}'), 0, colEnv({ a: [1], b: [null] })), { value: null, missing: '取不到「b」的值' })
    assert.deepEqual(evaluateRow(must('{gone}'), 0, colEnv({}, 1)), { value: null, missing: '引用「gone」不存在' })
    assert.deepEqual(evaluateRow(must('{a} * {b}'), 0, colEnv({ a: [1e308], b: [1e308] })), { value: null, missing: '乘法结果不是有限数' })
  })

  test('aggregates skip empty cells; median odd and even; all-empty is null', () => {
    const mixed = colEnv({ a: [1, null, 2, 0, 3] })
    assert.deepEqual(evaluateRow(must('sum({a})'), 0, mixed), { value: 6 })
    assert.deepEqual(evaluateRow(must('avg({a})'), 2, mixed), { value: 1.5 })
    assert.deepEqual(evaluateRow(must('count({a})'), 0, mixed), { value: 4 })
    assert.deepEqual(evaluateRow(must('median({a})'), 0, colEnv({ a: [1, 3, 2] })), { value: 2 })
    assert.deepEqual(evaluateRow(must('median({a})'), 0, colEnv({ a: [1, 2, 3, 4] })), { value: 2.5 })
    assert.deepEqual(evaluateRow(must('median({a})'), 0, colEnv({ a: [1, null, 4, 10, 2] })), { value: 3 })
    assert.deepEqual(evaluateRow(must('median({a})'), 0, colEnv({ a: [5, 1, 5] })), { value: 5 })
    assert.deepEqual(evaluateRow(must('median({a})'), 0, colEnv({ a: [7] })), { value: 7 })
    assert.deepEqual(evaluateRow(must('{a} / sum({a})'), 1, colEnv({ a: [1, 2, 3] })), { value: 2 / 6 })
    for (const name of ['sum', 'avg', 'median', 'count']) {
      const got = evaluateRow(must(`${name}({a})`), 0, colEnv({ a: [null, null] }))
      assert.equal(got.value, null, name)
      assert.match(got.missing ?? '', /全为空/)
    }
    assert.deepEqual(evaluateRow(must('sum({a})'), 0, colEnv({ a: [] }, 0)), { value: null, missing: '「a」全为空，无法求和' })
  })
})

describe('checkFormula', () => {
  test('unknown-ref, missing and mismatch name the row; the first problem wins', () => {
    const unknown = checkFormula(must('{b} + {a}'), [{ v: 1 }], colEnv({ a: [1] }, 1))
    assert.equal(unknown.ok, false)
    if (unknown.ok) return
    assert.equal(unknown.kind, 'unknown-ref')
    if (unknown.kind !== 'unknown-ref') return
    assert.equal(unknown.ref, 'b')
    assert.match(unknown.error, /引用「b」不存在/)

    // An empty first cell is not an unknown column.
    const knownEmpty = checkFormula(must('sum({a})'), [{ v: 3 }, { v: 3 }], colEnv({ a: [null, 1, 2] }, 3))
    assert.deepEqual(knownEmpty, { ok: true, rows: 2 })

    const missing = checkFormula(must('{a} + {b}'), [{ v: 4 }, { v: 5 }], colEnv({ a: [1, 2], b: [3, null] }))
    assert.equal(missing.ok, false)
    if (missing.ok || missing.kind !== 'missing') throw new Error(JSON.stringify(missing))
    assert.equal(missing.ref, 'b')
    assert.equal(missing.row, 1)
    assert.match(missing.error, /第 2 行取不到「b」的值/)
    assert.match(missing.error, /期望 5/)
    assert.match(missing.error, /算得 空/)

    const bothNull = checkFormula(must('{a} + {b}'), [{ v: 1 }], colEnv({ a: [null], b: [null] }))
    assert.equal(bothNull.ok, false)
    if (bothNull.ok || bothNull.kind !== 'missing') throw new Error(JSON.stringify(bothNull))
    assert.equal(bothNull.ref, 'a')
    assert.match(bothNull.error, /第 1 行/)

    const mismatch = checkFormula(must('{a} + {b}'), [{ v: 4 }, { v: 100, text: '100' }], colEnv({ a: [1, 2], b: [3, 4] }))
    assert.equal(mismatch.ok, false)
    if (mismatch.ok || mismatch.kind !== 'mismatch') throw new Error(JSON.stringify(mismatch))
    assert.equal(mismatch.row, 1)
    assert.equal(mismatch.expected, '100')
    assert.equal(mismatch.actual, 6)
    assert.match(mismatch.error, /第 2 行不符：期望 100，按公式算得 6\.00000/)

    const div = checkFormula(must('{a} / {b}'), [{ v: 1.5 }], colEnv({ a: [1], b: [0] }))
    assert.equal(div.ok, false)
    if (div.ok || div.kind !== 'mismatch') throw new Error(JSON.stringify(div))
    assert.equal(div.actual, null)
    assert.equal(div.row, 0)
    assert.match(div.error, /第 1 行不符：期望 1\.5，按公式算得 空（除数为 0）/)

    assert.deepEqual(checkFormula(must('{a} / {b}'), [null], colEnv({ a: [1], b: [0] })), { ok: true, rows: 1 })
    const filled = checkFormula(must('{a} + {b}'), [null], colEnv({ a: [1], b: [2] }))
    assert.equal(filled.ok, false)
    if (filled.ok || filled.kind !== 'mismatch') throw new Error(JSON.stringify(filled))
    assert.equal(filled.expected, '空')
    assert.equal(filled.actual, 3)
    assert.match(filled.error, /第 1 行不符：期望 空，按公式算得 3\.00000/)

    // Row 0 is already wrong; row 1 is not reported.
    const first = checkFormula(must('{a}'), [{ v: 9 }, { v: 9 }], colEnv({ a: [1, null] }))
    assert.equal(first.ok, false)
    if (first.ok) return
    assert.equal(first.kind, 'mismatch')
    if (first.kind === 'mismatch') assert.equal(first.row, 0)

    assert.deepEqual(checkFormula(must('{missing}'), [], { rows: 0, value: () => undefined }), { ok: true, rows: 0 })
    const stillUnknown = checkFormula(must('{missing}'), [], colEnv({}, 2))
    assert.equal(stillUnknown.ok, false)
    if (!stillUnknown.ok) assert.equal(stillUnknown.kind, 'unknown-ref')
  })

  test('display tolerance is applied, including ratio percent and thousands separators', () => {
    const ratio = (actual, v = 0.964, text = '96.40%') => checkFormula(must('{率}'), [{ v, text }], colEnv({ 率: [actual] }))
    assert.equal(ratio(0.964).ok, true)
    assert.equal(ratio(0.964 + 0.00004).ok, true)
    assert.equal(ratio(0.964 + 0.001).ok, false)
    const percent = checkFormula(must('{率}'), [{ v: 96.4, text: '96.4%' }], colEnv({ 率: [96.41] }))
    assert.equal(percent.ok, true)
    const percentFar = checkFormula(must('{率}'), [{ v: 96.4, text: '96.4%' }], colEnv({ 率: [96.46] }))
    assert.equal(percentFar.ok, false)
    const thou = checkFormula(must('{金额}'), [{ v: 1234.5, text: '1,234.500' }], colEnv({ 金额: [1234.501] }))
    assert.equal(thou.ok, false)
    if (!thou.ok && thou.kind === 'mismatch') {
      assert.equal(thou.expected, '1,234.500')
      assert.match(thou.error, /第 1 行/)
    }
    assert.equal(checkFormula(must('{n}'), [{ v: 100 }], colEnv({ n: [100.4] })).ok, true)
    assert.equal(checkFormula(must('{n}'), [{ v: 100 }], colEnv({ n: [100.6] })).ok, false)
    assert.deepEqual(checkFormula(must('{a} + {b}'), [{ v: 3 }, { v: 7 }, { v: 11 }], colEnv({ a: [1, 3, 5], b: [2, 4, 6] })), { ok: true, rows: 3 })
  })
})

describe('formulaOrder', () => {
  test('dependencies first, external refs ignored, stable among independents', () => {
    assert.deepEqual(formulaOrder({}), { ok: true, order: [] })
    assert.deepEqual(formulaOrder({ c: ['b'], b: ['a'], a: [] }), { ok: true, order: ['a', 'b', 'c'] })
    assert.deepEqual(formulaOrder({ d: ['b', 'c'], b: ['a'], c: ['a'], a: [] }), { ok: true, order: ['a', 'b', 'c', 'd'] })
    assert.deepEqual(formulaOrder({ a: ['x'], b: ['a', 'y'] }), { ok: true, order: ['a', 'b'] })
    assert.deepEqual(formulaOrder({ b: [], a: [] }), { ok: true, order: ['b', 'a'] })
    assert.deepEqual(formulaOrder({ a: ['b', 'b'], b: [] }), { ok: true, order: ['b', 'a'] })
  })

  test('cycles return the loop, including a self-cycle and a cycle behind a lead-in', () => {
    assert.deepEqual(formulaOrder({ a: ['b'], b: ['a'] }), { ok: false, path: ['a', 'b', 'a'] })
    assert.deepEqual(formulaOrder({ b: ['a'], a: ['b'] }), { ok: false, path: ['b', 'a', 'b'] })
    assert.deepEqual(formulaOrder({ a: ['a'] }), { ok: false, path: ['a', 'a'] })
    assert.deepEqual(formulaOrder({ a: ['ext', 'a'] }), { ok: false, path: ['a', 'a'] })
    const lead = formulaOrder({ d: ['a'], a: ['b'], b: ['a'] })
    assert.deepEqual(lead, { ok: false, path: ['a', 'b', 'a'] })
    const longer = formulaOrder({ a: ['b'], b: ['c'], c: ['a'] })
    assert.equal(longer.ok, false)
    if (!longer.ok) {
      assert.equal(longer.path[0], longer.path[longer.path.length - 1])
      assert.deepEqual(longer.path, ['a', 'b', 'c', 'a'])
    }
  })
})
