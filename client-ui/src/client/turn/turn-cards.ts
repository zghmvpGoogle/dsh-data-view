/**
 * Turn-scoped projection of the analysis results that read as the Turn's
 * answer: the data health card, the four-part reply, the import and diff
 * cards, and the export card. A completed Turn folds its Tool group, so these
 * render through ui-chat's `conversation.chat.turnTail` seat beneath the
 * closing prose instead of inside the folded group. The cards are narrowed
 * from persisted `tool/result.meta`, so Session-log replay reproduces them.
 */
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/surface'
import type { ConversationNodeDefinition, TurnLocation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { DsaMeta } from '@dsa/fixtures'
import { readMeta } from '../contract.ts'

/** Meta kinds shown at Turn level. */
const TURN_LEVEL: ReadonlySet<DsaMeta['kind']> = new Set(['dsa/health', 'dsa/render', 'dsa/import', 'dsa/diff', 'dsa/export', 'dsa/proposal', 'dsa/reconcile'])

/** One analysis card settled in a Turn. */
export interface DsaTurnCard {
  readonly callId: string
  readonly tool: string
  readonly seq: number
  readonly meta: DsaMeta
}

/** Cards published against one Turn. */
export interface DsaTurnData {
  readonly cards: readonly DsaTurnCard[]
}

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface ConversationTurnDataMap {
    /** Analysis cards settled in this Turn, in settlement order. */
    'dsa-cards': DsaTurnData
  }
}

interface TurnState {
  readonly turn: number
  readonly calls: ReadonlyMap<string, string>
  readonly cards: readonly DsaTurnCard[]
}

/**
 * Select the cards one Turn settled up to its end.
 * @param turn - the closing Turn.
 * @param seq - the owner's sequence, used when the Turn has no recorded end.
 * @returns cards in settlement order; empty when the Turn produced none.
 */
export function selectTurnCards(turn: TurnLocation, seq: number): readonly DsaTurnCard[] {
  const data = turn.data.get('dsa-cards')
  const bound = turn.end?.seq ?? seq
  return data === undefined ? [] : data.cards.filter(card => card.seq <= bound)
}

/** Turn-local accumulator of analysis cards; it publishes no view Node. */
export const dsaTurnDefinition: ConversationNodeDefinition<TurnState> = {
  kind: 'dsa-cards',
  match: (event) => {
    if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
    if (event.type === 'tool/call') return { id: String(event.data.turn), role: 'update' }
    if (event.type === 'tool/result' && isAppendSurfaceEvent(event)) return { id: String(event.data.turn), role: 'update' }
    return null
  },
  start: (_context, match) => {
    if (match.event.type !== 'turn/start') throw new Error('dsa-cards start requires turn/start')
    return { turn: match.event.data.turn, calls: new Map(), cards: [] }
  },
  update: (context, match) => {
    if (match.event.type === 'tool/call') {
      const calls = new Map(context.state.calls)
      calls.set(String(match.event.data.callId), match.event.data.name)
      return { ...context.state, calls }
    }
    if (match.event.type !== 'tool/result') return context.state
    const callId = String(match.event.data.message.source.callId)
    const tool = context.state.calls.get(callId)
    if (tool === undefined || match.event.data.message.isError === true) return context.state
    const meta = readMeta({ meta: match.event.data.meta })
    if (meta === undefined || !TURN_LEVEL.has(meta.kind)) return context.state
    return { ...context.state, cards: [...context.state.cards, { callId, tool, seq: match.event.seq, meta }] }
  },
  buildLocationData: (context, scope, previous) => {
    if (scope !== 'turn' || context.state === undefined) return null
    if (previous?.kind === 'turn' && previous.turn === context.state.turn && previous.key === 'dsa-cards'
      && previous.value.cards === context.state.cards) return previous
    return { kind: 'turn', turn: context.state.turn, key: 'dsa-cards', value: { cards: context.state.cards } }
  },
}
