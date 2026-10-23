/**
 * Group the 全部用例 table by rule so a shared note is written once.
 */
import { termOf } from '../../parts/terms.ts'

export interface GroupableCase {
  rule: string
  ruleName: string
  template: string
  note: string
  result: 'pass' | 'fail' | 'none'
}

export interface CaseGroup<T extends GroupableCase> {
  rule: string
  ruleName: string
  template: string
  notes: string[]
  rows: T[]
}

/**
 * Consecutive cases of the same rule, in incoming order.
 * @param rows - cases, already filtered to the selected template.
 * @returns one group per run of the same rule.
 */
export function groupCases<T extends GroupableCase>(rows: readonly T[]): CaseGroup<T>[] {
  const groups: CaseGroup<T>[] = []
  for (const row of rows) {
    const last = groups[groups.length - 1]
    if (last && last.rule === row.rule) {
      last.rows.push(row)
      if (row.note && !last.notes.includes(row.note)) last.notes.push(row.note)
    } else {
      groups.push({
        rule: row.rule,
        ruleName: row.ruleName,
        template: row.template,
        notes: row.note ? [row.note] : [],
        rows: [row],
      })
    }
  }
  return groups
}

/**
 * Collapsed-row summary. All-pass is exactly `7 条 · 全部通过`.
 * @param rows - one rule's cases.
 * @returns the short status phrase.
 */
export function caseGroupSummary(rows: readonly { result: 'pass' | 'fail' | 'none' }[]): string {
  const n = rows.length
  const failed = rows.filter(row => row.result === 'fail').length
  const passed = rows.filter(row => row.result === 'pass').length
  if (n > 0 && failed === 0 && passed === n) return `${n} 条 · 全部通过`
  if (passed === 0 && failed === 0) return `${n} 条 · 未执行`
  if (failed === n) return `${n} 条 · 全部未通过`
  if (failed > 0) return `${n} 条 · ${failed} 未通过`
  return `${n} 条 · ${passed} 通过`
}

/**
 * Pass-count badge for an expanded group header. Text stays within 6 characters.
 * @param rows - one rule's cases.
 * @returns label and tone.
 */
export function casePassBadge(rows: readonly { result: 'pass' | 'fail' | 'none' }[]): { label: string; tone: 'ok' | 'warn' | 'error' } {
  const total = rows.length
  const passed = rows.filter(row => row.result === 'pass').length
  const failed = rows.filter(row => row.result === 'fail').length
  const none = rows.filter(row => row.result === 'none').length
  if (total === 0 || none === total) return { label: '未执行', tone: 'warn' }
  const label = total >= 100 ? String(passed) : `${passed}/${total}`
  if (failed > 0) return { label, tone: 'error' }
  if (passed < total) return { label, tone: 'warn' }
  return { label, tone: 'ok' }
}

/**
 * Chinese template name. An unknown or empty id is omitted so an English key is not shown.
 * @param id - template id on the case.
 * @returns the glossary name, or ''.
 */
export function templateLabel(id: string): string {
  if (!id) return ''
  const zh = termOf(id)
  return zh !== id && /[\u4e00-\u9fff]/.test(zh) ? zh : ''
}
