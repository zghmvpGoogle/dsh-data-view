// The library agrees with itself, and its review state means what it says.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { known } from './known-issues.mjs'
import { astRefs, evalExpr, EVALUATED, allLibraries, metaObjects, sameScore, score } from './library.mjs'

/**
 * Numbers an issue (problem, draft, suggestion, resolution) quotes about grade lines that this library's lines do not have:
 * "…在A到B之间" (lowest safety line to highest target line), "X 级目标线N", "X 级安全线N", "X 级 N/M", "X 级的等级线（目标线N，安全线M）".
 */
export function gradeLineMismatches(issues, lines, lowest, highest) {
  const byGrade = new Map(lines.map(l => [l.grade, l]))
  const num = text => Number(text)
  const bad = []
  for (const issue of issues) {
    for (const [field, text] of [['problem', issue.problem], ['draft', issue.draft], ['suggestion', issue.suggestion], ['decision', issue.resolution?.decision], ['rationale', issue.resolution?.rationale]]) {
      if (typeof text !== 'string') continue
      const at = what => bad.push(`#${issue.id}.${field}：${what}`)
      for (const m of text.matchAll(/(?:目标线|等级线|安全线)在(\d+(?:\.\d+)?)到(\d+(?:\.\d+)?)之间/g)) {
        if (num(m[1]) !== lowest || num(m[2]) !== highest) at(`区间 ${m[1]}–${m[2]}，本库等级线是 ${lowest}–${highest}`)
      }
      const check = (grade, kind, value) => {
        const line = byGrade.get(grade)
        if (!line) at(`${grade} 级不在本库的等级线里`)
        else if (line[kind] !== num(value)) at(`${grade} 级${kind === 'target' ? '目标线' : '安全线'} ${value}，本库是 ${line[kind]}`)
      }
      for (const m of text.matchAll(/([A-D]) 级目标线(\d+(?:\.\d+)?)/g)) check(m[1], 'target', m[2])
      for (const m of text.matchAll(/([A-D]) 级安全线(\d+(?:\.\d+)?)/g)) check(m[1], 'safety', m[2])
      for (const m of text.matchAll(/([A-D]) 级(?:的等级线)?[（(]?\s*(?:目标线)?(\d+(?:\.\d+)?)\s*[/，、]\s*(?:安全线)?(\d+(?:\.\d+)?)/g)) {
        check(m[1], 'target', m[2]); check(m[1], 'safety', m[3])
      }
    }
  }
  return bad
}

describe('等级线数值检查本身', () => {
  const lines = [{ grade: 'A', target: 96, safety: 70 }, { grade: 'D', target: 86, safety: 58 }]
  const issue = problem => [{ id: 1, problem }]
  test('抄自另一城市的区间和等级线会被发现', () => {
    assert.equal(gradeLineMismatches(issue('目标线在70到100之间'), lines, 58, 96).length, 1)
    assert.equal(gradeLineMismatches(issue('A 级目标线100，D 级安全线58'), lines, 58, 96).length, 1)
    assert.equal(gradeLineMismatches(issue('A 级 96/70、D 级 86/50'), lines, 58, 96).length, 1)
    assert.equal(gradeLineMismatches(issue('B 级目标线90'), lines, 58, 96).length, 1)
  })
  test('本城市自己的数值通过', () => {
    assert.deepEqual(gradeLineMismatches(issue('5.5 的等级线在58到96之间（A 级目标线96，D 级安全线58）'), lines, 58, 96), [])
    assert.deepEqual(gradeLineMismatches(issue('A 级 96/70、D 级 86/58；A 级的等级线（目标线96，安全线70）'), lines, 58, 96), [])
  })
})

for (const { city, label, library } of allLibraries()) {
  const measures = new Map(library.measures.map(m => [m.id, m]))
  const metrics = new Map(library.metrics.map(m => [m.id, m]))
  const rules = new Map([...library.scoringRules, ...library.gradeRules, ...library.payoutRules].map(r => [r.id, r]))

  describe(`指标库 ${label} · 内部一致`, () => {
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

    // Guide round 1 rule 2: numbers quoted in an issue narrative are this library's own grade lines, never another city's.
    test('疑点叙述里引用的等级线数值与本库的等级线一致', { todo: known(city, 'issue-grade-lines') }, () => {
      const lines = library.gradeRules.find(r => r.id === 'grade_monthly').lines.map(l => ({ grade: Object.values(l.group).join(''), target: l.targetLine, safety: l.safetyLine }))
      const lowest = Math.min(...lines.map(l => l.safety)), highest = Math.max(...lines.map(l => l.target))
      assert.deepEqual(gradeLineMismatches(library.validationIssues, lines, lowest, highest), [])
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
