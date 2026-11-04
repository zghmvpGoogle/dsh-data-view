/**
 * Blank-session starter row in `conversation.input.dock`. A click fills the
 * composer and focuses it; it does not send.
 */
import { useId } from 'react'
import { libraryRemote } from '../remote.ts'
import { useCached } from '../library/data/cache.ts'
import clsx from 'clsx'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: SlotMap entry for conversation.input.dock (owner props are InputZone).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { NS } from '../locales.ts'
import { starterPrompts } from './prompts.ts'
import { startersVisible } from './visible.ts'
import css from './StarterDock.module.css'

/** Injected verb: resolve this session's input facade and fill it. */
export interface StartersInjected {
  fillDraft: (text: string) => void
}

/** Dock entry props: InputZone owner share + the fill verb + dsa copy. */
export type StarterDockProps = PropsRuntime<'conversation.input.dock'>
  & InjectFace<StartersInjected>
  & PropsLocale<typeof NS>

/**
 * Render the starter chips, or nothing once the session has a message or a draft.
 * @param props - owner snapshot, fill verb, and copy.
 * @returns the row, or null.
 */
export function StarterDock({ session, input, fillDraft, t }: StarterDockProps) {
  const titleId = useId()
  const state = useCached('starter-state', () => libraryRemote().starterState())
  if (!startersVisible(session, input)) return null
  return (
    <section className={clsx(css.root)} data-dsa-starters="" aria-labelledby={titleId}>
      <p id={titleId} className={clsx(css.title)}>{t('starters.title')}</p>
      <div className={clsx(css.row)}>
        {starterPrompts(state.data ?? null).map((prompt) => (
          <button
            key={prompt}
            type="button"
            className={clsx(css.card)}
            aria-label={prompt}
            onClick={() => { fillDraft(prompt) }}
          >
            {prompt}
          </button>
        ))}
      </div>
    </section>
  )
}
