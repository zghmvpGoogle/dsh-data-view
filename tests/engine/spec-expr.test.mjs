// Synthetic data only. Single-value assessment expressions (docs/assessment-spec.md section 6).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { evalExpr, exprNames, parseExpr } from '../../engine/src/spec/expr.ts'

const hasChinese = (s) => /[\u4e00-\u9fff]/.test(s)

function parseOk(text) {
  const p = parseExpr(text)
  if (!p.ok) throw new Error(`解析失败 @${p.error.at}: ${p.error.message} :: ${text}`)
  return p.ast
}

function scopeFn(scope) {
  if (typeof scope === 'function') return scope
  return (name) => (
    Object.prototype.hasOwnProperty.call(scope, name)
      ? { value: scope[name], missing: null }
      : { value: null, missing: { kind: 'missing-measure', detail: `没有${name}` } }
  )
}

function ev(text, scope = {}) {
  return evalExpr(parseOk(text), scopeFn(scope))
}

function val(text, scope) {
  const r = ev(text, scope)
  if (r.missing) throw new Error(`不该算不出: ${r.missing.kind} ${r.missing.detail} :: ${text}`)
  return r.value
}

function miss(text, scope) {
  const r = ev(text, scope)
  assert.equal(r.value, null, text)
  assert.ok(r.missing, text)
  return r.missing
}

function fail(text) {
  const p = parseExpr(text)
  assert.equal(p.ok, false, text)
  assert.equal(typeof p.error.at, 'number')
  assert.ok(p.error.at >= 0 && p.error.at <= text.length)
  assert.ok(hasChinese(p.error.message), p.error.message)
  return p.error
}

