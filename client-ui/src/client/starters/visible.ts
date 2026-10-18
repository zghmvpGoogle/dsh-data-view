/**
 * Session fields that say whether the composer still has no messages.
 * `blank` is SessionSnapshot.blank (folded prefix has no turn). A local
 * submission echo is already a message even while `blank` is still true.
 */
export interface StarterSession {
  readonly blank: boolean
  readonly pendingSubmissions: readonly unknown[]
}

/**
 * Composer fields that say whether the user has started a draft.
 * Names match InputState: `draft` is the editor text, `phase` is idle only
 * while `'plain'`.
 */
export interface StarterInput {
  readonly draft: string
  readonly attachmentIds: readonly unknown[]
  readonly occurrences: readonly unknown[]
  readonly queue: readonly unknown[]
  readonly phase: string
}

/**
 * Show starters only on a message-less session whose composer is still empty.
 * @param session - InputZone.session.
 * @param input - InputZone.input.
 * @returns whether the row should render.
 */
export function startersVisible(session: StarterSession, input: StarterInput): boolean {
  return session.blank
    && session.pendingSubmissions.length === 0
    && input.phase === 'plain'
    && input.draft === ''
    && input.attachmentIds.length === 0
    && input.occurrences.length === 0
    && input.queue.length === 0
}
