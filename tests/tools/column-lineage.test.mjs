// Inline column lineage nodes (tools/src/column-lineage.ts).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { derivedNode, fieldNode, formulaTokens, inline, isLibraryLink, libraryLink, modelTextNode, queryNode } from '../../tools/src/column-lineage.ts'

describe('column lineage nodes', () => {
  test('formula template: placeholders become refs, the rest plain text', () => {
    const tokens = formulaTokens('差异 = {引擎值} − {官方值}', { 引擎值: { column: 'engine' }, 官方值: { column: 'official' } })
    assert.deepEqual(tokens, [
      { text: '差异 = ' },
      { text: '引擎值', ref: { column: 'engine' } },
      { text: ' − ' },
      { text: '官方值', ref: { column: 'official' } },
    ])
    assert.equal(tokens.map(token => token.text).join(''), '差异 = 引擎值 − 官方值')
  })

  test('a placeholder without a ref is a tool bug', () => {
    assert.throws(() => formulaTokens('失分 = {权重} − {得分}', { 权重: { column: 'weight' } }), /no ref for \{得分\}/)
  })

  test('derived node carries kind label and formula', () => {
    const node = derivedNode('失分', '失分 = {权重} − {得分}', { 权重: libraryLink('v1', 'sr_a'), 得分: libraryLink('v1', 'sr_a') }, { unit: '分' })
    assert.equal(node.kind, 'derived')
    assert.equal(node.kindLabel, '工具计算')
    assert.equal(node.unit, '分')
    assert.equal(node.formula?.length, 4)
  })

  test('query node without a formula is complex and keeps the source', () => {
    const source = { dataSource: '合成数仓', synthetic: true, sample: false, columns: ['推配单量'], sql: 'with t as (select 1) select * from t' }
    const node = queryNode('单量', null, source)
    assert.equal(node.complex, true)
    assert.equal(node.formula, undefined)
    assert.deepEqual(node.source, source)
    assert.equal(fieldNode('推配单量', source).kindLabel, '数据库字段')
  })

  test('model text column and link guard', () => {
    assert.equal(modelTextNode('说明').description, '模型撰写，非计算结果。')
    assert.equal(isLibraryLink(libraryLink('v1', 'm_x')), true)
    assert.equal(isLibraryLink(inline(modelTextNode('说明'))), false)
    assert.equal(isLibraryLink({ column: 'a' }), false)
  })
})