describe('解析', () => {
  test('名字、点号名字、字面量', () => {
    assert.deepEqual(exprNames(parseOk('准时率_100分线 + period.start + a.b.c')), ['准时率_100分线', 'period.start', 'a.b.c'])
    assert.equal(val('12'), 12)
    assert.equal(val('0.961'), 0.961)
    assert.equal(val('96.1%'), 0.961)
    assert.equal(val('88%'), 0.88)
    assert.equal(val('100%'), 1)
    assert.equal(val('0.016%'), 0.00016)
    assert.equal(val('-96.1%'), -0.961)
    assert.equal(val('"A"'), 'A')
    assert.equal(val('"a\\"b\\\\c"'), 'a"b\\c')
    assert.equal(val('true'), true)
    assert.equal(val('false'), false)
    assert.equal(val('null'), null)
    assert.deepEqual(val('[1, 2, 1 + 2]'), [1, 2, 3])
    assert.deepEqual(val('[1, [2, 3]]'), [1, [2, 3]])
    assert.deepEqual(val('[1 -> 2, 3 + 1 -> 8]'), { points: [{ x: 1, y: 2 }, { x: 4, y: 8 }] })
    const map = val('{"A": 100, "B": 2 + 3}')
    assert.deepEqual(Object.keys(map.map), ['A', 'B'])
    assert.equal(map.map.A, 100)
    assert.equal(map.map.B, 5)
    assert.deepEqual(exprNames(parseOk('lookup("A", {"B": 权重}) + min(x, 1)')), ['权重', 'x'])
    assert.deepEqual(exprNames(parseOk('[X*1.05 -> 80, Y -> Z]')), ['X', 'Y', 'Z'])
    assert.deepEqual(exprNames(parseOk('a + a')), ['a', 'a'])
  })

  test('点号名字整段交给 scope', () => {
    const seen = []
    const r = ev('days_between(开站日期, period.end)', (name) => {
      seen.push(name)
      if (name === '开站日期') return { value: '2026-11-01', missing: null }
      if (name === 'period.end') return { value: '2026-11-14', missing: null }
      return { value: null, missing: { kind: 'missing-fact', detail: name } }
    })
    assert.deepEqual(seen, ['开站日期', 'period.end'])
    assert.equal(r.value, 13)
    assert.equal(r.missing, null)
    assert.deepEqual(exprNames(parseOk('days_between(开站日期, period.end) + 1 <= 14')), ['开站日期', 'period.end'])
  })

  test('优先级：一元负号 > * / > + - > 比较 > not > and > or', () => {
    assert.equal(val('2 + 3 * 4'), 14)
    assert.equal(val('(2 + 3) * 4'), 20)
    assert.equal(val('2 * 3 + 4'), 10)
    assert.equal(val('10 - 3 - 2'), 5)
    assert.equal(val('16 / 4 / 2'), 2)
    assert.equal(val('1 < 2 + 3'), true)
    assert.equal(val('2 + 3 = 5'), true)
    assert.equal(val('2 + 3 = 5 and false'), false)
    assert.equal(val('false and false or true'), true)
    assert.equal(val('true or false and false'), true)
    assert.equal(val('not false and false'), false)
    assert.equal(val('not (false and false)'), true)
    assert.equal(val('2 * -3 + 4'), -2)
    assert.equal(val('-2 * -3'), 6)
    assert.equal(val('not not true'), true)
    assert.equal(val('3 - -5'), 8)
    assert.equal(val('1 + 2 * 3 < 4 + 5 and not false'), true)
    assert.equal(val('50% * 80'), 40)
    // not binds looser than a comparison
    assert.equal(val('not 1 > 2'), true)
    assert.equal(val('not 1 > 2 and 3 = 3'), true)
  })

  test('比较对文字和数字都可用', () => {
    assert.equal(val('"A" = "A"'), true)
    assert.equal(val('"甲" = "乙"'), false)
    assert.equal(val('"甲" != "乙"'), true)
    assert.equal(val('"a" < "b"'), true)
    assert.equal(val('"10" < "2"'), true)
    assert.equal(val('1 = 1'), true)
    assert.equal(val('1 != 2'), true)
    assert.equal(val('1 = "1"'), false)
    assert.equal(val('1 != "1"'), true)
    assert.equal(val('null = null'), true)
    assert.equal(val('null != 0'), true)
    assert.equal(val('true = true'), true)
    assert.equal(val('true != false'), true)
    assert.equal(miss('true < false').kind, 'error')
    assert.equal(miss('1 < "2"').detail.includes('数字'), true)
  })

  test('解析错误带中文和字符位置', () => {
    const star = fail('1 + * 2')
    assert.equal(star.at, 4)
    assert.match(star.message, /不该出现/)

    const tail = fail('准时率 + ')
    assert.equal(tail.at, '准时率 + '.length)
    assert.match(tail.message, /缺了表达式/)

    const rnd = fail('1 + round(1)')
    assert.equal(rnd.at, '1 + round(1)'.indexOf('round'))
    assert.match(rnd.message, /round/)
    assert.match(rnd.message, /2/)

    const unknown = fail('1+求和(2)')
    assert.equal(unknown.at, '1+求和(2)'.indexOf('求和'))
    assert.match(unknown.message, /未知函数/)
    assert.match(unknown.message, /求和/)

    const str = fail('1 + "没有结束')
    assert.equal(str.at, '1 + "没有结束'.indexOf('"'))
    assert.match(str.message, /字符串没有结束/)

    const hash = fail('1 + #')
    assert.equal(hash.at, '1 + #'.indexOf('#'))
    assert.match(hash.message, /不能识别/)

    const dotted = fail('period.1')
    assert.equal(dotted.at, 'period.1'.indexOf('1'))
    assert.match(dotted.message, /数字/)

    const empty = fail('   ')
    assert.equal(empty.at, 0)
    assert.match(empty.message, /空/)

    const paren = fail('(1 + 2')
    assert.equal(paren.at, '(1 + 2'.length)
    assert.match(paren.message, /缺了「\)」/)

    const odd = fail('case(1, 2)')
    assert.equal(odd.at, 0)
    assert.match(odd.message, /case/)
    assert.match(odd.message, /奇数/)
    assert.match(odd.message, /1/)

    assert.match(fail('min(1)').message, /函数 min 的参数个数应至少为 2 个，实际是 1 个/)
    assert.match(fail('[1, 2 -> 3]').message, /->/)
    assert.match(fail('[1 -> 2, 3]').message, /x -> y/)
    assert.match(fail('{"A": 1, "A": 2}').message, /重复/)
    assert.match(fail('{A: 1}').message, /双引号/)
  })
})

