// L1 citation integrity: every library quote points at real scheme text and says
// what that text says; the library covers the cities its scheme covers.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { known } from './known-issues.mjs'
import { allLibraries, metaObjects } from './library.mjs'
import { buildGolden, norm, resolve, ROOT, units } from './scheme.mjs'

const citiesOf = period => [...new Set(Object.values(buildGolden(period).cities).flatMap(facts => facts.applicable.cities))]

for (const { city, period, label, library, tree, facts } of allLibraries()) {
  const allCities = citiesOf(period)
  describe(`指标库 ${label} · 原文引用`, () => {
    test('每个原文块都能在方案中定位', { todo: known(city, 'source-resolves') }, () => {
      const missing = library.sourceBlocks.filter(block => resolve(tree, block.id) === undefined).map(block => block.id)
      assert.deepEqual(missing, [])
    })

    test('引用文字与方案原文一致', { todo: known(city, 'source-text') }, () => {
      const differ = library.sourceBlocks
        .filter(block => resolve(tree, block.id) !== undefined && !norm(resolve(tree, block.id)).includes(norm(block.text)))
        .map(block => ({ id: block.id, library: block.text, scheme: resolve(tree, block.id) }))
      assert.deepEqual(differ, [])
    })

    // Guide round 1 rule 1 (merged cells are cited whole), enforced for every library: a block without an `_n`
    // suffix is the whole text of its address; only a fragment (`_n`) may quote less.
    test('没有 _n 后缀的引用是该地址的整格原文', { todo: known(city, 'source-whole') }, () => {
      const partial = library.sourceBlocks
        .filter(block => !/_\d+$/.test(block.id) && resolve(tree, block.id) !== undefined && norm(resolve(tree, block.id)) !== norm(block.text))
        .map(block => ({ id: block.id, library: block.text, scheme: resolve(tree, block.id) }))
      assert.deepEqual(partial, [])
    })

    test('适用区域写明“不包含…”时，库里有疑点和对应的范围规则', { todo: known(city, 'scope-exclusion') }, () => {
      const scope = units(tree).find(unit => /^本方案适用于[:：]/.test(norm(unit.text)))
      const clause = /(不包含|不包括|不含)([^（(，,。；;]+)/.exec(norm(scope?.text))
      if (!clause) return
      const issue = library.validationIssues.find(i => norm(i.original).includes(norm(clause[0])))
      assert.ok(issue, `没有疑点引用“${clause[0]}”`)
      assert.ok(issue.source.some(id => id.replace(/_\d+$/, '') === scope.address), '疑点没有引用适用区域那一句')
      if (clause[2].includes('测试站点')) assert.ok(library.overrides.some(o => o.id === 'override_test_sites_excluded'), '缺少范围覆盖规则 override_test_sites_excluded')
    })

    test('对象引用的原文块都已登记', { todo: known(city, 'source-registered') }, () => {
      const registered = new Set(library.sourceBlocks.map(block => block.id))
      const dangling = metaObjects(library).flatMap(({ object }) => (object.meta.source ?? []).filter(id => !registered.has(id)).map(id => `${object.id}→${id}`))
      assert.deepEqual(dangling, [])
    })

    test('方案身份与目录一致', () => {
      assert.equal(library.scheme.versionId, `xiaoxiang_partner_station:${city}:${period}`)
      assert.equal(library.scheme.period, period)
      assert.equal(library.scheme.label, `${library.scheme.scope.values.join('、')}合作商站点考核 ${period}`)
    })

    test('解析树副本为库目录内的相对路径，且与 reference 逐字节相同', { todo: known(city, 'source-tree') }, () => {
      assert.equal(library.scheme.source.tree, 'source/tree.slim.json')
      const copy = join(ROOT, 'data/library', period, city, 'source/tree.slim.json')
      assert.ok(readFileSync(copy).equals(readFileSync(join(ROOT, 'reference', period, `${city}.json`))))
    })

    test('适用城市与方案一致', { todo: known(city, 'scope') }, () => {
      assert.deepEqual([...library.scheme.scope.values].sort(), [...facts.applicable.cities].sort())
    })

    test('库中出现的城市名都出现在本方案原文中', { todo: known(city, 'foreign-city') }, () => {
      const schemeText = units(tree).map(unit => norm(unit.text)).join('\n')
      const strings = []
      const walk = (value, path) => {
        if (typeof value === 'string') strings.push({ path, value })
        else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) walk(child, `${path}.${key}`)
      }
      walk({ ...library, changeLog: undefined }, city)
      const foreign = strings.flatMap(({ path, value }) => allCities.filter(name => value.includes(name) && !schemeText.includes(name)).map(name => `${name} @ ${path}`))
      assert.deepEqual(foreign, [])
    })
  })
}
