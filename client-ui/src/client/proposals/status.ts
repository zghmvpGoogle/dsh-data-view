/** Status words for a decision-change proposal. Badge text stays within 6 characters. */

export type ProposalTone = 'ok' | 'warn' | 'error' | 'neutral'

const STATUS: Readonly<Record<string, { label: string; tone: ProposalTone }>> = {
  pending: { label: '待确认', tone: 'warn' },
  'needs-patch': { label: '待确认', tone: 'warn' },
  applied: { label: '已应用', tone: 'ok' },
  rejected: { label: '已驳回', tone: 'neutral' },
  failed: { label: '已回滚', tone: 'error' },
}

/**
 * Short status word.
 * @param status - proposal status.
 * @returns 待确认 / 已应用 / 已驳回 / 已回滚. Unknown statuses do not leak the English key.
 */
export function statusLabel(status: string): string {
  return STATUS[status]?.label ?? (/\p{Script=Han}/u.test(status) ? status : '待确认')
}

/**
 * Badge tone for a status. An applied proposal that was later taken back reads as 已回滚.
 * @param status - proposal status.
 * @param reverted - true when `revertedBy` is set.
 * @returns label and tone.
 */
export function statusBadge(status: string, reverted = false): { label: string; tone: ProposalTone } {
  if (reverted) return { label: '已回滚', tone: 'neutral' }
  return STATUS[status] ?? { label: statusLabel(status), tone: 'neutral' }
}