describe('每个函数正反一例', () => {
  test('min / max', () => {
    assert.equal(val('min(3, 1, 2)'), 1)
    assert.equal(val('max(3, 1, 2)'), 3)
    assert.match(miss('min(1, "a")').detail, /数字/)
    assert.match(miss('max("a", 1)').detail, /数字/)
  })

  test('clamp / abs / round / floor / ceil', () => {
    assert.equal(val('clamp(5, 0, 10)'), 5)
    assert.equal(val('clamp(-1, 0, 10)'), 0)
    assert.equal(val('clamp(11, 0, 10)'), 10)
    assert.match(miss('clamp(1, 2, "a")').detail, /数字/)
    assert.match(miss('clamp(1, 5, 0)').detail, /下限大于上限/)

    assert.equal(val('abs(-3)'), 3)
    assert.match(miss('abs("a")').detail, /数字/)

    assert.equal(val('round(1.234, 2)'), 1.23)
    assert.equal(val('round(1.235, 2)'), 1.24)
    assert.equal(val('round(-1.235, 2)'), -1.24)
    assert.equal(val('round(2.5, 0)'), 3)
    assert.equal(val('round(-2.5, 0)'), -3)
    assert.match(miss('round(1.2, -1)').detail, /0 到 12/)

    assert.equal(val('floor(1.2)'), 1)
    assert.equal(val('floor(-1.2)'), -2)
    assert.match(miss('floor("a")').detail, /数字/)

    assert.equal(val('ceil(1.2)'), 2)
    assert.equal(val('ceil(-1.2)'), -1)
    assert.match(miss('ceil(true)').detail, /数字/)
  })

  test('if / case 只求值被选中的分支', () => {
    assert.equal(val('if(false, sum_days(x), 3)'), 3)
    assert.equal(val('if(true, 3, sum_days(x))'), 3)
    assert.throws(() => ev('if(false, 1, sum_days(x))'), /需要执行器：sum_days/)
    const badIf = miss('if(1, sum_days(x), 0)')
    assert.match(badIf.detail, /布尔/)

    assert.equal(val('case(false, sum_days(x), true, 3, sum_days(y))'), 3)
    assert.equal(val('case(得分 >= 90, "优", 得分 >= 60, "合格", "差")', { 得分: 70 }), '合格')
    assert.equal(val('case(得分 >= 90, "优", 得分 >= 60, "合格", "差")', { 得分: 95 }), '优')
    assert.equal(val('case(得分 >= 90, "优", 得分 >= 60, "合格", "差")', { 得分: 10 }), '差')
    assert.match(miss('case(1, sum_days(x), 0)').detail, /布尔/)
  })

  test('coalesce / known 吞掉 missing，0 和 false 仍算有值', () => {
    const b = { kind: 'missing-measure', detail: '缺 b' }
    const c = { kind: 'pending-param', detail: '参数待通知 c' }
    const scope = (name) => {
      if (name === 'b') return { value: null, missing: b }
      if (name === 'c') return { value: null, missing: c }
      if (name === 'z') return { value: 0, missing: null }
      return { value: null, missing: { kind: 'missing-fact', detail: name } }
    }
    assert.equal(val('coalesce(b, 5)', scope), 5)
    assert.equal(val('coalesce(null, 5)'), 5)
    assert.equal(val('coalesce(0, 1)'), 0)
    assert.equal(val('coalesce(false, true)'), false)
    assert.equal(val('coalesce("", "x")'), '')
    assert.equal(val('coalesce(1, sum_days(x))'), 1)
    assert.throws(() => ev('coalesce(null, sum_days(x))'), /需要执行器：sum_days/)
    assert.deepEqual(miss('coalesce(b, c)', scope), c)
    assert.match(fail('coalesce(1)').message, /函数 coalesce 的参数个数应为 2 个/)

    assert.equal(val('known(1)'), true)
    assert.equal(val('known(null)'), true)
    assert.equal(val('known(0)'), true)
    assert.equal(val('known(b)', scope), false)
    assert.equal(ev('known(b)', scope).missing, null)
    assert.match(fail('known()').message, /函数 known 的参数个数应为 1 个/)
  })

  test('interp 三段、两端、点列里的表达式、先按 x 排序', () => {
    const expr = 'interp(x, [0 -> 0, 10 -> 30, 20 -> 30, 40 -> 70])'
    assert.equal(val(expr, { x: 5 }), 15)
    assert.equal(val(expr, { x: 15 }), 30)
    assert.equal(val(expr, { x: 30 }), 50)
    assert.equal(val(expr, { x: -10 }), 0)
    assert.equal(val(expr, { x: 100 }), 70)
    assert.equal(val(expr, { x: 0 }), 0)
    assert.equal(val(expr, { x: 40 }), 70)
    assert.equal(val('interp(5, [0 -> 0, 20 -> 0, 10 -> 100])'), 50)
    assert.equal(val('interp(15, [0 -> 0, 20 -> 0, 10 -> 100])'), 50)
    assert.equal(val('interp(X * 1.05, [X -> 100, X*1.05 -> 80, X*1.15 -> 0])', { X: 20 }), 80)
    assert.equal(val('interp(19, [X -> 100, X*1.05 -> 80, X*1.15 -> 0])', { X: 20 }), 100)
    assert.equal(val('interp(30, [X -> 100, X*1.05 -> 80, X*1.15 -> 0])', { X: 20 }), 0)
    const mid = val('interp(0.95, [88% -> 0, 94% -> 80, 96.1% -> 100])')
    const t = (0.95 - 0.94) / (0.961 - 0.94)
    assert.ok(Math.abs(mid - (80 + t * 20)) < 1e-9)
    assert.equal(val('interp(0.5, [88% -> 0, 94% -> 80, 96.1% -> 100])'), 0)
    assert.equal(val('interp(1, [88% -> 0, 94% -> 80, 96.1% -> 100])'), 100)
    assert.match(miss('interp(1, [1, 2])').detail, /点列/)
    assert.match(miss('interp("a", [1 -> 2])').detail, /数字/)
  })

  test('step 四种比较按点列顺序，都不满足写原因', () => {
    const asc = '[5 -> "低", 10 -> "中", 15 -> "高"]'
    assert.equal(val(`step(5, ${asc}, "le")`), '低')
    assert.equal(val(`step(6, ${asc}, "le")`), '中')
    assert.equal(val(`step(15, ${asc}, "le")`), '高')
    assert.deepEqual(miss(`step(16, ${asc}, "le")`), { kind: 'error', detail: '没有落在任何一档' })

    assert.equal(val(`step(5, ${asc}, "lt")`), '中')
    assert.equal(val(`step(4, ${asc}, "lt")`), '低')
    assert.equal(val(`step(14, ${asc}, "lt")`), '高')
    assert.equal(miss(`step(15, ${asc}, "lt")`).detail, '没有落在任何一档')

    const desc = '[90 -> "优", 80 -> "良", 60 -> "合格"]'
    assert.equal(val(`step(95, ${desc}, "ge")`), '优')
    assert.equal(val(`step(90, ${desc}, "ge")`), '优')
    assert.equal(val(`step(85, ${desc}, "ge")`), '良')
    assert.equal(val(`step(60, ${desc}, "ge")`), '合格')
    assert.equal(miss(`step(59, ${desc}, "ge")`).detail, '没有落在任何一档')

    assert.equal(val(`step(91, ${desc}, "gt")`), '优')
    assert.equal(val(`step(90, ${desc}, "gt")`), '良')
    assert.equal(val(`step(80, ${desc}, "gt")`), '合格')
    assert.equal(miss(`step(60, ${desc}, "gt")`).detail, '没有落在任何一档')

    // 不排序：25 先撞上 20，而不是排序后的 10。
    assert.equal(val('step(25, [20 -> "先", 10 -> "后"], "ge")'), '先')
    assert.equal(val('step(1, [0 -> null], "ge")'), null)
    assert.equal(ev('step(1, [0 -> null], "ge")').missing, null)
    assert.match(miss('step(1, [1 -> "a"], "xx")').detail, /le/)
  })

  test('lookup / in', () => {
    assert.equal(val('lookup(站点难度, {"A": 100, "B": 98, "C": 95})', { 站点难度: 'B' }), 98)
    assert.equal(val('lookup("A", {"A": 1 + 2})'), 3)
    const missed = miss('lookup("C", {"A": 1})')
    assert.equal(missed.kind, 'error')
    assert.equal(missed.detail, '映射里没有「C」')
    assert.match(miss('lookup(1, [1, 2])').detail, /映射/)

    assert.equal(val('in("甲", ["甲", "乙"])'), true)
    assert.equal(val('in("丙", ["甲", "乙"])'), false)
    assert.equal(val('in(1 + 1, [1, 2, 3])'), true)
    assert.equal(val('in("1", [1])'), false)
    assert.match(miss('in(1, [1 -> 2])').detail, /列表/)
  })

  test('concat / days_between', () => {
    assert.equal(val('concat("甲", "-", "乙")'), '甲-乙')
    assert.equal(val('concat(2026, "-", 11)'), '2026-11')
    assert.equal(val('concat("a", null, "b")'), 'ab')
    assert.equal(val('concat(true, false)'), 'truefalse')
    assert.match(miss('concat("甲", [1])').detail, /文字/)
    assert.match(fail('concat()').message, /函数 concat 的参数个数应至少为 1 个/)

    assert.equal(val('days_between("2026-01-01", "2026-01-15")'), 14)
    assert.equal(val('days_between("2026-01-15", "2026-01-01")'), -14)
    assert.equal(val('days_between("2024-02-28", "2024-03-01")'), 2)
    assert.equal(val('days_between("2026-11-01", "2026-11-01")'), 0)
    assert.match(miss('days_between("2026-02-29", "2026-03-01")').detail, /YYYY-MM-DD/)
    assert.match(miss('days_between(1, "2026-01-01")').detail, /日期文字/)
    assert.equal(val('days_between("2026-11-01", period.end) + 1 <= 14', { 'period.end': '2026-11-14' }), true)
    assert.equal(val('days_between("2026-11-01", period.end) + 1 <= 14', { 'period.end': '2026-11-15' }), false)
  })
})

