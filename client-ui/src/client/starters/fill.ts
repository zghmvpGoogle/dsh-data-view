/** The SessionInput verbs this row uses. Submit is intentionally absent. */
export interface StarterDraftTarget {
  setDraft(text: string): void
  focus(): void
}

/**
 * Put one question in the composer and return the keyboard to it.
 * Does not submit — the user edits, then sends.
 * @param input - session input facade (`SessionInputResolver.for(actx)`).
 * @param text - question text.
 */
export function fillStarterDraft(input: StarterDraftTarget, text: string): void {
  input.setDraft(text)
  input.focus()
}
