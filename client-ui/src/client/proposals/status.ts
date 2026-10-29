/** Status words for a decision-change proposal. Badge text stays within 6 characters. */

export type ProposalTone = 'ok' | 'warn' | 'error' | 'neutral'

const STATUS: Readonly<Record<string, { label: string; tone: ProposalTone }>> = {
  pending: { label: '待确认', tone: 'warn' },
  // Missing executable patch ops. Not the same as 待确认: the analyst cannot confirm yet.
  'needs-patch': { label: '缺修改操作', tone: 'warn' },
  applied: { label: '已应用', tone: 'ok' },
  rejected: { label: '已驳回', tone: 'neutral' },
  // Tests failed and the system undid the write. Not 已回滚 — that word is a user-started revert.
  failed: { label: '应用失败', tone: 'error' },
}

const DETAIL: Readonly<Record<string, string>> = {
  failed: '应用时测试未通过，已自动撤销，库未改变',
  'needs-patch': '这条提案还没有可执行的修改操作，补上后才能确认',
}

/**
 * Short status word.
 * @param status - proposal status.
 * @returns 待确认 / 缺修改操作 / 已应用 / 已驳回 / 应用失败. Unknown statuses do not leak the English key.
 */
export function statusLabel(status: string): string {
  return STATUS[status]?.label ?? (/\p{Script=Han}/u.test(status) ? status : '待确认')
}

/**
 * Badge tone for a status. An applied proposal that was later taken back by the user reads as 已回滚.
 * `failed` stays 应用失败 even though the system undid the write.
 * @param status - proposal status.
 * @param reverted - true when `revertedBy` is set (user revert), not when apply failed.
 * @returns label and tone.
 */
export function statusBadge(status: string, reverted = false): { label: string; tone: ProposalTone } {
  if (reverted) return { label: '已回滚', tone: 'neutral' }
  return STATUS[status] ?? { label: statusLabel(status), tone: 'neutral' }
}

/**
 * The one-sentence explanation locked to a status. Empty when the status has no fixed sentence.
 * @param status - proposal status.
 * @returns the sentence without a trailing period, or ''.
 */
export function statusDetail(status: string): string {
  return DETAIL[status] ?? ''
}

/**
 * What to say when apply did not stick.
 * A test failure (or an unexplained failure) is the automatic undo.
 * A Chinese error that is not a test failure is shown as written, so a stale proposal is not called a test failure.
 * @param error - `proposal.error`, if any.
 * @param testTail - `proposal.testTail`, if the test runner left output.
 * @returns the detail sentence.
 */
export function failedExplanation(error: string | null | undefined, testTail: string | null | undefined): string {
  const text = error?.trim() ?? ''
  const tested = Boolean(testTail?.trim()) || /测试|库校验|npm test/.test(text)
  if (!tested && text && /[\u4e00-\u9fff]/.test(text)) return text
  return statusDetail('failed')
}
