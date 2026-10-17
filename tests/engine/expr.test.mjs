// B1/B2: expression and formula evaluation.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { astRefs, evalAst, evalExpr, exprText } from '../../engine/src/expr.ts'

const ok = (m) => (ref) => ref in m ? { value: m[ref] } : { value: null, missing: { kind: 'missing-measure', detail: ref } }

describe('engine · expressions', () => {
  test('evalExpr: number, const, param, mul', () => {
    assert.equal(evalExpr(3), 3)
    assert.equal(evalExpr({ const: 2 }), 2)
    assert.equal(evalExpr({ param: 'X' }, { X: 7 }), 7)
    assert.ok(Math.abs(evalExpr({ op: 'mul', args: [{ param: 'X' }, 1.05] }, { X: 20 }) - 21) < 1e-12)
    assert.ok(Number.isNaN(evalExpr({ param: 'X' }, {})), 'unresolved param is NaN, callers check')
  })

  test('exprText writes the scheme form', () => {
    assert.equal(exprText({ op: 'mul', args: [{ param: 'X' }, 0.96] }), 'X*0.96')
    assert.equal(exprText({ param: 'a' }), 'a')
  })

  test('astRefs lists measure and metric refs', () => {
    const ast = { op: 'div', args: [{ op: 'sub', args: [{ ref: 'a' }, { ref: 'b' }] }, { ref: 'a' }] }
    assert.deepEqual(astRefs(ast), ['a', 'b', 'a'])
    assert.deepEqual(astRefs(null), [])
  })

  test('evalAst: add sub mul div min', () => {
    const f = ok({ a: 10, b: 4, c: 2 })
    assert.equal(evalAst({ op: 'add', args: [{ ref: 'a' }, { ref: 'b' }, { const: 1 }] }, f).value, 15)
    assert.equal(evalAst({ op: 'sub', args: [{ ref: 'a' }, { ref: 'b' }, { ref: 'c' }] }, f).value, 4)
    assert.equal(evalAst({ op: 'mul', args: [{ ref: 'a' }, { ref: 'b' }] }, f).value, 40)
    assert.equal(evalAst({ op: 'div', args: [{ ref: 'a' }, { ref: 'c' }] }, f).value, 5)
    assert.equal(evalAst({ op: 'min', args: [{ ref: 'a' }, { ref: 'b' }] }, f).value, 4)
  })

  test('missing operand propagates its reason', () => {
    const r = evalAst({ op: 'add', args: [{ ref: 'a' }, { ref: 'zzz' }] }, ok({ a: 1 }))
    assert.equal(r.value, null)
    assert.equal(r.missing.kind, 'missing-measure')
    assert.equal(r.missing.detail, 'zzz')
  })

  test('divide by zero gives null with divide-by-zero, never Infinity or NaN', () => {
    const r = evalAst({ op: 'div', args: [{ ref: 'a' }, { ref: 'z' }] }, ok({ a: 1, z: 0 }))
    assert.equal(r.value, null)
    assert.equal(r.missing.kind, 'divide-by-zero')
    const zero = evalAst({ op: 'div', args: [{ ref: 'z' }, { ref: 'a' }] }, ok({ a: 1, z: 0 }))
    assert.equal(zero.value, 0, '0 / x is fine')
  })

  test('null ast and unknown op have no evaluator', () => {
    assert.equal(evalAst(null, ok({})).missing.kind, 'no-evaluator')
    assert.equal(evalAst({ op: 'pow', args: [{ const: 1 }] }, ok({})).missing.kind, 'no-evaluator')
  })
})