describe('算不出', () => {
  test('missing 沿用最早的原因，左边已经算不出就不再算右边', () => {
    const seen = []
    const b = { kind: 'missing-measure', detail: '缺 b' }
    const c = { kind: 'pending-param', detail: '参数待通知 c' }
    const scope = (name) => {
      seen.push(name)
      if (name === 'a') return { value: 1, missing: null }
      if (name === 'b') return { value: 7, missing: b }
      if (name === 'c') return { value: null, missing: c }
      return { value: null, missing: { kind: 'missing-fact', detail: name } }
    }
    assert.deepEqual(miss('b + c', scope), b)
    assert.deepEqual(seen, ['b'])
    seen.length = 0
    assert.deepEqual(miss('a + b', scope), b)
    assert.deepEqual(seen, ['a', 'b'])
    seen.length = 0
  })

  test('and / or 按三值逻辑：能定结果的一边定结果，否则沿用最早的原因', () => {
    const b = { kind: 'missing-measure', detail: '缺 b' }
    const c = { kind: 'pending-param', detail: '参数待通知 c' }
    const scope = (name) => name === 'b' ? { value: null, missing: b } : name === 'c' ? { value: null, missing: c } : { value: null, missing: { kind: 'missing-fact', detail: name } }
    assert.equal(val('false and b', scope), false)
    assert.equal(val('b and false', scope), false)
    assert.equal(val('true or b', scope), true)
    assert.equal(val('b or true', scope), true)
    assert.deepEqual(miss('true and b', scope), b)
    assert.deepEqual(miss('false or b', scope), b)
    assert.deepEqual(miss('b and c', scope), b)
    assert.deepEqual(miss('not b', scope), b)
    // the side that decides is evaluated first, so the other one is not needed
    assert.equal(val('false and 1 > 2', scope), false)
  })

  test('除以 0', () => {
    const z = miss('1 / 0')
    assert.deepEqual(z, { kind: 'divide-by-zero', detail: '分母为 0' })
    assert.deepEqual(miss('0 / 0'), { kind: 'divide-by-zero', detail: '分母为 0' })
    assert.deepEqual(miss('1 / (1 - 1)'), { kind: 'divide-by-zero', detail: '分母为 0' })
    assert.equal(val('0 / 1'), 0)
    assert.equal(val('1 / 2'), 0.5)
    const b = { kind: 'missing-param', detail: '缺参数 b' }
    const scope = (name) => name === 'b'
      ? { value: null, missing: b }
      : { value: 1, missing: null }
    assert.deepEqual(miss('b / 0', scope), b)
    const seen = []
    assert.deepEqual(miss('1 / 0 + later', (name) => { seen.push(name); return { value: 1, missing: null } }), z)
    assert.deepEqual(seen, [])
  })

  test('if 的条件算不出时两个分支都不算', () => {
    const b = { kind: 'excluded', detail: '不参加' }
    let seen = false
    const r = ev('if(b, sum_days(x), a)', (name) => {
      seen = true
      if (name === 'b') return { value: null, missing: b }
      throw new Error('不应取值 ' + name)
    })
    assert.equal(seen, true)
    assert.deepEqual(r, { value: null, missing: b })
  })

  test('合成公式：条件、封顶、百分数', () => {
    const text = 'if(路区拉新 >= 10 and 参加地推, min(2, floor((单量 - 30) / 30 + 1) * 0.1), 0)'
    assert.deepEqual(exprNames(parseOk(text)), ['路区拉新', '参加地推', '单量'])
    const row = (单量, 参加地推 = true, 路区拉新 = 10) => val(text, { 路区拉新, 参加地推, 单量 })
    assert.equal(row(60), 0.2)
    assert.equal(row(30), 0.1)
    assert.equal(row(20), 0)
    assert.equal(row(60, false), 0)
  })
})

