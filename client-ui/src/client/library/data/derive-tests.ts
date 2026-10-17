/** Test-case runs per rule and template, and the case list for the 模板与用例 view. */
import type { LibraryDoc } from '../../remote.ts'
import type { DeriveContext } from './derive.ts'
import { EVALUATED, sameScore, score } from './expr.ts'
import { clip, TEMPLATE_NAMES } from './names.ts'
import type { CaseRow, TemplateModel, TestTotals } from './model.ts'

type Json = any

const EMPTY: TestTotals = { total: 0, executable: 0, passed: 0 }
const add = (a: TestTotals, b: TestTotals): TestTotals => ({ total: a.total + b.total, executable: a.executable + b.executable, passed: a.passed + b.passed })

/** The rule (scoring, grade, or payout) a case targets. */
function ruleOf(doc: LibraryDoc, id: string): Json {
  return [...doc.scoringRules, ...doc.gradeRules, ...doc.payoutRules].find((r: Json) => r.id === id)
}

function run(rule: Json, testCase: Json): { got: unknown } | undefined {
  if (!rule || !EVALUATED.has(rule.template)) return undefined
  try {
    return { got: score(rule, testCase.input) }
  } catch {
    return { got: undefined }
  }
}

/**
 * Count the cases per rule.
 * @param doc - the library.
 * @returns totals keyed by rule id.
 */
export function testTotalsByRule(doc: LibraryDoc): Map<string, TestTotals> {
  const byRule = new Map<string, TestTotals>()
  const rules = new Map<string, Json>([...doc.scoringRules, ...doc.gradeRules, ...doc.payoutRules].map((r: Json) => [r.id, r]))
  for (const tc of doc.testCases as Json[]) {
    const totals = { ...(byRule.get(tc.rule) ?? EMPTY) }
    const result = run(rules.get(tc.rule), tc)
    totals.total++
    if (result !== undefined) {
      totals.executable++
      if (sameScore(result.got, tc.expected)) totals.passed++
    }
    byRule.set(tc.rule, totals)
  }
  return byRule
}

/**
 * Group the cases by scoring template.
 * @param ctx - shared lookups.
 * @returns one row per template in use.
 */
export function deriveTemplates(ctx: DeriveContext): TemplateModel[] {
  const { doc } = ctx
  const tests = testTotalsByRule(doc)
  return Object.entries(TEMPLATE_NAMES).map(([id, name]) => {
    const rules = [
      ...doc.scoringRules.filter((r: Json) => r.template === id),
      ...doc.gradeRules.filter((g: Json) => g.machine?.template === id),
      ...doc.payoutRules.filter((p: Json) => p.machine?.template === id),
    ]
    return { id, name, usedBy: rules.length, evaluator: EVALUATED.has(id), tests: rules.reduce((acc, r: Json) => add(acc, tests.get(r.id) ?? EMPTY), EMPTY) }
  }).filter(t => t.usedBy > 0)
}

const show = (value: unknown): string => value === null || value === undefined ? '—' : typeof value === 'string' ? value
  : JSON.stringify(value, (_key, v: unknown) => typeof v === 'number' ? +v.toFixed(6) : v)

/**
 * List every test case with its computed result.
 * @param ctx - shared lookups.
 * @returns the cases in library order.
 */
export function deriveCases(ctx: DeriveContext): CaseRow[] {
  const { doc, nameOf } = ctx
  return (doc.testCases as Json[]).map((tc): CaseRow => {
    const rule = ruleOf(doc, tc.rule)
    const result = run(rule, tc)
    return {
      id: tc.id, rule: tc.rule, ruleName: nameOf(tc.rule), template: rule?.template ?? rule?.machine?.template ?? '',
      input: clip(show(tc.input?.X ?? tc.input?.x ?? tc.input?.value ?? tc.input), 120), expected: show(tc.expected),
      got: result === undefined ? null : show(result.got),
      result: result === undefined ? 'none' : sameScore(result.got, tc.expected) ? 'pass' : 'fail',
      note: tc.note ?? '', sources: tc.source ?? [],
    }
  })
}
