/**
 * What the proposal buttons do. Rejecting is a plain Remote call. Confirming applies the proposal, and applying
 * needs dsh's approval, which exists only inside a conversation turn: the button first tries the Remote
 * `applyProposal` for the conversation it knows, and when that conversation has no open turn it sends the
 * confirmation as a message instead. The assistant then calls `decision_apply`, whose pre-execute ask is the dsh
 * approval prompt the user answers in the conversation.
 */
import { reloadCached, reloadLibrary } from '../library/data/index.ts'
import { libraryRemote } from '../remote.ts'

/** The conversation the last proposal card was rendered in; the 变更 page, which has no session of its own, uses it. */
let lastSessionId: string | undefined

/** Remember the conversation a session-scoped card belongs to. */
export function rememberSession(sessionId: string): void {
  lastSessionId = sessionId
}

/** Sends a prompt into a conversation; supplied by the client plugin. */
export type SendPrompt = (sessionId: string, text: string) => Promise<void>

let send: SendPrompt | undefined

/** Register the prompt sender (client plugin body). */
export function bindSendPrompt(fn: SendPrompt): void {
  send = fn
}

/** The text the confirm button sends; the scripted and real assistants both key on it. */
export const confirmText = (id: string): string => `确认应用决策提案 ${id}`

/** How a confirm click ended. */
export type ConfirmOutcome =
  | { kind: 'applied'; proposal: { status: string } }
  | { kind: 'asked'; sessionId: string }

/**
 * Confirm a proposal.
 * @param id - proposal id.
 * @param sessionId - conversation of the card; omitted uses the last one a card was shown in.
 * @returns `applied` when the Host applied it under an approval asked in that conversation's open turn, `asked` when
 *   the confirmation went to the conversation as a message and the approval is still to come.
 * @throws when there is no conversation to ask in, the approval was refused, or the Host failed.
 */
export async function confirmProposal(id: string, sessionId?: string): Promise<ConfirmOutcome> {
  const session = sessionId ?? lastSessionId
  if (!session) throw new Error('没有可以审批的对话：请在对话里打开这条提案，或发送“' + confirmText(id) + '”')
  try {
    const proposal = await libraryRemote().applyProposal(id, session)
    reloadLibrary()
    return { kind: 'applied', proposal }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // No open turn (or no such live agent): ask in the conversation instead.
    if (!message.includes('对话回合内') && !message.includes('需要在一个对话里审批')) throw error
    if (!send) throw error
    await send(session, confirmText(id))
    return { kind: 'asked', sessionId: session }
  }
}

/**
 * Reject a pending proposal.
 * @param id - proposal id.
 * @param reason - why; omitted records a default.
 */
export async function rejectProposal(id: string, reason?: string): Promise<void> {
  await libraryRemote().rejectProposal(id, reason?.trim() || '用户在界面上驳回')
  reloadCached('proposals')
}
