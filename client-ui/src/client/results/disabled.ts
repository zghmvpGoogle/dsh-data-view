/**
 * Why an action is greyed out, written beside it (docs/foundation-plan.md F4.2): keyboard and touch users never see a
 * hover tip, so the reason is a line of text; `title` stays only as a supplement.
 * @param enabled - whether the action can run.
 * @param reason - the words to show when it cannot.
 * @returns the line, or null when the action is enabled or there is nothing to say.
 */
export function disabledReason(enabled: boolean, reason: string): string | null {
  return enabled || reason.trim() === '' ? null : reason
}
