/**
 * Turn-tail cards: the analysis results of a completed Turn, rendered open
 * beneath the closing prose so the folded Tool group never hides the answer.
 */
import { useMemo } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { TraceRecord } from '@dsa/fixtures'
import type { CardContext, WorkbenchInjected } from '../contract.ts'
import type { NS } from '../locales.ts'
import type { WorkbenchStore } from '../store.ts'
import { OpenRight, ResultCard, resultRefOf } from '../views/ToolView.tsx'
import { foldReplies } from './fold.ts'
import { selectTurnCards, type DsaTurnCard } from './turn-cards.ts'
import css from './TurnCards.module.css'

/** Props of the Turn-tail entry. */
export type TurnCardsProps = PropsRuntime<'conversation.chat.turnTail'>
  & PropsLocale<typeof NS>
  & PropsStore<WorkbenchStore>
  & InjectFace<WorkbenchInjected>

const NO_TRACES: Readonly<Record<string, TraceRecord>> = {}

/**
 * Render the analysis cards the Turn settled; earlier replies of the Turn fold under the last one (F0.3).
 * @param props - closing Turn, copy, store, and workbench navigation.
 * @returns the cards, or null when the Turn produced none.
 */
export function TurnCards({ turn, seq, t, useStore, actions, openTrace, openLibrary, openResult, sessionId }: TurnCardsProps) {
  const cards = useMemo(() => foldReplies(selectTurnCards(turn, seq)), [turn, seq])
  const confirmed = useStore(state => state.confirmedMappings)
  if (cards.shown.length === 0) return null
  const render = (card: DsaTurnCard) => {
    const context: CardContext = { t, openTrace, openLibrary, openResult, ...(sessionId !== undefined ? { sessionId } : {}), traces: 'traces' in card.meta ? card.meta.traces : NO_TRACES }
    const ref = resultRefOf(card.meta)
    return (
      <div key={card.callId} className={css.card} data-dsa-card={card.meta.kind}>
        {ref && sessionId !== undefined ? <div className={css.cardTools}><OpenRight label={t('result.openHere')} onOpen={() => { openResult(sessionId, ref) }} /></div> : null}
        <ResultCard meta={card.meta} context={context} confirmed={confirmed} onConfirm={actions.confirmMapping} />
      </div>
    )
  }
  return (
    <div className={css.cards}>
      {cards.shown.map(render)}
      {cards.earlier.length > 0 ? (
        <details className={css.earlier} data-dsa-earlier={cards.earlier.length}>
          <summary>{t('turn.earlierReplies', { n: String(cards.earlier.length) })}</summary>
          <div className={css.cards}>{cards.earlier.map(render)}</div>
        </details>
      ) : null}
    </div>
  )
}
