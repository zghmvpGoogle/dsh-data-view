// The library agrees with itself, and its review state means what it says.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { known } from './known-issues.mjs'
import { astRefs, evalExpr, EVALUATED, libraries, metaObjects, sameScore, score } from './library.mjs'

for (const { city, library } of libraries()) {
  const measures = new Map(library.measures.map(m => [m.id, m]))
  const metrics = new Map(library.metrics.map(m => [m.id, m]))
  const rules = new Map([...library.scoringRules, ...library.gradeRules, ...library.payoutRules].map(r => [r.id, r]))

  describe(`指标库 ${city} · 内部一致`, () => {
    test('权重项合计 100', () => {
      assert.equal(library.scoringRules.filter(r => r.category === 'weight').reduce((sum, r) => sum + r.weight, 0), 100)
    })

    test('公式引用的度量和指标都存在', { todo: known(city, 'ast-refs') }, () => {
      const missing = library.metrics.flatMap(m => astRefs(m.formula.ast).filter(ref => !measures.has(ref) && !metrics.has(ref)).map(ref => `${m.id}→${ref}`))
      assert.deepEqual(missing, [])
    })

    test('dependencies 与公式引用一致', { todo: known(city, 'dependencies') }, () => {
      const differ = library.metrics.filter(m => m.formula.ast).filter(m => [...new Set(astRefs(m.formula.ast))].sort().join() !== [...new Set(m.dependencies)].sort().join()).map(m => m.id)
      assert.deepEqual(differ, [])
    })

    test('计分规则引用的指标都存在', () => {
      assert.deepEqual(library.scoringRules.filter(r => r.metric && !metrics.has(r.metric)).map(r => `${r.id}→${r.metric}`), [])
    })

    test('分段锚点单调，且与方向一致', { todo: known(city, 'anchors-monotonic') }, () => {
      const bad = library.scoringRules.filter(r => r.params?.anchors && r.params.direction).filter(r => {
        // Expressions of one target X are ordered by setting X = 1; other parameters cannot be ordered.
        const points = r.params.anchors.map(a => ({ value: evalExpr(a.value, { X: 1 }), score: a.score }))
        if (points.some(p => Number.isNaN(p.value))) return false
        points.sort((a, b) => a.value - b.value)
        const rising = points.every((p, i) => i === 0 || p.score > points[i - 1].score)
        const falling = points.every((p, i) => i === 0 || p.score < points[i - 1].score)
        return r.params.direction === 'higher' ? !rising : !falling
      }).map(r => r.id)
      assert.deepEqual(bad, [])
    })

    test('用例都指向存在的规则', () => {
      assert.deepEqual(library.testCases.filter(tc => !rules.has(tc.rule)).map(tc => tc.id), [])
    })

    test('可执行模板的用例全部通过', { todo: known(city, 'test-cases') }, () => {
      const failed = library.testCases.filter(tc => EVALUATED.has(rules.get(tc.rule)?.template)).flatMap(tc => {
        const got = score(rules.get(tc.rule), tc.input)
        return sameScore(got, tc.expected) ? [] : [`${tc.id}：期望 ${JSON.stringify(tc.expected)}，得到 ${JSON.stringify(got)}`]
      })
      assert.deepEqual(failed, [])
    })

    test('每条用例要么能执行，要么注明“不可执行”及原因', { todo: known(city, 'test-cases-executable') }, () => {
      const blocked = library.testCases
        .filter(tc => !EVALUATED.has(rules.get(tc.rule)?.template) && !/^不可执行：./.test(tc.note ?? ''))
        .map(tc => `${tc.id}（${rules.get(tc.rule)?.template ?? rules.get(tc.rule)?.machine?.template ?? '未建模'}）`)
      assert.deepEqual(blocked, [])
    })

    // A low-confidence object may be open (an open issue says why) or confirmed (a resolved
    // issue records the decision and its rationale); a bare confirmation is never enough.
    const explainedOpen = new Set(library.validationIssues.filter(i => i.status === 'open').flatMap(i => i.refs ?? []))
    const explainedDecided = new Set(library.validationIssues.filter(i => i.status === 'resolved' && i.resolution?.decision && i.resolution?.rationale).flatMap(i => i.refs ?? []))

    test('置信度低于 0.7 的对象，确认时都有写明理由的决策', { todo: known(city, 'low-confidence-confirmed') }, () => {
      const bad = metaObjects(library).filter(({ object }) => object.meta.status === 'confirmed' && object.meta.confidence < 0.7 && !explainedDecided.has(object.id)).map(({ object }) => `${object.id}（${object.meta.confidence}）`)
      assert.deepEqual(bad, [])
    })

    test('置信度低于 0.7 的对象都有疑点说明原因（未决或已决）', { todo: known(city, 'low-confidence-explained') }, () => {
      const bare = metaObjects(library).filter(({ object }) => object.meta.confidence < 0.7 && !explainedOpen.has(object.id) && !explainedDecided.has(object.id)).map(({ object }) => `${object.id}（${object.meta.confidence}）`)
      assert.deepEqual(bare, [])
    })

    test('已解决的疑点都写明决策和理由', { todo: known(city, 'issue-rationale') }, () => {
      const bare = library.validationIssues.filter(i => i.status === 'resolved' && !(i.resolution?.decision && i.resolution?.rationale)).map(i => i.id)
      assert.deepEqual(bare, [])
    })

    test('疑点决策不是逐字照抄机器建议', { todo: known(city, 'issue-copied') }, () => {
      const copied = library.validationIssues.filter(i => i.resolution && i.resolution.decision === i.suggestion).map(i => i.id)
      assert.deepEqual(copied, [])
    })

    test('写明“确认前不要用”的疑点没有被标为已解决', { todo: known(city, 'issue-blocking') }, () => {
      const bad = library.validationIssues.filter(i => i.status === 'resolved' && /确认前不要|不要用/.test(i.resolution?.decision ?? '')).map(i => i.id)
      assert.deepEqual(bad, [])
    })

    test('展示公式写出了执行公式引用的全部度量', { todo: known(city, 'formula-display') }, () => {
      const name = id => (measures.get(id) ?? metrics.get(id))?.name ?? id
      const differ = library.metrics.filter(m => m.formula.ast).flatMap(m => {
        const absent = [...new Set(astRefs(m.formula.ast))].map(name).filter(n => !m.formula.display.includes(n))
        return absent.length ? [`${m.name}：缺 ${absent.join('、')}`] : []
      })
      assert.deepEqual(differ, [])
    })
  })
}