describe('留给执行器的函数', () => {
  const okCalls = [
    ['sum_days', 'sum_days(日取消率 > 0.1%)'],
    ['count_days', 'count_days()'],
    ['count_days', 'count_days(日取消率 > 0.1%)'],
    ['avg_days', 'avg_days(日得分, 天气 = "差")'],
    ['min_days', 'min_days(x)'],
    ['max_days', 'max_days(x, x > 0)'],
    ['prev', 'prev(得分)'],
    ['group_sum', 'group_sum(完成单量)'],
    ['group_sum', 'group_sum(完成单量, 排名区域, 区间内)'],
    ['group_count', 'group_count(等级 = "极差", 排名区域)'],
    ['group_avg', 'group_avg(日准时率)'],
    ['group_min', 'group_min(x, 区域)'],
    ['group_max', 'group_max(x)'],
    ['rank', 'rank(总分, "desc", 排名区域, 入围)'],
    ['cum_before', 'cum_before(完成单量, 总得分, "desc", 排名区域, 区间内)'],
    ['share_rank', 'share_rank(总分, "asc", 区域)'],
    ['shift', 'shift(等级, -1, 等级刻度)'],
    ['index', 'index(等级, 等级刻度)'],
    ['worst', 'worst(等级刻度)'],
    ['best', 'best(等级刻度)'],
    ['apportion', 'apportion(奖金包, 份额量)'],
  ]

  for (const [name, expr] of okCalls) {
    test(`${expr} 能解析，求值抛出需要执行器`, () => {
      const ast = parseOk(expr)
      let called = false
      assert.throws(() => evalExpr(ast, () => { called = true; return { value: 1, missing: null } }), (err) => {
        assert.match(err.message, new RegExp(`需要执行器：${name}`))
        return true
      })
      assert.equal(called, false)
    })
  }

  const badCalls = [
    ['sum_days()', /函数 sum_days 的参数个数应为 1 到 2 个，实际是 0 个/],
    ['count_days(a, b)', /函数 count_days 的参数个数应为 0 到 1 个，实际是 2 个/],
    ['avg_days()', /函数 avg_days 的参数个数应为 1 到 2 个/],
    ['min_days()', /函数 min_days 的参数个数应为 1 到 2 个/],
    ['max_days(a, b, c)', /函数 max_days 的参数个数应为 1 到 2 个，实际是 3 个/],
    ['prev()', /函数 prev 的参数个数应为 1 个，实际是 0 个/],
    ['prev(a, b)', /函数 prev 的参数个数应为 1 个，实际是 2 个/],
    ['group_sum()', /函数 group_sum 的参数个数应为 1 到 3 个/],
    ['group_count(a, b, c)', /函数 group_count 的参数个数应为 0 到 2 个，实际是 3 个/],
    ['group_avg()', /函数 group_avg 的参数个数应为 1 到 3 个/],
    ['group_min(a, b, c, d)', /函数 group_min 的参数个数应为 1 到 3 个/],
    ['group_max()', /函数 group_max 的参数个数应为 1 到 3 个/],
    ['rank(a)', /函数 rank 的参数个数应为 2 到 4 个，实际是 1 个/],
    ['cum_before(a, b)', /函数 cum_before 的参数个数应为 3 到 5 个，实际是 2 个/],
    ['share_rank(a)', /函数 share_rank 的参数个数应为 2 到 4 个/],
    ['shift(a, b)', /函数 shift 的参数个数应为 3 个，实际是 2 个/],
    ['index(a)', /函数 index 的参数个数应为 2 个，实际是 1 个/],
    ['worst()', /函数 worst 的参数个数应为 1 个，实际是 0 个/],
    ['best(a, b)', /函数 best 的参数个数应为 1 个，实际是 2 个/],
    ['apportion(a)', /函数 apportion 的参数个数应为 2 到 4 个，实际是 1 个/],
    ['foo(1)', /未知函数 foo/],
  ]

  for (const [expr, pattern] of badCalls) {
    test(`${expr} 在解析阶段报参数错误`, () => {
      const err = fail(expr)
      assert.equal(err.at, 0)
      assert.match(err.message, pattern)
    })
  }
})

test('fail(原因) 算不出并写明原因；if 不走到它就不影响结果', () => {
  assert.deepEqual(evalExpr(parseOk('fail("缺少逐日数据")'), () => ({ value: null, missing: null })), { value: null, missing: { kind: 'error', detail: '缺少逐日数据' } })
  assert.equal(evalExpr(parseOk('if(true, 1, fail("不会走到"))'), () => ({ value: null, missing: null })).value, 1)
})

