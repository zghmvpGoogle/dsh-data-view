/**
 * One reply card per Turn (docs/foundation-plan.md F0.3): when the model renders more than once in a Turn
 * (a reply sent back by a guard, a reply amended with assumptions), only the last reply stays in the
 * Turn tail; the earlier ones fold into a collapsed group. Other cards (health, export, diff…) keep
 * their place and order.
 */

/** The meta kind of the four-part reply card. */
export const REPLY_KIND = 'dsa/render'

/** The Turn-tail cards split into what shows and the earlier replies that fold away. */
export interface FoldedCards<C> {
  /** Cards shown in order: every non-reply card and the last reply. */
  readonly shown: readonly C[]
  /** Earlier replies of the same Turn, oldest first. */
  readonly earlier: readonly C[]
}

/**
 * Keep only the Turn's last reply card in place.
 * @param cards - the Turn's cards in settlement order.
 * @returns shown cards (order kept) and the folded earlier replies.
 */
export function foldReplies<C extends { readonly meta: { readonly kind: string } }>(cards: readonly C[]): FoldedCards<C> {
  let last = -1
  cards.forEach((card, index) => { if (card.meta.kind === REPLY_KIND) last = index })
  const shown: C[] = [], earlier: C[] = []
  cards.forEach((card, index) => { (card.meta.kind === REPLY_KIND && index !== last ? earlier : shown).push(card) })
  return { shown, earlier }
}
