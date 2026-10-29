// parseSelectColumns (tools/src/sql-columns.ts): select-list columns, fields, where / group by.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { parseSelectColumns } from '../../tools/src/sql-columns.ts'

function parsed(sql) {
  const result = parseSelectColumns(sql)
  assert.equal(result.complex, false, result.reason)
  return result
}

describe('parseSelectColumns', () => {
  test('alias and bare alias', () => {
    const result = parsed('select a as b, c d, e AS "x y" from t')
    assert.equal(result.columns[0].name, 'b')
    assert.equal(result.columns[0].expression, 'a')
    assert.equal(result.columns[1].name, 'd')
    assert.equal(result.columns[1].expression, 'c')
    assert.equal(result.columns[2].name, 'x y')
    assert.equal(result.columns[2].expression, 'e')
    assert.deepEqual(result.tables, ['t'])
    assert.deepEqual(result.groupBy, [])
    assert.equal('where' in result, false)
    assert.equal('having' in result, false)
  })

  test('qualified field resolves the table alias', () => {
    const result = parsed('select x.a as col, t.b from t x')
    assert.equal(result.columns[0].name, 'col')
    assert.equal(result.columns[0].expression, 'x.a')
    assert.deepEqual(result.columns[0].fields, [{ table: 't', column: 'a' }])
    assert.equal(result.columns[1].name, 'b')
    assert.equal(result.columns[1].expression, 't.b')
    assert.deepEqual(result.columns[1].fields, [{ table: 't', column: 'b' }])
  })

  test('single-table unqualified field takes that table', () => {
    const result = parsed('select a, b from t')
    assert.deepEqual(result.columns[0].fields, [{ table: 't', column: 'a' }])
    assert.deepEqual(result.columns[1].fields, [{ table: 't', column: 'b' }])
  })

  test('aggregate sum(a)*1.0/sum(b)', () => {
    const result = parsed('select sum(a)*1.0/sum(b) as r from t')
    assert.equal(result.columns[0].name, 'r')
    assert.equal(result.columns[0].expression, 'sum(a)*1.0/sum(b)')
    assert.equal(result.columns[0].aggregate, true)
    assert.deepEqual(result.columns[0].fields, [
      { table: 't', column: 'a' },
      { table: 't', column: 'b' },
    ])
    const bare = parsed('select sum(a)*1.0/sum(b) from t')
    assert.equal(bare.columns[0].name, 'sum(a)*1.0/sum(b)')
    assert.equal(bare.columns[0].expression, 'sum(a)*1.0/sum(b)')
  })

  test('case when reads each branch and not the keywords', () => {
    const result = parsed('select case when a > 0 then b else c end as v from t')
    assert.equal(result.columns[0].aggregate, false)
    assert.equal(result.columns[0].expression, 'case when a > 0 then b else c end')
    assert.deepEqual(result.columns[0].fields, [
      { table: 't', column: 'a' },
      { table: 't', column: 'b' },
      { table: 't', column: 'c' },
    ])
    const simple = parsed('select case a when 1 then b else c end from t')
    assert.deepEqual(simple.columns[0].fields.map(field => field.column), ['a', 'b', 'c'])
    const nested = parsed('select case when sum(a) > 0 then 1 else 0 end from t')
    assert.equal(nested.columns[0].aggregate, true)
    assert.deepEqual(nested.columns[0].fields, [{ table: 't', column: 'a' }])
  })

  test('cast: as is a type, not an alias, and the type is not a field', () => {
    const result = parsed('select cast(a as real) as x from t')
    assert.equal(result.columns[0].name, 'x')
    assert.equal(result.columns[0].expression, 'cast(a as real)')
    assert.equal(result.columns[0].aggregate, false)
    assert.deepEqual(result.columns[0].fields, [{ table: 't', column: 'a' }])
    const typed = parsed('select cast(a as double precision), cast(b as varchar(10)) from t')
    assert.equal(typed.columns[0].name, 'cast(a as double precision)')
    assert.deepEqual(typed.columns[0].fields, [{ table: 't', column: 'a' }])
    assert.deepEqual(typed.columns[1].fields, [{ table: 't', column: 'b' }])
    assert.equal(typed.columns[1].expression, 'cast(b as varchar(10))')
  })

  test('count(*) is an aggregate and * is not a field', () => {
    const result = parsed('select count(*) as n, count(distinct a) from t')
    assert.equal(result.columns[0].name, 'n')
    assert.equal(result.columns[0].expression, 'count(*)')
    assert.deepEqual(result.columns[0].fields, [])
    assert.equal(result.columns[0].aggregate, true)
    assert.equal(result.columns[1].aggregate, true)
    assert.deepEqual(result.columns[1].fields, [{ table: 't', column: 'a' }])
    assert.equal(result.columns[1].expression, 'count(distinct a)')
  })

  test('double-quoted and bare Chinese identifiers', () => {
    const result = parsed('select "推配单量" as 单量, 超时单量 from "订单表"')
    assert.equal(result.columns[0].name, '单量')
    assert.equal(result.columns[0].expression, '"推配单量"')
    assert.deepEqual(result.columns[0].fields, [{ table: '订单表', column: '推配单量' }])
    assert.equal(result.columns[1].name, '超时单量')
    assert.equal(result.columns[1].expression, '超时单量')
    assert.deepEqual(result.columns[1].fields, [{ table: '订单表', column: '超时单量' }])
    const quoted = parsed('select o."推配单量", `超时单量` from 订单表 o')
    assert.equal(quoted.columns[0].name, '推配单量')
    assert.deepEqual(quoted.columns[0].fields, [{ table: '订单表', column: '推配单量' }])
    assert.deepEqual(quoted.columns[1].fields, [{ table: '订单表', column: '超时单量' }])
  })

  test('an expression without an alias is named as written', () => {
    const result = parsed('select a+b, sum( a ), t.a from t')
    assert.equal(result.columns[0].name, 'a+b')
    assert.equal(result.columns[0].expression, 'a+b')
    assert.equal(result.columns[1].name, 'sum( a )')
    assert.equal(result.columns[1].expression, 'sum( a )')
    assert.equal(result.columns[2].name, 'a')
    assert.equal(result.columns[2].expression, 't.a')
  })

  test('unqualified field is null when the query reads several tables', () => {
    const joined = parsed('select a, t1.b, t2.c from t1 join t2 on t1.id = t2.id')
    assert.deepEqual(joined.columns[0].fields, [{ table: null, column: 'a' }])
    assert.deepEqual(joined.columns[1].fields, [{ table: 't1', column: 'b' }])
    assert.deepEqual(joined.columns[2].fields, [{ table: 't2', column: 'c' }])
    assert.deepEqual(joined.tables, ['t1', 't2'])

    const outer = parsed('select a from t1 left outer join t2 on t1.id = t2.id')
    assert.deepEqual(outer.columns[0].fields, [{ table: null, column: 'a' }])
    assert.deepEqual(outer.tables, ['t1', 't2'])

    const cross = parsed('select t1.a from t1 cross join t2')
    assert.deepEqual(cross.columns[0].fields, [{ table: 't1', column: 'a' }])
    assert.deepEqual(cross.tables, ['t1', 't2'])

    const comma = parsed('select x.a, y.b from t1 x, t2 y')
    assert.deepEqual(comma.columns[0].fields, [{ table: 't1', column: 'a' }])
    assert.deepEqual(comma.columns[1].fields, [{ table: 't2', column: 'b' }])
    assert.deepEqual(comma.tables, ['t1', 't2'])
  })

  test('where, group by and having text; order by and limit are dropped', () => {
    const result = parsed("select a, sum(b) as s from t where a > 1 and b = 'x' group by a, t.b having sum(b) > 0 order by s desc limit 10 offset 2")
    assert.equal(result.where, "a > 1 and b = 'x'")
    assert.deepEqual(result.groupBy, ['a', 't.b'])
    assert.equal(result.having, 'sum(b) > 0')
    assert.equal('orderBy' in result, false)
    assert.equal('limit' in result, false)
    assert.equal(result.columns.length, 2)
  })

  test('comments do not break the parse or become fields', () => {
    const result = parsed('select a -- 列\n /* b */ from t where c > 1 -- x\n group by a')
    assert.equal(result.columns[0].name, 'a')
    assert.equal(result.columns[0].expression, 'a')
    assert.deepEqual(result.columns[0].fields, [{ table: 't', column: 'a' }])
    assert.equal(result.where, 'c > 1')
    assert.deepEqual(result.groupBy, ['a'])
    const mid = parsed('select a /* mid */ + b as s from t')
    assert.equal(mid.columns[0].name, 's')
    assert.equal(mid.columns[0].expression, 'a /* mid */ + b')
    assert.deepEqual(mid.columns[0].fields.map(field => field.column), ['a', 'b'])
  })

  test('string contents that look like fields are not fields', () => {
    const result = parsed("select 'a.b' as s, 'sum(c)' || a from t where b = 'select x from y'")
    assert.deepEqual(result.columns[0].fields, [])
    assert.equal(result.columns[0].expression, "'a.b'")
    assert.deepEqual(result.columns[1].fields, [{ table: 't', column: 'a' }])
    assert.equal(result.where, "b = 'select x from y'")
    const escaped = parsed('select "a""b" as c, \'it\'\'s\' as s from t')
    assert.deepEqual(escaped.columns[0].fields, [{ table: 't', column: 'a"b' }])
    assert.equal(escaped.columns[0].name, 'c')
    assert.equal(escaped.columns[1].name, 's')
    assert.deepEqual(escaped.columns[1].fields, [])
  })

  test('function names and expression keywords are not fields; duplicates drop', () => {
    const result = parsed('select abs(a) + a + round(b, 2) from t')
    assert.deepEqual(result.columns[0].fields, [
      { table: 't', column: 'a' },
      { table: 't', column: 'b' },
    ])
    assert.equal(result.columns[0].aggregate, false)
    const windowed = parsed('select sum(a) over (partition by b order by c) from t')
    assert.equal(windowed.columns[0].aggregate, true)
    assert.deepEqual(windowed.columns[0].fields.map(field => field.column), ['a', 'b', 'c'])
    const rank = parsed('select row_number() over (partition by a) from t')
    assert.equal(rank.columns[0].aggregate, false)
    assert.deepEqual(rank.columns[0].fields, [{ table: 't', column: 'a' }])
  })

  test('same table joined twice is listed once; unqualified stays null', () => {
    const result = parsed('select a.x, b.x, y from foo a join foo b on a.id = b.id')
    assert.deepEqual(result.tables, ['foo'])
    assert.deepEqual(result.columns[0].fields, [{ table: 'foo', column: 'x' }])
    assert.deepEqual(result.columns[1].fields, [{ table: 'foo', column: 'x' }])
    assert.deepEqual(result.columns[2].fields, [{ table: null, column: 'y' }])
  })

  test('CTE falls back to complex and keeps the last select list', () => {
    const result = parseSelectColumns('with c as (select a, b from x) select a as b, a+1 from c')
    assert.equal(result.complex, true)
    assert.equal(result.reason, '含 CTE')
    assert.deepEqual(result.columns, [
      { name: 'b', expression: 'a' },
      { name: 'a+1', expression: 'a+1' },
    ])
    assert.deepEqual(result.tables, ['x'])
    assert.equal('groupBy' in result, false)
    const recursive = parseSelectColumns('with recursive c as (select a from t) select a from c')
    assert.equal(recursive.complex, true)
    assert.equal(recursive.reason, '含 CTE')
    assert.deepEqual(recursive.columns, [{ name: 'a', expression: 'a' }])
    assert.deepEqual(recursive.tables, ['t'])
  })

  test('subquery in select, from, where or join is complex', () => {
    const where = parseSelectColumns('select a from t where id in (select id from u)')
    assert.equal(where.complex, true)
    assert.equal(where.reason, '含子查询')
    assert.deepEqual(where.columns, [{ name: 'a', expression: 'a' }])
    assert.deepEqual(where.tables, ['t', 'u'])

    const from = parseSelectColumns('select a as b from (select a from t) s')
    assert.equal(from.complex, true)
    assert.equal(from.reason, '含子查询')
    assert.deepEqual(from.columns, [{ name: 'b', expression: 'a' }])
    assert.deepEqual(from.tables, ['t'])

    const list = parseSelectColumns('select (select max(x) from u) as m, b from t')
    assert.equal(list.complex, true)
    assert.equal(list.reason, '含子查询')
    assert.equal(list.columns[0].name, 'm')
    assert.equal(list.columns[0].expression, '(select max(x) from u)')
    assert.ok(list.tables.includes('u'))
    assert.ok(list.tables.includes('t'))

    const joined = parseSelectColumns('select a from t join (select a from u) s on s.a = t.a')
    assert.equal(joined.complex, true)
    assert.equal(joined.reason, '含子查询')
  })

  test('union, intersect and except are complex; columns come from the first select', () => {
    const union = parseSelectColumns('select a, b+1 as c from t union all select x, y from u')
    assert.equal(union.complex, true)
    assert.equal(union.reason, '含 UNION')
    assert.deepEqual(union.columns, [
      { name: 'a', expression: 'a' },
      { name: 'c', expression: 'b+1' },
    ])
    assert.deepEqual(union.tables, ['t', 'u'])

    const intersect = parseSelectColumns('select a from t intersect select b from u')
    assert.equal(intersect.complex, true)
    assert.equal(intersect.reason, '含 INTERSECT')
    assert.deepEqual(intersect.columns, [{ name: 'a', expression: 'a' }])

    const except = parseSelectColumns('select a from t except select b from u')
    assert.equal(except.complex, true)
    assert.equal(except.reason, '含 EXCEPT')
    assert.deepEqual(except.tables, ['t', 'u'])
  })

  test('select * and t.* are complex', () => {
    const star = parseSelectColumns('select * from t')
    assert.equal(star.complex, true)
    assert.equal(star.reason, '含 SELECT *')
    assert.deepEqual(star.columns, [{ name: '*', expression: '*' }])
    assert.deepEqual(star.tables, ['t'])

    const qualified = parseSelectColumns('select t.*, a from t')
    assert.equal(qualified.complex, true)
    assert.equal(qualified.reason, '含 SELECT *')
    assert.equal(qualified.columns[0].expression, 't.*')
    assert.equal(qualified.columns[1].name, 'a')
  })

  test('empty string and garbage do not throw', () => {
    for (const input of ['', '   ', '@@@', 'not sql !!!', 'select', "select '", ';;;', '/* only */', '-- only\n']) {
      assert.doesNotThrow(() => parseSelectColumns(input))
      const result = parseSelectColumns(input)
      assert.equal(result.complex, true)
      assert.equal(result.reason, '无法解析')
      assert.ok(Array.isArray(result.columns))
      assert.ok(Array.isArray(result.tables))
    }
    assert.doesNotThrow(() => parseSelectColumns(undefined))
    assert.doesNotThrow(() => parseSelectColumns(null))
    assert.equal(parseSelectColumns(undefined).complex, true)
    assert.equal(parseSelectColumns('insert into t values (1)').reason, '无法解析')
  })

  test('keyword case, semicolon, distinct and a query with no from', () => {
    const result = parsed('SELECT DISTINCT t.a AS 编号 FROM t;')
    assert.equal(result.columns[0].name, '编号')
    assert.equal(result.columns[0].expression, 't.a')
    assert.deepEqual(result.columns[0].fields, [{ table: 't', column: 'a' }])
    const literal = parsed('select 1 as a, 2+3 b')
    assert.deepEqual(literal.tables, [])
    assert.equal(literal.columns[0].name, 'a')
    assert.equal(literal.columns[1].name, 'b')
    assert.equal(literal.columns[1].expression, '2+3')
    assert.deepEqual(literal.columns[1].fields, [])
  })
})
