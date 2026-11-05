// Judgments of the real-data smoke run (docs/foundation-plan.md F5.1). Pure: the runner (real-smoke.mjs) collects page
// text, table cells and events; these functions decide pass / fail. The verdict names stages and rules only, never the
// numbers or names on the page, so it can be written to the repository; the page text stays in the acceptance dir.

/** English error text that must not reach the body (F4.1). */
const ENGLISH_ERROR = /\b(?:[A-Z][a-zA-Z]*Error|Cannot read propert|is not a function|is not defined|undefined is not|ECONN[A-Z]+|ENOENT|EACCES|Unexpected token|Internal Server Error|stack trace)\b|\n\s+at [\w.<>]+ \(/

/** Lines of `text` with an English error, at most `limit`. */
export function englishErrors(text, limit = 5) {
  return String(text ?? '').split('\n').filter(line => ENGLISH_ERROR.test(line)).slice(0, limit)
}

/** A table cell that is a number written against ui-guidelines 4.11; null when it is fine or not a number. */
export function numberProblem(cell) {
  const text = String(cell ?? '').trim()
  if (!text || !/\d/.test(text)) return null
  // ids, dates, periods and run ids are text (4.11 不按数字处理)
  if (/^\d{4}-\d{2}(-\d{2})?( \d{2}:\d{2})?$/.test(text) || /^[A-Za-z]+[-_]?\w*$/.test(text) || /^run-/.test(text)) return null
  if (/(^|[\s(（])-\d/.test(text)) return 'ascii-minus'
  const number = /^[+−]?([\d,]+)(?:\.(\d+))?\s*(%|分|元|单|个|分钟|万)?$/.exec(text)
  if (!number) return null
  const [, whole, decimals = '', unit = ''] = number
  if (!whole.includes(',') && whole.replace(/^0+/, '').length >= 4) return 'no-grouping'
  if (whole.includes(',') && !/^\d{1,3}(,\d{3})+$/.test(whole)) return 'bad-grouping'
  if (unit === '%' && (decimals.length < 2 || decimals.length > 3)) return 'percent-decimals'
  if (!unit && decimals.length > 4) return 'too-many-decimals'
  return null
}

/** Table cells of a saved page text: table rows are the lines whose cells are separated by tabs. */
export function tableCells(text) {
  return String(text ?? '').split('\n').filter(line => line.includes('\t')).flatMap(line => line.split('\t')).map(c => c.trim()).filter(Boolean)
}

/**
 * One stage's findings.
 * @param stage - { name, text, cells, pageErrors, traceOpened?, expect: { fetched?, partial?, trace? } }
 * @returns the rule ids that failed, each with a count; no page content.
 */
export function judgeStage(stage) {
  const findings = []
  if ((stage.pageErrors ?? []).length) findings.push({ rule: 'pageerror', count: stage.pageErrors.length })
  const english = englishErrors(stage.text)
  if (english.length) findings.push({ rule: 'english-error', count: english.length })
  const counts = new Map()
  for (const cell of stage.cells ?? []) {
    const problem = numberProblem(cell)
    if (problem) counts.set(problem, (counts.get(problem) ?? 0) + 1)
  }
  for (const [rule, count] of counts) findings.push({ rule: `number:${rule}`, count })
  const expect = stage.expect ?? {}
  if (expect.fetched && !/数据取于 \d/.test(stage.text ?? '')) findings.push({ rule: 'no-fetched-time', count: 1 })
  if (expect.partial === true && !/结果不完整/.test(stage.text ?? '')) findings.push({ rule: 'no-partial-notice', count: 1 })
  if (expect.partial === false && /结果不完整/.test(stage.text ?? '')) findings.push({ rule: 'unexpected-partial-notice', count: 1 })
  if (expect.trace && !stage.traceOpened) findings.push({ rule: 'trace-not-opened', count: 1 })
  return { stage: stage.name, passed: findings.length === 0, findings }
}

/** The verdict of a run: passed when every stage passed; reasons are `stage: rule ×count`, safe to commit. */
export function verdict(stages) {
  const judged = stages.map(judgeStage)
  const reasons = judged.flatMap(s => s.findings.map(f => `${s.stage}: ${f.rule} ×${f.count}`))
  return { passed: reasons.length === 0, stages: judged.map(s => ({ stage: s.stage, passed: s.passed })), reasons }
}
